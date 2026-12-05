import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LoopDefinitionSchema,
  NodeSchema,
  type ChatConversation,
  type ChatSession,
  type LoopDefinition,
} from '@graphgoblin/contracts';
import { fakeUlid } from '@graphgoblin/contracts/testing';
import { createSystemChatDefinition } from '@graphgoblin/domain';
import { createTestApp, type TestApp } from './testing/test-app.js';

let t: TestApp;
afterEach(async () => t?.close());

async function publish(id: string, definition: LoopDefinition) {
  const saved = await t.app.inject({
    method: 'PUT',
    url: `/loops/${id}/draft`,
    payload: { definition },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const result = await t.app.inject({ method: 'POST', url: `/loops/${id}/publish` });
  expect(result.statusCode, result.body).toBe(200);
}
async function send(conversationId: string, text: string) {
  const result = await t.app.inject({
    method: 'POST',
    url: `/chat/conversations/${conversationId}/turns`,
    payload: { requestId: randomUUID(), input: { kind: 'text', text } },
  });
  expect(result.statusCode, result.body).toBe(202);
  await t.idle();
}

describe('inactive entries and central registration', () => {
  it('publishes an immediately usable five-kind seed, arms only configured entries, pauses and rearms idempotently', async () => {
    t = await createTestApp();
    const def = createSystemChatDefinition({ name: 'Five entry kinds', harness: 'codex' });
    const id = await t.publishLoop(def);
    expect(await t.container.triggers.listForLoop(id)).toEqual({
      schedules: [],
      webhooks: [],
      polls: [],
    });
    await t.container.triggers.armAll();
    await t.container.triggers.armAll();
    expect(await t.container.triggers.listForLoop(id)).toEqual({
      schedules: [],
      webhooks: [],
      polls: [],
    });
    for (const type of ['cron', 'webhook', 'event', 'poll'])
      await expect(
        t.container.manager.startRun({
          ownerId: 'local',
          loopId: id,
          source: 'manual.api',
          triggerNodeId: `chat-${type}`,
          payload: {},
        }),
      ).rejects.toMatchObject({ code: 'TRIGGER_NOT_FOUND' });
    const event = () =>
      t.app.inject({
        method: 'POST',
        url: '/events',
        payload: {
          loopId: id,
          triggerNodeId: 'chat-event',
          type: 'invoice-ready',
          payload: {},
        },
      });
    expect((await event()).statusCode).toBe(422);
    expect(await t.container.cron.poll()).toBe(0);
    expect(await t.container.polls.poll()).toEqual([]);

    for (const node of def.nodes) {
      if (node.kind !== 'trigger' || node.config.type === 'manual') continue;
      const config =
        node.config.type === 'cron'
          ? { type: 'cron', expression: '* * * * *' }
          : node.config.type === 'webhook'
            ? { type: 'webhook' }
            : node.config.type === 'event'
              ? { type: 'event', eventType: 'invoice-ready' }
              : { type: 'poll', intervalSeconds: 60, probe: { kind: 'none' }, fireWhen: 'true' };
      const parsed = NodeSchema.parse({ ...node, config });
      if (parsed.kind !== 'trigger') throw new Error('fixture');
      node.config = parsed.config;
    }
    await publish(id, def);
    const active = await t.container.triggers.listForLoop(id);
    expect(active.schedules.filter((row) => row.enabled)).toHaveLength(1);
    expect(active.webhooks.filter((row) => row.enabled)).toHaveLength(1);
    expect(active.polls).toHaveLength(1);
    expect((await event()).statusCode).toBe(202);
    await t.idle();
    const path = active.webhooks[0]!.path;
    const scheduleId = active.schedules[0]!.id;
    await t.container.triggers.armAll();
    const rearmed = await t.container.triggers.listForLoop(id);
    expect(rearmed.schedules.map((row) => row.id)).toEqual([scheduleId]);
    expect(rearmed.webhooks.map((row) => row.path)).toEqual([path]);
    expect(rearmed.polls).toHaveLength(1);

    const paused = createSystemChatDefinition({ name: def.name, harness: 'codex' });
    await publish(id, paused);
    await t.container.triggers.armAll();
    const stopped = await t.container.triggers.listForLoop(id);
    expect(stopped.schedules.every((row) => !row.enabled)).toBe(true);
    expect(stopped.webhooks.every((row) => !row.enabled)).toBe(true);
    expect(stopped.polls).toEqual([]);
    expect((await t.app.inject({ method: 'POST', url: path, payload: {} })).statusCode).toBe(404);
    expect((await event()).statusCode).toBe(422);
    const count = (await t.container.repos.runs.list({ loopId: id })).length;
    t.clock.advance(120_000);
    expect(await t.container.cron.poll()).toBe(0);
    expect(await t.container.polls.poll()).toEqual([]);
    expect((await t.container.repos.runs.list({ loopId: id })).length).toBe(count);
  });

  it('allows an unfinished inactive cron but rejects its invalid activation and missing required fields', async () => {
    t = await createTestApp();
    const def = createSystemChatDefinition({ name: 'Activation checks', harness: 'codex' });
    const cron = def.nodes.find((node) => node.id === 'chat-cron')!;
    if (cron.kind !== 'trigger' || cron.config.type !== 'cron') throw new Error('fixture');
    cron.config.expression = 'unfinished cron';
    const id = await t.publishLoop(def);
    cron.config.enabled = true;
    const saved = await t.app.inject({
      method: 'PUT',
      url: `/loops/${id}/draft`,
      payload: { definition: def },
    });
    expect(saved.statusCode).toBe(200);
    const result = await t.app.inject({ method: 'POST', url: `/loops/${id}/publish` });
    expect(result.statusCode).toBe(422);
    expect(result.body).toContain('CRON_INVALID');
    const incomplete = createSystemChatDefinition({ name: def.name, harness: 'codex' });
    const event = incomplete.nodes.find((node) => node.id === 'chat-event')!;
    if (event.kind !== 'trigger' || event.config.type !== 'event') throw new Error('fixture');
    event.config.enabled = true;
    expect(
      (
        await t.app.inject({
          method: 'PUT',
          url: `/loops/${id}/draft`,
          payload: { definition: incomplete },
        })
      ).statusCode,
    ).toBe(400);
    expect(await t.container.triggers.listForLoop(id)).toEqual({
      schedules: [],
      webhooks: [],
      polls: [],
    });
  });
});

describe('scheduled task context boundary through the native API', () => {
  it('uses persisted task meaning without earlier/later origin-chat messages or provider-session reuse', async () => {
    t = await createTestApp();
    const session = (await t.app.inject('/chat/session')).json<ChatSession>();
    const id = session.systemLoopId!;
    const created = await t.app.inject({ method: 'POST', url: '/chat/conversations', payload: {} });
    const conversationId = created.json<ChatConversation>().id;
    t.harness.script([
      { finalText: 'Earlier reply' },
      { finalText: 'Later reply' },
      { finalText: 'Saved task report' },
    ]);
    await send(conversationId, 'Earlier unrelated origin marker');
    const saved = {
      task: {
        id: fakeUlid('saved-task'),
        instructions: 'Read current invoices for Example and report outstanding amounts.',
        inputs: { customer: 'Example' },
        contextReferences: [{ kind: 'source', reference: 'invoices:Example' }],
      },
      resultDestination: { kind: 'conversation', conversationId },
      provenance: { conversationId },
    };
    const current = (await t.container.repos.loops.getLatestPublished(id))!;
    const def = structuredClone(current.definition);
    const cron = def.nodes.find((node) => node.id === 'chat-cron')!;
    const parsed = NodeSchema.parse({
      ...cron,
      config: {
        type: 'cron',
        expression: '* * * * *',
        scheduledTask: saved,
      },
    });
    if (cron.kind !== 'trigger' || parsed.kind !== 'trigger') throw new Error('fixture');
    cron.config = parsed.config;
    await publish(id, LoopDefinitionSchema.parse(def));
    await send(conversationId, 'Later unrelated origin marker');
    t.clock.advance(60_000);
    expect(await t.container.cron.poll()).toBe(1);
    await t.idle();
    expect(t.logger.lines.filter((line) => line.msg === 'cron run failed to start')).toEqual([]);
    expect(t.harness.started).toHaveLength(3);
    const prompt = t.harness.started.at(-1)!.turn.prompt;
    expect(prompt).toContain(saved.task.instructions);
    expect(prompt).toContain('"customer":"Example"');
    expect(prompt).toContain('invoices:Example');
    expect(prompt).not.toContain('origin marker');
    expect(prompt).not.toContain(conversationId);
    expect(t.harness.resumed).toEqual([]);
    const runs = await t.container.repos.runs.list({ loopId: id });
    const scheduled = await Promise.all(
      runs.map(async (run) => ({
        run,
        thread: await t.container.repos.runs.getInitialThread(run.id),
      })),
    );
    const dispatch = scheduled.find(({ thread }) => thread?.invocation.source === 'cron')!;
    expect(dispatch.run.result).toEqual({
      protocol: 'graphgoblin.chat.v1',
      reply: 'Saved task report',
    });
    expect(dispatch.thread?.invocation.scheduledTask).toEqual(saved);
    expect(dispatch.thread?.invocation.trigger.payload).toEqual({
      scheduledFor: '2026-10-02T12:01:00.000Z',
      catchUp: false,
    });
    expect(dispatch.thread?.messages).toEqual([]);
  });
});
