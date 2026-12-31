import { describe, expect, it } from 'vitest';
import {
  CURRENT_DEFINITION_FORMAT,
  RunEventSchema,
  type HarnessId,
  type LoopDefinitionInput,
  type OwnerToolSettings,
  type RunEvent,
} from '@graphgoblin/contracts';
import { fakeUlid } from '@graphgoblin/contracts/testing';
import { FakeHarness, type ScriptedTurn } from '../testing/fakes.js';
import { createTestEngine, singleNodeLoop, type TestEngine } from '../testing/scenario.js';
import { fallbackReason } from './inference.js';
import { provenance, visitTurn } from './inference-turn.js';
import { RunFailureError } from '../errors.js';

const ha = { id: 'home-assistant', command: '/usr/local/bin/ha-mcp', args: ['--stdio'] };
const files = { id: 'files', command: '/usr/local/bin/files-mcp', args: [] };
const owner: OwnerToolSettings = {
  byHarness: { codex: { configured: 'isolated' } },
  mcpServers: [ha, files],
};

function inference(config: Record<string, unknown>, settings: Record<string, unknown> = {}) {
  const loop = singleNodeLoop('Tools', {
    id: 'infer',
    kind: 'inference',
    label: 'Infer',
    config: { prompt: { template: 'Do {{ trigger.payload.task }}.' }, ...config },
  });
  return { ...loop, settings } as LoopDefinitionInput;
}

/** A Claude harness beside the default Codex one, with Claude models in the catalog. */
function withClaude(engine: TestEngine, turns: ScriptedTurn[] = []): FakeHarness {
  const claude = new FakeHarness(turns, 'claude');
  engine.ports.harnesses.claude = claude;
  for (const model of ['claude-sonnet-5-5', 'claude-haiku-5-5'])
    engine.ports.modelCatalog.entries.push({
      harness: 'claude',
      model,
      source: 'harness',
      displayName: model,
      efforts: ['low', 'medium', 'high'],
      defaultEffort: 'medium',
      enabled: true,
    });
  return claude;
}

const readOnly = { sandbox: 'read-only', approval: 'never' } as const;
const failing = (code: string, extra: Partial<ScriptedTurn> = {}): ScriptedTurn => ({
  error: { code, message: `${code} from the provider` },
  submission: 'definitely-not-submitted',
  items: [],
  ...extra,
});
const ofType = <T extends RunEvent['type']>(events: RunEvent[], type: T) =>
  events.filter((event): event is Extract<RunEvent, { type: T }> => event.type === type);

describe('tool access resolution and pinning', () => {
  it('passes inherit with no servers by default, leaving GraphGoblin plugin exclusion to adapters', async () => {
    const engine = await createTestEngine();
    const version = engine.publish(inference({}));
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.status).toBe('succeeded');
    expect(run.pinned.tools).toEqual({ byHarness: {}, mcpServers: [], servers: [] });
    expect(engine.ports.harness.started[0]?.tools).toEqual({
      configured: 'inherit',
      mcpServers: [],
    });
    expect(engine.ports.harness.started[0]).not.toHaveProperty('instructions');
    expect(ofType(engine.events(run.id), 'harness.turn')[0]).toMatchObject({
      tools: { configured: 'inherit', mcpServers: [] },
    });
  });

  it.each([
    ['the owner default', {}, {}, { configured: 'isolated', mcpServers: [] }],
    [
      'the loop over the owner',
      {},
      { tools: { byHarness: { codex: { configured: 'inherit' } }, mcpServers: ['files'] } },
      { configured: 'inherit', mcpServers: [files] },
    ],
    [
      'the step over the loop',
      { tools: { configured: 'isolated', mcpServers: ['home-assistant'] } },
      { tools: { byHarness: { codex: { configured: 'inherit' } }, mcpServers: ['files'] } },
      { configured: 'isolated', mcpServers: [ha] },
    ],
    [
      'an empty step selection over the loop',
      { tools: { mcpServers: [] } },
      { tools: { mcpServers: ['files'] } },
      { configured: 'isolated', mcpServers: [] },
    ],
  ])('resolves %s against the pinned registry', async (_, step, settings, expected) => {
    const engine = await createTestEngine({ ownerTools: () => Promise.resolve(owner) });
    const version = engine.publish(inference(step, settings));
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.status).toBe('succeeded');
    expect(engine.ports.harness.started[0]?.tools).toEqual(expected);
    expect(ofType(engine.events(run.id), 'harness.turn')[0]?.tools).toEqual({
      configured: expected.configured,
      mcpServers: expected.mcpServers.map((server) => server.id),
    });
  });

  it('keeps the pinned settings through a wait while Settings change, and new runs see the change', async () => {
    let current: OwnerToolSettings = owner;
    const engine = await createTestEngine({ ownerTools: () => Promise.resolve(current) });
    const definition: LoopDefinitionInput = {
      schemaVersion: CURRENT_DEFINITION_FORMAT,
      name: 'Waits',
      settings: { tools: { mcpServers: ['home-assistant'] } },
      nodes: [
        { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } },
        { id: 'hold', kind: 'wait', label: 'Hold', config: { mode: 'input', prompt: 'Go?' } },
        { id: 'infer', kind: 'inference', label: 'Infer', config: { prompt: { template: 'Go' } } },
        { id: 'done', kind: 'exit', label: 'Done', config: {} },
      ],
      edges: [
        { id: 'a', from: { node: 'start', port: 'out' }, to: { node: 'hold' } },
        { id: 'b', from: { node: 'hold', port: 'out' }, to: { node: 'infer' } },
        { id: 'c', from: { node: 'infer', port: 'out' }, to: { node: 'done' } },
      ],
    };
    const version = engine.publish(definition);
    const waiting = await engine.runToIdle(version.loopId);
    expect(waiting.status).toBe('waiting');
    current = { byHarness: {}, mcpServers: [{ ...ha, command: '/opt/other/ha-mcp' }] };
    await engine.manager.provideInput(waiting.id, waiting.waiting!.waitId, {});
    const done = await engine.settle(waiting.id);
    expect(done.status).toBe('succeeded');
    expect(engine.ports.harness.started[0]?.tools).toEqual({
      configured: 'isolated',
      mcpServers: [ha],
    });
    const next = await engine.runToIdle(version.loopId);
    expect(next.pinned.tools).toEqual({
      byHarness: {},
      mcpServers: ['home-assistant'],
      servers: current.mcpServers,
    });
    expect(next.status).toBe('waiting');
  });

  it('refuses a selection the pinned registry does not declare before any provider work', async () => {
    const engine = await createTestEngine({ ownerTools: () => Promise.resolve(owner) });
    const version = engine.publish(inference({ tools: { mcpServers: ['files', 'removed'] } }));
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.failure).toMatchObject({
      code: 'EVALUATION_INVALID_CONFIGURATION',
      resumable: false,
      details: { code: 'MCP_SERVER_UNKNOWN', path: 'config.tools.mcpServers.1' },
    });
    expect(run.failure?.message).toMatch(/"removed" is not declared in Settings/);
    expect(engine.ports.harness.started).toEqual([]);
    expect(engine.eventTypes(run.id)).not.toContain('harness.turn');
  });

  it('records the provider report of its MCP servers with the turn', async () => {
    const engine = await createTestEngine({ ownerTools: () => Promise.resolve(owner) });
    engine.ports.harness.script([
      { finalText: 'OK', tools: [{ name: 'home-assistant', status: 'connected' }] },
    ]);
    const version = engine.publish(inference({ tools: { mcpServers: ['home-assistant'] } }));
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    const [turn] = ofType(engine.events(run.id), 'harness.turn');
    expect(ofType(engine.events(run.id), 'harness.tools')).toMatchObject([
      {
        nodeId: 'infer',
        visitId: turn!.visitId,
        turnId: turn!.turnId,
        reported: [{ name: 'home-assistant', status: 'connected' }],
      },
    ]);
  });
});

