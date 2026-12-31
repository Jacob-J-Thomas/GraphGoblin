import { describe, expect, it } from 'vitest';
import {
  MAX_INSTRUCTIONS_LENGTH,
  PublicRunPinSchema,
  PublicRunRecordSchema,
  publicRunPin,
  FallbackEntrySchema,
  FallbackReasonSchema,
  RunEventSchema,
  RunPinSchema,
  GatewayMcpServerSchema,
  InferenceConfigSchema,
  LoopDefinitionSchema,
  LoopSettingsSchema,
  LoopToolSettingsSchema,
  McpServerIdSchema,
  OwnerToolSettingsSchema,
  ReportedMcpServerSchema,
  StepToolAccessSchema,
  ToolConfiguredSchema,
  TurnToolEvidenceSchema,
  fallbackPolicyIssues,
  fieldMeta,
  harnessPolicyIssues,
} from './index.js';
import { minimalLoop, samplePin } from './testing/index.js';

const issuePaths = (result: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
  result.success ? [] : result.error!.issues.map((issue) => issue.path.join('.'));

const server = { id: 'home-assistant', command: '/usr/local/bin/ha-mcp' };

describe('MCP server ids', () => {
  it.each(['a', 'github', 'home-assistant', 'x1-2', 'a'.repeat(63)])('admits %s', (id) => {
    expect(McpServerIdSchema.parse(id)).toBe(id);
  });
  it.each(['', 'GitHub', 'git_hub', 'a__b', '1server', '-server', 'a.b', 'a b', 'a'.repeat(64)])(
    'refuses %j, which is not one Codex key segment and Claude tool prefix',
    (id) => {
      expect(McpServerIdSchema.safeParse(id).success).toBe(false);
    },
  );
});

describe('gateway MCP servers', () => {
  it('defaults args and keeps optional fields absent', () => {
    expect(GatewayMcpServerSchema.parse(server)).toEqual({ ...server, args: [] });
  });

  it.each([
    '/opt/mcp/server',
    'C:\\Tools\\mcp.exe',
    'D:/tools/mcp.exe',
    '\\\\host\\share\\mcp.exe',
  ])('admits the absolute command %s', (command) => {
    expect(GatewayMcpServerSchema.safeParse({ ...server, command }).success).toBe(true);
  });

  it.each(['', 'ha-mcp', './ha-mcp', 'C:relative', '/bin/a\0b'])(
    'refuses the command %j',
    (command) => {
      expect(issuePaths(GatewayMcpServerSchema.safeParse({ ...server, command }))).toContain(
        'command',
      );
    },
  );

  it('admits the full shape and bounds every field', () => {
    const full = {
      ...server,
      args: ['--port', '8123'],
      env: { HA_URL: 'http://ha.local:8123', _private: 'x' },
      startupTimeoutSeconds: 600,
      toolTimeoutSeconds: 3600,
    };
    expect(GatewayMcpServerSchema.parse(full)).toEqual(full);
    for (const [change, path] of [
      [{ args: Array.from({ length: 65 }, () => 'a') }, 'args'],
      [{ args: ['a'.repeat(4097)] }, 'args.0'],
      [{ args: ['a\0'] }, 'args.0'],
      [{ env: { '1BAD': 'x' } }, 'env.1BAD'],
      [{ env: { 'HAS-DASH': 'x' } }, 'env.HAS-DASH'],
      [{ env: { OK: 'a\0' } }, 'env.OK'],
      [{ env: Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`V${i}`, 'x'])) }, 'env'],
      [{ startupTimeoutSeconds: 0 }, 'startupTimeoutSeconds'],
      [{ startupTimeoutSeconds: 601 }, 'startupTimeoutSeconds'],
      [{ toolTimeoutSeconds: 3601 }, 'toolTimeoutSeconds'],
      [{ toolTimeoutSeconds: 1.5 }, 'toolTimeoutSeconds'],
      [{ id: 'Bad' }, 'id'],
      [{ url: 'https://example.com' }, ''],
    ] as const)
      expect(issuePaths(GatewayMcpServerSchema.safeParse({ ...full, ...change }))).toContain(path);
  });

  it('documents that env values are plain settings, not secrets', () => {
    const description = fieldMeta(GatewayMcpServerSchema.shape.env).description;
    expect(description).toMatch(/plain Settings/);
    expect(description).toMatch(/run APIs never return them/);
    expect(description).toMatch(/Not for secrets/);
  });
});

