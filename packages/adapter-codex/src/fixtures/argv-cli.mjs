// A controlled fake Codex CLI (no provider) for argument assertions through the real SDK. The SDK
// spawns `<codexPathOverride> exec --experimental-json ...`; the test sets that path to this Node
// executable and preloads this module with NODE_OPTIONS=--import, so the process records the exact
// arguments the CLI would receive, completes one turn and exits before Node runs a script named
// `exec`. Any other Node process that inherits the preload is left alone.
//
// Before a turn the harness runs the read-only listings its tool access needs (ADR-0096). This
// fake answers them as CLI 0.179.0 does, after a warning on stderr:
// - `mcp list --json`: one entry per standalone server named in GG_FAKE_CODEX_MCP (a JSON array of
//   names, default none), plus the plugin-owned names in GG_FAKE_CODEX_PLUGIN_MCP unless the
//   arguments switch plugins off. GG_FAKE_CODEX_MCP_EXIT makes it fail with that code.
// - `plugin list --json`: `{installed: GG_FAKE_CODEX_PLUGINS, available: []}` (a JSON array of
//   `{pluginId, name, enabled}`, default none), or nothing installed when the arguments switch
//   plugins off. GG_FAKE_CODEX_PLUGINS_STDOUT replaces the whole stdout; GG_FAKE_CODEX_PLUGINS_EXIT
//   makes it fail with that code.
// - `features list`: one table row per name in GG_FAKE_CODEX_FEATURES (a JSON array; default the
//   CLI 0.179.0 names that matter here, `multi_agent_v2` and `remote_plugin` included).
//   GG_FAKE_CODEX_FEATURES_STDOUT replaces the whole stdout; GG_FAKE_CODEX_FEATURES_EXIT makes it
//   fail with that code.
// GG_FAKE_CODEX_LISTING records the last `mcp list` call's arguments and working directory, and
// GG_FAKE_CODEX_CALLS appends every listing's `{argv, cwd}` as one JSON line.
import { appendFileSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { basename } from 'node:path';
import process from 'node:process';

const command = basename(process.argv[1] ?? '');
const argv = [command, ...process.argv.slice(2)];
const pluginsOff = argv.includes('features.plugins=false');

function listingCall() {
  if (process.env.GG_FAKE_CODEX_CALLS)
    appendFileSync(
      process.env.GG_FAKE_CODEX_CALLS,
      JSON.stringify({ argv, cwd: process.cwd() }) + '\n',
    );
  // The real CLI can warn on stderr (for example about PATH aliases under a temporary
  // CODEX_HOME); only stdout carries the JSON.
  writeSync(2, 'WARNING: proceeding, even though we could not create PATH aliases\n');
}

function exitWith(variable) {
  const exit = Number(process.env[variable] ?? 0);
  if (exit) {
    writeSync(2, 'Error: failed to load configuration\n');
    process.exit(exit);
  }
}

if (command === 'mcp' && process.argv.includes('list')) {
  if (process.env.GG_FAKE_CODEX_LISTING)
    writeFileSync(process.env.GG_FAKE_CODEX_LISTING, JSON.stringify({ argv, cwd: process.cwd() }));
  listingCall();
  exitWith('GG_FAKE_CODEX_MCP_EXIT');
  const names = [
    ...JSON.parse(process.env.GG_FAKE_CODEX_MCP ?? '[]'),
    ...(pluginsOff ? [] : JSON.parse(process.env.GG_FAKE_CODEX_PLUGIN_MCP ?? '[]')),
  ];
  writeSync(
    1,
    JSON.stringify(
      names.map((name) => ({
        name,
        enabled: true,
        transport: { type: 'stdio', command: 'fake', args: [], env: { FAKE_SECRET: 'listed' } },
      })),
    ) + '\n',
  );
  process.exit(0);
}

const FEATURES_0179 = [
  'apps',
  'goals',
  'hooks',
  'memories',
  'multi_agent',
  'multi_agent_v2',
  'plugins',
  'remote_plugin',
];

if (command === 'features' && process.argv.includes('list')) {
  listingCall();
  exitWith('GG_FAKE_CODEX_FEATURES_EXIT');
  const names = JSON.parse(process.env.GG_FAKE_CODEX_FEATURES ?? JSON.stringify(FEATURES_0179));
  const rows = names.map((name) => `${name.padEnd(41)}under development  false`);
  writeSync(1, (process.env.GG_FAKE_CODEX_FEATURES_STDOUT ?? rows.join('\n')) + '\n');
  process.exit(0);
}

if (command === 'plugin' && process.argv.includes('list')) {
  listingCall();
  exitWith('GG_FAKE_CODEX_PLUGINS_EXIT');
  const installed = pluginsOff ? [] : JSON.parse(process.env.GG_FAKE_CODEX_PLUGINS ?? '[]');
  writeSync(
    1,
    (process.env.GG_FAKE_CODEX_PLUGINS_STDOUT ?? JSON.stringify({ installed, available: [] })) +
      '\n',
  );
  process.exit(0);
}

if (command === 'exec' && process.argv.includes('--experimental-json')) {
  try {
    readFileSync(0);
  } catch {
    // The prompt is not needed; a closed or empty stdin is fine.
  }
  writeFileSync(process.env.GG_FAKE_CODEX_ARGV, JSON.stringify(process.argv.slice(2)));
  const print = (event) => writeSync(1, JSON.stringify(event) + '\n');
  print({ type: 'thread.started', thread_id: 'argv-thread' });
  print({ type: 'turn.started' });
  print({
    type: 'item.completed',
    item: { id: 'answer', type: 'agent_message', text: 'Recorded' },
  });
  print({
    type: 'turn.completed',
    usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 },
  });
  process.exit(0);
}