describe('step instructions', () => {
  it('renders the template like the prompt and pins it on every turn of the visit', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([
      { finalText: 'not json' },
      { finalText: '{"ok":true}', match: (turn) => turn.prompt !== 'Do x.' },
    ]);
    const version = engine.publish(
      inference({
        instructions: { template: 'You are terse about {{ trigger.payload.task }}.' },
        output: {
          schema: {
            jsonSchema: { type: 'object', required: ['ok'] },
            native: false,
            repair: { maxAttempts: 1 },
          },
        },
      }),
    );
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.status).toBe('succeeded');
    expect(engine.ports.harness.started[0]?.instructions).toBe('You are terse about x.');
    expect(engine.ports.harness.resumed[0]?.request.instructions).toBe('You are terse about x.');
    expect(ofType(engine.events(run.id), 'harness.turn').map((turn) => turn.instructions)).toEqual([
      'You are terse about x.',
      'You are terse about x.',
    ]);
  });

  it('reuses the recorded text for a safe retry rather than rendering again', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([
      failing('HARNESS_TRANSPORT_FAILED', {
        error: { code: 'HARNESS_TRANSPORT_FAILED', message: 'x', retriable: true },
      }),
      { finalText: 'OK' },
    ]);
    const version = engine.publish(
      inference({ instructions: { template: 'Use {{ trigger.payload.task }}.' } }),
    );
    const run = await engine.runToIdle(version.loopId, { task: 'y' });
    expect(run.status).toBe('succeeded');
    expect(engine.ports.harness.started.map((request) => request.instructions)).toEqual([
      'Use y.',
      'Use y.',
    ]);
    const turns = ofType(engine.events(run.id), 'harness.turn');
    expect(new Set(turns.map((turn) => turn.turnId)).size).toBe(1);
  });

  it('fails as an authored template error before any provider work', async () => {
    const engine = await createTestEngine();
    const version = engine.publish(inference({ instructions: { template: '{{ broken' } }));
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.failure).toMatchObject({
      code: 'TEMPLATE_ERROR',
      details: { boundary: 'inference.instructions.template' },
    });
    expect(engine.ports.harness.started).toEqual([]);
  });
});

const chain = () => ({
  model: 'gpt-6-luna',
  harnessOptions: readOnly,
  fallback: [{ harness: 'claude', model: 'claude-sonnet-5-5', effort: 'low' }],
});

