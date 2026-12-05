import { afterEach, describe, expect, it } from 'vitest';
import { CHAT_PROTOCOL, ChatLoopResponseSchema, NodeSchema } from '@graphgoblin/contracts';
import { fakeUlid } from '@graphgoblin/contracts/testing';
import { createSystemChatDefinition, systemChatIssues } from '@graphgoblin/domain';
import { createTestEngine, type TestEngine } from './testing/scenario.js';

let engine: TestEngine;
afterEach(() => engine?.manager.stop());

function definition() {
  const def = createSystemChatDefinition({ name: 'Chat response boundary', harness: 'codex' });
  const cron = def.nodes.find((node) => node.id === 'chat-cron')!;
  if (cron.kind !== 'trigger') throw new Error('fixture');
  cron.config = NodeSchema.parse({
    ...cron,
    config: { type: 'cron', expression: '0 9 * * *' },
  }).config as typeof cron.config;
  return def;
}

function bind(loopId: string) {
  engine.ports.loops.systemChatBindings.set(loopId, {
    kind: 'chat',
    protocol: CHAT_PROTOCOL,
    audience: { kind: 'gateway' },
  });
}

const entries = [
  {
    triggerNodeId: 'chat-input',
    payload: {
      protocol: CHAT_PROTOCOL,
      conversationId: fakeUlid('response-conversation'),
      requestId: '00000000-0000-4000-8000-000000000001',
      turn: 1,
      input: { kind: 'text' as const, text: 'User question' },
      history: [],
    },
  },
  { triggerNodeId: 'chat-cron', payload: { scheduledFor: '2026-12-04T09:00:00.000Z' } },
];

