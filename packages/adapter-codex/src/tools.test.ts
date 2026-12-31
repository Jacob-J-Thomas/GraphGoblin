import type { GatewayMcpServer } from '@graphgoblin/contracts';
import type { HarnessStartRequest, ResolvedToolAccess } from '@graphgoblin/engine';
import { describe, expect, it } from 'vitest';
import {
  GRAPHGOBLIN_PLUGIN,
  machineNeeds,
  planTools,
  redact,
  turnConfig,
  type MachineTools,
} from './tools.js';

const HOME_ASSISTANT: GatewayMcpServer = {
  id: 'home-assistant',
  command: '/usr/local/bin/ha-mcp',
  args: ['--stdio', 'a "quoted" \\ arg'],
  env: { HA_URL: 'http://ha.local:8123', HA_TOKEN: 'token-value-never-reported', X: 'abc' },
  startupTimeoutSeconds: 30,
  toolTimeoutSeconds: 120,
};
const DOCS: GatewayMcpServer = { id: 'docs', command: '/opt/docs-mcp', args: [] };

type PlanInput = Pick<HarnessStartRequest, 'options' | 'tools' | 'instructions'>;

function input(
  configured: ResolvedToolAccess['configured'],
  extra: {
    servers?: readonly GatewayMcpServer[];
    instructions?: string;
    overrides?: Record<string, unknown>;
  } = {},
): PlanInput {
  return {
    tools: { configured, mcpServers: [...(extra.servers ?? [])] },
    options: {
      sandbox: 'read-only',
      approval: 'never',
      ...(extra.overrides ? { configOverrides: extra.overrides } : {}),
    },
    ...(extra.instructions !== undefined ? { instructions: extra.instructions } : {}),
  };
}

const ISOLATION = {
  features: {
    plugins: false,
    apps: false,
    memories: false,
    hooks: false,
    multi_agent: false,
    goals: false,
  },
  notify: [],
};

const HOME_ASSISTANT_CONFIG = {
  command: '/usr/local/bin/ha-mcp',
  args: ['--stdio', 'a "quoted" \\ arg'],
  env: { HA_URL: 'http://ha.local:8123', HA_TOKEN: 'token-value-never-reported', X: 'abc' },
  startup_timeout_sec: 30,
  tool_timeout_sec: 120,
  enabled: true,
};

