import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { GatewayMcpServer } from '@graphgoblin/contracts';
import type { HarnessEvent, HarnessStartRequest, ResolvedToolAccess } from '@graphgoblin/engine';
import { createTestEngine, singleNodeLoop } from '@graphgoblin/engine/testing';
import { runCli, type CliResult, type CliRunner } from './cli.js';
import { CodexHarness } from './harness.js';
import { configuredServers, installedPlugins, listedFeatures, listedServers } from './isolation.js';
import { CodexStructured } from './structured.js';

// Observe the listing processes the adapter's own runner starts; the SDK spawns its turns itself.
vi.mock('node:child_process', { spy: true });

// Tool access (ADR-0096) through the real SDK. The SDK spawns `<codexBinary> exec ...` (the turn);
// the harness's own runner spawns the listings (`mcp list --json`, `plugin list --json`). This Node
// executable with the preloaded fake CLI answers the listings like CLI 0.179.0 and records the
// turn's exact arguments, so these assertions cover the SDK's own argument building and TOML
// encoding.
const preload = new URL('./fixtures/argv-cli.mjs', import.meta.url).href;
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(
    (entry): entry is [string, string] =>
      entry[1] !== undefined && !['NODE_OPTIONS', 'NODE_V8_COVERAGE'].includes(entry[0]),
  ),
);

/** The isolated defaults on a CLI that lists `multi_agent_v2` (0.179.0), as the SDK serializes them. */
const ISOLATED = [
  'features.plugins=false',
  'features.apps=false',
  'features.memories=false',
  'features.hooks=false',
  'features.multi_agent=false',
  'features.goals=false',
  'features.multi_agent_v2=false',
  'notify=[]',
];
/** The feature names a CLI without `multi_agent_v2` and `remote_plugin` lists. */
const OLDER_FEATURES = ['apps', 'goals', 'hooks', 'memories', 'multi_agent', 'plugins'];
const THREAD = [
  'model_reasoning_effort="low"',
  'sandbox_workspace_write.network_access=false',
  'web_search="disabled"',
  'approval_policy="never"',
];
/** The standalone listing an isolated turn runs. */
const LISTING = [
  'mcp',
  'list',
  '--json',
  '--config',
  'features.plugins=false',
  '--config',
  'features.apps=false',
  '--config',
  'features.memories=false',
  '--config',
  'features.hooks=false',
  '--config',
  'features.multi_agent=false',
  '--config',
  'features.goals=false',
];
/** The feature listing a turn runs before an isolated turn or a plugin listing. */
const FEATURES = ['features', 'list'];
/** The plugin listing a turn runs whenever plugins can load, on a CLI with a remote catalog. */
const PLUGINS = ['plugin', 'list', '--json', '--config', 'features.remote_plugin=false'];

const OWN_PLUGIN = {
  pluginId: 'graphgoblin@graphgoblin-local',
  name: 'graphgoblin',
  enabled: true,
};
const OTHER_PLUGIN = { pluginId: 'gmail@openai-curated', name: 'gmail', enabled: true };

const HOME_ASSISTANT: GatewayMcpServer = {
  id: 'home-assistant',
  command: '/usr/local/bin/ha-mcp',
  args: ['--stdio', 'C:\\Tools\\ha "quoted"', 'line\nbreak'],
  env: { HA_URL: 'http://ha.local:8123', HA_TOKEN: 'never-reported-token' },
  startupTimeoutSeconds: 30,
  toolTimeoutSeconds: 120,
};
/** `HOME_ASSISTANT` as the SDK serializes it: TOML basic strings, an array, integers. */
const HOME_ASSISTANT_ARGS = [
  'mcp_servers.home-assistant.command="/usr/local/bin/ha-mcp"',
  'mcp_servers.home-assistant.args=["--stdio", "C:\\\\Tools\\\\ha \\"quoted\\"", "line\\nbreak"]',
  'mcp_servers.home-assistant.env.HA_URL="http://ha.local:8123"',
  'mcp_servers.home-assistant.env.HA_TOKEN="never-reported-token"',
  'mcp_servers.home-assistant.startup_timeout_sec=30',
  'mcp_servers.home-assistant.tool_timeout_sec=120',
  'mcp_servers.home-assistant.enabled=true',
];

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true, maxRetries: 10 });
  // Undo the prototype change the review's reproduction makes on code without the fix.
  Reflect.deleteProperty(Object.prototype, 'gg_rev423_marker');
});

async function workspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'gg-codex-isolation-'));
  directories.push(directory);
  return directory;
}

interface Access {
  configured?: ResolvedToolAccess['configured'];
  servers?: GatewayMcpServer[];
  instructions?: string;
  overrides?: Record<string, unknown>;
}

function request(workingDirectory: string, access: Access = {}): HarnessStartRequest {
  return {
    workingDirectory,
    model: 'gpt-6-luna',
    effort: 'low',
    tools: { configured: access.configured ?? 'inherit', mcpServers: access.servers ?? [] },
    ...(access.instructions !== undefined ? { instructions: access.instructions } : {}),
    options: {
      sandbox: 'read-only',
      approval: 'never',
      ...(access.overrides ? { configOverrides: access.overrides } : {}),
    },
    turn: { prompt: 'Controlled fixture; no provider call' },
  };
}

interface Machine {
  standalone?: readonly string[];
  pluginServers?: readonly string[];
  plugins?: readonly object[];
  fake?: Record<string, string>;
}