describe('harness fallback', () => {
  it.each([
    ['HARNESS_QUOTA_EXHAUSTED', failing('HARNESS_QUOTA_EXHAUSTED')],
    ['HARNESS_NOT_AUTHENTICATED', failing('UNAUTHORIZED')],
    ['HARNESS_NOT_INSTALLED', failing('HARNESS_NOT_INSTALLED')],
    ['HARNESS_CLI_INCOMPATIBLE', failing('HARNESS_CLI_INCOMPATIBLE')],
    ['HARNESS_MODEL_UNAVAILABLE', failing('HARNESS_MODEL_UNAVAILABLE')],
    // A provider that accepted the turn and then refused it for quota did no work.
    [
      'HARNESS_QUOTA_EXHAUSTED',
      failing('USAGE_LIMIT_REACHED', { accepted: true, submission: 'delivery-uncertain' }),
    ],
  ])('falls back on %s and records the switch, evidence and usage', async (reason, turn) => {
    const engine = await createTestEngine({ ownerTools: () => Promise.resolve(owner) });
    engine.ports.harness.script([{ ...turn, usage: { inputTokens: 3 } }]);
    const claude = withClaude(engine, [{ finalText: 'from claude', usage: { inputTokens: 5 } }]);
    const version = engine.publish(
      inference({
        ...chain(),
        instructions: { template: 'Be brief.' },
        tools: { mcpServers: ['home-assistant'] },
      }),
    );
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.status).toBe('succeeded');
    const events = engine.events(run.id);
    expect(ofType(events, 'harness.fallback')).toMatchObject([
      {
        nodeId: 'infer',
        reason,
        from: { harness: 'codex', model: 'gpt-6-luna', effort: 'low' },
        to: { harness: 'claude', model: 'claude-sonnet-5-5', effort: 'low' },
        fallbackIndex: 0,
      },
    ]);
    // The fallback gets the same prompt, instructions, tool access and options, on a fresh session.
    expect(claude.started).toHaveLength(1);
    expect(claude.started[0]).toMatchObject({
      model: 'claude-sonnet-5-5',
      effort: 'low',
      instructions: 'Be brief.',
      tools: { configured: 'inherit', mcpServers: [ha] },
      options: readOnly,
      turn: { prompt: 'Do x.' },
    });
    const turns = ofType(events, 'harness.turn');
    expect(turns.map((item) => [item.harness, item.fallbackIndex])).toEqual([
      ['codex', undefined],
      ['claude', 0],
    ]);
    expect(ofType(events, 'harness.session').at(-1)).toMatchObject({
      harness: 'claude',
      model: 'claude-sonnet-5-5',
    });
    const thread = await engine.manager.getThread(run.id);
    expect(thread?.outputs['infer']?.value).toBe('from claude');
  });

  it('attributes usage per harness and model', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED')]);
    withClaude(engine, [{ finalText: 'done', usage: { inputTokens: 5, outputTokens: 2 } }]);
    const version = engine.publish(inference(chain()));
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(ofType(engine.events(run.id), 'harness.usage')).toMatchObject([
      { harness: 'claude', model: 'claude-sonnet-5-5', usage: { inputTokens: 5, outputTokens: 2 } },
    ]);
    const plain = await createTestEngine();
    const single = plain.publish(inference({}));
    const answered = await plain.runToIdle(single.loopId, { task: 'x' });
    expect(ofType(plain.events(answered.id), 'harness.usage')).toMatchObject([
      { harness: 'codex', model: 'gpt-6-luna' },
    ]);
    const thread = await engine.manager.getThread(run.id);
    expect(thread?.counters.usage).toMatchObject({ inputTokens: 5, outputTokens: 2 });
  });

  it.each([
    ['a transport failure', failing('HARNESS_TRANSPORT_FAILED'), 'HARNESS_TRANSPORT_FAILED'],
    [
      'delivery uncertainty',
      failing('HARNESS_TURN_FAILED', { accepted: true, submission: 'delivery-uncertain' }),
      'HARNESS_DELIVERY_UNCERTAIN',
    ],
    [
      'a quota refusal after a command',
      failing('HARNESS_QUOTA_EXHAUSTED', {
        accepted: true,
        submission: 'delivery-uncertain',
        items: [{ id: 'c1', type: 'command', summary: 'rm -rf build', exitCode: 0 }],
      }),
      'HARNESS_QUOTA_EXHAUSTED',
    ],
    [
      'a sign-in refusal after a file change',
      failing('HARNESS_NOT_AUTHENTICATED', {
        items: [{ id: 'f1', type: 'file-change', summary: 'edit a.txt' }],
      }),
      'HARNESS_NOT_AUTHENTICATED',
    ],
    [
      'a quota refusal after a tool call',
      failing('HARNESS_QUOTA_EXHAUSTED', {
        items: [{ id: 't1', type: 'tool-call', summary: 'mcp: lights' }],
      }),
      'HARNESS_QUOTA_EXHAUSTED',
    ],
    ['an unsupported policy', failing('HARNESS_UNSUPPORTED_POLICY'), 'HARNESS_TURN_FAILED'],
  ])('never falls back after %s', async (_, turn, code) => {
    const engine = await createTestEngine();
    engine.ports.harness.script([turn]);
    const claude = withClaude(engine);
    const version = engine.publish(inference(chain()));
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.status).toBe('failed');
    expect(run.failure?.code).toBe(code);
    expect(claude.started).toEqual([]);
    expect(engine.eventTypes(run.id)).not.toContain('harness.fallback');
  });

  it('never falls back after a timeout or a cancel', async () => {
    const engine = await createTestEngine();
    const claude = withClaude(engine);
    engine.ports.harness.script([{ finalText: 'slow', delayMs: 2_000 }]);
    const timed = engine.publish(inference({ ...chain(), timeoutSeconds: 1 }));
    const timedOut = await engine.runToIdle(timed.loopId, { task: 'x' });
    expect(timedOut.failure?.code).toBe('INFERENCE_TIMEOUT');
    engine.ports.harness.script([{ finalText: 'slow', delayMs: 300 }]);
    const cancelled = engine.publish({ ...inference(chain()), name: 'Cancelled' });
    const run = await engine.start(cancelled.loopId, { task: 'x' });
    while (!engine.eventTypes(run.id).includes('harness.turn'))
      await new Promise((resolve) => setTimeout(resolve, 5));
    await engine.manager.cancel(run.id);
    expect((await engine.settle(run.id)).status).toBe('cancelled');
    expect(claude.started).toEqual([]);
  });

  it('keeps structured-output repair on the fallback session and never falls back for a mismatch', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED')]);
    const claude = withClaude(engine, [{ finalText: 'nope' }, { finalText: 'still nope' }]);
    const version = engine.publish(
      inference({
        ...chain(),
        output: {
          schema: { jsonSchema: { type: 'object' }, native: false, repair: { maxAttempts: 1 } },
        },
      }),
    );
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.failure?.code).toBe('OUTPUT_SCHEMA_MISMATCH');
    expect(claude.resumed).toHaveLength(1);
    expect(claude.resumed[0]?.sessionId).toBe('fake-claude-session-1');
    expect(ofType(engine.events(run.id), 'harness.turn').at(-1)).toMatchObject({
      harness: 'claude',
      promptKind: 'repair',
      fallbackIndex: 0,
    });
  });

  it('reports every code when the whole chain is unavailable', async () => {
    const engine = await createTestEngine();
    withClaude(engine, [failing('HARNESS_NOT_AUTHENTICATED')]);
    const version = engine.publish(
      inference({
        ...chain(),
        fallback: [
          { harness: 'claude', model: 'claude-sonnet-5-5', effort: 'medium' },
          { harness: 'codex', model: 'gpt-6-sol' },
        ],
      }),
    );
    engine.ports.harness.script([
      failing('HARNESS_QUOTA_EXHAUSTED'),
      failing('HARNESS_NOT_INSTALLED'),
    ]);
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.failure).toMatchObject({
      code: 'HARNESS_NOT_INSTALLED',
      details: {
        fallback: [
          { harness: 'codex', model: 'gpt-6-luna', code: 'HARNESS_QUOTA_EXHAUSTED' },
          { harness: 'claude', model: 'claude-sonnet-5-5', code: 'HARNESS_NOT_AUTHENTICATED' },
          { harness: 'codex', model: 'gpt-6-sol', code: 'HARNESS_NOT_INSTALLED' },
        ],
      },
    });
    expect(ofType(engine.events(run.id), 'harness.fallback').map((event) => event.reason)).toEqual([
      'HARNESS_QUOTA_EXHAUSTED',
      'HARNESS_NOT_AUTHENTICATED',
    ]);
  });

  it('falls back when the harness is not configured or its model is unavailable', async () => {
    const engine = await createTestEngine();
    const claude = withClaude(engine, [{ finalText: 'a' }, { finalText: 'b' }]);
    delete engine.ports.harnesses.codex;
    const missing = engine.publish(inference(chain()));
    expect((await engine.runToIdle(missing.loopId, { task: 'x' })).status).toBe('succeeded');
    engine.ports.harnesses.codex = engine.ports.harness;
    engine.ports.modelCatalog.entries.push({
      harness: 'codex',
      model: 'gpt-gone',
      source: 'harness',
      displayName: 'gone',
      efforts: ['low'],
      defaultEffort: 'low',
      enabled: true,
      availability: { state: 'missing', checkedAt: '2026-12-31T00:00:00.000Z', reason: 'gone' },
    });
    const unavailable = engine.publish({
      ...inference({ ...chain(), model: 'gpt-gone' }),
      name: 'Gone',
    });
    const run = await engine.runToIdle(unavailable.loopId, { task: 'x' });
    expect(run.status).toBe('succeeded');
    expect(ofType(engine.events(run.id), 'harness.fallback')).toMatchObject([
      { reason: 'MODEL_UNAVAILABLE', from: { harness: 'codex', model: 'gpt-gone' } },
    ]);
    expect(engine.ports.harness.started).toEqual([]);
    expect(claude.started).toHaveLength(2);
  });

  it('refuses an Ollama fallback for a step that selects servers', async () => {
    const engine = await createTestEngine({ ownerTools: () => Promise.resolve(owner) });
    engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED')]);
    const ollama = new FakeHarness([], 'ollama');
    engine.ports.harnesses.ollama = ollama;
    engine.ports.modelCatalog.entries.push({
      harness: 'ollama',
      model: 'qwen:tag',
      source: 'harness',
      displayName: 'qwen',
      efforts: ['none'],
      defaultEffort: 'none',
      enabled: true,
    });
    const version = engine.publish(
      inference(
        { ...chain(), fallback: [{ harness: 'ollama', model: 'qwen:tag', effort: 'none' }] },
        { tools: { mcpServers: ['files'] } },
      ),
    );
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.failure).toMatchObject({
      code: 'EVALUATION_INVALID_CONFIGURATION',
      details: {
        code: 'TOOL_ACCESS_UNSUPPORTED',
        fallback: [
          { harness: 'codex', code: 'HARNESS_QUOTA_EXHAUSTED' },
          { harness: 'ollama', code: 'EVALUATION_INVALID_CONFIGURATION' },
        ],
      },
    });
    expect(ollama.started).toEqual([]);
  });

  it('restarts the chain from the step harness when a failed run resumes', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED')]);
    const claude = withClaude(engine, [failing('HARNESS_NOT_INSTALLED')]);
    const version = engine.publish(inference(chain()));
    const failed = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(failed.failure).toMatchObject({ code: 'HARNESS_NOT_INSTALLED', resumable: true });
    engine.ports.harness.script([{ finalText: 'primary again' }]);
    await engine.manager.resume(failed.id);
    const resumed = await engine.settle(failed.id);
    expect(resumed.status).toBe('succeeded');
    expect(engine.ports.harness.started).toHaveLength(2);
    expect(claude.started).toHaveLength(1);
    const thread = await engine.manager.getThread(failed.id);
    expect(thread?.outputs['infer']?.value).toBe('primary again');
  });

  it('moves through every eligible entry in order', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED')]);
    const claude = withClaude(engine, [
      failing('HARNESS_QUOTA_EXHAUSTED', { accepted: true, submission: 'delivery-uncertain' }),
    ]);
    const version = engine.publish(
      inference({
        ...chain(),
        fallback: [...chain().fallback, { harness: 'codex', model: 'gpt-6-sol' }],
      }),
    );
    // Claude accepted the turn, then refused it for quota with no item: the next entry runs.
    engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED'), { finalText: 'sol' }]);
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.status).toBe('succeeded');
    expect(claude.started).toHaveLength(1);
    expect(ofType(engine.events(run.id), 'harness.fallback')).toHaveLength(2);
  });
});

