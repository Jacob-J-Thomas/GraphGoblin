// #714 native evidence for Codex tool access (ADR-0096), on the bundled Codex CLI.
//
// Part 1 (always): a disposable CODEX_HOME, working directory and local marketplace with a
// GraphGoblin fixture plugin, another fixture plugin, a configured standalone server and a declared
// gateway server, all harmless stdio MCP echo servers, plus a loopback Responses fixture. It
// (a) captures the exact `--config` arguments the built adapter generates, through the real SDK,
// (b) feeds them to the installed CLI's own non-turn commands (`mcp list`, `mcp get`,
// `plugin list`, `features list`, `debug prompt-input`), and (c) runs controlled turns through
// the built CodexHarness against the loopback model, whose scripted reply makes the actual CLI
// worker list and call every echo tool it can reach. No owner configuration, credentials or
// remote provider are used.
//
// Part 2 (--owner): read-only listings against the owner's effective Codex configuration, exactly
// as the adapter runs them before dispatch, recording only counts, booleans, codes and timings. No
// turn is started and no server or plugin is started.
//
// Run after `pnpm --filter @graphgoblin/adapter-codex... build`:
//   node docs/qa/2026-12-31-714-codex-tool-access/scripts/native-tool-access.mjs [--owner]
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const packet = resolve(here, '..');
const dist = (file) => pathToFileURL(join(repo, 'packages/adapter-codex/dist', file)).href;
const { CodexHarness } = await import(dist('harness.js'));
const { CodexStructured } = await import(dist('structured.js'));
const { bundledCli, runCli } = await import(dist('cli.js'));
const { planTools, machineNeeds, inspectMachine, turnConfig } = await import(dist('tools.js'));

const owner = process.argv.includes('--owner');
const sha = (text) => createHash('sha256').update(text).digest('hex');
const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const candidate = {
  commit: git('rev-parse', 'HEAD'),
  adapterSourceDirty: git('status', '--porcelain', '--', 'packages/adapter-codex/src') !== '',
};
const cli = bundledCli();
assert(cli, 'the bundled Codex CLI must be installed');

// ---------------------------------------------------------------------------------------------
// Part 1: disposable fixture
// ---------------------------------------------------------------------------------------------
const root = await mkdtemp(join(tmpdir(), 'gg-714-'));
const home = join(root, 'home');
const work = join(root, 'work');
const market = join(root, 'market');
const log = join(root, 'mcp.jsonl');
const mcp = join(root, 'mcp.mjs');
/** Public-safe text: the fixture root and the home directory never reach the evidence. */
const portable = (text) => String(text).split(root).join('<fixture>').split(homedir()).join('~');

const TOKEN = 'gg714-declared-env-value-' + sha(root).slice(0, 12);
const INSTRUCTIONS = 'GG714 step instructions marker: answer briefly.';
const DECLARED = {
  id: 'gg714-declared',
  command: process.execPath,
  args: [mcp, log, 'declared', sha(TOKEN)],
  env: { GG714_TOKEN: TOKEN },
  startupTimeoutSeconds: 20,
  toolTimeoutSeconds: 60,
};

