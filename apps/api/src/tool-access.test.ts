import { afterEach, describe, expect, it } from 'vitest';
import {
  CURRENT_DEFINITION_FORMAT,
  LoopDefinitionSchema,
  type LoopDefinition,
  type LoopIssue,
  type RunRecord,
} from '@graphgoblin/contracts';
import { readinessFailure } from '@graphgoblin/domain';
import { FakeHarness } from '@graphgoblin/engine/testing';
import { createTestApp, type TestApp } from './testing/test-app.js';

let t: TestApp | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const ha = { id: 'home-assistant', command: '/usr/local/bin/ha-mcp', args: ['--stdio'] };
const readOnly = { sandbox: 'read-only', approval: 'never' } as const;

function loop(
  config: Record<string, unknown>,
  settings: Record<string, unknown> = {},
  name = 'Tools',
): LoopDefinition {
  return LoopDefinitionSchema.parse({
    schemaVersion: CURRENT_DEFINITION_FORMAT,
    name,
    settings,
    nodes: [
      { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } },
      {
        id: 'think',
        kind: 'inference',
        label: 'Think',
        config: {
          model: 'gpt-6-luna',
          effort: 'high',
          harnessOptions: readOnly,
          prompt: { template: 'Go' },
          ...config,
        },
      },
      { id: 'done', kind: 'exit', label: 'Done', config: {} },
    ],
    edges: [
      { id: 'a', from: { node: 'start', port: 'out' }, to: { node: 'think' } },
      { id: 'b', from: { node: 'think', port: 'out' }, to: { node: 'done' } },
    ],
  });
}

async function open() {
  const claude = new FakeHarness([], 'claude');
  const codex = new FakeHarness([], 'codex');
  t = await createTestApp({ harnesses: { claude, codex } });
  return { app: t.app, claude, codex, t };
}

async function putSettings(body: Record<string, unknown>) {
  return t!.app.inject({ method: 'PUT', url: '/settings', payload: body });
}

async function createDraft(definition: LoopDefinition) {
  const response = await t!.app.inject({ method: 'POST', url: '/loops', payload: { definition } });
  expect(response.statusCode, response.body).toBe(201);
  return response.json<{ loop: { id: string }; draft: { id: string }; issues: LoopIssue[] }>();
}

const codes = (issues: LoopIssue[]) => issues.map((issue) => [issue.code, issue.path]);

describe('owner tool settings', () => {
  it('round-trips the tools key and refuses an invalid registry', async () => {
    await open();
    const tools = { byHarness: { codex: { configured: 'isolated' } }, mcpServers: [ha] };
    const saved = await putSettings({ tools });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json()).toMatchObject({ tools });
    expect((await t!.app.inject({ method: 'GET', url: '/settings' })).json()).toMatchObject({
      tools,
    });
    for (const invalid of [
      { mcpServers: [ha, ha] },
      { mcpServers: [{ ...ha, command: 'relative/ha-mcp' }] },
      { byHarness: { ollama: { configured: 'inherit' } } },
    ]) {
      const refused = await putSettings({ tools: invalid });
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toMatchObject({ code: 'VALIDATION_FAILED' });
    }
    expect((await t!.app.inject({ method: 'GET', url: '/settings' })).json()).toMatchObject({
      tools,
    });
  });
});

describe('tool access issues', () => {
  it('reports unknown servers on a draft save, blocks publication and refuses a manual start', async () => {
    await open();
    await putSettings({ tools: { mcpServers: [ha] } });
    const definition = loop(
      { tools: { mcpServers: ['home-assistant', 'gone'] } },
      { tools: { mcpServers: ['missing'] } },
    );
    const created = await createDraft(definition);
    expect(codes(created.issues.filter((issue) => issue.code === 'MCP_SERVER_UNKNOWN'))).toEqual([
      ['MCP_SERVER_UNKNOWN', 'settings.tools.mcpServers.0'],
      ['MCP_SERVER_UNKNOWN', 'config.tools.mcpServers.1'],
    ]);
    const validated = await t!.app.inject({
      method: 'POST',
      url: `/loops/${created.loop.id}/validate`,
      payload: { definition },
    });
    expect(validated.json()).toMatchObject({ publishable: false });
    const published = await t!.app.inject({
      method: 'POST',
      url: `/loops/${created.loop.id}/publish`,
    });
    expect(published.statusCode).toBe(422);
    expect(published.json()).toMatchObject({ code: 'LOOP_INVALID' });
    const started = await t!.app.inject({
      method: 'POST',
      url: `/loops/${created.loop.id}/runs`,
      payload: { allowDraft: true, versionId: created.draft.id },
    });
    expect(started.statusCode, started.body).toBe(422);
    expect(started.json()).toMatchObject({
      code: 'TOOL_ACCESS_INVALID',
      errors: expect.arrayContaining([
        expect.objectContaining({
          code: 'MCP_SERVER_UNKNOWN',
          path: 'settings.tools.mcpServers.0',
        }),
      ]),
    });
    // Declaring the servers fixes the loop without editing it.
    await putSettings({
      tools: { mcpServers: [ha, { ...ha, id: 'gone' }, { ...ha, id: 'missing' }] },
    });
    const fixed = await t!.app.inject({
      method: 'POST',
      url: `/loops/${created.loop.id}/validate`,
      payload: { definition },
    });
    expect(
      fixed.json<{ issues: LoopIssue[] }>().issues.filter((issue) => issue.code.startsWith('MCP_')),
    ).toEqual([]);
  });

  it('pins the settings at admission so the run uses the servers declared when it started', async () => {
    const { codex } = await open();
    await putSettings({ tools: { mcpServers: [ha] } });
    const id = await t!.publishLoop(loop({ tools: { mcpServers: ['home-assistant'] } }));
    const started = await t!.app.inject({ method: 'POST', url: `/loops/${id}/runs`, payload: {} });
    expect(started.statusCode, started.body).toBe(202);
    const run = started.json<{ run: RunRecord }>().run;
    expect(run.pinned.tools).toEqual({ byHarness: {}, mcpServers: [ha] });
    await t!.idle();
    expect(codex.started.at(-1)?.tools).toEqual({ configured: 'inherit', mcpServers: [ha] });
  });

  it('reports an Ollama fallback that cannot run the servers the loop selects', async () => {
    await open();
    await putSettings({ tools: { mcpServers: [ha] } });
    const created = await createDraft(
      loop(
        { fallback: [{ harness: 'ollama', model: 'qwen:tag', effort: 'none' }] },
        { tools: { mcpServers: ['home-assistant'] } },
      ),
    );
    expect(created.issues).toContainEqual(
      expect.objectContaining({
        code: 'TOOL_ACCESS_UNSUPPORTED',
        severity: 'error',
        nodeId: 'think',
        path: 'config.fallback.0.harness',
      }),
    );
  });
});