describe('fallback reasons', () => {
  it.each([
    [new RunFailureError('HARNESS_QUOTA_EXHAUSTED', 'x'), 'HARNESS_QUOTA_EXHAUSTED'],
    [
      new RunFailureError('HARNESS_TURN_FAILED', 'x', {
        details: { adapterCode: 'HARNESS_CLI_INCOMPATIBLE' },
      }),
      'HARNESS_CLI_INCOMPATIBLE',
    ],
    [
      new RunFailureError('EVALUATION_UNAVAILABLE', 'x', {
        details: { code: 'MODEL_UNAVAILABLE' },
      }),
      'MODEL_UNAVAILABLE',
    ],
    [
      new RunFailureError('EVALUATION_UNAVAILABLE', 'x', { details: { code: 'MODEL_DISABLED' } }),
      undefined,
    ],
    [new RunFailureError('HARNESS_TURN_FAILED', 'x', { details: 'opaque' }), undefined],
    [new RunFailureError('INFERENCE_TIMEOUT', 'x'), undefined],
    [new Error('plain'), undefined],
  ] as const)('classifies %s', (error, reason) => {
    expect(fallbackReason(error)).toBe(reason);
  });
});

describe('recovered turns across a fallback', () => {
  const base = { runId: fakeUlid('run'), ts: '2026-12-31T00:00:00.000Z' };
  const visitId = `${base.runId}:1`;
  const started = RunEventSchema.parse({
    ...base,
    seq: 1,
    type: 'node.started',
    nodeId: 'infer',
    kind: 'inference',
    attempt: 1,
    configHash: 'hash',
  });
  const turn = (seq: number, harness: HarnessId, fallbackIndex?: number) =>
    RunEventSchema.parse({
      ...base,
      seq,
      type: 'harness.turn',
      nodeId: 'infer',
      visitId,
      turnId: fakeUlid(`turn-${seq}`),
      harness,
      promptKind: 'authored',
      prompt: 'Do x.',
      instructions: 'Be brief.',
      tools: { configured: 'inherit', mcpServers: [] },
      ...(fallbackIndex !== undefined ? { fallbackIndex } : {}),
    });
  const fallback = RunEventSchema.parse({
    ...base,
    seq: 3,
    type: 'harness.fallback',
    nodeId: 'infer',
    visitId,
    reason: 'HARNESS_QUOTA_EXHAUSTED',
    from: { harness: 'codex', model: 'gpt-6-luna' },
    to: { harness: 'claude', model: 'claude-sonnet-5-5' },
    fallbackIndex: 0,
  });

  it('settles the refused attempt at the switch and keeps the next turn binding', () => {
    expect(visitTurn([started, turn(2, 'codex'), fallback], 'infer').pending).toBeUndefined();
    const pending = visitTurn(
      [started, turn(2, 'codex'), fallback, turn(4, 'claude', 0)],
      'infer',
    ).pending;
    expect(pending?.turn).toMatchObject({
      harness: 'claude',
      fallbackIndex: 0,
      instructions: 'Be brief.',
      tools: { configured: 'inherit', mcpServers: [] },
    });
    expect(provenance({ ...pending!, intentUnconfirmed: true }).retry).toMatchObject({
      harness: 'claude',
      fallbackIndex: 0,
      instructions: 'Be brief.',
    });
  });

  it('stops the chain when a fallback entry cannot resolve its model or effort', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED')]);
    const claude = withClaude(engine);
    const version = engine.publish(
      inference({
        ...chain(),
        fallback: [
          { harness: 'claude', model: 'claude-sonnet-5-5' },
          { harness: 'codex', model: 'gpt-6-sol' },
        ],
      }),
    );
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.failure).toMatchObject({
      code: 'EVALUATION_INVALID_CONFIGURATION',
      details: { code: 'EFFORT_UNRESOLVED' },
    });
    expect(claude.started).toEqual([]);
    expect(engine.ports.harness.started).toHaveLength(1);
  });
});