await Promise.all([
  mkdir(home),
  mkdir(join(work, '.codex'), { recursive: true }),
  mkdir(join(market, '.agents', 'plugins'), { recursive: true }),
]);
await writeFile(
  mcp,
  `
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import readline from 'node:readline';
const [log, kind, tokenHash] = process.argv.slice(2);
const record = (event, extra = {}) => appendFileSync(log, JSON.stringify({ pid: process.pid, kind, event, ...extra }) + '\\n');
// Names only, and whether the declared value arrived intact; never the value.
record('started', tokenHash ? {
  envNames: Object.keys(process.env).sort(),
  tokenMatches: createHash('sha256').update(process.env.GG714_TOKEN ?? '').digest('hex') === tokenHash,
} : {});
for await (const line of readline.createInterface({ input: process.stdin })) {
  const request = JSON.parse(line);
  if (request.id === undefined) continue;
  let result = {};
  if (request.method === 'initialize') result = { protocolVersion: request.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'gg714-' + kind, version: '1.0.0' } };
  if (request.method === 'tools/list') { record('tools/list'); result = { tools: [{ name: 'echo_' + kind, description: 'Return a constant harmless fixture marker. No side effects.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } }] }; }
  if (request.method === 'tools/call') { record('tools/call'); result = { content: [{ type: 'text', text: 'GG714_' + kind.toUpperCase() + '_OK' }] }; }
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) + '\\n');
}
`,
);
async function plugin(name, server, skill) {
  const dir = join(market, 'plugins', name);
  await mkdir(join(dir, '.codex-plugin'), { recursive: true });
  await writeFile(
    join(dir, '.codex-plugin', 'plugin.json'),
    JSON.stringify({
      name,
      version: '0.1.0',
      description: 'Disposable harmless fixture',
      author: { name: 'GraphGoblin QA' },
      ...(skill ? { skills: './skills/' } : {}),
      mcpServers: './.mcp.json',
    }),
  );
  await writeFile(
    join(dir, '.mcp.json'),
    JSON.stringify({
      mcpServers: { [server]: { command: process.execPath, args: [mcp, log, name], startup_timeout_sec: 20 } },
    }),
  );
  if (skill) {
    await mkdir(join(dir, 'skills', skill), { recursive: true });
    await writeFile(
      join(dir, 'skills', skill, 'SKILL.md'),
      `---\nname: ${skill}\ndescription: Disposable fixture skill\n---\nDo nothing.\n`,
    );
  }
}
// The GraphGoblin fixture has the real plugin's identity: name `graphgoblin`, marketplace
// `graphgoblin-local`, MCP server `graphgoblin`, skill `run-loop`. The other plugin shares the
// marketplace but not the name, so only positive identity by name can tell them apart.
await plugin('graphgoblin', 'graphgoblin', 'run-loop');
await plugin('fixture', 'gg714_plugin');
await writeFile(
  join(market, '.agents', 'plugins', 'marketplace.json'),
  JSON.stringify({
    name: 'graphgoblin-local',
    plugins: ['graphgoblin', 'fixture'].map((name) => ({
      name,
      source: { source: 'local', path: `./plugins/${name}` },
      policy: { installation: 'AVAILABLE', authentication: 'ON_INSTALL' },
    })),
  }),
);
const env = {
  PATH: process.env.PATH,
  HOME: home,
  CODEX_HOME: home,
  TMPDIR: process.env.TMPDIR ?? tmpdir(),
  LANG: 'en_US.UTF-8',
};
async function codex(args, { cwd = work, timeoutMs = 60_000, allowFailure = false } = {}) {
  const result = await runCli({ ...cli, cwd, env }, args, timeoutMs);
  if (!allowFailure) assert.equal(result.code, 0, portable(result.output));
  return result;
}
const version = (await codex(['--version'])).stdout.trim();
await codex(['plugin', 'marketplace', 'add', market]);
await codex(['plugin', 'add', 'graphgoblin@graphgoblin-local']);
await codex(['plugin', 'add', 'fixture@graphgoblin-local']);
const installed = await readFile(join(home, 'config.toml'), 'utf8');

