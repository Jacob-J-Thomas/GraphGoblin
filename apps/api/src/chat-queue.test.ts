import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_PROTOCOL,
  CURRENT_DEFINITION_FORMAT,
  LoopDefinitionSchema,
  type ChatQueue,
  type ChatRequest,
  type ChatTurn,
} from '@graphgoblin/contracts';
import { readinessFailure } from '@graphgoblin/domain';
import { createTestApp, type TestApp } from './testing/test-app.js';
import { ChatService } from './chat/service.js';

let t: TestApp;
afterEach(async () => {
  await t?.close();
});
const auth = {
  ownerId: 'local',
  actor: { kind: 'user' as const, id: 'local' },
  scopes: '*' as const,
};
const scope = { ownerId: 'local', audienceKey: 'gateway' };
async function conversation() {
  return (await t.app.inject({ method: 'POST', url: '/chat/conversations', payload: {} })).json<{
    id: string;
  }>().id;
}
async function send(cid: string, text: string, requestId: string = randomUUID()) {
  const result = await t.app.inject({
    method: 'POST',
    url: `/chat/conversations/${cid}/turns`,
    payload: { requestId, input: { kind: 'text', text } },
  });
  expect(result.statusCode, result.body).toBe(202);
  return result.json<ChatRequest>();
}
async function queue(cid: string) {
  return (await t.app.inject(`/chat/conversations/${cid}/queue`)).json<ChatQueue>();
}
async function recover(cid: string, requestId: string) {
  return (
    await t.app.inject(`/chat/conversations/${cid}/requests/${requestId}`)
  ).json<ChatRequest>();
}
const admitted = (receipt: ChatRequest): ChatTurn => {
  if ('state' in receipt) throw new Error('Expected an actual native turn');
  return receipt;
};

it('discards obsolete prepared success across Continue while fresh overlapping dispatches admit once', async () => {
  t = await createTestApp();
  const cid = await conversation();
  const pending = await t.container.repos.chat.queue.submit(
    scope,
    cid,
    {
      requestId: randomUUID(),
      input: { kind: 'text', text: 'retain original sender and input' },
    },
    auth.actor,
  );
  let releaseOld!: () => void;
  let releaseFresh!: () => void;
  const oldGate = new Promise<void>((resolve) => {
    releaseOld = resolve;
  });
  const freshGate = new Promise<void>((resolve) => {
    releaseFresh = resolve;
  });
  const generations: number[] = [];
  const create = t.container.ports.admission.create.bind(t.container.ports.admission);
  const spy = vi
    .spyOn(t.container.ports.admission, 'create')
    .mockImplementation(async (input, receiptId) => {
      const generation = input.conversationTurn?.pendingGeneration;
      if (generation !== undefined) {
        generations.push(generation);
        await (generation === 0 ? oldGate : freshGate);
      }
      return create(input, receiptId);
    });
  let obsolete: Promise<string> | undefined;
  let continued: Promise<{ statusCode: number }> | undefined;
  try {
    obsolete = new ChatService(t.container).advanceQueues();
    await vi.waitFor(() => expect(generations).toContain(0));
    await t.container.repos.chat.queue.blocked(scope, pending, {
      code: 'CHAT_NOT_READY',
      message: 'First refusal.',
    });
    const held = await queue(cid);
    const continuing = t.app.inject({
      method: 'POST',
      url: `/chat/conversations/${cid}/queue/continue`,
      payload: { holdToken: held.hold!.token },
    });
    continued = continuing;
    // Continue commits independently of the manager pin lock held by the obsolete admission.
    await vi.waitFor(async () =>
      expect((await t.container.repos.chat.queue.head(scope, cid))?.dispatchGeneration).toBe(1),
    );
    releaseOld();
    await obsolete;
    await vi.waitFor(() => expect(generations).toContain(1));
    expect(await t.container.repos.runs.list({})).toHaveLength(0);
    expect((await queue(cid)).hold).toBeUndefined();
    expect(await recover(cid, pending.requestId)).toMatchObject({
      state: 'pending',
      input: pending.input,
    });
    t.harness.script([{ finalText: 'fresh admitted result' }]);
    releaseFresh();
    expect((await continuing).statusCode).toBe(200);
    await t.idle();
    const turn = admitted(await recover(cid, pending.requestId));
    expect(turn).toMatchObject({
      id: pending.id,
      turn: 1,
      runStatus: 'succeeded',
      response: { reply: 'fresh admitted result' },
    });
    expect(turn).not.toHaveProperty('pendingGeneration');
    expect((await t.container.repos.runs.getInitialThread(turn.runId))?.invocation.caller).toEqual(
      auth.actor,
    );
    expect(t.harness.started).toHaveLength(1);
  } finally {
    releaseOld();
    releaseFresh();
    await obsolete;
    if (continued) await continued;
    spy.mockRestore();
  }
});