describe('planTools', () => {
  it('applies no isolation switch for inherit', () => {
    expect(planTools(input('inherit'))).toEqual({
      configured: 'inherit',
      config: {},
      declared: [],
      plugins: undefined,
      secrets: [],
    });
  });

  it('switches every configured extension off for isolated', () => {
    const plan = planTools(input('isolated'));
    expect(plan.config).toEqual(ISOLATION);
    expect(plan.plugins).toBe(false);
  });

  it.each(['inherit', 'isolated'] as const)(
    'declares each selected gateway server, enabled, under %s',
    (configured) => {
      const plan = planTools(input(configured, { servers: [HOME_ASSISTANT, DOCS] }));
      expect(plan.config['mcp_servers']).toEqual({
        'home-assistant': HOME_ASSISTANT_CONFIG,
        docs: { command: '/opt/docs-mcp', args: [], enabled: true },
      });
      expect(plan.declared).toEqual(['home-assistant', 'docs']);
      // Values shorter than four characters are ordinary text; the rest is never reported.
      expect(plan.secrets).toEqual(['token-value-never-reported', 'http://ha.local:8123']);
    },
  );

  it('sends the step instructions as developer_instructions, and nothing for an empty rendering', () => {
    expect(planTools(input('inherit', { instructions: 'Answer in French.' })).config).toEqual({
      developer_instructions: 'Answer in French.',
    });
    expect(planTools(input('inherit', { instructions: '' })).config).toEqual({});
  });

  it('orders isolation defaults, declared servers, instructions, then raw overrides', () => {
    const plan = planTools(
      input('isolated', {
        servers: [HOME_ASSISTANT],
        instructions: 'Be brief.',
        overrides: {
          'features.plugins': true,
          notify: ['notify-send'],
          mcp_servers: { 'home-assistant': { tool_timeout_sec: 60 }, docs: { enabled: true } },
        },
      }),
    );
    expect(plan.config).toEqual({
      features: { ...ISOLATION.features, plugins: true },
      notify: ['notify-send'],
      mcp_servers: {
        'home-assistant': { ...HOME_ASSISTANT_CONFIG, tool_timeout_sec: 60 },
        docs: { enabled: true },
      },
      developer_instructions: 'Be brief.',
    });
    // A node that turns plugins back on also brings back GraphGoblin plugin detection.
    expect(plan.plugins).toBe(true);
  });

  it('keeps raw developer_instructions when the step has no instructions', () => {
    const plan = planTools(input('inherit', { overrides: { developer_instructions: 'Raw.' } }));
    expect(plan.config).toEqual({ developer_instructions: 'Raw.' });
  });

  it('reads a non-boolean plugin feature as unset; the CLI refuses it itself', () => {
    expect(
      planTools(input('inherit', { overrides: { features: { plugins: 'yes' } } })).plugins,
    ).toBe(undefined);
  });

  const refusal = (message: string | RegExp): Error =>
    expect.objectContaining({
      code: 'HARNESS_INVALID_CONFIGURATION',
      retriable: false,
      submission: 'definitely-not-submitted',
      message: typeof message === 'string' ? message : expect.stringMatching(message),
    }) as Error;

  it('refuses instructions that the raw overrides also set', () => {
    const overrides = { developer_instructions: 'Other.', service_tier: 'fast' };
    expect(() => planTools(input('inherit', { instructions: 'Mine.', overrides }))).toThrow(
      refusal(
        'The step sets instructions and its Codex configOverrides also set developer_instructions, so the turn did not start: keep one of them.',
      ),
    );
  });

  it.each([
    [
      'instructions',
      { instructions: 'bad \ud800 text' },
      "The step's instructions cannot be passed through --config, so the turn did not start: the text contains an unpaired UTF-16 surrogate",
    ],
    [
      'a command',
      { servers: [{ ...DOCS, command: '/opt/\udc00' }] },
      'The gateway MCP server "docs"\'s command cannot be passed through --config',
    ],
    [
      'an argument',
      { servers: [{ ...DOCS, args: ['ok', 'x\ud83d'] }] },
      'An argument of the gateway MCP server "docs" cannot be passed through --config',
    ],
    [
      'an env value',
      { servers: [{ ...DOCS, env: { TOKEN: 'secret-\ud800-value' } }] },
      'The gateway MCP server "docs"\'s environment variable TOKEN cannot be passed through --config',
    ],
  ])('refuses %s that Codex configuration cannot carry', (_case, extra, start) => {
    let error: unknown;
    try {
      planTools(input('inherit', extra));
    } catch (caught) {
      error = caught;
    }
    expect(error).toEqual(refusal(new RegExp(`^${start.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)));
    expect((error as Error).message).not.toMatch(/secret|\ud800|\udc00/);
  });

  it('keeps a well-formed surrogate pair', () => {
    expect(planTools(input('inherit', { instructions: 'ok 😀' })).config).toEqual({
      developer_instructions: 'ok 😀',
    });
  });

  it.each([
    [{ ...DOCS, id: 'Docs.Team' }, /its id must be one plain key\.$/],
    [{ ...DOCS, id: '__proto__' }, /its id must be one plain key\.$/],
    [
      { ...DOCS, env: { 'BAD.NAME': 'x' } },
      /the environment variable name "BAD\.NAME" is not one plain key\.$/,
    ],
  ])('refuses a declared server the dotted key cannot carry: %j', (server, message) => {
    expect(() => planTools(input('inherit', { servers: [server] }))).toThrow(refusal(message));
  });

  it('still refuses a raw override key that is not plain (review round 1)', () => {
    expect(() =>
      planTools(input('inherit', { overrides: { 'features.prototype': true } })),
    ).toThrow(refusal(/^The Codex config override key "features\.prototype" cannot be passed/));
  });
});

describe('redact', () => {
  it('replaces every occurrence of each value, longest first', () => {
    expect(redact('a token-value b token c', ['token-value', 'token'])).toBe(
      'a [redacted] b [redacted] c',
    );
    expect(redact('unchanged', [])).toBe('unchanged');
  });
});

describe('machineNeeds', () => {
  it.each([
    [
      'inherit',
      {},
      {
        standalone: false,
        features: true,
        servers: false,
        plugins: true,
        pluginFeature: undefined,
      },
    ],
    [
      'inherit',
      { servers: [DOCS] },
      { standalone: false, features: true, servers: true, plugins: true, pluginFeature: undefined },
    ],
    [
      'inherit',
      { overrides: { features: { plugins: false } } },
      { standalone: false, features: false, servers: false, plugins: false, pluginFeature: false },
    ],
    [
      'inherit',
      { servers: [DOCS], overrides: { features: { plugins: false } } },
      { standalone: false, features: false, servers: true, plugins: false, pluginFeature: false },
    ],
    [
      'isolated',
      {},
      { standalone: true, features: true, servers: false, plugins: false, pluginFeature: false },
    ],
    [
      'isolated',
      { servers: [DOCS] },
      { standalone: true, features: true, servers: false, plugins: false, pluginFeature: false },
    ],
    [
      'isolated',
      { servers: [DOCS], overrides: { 'features.plugins': true } },
      { standalone: true, features: true, servers: true, plugins: true, pluginFeature: true },
    ],
  ] as const)('%s %j needs %j', (configured, extra, needs) => {
    expect(machineNeeds(planTools(input(configured, extra)))).toEqual(needs);
  });
});

describe('turnConfig', () => {
  const own = {
    pluginId: 'graphgoblin@graphgoblin-local',
    name: GRAPHGOBLIN_PLUGIN,
    enabled: true,
  };
  const other = { pluginId: 'gmail@openai-curated', name: 'gmail', enabled: true };

  it('adds nothing to an inherit turn on a machine without GraphGoblin plugin', () => {
    const plan = planTools(input('inherit'));
    expect(turnConfig(plan, { plugins: [other, { ...own, enabled: false }] })).toEqual({});
  });

  it('switches off each enabled GraphGoblin plugin after the raw overrides', () => {
    const plan = planTools(input('inherit', { overrides: { 'features.plugins': true } }));
    const copy = { ...own, pluginId: 'graphgoblin@team-market' };
    expect(turnConfig(plan, { plugins: [other, own, copy] })).toEqual({
      features: { plugins: true },
      plugins: {
        'graphgoblin@graphgoblin-local': { enabled: false },
        'graphgoblin@team-market': { enabled: false },
      },
    });
  });

  it.each(['graphgoblin@market.place', 'graphgoblin@"x"', 'graphgoblin', 'graph goblin@local'])(
    'refuses an enabled GraphGoblin plugin it cannot address: %s',
    (pluginId) => {
      expect(() =>
        turnConfig(planTools(input('inherit')), { plugins: [{ ...own, pluginId }] }),
      ).toThrow(
        expect.objectContaining({
          code: 'HARNESS_TURN_FAILED',
          retriable: false,
          submission: 'definitely-not-submitted',
          message: `Codex would load GraphGoblin's own plugin ${JSON.stringify(pluginId)} from the machine's configuration and cannot switch it off for this turn, so the turn did not start: disable that plugin in the Codex configuration, or use isolated tool access.`,
        }),
      );
    },
  );

  it('switches the standalone servers off first for an isolated turn, so a raw override wins', () => {
    const plan = planTools(
      input('isolated', { overrides: { mcp_servers: { node_repl: { enabled: true } } } }),
    );
    const config = turnConfig(plan, { standalone: ['node_repl', 'docs-legacy'] });
    expect(config['mcp_servers']).toEqual({
      node_repl: { enabled: true },
      'docs-legacy': { enabled: false },
    });
    expect(Object.keys(config)).toEqual(['mcp_servers', 'features', 'notify']);
  });

  it('switches multi_agent_v2 off for an isolated turn when the CLI lists it', () => {
    const plan = planTools(input('isolated'));
    expect(turnConfig(plan, { standalone: [], features: ['plugins', 'multi_agent_v2'] })).toEqual({
      ...ISOLATION,
      features: { ...ISOLATION.features, multi_agent_v2: false },
    });
  });

  it('leaves multi_agent_v2 out for an isolated turn when the CLI does not list it', () => {
    const plan = planTools(input('isolated'));
    expect(turnConfig(plan, { standalone: [], features: ['plugins', 'multi_agent'] })).toEqual(
      ISOLATION,
    );
    expect(turnConfig(plan, { standalone: [] })).toEqual(ISOLATION);
  });

  it('never adds multi_agent_v2 to an inherit turn, and lets a raw override decide it', () => {
    const features = ['plugins', 'multi_agent_v2'];
    expect(turnConfig(planTools(input('inherit')), { features })).toEqual({});
    const plan = planTools(input('isolated', { overrides: { 'features.multi_agent_v2': true } }));
    expect(turnConfig(plan, { standalone: [], features })['features']).toEqual({
      ...ISOLATION.features,
      multi_agent_v2: true,
    });
  });

  it.each<[string, MachineTools]>([
    ['a standalone server', { standalone: ['docs'] }],
    ['a plugin-owned or inherited server', { servers: ['other', 'docs'] }],
  ])('refuses a declared id that is also %s', (_case, machine) => {
    expect(() => turnConfig(planTools(input('inherit', { servers: [DOCS] })), machine)).toThrow(
      expect.objectContaining({
        code: 'HARNESS_INVALID_CONFIGURATION',
        submission: 'definitely-not-submitted',
        message:
          'The gateway MCP server "docs" has the same name as an MCP server in the machine\'s Codex configuration, so the turn did not start: rename one of them.',
      }),
    );
  });

  it('accepts listed names that are not plain keys when nothing switches them off', () => {
    const plan = planTools(input('inherit', { servers: [DOCS] }));
    expect(turnConfig(plan, { servers: ['team.docs', 'say "hi"'] })['mcp_servers']).toEqual({
      docs: { command: '/opt/docs-mcp', args: [], enabled: true },
    });
  });
});