describe('pins across runs and internal faults', () => {
  it('lets a subloop child inherit the parent pinned tool settings', async () => {
    let current: OwnerToolSettings = owner;
    const engine = await createTestEngine({
      maxConcurrentRuns: 2,
      ownerTools: () => Promise.resolve(current),
    });
    const child = engine.publish({
      ...inference({ tools: { mcpServers: ['files'] } }),
      name: 'Child tools',
    });
    const parent = engine.publish(
      singleNodeLoop('Parent tools', {
        id: 'sub',
        kind: 'subloop',
        label: 'Sub',
        config: { loopRef: { loopId: child.loopId } },
      }),
    );
    const started = await engine.start(parent.loopId, { task: 'x' });
    current = { byHarness: {}, mcpServers: [] };
    const run = await engine.settle(started.id);
    expect(run.status).toBe('succeeded');
    const [kid] = await engine.ports.runs.listChildren(run.id);
    // The parent pins what its graph selects (the child's server); the child inherits that.
    const pinnedFiles = { byHarness: owner.byHarness, mcpServers: ['files'], servers: [files] };
    expect(run.pinned.tools).toEqual(pinnedFiles);
    expect(kid?.pinned.tools).toEqual(pinnedFiles);
    expect(engine.ports.harness.started[0]?.tools).toEqual({
      configured: 'isolated',
      mcpServers: [files],
    });
  });

  it('keeps the attempt list when a fallback adapter throws', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED')]);
    class Broken extends FakeHarness {
      override start(): never {
        throw new Error('adapter bug');
      }
    }
    withClaude(engine);
    engine.ports.harnesses.claude = new Broken([], 'claude');
    const version = engine.publish(inference(chain()));
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.failure).toMatchObject({
      code: 'HARNESS_TURN_FAILED',
      details: {
        fallback: [
          { harness: 'codex', code: 'HARNESS_QUOTA_EXHAUSTED' },
          { harness: 'claude', code: 'HARNESS_TURN_FAILED' },
        ],
      },
    });
  });
});

describe('repair turns keep their transport classification with the attempt chain', () => {
  // Characterises origin/main (92321e48c): a repair turn refused by transport before submission
  // keeps HARNESS_TRANSPORT_FAILED at run level (docs/06), resumable when the adapter marks it
  // retriable, and Resume resends exactly the recorded repair turn on the same session.
  for (const boundary of ['sync', 'stream'] as const)
    for (const retriable of [false, true])
      it(`classifies a ${boundary} repair refusal (retriable=${String(retriable)}) as on main`, async () => {
        const engine = await createTestEngine();
        class Repairing extends FakeHarness {
          refusals = 1;
          override resume(
            sessionId: string,
            request: Parameters<FakeHarness['resume']>[1],
            signal: AbortSignal,
          ) {
            if (this.refusals > 0) {
              this.refusals -= 1;
              const error = Object.assign(new Error('Transport failed'), {
                code: 'HARNESS_TRANSPORT_FAILED',
                retriable,
                submission: 'definitely-not-submitted',
              });
              if (boundary === 'sync') throw error;
              this.script([
                failing('HARNESS_TRANSPORT_FAILED', {
                  error: {
                    code: 'HARNESS_TRANSPORT_FAILED',
                    message: 'Transport failed',
                    retriable,
                  },
                }),
              ]);
            } else this.script([{ finalText: '42' }]);
            return super.resume(sessionId, request, signal);
          }
        }
        const harness = new Repairing([{ finalText: 'invalid first' }]);
        engine.ports.harnesses.codex = harness;
        const version = engine.publish(
          inference({
            output: { schema: { jsonSchema: { type: 'number' }, repair: { maxAttempts: 3 } } },
          }),
        );
        const run = await engine.runToIdle(version.loopId, { task: 'x' });
        expect(run.failure).toMatchObject({
          code: 'HARNESS_TRANSPORT_FAILED',
          resumable: retriable,
          inference: { promptKind: 'repair', submission: 'definitely-not-submitted' },
        });
        expect(engine.eventTypes(run.id)).not.toContain('harness.fallback');
        const repair = ofType(engine.events(run.id), 'harness.turn').at(-1)!;
        if (!retriable) {
          await expect(engine.manager.resume(run.id)).rejects.toBeDefined();
          return;
        }
        await engine.manager.resume(run.id);
        expect((await engine.settle(run.id)).status).toBe('succeeded');
        // A synchronous refusal never reached the fake's record; the resend always does.
        expect(harness.resumed.at(-1)?.request.turn.prompt).toBe(repair.prompt);
        expect(harness.resumed.at(-1)?.sessionId).toBe(repair.resumeSessionId);
        expect(harness.resumed).toHaveLength(boundary === 'sync' ? 1 : 2);
      });
});