it('holds a bound invalid reply before completion while independent native runs keep their own outcome', async () => {
  t = await createTestApp();
  const cid = await conversation();
  const session = (await t.app.inject('/chat/session')).json<{ systemLoopId: string }>();
  const loop = await t.container.repos.loops.getLoop(session.systemLoopId);
  const version = await t.container.repos.loops.getVersion(loop!.currentVersionId!);
  const original = structuredClone(version!.definition);
  const automatic = original.nodes.filter(
    (node) => node.kind === 'trigger' && node.config.type !== 'manual',
  );
  expect(automatic).toHaveLength(4);
  expect(
    automatic.every(
      (node) =>
        node.kind === 'trigger' && node.config.type !== 'manual' && node.config.enabled === false,
    ),
  ).toBe(true);
  const invalid = structuredClone(original);
  invalid.edges.find((edge) => edge.id === 'chat-start')!.to.node = 'chat-return';
  const publish = async (definition: typeof original) => {
    const draft = await t.app.inject({
      method: 'PUT',
      url: `/loops/${session.systemLoopId}/draft`,
      payload: { definition },
    });
    expect(draft.statusCode, draft.body).toBe(200);
    const result = await t.app.inject({
      method: 'POST',
      url: `/loops/${session.systemLoopId}/publish`,
    });
    expect(result.statusCode, result.body).toBe(200);
  };
  await publish(invalid);
  const first = admitted(await send(cid, 'no envelope was composed'));
  await t.idle();
  expect(await recover(cid, first.requestId)).toMatchObject({
    runStatus: 'failed',
    error: { code: 'OUTPUT_SCHEMA_MISMATCH' },
  });
  const native = await t.container.repos.runs.get(first.runId);
  expect(native?.failure).toMatchObject({ code: 'OUTPUT_SCHEMA_MISMATCH', resumable: false });
  expect(native?.result).toBeUndefined();
  const events = (await t.container.repos.events.read(first.runId)).map((event) => event.type);
  expect(events).toContain('run.failed');
  expect(events).not.toContain('run.finished');
  expect(events).not.toContain('return.delivered');
  const waiting = await send(cid, 'keep me until Continue');
  expect(waiting).toMatchObject({ state: 'pending' });
  const held = await queue(cid);
  expect(held.hold?.reason).toBe('failure');
  const independent = await t.app.inject({
    method: 'POST',
    url: `/loops/${session.systemLoopId}/runs`,
    payload: {
      input: {
        protocol: CHAT_PROTOCOL,
        conversationId: cid,
        requestId: randomUUID(),
        turn: 1,
        input: { kind: 'text', text: 'independent invalid reply' },
        history: [],
      },
    },
  });
  expect(independent.statusCode, independent.body).toBe(202);
  await t.idle();
  const separate = await t.container.repos.runs.get(
    independent.json<{ run: { id: string } }>().run.id,
  );
  expect(separate?.failure?.code).toBe('OUTPUT_SCHEMA_MISMATCH');
  expect((await queue(cid)).hold).toEqual(held.hold);
  expect((await t.app.inject(`/chat/conversations/${cid}/turns`)).json().items).toHaveLength(1);
  await publish(original);
  await advance();
  expect(await recover(cid, waiting.requestId)).toMatchObject({ state: 'pending' });
  expect((await queue(cid)).hold).toEqual(held.hold);
  t.harness.script([{ finalText: 'after explicit Continue' }]);
  const continued = await t.app.inject({
    method: 'POST',
    url: `/chat/conversations/${cid}/queue/continue`,
    payload: { holdToken: held.hold!.token },
  });
  expect(continued.statusCode, continued.body).toBe(200);
  await t.idle();
  expect(await recover(cid, waiting.requestId)).toMatchObject({
    turn: 2,
    runStatus: 'succeeded',
    response: { reply: 'after explicit Continue' },
  });
  expect((await t.container.repos.runs.get(first.runId))?.status).toBe('failed');
  expect(t.harness.started).toHaveLength(1);
});
async function advance() {
  await new ChatService(t.container).advanceQueues();
  await t.idle();
}