/** The real SDK on the fake CLI, whose machine configures `machine`. */
async function fakeHarness(machine: Machine = {}) {
  const directory = await workspace();
  const files = {
    argv: join(directory, 'argv.json'),
    listing: join(directory, 'listing.json'),
    calls: join(directory, 'calls.jsonl'),
  };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const harness = new CodexHarness({
    codexBinary: process.execPath,
    logger: log,
    env: {
      ...inherited,
      NODE_OPTIONS: `--import=${preload}`,
      GG_FAKE_CODEX_ARGV: files.argv,
      GG_FAKE_CODEX_LISTING: files.listing,
      GG_FAKE_CODEX_CALLS: files.calls,
      GG_FAKE_CODEX_MCP: JSON.stringify(machine.standalone ?? []),
      GG_FAKE_CODEX_PLUGIN_MCP: JSON.stringify(machine.pluginServers ?? []),
      GG_FAKE_CODEX_PLUGINS: JSON.stringify(machine.plugins ?? []),
      ...machine.fake,
    },
  });
  return { directory, files, harness, log };
}

/** One turn through the real SDK and the fake CLI. */
async function fakeTurn(access: Access = {}, machine: Machine = {}, resumeId?: string) {
  const fake = await fakeHarness(machine);
  const signal = new AbortController().signal;
  const turn = request(fake.directory, access);
  const session = resumeId
    ? fake.harness.resume(resumeId, turn, signal)
    : fake.harness.start(turn, signal);
  return { ...fake, session };
}

async function configArgs(file: string): Promise<string[]> {
  const argv = JSON.parse(await readFile(file, 'utf8')) as string[];
  return argv.filter((_arg, index) => argv[index - 1] === '--config');
}

/** Each listing the turn ran, in order: its arguments and whether it ran in the turn's directory. */
async function listings(files: { calls: string }, directory: string) {
  const text = existsSync(files.calls) ? await readFile(files.calls, 'utf8') : '';
  const calls = text
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { argv: string[]; cwd: string });
  const home = await realpath(directory);
  return Promise.all(
    calls.map(async (call) => ({
      argv: call.argv,
      inTurnDirectory: (await realpath(call.cwd)) === home,
    })),
  );
}

async function drain(events: AsyncIterable<HarnessEvent>): Promise<HarnessEvent[]> {
  const out: HarnessEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}

describe('inherit tool access', () => {
  it('applies no isolation switch and lists only the installed plugins', async () => {
    const { directory, files, session } = await fakeTurn(
      {},
      { standalone: ['node_repl', 'docs'], pluginServers: ['gmail'], plugins: [OTHER_PLUGIN] },
    );
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    expect(await configArgs(files.argv)).toEqual(THREAD);
    // The plugin listing reads the configuration the turn will load, trusted project included.
    expect(await listings(files, directory)).toEqual([
      { argv: FEATURES, inTurnDirectory: true },
      { argv: PLUGINS, inTurnDirectory: true },
    ]);
  }, 30_000);

  it('switches off an enabled GraphGoblin plugin after every other layer, before the thread options', async () => {
    const { files, session } = await fakeTurn(
      { overrides: { features: { plugins: true } } },
      { plugins: [OTHER_PLUGIN, OWN_PLUGIN] },
    );
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    expect(await configArgs(files.argv)).toEqual([
      'features.plugins=true',
      // Unquoted, so the CLI's dot split reads `graphgoblin@graphgoblin-local` as one key.
      'plugins.graphgoblin@graphgoblin-local.enabled=false',
      ...THREAD,
    ]);
  }, 30_000);

  it('leaves a disabled GraphGoblin plugin alone', async () => {
    const { files, session } = await fakeTurn({}, { plugins: [{ ...OWN_PLUGIN, enabled: false }] });
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    expect(await configArgs(files.argv)).toEqual(THREAD);
  }, 30_000);

  it('declares gateway servers and sends instructions, checking names against every listed server', async () => {
    const { directory, files, session } = await fakeTurn(
      { servers: [HOME_ASSISTANT], instructions: 'Use the "home-assistant" tools.\nBe brief.' },
      { standalone: ['docs'], pluginServers: ['team.docs'], plugins: [OWN_PLUGIN] },
    );
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    expect(await configArgs(files.argv)).toEqual([
      ...HOME_ASSISTANT_ARGS,
      'developer_instructions="Use the \\"home-assistant\\" tools.\\nBe brief."',
      'plugins.graphgoblin@graphgoblin-local.enabled=false',
      ...THREAD,
    ]);
    expect(await listings(files, directory)).toEqual([
      { argv: FEATURES, inTurnDirectory: true },
      { argv: ['mcp', 'list', '--json'], inTurnDirectory: true },
      { argv: PLUGINS, inTurnDirectory: true },
    ]);
  }, 30_000);

  it('lists nothing when the node switches plugins off and declares no server', async () => {
    const { directory, files, session } = await fakeTurn(
      { overrides: { 'features.plugins': false } },
      { plugins: [OWN_PLUGIN] },
    );
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    expect(await configArgs(files.argv)).toEqual(['features.plugins=false', ...THREAD]);
    expect(await listings(files, directory)).toEqual([]);
  }, 30_000);

  it('applies the same mode, servers and instructions to a resumed conversation', async () => {
    const { files, session } = await fakeTurn(
      { servers: [HOME_ASSISTANT], instructions: 'Be brief.' },
      { plugins: [OWN_PLUGIN] },
      'argv-thread',
    );
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    const argv = JSON.parse(await readFile(files.argv, 'utf8')) as string[];
    expect(argv.slice(-3)).toEqual(['resume', '--', 'argv-thread']);
    expect(await configArgs(files.argv)).toEqual([
      ...HOME_ASSISTANT_ARGS,
      'developer_instructions="Be brief."',
      'plugins.graphgoblin@graphgoblin-local.enabled=false',
      ...THREAD,
    ]);
  }, 30_000);
});