describe('adapter evidence and the fallback guard (#906 QA-1, QA-2)', () => {
  const policyItem = {
    id: 'claude-policy',
    type: 'other' as const,
    summary: 'Claude account login; read-only built-in tools; no OS sandbox',
    inert: true as const,
  };

  it.each([
    ['HARNESS_QUOTA_EXHAUSTED', 'HARNESS_QUOTA_EXHAUSTED'],
    ['HARNESS_NOT_AUTHENTICATED', 'HARNESS_NOT_AUTHENTICATED'],
  ])(
    'lets a Claude primary fall back after its launch evidence and a %s refusal',
    async (code, reason) => {
      const engine = await createTestEngine();
      const claude = withClaude(engine, [
        failing(code, { accepted: true, submission: 'delivery-uncertain', items: [policyItem] }),
      ]);
      engine.ports.harness.script([{ finalText: 'from codex' }]);
      const version = engine.publish(
        inference({
          harness: 'claude',
          model: 'claude-sonnet-5-5',
          effort: 'low',
          harnessOptions: readOnly,
          fallback: [{ harness: 'codex', model: 'gpt-6-luna' }],
        }),
      );
      const run = await engine.runToIdle(version.loopId, { task: 'x' });
      expect(run.status).toBe('succeeded');
      expect(claude.started).toHaveLength(1);
      expect(ofType(engine.events(run.id), 'harness.fallback')).toMatchObject([
        { reason, from: { harness: 'claude' }, to: { harness: 'codex' } },
      ]);
      // The evidence still reaches the journal as progress.
      expect(ofType(engine.events(run.id), 'node.progress')[0]).toMatchObject({
        progress: { item: { id: 'claude-policy', type: 'other' } },
      });
    },
  );

  it.each([
    ['an undeclared other item', { id: 'o1', type: 'other' as const, summary: 'something' }],
    [
      'a running command',
      { id: 'c1', type: 'command' as const, summary: 'rm x', status: 'running' as const },
    ],
    [
      'a running search',
      { id: 's1', type: 'search' as const, summary: 'weather', status: 'running' as const },
    ],
  ])('still never falls back after %s', async (_, item) => {
    const engine = await createTestEngine();
    engine.ports.harness.script([
      failing('HARNESS_QUOTA_EXHAUSTED', {
        accepted: true,
        submission: 'delivery-uncertain',
        items: [item],
      }),
    ]);
    const claude = withClaude(engine);
    const version = engine.publish(inference(chain()));
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.failure?.code).toBe('HARNESS_QUOTA_EXHAUSTED');
    expect(claude.started).toEqual([]);
  });
});

describe('recovery on a fallback entry (#906 review P1-1, P3-1)', () => {
  const CONTINUE =
    'The previous turn was interrupted before GraphGoblin recorded its result. Continue the task from where you left off and finish it.';
  const refusal = () =>
    Object.assign(new Error('Transport failed'), {
      code: 'HARNESS_TRANSPORT_FAILED',
      retriable: true,
      submission: 'definitely-not-submitted',
    });
  /** A Claude fallback whose first resumed turn is refused before submission. */
  class RefusesFirstResume extends FakeHarness {
    refusals = 1;
    override resume(
      sessionId: string,
      request: Parameters<FakeHarness['resume']>[1],
      signal: AbortSignal,
    ) {
      if (this.refusals-- > 0) throw refusal();
      return super.resume(sessionId, request, signal);
    }
  }
  function claudeFallback(engine: TestEngine, turns: ScriptedTurn[]) {
    withClaude(engine);
    const claude = new RefusesFirstResume(turns, 'claude');
    engine.ports.harnesses.claude = claude;
    return claude;
  }

  it('resends a refused repair on the same fallback session, never a new authored task', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED')]);
    const claude = claudeFallback(engine, [{ finalText: 'not a number' }, { finalText: '42' }]);
    const version = engine.publish(
      inference({
        ...chain(),
        output: { schema: { jsonSchema: { type: 'number' }, repair: { maxAttempts: 2 } } },
      }),
    );
    const failed = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(failed.failure).toMatchObject({
      code: 'HARNESS_TRANSPORT_FAILED',
      resumable: true,
      inference: { promptKind: 'repair', submission: 'definitely-not-submitted' },
    });
    const repair = ofType(engine.events(failed.id), 'harness.turn').at(-1)!;
    expect(repair).toMatchObject({ harness: 'claude', promptKind: 'repair', fallbackIndex: 0 });
    await engine.manager.resume(failed.id);
    expect((await engine.settle(failed.id)).status).toBe('succeeded');
    expect(engine.ports.harness.started).toHaveLength(1);
    expect(claude.started).toHaveLength(1);
    expect(claude.resumed).toMatchObject([
      { sessionId: repair.resumeSessionId, request: { turn: { prompt: repair.prompt } } },
    ]);
    const turns = ofType(engine.events(failed.id), 'harness.turn');
    expect(turns.filter((turn) => turn.promptKind === 'authored')).toHaveLength(2);
    expect(turns.at(-1)).toMatchObject({ turnId: repair.turnId, harness: 'claude' });
  });

  it('resends a refused continuation on the same fallback session', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED')]);
    const claude = claudeFallback(engine, [
      // Accepted, then interrupted by a transport failure: the work may have run.
      failing('HARNESS_TRANSPORT_FAILED', {
        error: { code: 'HARNESS_TRANSPORT_FAILED', message: 'stream dropped', retriable: true },
        accepted: true,
        submission: 'delivery-uncertain',
      }),
      { finalText: 'finished' },
    ]);
    const version = engine.publish(inference(chain()));
    const interrupted = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(interrupted.failure).toMatchObject({
      code: 'HARNESS_TRANSPORT_FAILED',
      resumable: true,
    });
    // The continuation is refused before it reaches Claude.
    await engine.manager.resume(interrupted.id);
    const refused = await engine.settle(interrupted.id);
    expect(refused.failure).toMatchObject({
      resumable: true,
      inference: { promptKind: 'continuation', submission: 'definitely-not-submitted' },
    });
    await engine.manager.resume(interrupted.id);
    expect((await engine.settle(interrupted.id)).status).toBe('succeeded');
    expect(engine.ports.harness.started).toHaveLength(1);
    expect(claude.started).toHaveLength(1);
    expect(claude.resumed.map((call) => call.request.turn.prompt)).toEqual([CONTINUE]);
    const thread = await engine.manager.getThread(interrupted.id);
    expect(thread?.outputs['infer']?.value).toBe('finished');
  });

  it('fails loudly when a recorded turn names an entry the pinned step lacks', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED')]);
    withClaude(engine, [failing('HARNESS_NOT_INSTALLED')]);
    const version = engine.publish(inference(chain()));
    const failed = await engine.runToIdle(version.loopId, { task: 'x' });
    // Damage the history: the recorded fallback turn names an entry the step does not have.
    const turn = ofType(engine.events(failed.id), 'harness.turn').at(-1)!;
    (turn as { fallbackIndex?: number }).fallbackIndex = 2;
    (turn as { promptKind: string }).promptKind = 'repair';
    await engine.manager.resume(failed.id);
    const again = await engine.settle(failed.id);
    expect(again.failure?.code).toBe('INTERNAL_ERROR');
  });

  it.each([
    ['the same harness', { harness: 'codex', model: 'gpt-6-sol' }, 'codex'],
    ['another harness', { harness: 'claude', model: 'claude-sonnet-5-5', effort: 'low' }, 'claude'],
  ] as const)(
    'recovers a missing conversation on a fallback to %s with that entry, not the primary',
    async (_, entry, harnessId) => {
      const engine = await createTestEngine();
      const claude = withClaude(engine);
      const fallbackHarness = harnessId === 'codex' ? engine.ports.harness : claude;
      // The fallback answers, its repair finds the conversation gone, then the fresh visit answers.
      const fallbackTurns: ScriptedTurn[] = [
        { finalText: 'not a number' },
        failing('HARNESS_SESSION_MISSING', { submission: 'session-missing' }),
        { finalText: '7' },
      ];
      if (harnessId === 'codex')
        engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED'), ...fallbackTurns]);
      else {
        engine.ports.harness.script([failing('HARNESS_QUOTA_EXHAUSTED')]);
        claude.script(fallbackTurns);
      }
      const version = engine.publish(
        inference({
          model: 'gpt-6-luna',
          harnessOptions: readOnly,
          fallback: [entry],
          output: { schema: { jsonSchema: { type: 'number' }, repair: { maxAttempts: 1 } } },
        }),
      );
      const failed = await engine.runToIdle(version.loopId, { task: 'x' });
      expect(failed.failure).toMatchObject({
        code: 'HARNESS_SESSION_MISSING',
        missingSession: { harness: harnessId, model: entry.model, fallbackIndex: 0 },
      });
      const failureSeq = engine
        .events(failed.id)
        .findLast((event) => event.type === 'run.failed')!.seq;
      await engine.manager.recoverSession(failed.id, 'infer', failureSeq);
      expect((await engine.settle(failed.id)).status).toBe('succeeded');
      // The fresh conversation starts on the fallback entry with its own model.
      expect(fallbackHarness.started.at(-1)).toMatchObject({ model: entry.model });
      expect(ofType(engine.events(failed.id), 'harness.turn').at(-1)).toMatchObject({
        harness: harnessId,
        fallbackIndex: 0,
        promptKind: 'authored',
      });
    },
  );
});