describe('conversation FIFO through public Chat API (#707)', () => {
  it('queues two messages, recovers receipts read-only, and hands off once in FIFO order', async () => {
    t = await createTestApp();
    t.harness.script([
      { finalText: 'first reply', delayMs: 200 },
      { finalText: 'second reply' },
      { finalText: 'third reply' },
    ]);
    const cid = await conversation();
    const first = admitted(await send(cid, 'first'));
    const second = await send(cid, 'second');
    const third = await send(cid, 'third');
    expect(second).toMatchObject({ state: 'pending', input: { kind: 'text', text: 'second' } });
    expect(second).not.toHaveProperty('runId');
    expect(await recover(cid, second.requestId)).toEqual(second);
    expect((await queue(cid)).items.map((item) => item.requestId)).toEqual([
      second.requestId,
      third.requestId,
    ]);
    expect(await t.container.repos.runs.list({})).toHaveLength(1);
    await t.idle();
    await advance();
    await advance();
    expect(admitted(await recover(cid, second.requestId))).toMatchObject({
      turn: 2,
      response: { reply: 'second reply' },
    });
    expect(admitted(await recover(cid, third.requestId))).toMatchObject({
      turn: 3,
      response: { reply: 'third reply' },
    });
    const thread = await t.container.manager.getThread(
      admitted(await recover(cid, third.requestId)).runId,
    );
    expect(thread?.invocation.trigger.payload).toMatchObject({
      history: [
        { role: 'user', text: 'first' },
        { role: 'assistant', text: 'first reply' },
        { role: 'user', text: 'second' },
        { role: 'assistant', text: 'second reply' },
      ],
    });
    expect((await queue(cid)).items).toEqual([]);
    expect((await t.container.repos.runs.get(first.runId))?.status).toBe('succeeded');
    expect(t.harness.started).toHaveLength(3);
  });
  it('holds failure and Stop, retains unsent messages, and never retries the failed request on Continue', async () => {
    t = await createTestApp();
    t.harness.script([
      { delayMs: 200, error: { code: 'HARNESS_TEST_FAILURE', message: 'test' } },
      { finalText: 'continued', delayMs: 200 },
      { finalText: 'after Stop' },
    ]);
    const cid = await conversation();
    const first = admitted(await send(cid, 'first'));
    const waiting = await send(cid, 'second');
    await t.idle();
    await advance();
    const held = await queue(cid);
    expect(held.hold?.reason).toBe('failure');
    expect(await recover(cid, waiting.requestId)).toMatchObject({ state: 'pending' });
    const other = await conversation();
    const independent = await send(other, 'other conversation');
    expect(independent).toHaveProperty('runId');
    await t.idle();
    // Give the continued turn enough time to exercise Stop while active.
    t.harness.script([{ finalText: 'continued', delayMs: 2000 }, { finalText: 'after Stop' }]);
    const continued = await t.app.inject({
      method: 'POST',
      url: `/chat/conversations/${cid}/queue/continue`,
      payload: { holdToken: held.hold!.token },
    });
    expect(continued.statusCode, continued.body).toBe(200);
    const second = admitted(await recover(cid, waiting.requestId));
    const last = await send(cid, 'third');
    const stopped = await t.app.inject({
      method: 'POST',
      url: `/chat/turns/${second.id}/cancel`,
      payload: {},
    });
    expect(stopped.statusCode).toBe(200);
    await t.idle();
    await advance();
    const stopHold = await queue(cid);
    expect(stopHold.hold?.reason).toBe('stopped');
    expect(stopHold.items.map((item) => item.requestId)).toEqual([last.requestId]);
    await t.app.inject({
      method: 'POST',
      url: `/chat/conversations/${cid}/queue/continue`,
      payload: { holdToken: held.hold!.token },
    });
    expect((await queue(cid)).hold).toEqual(stopHold.hold);
    await t.app.inject({
      method: 'POST',
      url: `/chat/conversations/${cid}/queue/continue`,
      payload: { holdToken: stopHold.hold!.token },
    });
    await t.idle();
    expect(admitted(await recover(cid, last.requestId)).runStatus).toBe('succeeded');
    expect((await t.container.repos.runs.get(first.runId))?.status).toBe('failed');
    expect(t.harness.resumed).toHaveLength(0);
  });
  it('removes exactly one unsent row; repeated removal or send cannot resurrect it; an admitted removal never cancels', async () => {
    t = await createTestApp();
    t.harness.script([{ finalText: 'first', delayMs: 2000 }]);
    const cid = await conversation();
    const first = admitted(await send(cid, 'first'));
    const a = await send(cid, 'head');
    const b = await send(cid, 'middle');
    const c = await send(cid, 'last');
    const remove = (key: string) =>
      t.app.inject({ method: 'DELETE', url: `/chat/conversations/${cid}/requests/${key}` });
    expect((await remove(b.requestId)).json()).toMatchObject({ state: 'removed' });
    expect((await remove(b.requestId)).json()).not.toHaveProperty('input');
    expect(await send(cid, 'middle', b.requestId)).toMatchObject({ state: 'removed' });
    expect((await queue(cid)).items.map((item) => item.requestId)).toEqual([
      a.requestId,
      c.requestId,
    ]);
    expect((await remove(first.requestId)).json()).toHaveProperty('runId', first.runId);
    expect((await t.container.repos.runs.get(first.runId))?.cancelRequestedAt).toBeUndefined();
    await t.app.inject({ method: 'POST', url: `/chat/turns/${first.id}/cancel`, payload: {} });
  });
  it('refuses new quota-exhausted input and holds an already accepted head when allowance changes before admission', async () => {
    t = await createTestApp();
    t.harness.script([{ finalText: 'first', delayMs: 200 }]);
    const cid = await conversation();
    await send(cid, 'first');
    const pending = await send(cid, 'accepted');
    t.harness.preflightResult = readinessFailure('codex', 'quota');
    const refused = await t.app.inject({
      method: 'POST',
      url: `/chat/conversations/${cid}/turns`,
      payload: { requestId: randomUUID(), input: { kind: 'text', text: 'refused' } },
    });
    expect(refused.statusCode).toBe(409);
    await t.idle();
    await advance();
    expect(await queue(cid)).toMatchObject({
      hold: { reason: 'unavailable' },
      items: [{ requestId: pending.requestId, error: { code: 'CHAT_NOT_READY' } }],
    });
    expect(t.harness.started).toHaveLength(1);
    await advance();
    expect(t.harness.started).toHaveLength(1);
  });
  it('rechecks persisted API-key revocation before dispatch and preserves its input', async () => {
    t = await createTestApp();
    const key = await t.container.repos.apiKeys.create('local', 'queued sender', ['chat:write']);
    const cid = await conversation();
    const pending = await t.container.repos.chat.queue.submit(
      scope,
      cid,
      { requestId: randomUUID(), input: { kind: 'text', text: 'preserve on revocation' } },
      { kind: 'api-key', id: key.record.id },
    );
    await t.container.repos.apiKeys.revoke('local', key.record.id);
    await advance();
    expect(await recover(cid, pending.requestId)).toMatchObject({
      state: 'pending',
      input: { text: 'preserve on revocation' },
    });
    expect((await queue(cid)).hold?.reason).toBe('unavailable');
    expect(t.harness.started).toHaveLength(0);
    expect(await new ChatService(t.container).queue(auth, cid)).toMatchObject({
      items: [{ state: 'pending' }],
    });
  });
  it('publishes a durable removed tombstone after concurrent removal/admission and never replays a lost acknowledgement', async () => {
    t = await createTestApp();
    const cid = await conversation();
    const requestId = randomUUID();
    const row = await t.container.repos.chat.queue.submit(
      scope,
      cid,
      { requestId, input: { kind: 'text', text: 'race' } },
      auth.actor,
    );
    const [withdrawal] = await Promise.all([
      t.app.inject({ method: 'DELETE', url: `/chat/conversations/${cid}/requests/${requestId}` }),
      new ChatService(t.container).advanceQueues(),
    ]);
    expect(withdrawal.statusCode).toBe(200);
    await t.idle();
    const receipt = await recover(cid, requestId);
    if ('state' in receipt) {
      expect(receipt.state).toBe('removed');
      expect(t.harness.started).toHaveLength(0);
    } else {
      expect(receipt.id).toBe(row.id);
      expect(t.harness.started).toHaveLength(1);
    }
    const duplicate = await send(cid, 'race', requestId);
    expect(duplicate.id).toBe(row.id);
    expect(t.harness.started.length).toBeLessThanOrEqual(1);
  });
});