describe('isolated tool access', () => {
  it('switches off standalone servers, plugins and the other extensions', async () => {
    const { directory, files, session } = await fakeTurn(
      { configured: 'isolated' },
      { standalone: ['node_repl', 'docs'], pluginServers: ['gmail'], plugins: [OWN_PLUGIN] },
    );
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    expect(await configArgs(files.argv)).toEqual([
      'mcp_servers.node_repl.enabled=false',
      'mcp_servers.docs.enabled=false',
      ...ISOLATED,
      ...THREAD,
    ]);
    // Plugins are off, so no plugin listing and no GraphGoblin plugin switch.
    expect(await listings(files, directory)).toEqual([
      { argv: LISTING, inTurnDirectory: true },
      { argv: FEATURES, inTurnDirectory: true },
    ]);
  }, 30_000);

  it('orders switches, defaults, declared servers, instructions, raw overrides, then thread options', async () => {
    const { files, session } = await fakeTurn(
      {
        configured: 'isolated',
        servers: [HOME_ASSISTANT],
        instructions: 'Be brief.',
        overrides: {
          mcp_servers: { node_repl: { enabled: true }, 'home-assistant': { tool_timeout_sec: 60 } },
          'features.memories': true,
          approval_policy: 'untrusted',
          model: 'wrong-model',
          model_reasoning_effort: 'xhigh',
          sandbox_mode: 'danger-full-access',
          sandbox_workspace_write: { network_access: true },
          web_search: 'live',
        },
      },
      { standalone: ['node_repl', 'docs'] },
    );
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    expect(await configArgs(files.argv)).toEqual([
      'mcp_servers.node_repl.enabled=true',
      'mcp_servers.docs.enabled=false',
      ...HOME_ASSISTANT_ARGS.slice(0, 5),
      'mcp_servers.home-assistant.tool_timeout_sec=60',
      'mcp_servers.home-assistant.enabled=true',
      'features.plugins=false',
      'features.apps=false',
      'features.memories=true',
      'features.hooks=false',
      'features.multi_agent=false',
      'features.goals=false',
      'features.multi_agent_v2=false',
      'notify=[]',
      'developer_instructions="Be brief."',
      'approval_policy="untrusted"',
      'model="wrong-model"',
      'model_reasoning_effort="xhigh"',
      'sandbox_mode="danger-full-access"',
      'sandbox_workspace_write.network_access=true',
      'web_search="live"',
      ...THREAD,
    ]);
    const argv = JSON.parse(await readFile(files.argv, 'utf8')) as string[];
    expect(argv.indexOf('--model')).toBeGreaterThan(argv.indexOf('model="wrong-model"'));
    expect(argv[argv.indexOf('--model') + 1]).toBe('gpt-6-luna');
    expect(argv.indexOf('--sandbox')).toBeGreaterThan(
      argv.indexOf('sandbox_mode="danger-full-access"'),
    );
    expect(argv[argv.indexOf('--sandbox') + 1]).toBe('read-only');
  }, 30_000);

  it('detects GraphGoblin plugin again when the node turns plugins back on', async () => {
    const { directory, files, session } = await fakeTurn(
      {
        configured: 'isolated',
        servers: [HOME_ASSISTANT],
        overrides: { features: { plugins: true } },
      },
      { standalone: ['docs'], pluginServers: ['gmail'], plugins: [OWN_PLUGIN] },
    );
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    expect(await configArgs(files.argv)).toEqual([
      'mcp_servers.docs.enabled=false',
      ...HOME_ASSISTANT_ARGS,
      'features.plugins=true',
      ...ISOLATED.slice(1),
      'plugins.graphgoblin@graphgoblin-local.enabled=false',
      ...THREAD,
    ]);
    expect(await listings(files, directory)).toEqual([
      { argv: LISTING, inTurnDirectory: true },
      { argv: FEATURES, inTurnDirectory: true },
      {
        argv: ['mcp', 'list', '--json', '--config', 'features.plugins=true'],
        inTurnDirectory: true,
      },
      { argv: [...PLUGINS, '--config', 'features.plugins=true'], inTurnDirectory: true },
    ]);
  }, 30_000);

  it('applies the same isolation to a resumed conversation', async () => {
    const { files, session } = await fakeTurn(
      { configured: 'isolated' },
      { standalone: ['node_repl'] },
      'argv-thread',
    );
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    const argv = JSON.parse(await readFile(files.argv, 'utf8')) as string[];
    expect(argv.slice(-3)).toEqual(['resume', '--', 'argv-thread']);
    expect(await configArgs(files.argv)).toEqual([
      'mcp_servers.node_repl.enabled=false',
      ...ISOLATED,
      ...THREAD,
    ]);
  }, 30_000);

  it('leaves multi_agent_v2 and the remote catalog alone on a CLI that does not list them', async () => {
    const isolatedTurn = await fakeTurn(
      { configured: 'isolated', overrides: { features: { plugins: true } } },
      { standalone: ['docs'], fake: { GG_FAKE_CODEX_FEATURES: JSON.stringify(OLDER_FEATURES) } },
    );
    await expect(isolatedTurn.session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    expect(await configArgs(isolatedTurn.files.argv)).toEqual([
      'mcp_servers.docs.enabled=false',
      'features.plugins=true',
      ...ISOLATED.slice(1, 6),
      'notify=[]',
      ...THREAD,
    ]);
    // The plugin listing then carries no remote_plugin key the older CLI would refuse.
    expect(await listings(isolatedTurn.files, isolatedTurn.directory)).toEqual([
      { argv: LISTING, inTurnDirectory: true },
      { argv: FEATURES, inTurnDirectory: true },
      {
        argv: ['plugin', 'list', '--json', '--config', 'features.plugins=true'],
        inTurnDirectory: true,
      },
    ]);
  }, 30_000);

  it('lets a raw override turn multi_agent_v2 back on explicitly', async () => {
    const { files, session } = await fakeTurn({
      configured: 'isolated',
      overrides: { 'features.multi_agent_v2': true },
    });
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    const args = await configArgs(files.argv);
    expect(args).toContain('features.multi_agent_v2=true');
    expect(args).not.toContain('features.multi_agent_v2=false');
  }, 30_000);

  it.each([
    [
      { GG_FAKE_CODEX_FEATURES_EXIT: '2' },
      'Codex could not list its features, so the turn did not start: features list exited 2: Error: failed to load configuration',
    ],
    [
      { GG_FAKE_CODEX_FEATURES_STDOUT: 'apps  stable  true' },
      'Codex could not list its features, so the turn did not start: features list printed an unexpected shape.',
    ],
  ])(
    'does not start an isolated turn when the features cannot be read: %j',
    async (fake, message) => {
      const { files, session } = await fakeTurn({ configured: 'isolated' }, { fake });
      await expect(session.result).rejects.toMatchObject({
        code: 'HARNESS_TURN_FAILED',
        submission: 'definitely-not-submitted',
        message,
      });
      expect(existsSync(files.argv)).toBe(false);
    },
    30_000,
  );

  // QA423-01: a listed server whose name is a JavaScript prototype member must never be left
  // enabled; the loop refuses the turn instead of passing such a name.
  it.each(['__proto__', 'constructor', 'prototype'])(
    'does not start an isolated turn when a listed server is named %s',
    async (name) => {
      const { files, session } = await fakeTurn(
        { configured: 'isolated' },
        { standalone: ['normal', name, 'other'] },
      );
      await expect(session.result).rejects.toMatchObject({
        code: 'HARNESS_TURN_FAILED',
        submission: 'definitely-not-submitted',
        message: `Codex could not list the machine's MCP servers, so the turn did not start: the server name "${name}" cannot be switched off through --config.`,
      });
      expect(existsSync(files.argv)).toBe(false);
    },
    30_000,
  );

  it('switches off a listed server named toString like any other', async () => {
    const { files, session } = await fakeTurn(
      { configured: 'isolated', overrides: { 'mcp_servers.normal.enabled': true } },
      { standalone: ['normal', 'toString'] },
    );
    await expect(session.result).resolves.toMatchObject({ finalText: 'Recorded' });
    expect(await configArgs(files.argv)).toEqual([
      'mcp_servers.normal.enabled=true',
      'mcp_servers.toString.enabled=false',
      ...ISOLATED,
      ...THREAD,
    ]);
  }, 30_000);
});

describe('refusals before the turn starts', () => {
  it.each([
    ['inherit', 'a standalone server', { standalone: ['home-assistant'] }],
    ['inherit', 'a plugin-owned server', { pluginServers: ['home-assistant'] }],
    ['isolated', 'a standalone server', { standalone: ['home-assistant'] }],
  ] as const)(
    'refuses a %s turn whose declared server has the name of %s',
    async (configured, _case, machine) => {
      const { files, session, log } = await fakeTurn(
        { configured, servers: [HOME_ASSISTANT] },
        machine,
      );
      const refusal = {
        code: 'HARNESS_INVALID_CONFIGURATION',
        retriable: false,
        submission: 'definitely-not-submitted',
        message:
          'The gateway MCP server "home-assistant" has the same name as an MCP server in the machine\'s Codex configuration, so the turn did not start: rename one of them.',
      };
      await expect(session.result).rejects.toMatchObject(refusal);
      expect(await drain(session.events)).toEqual([{ type: 'error', ...refusal }]);
      expect(existsSync(files.argv)).toBe(false);
      expect(JSON.stringify(log.warn.mock.calls)).not.toContain('never-reported-token');
    },
    30_000,
  );

  it.each([undefined, 'thread-123'])(
    'refuses a launch the operating system would not start, before spawning it (resume %s)',
    async (resumeId) => {
      // Four servers of 64 long arguments: one `args` value is over Linux's per-argument limit,
      // and all four together over the byte bound elsewhere (#906 review round 2, N2).
      const servers = Array.from({ length: 4 }, (_, index) => ({
        ...HOME_ASSISTANT,
        id: `big-${index}`,
        args: Array.from({ length: 64 }, () => 'a'.repeat(4_000)),
      }));
      const { files, session, log } = await fakeTurn({ servers }, {}, resumeId);
      const refusal = {
        code: 'HARNESS_INVALID_CONFIGURATION',
        retriable: false,
        submission: 'definitely-not-submitted',
        message: expect.stringMatching(
          /^The Codex (?:command line|launch argument "mcp_servers\.big-0\.args"|launch arguments and environment) would be too long .*, so the turn did not start: select fewer MCP servers or shorten their definitions, the step instructions or the Codex configOverrides\.$/,
        ),
      };
      await expect(session.result).rejects.toMatchObject(refusal);
      expect(await drain(session.events)).toEqual([{ type: 'error', ...refusal }]);
      expect(existsSync(files.argv)).toBe(false);
      expect(JSON.stringify(log.warn.mock.calls)).not.toContain('never-reported-token');
    },
    30_000,
  );

  it('refuses a turn whose enabled GraphGoblin plugin it cannot address', async () => {
    const { files, session } = await fakeTurn(
      {},
      { plugins: [{ ...OWN_PLUGIN, pluginId: 'graphgoblin@team.market' }] },
    );
    await expect(session.result).rejects.toMatchObject({
      code: 'HARNESS_TURN_FAILED',
      submission: 'definitely-not-submitted',
      message: expect.stringContaining(`GraphGoblin's own plugin "graphgoblin@team.market"`),
    });
    expect(existsSync(files.argv)).toBe(false);
  }, 30_000);

  it.each([
    [
      { GG_FAKE_CODEX_PLUGINS_EXIT: '2' },
      "Codex could not list the machine's plugins, so the turn did not start: plugin list exited 2: Error: failed to load configuration",
    ],
    [
      { GG_FAKE_CODEX_PLUGINS_STDOUT: '{"installed":[{"pluginId":"x@y","name":"x"}]}' },
      "Codex could not list the machine's plugins, so the turn did not start: plugin list printed an unexpected shape.",
    ],
    [
      { GG_FAKE_CODEX_PLUGINS_STDOUT: '[]' },
      "Codex could not list the machine's plugins, so the turn did not start: plugin list printed an unexpected shape.",
    ],
    [
      { GG_FAKE_CODEX_PLUGINS_STDOUT: 'Loaded.' },
      "Codex could not list the machine's plugins, so the turn did not start: plugin list printed no JSON: Loaded.",
    ],
  ])(
    'does not start an inherit turn when the plugins cannot be listed: %j',
    async (fake, message) => {
      const { files, session } = await fakeTurn({}, { fake });
      await expect(session.result).rejects.toMatchObject({
        code: 'HARNESS_TURN_FAILED',
        submission: 'definitely-not-submitted',
        message,
      });
      expect(existsSync(files.argv)).toBe(false);
    },
    30_000,
  );

  it('does not start an isolated turn when the MCP servers cannot be listed', async () => {
    const { files, session } = await fakeTurn(
      { configured: 'isolated' },
      { standalone: ['node_repl'], fake: { GG_FAKE_CODEX_MCP_EXIT: '2' } },
    );
    await expect(session.result).rejects.toMatchObject({
      code: 'HARNESS_TURN_FAILED',
      submission: 'definitely-not-submitted',
      message:
        "Codex could not list the machine's MCP servers, so the turn did not start: mcp list exited 2: Error: failed to load configuration",
    });
    expect(existsSync(files.argv)).toBe(false);
  }, 30_000);

  it('refuses instructions the raw overrides also set, before any listing, on start and resume', async () => {
    const { directory, files, harness } = await fakeHarness({ plugins: [OWN_PLUGIN] });
    const turn = request(directory, {
      instructions: 'Mine.',
      overrides: { developer_instructions: 'Theirs.' },
    });
    for (const session of [
      harness.start(turn, new AbortController().signal),
      harness.resume('argv-thread', turn, new AbortController().signal),
    ]) {
      const refusal = {
        code: 'HARNESS_INVALID_CONFIGURATION',
        retriable: false,
        submission: 'definitely-not-submitted',
        message:
          'The step sets instructions and its Codex configOverrides also set developer_instructions, so the turn did not start: keep one of them.',
      };
      expect(await drain(session.events)).toEqual([{ type: 'error', ...refusal }]);
      await expect(session.result).rejects.toMatchObject(refusal);
      await expect(session.sessionId).rejects.toMatchObject(refusal);
      await expect(session.cancel()).resolves.toBeUndefined();
    }
    expect(await listings(files, directory)).toEqual([]);
    expect(existsSync(files.argv)).toBe(false);
  }, 30_000);

  // Review round 1: a node override key is authored data. A segment that is not one plain key,
  // or is a prototype member, refuses the turn; none reaches the merge, so none can change
  // Object.prototype (`review.__proto__.<x>` did before).
  it.each([
    ['a dotted __proto__ segment', { 'review.__proto__.gg_rev423_marker': true }],
    ['a __proto__ server', JSON.parse('{"mcp_servers":{"__proto__":{"enabled":true}}}')],
    ['a constructor server', { mcp_servers: { constructor: { enabled: true } } }],
    ['a prototype feature', { 'features.prototype': true }],
    ['a key with a space', { mcp_servers: { 'team docs': { enabled: true } } }],
    ['a key with a quote', { 'features."plugins"': true }],
    ['an empty segment', { 'features..plugins': true }],
    ['a key inside an array table', { list: [{ ok: 1 }, { 'not plain': 2 }] }],
  ] as const)(
    'refuses the turn for an override with %s',
    async (_case, overrides) => {
      const { directory, files, harness } = await fakeHarness({ standalone: ['docs'] });
      const session = harness.start(
        request(directory, {
          configured: 'isolated',
          overrides: overrides as Record<string, unknown>,
        }),
        new AbortController().signal,
      );
      await expect(session.result).rejects.toMatchObject({
        code: 'HARNESS_INVALID_CONFIGURATION',
        retriable: false,
        submission: 'definitely-not-submitted',
        message: expect.stringMatching(
          /^The Codex config override key ".+" cannot be passed through --config, so the turn did not start: every key segment must be letters, digits, "_" or "-", and not __proto__, constructor or prototype\.$/,
        ),
      });
      expect(Object.hasOwn(Object.prototype, 'gg_rev423_marker')).toBe(false);
      expect(existsSync(files.listing)).toBe(false);
      expect(existsSync(files.argv)).toBe(false);
    },
    30_000,
  );
});

describe('structured calls through the common adapter', () => {
  const structured = async (
    machine: Machine,
    access: ResolvedToolAccess,
    instructions?: string,
  ) => {
    const { directory, files, harness } = await fakeHarness(machine);
    await expect(
      new CodexStructured(harness).complete(
        {
          workingDirectory: directory,
          model: 'gpt-6-luna',
          effort: 'low',
          prompt: 'Controlled structured fixture; no provider call',
          schema: { type: 'object', properties: {}, additionalProperties: false },
          tools: access,
          ...(instructions !== undefined ? { instructions } : {}),
        },
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ value: 'Recorded' });
    const argv = JSON.parse(await readFile(files.argv, 'utf8')) as string[];
    expect(argv).toContain('--output-schema');
    return configArgs(files.argv);
  };

  it('inherits, with GraphGoblin plugin off, when the caller asks for inherit', async () => {
    expect(
      await structured(
        { standalone: ['docs'], plugins: [OWN_PLUGIN] },
        { configured: 'inherit', mcpServers: [] },
      ),
    ).toEqual(['plugins.graphgoblin@graphgoblin-local.enabled=false', ...THREAD]);
  }, 30_000);

  it("applies the caller's resolved access and instructions", async () => {
    expect(
      await structured(
        { standalone: ['docs'] },
        { configured: 'isolated', mcpServers: [HOME_ASSISTANT] },
        'Decide.',
      ),
    ).toEqual([
      'mcp_servers.docs.enabled=false',
      ...HOME_ASSISTANT_ARGS,
      ...ISOLATED,
      'developer_instructions="Decide."',
      ...THREAD,
    ]);
  }, 30_000);
});

it('records a refused override key as a pinned, non-resumable run failure', async () => {
  const e = await createTestEngine();
  const { files, harness } = await fakeHarness({ standalone: ['docs'] });
  e.ports.harnesses.codex = harness;
  try {
    const version = e.publish(
      singleNodeLoop('Refused override key', {
        id: 'infer',
        kind: 'inference',
        label: 'Infer',
        config: {
          model: 'gpt-6-luna',
          effort: 'low',
          harnessOptions: {
            sandbox: 'read-only',
            approval: 'never',
            configOverrides: {},
          },
          prompt: { template: 'The complete authored task' },
        },
      }),
    );
    // A previously saved version can predate contract admission. Keep the adapter's final
    // refusal covered independently of the authoring schema that now rejects this key.
    const infer = version.definition.nodes.find((node) => node.kind === 'inference');
    if (!infer || infer.kind !== 'inference') throw new Error('Missing fixture inference');
    infer.config.harnessOptions.configOverrides = { 'features.prototype': true };
    e.ports.loops.add(version);
    const run = await e.runToIdle(version.loopId);
    expect(run.failure).toMatchObject({
      code: 'HARNESS_TURN_FAILED',
      message: expect.stringContaining(
        'harness turn failed: The Codex config override key "features.prototype" cannot be passed through --config',
      ),
      resumable: false,
      details: { adapterCode: 'HARNESS_INVALID_CONFIGURATION' },
      inference: { submission: 'definitely-not-submitted' },
    });
    await expect(e.manager.resume(run.id)).rejects.toThrow();
    expect(existsSync(files.listing)).toBe(false);
    expect(existsSync(files.argv)).toBe(false);
  } finally {
    e.manager.stop();
  }
}, 60_000);

describe('the listings before each turn', () => {
  /** A harness whose listings are answered by `respond`; the turn itself would need a missing CLI. */
  function harnessWith(
    respond: (args: string[], signal: AbortSignal | undefined) => Promise<CliResult>,
  ) {
    const calls: Parameters<CliRunner>[] = [];
    const harness = new CodexHarness({
      codexBinary: 'C:/missing/codex.exe',
      env: { PATH: 'C:/fixture' },
      cliRunner: (...args) => {
        calls.push(args);
        return respond(args[1], args[3]);
      },
    });
    return { harness, calls };
  }

  /** A completed listing whose stdout is `stdout`, after a warning on stderr. */
  const listed = (stdout: string): CliResult => ({
    code: 0,
    output: `WARNING: on stderr\n${stdout}`,
    stdout,
  });

  it.each([
    [
      {
        code: 1,
        output: `WARNING: ${'temporary path '.repeat(40)}\nError: failed to load configuration\nCaused by:\ninvalid type: string, expected a boolean in plugins.fixture.enabled`,
        stdout: '',
      },
      'HARNESS_TURN_FAILED',
      'mcp list exited 1: Error: failed to load configuration | Caused by: | invalid type: string, expected a boolean in plugins.fixture.enabled',
    ],
    [
      { code: null, output: '', stdout: '', spawnError: 'spawn C:/missing/codex.exe ENOENT' },
      'HARNESS_NOT_INSTALLED',
      'the CLI did not run (spawn C:/missing/codex.exe ENOENT).',
    ],
    [
      { code: null, output: '', stdout: '', spawnError: 'timed out after 15000 ms' },
      'HARNESS_TURN_FAILED',
      'the CLI did not run (timed out after 15000 ms).',
    ],
    [
      listed('Loaded.\nnot json'),
      'HARNESS_TURN_FAILED',
      'mcp list printed no JSON: Loaded. | not json',
    ],
    [listed('{"name":"docs"}'), 'HARNESS_TURN_FAILED', 'mcp list printed an unexpected shape.'],
    [listed('[{"enabled":true}]'), 'HARNESS_TURN_FAILED', 'mcp list printed an unexpected shape.'],
    [
      listed('[{"name":"docs"},{"name":"team.docs"}]'),
      'HARNESS_TURN_FAILED',
      'the server name "team.docs" cannot be switched off through --config.',
    ],
    [
      listed('[{"name":"docs"},{"name":"team docs"}]'),
      'HARNESS_TURN_FAILED',
      'the server name "team docs" cannot be switched off through --config.',
    ],
    [
      listed('[{"name":"say\\"hi\\""}]'),
      'HARNESS_TURN_FAILED',
      'the server name "say\\"hi\\"" cannot be switched off through --config.',
    ],
  ] as const)('refuses to start an isolated turn on %j', async (result, code, reason) => {
    const directory = await workspace();
    const { harness, calls } = harnessWith(() => Promise.resolve(result));
    const session = harness.start(
      request(directory, { configured: 'isolated' }),
      new AbortController().signal,
    );
    await expect(session.result).rejects.toMatchObject({
      code,
      submission: 'definitely-not-submitted',
      message: `Codex could not list the machine's MCP servers, so the turn did not start: ${reason}`,
    });
    expect(calls).toHaveLength(1);
    const [cli, args, timeoutMs, signal] = calls[0]!;
    expect(cli).toEqual({
      command: 'C:/missing/codex.exe',
      prefix: [],
      cwd: directory,
      env: { PATH: 'C:/fixture' },
    });
    expect(args).toEqual(LISTING);
    expect(timeoutMs).toBe(15_000);
    expect(signal).toBeInstanceOf(AbortSignal);
  });

  it('reports a missing CLI for each listing without spawning anything', async () => {
    const run = vi.fn<CliRunner>();
    for (const listing of [
      configuredServers(undefined, run, 1, undefined, undefined),
      listedFeatures(undefined, run, 1, undefined, undefined),
      listedServers(undefined, run, 1, undefined, undefined, undefined),
      installedPlugins(undefined, run, 1, undefined, undefined, undefined, []),
    ])
      await expect(listing).rejects.toMatchObject({
        code: 'HARNESS_NOT_INSTALLED',
        submission: 'definitely-not-submitted',
        message: expect.stringMatching(/the Codex CLI was not found\.$/),
      });
    expect(run).not.toHaveBeenCalled();
  });

  it('reads only plugin identity and state from the plugin listing', async () => {
    const run: CliRunner = () =>
      Promise.resolve(
        listed(
          JSON.stringify({
            installed: [{ ...OWN_PLUGIN, installed: true, source: { path: '/private/plugin' } }],
            available: [],
          }),
        ),
      );
    await expect(
      installedPlugins({ command: 'codex', prefix: [] }, run, 1, undefined, undefined, true, []),
    ).resolves.toEqual([OWN_PLUGIN]);
  });

  it('reads only the names from the feature table, whatever the stage', async () => {
    const table = [
      'apps                                     stable             true',
      'plugins                                  stable             false',
      'multi_agent_v2_dynamic_tools             under development  false',
      'not a feature row',
      '',
    ].join('\n');
    await expect(
      listedFeatures(
        { command: 'codex', prefix: [] },
        () => Promise.resolve(listed(table)),
        1,
        undefined,
        undefined,
      ),
    ).resolves.toEqual(['apps', 'plugins', 'multi_agent_v2_dynamic_tools']);
  });

  it('stops between listings when the run is cancelled during the first', async () => {
    const directory = await workspace();
    const { harness, calls } = harnessWith(
      (_args, signal) =>
        new Promise((resolve) =>
          signal?.addEventListener('abort', () => resolve(listed('[]')), { once: true }),
        ),
    );
    const session = harness.start(
      request(directory, { configured: 'isolated', overrides: { 'features.plugins': true } }),
      new AbortController().signal,
    );
    await session.cancel();
    await expect(session.result).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls).toHaveLength(1);
  });

  it('stops before the plugin listing when the run is cancelled during the feature listing', async () => {
    const directory = await workspace();
    const { harness, calls } = harnessWith(
      (_args, signal) =>
        new Promise((resolve) =>
          signal?.addEventListener('abort', () => resolve(listed('plugins stable true')), {
            once: true,
          }),
        ),
    );
    const session = harness.start(request(directory), new AbortController().signal);
    await session.cancel();
    await expect(session.result).rejects.toMatchObject({ name: 'AbortError' });
    expect(calls.map(([, args]) => args)).toEqual([FEATURES]);
  });

  it('settles the actual listing process and submits no turn when the run is cancelled during it (#506)', async () => {
    const directory = await workspace();
    const argv = join(directory, 'argv.json');
    const hanging = fileURLToPath(new URL('./fixtures/readiness-cli.mjs', import.meta.url));
    let listedChild!: (child: ChildProcess) => void;
    const listing = new Promise<ChildProcess>((resolve) => {
      listedChild = resolve;
    });
    const harness = new CodexHarness({
      // A turn the SDK did submit would reach the argument-recording fake CLI.
      codexBinary: process.execPath,
      env: { ...inherited, NODE_OPTIONS: `--import=${preload}`, GG_FAKE_CODEX_ARGV: argv },
      // The adapter's own runner lists, with the turn's signal, on a fake CLI that never answers.
      cliRunner: (cli, args, timeoutMs, signal) => {
        const spawned = vi.mocked(spawn).mock.results.length;
        const result = runCli({ ...cli, prefix: [hanging, 'hang'] }, args, timeoutMs, signal);
        const started = vi.mocked(spawn).mock.results[spawned];
        if (started?.type === 'return') listedChild(started.value);
        return result;
      },
    });
    const session = harness.start(request(directory), new AbortController().signal);
    const child = await listing;
    // The fake has started listing.
    await new Promise((resolve) => child.stderr?.once('data', resolve));
    const closed = vi.fn();
    const settled = vi.fn();
    child.once('close', closed);
    void session.result.then(settled, settled);
    await session.cancel();
    await expect(session.result).rejects.toMatchObject({ name: 'AbortError' });
    // The listing process closed before the turn settled; nothing was submitted.
    expect(closed).toHaveBeenCalledOnce();
    expect(settled).toHaveBeenCalledOnce();
    expect(closed.mock.invocationCallOrder[0]).toBeLessThan(settled.mock.invocationCallOrder[0]!);
    expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
    expect(vi.mocked(spawn)).toHaveBeenCalledOnce();
    const events: unknown[] = [];
    for await (const event of session.events) events.push(event);
    expect(events).toEqual([]);
    expect(existsSync(argv)).toBe(false);
  }, 30_000);

  // #506: after its cleanup allowance the runner reports a listing process that did not confirm
  // that it stopped. That outranks the listing's ordinary failure and the turn's cancellation. The
  // controlled runner below supplies that result directly; it starts no process, so these cases
  // check the adapter's mapping, not that any real process outlived its kill.
  describe('when the listing process does not confirm that it stopped', () => {
    const CANARY = 'C:/Users/canary-owner/.codex/private-canary';
    const unconfirmed = (spawnError: string): CliResult => ({
      code: null,
      output: `WARNING: output-canary ${CANARY}\nError: failed to load configuration ${CANARY}`,
      stdout: '[{"name":"stdout_canary"}]',
      spawnError,
      terminationUnconfirmed: true,
    });
    const notStopped = (first: string, listed = "the machine's MCP servers") =>
      `Codex could not list ${listed}, so the turn did not start: the listing ${first} and its process did not confirm that it stopped; it may still be running.`;

    /** The actual harness listing through `runner`; a submitted turn would reach the recording fake CLI. */
    async function recordingHarness(
      runner: CliRunner,
      configured: 'inherit' | 'isolated' = 'isolated',
    ) {
      const directory = await workspace();
      const argv = join(directory, 'argv.json');
      const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      const calls: Parameters<CliRunner>[] = [];
      const harness = new CodexHarness({
        codexBinary: process.execPath,
        env: { ...inherited, NODE_OPTIONS: `--import=${preload}`, GG_FAKE_CODEX_ARGV: argv },
        logger: log,
        cliRunner: (...args) => {
          calls.push(args);
          return runner(...args);
        },
      });
      const session = harness.start(
        request(directory, { configured }),
        new AbortController().signal,
      );
      return { argv, log, calls, session };
    }

    /** The turn reports `message` as unconfirmed termination, with nothing submitted or leaked. */
    async function expectUnconfirmed(
      { argv, log, calls, session }: Awaited<ReturnType<typeof recordingHarness>>,
      message: string,
      args: string[] = LISTING,
    ) {
      // The listing's own error says nothing was submitted (the `configuredServers` cases below).
      // The harness's shared evidence fold reports every unconfirmed termination as delivery
      // uncertain (docs/05); that mapping is the harness's, unchanged here.
      const failure = {
        code: 'HARNESS_TERMINATION_UNCONFIRMED',
        message,
        retriable: false,
        submission: 'delivery-uncertain',
      };
      const error = await session.result.then(
        () => undefined,
        (reason: unknown) => reason,
      );
      expect(error).toMatchObject(failure);
      const events: unknown[] = [];
      for await (const event of session.events) events.push(event);
      // No session and no submission marker: the SDK never started a turn.
      expect(events).toEqual([{ type: 'error', ...failure }]);
      expect(existsSync(argv)).toBe(false);
      expect(calls).toHaveLength(1);
      expect(calls[0]![1]).toEqual(args);
      expect(vi.mocked(spawn)).not.toHaveBeenCalled();
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({ code: 'HARNESS_TERMINATION_UNCONFIRMED', retriable: false }),
        `codex turn failed: ${message}`,
      );
      // The fixed message carries none of the CLI's output, a path or the runner's own words.
      const reported = [
        (error as Error).message,
        JSON.stringify(events),
        JSON.stringify(log.warn.mock.calls),
      ];
      for (const text of reported) expect(text).not.toMatch(/canary|Users|EPERM/i);
    }

    it.each([
      ['its deadline', 'timed out after 15000 ms', 'timed out after 15000 ms'],
      ['an error of the started process', `spawn EPERM ${CANARY}`, 'failed'],
      ['an error worded like a deadline', `timed out after 15000 ms at ${CANARY}`, 'failed'],
    ] as const)(
      'fails the turn as unconfirmed termination after %s, without starting it',
      async (_case, spawnError, first) => {
        const harness = await recordingHarness(() => Promise.resolve(unconfirmed(spawnError)));
        await expectUnconfirmed(harness, notStopped(first));
      },
    );

    it('names the feature listing when that process does not confirm that it stopped', async () => {
      const harness = await recordingHarness(
        () => Promise.resolve(unconfirmed('timed out after 15000 ms')),
        'inherit',
      );
      await expectUnconfirmed(
        harness,
        notStopped('timed out after 15000 ms', 'its features'),
        FEATURES,
      );
    });

    it('fails a cancelled turn as unconfirmed termination rather than as cancelled', async () => {
      const harness = await recordingHarness(
        (_cli, _args, _timeoutMs, signal) =>
          new Promise((resolve) =>
            signal?.addEventListener(
              'abort',
              () => resolve(unconfirmed('The operation was aborted')),
              { once: true },
            ),
          ),
      );
      // The listing is waiting on the turn's own signal when the turn is cancelled.
      expect(harness.calls).toHaveLength(1);
      expect(harness.calls[0]![3]?.aborted).toBe(false);
      const cancelled = harness.session.cancel();
      await expect(cancelled).rejects.toMatchObject({
        code: 'HARNESS_TERMINATION_UNCONFIRMED',
        message: notStopped('was cancelled'),
      });
      await expectUnconfirmed(harness, notStopped('was cancelled'));
    });

    it.each([
      ['The operation was aborted', 'was cancelled'],
      ['timed out after 250 ms', 'timed out after 250 ms'],
      // Not this call's deadline, so not the runner's own words for it.
      ['timed out after 15000 ms', 'failed'],
      [`spawn EPERM ${CANARY}`, 'failed'],
    ] as const)(
      'refuses the listing after %j as non-retriable and before submission',
      async (spawnError, first) => {
        const run: CliRunner = () => Promise.resolve(unconfirmed(spawnError));
        const listing = configuredServers(
          { command: 'codex', prefix: [] },
          run,
          250,
          undefined,
          undefined,
        );
        await expect(listing).rejects.toMatchObject({
          code: 'HARNESS_TERMINATION_UNCONFIRMED',
          message: notStopped(first),
          retriable: false,
          submission: 'definitely-not-submitted',
        });
      },
    );
  });
});