describe('instruction length bound (#906 review P3-8)', () => {
  it('refuses rendered instructions over the bound before any provider work', async () => {
    const engine = await createTestEngine();
    const version = engine.publish(
      inference({ instructions: { template: '{{ trigger.payload.task }}' } }),
    );
    const run = await engine.runToIdle(version.loopId, { task: 'x'.repeat(16_001) });
    expect(run.failure).toMatchObject({
      code: 'TEMPLATE_ERROR',
      resumable: false,
      details: { boundary: 'inference.instructions.template', length: 16_001, max: 16_000 },
    });
    expect(engine.ports.harness.started).toEqual([]);
    expect(engine.eventTypes(run.id)).not.toContain('harness.turn');
    const fits = await engine.runToIdle(version.loopId, { task: 'x'.repeat(16_000) });
    expect(fits.status).toBe('succeeded');
  });
});

describe('pinned server definitions (#906 review P2-1)', () => {
  it('pins only the servers the run graph selects and keeps them out of the log', async () => {
    const secretish = { ...files, env: { FILES_ROOT: '/srv/private' } };
    const engine = await createTestEngine({
      ownerTools: () => Promise.resolve({ byHarness: {}, mcpServers: [ha, secretish] }),
    });
    const version = engine.publish(inference({ tools: { mcpServers: ['home-assistant'] } }));
    const run = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(run.pinned.tools).toEqual({
      byHarness: {},
      mcpServers: ['home-assistant'],
      servers: [ha],
    });
    const log = JSON.stringify(engine.events(run.id));
    expect(log).not.toContain('/usr/local/bin/ha-mcp');
    expect(log).not.toContain('/srv/private');
    expect(engine.events(run.id)[0]).toMatchObject({
      type: 'run.queued',
      pinned: { tools: { byHarness: {}, mcpServers: ['home-assistant'] } },
    });
    const snapshot = await engine.manager.getSnapshot(run.id);
    expect(snapshot.pinned.tools).toEqual({ byHarness: {}, mcpServers: ['home-assistant'] });
  });

  it('pins the union of the root and subloop selections for a parent', async () => {
    const engine = await createTestEngine({
      maxConcurrentRuns: 2,
      ownerTools: () => Promise.resolve({ byHarness: {}, mcpServers: [ha, files] }),
    });
    const child = engine.publish({
      ...inference({ tools: { mcpServers: ['files'] } }),
      name: 'Child selects files',
    });
    const parent = engine.publish({
      ...singleNodeLoop('Parent selects ha', {
        id: 'sub',
        kind: 'subloop',
        label: 'Sub',
        config: { loopRef: { loopId: child.loopId } },
      }),
      settings: { tools: { mcpServers: ['home-assistant'] } },
    });
    const run = await engine.runToIdle(parent.loopId, { task: 'x' });
    expect(run.pinned.tools.mcpServers).toEqual(['home-assistant', 'files']);
    const [kid] = await engine.ports.runs.listChildren(run.id);
    // The child narrows to what its own graph selects.
    expect(kid?.pinned.tools).toEqual({ byHarness: {}, mcpServers: ['files'], servers: [files] });
  });
});