describe('fallback readiness and model checks', () => {
  const chain = { fallback: [{ harness: 'claude', model: 'claude-sonnet-5-5', effort: 'low' }] };

  it('passes readiness when any harness in the chain is ready, and refuses when none is', async () => {
    const { claude, codex } = await open();
    const id = await t!.publishLoop(loop(chain));
    codex.preflightResult = readinessFailure('codex', 'quota');
    const validated = await t!.app.inject({
      method: 'POST',
      url: `/loops/${id}/validate`,
      payload: { definition: loop(chain) },
    });
    expect(
      validated
        .json<{ issues: LoopIssue[] }>()
        .issues.filter((issue) => issue.code.startsWith('HARNESS_READINESS_')),
    ).toEqual([]);
    const started = await t!.app.inject({ method: 'POST', url: `/loops/${id}/runs`, payload: {} });
    expect(started.statusCode, started.body).toBe(202);
    await t!.idle();
    claude.preflightResult = readinessFailure('claude', 'auth');
    const refused = await t!.app.inject({ method: 'POST', url: `/loops/${id}/runs`, payload: {} });
    expect(refused.statusCode).toBe(422);
    expect(refused.json()).toMatchObject({ code: 'HARNESS_NOT_READY' });
    expect(
      codes(refused.json<{ errors: LoopIssue[] }>().errors).map(
        ([code, path]) => `${code} ${path}`,
      ),
    ).toEqual([
      'HARNESS_READINESS_QUOTA config.harness',
      'HARNESS_READINESS_AUTH config.fallback.0.harness',
    ]);
    const blocked = await t!.app.inject({
      method: 'POST',
      url: `/loops/${id}/validate`,
      payload: { definition: loop(chain) },
    });
    expect(blocked.json()).toMatchObject({ publishable: false });
  });

  it('reports a fallback entry model problem at its own path and rejects an explicit one on save', async () => {
    await open();
    const response = await t!.app.inject({
      method: 'POST',
      url: '/loops',
      payload: {
        definition: loop({
          fallback: [{ harness: 'claude', model: 'claude-unknown', effort: 'low' }],
        }),
      },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({
      code: 'EVALUATION_INVALID_CONFIGURATION',
      errors: expect.arrayContaining([
        expect.objectContaining({ code: 'MODEL_NOT_IN_CATALOG', path: 'config.fallback.0.model' }),
      ]),
    });
    const inherited = await createDraft(loop({ fallback: [{ harness: 'claude' }] }));
    expect(codes(inherited.issues)).toContainEqual(['MODEL_UNRESOLVED', 'config.fallback.0.model']);
  });
});

describe('fallback evidence through the run API', () => {
  it('exposes the switch, the answering harness and its usage in the run events', async () => {
    const { claude, codex } = await open();
    codex.script([
      {
        error: { code: 'HARNESS_QUOTA_EXHAUSTED', message: 'usage limit reached' },
        submission: 'definitely-not-submitted',
        items: [],
      },
    ]);
    claude.script([{ finalText: 'answer', usage: { inputTokens: 4 } }]);
    const id = await t!.publishLoop(
      loop({
        instructions: { template: 'Be brief.' },
        fallback: [{ harness: 'claude', model: 'claude-sonnet-5-5', effort: 'low' }],
      }),
    );
    const started = await t!.app.inject({ method: 'POST', url: `/loops/${id}/runs`, payload: {} });
    const run = started.json<{ run: RunRecord }>().run;
    await t!.idle();
    const events = await t!.app.inject({ method: 'GET', url: `/runs/${run.id}/events` });
    expect(events.statusCode, events.body).toBe(200);
    const items = (events.json<{ items: { type: string }[] }>().items ?? []) as Record<
      string,
      unknown
    >[];
    expect(items.filter((event) => event['type'] === 'harness.fallback')).toMatchObject([
      {
        reason: 'HARNESS_QUOTA_EXHAUSTED',
        from: { harness: 'codex', model: 'gpt-6-luna' },
        to: { harness: 'claude', model: 'claude-sonnet-5-5', effort: 'low' },
      },
    ]);
    expect(items.filter((event) => event['type'] === 'harness.turn')).toMatchObject([
      { harness: 'codex', instructions: 'Be brief.', tools: { configured: 'inherit' } },
      { harness: 'claude', fallbackIndex: 0, instructions: 'Be brief.' },
    ]);
    expect(items.filter((event) => event['type'] === 'harness.usage')).toMatchObject([
      { harness: 'claude', model: 'claude-sonnet-5-5', usage: { inputTokens: 4 } },
    ]);
    expect(claude.started[0]?.instructions).toBe('Be brief.');
  });
});