describe('owner, loop and step tool settings', () => {
  it('admits exactly inherit and isolated', () => {
    expect(ToolConfiguredSchema.options).toEqual(['inherit', 'isolated']);
    expect(ToolConfiguredSchema.safeParse('none').success).toBe(false);
  });

  it('defaults owner settings to no per-harness choice and an empty registry', () => {
    expect(OwnerToolSettingsSchema.parse({})).toEqual({ byHarness: {}, mcpServers: [] });
    const owner = {
      byHarness: { codex: { configured: 'inherit' }, claude: { configured: 'isolated' } },
      mcpServers: [server, { ...server, id: 'github', args: ['stdio'] }],
    };
    expect(OwnerToolSettingsSchema.parse(owner)).toEqual({
      ...owner,
      mcpServers: [{ ...server, args: [] }, owner.mcpServers[1]],
    });
  });

  it('refuses repeated server ids, Ollama keys, unknown keys and an oversized registry', () => {
    expect(issuePaths(OwnerToolSettingsSchema.safeParse({ mcpServers: [server, server] }))).toEqual(
      ['mcpServers.1.id'],
    );
    expect(
      OwnerToolSettingsSchema.safeParse({ byHarness: { ollama: { configured: 'inherit' } } })
        .success,
    ).toBe(false);
    expect(
      OwnerToolSettingsSchema.safeParse({ byHarness: { codex: { configured: 'all' } } }).success,
    ).toBe(false);
    expect(OwnerToolSettingsSchema.safeParse({ servers: [] }).success).toBe(false);
    expect(
      OwnerToolSettingsSchema.safeParse({
        mcpServers: Array.from({ length: 33 }, (_, i) => ({ ...server, id: `s${i}` })),
      }).success,
    ).toBe(false);
  });

  it('keeps loop tools optional so existing definitions parse and export unchanged', () => {
    expect(LoopSettingsSchema.parse({})).not.toHaveProperty('tools');
    expect(LoopDefinitionSchema.parse(minimalLoop()).settings).not.toHaveProperty('tools');
    const tools = { byHarness: { claude: { configured: 'isolated' } }, mcpServers: ['github'] };
    expect(LoopSettingsSchema.parse({ tools }).tools).toEqual(tools);
    expect(LoopToolSettingsSchema.parse({})).toEqual({});
  });

  it('refuses repeated or oversized loop and step selections', () => {
    for (const schema of [LoopToolSettingsSchema, StepToolAccessSchema]) {
      expect(issuePaths(schema.safeParse({ mcpServers: ['a', 'b', 'a'] }))).toEqual([
        'mcpServers.2',
      ]);
      expect(
        schema.safeParse({ mcpServers: Array.from({ length: 33 }, (_, i) => `s${i}`) }).success,
      ).toBe(false);
      expect(schema.safeParse({ mcpServers: ['Bad'] }).success).toBe(false);
      expect(schema.safeParse({ plugins: [] }).success).toBe(false);
    }
    expect(StepToolAccessSchema.parse({ mcpServers: [] })).toEqual({ mcpServers: [] });
  });

  it('records per-turn evidence and bounded provider reports', () => {
    const evidence = { configured: 'inherit', mcpServers: ['home-assistant'] };
    expect(TurnToolEvidenceSchema.parse(evidence)).toEqual(evidence);
    expect(TurnToolEvidenceSchema.safeParse({ ...evidence, reported: [] }).success).toBe(false);
    expect(ReportedMcpServerSchema.parse({ name: 'claude.ai Gmail', status: 'connected' })).toEqual(
      { name: 'claude.ai Gmail', status: 'connected' },
    );
    expect(ReportedMcpServerSchema.safeParse({ name: '', status: 'x' }).success).toBe(false);
  });
});