describe('a recovered turn after a fresh-session choice (#906 review round 2, P2-A)', () => {
  const CONTINUE =
    'The previous turn was interrupted before GraphGoblin recorded its result. Continue the task from where you left off and finish it.';
  const numberSchema = {
    output: { schema: { jsonSchema: { type: 'number' }, repair: { maxAttempts: 1 } } },
  };
  const missing = () => failing('HARNESS_SESSION_MISSING', { submission: 'session-missing' });
  /** Accepted, ran a command, then the stream dropped: the work may have taken effect. */
  const interrupted = () =>
    failing('HARNESS_TRANSPORT_FAILED', {
      error: { code: 'HARNESS_TRANSPORT_FAILED', message: 'stream dropped', retriable: true },
      accepted: true,
      submission: 'delivery-uncertain',
      items: [{ id: 'c1', type: 'command', summary: 'touch effect', exitCode: 0 }],
    });
  class RefusesFirstResume extends FakeHarness {
    refusals = 1;
    override resume(
      sessionId: string,
      request: Parameters<FakeHarness['resume']>[1],
      signal: AbortSignal,
    ) {
      if (this.refusals-- > 0)
        throw Object.assign(new Error('Transport failed'), {
          code: 'HARNESS_TRANSPORT_FAILED',
          retriable: true,
          submission: 'definitely-not-submitted',
        });
      return super.resume(sessionId, request, signal);
    }
  }
  async function recoverFresh(engine: TestEngine, runId: string) {
    const failureSeq = engine.events(runId).findLast((event) => event.type === 'run.failed')!.seq;
    await engine.manager.recoverSession(runId, 'infer', failureSeq);
    return engine.settle(runId);
  }

  it('continues an interrupted fallback turn on its own harness and session after a fresh choice on the primary', async () => {
    const engine = await createTestEngine();
    // Visit: the primary answers badly, its repair finds the conversation gone.
    engine.ports.harness.script([
      { finalText: 'nope' },
      missing(),
      failing('HARNESS_QUOTA_EXHAUSTED'),
    ]);
    const claude = withClaude(engine, [interrupted(), { finalText: '5' }]);
    const version = engine.publish(inference({ ...chain(), ...numberSchema }));
    const failed = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(failed.failure).toMatchObject({
      code: 'HARNESS_SESSION_MISSING',
      missingSession: { harness: 'codex' },
    });
    // Fresh visit on the primary: quota, so Claude runs a command and is interrupted.
    const dropped = await recoverFresh(engine, failed.id);
    expect(dropped.failure).toMatchObject({ code: 'HARNESS_TRANSPORT_FAILED', resumable: true });
    const claudeSession = ofType(engine.events(failed.id), 'harness.session').at(-1)!.sessionId;
    const codexResumes = engine.ports.harness.resumed.length;
    await engine.manager.resume(failed.id);
    expect((await engine.settle(failed.id)).status).toBe('succeeded');
    expect(claude.resumed).toMatchObject([
      { sessionId: claudeSession, request: { turn: { prompt: CONTINUE } } },
    ]);
    // Never codex.resume(<claude session>), never a fresh authored re-run on Claude.
    expect(engine.ports.harness.resumed).toHaveLength(codexResumes);
    expect(claude.started).toHaveLength(1);
  });

  it('retries a refused repair on its own later entry, not the fresh entry', async () => {
    const engine = await createTestEngine();
    withClaude(engine);
    const claude = engine.ports.harnesses.claude as FakeHarness;
    // Claude (entry 0): answers badly, its repair loses the conversation, then quota after the fresh choice.
    claude.script([{ finalText: 'nope' }, missing(), failing('HARNESS_QUOTA_EXHAUSTED')]);
    const codex = new RefusesFirstResume(
      [failing('HARNESS_QUOTA_EXHAUSTED'), { finalText: 'nope' }, { finalText: '9' }],
      'codex',
    );
    engine.ports.harnesses.codex = codex;
    const version = engine.publish(
      inference({
        ...chain(),
        ...numberSchema,
        fallback: [
          { harness: 'claude', model: 'claude-sonnet-5-5', effort: 'low' },
          { harness: 'codex', model: 'gpt-6-sol' },
        ],
      }),
    );
    const failed = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(failed.failure).toMatchObject({
      code: 'HARNESS_SESSION_MISSING',
      missingSession: { harness: 'claude', fallbackIndex: 0 },
    });
    // Fresh visit on entry 0: quota, so entry 1 answers badly and its repair is refused.
    const refused = await recoverFresh(engine, failed.id);
    expect(refused.failure).toMatchObject({
      resumable: true,
      inference: { promptKind: 'repair', submission: 'definitely-not-submitted' },
    });
    const repair = ofType(engine.events(failed.id), 'harness.turn').at(-1)!;
    expect(repair).toMatchObject({ harness: 'codex', fallbackIndex: 1, promptKind: 'repair' });
    const claudeCalls = claude.started.length + claude.resumed.length;
    await engine.manager.resume(failed.id);
    expect((await engine.settle(failed.id)).status).toBe('succeeded');
    expect(codex.resumed.at(-1)).toMatchObject({
      sessionId: repair.resumeSessionId,
      request: { model: 'gpt-6-sol', turn: { prompt: repair.prompt } },
    });
    expect(claude.started.length + claude.resumed.length).toBe(claudeCalls);
    expect(ofType(engine.events(failed.id), 'harness.turn').at(-1)).toMatchObject({
      turnId: repair.turnId,
      harness: 'codex',
      fallbackIndex: 1,
    });
  });

  it('keeps the fallback entry model when the fresh choice was on the same harness', async () => {
    const engine = await createTestEngine();
    engine.ports.harness.script([
      { finalText: 'nope' },
      missing(),
      failing('HARNESS_QUOTA_EXHAUSTED'),
      interrupted(),
      { finalText: '3' },
    ]);
    const version = engine.publish(
      inference({
        model: 'gpt-6-luna',
        harnessOptions: readOnly,
        fallback: [{ harness: 'codex', model: 'gpt-6-sol' }],
        ...numberSchema,
      }),
    );
    const failed = await engine.runToIdle(version.loopId, { task: 'x' });
    expect(failed.failure?.missingSession).toMatchObject({ model: 'gpt-6-luna' });
    await recoverFresh(engine, failed.id);
    const solSession = ofType(engine.events(failed.id), 'harness.session').at(-1)!;
    expect(solSession).toMatchObject({ model: 'gpt-6-sol' });
    await engine.manager.resume(failed.id);
    expect((await engine.settle(failed.id)).status).toBe('succeeded');
    expect(engine.ports.harness.resumed.at(-1)).toMatchObject({
      sessionId: solSession.sessionId,
      request: { model: 'gpt-6-sol', turn: { prompt: CONTINUE } },
    });
  });
});