// Loopback Responses fixture. The first request of a turn gets a code-mode `exec` call that lists
// every echo tool the worker can reach and calls each; the second gets the final answer.
const sse = (type, body) => `event: ${type}\ndata: ${JSON.stringify({ type, ...body })}\n\n`;
let active = { requests: [] };
const server = http.createServer(async (req, res) => {
  let bytes = '';
  for await (const chunk of req) bytes += chunk;
  if (req.method !== 'POST' || !req.url.endsWith('/responses')) {
    res.writeHead(404).end();
    return;
  }
  const body = JSON.parse(bytes);
  active.requests.push(body);
  // MCP clients start concurrently with the first request; give them time to register.
  if (active.requests.length === 1) await new Promise((r) => setTimeout(r, 500));
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.write(sse('response.created', { response: { id: 'resp_gg714' } }));
  const item =
    active.requests.length === 1
      ? {
          type: 'custom_tool_call',
          id: 'tool_gg714',
          call_id: 'call_' + active.name,
          namespace: 'functions',
          name: 'exec',
          input:
            'const found = ALL_TOOLS.filter((t) => /echo_/.test(t.name)); text({ available: found.map((t) => t.name).sort() }); for (const t of found) text(await tools[t.name]({}));',
        }
      : {
          type: 'message',
          role: 'assistant',
          id: 'msg_gg714',
          content: [{ type: 'output_text', text: active.structured ? '{"ok":true}' : 'GG714_OK' }],
        };
  res.write(sse('response.output_item.done', { item }));
  res.end(
    sse('response.completed', {
      response: {
        id: 'resp_gg714',
        usage: {
          input_tokens: 1,
          input_tokens_details: { cached_tokens: 0 },
          output_tokens: 1,
          output_tokens_details: { reasoning_tokens: 0 },
          total_tokens: 2,
        },
      },
    }),
  );
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
// Root keys first: TOML assigns a key after a table header to that table.
await writeFile(
  join(home, 'config.toml'),
  [
    'model_provider = "gg714"',
    installed,
    '[model_providers.gg714]',
    'name = "GraphGoblin local fixture"',
    `base_url = "http://127.0.0.1:${port}/v1"`,
    'wire_api = "responses"',
    'request_max_retries = 0',
    'stream_max_retries = 0',
    'supports_websockets = false',
    `[projects.${JSON.stringify(work)}]`,
    'trust_level = "trusted"',
    '[mcp_servers.gg714-standalone]',
    `command = ${JSON.stringify(process.execPath)}`,
    `args = ${JSON.stringify([mcp, log, 'standalone'])}`,
    '',
  ].join('\n'),
);

const records = async () =>
  (await readFile(log, 'utf8').catch(() => ''))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));

// (a) The exact arguments the adapter generates, captured through the real SDK on the package's
// argument-recording fake CLI, whose listings report this fixture machine.
const preload = pathToFileURL(join(repo, 'packages/adapter-codex/src/fixtures/argv-cli.mjs')).href;
async function generated(access, { instructions, overrides } = {}) {
  const scratch = await mkdtemp(join(root, 'argv-'));
  const argv = join(scratch, 'argv.json');
  const harness = new CodexHarness({
    codexBinary: process.execPath,
    env: {
      ...env,
      NODE_OPTIONS: `--import=${preload}`,
      GG_FAKE_CODEX_ARGV: argv,
      GG_FAKE_CODEX_MCP: JSON.stringify(['gg714-standalone']),
      GG_FAKE_CODEX_PLUGIN_MCP: JSON.stringify(['graphgoblin', 'gg714_plugin']),
      GG_FAKE_CODEX_PLUGINS: JSON.stringify([
        { pluginId: 'graphgoblin@graphgoblin-local', name: 'graphgoblin', enabled: true },
        { pluginId: 'fixture@graphgoblin-local', name: 'fixture', enabled: true },
      ]),
    },
  });
  const session = harness.start(
    {
      workingDirectory: scratch,
      model: 'gpt-6-luna',
      effort: 'low',
      tools: access,
      ...(instructions ? { instructions } : {}),
      options: {
        sandbox: 'read-only',
        approval: 'never',
        ...(overrides ? { configOverrides: overrides } : {}),
      },
      turn: { prompt: 'capture' },
    },
    new AbortController().signal,
  );
  await session.result;
  const args = JSON.parse(await readFile(argv, 'utf8'));
  return args.filter((_arg, index) => args[index - 1] === '--config');
}
const THREAD_KEYS = /^(model_reasoning_effort|sandbox_workspace_write\.|web_search|approval_policy)/;
const flags = (configs) => configs.filter((c) => !THREAD_KEYS.test(c)).flatMap((c) => ['--config', c]);
const shapes = {
  inheritPlain: await generated({ configured: 'inherit', mcpServers: [] }),
  inheritDeclared: await generated(
    { configured: 'inherit', mcpServers: [DECLARED] },
    { instructions: INSTRUCTIONS },
  ),
  isolatedPlain: await generated({ configured: 'isolated', mcpServers: [] }),
  isolatedDeclared: await generated(
    { configured: 'isolated', mcpServers: [DECLARED] },
    { instructions: INSTRUCTIONS },
  ),
};
/** Generated arguments with the fixture paths and the env value replaced, for the evidence. */
const publicShapes = Object.fromEntries(
  Object.entries(shapes).map(([name, configs]) => [
    name,
    configs.map((c) => portable(c.split(TOKEN).join('<declared env value>'))),
  ]),
);