describe('bound system chat result boundary', () => {
  it.each(entries)('accepts customized workflow nodes through $triggerNodeId', async (entry) => {
    engine = await createTestEngine();
    const def = definition();
    def.nodes = def.nodes.filter((node) => node.kind === 'trigger');
    def.nodes.push(
      NodeSchema.parse({
        id: 'owner-compose',
        kind: 'mutate',
        label: 'Owner response',
        config: {
          operations: [
            {
              op: 'set',
              path: '/vars/chatResponse',
              value: { kind: 'literal', value: { protocol: CHAT_PROTOCOL, reply: 'Custom reply' } },
            },
          ],
        },
      }),
      NodeSchema.parse({
        id: 'owner-return',
        kind: 'exit',
        label: 'Owner return',
        config: {
          outcome: 'success',
          returns: 'vars.chatResponse',
          destinations: [{ kind: 'caller' }],
        },
      }),
    );
    def.edges = def.nodes
      .filter((node) => node.kind === 'trigger')
      .map((node) => ({
        id: `${node.id}-custom`,
        from: { node: node.id, port: 'out' },
        to: { node: 'owner-compose', port: 'in' },
      }));
    def.edges.push({
      id: 'owner-finish',
      from: { node: 'owner-compose', port: 'out' },
      to: { node: 'owner-return', port: 'in' },
    });
    expect(systemChatIssues(def)).toEqual([]);
    const version = engine.publish(def);
    bind(version.loopId);
    const run = await engine.runToIdle(version.loopId, entry.payload, {
      triggerNodeId: entry.triggerNodeId,
    });
    expect(run.status).toBe('succeeded');
    expect(ChatLoopResponseSchema.parse(run.result)).toEqual({
      protocol: CHAT_PROTOCOL,
      reply: 'Custom reply',
    });
    expect(engine.eventTypes(run.id)).toContain('run.finished');
  });

  it.each(
    entries.flatMap((entry) =>
      ['chat-envelope', 'chat-return', 'respond-only'].map((target) => ({ ...entry, target })),
    ),
  )(
    'rejects missing reply from $triggerNodeId bypass to $target before successful completion',
    async (entry) => {
      engine = await createTestEngine();
      const def = definition();
      if (entry.target === 'respond-only') {
        def.nodes.push(
          NodeSchema.parse({
            ...def.nodes.find((node) => node.id === 'respond')!,
            id: 'owner-unpackaged',
          }),
        );
        def.edges.push({
          id: 'unpackaged-return',
          from: { node: 'owner-unpackaged', port: 'out' },
          to: { node: 'chat-return', port: 'in' },
        });
        engine.ports.harness.script([{ finalText: 'UNPACKAGED_REPLY_PRIVATE' }]);
      }
      def.edges.find((edge) => edge.from.node === entry.triggerNodeId)!.to.node =
        entry.target === 'respond-only' ? 'owner-unpackaged' : entry.target;
      expect(systemChatIssues(def)).toEqual([]);
      const version = engine.publish(def);
      bind(version.loopId);
      const run = await engine.runToIdle(version.loopId, entry.payload, {
        triggerNodeId: entry.triggerNodeId,
      });
      expect(run.status).toBe('failed');
      expect(run.failure).toMatchObject({
        code: 'OUTPUT_SCHEMA_MISMATCH',
        nodeId: 'chat-return',
        resumable: false,
      });
      expect(run.result).toBeUndefined();
      expect(JSON.stringify(run.failure)).not.toContain('UNPACKAGED_REPLY_PRIVATE');
      expect(engine.eventTypes(run.id)).not.toContain('run.finished');
      expect(engine.eventTypes(run.id)).not.toContain('return.delivered');
    },
  );

  it('keeps the static exit boundary independent of custom node names', async () => {
    engine = await createTestEngine();
    const def = definition();
    const exit = def.nodes.find((node) => node.kind === 'exit')!;
    if (exit.kind !== 'exit') throw new Error('fixture');
    exit.id = 'owner-return';
    exit.config.returns = 'lastOutput.value';
    for (const edge of def.edges) if (edge.to.node === 'chat-return') edge.to.node = exit.id;
    expect(systemChatIssues(def)).toContainEqual(
      expect.objectContaining({ nodeId: exit.id, path: 'config.returns' }),
    );
    const version = engine.publish(def);
    bind(version.loopId);
    await expect(
      engine.start(version.loopId, entries[1]!.payload, { triggerNodeId: 'chat-cron' }),
    ).rejects.toMatchObject({ code: 'CHAT_NOT_READY' });
    expect(await engine.ports.runs.listRecoveryCandidates()).toEqual([]);
  });

  it('checks the pinned response again after restart and replay, despite a newer valid version', async () => {
    engine = await createTestEngine();
    const def = definition();
    def.edges.find((edge) => edge.from.node === 'chat-cron')!.to.node = 'chat-envelope';
    const version = engine.publish(def);
    bind(version.loopId);
    const source = await engine.runToIdle(version.loopId, {}, { triggerNodeId: 'chat-cron' });
    const sourceEvents = JSON.stringify(engine.events(source.id));
    engine.publish(definition(), { loopId: version.loopId, version: 2 });
    engine.manager.stop();
    const fork = await engine.manager.replay({ runId: source.id, nodeId: 'chat-return' });
    await engine.manager.start();
    const replay = await engine.settle(fork.id);
    expect(replay.versionId).toBe(version.id);
    expect(replay.status).toBe('failed');
    expect(replay.failure?.code).toBe('OUTPUT_SCHEMA_MISMATCH');
    expect(replay.result).toBeUndefined();
    expect(engine.eventTypes(replay.id)).not.toContain('run.finished');
    expect(JSON.stringify(engine.events(source.id))).toBe(sourceEvents);
  });

  it('does not expose a malformed returned value in the failure', async () => {
    engine = await createTestEngine();
    const def = definition();
    const envelope = def.nodes.find((node) => node.id === 'chat-envelope')!;
    if (envelope.kind !== 'mutate') throw new Error('fixture');
    envelope.config.operations = [
      {
        op: 'set',
        path: '/vars/chatResponse',
        value: {
          kind: 'literal',
          value: { protocol: CHAT_PROTOCOL, reply: { token: 'MALFORMED_REPLY_PRIVATE' } },
        },
      },
    ];
    def.edges.find((edge) => edge.from.node === 'chat-cron')!.to.node = envelope.id;
    const version = engine.publish(def);
    bind(version.loopId);
    const run = await engine.runToIdle(version.loopId, {}, { triggerNodeId: 'chat-cron' });
    expect(run.status).toBe('failed');
    expect(run.failure?.code).toBe('OUTPUT_SCHEMA_MISMATCH');
    expect(run.failure?.details).toBeUndefined();
    expect(JSON.stringify(run.failure)).not.toContain('MALFORMED_REPLY_PRIVATE');
    expect(run.result).toBeUndefined();
  });

  it('allows a quiet failure without a reply', async () => {
    engine = await createTestEngine();
    const def = definition();
    const exit = def.nodes.find((node) => node.kind === 'exit')!;
    if (exit.kind !== 'exit') throw new Error('fixture');
    exit.config = { outcome: 'failure', returns: 'none', destinations: [] };
    def.edges.find((edge) => edge.from.node === 'chat-cron')!.to.node = exit.id;
    const version = engine.publish(def);
    bind(version.loopId);
    const run = await engine.runToIdle(version.loopId, {}, { triggerNodeId: 'chat-cron' });
    expect(run.status).toBe('failed');
    expect(run.failure).toBeUndefined();
    expect(engine.eventTypes(run.id)).toContain('run.finished');
  });

  it('preserves arbitrary successful results in an unbound loop with the same seed/name/schema', async () => {
    engine = await createTestEngine();
    const def = definition();
    def.edges.find((edge) => edge.from.node === 'chat-cron')!.to.node = 'chat-envelope';
    const version = engine.publish(def);
    const run = await engine.runToIdle(version.loopId, {}, { triggerNodeId: 'chat-cron' });
    expect(run.status).toBe('succeeded');
    expect(run.result).toEqual({ protocol: CHAT_PROTOCOL });
    expect(engine.eventTypes(run.id)).toContain('run.finished');
  });
});
