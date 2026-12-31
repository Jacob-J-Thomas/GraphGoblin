// #714 follow-up: an isolated turn switches `multi_agent_v2` off only when the CLI lists it, and the
// plugin listing leaves the remote catalog out only when the CLI lists `remote_plugin`.
//
// Uses the built adapter (packages/adapter-codex/dist) and the bundled Codex CLI with a disposable
// CODEX_HOME whose configuration turns `multi_agent_v2` on. No turn, server or plugin is started.
// With --owner it also reads the owner's `codex features list` (names only, read-only).
//
//   pnpm --filter @graphgoblin/adapter-codex... build
//   node docs/qa/2026-12-31-714-codex-tool-access/scripts/multi-agent-v2.mjs [--owner]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const packet = resolve(here, '..');
const dist = (file) => pathToFileURL(join(repo, 'packages/adapter-codex/dist', file)).href;
const { CodexHarness } = await import(dist('harness.js'));
const { bundledCli, runCli } = await import(dist('cli.js'));
const { listedFeatures } = await import(dist('isolation.js'));
const { planTools, machineNeeds, inspectMachine, turnConfig } = await import(dist('tools.js'));

const git = (...args) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim();
const candidate = {
  commit: git('rev-parse', 'HEAD'),
  adapterSourceDirty: git('status', '--porcelain', '--', 'packages/adapter-codex/src') !== '',
};
const cli = bundledCli();
assert(cli, 'the bundled Codex CLI must be installed');

const root = await mkdtemp(join(tmpdir(), 'gg-714-v2-'));
const home = join(root, 'home');
const work = join(root, 'work');
await Promise.all([mkdir(home), mkdir(work)]);
// The disposable home turns the newer feature on, as an owner could.
await writeFile(join(home, 'config.toml'), '[features]\nmulti_agent_v2 = true\n');
const env = { PATH: process.env.PATH, HOME: home, CODEX_HOME: home, LANG: 'en_US.UTF-8' };
const codex = (args) => runCli({ ...cli, cwd: work, env }, args, 60_000);
const state = (text, name) =>
  new RegExp(`^${name}\\s+\\S+(?:\\s\\S+)*\\s+(true|false)$`, 'm').exec(text)?.[1] ?? 'absent';
const ISOLATION = ['plugins', 'apps', 'memories', 'hooks', 'multi_agent', 'goals', 'multi_agent_v2'];

const version = (await codex(['--version'])).stdout.trim();
const baseline = await codex(['features', 'list']);
assert.equal(baseline.code, 0);
const unknown = await codex(['features', 'list', '--config', 'features.gg714_unknown_feature=false']);

// The adapter's generated arguments through the real SDK, on the package's argument-recording fake
// CLI, once for a CLI that lists the newer features and once for one that does not.
const preload = pathToFileURL(join(repo, 'packages/adapter-codex/src/fixtures/argv-cli.mjs')).href;
const NEWER = ['apps', 'goals', 'hooks', 'memories', 'multi_agent', 'multi_agent_v2', 'plugins', 'remote_plugin'];
const OLDER = ['apps', 'goals', 'hooks', 'memories', 'multi_agent', 'plugins'];
async function generated(configured, features) {
  const scratch = await mkdtemp(join(root, 'argv-'));
  const argv = join(scratch, 'argv.json');
  const calls = join(scratch, 'calls.jsonl');
  const harness = new CodexHarness({
    codexBinary: process.execPath,
    env: {
      ...env,
      NODE_OPTIONS: `--import=${preload}`,
      GG_FAKE_CODEX_ARGV: argv,
      GG_FAKE_CODEX_CALLS: calls,
      GG_FAKE_CODEX_FEATURES: JSON.stringify(features),
    },
  });
  await harness.start(
    {
      workingDirectory: scratch,
      model: 'gpt-6-luna',
      effort: 'low',
      tools: { configured, mcpServers: [] },
      options: { sandbox: 'read-only', approval: 'never' },
      turn: { prompt: 'capture' },
    },
    new AbortController().signal,
  ).result;
  const args = JSON.parse(await readFile(argv, 'utf8'));
  const listings = (await readFile(calls, 'utf8'))
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line).argv);
  return {
    config: args.filter((_arg, index) => args[index - 1] === '--config'),
    listings,
  };
}
const shapes = {
  isolatedNewerCli: await generated('isolated', NEWER),
  isolatedOlderCli: await generated('isolated', OLDER),
  inheritNewerCli: await generated('inherit', NEWER),
  inheritOlderCli: await generated('inherit', OLDER),
};
const THREAD_KEYS = /^(model_reasoning_effort|sandbox_workspace_write\.|web_search|approval_policy)/;
const isolatedFlags = shapes.isolatedNewerCli.config
  .filter((c) => !THREAD_KEYS.test(c))
  .flatMap((c) => ['--config', c]);