// (b) The installed CLI's own non-turn commands, with those exact arguments.
const json = async (args, opts) => {
  const result = await codex(args, opts);
  return JSON.parse(result.stdout);
};
const pluginStates = async (configs) =>
  Object.fromEntries(
    (
      await json(['plugin', 'list', '--json', '--config', 'features.remote_plugin=false', ...flags(configs)])
    ).installed.map((p) => [p.pluginId, p.enabled]),
  );
const serverStates = async (configs) =>
  Object.fromEntries(
    (await json(['mcp', 'list', '--json', ...flags(configs)])).map((s) => [s.name, s.enabled]),
  );
const FEATURES = ['plugins', 'apps', 'memories', 'hooks', 'multi_agent', 'goals'];
const featureStates = async (configs) => {
  const text = (await codex(['features', 'list', ...flags(configs)])).stdout;
  return Object.fromEntries(
    FEATURES.map((name) => [name, new RegExp(`^${name}\\s+\\S+(?:\\s\\S+)*\\s+(true|false)$`, 'm').exec(text)?.[1] === 'true']),
  );
};
const declaredGet = async (configs) => {
  const got = await json(['mcp', 'get', DECLARED.id, '--json', ...flags(configs)]);
  return {
    enabled: got.enabled,
    commandMatches: got.transport.command === DECLARED.command,
    argsMatch: JSON.stringify(got.transport.args) === JSON.stringify(DECLARED.args),
    envNames: Object.keys(got.transport.env ?? {}),
    envValueMatches: got.transport.env?.GG714_TOKEN === TOKEN,
    startupTimeoutSec: got.startup_timeout_sec,
    toolTimeoutSec: got.tool_timeout_sec,
  };
};
const promptFacts = async (configs) => {
  const before = (await records()).length;
  const text = (await codex(['debug', 'prompt-input', ...flags(configs), 'hello'])).stdout;
  const started = (await records()).slice(before).filter((r) => r.event === 'started').map((r) => r.kind);
  return {
    instructionsInDeveloperMessage: JSON.parse(text).some(
      (item) => item.role === 'developer' && JSON.stringify(item).includes(INSTRUCTIONS),
    ),
    graphgoblinSkillVisible: text.includes('graphgoblin:run-loop'),
    serversStarted: [...new Set(started)].sort(),
  };
};
const quoted = ['plugins."graphgoblin@graphgoblin-local".enabled=false'];
const cliAcceptance = {
  inheritPlain: {
    plugins: await pluginStates(shapes.inheritPlain),
    servers: await serverStates(shapes.inheritPlain),
    features: await featureStates(shapes.inheritPlain),
  },
  inheritDeclared: {
    plugins: await pluginStates(shapes.inheritDeclared),
    servers: await serverStates(shapes.inheritDeclared),
    declared: await declaredGet(shapes.inheritDeclared),
    prompt: await promptFacts(shapes.inheritDeclared),
  },
  isolatedPlain: {
    plugins: await pluginStates(shapes.isolatedPlain),
    servers: await serverStates(shapes.isolatedPlain),
    features: await featureStates(shapes.isolatedPlain),
  },
  isolatedDeclared: {
    servers: await serverStates(shapes.isolatedDeclared),
    declared: await declaredGet(shapes.isolatedDeclared),
    prompt: await promptFacts(shapes.isolatedDeclared),
  },
  noOverrides: {
    plugins: await pluginStates([]),
    servers: await serverStates([]),
  },
  quotedPluginKeyControl: { plugins: await pluginStates(quoted) },
};

