import { afterEach, describe, expect, it } from 'vitest';
import { NodeSchema } from '@graphgoblin/contracts';
import { fakeUlid } from '@graphgoblin/contracts/testing';
import { createSystemChatDefinition } from '@graphgoblin/domain';
import { createTestEngine, type TestEngine } from './testing/scenario.js';

let engine: TestEngine;
afterEach(() => engine?.manager.stop());
const task = () => ({
  task: {
    id: fakeUlid('invoice-task'),
    instructions: 'Read current invoices for the saved customer and report the outstanding total.',
    inputs: { customer: 'Example' },
    contextReferences: [
      { kind: 'source' as const, reference: 'invoices:Example' },
      { kind: 'prior-result' as const, reference: 'report:last-month' },
    ],
  },
  resultDestination: { kind: 'conversation' as const, conversationId: fakeUlid('origin') },
  provenance: { conversationId: fakeUlid('origin') },
});

describe('scheduled task native admission', () => {
  it('refuses an activated stored entry whose runnable fields are missing', async () => {
    engine = await createTestEngine();
    const version = engine.publish(
      createSystemChatDefinition({ name: 'Incomplete stored entry', harness: 'codex' }),
    );
    const cron = version.definition.nodes.find((node) => node.id === 'chat-cron')!;
    if (cron.kind !== 'trigger' || cron.config.type !== 'cron') throw new Error('fixture');
    cron.config.enabled = true;
    await expect(
      engine.start(version.loopId, {}, { triggerNodeId: 'chat-cron' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect(await engine.ports.runs.listRecoveryCandidates()).toEqual([]);
  });
  it('refuses every inactive entry through the public manager before any run or effect', async () => {
    engine = await createTestEngine();
    const version = engine.publish(
      createSystemChatDefinition({ name: 'Inactive', harness: 'codex' }),
    );
    for (const type of ['cron', 'webhook', 'event', 'poll'])
      await expect(
        engine.start(version.loopId, {}, { triggerNodeId: `chat-${type}` }),
      ).rejects.toMatchObject({ code: 'TRIGGER_NOT_FOUND' });
    expect(await engine.ports.runs.listRecoveryCandidates()).toEqual([]);
    expect(engine.ports.harness.started).toEqual([]);
  });

  it('freezes saved meaning, deliberately retrieves current data, and keeps explicit named history usable', async () => {
    engine = await createTestEngine();
    const def = createSystemChatDefinition({ name: 'Task', harness: 'codex' });
    const cron = def.nodes.find((node) => node.id === 'chat-cron')!;
    if (cron.kind !== 'trigger') throw new Error('fixture');
    const saved = task();
    cron.config = NodeSchema.parse({
      ...cron,
      config: { type: 'cron', expression: '0 9 * * *', scheduledTask: saved },
    }).config as typeof cron.config;
    def.nodes.push(
      NodeSchema.parse({
        id: 'read-current',
        kind: 'script',
        label: 'Read selected current sources',
        config: { command: 'fixture-read', stdin: 'thread', stdout: 'last-output' },
      }),
    );
    def.edges.find((edge) => edge.from.node === 'chat-cron')!.to.node = 'read-current';
    def.edges.push({
      id: 'current-read',
      from: { node: 'read-current', port: 'out' },
      to: { node: 'respond', port: 'in' },
    });
    const respond = def.nodes.find((node) => node.id === 'respond')!;
    if (respond.kind !== 'inference') throw new Error('fixture');
    respond.config.prompt.template = [
      '{{ invocation.scheduledTask.task.instructions }}',
      '{{ invocation.scheduledTask.task.inputs | json }}',
      '{{ outputs["read-current"].value | json }}',
    ].join('\n');
    respond.config.session = { policy: 'resume-named', key: 'invoice-history' };
    let currentTotal = 42;
    engine.ports.scripts.respondWith(() => ({
      exitCode: 0,
      stdout: JSON.stringify({ currentTotal, priorResult: 'explicit prior result' }),
      stderr: '',
      stdoutBytes: 1,
      stderrBytes: 0,
      stdoutOverflow: false,
      stderrOverflow: false,
      state: 'completed',
      timedOut: false,
    }));
    engine.ports.harness.script([
      { finalText: 'Current total 42' },
      { finalText: 'Current total 84' },
    ]);
    const version = engine.publish(def);
    engine.ports.loops.systemChatBindings.set(version.loopId, {
      kind: 'chat',
      protocol: 'graphgoblin.chat.v1',
      audience: { kind: 'gateway' },
    });
    const payload = { scheduledFor: '2026-10-03T09:00:00.000Z', catchUp: false };
    const first = await engine.runToIdle(version.loopId, payload, {
      source: 'cron',
      triggerNodeId: 'chat-cron',
    });
    expect(first.result).toEqual({ protocol: 'graphgoblin.chat.v1', reply: 'Current total 42' });
    const initial = await engine.ports.runs.getInitialThread(first.id);
    expect(initial?.invocation.scheduledTask).toEqual(saved);
    expect(initial?.messages).toEqual([]);
    expect(initial?.invocation.trigger.payload).toEqual(payload);
    const firstPrompt = engine.ports.harness.started[0]!.turn.prompt;
    expect(firstPrompt).toContain('"currentTotal":42');
    expect(firstPrompt).toContain('explicit prior result');
    expect(firstPrompt).not.toContain(fakeUlid('origin'));
    currentTotal = 84;
    await engine.runToIdle(version.loopId, payload, { source: 'cron', triggerNodeId: 'chat-cron' });
    expect(engine.ports.harness.resumed).toHaveLength(1);
    expect(engine.ports.harness.resumed[0]!.request.turn.prompt).toContain('"currentTotal":84');
    expect((await engine.ports.runs.getInitialThread(first.id))?.invocation.scheduledTask).toEqual(
      saved,
    );
  });
});