const applied = await codex(['features', 'list', ...isolatedFlags]);
assert.equal(applied.code, 0);

// The adapter's own pre-dispatch inspection of the disposable home with the real CLI.
const plan = planTools({
  tools: { configured: 'isolated', mcpServers: [] },
  options: { sandbox: 'read-only', approval: 'never' },
});
const machine = await inspectMachine({ ...cli, env }, runCli, 15_000, work, undefined, machineNeeds(plan));
const predispatchFeatures = turnConfig(plan, machine).features;

const evidence = {
  schemaVersion: 1,
  issue: 714,
  followUp: 'multi_agent_v2 and remote_plugin, switched only when the CLI lists them',
  candidate,
  codexCli: version,
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  turnsStarted: 0,
  installedCli: {
    listsMultiAgentV2: state(baseline.stdout, 'multi_agent_v2') !== 'absent',
    listsRemotePlugin: state(baseline.stdout, 'remote_plugin') !== 'absent',
    multiAgentV2FromHomeConfig: state(baseline.stdout, 'multi_agent_v2'),
    unknownFeatureKeyControl: {
      exit: unknown.code,
      refusedAsUnknownField: /unknown configuration field `features\.gg714_unknown_feature`/.test(
        unknown.output,
      ),
    },
    withIsolatedArguments: Object.fromEntries(ISOLATION.map((name) => [name, state(applied.stdout, name)])),
  },
  generated: {
    isolatedNewerCli: {
      multiAgentV2Off: shapes.isolatedNewerCli.config.includes('features.multi_agent_v2=false'),
      listings: shapes.isolatedNewerCli.listings,
    },
    isolatedOlderCli: {
      multiAgentV2Key: shapes.isolatedOlderCli.config.some((c) => c.startsWith('features.multi_agent_v2')),
      listings: shapes.isolatedOlderCli.listings,
    },
    inheritNewerCli: { listings: shapes.inheritNewerCli.listings },
    inheritOlderCli: { listings: shapes.inheritOlderCli.listings },
  },
  predispatch: {
    featureNamesListed: machine.features?.length,
    turnFeatures: predispatchFeatures,
  },
};
assert.equal(evidence.installedCli.listsMultiAgentV2, true);
assert.equal(evidence.installedCli.multiAgentV2FromHomeConfig, 'true');
assert.equal(evidence.installedCli.unknownFeatureKeyControl.refusedAsUnknownField, true);
assert.equal(evidence.installedCli.withIsolatedArguments.multi_agent_v2, 'false');
assert.equal(evidence.generated.isolatedNewerCli.multiAgentV2Off, true);
assert.equal(evidence.generated.isolatedOlderCli.multiAgentV2Key, false);
assert.equal(predispatchFeatures.multi_agent_v2, false);

if (process.argv.includes('--owner')) {
  const scratch = await mkdtemp(join(tmpdir(), 'gg-714-v2-owner-'));
  const ownerEnv = { ...process.env };
  delete ownerEnv.CODEX_HOME;
  const names = await listedFeatures({ ...cli, env: ownerEnv }, runCli, 15_000, scratch, undefined);
  evidence.owner = {
    codexHome: '~/.codex',
    featureNamesListed: names.length,
    listsPlugins: names.includes('plugins'),
    listsMultiAgentV2: names.includes('multi_agent_v2'),
    listsRemotePlugin: names.includes('remote_plugin'),
  };
  await rm(scratch, { recursive: true, force: true });
}

await writeFile(join(packet, 'evidence', 'multi-agent-v2.json'), JSON.stringify(evidence, null, 2) + '\n');
await rm(root, { recursive: true, force: true });
console.log(JSON.stringify({ recorded: 'evidence/multi-agent-v2.json', owner: Boolean(evidence.owner) }));