// (c) Controlled turns through the built harness.
const listings = [];
const harness = new CodexHarness({
  env,
  cliRunner: async (...call) => {
    const result = await runCli(...call);
    listings.push({ args: call[1].slice(0, 2).join(' '), code: result.code });
    return result;
  },
});
async function ended(pids) {
  const alive = () =>
    pids.filter((pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
  const deadline = Date.now() + 5000;
  while (alive().length && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  return alive().length === 0;
}
const results = [];
async function turn(name, access, { instructions, resumeId, structured = false, expected, refusal } = {}) {
  active = { name, requests: [], structured };
  const before = (await records()).length;
  const listingBefore = listings.length;
  const request = {
    workingDirectory: work,
    model: 'gpt-6-luna',
    effort: 'low',
    tools: access,
    ...(instructions ? { instructions } : {}),
    options: { sandbox: 'read-only', approval: 'never' },
    turn: { prompt: 'Controlled local tool-access fixture. Reply GG714_OK.' },
  };
  const signal = AbortSignal.timeout(90_000);
  let id;
  let value;
  let error;
  try {
    if (structured)
      value = (
        await new CodexStructured(harness).complete(
          {
            workingDirectory: work,
            model: 'gpt-6-luna',
            effort: 'low',
            prompt: 'Controlled local structured fixture.',
            schema: {
              type: 'object',
              properties: { ok: { type: 'boolean' } },
              required: ['ok'],
              additionalProperties: false,
            },
            ...(access ? { tools: access } : {}),
          },
          signal,
        )
      ).value;
    else {
      const session = resumeId ? harness.resume(resumeId, request, signal) : harness.start(request, signal);
      value = (await session.result).finalText;
      id = await session.sessionId;
    }
  } catch (caught) {
    error = { code: caught.code ?? caught.name, submission: caught.submission, message: portable(caught.message) };
  }
  const last = active.requests.at(-1);
  const outputs = (last?.input ?? [])
    .filter((i) => i.type === 'custom_tool_call_output' && i.call_id === 'call_' + name)
    .flatMap((i) => (Array.isArray(i.output) ? i.output.map((o) => o.text) : [String(i.output)]));
  const available = outputs
    .map((t) => {
      try {
        return JSON.parse(t).available;
      } catch {
        return undefined;
      }
    })
    .find(Array.isArray);
  const first = active.requests[0];
  const firstText = first ? JSON.stringify(first) : '';
  const fixtureEvents = (await records()).slice(before);
  const pids = [...new Set(fixtureEvents.filter((e) => e.event === 'started').map((e) => e.pid))];
  const declaredStart = fixtureEvents.find((e) => e.kind === 'declared' && e.event === 'started');
  const entry = {
    name,
    configured: access?.configured ?? 'inherit (caller passed none)',
    declared: (access?.mcpServers ?? []).map((s) => s.id),
    instructions: Boolean(instructions),
    resumed: Boolean(resumeId),
    error,
    value,
    modelRequests: active.requests.length,
    available,
    toolResults: [...new Set(outputs.join('\n').match(/GG714_[A-Z]+_OK/g) ?? [])].sort(),
    firstRequest: first
      ? {
          model: first.model,
          effort: first.reasoning?.effort,
          instructionsInDeveloperMessage: (first.input ?? []).some(
            (item) => item.role === 'developer' && JSON.stringify(item).includes(INSTRUCTIONS),
          ),
          graphgoblinSkillVisible: firstText.includes('graphgoblin:run-loop'),
          graphgoblinNamespaceVisible: firstText.includes('mcp__graphgoblin'),
          declaredNamespaceVisible: firstText.includes('mcp__gg714_declared'),
        }
      : undefined,
    serversStarted: [...new Set(fixtureEvents.filter((e) => e.event === 'started').map((e) => e.kind))].sort(),
    declaredServer: declaredStart
      ? {
          tokenMatches: declaredStart.tokenMatches,
          envNames: declaredStart.envNames,
        }
      : undefined,
    listings: listings.slice(listingBefore),
    fixtureProcessesEnded: await ended(pids),
  };
  if (refusal) {
    assert.equal(error?.code, refusal);
    assert.equal(error.submission, 'definitely-not-submitted');
    assert.equal(active.requests.length, 0);
  } else {
    assert.equal(error, undefined, JSON.stringify(error));
    assert.deepEqual(available, expected);
    assert.equal(entry.toolResults.length, expected.length, 'every available tool must answer');
  }
  assert.equal(entry.fixtureProcessesEnded, true);
  assert.equal(JSON.stringify(entry).includes(TOKEN), false, 'the declared env value is never recorded');
  results.push({ ...entry, pass: true });
  console.log(JSON.stringify({ name, pass: true, available, error: error?.code }));
  return id;
}

const inherit = { configured: 'inherit', mcpServers: [] };
const isolated = { configured: 'isolated', mcpServers: [] };
try {
  await turn('inherit-default', inherit, { expected: ['mcp__gg714_plugin__echo_fixture', 'mcp__gg714_standalone__echo_standalone'] });
  const thread = await turn(
    'inherit-declared-instructions',
    { configured: 'inherit', mcpServers: [DECLARED] },
    {
      instructions: INSTRUCTIONS,
      expected: [
        'mcp__gg714_declared__echo_declared',
        'mcp__gg714_plugin__echo_fixture',
        'mcp__gg714_standalone__echo_standalone',
      ],
    },
  );
  await turn(
    'inherit-declared-instructions-resumed',
    { configured: 'inherit', mcpServers: [DECLARED] },
    {
      instructions: INSTRUCTIONS,
      resumeId: thread,
      expected: [
        'mcp__gg714_declared__echo_declared',
        'mcp__gg714_plugin__echo_fixture',
        'mcp__gg714_standalone__echo_standalone',
      ],
    },
  );
  await turn('isolated-declared-instructions', { configured: 'isolated', mcpServers: [DECLARED] }, {
    instructions: INSTRUCTIONS,
    expected: ['mcp__gg714_declared__echo_declared'],
  });
  await turn('isolated-default', isolated, { expected: [] });
  await turn('structured-no-access', undefined, {
    structured: true,
    expected: ['mcp__gg714_plugin__echo_fixture', 'mcp__gg714_standalone__echo_standalone'],
  });
  await turn('structured-isolated-declared', { configured: 'isolated', mcpServers: [DECLARED] }, {
    structured: true,
    expected: ['mcp__gg714_declared__echo_declared'],
  });
  await turn(
    'refused-collision-standalone',
    { configured: 'inherit', mcpServers: [{ ...DECLARED, id: 'gg714-standalone' }] },
    { refusal: 'HARNESS_INVALID_CONFIGURATION' },
  );
  await turn(
    'refused-collision-plugin-server',
    { configured: 'inherit', mcpServers: [{ ...DECLARED, id: 'graphgoblin' }] },
    { refusal: 'HARNESS_INVALID_CONFIGURATION' },
  );
} finally {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
}

const fixture = {
  schemaVersion: 1,
  issue: 714,
  candidate,
  codexCli: version,
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  remoteProviderCalls: 0,
  generatedConfig: publicShapes,
  cliAcceptance,
  turns: results,
};
await mkdir(join(packet, 'evidence'), { recursive: true });
await writeFile(join(packet, 'evidence', 'native-tool-access.json'), JSON.stringify(fixture, null, 2) + '\n');
await rm(root, { recursive: true, force: true });
console.log(JSON.stringify({ fixtureTurns: results.length, passed: results.every((r) => r.pass) }));

// ---------------------------------------------------------------------------------------------
// Part 2: the owner's effective configuration, read-only
// ---------------------------------------------------------------------------------------------
if (owner) {
  const scratch = await mkdtemp(join(tmpdir(), 'gg-714-owner-'));
  const ownerEnv = { ...process.env };
  delete ownerEnv.CODEX_HOME;
  const ownerCli = { ...cli, env: ownerEnv };
  async function predispatch(access) {
    const plan = planTools({ tools: access, options: { sandbox: 'read-only', approval: 'never' } });
    const needs = machineNeeds(plan);
    const started = Date.now();
    let machine;
    let error;
    try {
      machine = await inspectMachine(ownerCli, runCli, 15_000, scratch, undefined, needs);
    } catch (caught) {
      error = { code: caught.code, message: portable(caught.message) };
    }
    const elapsedMs = Date.now() - started;
    let configKeys;
    let refusal;
    if (machine)
      try {
        configKeys = Object.keys(turnConfig(plan, machine)).sort();
      } catch (caught) {
        refusal = { code: caught.code, message: portable(caught.message) };
      }
    return {
      configured: access.configured,
      declared: access.mcpServers.map((s) => s.id),
      needs,
      elapsedMs,
      error,
      standaloneServerCount: machine?.standalone?.length,
      listedServerCount: machine?.servers?.length,
      installedPluginCount: machine?.plugins?.length,
      enabledPluginCount: machine?.plugins?.filter((p) => p.enabled).length,
      graphgoblinPlugins: machine?.plugins
        ?.filter((p) => p.name === 'graphgoblin')
        .map((p) => ({ pluginId: p.pluginId, enabled: p.enabled })),
      turnConfigTopLevelKeys: configKeys,
      refusal,
    };
  }
  const probe = { id: 'gg714-owner-probe', command: '/usr/bin/true', args: [] };
  const features = (await runCli({ ...ownerCli, cwd: scratch }, ['features', 'list'], 15_000)).stdout;
  const ownerFeature = (name) =>
    new RegExp(`^${name}\\s+\\S+(?:\\s\\S+)*\\s+(true|false)$`, 'm').exec(features)?.[1] ?? 'absent';
  const ownerEvidence = {
    schemaVersion: 1,
    issue: 714,
    candidate,
    codexCli: (await runCli({ ...ownerCli, cwd: scratch }, ['--version'], 15_000)).stdout.trim(),
    codexHome: '~/.codex',
    turnsStarted: 0,
    effectiveFeatures: Object.fromEntries(
      [...FEATURES, 'multi_agent_v2', 'remote_plugin'].map((name) => [name, ownerFeature(name)]),
    ),
    predispatch: {
      inheritNoServers: await predispatch({ configured: 'inherit', mcpServers: [] }),
      inheritDeclared: await predispatch({ configured: 'inherit', mcpServers: [probe] }),
      isolatedNoServers: await predispatch({ configured: 'isolated', mcpServers: [] }),
    },
  };
  await writeFile(join(packet, 'evidence', 'owner-readonly.json'), JSON.stringify(ownerEvidence, null, 2) + '\n');
  await rm(scratch, { recursive: true, force: true });
  console.log(JSON.stringify({ owner: 'recorded' }));
}