describe('inference tools, instructions and fallback', () => {
  const codex = { prompt: { template: 'Go.' } };
  const claudeReady = { harnessOptions: { sandbox: 'read-only', approval: 'never' } } as const;

  it('admits tools and instructions on Codex and Claude steps', () => {
    for (const harness of ['codex', 'claude'] as const) {
      const parsed = InferenceConfigSchema.parse({
        ...codex,
        ...claudeReady,
        harness,
        instructions: { template: 'Use {{ vars.topic }}.' },
        tools: { configured: 'isolated', mcpServers: ['home-assistant'] },
      });
      expect(parsed.tools).toEqual({ configured: 'isolated', mcpServers: ['home-assistant'] });
      expect(parsed.instructions).toEqual({ template: 'Use {{ vars.topic }}.' });
    }
    expect(InferenceConfigSchema.safeParse({ ...codex, instructions: {} }).success).toBe(false);
  });

  it('admits Claude web search now that WebSearch and WebFetch back it', () => {
    expect(
      InferenceConfigSchema.safeParse({
        ...codex,
        harness: 'claude',
        harnessOptions: { sandbox: 'read-only', webSearch: true },
      }).success,
    ).toBe(true);
  });

  it('admits ordered fallbacks that every harness in the chain supports', () => {
    const parsed = InferenceConfigSchema.parse({
      ...codex,
      ...claudeReady,
      model: 'gpt-6-luna',
      tools: { mcpServers: ['home-assistant'] },
      instructions: { template: 'Be brief.' },
      fallback: [
        { harness: 'claude', model: 'claude-sonnet-5-5' },
        { harness: 'codex', model: 'gpt-6-sol', effort: 'high' },
      ],
    });
    expect(parsed.fallback).toEqual([
      { harness: 'claude', model: 'claude-sonnet-5-5' },
      { harness: 'codex', model: 'gpt-6-sol', effort: 'high' },
    ]);
    // An Ollama fallback suits a tool-free, read-only, fresh step.
    expect(
      InferenceConfigSchema.safeParse({
        ...codex,
        ...claudeReady,
        fallback: [{ harness: 'ollama', model: 'qwen:tag', effort: 'none' }],
      }).success,
    ).toBe(true);
    // Configured availability does not concern a tool-free Ollama entry; selected servers do.
    for (const configured of ['inherit', 'isolated'] as const)
      expect(
        InferenceConfigSchema.safeParse({
          ...codex,
          ...claudeReady,
          tools: { configured, mcpServers: [] },
          fallback: [{ harness: 'ollama', model: 'qwen:tag', effort: 'none' }],
        }).success,
      ).toBe(true);
    // Codex raw overrides stay valid when every harness in the chain is Codex.
    expect(
      InferenceConfigSchema.safeParse({
        ...codex,
        model: 'gpt-6-luna',
        harnessOptions: { configOverrides: { model_verbosity: 'low' } },
        fallback: [{ harness: 'codex', model: 'gpt-6-sol' }],
      }).success,
    ).toBe(true);
  });

  it.each([
    ['an empty chain', { fallback: [] }, 'fallback'],
    [
      'more than three entries',
      {
        model: 'm0',
        fallback: [1, 2, 3, 4].map((n) => ({ harness: 'codex', model: `m${n}` })),
      },
      'fallback',
    ],
    [
      'an unknown entry key',
      { fallback: [{ harness: 'claude', sandbox: 'read-only' }] },
      'fallback.0',
    ],
    [
      'a resumed session',
      { session: { policy: 'resume-previous' }, fallback: [{ harness: 'claude' }] },
      'fallback',
    ],
    [
      'a repeat of the primary',
      { model: 'gpt-6-luna', fallback: [{ harness: 'codex', model: 'gpt-6-luna' }] },
      'fallback.0',
    ],
    [
      'a repeat of the inherited primary',
      { fallback: [{ harness: 'codex', effort: 'high' }] },
      'fallback.0',
    ],
    [
      'a repeated entry',
      {
        model: 'gpt-6-luna',
        fallback: [
          { harness: 'claude', model: 'claude-sonnet-5-5' },
          { harness: 'claude', model: 'claude-sonnet-5-5', effort: 'low' },
        ],
      },
      'fallback.1',
    ],
    [
      'a Claude entry on a workspace-write step',
      { harnessOptions: {}, fallback: [{ harness: 'claude' }] },
      'fallback.0.harness',
    ],
    [
      'a Claude entry beside Codex raw overrides',
      {
        harnessOptions: { sandbox: 'read-only', configOverrides: { x: 1 } },
        fallback: [{ harness: 'claude' }],
      },
      'fallback.0.harness',
    ],
    [
      'an Ollama entry on a step with MCP servers',
      { tools: { mcpServers: ['github'] }, fallback: [{ harness: 'ollama' }] },
      'fallback.0.harness',
    ],
    [
      'an Ollama entry on a step with instructions',
      { instructions: { template: 'x' }, fallback: [{ harness: 'ollama' }] },
      'fallback.0.harness',
    ],
    [
      'an Ollama entry on a step with context files',
      { contextFiles: [{ path: 'a.md', template: 'x' }], fallback: [{ harness: 'ollama' }] },
      'fallback.0.harness',
    ],
  ])('refuses %s', (_, change, path) => {
    const result = InferenceConfigSchema.safeParse({ ...codex, ...claudeReady, ...change });
    expect(issuePaths(result)).toContain(path);
  });

  it('refuses a Codex raw override when the primary is Claude even with a Codex fallback', () => {
    const result = InferenceConfigSchema.safeParse({
      ...codex,
      harness: 'claude',
      harnessOptions: { sandbox: 'read-only', configOverrides: { x: 1 } },
      fallback: [{ harness: 'codex' }],
    });
    expect(issuePaths(result)).toEqual(['harnessOptions.configOverrides']);
  });

  it('explains which fallback cannot run the step and why', () => {
    const step = InferenceConfigSchema.parse(codex);
    expect(
      fallbackPolicyIssues({ ...step, fallback: [{ harness: 'claude' }, { harness: 'ollama' }] }),
    ).toEqual([
      {
        path: ['fallback', 0, 'harness'],
        message: expect.stringMatching(/^Fallback 1 cannot run this step: Claude workspace-write/),
      },
      {
        path: ['fallback', 1, 'harness'],
        message: 'Fallback 2 cannot run this step: Ollama requires the tool-free read-only policy',
      },
    ]);
    expect(fallbackPolicyIssues(step)).toEqual([]);
  });

  it('refuses Codex instructions set twice, through the step or a Codex-only chain', () => {
    const twice = {
      ...codex,
      instructions: { template: 'Be brief.' },
      harnessOptions: { configOverrides: { developer_instructions: 'Be verbose.' } },
    };
    expect(issuePaths(InferenceConfigSchema.safeParse(twice))).toEqual([
      'harnessOptions.configOverrides',
    ]);
    expect(
      issuePaths(
        InferenceConfigSchema.safeParse({
          ...twice,
          harnessOptions: { configOverrides: { 'developer_instructions.extra': 'x' } },
        }),
      ),
    ).toEqual(['harnessOptions.configOverrides']);
    // Either one alone is fine.
    const { instructions: _instructions, ...overridesOnly } = twice;
    expect(InferenceConfigSchema.safeParse(overridesOnly).success).toBe(true);
    expect(
      InferenceConfigSchema.safeParse({
        ...twice,
        harnessOptions: { configOverrides: { model_verbosity: 'low' } },
      }).success,
    ).toBe(true);
  });

  it('shares each harness policy for reuse by admission', () => {
    const step = InferenceConfigSchema.parse({ ...codex, instructions: { template: 'x' } });
    expect(harnessPolicyIssues('codex', step)).toEqual([]);
    expect(harnessPolicyIssues('claude', step).map((issue) => issue.path)).toEqual([
      ['harnessOptions', 'sandbox'],
    ]);
    expect(harnessPolicyIssues('ollama', step).map((issue) => issue.path)).toEqual([
      ['harnessOptions', 'sandbox'],
      ['instructions'],
    ]);
  });

  it('keeps fallback entries strict, with optional model and effort', () => {
    expect(FallbackEntrySchema.parse({ harness: 'claude' })).toEqual({ harness: 'claude' });
    expect(FallbackEntrySchema.safeParse({ harness: 'other' }).success).toBe(false);
    expect(FallbackEntrySchema.safeParse({ harness: 'codex', effort: 'extreme' }).success).toBe(
      false,
    );
  });

  it('describes the new fields for the generic editor', () => {
    const shape = InferenceConfigSchema.shape;
    expect(fieldMeta(shape.tools)).toMatchObject({ group: 'Tool access', jsonEditor: true });
    expect(fieldMeta(shape.fallback)).toMatchObject({
      group: 'Harness fallback',
      jsonEditor: true,
    });
    expect(fieldMeta(shape.instructions)).toMatchObject({ context: true, advanced: true });
    expect(fieldMeta(LoopSettingsSchema.shape.tools)).toMatchObject({ jsonEditor: true });
  });
});