it('keeps scheduled work and an independent run of the same loop outside a held conversation', async () => {
  t = await createTestApp();
  t.harness.script([
    { delayMs: 200, error: { code: 'HARNESS_TEST_FAILURE', message: 'fixture failure' } },
  ]);
  const cid = await conversation();
  await send(cid, 'failing turn');
  const pending = await send(cid, 'held input');
  await t.idle();
  const held = await queue(cid);
  expect(held.hold?.reason).toBe('failure');
  const session = (await t.app.inject('/chat/session')).json<{ systemLoopId: string }>();
  t.harness.script([{ finalText: 'independent reply' }, { finalText: 'other conversation reply' }]);
  const independent = await t.app.inject({
    method: 'POST',
    url: `/loops/${session.systemLoopId}/runs`,
    payload: {
      input: {
        protocol: CHAT_PROTOCOL,
        conversationId: cid,
        requestId: randomUUID(),
        turn: 1,
        input: { kind: 'text', text: 'independent native call' },
        history: [],
      },
    },
  });
  expect(independent.statusCode, independent.body).toBe(202);
  const independentRun = independent.json<{ run: { id: string } }>().run.id;
  await t.idle();
  expect((await t.container.repos.runs.get(independentRun))?.status).toBe('succeeded');
  const other = admitted(await send(await conversation(), 'other conversation'));
  await t.idle();
  expect((await t.container.repos.runs.get(other.runId))?.status).toBe('succeeded');
  const scheduledLoop = await t.publishLoop(
    LoopDefinitionSchema.parse({
      schemaVersion: CURRENT_DEFINITION_FORMAT,
      name: 'Independent queue qualification schedule',
      nodes: [
        {
          id: 'tick',
          kind: 'trigger',
          label: 'Scheduled task',
          config: { type: 'cron', expression: '0 * * * *' },
        },
        {
          id: 'done',
          kind: 'exit',
          label: 'Scheduled result',
          config: { returns: '"scheduled result"', destinations: [{ kind: 'log' }] },
        },
      ],
      edges: [{ id: 'tick-done', from: { node: 'tick', port: 'out' }, to: { node: 'done' } }],
    }),
  );
  t.clock.set('2026-10-02T13:00:05.000Z');
  expect(await t.container.cron.poll()).toBe(1);
  await t.idle();
  const [scheduled] = await t.container.repos.runs.list({ loopId: scheduledLoop });
  expect(scheduled?.status).toBe('succeeded');
  expect((await t.container.repos.runs.getInitialThread(scheduled!.id))?.invocation.source).toBe(
    'cron',
  );
  expect((await queue(cid)).hold).toEqual(held.hold);
  expect((await queue(cid)).items.map((item) => item.requestId)).toEqual([pending.requestId]);
  expect((await t.app.inject(`/chat/conversations/${cid}/turns`)).json().items).toHaveLength(1);
});