describe('pinned tool settings and turn evidence events', () => {
  const base = { runId: '01M3Y7RKG0000000000000000A', seq: 2, ts: '2026-12-31T00:00:00.000Z' };
  const visit = { nodeId: 'infer', visitId: `${base.runId}:1` };

  it('pins empty tool settings for a run admitted before any were declared', () => {
    const pin = samplePin();
    const { tools: _tools, ...withoutTools } = pin;
    expect(RunPinSchema.parse(withoutTools).tools).toEqual({ byHarness: {}, mcpServers: [] });
    const pinned = {
      byHarness: { claude: { configured: 'isolated' } },
      mcpServers: ['home-assistant'],
      servers: [server],
    };
    expect(RunPinSchema.parse({ ...pin, tools: pinned }).tools).toEqual({
      ...pinned,
      servers: [{ ...server, args: [] }],
    });
  });

  it('projects a pin and a run record without server definitions (#906 review P2-1)', () => {
    const pin = samplePin({
      tools: { byHarness: {}, mcpServers: ['home-assistant'], servers: [{ ...server, args: [] }] },
    });
    expect(publicRunPin(pin).tools).toEqual({ byHarness: {}, mcpServers: ['home-assistant'] });
    expect(PublicRunPinSchema.safeParse(pin).success).toBe(false);
    expect(PublicRunPinSchema.safeParse(publicRunPin(pin)).success).toBe(true);
    const run = PublicRunRecordSchema.shape.pinned;
    expect(run.safeParse(publicRunPin(pin)).success).toBe(true);
  });

  it('records the turn binding, provider reports, switches and attributed usage', () => {
    const turn = RunEventSchema.parse({
      ...base,
      ...visit,
      type: 'harness.turn',
      turnId: '01M3Y7RKG0000000000000000B',
      harness: 'claude',
      promptKind: 'authored',
      prompt: 'Go',
      fallbackIndex: 0,
      instructions: 'Be brief.',
      tools: { configured: 'inherit', mcpServers: ['home-assistant'] },
    });
    expect(turn).toMatchObject({ fallbackIndex: 0, instructions: 'Be brief.' });
    expect(RunEventSchema.safeParse({ ...turn, fallbackIndex: 3 }).success).toBe(false);
    expect(
      RunEventSchema.parse({
        ...base,
        ...visit,
        type: 'harness.tools',
        turnId: '01M3Y7RKG0000000000000000B',
        reported: [{ name: 'home-assistant', status: 'connected' }],
      }).type,
    ).toBe('harness.tools');
    const switched = {
      ...base,
      ...visit,
      type: 'harness.fallback',
      reason: 'HARNESS_QUOTA_EXHAUSTED',
      from: { harness: 'codex', model: 'gpt-6-luna', effort: 'low' },
      to: { harness: 'claude' },
      fallbackIndex: 0,
    };
    expect(RunEventSchema.parse(switched)).toEqual(switched);
    expect(RunEventSchema.safeParse({ ...switched, reason: 'HARNESS_TIMEOUT' }).success).toBe(
      false,
    );
    expect(FallbackReasonSchema.options).toContain('MODEL_UNAVAILABLE');
    expect(
      RunEventSchema.parse({
        ...base,
        nodeId: 'infer',
        type: 'harness.usage',
        usage: { inputTokens: 1, outputTokens: 0, cachedInputTokens: 0, reasoningOutputTokens: 0 },
        harness: 'claude',
        model: 'claude-sonnet-5-5',
      }),
    ).toMatchObject({ harness: 'claude', model: 'claude-sonnet-5-5' });
  });
});

describe('instruction template bound (#906 review P3-8)', () => {
  it('refuses a template longer than the bound', () => {
    expect(MAX_INSTRUCTIONS_LENGTH).toBe(16_000);
    const step = (template: string) =>
      InferenceConfigSchema.safeParse({ prompt: { template: 'Go' }, instructions: { template } });
    expect(step('x'.repeat(16_000)).success).toBe(true);
    expect(issuePaths(step('x'.repeat(16_001)))).toEqual(['instructions.template']);
  });
});

describe('stored tool pin consistency (#906 review round 2, N4)', () => {
  const pinned = (mcpServers: string[], servers: { id: string }[]) =>
    RunPinSchema.safeParse(
      samplePin({
        tools: {
          byHarness: {},
          mcpServers,
          servers: servers.map((entry) => ({ ...server, ...entry, args: [] })),
        },
      }),
    );

  it('accepts ids that name exactly the pinned servers, in order', () => {
    expect(
      pinned(['home-assistant', 'files'], [{ id: 'home-assistant' }, { id: 'files' }]).success,
    ).toBe(true);
    expect(pinned([], []).success).toBe(true);
    // The public pin carries ids only.
    expect(
      RunPinSchema.safeParse(samplePin({ tools: { byHarness: {}, mcpServers: ['files'] } }))
        .success,
    ).toBe(true);
  });

  it.each([
    ['a missing id', ['home-assistant'], [{ id: 'home-assistant' }, { id: 'files' }]],
    ['an extra id', ['home-assistant', 'files'], [{ id: 'home-assistant' }]],
    ['a different id', ['files'], [{ id: 'home-assistant' }]],
    ['another order', ['files', 'home-assistant'], [{ id: 'home-assistant' }, { id: 'files' }]],
  ])('refuses a damaged pin with %s', (_, ids, servers) => {
    const result = pinned(ids, servers);
    expect(result.success).toBe(false);
    expect(issuePaths(result)).toEqual(['tools.mcpServers']);
  });
});
