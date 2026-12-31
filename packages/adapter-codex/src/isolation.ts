import type { CodexOptions } from '@openai/codex-sdk';
import { plainCodexConfigSegment } from '@graphgoblin/contracts';
import type { CliCommand, CliRunner } from './cli.js';

/**
 * The Codex configuration mechanics behind tool access (ADR-0096; the policy is in `tools.ts`):
 * `--config` layering, the isolation defaults, and the read-only CLI listings a turn needs.
 *
 * The CLI loads `~/.codex/config.toml` (and a trusted project's `.codex/config.toml`) for every
 * turn. It resolves installed and remote plugins, including their enabled/disabled state and
 * their own MCP servers.
 *
 * - `features.<name>=false` switches a feature off; `features.plugins=false` removes every local
 *   and remote plugin and the MCP servers they bring.
 * - `--config` overrides merge into the loaded tables, so `mcp_servers={}` clears nothing and a
 *   non-table value fails the configuration. Each configured server is switched off by name with
 *   `mcp_servers.<name>.enabled=false`; naming a server that is not configured also fails the
 *   configuration, so the names come from the CLI itself (`codex mcp list --json`).
 * - Arrays replace, so `notify=[]` removes the turn-completion program.
 * - Among repeated `--config` keys the last one wins.
 * - The CLI splits every `--config` key on dots and reads each part as one TOML key, quotes
 *   included. `plugins.graphgoblin@graphgoblin-local.enabled=false` therefore switches that plugin
 *   off, while `plugins."graphgoblin@graphgoblin-local".enabled=false` names a different key and is
 *   ignored without an error (CLI 0.179.0, docs/qa/2026-12-31-714-codex-tool-access).
 *
 * Every key segment that GraphGoblin builds from data it does not own, a listed server name or a
 * node override key, must be one plain TOML key (letters, digits, `_`, `-`) and not `__proto__`,
 * `constructor` or `prototype` (QA423-01, review round 1). Anything else refuses the turn before
 * it starts, and the configuration is built from prototype-free tables.
 */

type Config = NonNullable<CodexOptions['config']>;
type ConfigValue = Config[string];

export const isTable = (value: unknown): value is Config =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A node override the loop refuses to pass: the pinned definition cannot run as authored. */
export function overrideRefusal(path: string): Error {
  return Object.assign(
    new Error(
      `The Codex config override key ${JSON.stringify(path.slice(0, 200))} cannot be passed through --config, so the turn did not start: every key segment must be letters, digits, "_" or "-", and not __proto__, constructor or prototype.`,
    ),
    {
      code: 'HARNESS_INVALID_CONFIGURATION',
      retriable: false,
      submission: 'definitely-not-submitted' as const,
    },
  );
}

/**
 * Features that bring the machine's own installs, account connectors or personal state into a
 * turn, or change what an unattended turn can do: ChatGPT apps, memories, lifecycle
 * hooks, sub-agent spawning (`multi_agent`) and goals. The CLI's own code-mode host
 * (`code_mode_host`) is its tool host, not an extension, and stays on: without it a turn runs no
 * command.
 */
export const ISOLATED_FEATURES = ['apps', 'memories', 'hooks', 'multi_agent', 'goals'] as const;

/**
 * Isolated features newer than the CLI compatibility floor (0.160.0), switched off only when the
 * CLI's `features list` names them: CLI 0.179.0 refuses a `--config` key for a feature it does not
 * know ("unknown configuration field"), so an older CLI would refuse every isolated turn.
 * `multi_agent_v2` is the stable successor of `multi_agent` in 0.179.0.
 */
export const LISTED_ISOLATED_FEATURES = ['multi_agent_v2'] as const;

/**
 * A configuration table whose keys are all its own (QA423-01). Server names and authored keys
 * such as `__proto__`, `constructor` or `toString` are ordinary keys to the CLI. A table without
 * a prototype stores and reads them as ordinary keys; on a plain object, assigning `__proto__`
 * changes the prototype instead and the key is lost, and the other names read inherited members.
 */
export function table(entries: Iterable<readonly [string, ConfigValue]> = []): Config {
  const out = Object.create(null) as Config;
  for (const [key, value] of entries) out[key] = value;
  return out;
}

/**
 * What an `isolated` turn starts from (ADR-0096): every plugin, ChatGPT apps, memories, hooks,
 * sub-agents and goals switched off, and no `notify` program. `listed` holds the feature names the
 * CLI reports; each `LISTED_ISOLATED_FEATURES` entry among them is switched off too. An `inherit`
 * turn applies none of these.
 */
export function isolationDefaults(listed: readonly string[] = []): Config {
  const optional = LISTED_ISOLATED_FEATURES.filter((name) => listed.includes(name));
  return table([
    [
      'features',
      table(['plugins', ...ISOLATED_FEATURES, ...optional].map((name) => [name, false] as const)),
    ],
    ['notify', []],
  ]);
}

/** `mcp_servers.<name>.enabled=false` for each server the machine configures, in listed order. */
export function serverSwitches(names: readonly string[]): Config {
  return names.length
    ? table([
        ['mcp_servers', table(names.map((name) => [name, table([['enabled', false]])] as const))],
      ])
    : table();
}

/** Dotted keys become nested tables, as the CLI splits every `--config` key on dots. */
function expand(config: Config): Config {
  const out = table();
  for (const [key, raw] of Object.entries(config)) {
    const value = isTable(raw) ? expand(raw) : raw;
    const path = key.split('.');
    const leaf = path.pop()!;
    let current = out;
    for (const part of path) {
      const next = current[part];
      current = current[part] = isTable(next) ? next : table();
    }
    const existing = current[leaf];
    current[leaf] = isTable(value) && isTable(existing) ? merge(existing, value) : value;
  }
  return out;
}

function merge(base: Config, override: Config): Config {
  const out = table(Object.entries(base));
  for (const [key, value] of Object.entries(override)) {
    const current = out[key];
    out[key] = isTable(current) && isTable(value) ? merge(current, value) : value;
  }
  return out;
}

/**
 * Layer configurations; a later layer wins key path by key path. Arrays and scalars replace,
 * tables merge, as the CLI layers its own configuration.
 */
export function layerConfig(...layers: Config[]): Config {
  return layers.reduce<Config>((acc, layer) => merge(acc, expand(layer)), table());
}

/** The CLI's own words for a failure: its non-empty lines joined, bounded to 300 characters. */
function excerpt(text: string): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  // A long startup warning (for example PATH aliases under a temporary CODEX_HOME) must not
  // consume the bound and hide the configuration error the owner needs to repair.
  const error = lines.findIndex((line) => /^error:/i.test(line));
  return (error < 0 ? lines : lines.slice(error)).join(' | ').slice(0, 300);
}

/** What a listing reads: the configured MCP servers, the installed plugins or the CLI's features. */
type Listed = "the machine's MCP servers" | "the machine's plugins" | 'its features';

function listingFailure(
  listed: Listed,
  code: 'HARNESS_NOT_INSTALLED' | 'HARNESS_TURN_FAILED' | 'HARNESS_TERMINATION_UNCONFIRMED',
  reason: string,
): Error {
  return Object.assign(
    new Error(`Codex could not list ${listed}, so the turn did not start: ${reason}`),
    { code, retriable: false, submission: 'definitely-not-submitted' as const },
  );
}

/** `runCli`'s first failure for a cancelled call, in the words Node uses for an aborted spawn. */
const CANCELLED = 'The operation was aborted';

/**
 * A listing process that did not confirm that it stopped (#506). Its first failure is named only
 * when it is exactly `runCli`'s own words for this call's deadline or cancellation, rebuilt from
 * this call's values; any other text, the CLI's output and paths never reach the message.
 */
function listingNotStopped(listed: Listed, spawnError: string | undefined, timeoutMs: number) {
  const first =
    spawnError === `timed out after ${timeoutMs} ms`
      ? `timed out after ${timeoutMs} ms`
      : spawnError === CANCELLED
        ? 'was cancelled'
        : 'failed';
  return listingFailure(
    listed,
    'HARNESS_TERMINATION_UNCONFIRMED',
    `the listing ${first} and its process did not confirm that it stopped; it may still be running.`,
  );
}

/**
 * The standalone listing an isolated turn switches off by name. It runs with plugins off so it
 * names no plugin-owned server: `mcp_servers.<name>.enabled=false` for one of those would declare
 * an incomplete standalone entry and fail the configuration, and the plugin feature switch already
 * covers them. Never derive this list only from the execution defaults (ADR-0067).
 */
export const LISTING_ARGS = [
  'mcp',
  'list',
  '--json',
  ...['plugins', ...ISOLATED_FEATURES].flatMap((name) => ['--config', `features.${name}=false`]),
];

/** The installed plugins as the CLI resolves them in a working directory. */
export const PLUGIN_LISTING_ARGS = ['plugin', 'list', '--json'];

/**
 * Leaves the remote catalog out of the plugin listing, when the CLI has that feature: without it
 * the listing reads only local configuration and marketplaces (about 0.4 s on the owner's
 * machine), while with it the same listing did not finish within 60 s. GraphGoblin's own plugin is
 * never in the remote catalog.
 */
const REMOTE_CATALOG_OFF = ['--config', 'features.remote_plugin=false'];

/** `--config features.plugins=<value>` when the turn's own configuration sets the plugin feature. */
function pluginFeatureArgs(plugins: boolean | undefined): string[] {
  return plugins === undefined ? [] : ['--config', `features.plugins=${plugins}`];
}

/**
 * One read-only listing in `cwd`, with the turn's CLI, environment and signal: its stdout. A
 * process that did not confirm that it stopped fails `HARNESS_TERMINATION_UNCONFIRMED` before any
 * other outcome is read; the harness keeps that code even when the turn was cancelled.
 */
async function listingOutput(
  listed: Listed,
  cli: CliCommand | undefined,
  run: CliRunner,
  timeoutMs: number,
  args: string[],
  cwd: string | undefined,
  signal: AbortSignal | undefined,
): Promise<string> {
  if (!cli) throw listingFailure(listed, 'HARNESS_NOT_INSTALLED', 'the Codex CLI was not found.');
  const command = `${args[0]} ${args[1]}`;
  const result = await run({ ...cli, ...(cwd ? { cwd } : {}) }, args, timeoutMs, signal);
  if (result.terminationUnconfirmed) throw listingNotStopped(listed, result.spawnError, timeoutMs);
  if (result.spawnError !== undefined)
    throw listingFailure(
      listed,
      /enoent/i.test(result.spawnError) ? 'HARNESS_NOT_INSTALLED' : 'HARNESS_TURN_FAILED',
      `the CLI did not run (${result.spawnError}).`,
    );
  if (result.code !== 0)
    throw listingFailure(
      listed,
      'HARNESS_TURN_FAILED',
      `${command} exited ${result.code}: ${excerpt(result.output)}`,
    );
  // Only stdout carries the listing; warnings or logs the CLI writes to stderr are not part of it.
  return result.stdout;
}

/** One read-only listing whose stdout is JSON (`--json`). */
async function listing(
  listed: Listed,
  cli: CliCommand | undefined,
  run: CliRunner,
  timeoutMs: number,
  args: string[],
  cwd: string | undefined,
  signal: AbortSignal | undefined,
): Promise<unknown> {
  const stdout = await listingOutput(listed, cli, run, timeoutMs, args, cwd, signal);
  try {
    return JSON.parse(stdout) as unknown;
  } catch {
    throw listingFailure(
      listed,
      'HARNESS_TURN_FAILED',
      `${args[0]} ${args[1]} printed no JSON: ${excerpt(stdout)}`,
    );
  }
}

/** One `features list` row: name, stage (which may contain a space), effective state. */
const FEATURE_ROW = /^([a-z0-9_]+)\s+\S.*\s(?:true|false)$/;

/**
 * The feature names the CLI knows, from `codex features list` (a table, not JSON). Only names are
 * read. A listing without `plugins`, a feature every supported CLI has, is not one this adapter
 * can read, so it refuses the turn rather than leaving a feature on.
 */
export async function listedFeatures(
  cli: CliCommand | undefined,
  run: CliRunner,
  timeoutMs: number,
  cwd: string | undefined,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const stdout = await listingOutput(
    'its features',
    cli,
    run,
    timeoutMs,
    ['features', 'list'],
    cwd,
    signal,
  );
  const names = stdout
    .split(/\r?\n/)
    .map((line) => FEATURE_ROW.exec(line.trim())?.[1])
    .filter((name): name is string => name !== undefined);
  if (!names.includes('plugins'))
    throw listingFailure(
      'its features',
      'HARNESS_TURN_FAILED',
      'features list printed an unexpected shape.',
    );
  return names;
}

/** The names in `mcp list --json` output. Nothing else is read: entries carry env values. */
function serverNames(listed: unknown): string[] {
  if (
    !Array.isArray(listed) ||
    !listed.every((entry) => isTable(entry) && typeof entry['name'] === 'string')
  )
    throw listingFailure(
      "the machine's MCP servers",
      'HARNESS_TURN_FAILED',
      'mcp list printed an unexpected shape.',
    );
  return listed.map((entry) => (entry as { name: string }).name);
}

/**
 * The names of the standalone MCP servers the CLI would start in `cwd` (plugins and the other
 * isolated features off), read from the CLI itself so every configuration layer it loads (user,
 * profile, trusted project) is included. An isolated turn switches each one off by name.
 */
export async function configuredServers(
  cli: CliCommand | undefined,
  run: CliRunner,
  timeoutMs: number,
  cwd: string | undefined,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const names = serverNames(
    await listing("the machine's MCP servers", cli, run, timeoutMs, LISTING_ARGS, cwd, signal),
  );
  // Validated before any argument is built: a name the loop cannot pass as one plain key stops
  // the turn rather than leaving that server enabled (QA423-01).
  const unusable = names.find((name) => !plainCodexConfigSegment(name));
  if (unusable !== undefined)
    throw listingFailure(
      "the machine's MCP servers",
      'HARNESS_TURN_FAILED',
      `the server name ${JSON.stringify(unusable.slice(0, 100))} cannot be switched off through --config.`,
    );
  return names;
}

/**
 * Every MCP server name the CLI lists in `cwd` with the turn's plugin feature, standalone and
 * plugin-owned, for the declared-server name check only. Nothing is switched off by these names,
 * so they need not be plain keys.
 */
export async function listedServers(
  cli: CliCommand | undefined,
  run: CliRunner,
  timeoutMs: number,
  cwd: string | undefined,
  signal: AbortSignal | undefined,
  plugins: boolean | undefined,
): Promise<string[]> {
  const args = ['mcp', 'list', '--json', ...pluginFeatureArgs(plugins)];
  return serverNames(
    await listing("the machine's MCP servers", cli, run, timeoutMs, args, cwd, signal),
  );
}

/** One installed plugin as `codex plugin list --json` reports it. */
export interface InstalledPlugin {
  /** `<plugin>@<marketplace>`, the key of its `[plugins."<id>"]` table. */
  pluginId: string;
  /** The plugin manifest's name. */
  name: string;
  enabled: boolean;
}

/**
 * The plugins installed for `cwd` and whether each is enabled, with the turn's plugin feature, as
 * the CLI resolves them (user and trusted project layers). Read-only: it starts no plugin.
 * `features` are the names the CLI lists; the remote catalog is left out when it has one.
 */
export async function installedPlugins(
  cli: CliCommand | undefined,
  run: CliRunner,
  timeoutMs: number,
  cwd: string | undefined,
  signal: AbortSignal | undefined,
  plugins: boolean | undefined,
  features: readonly string[],
): Promise<InstalledPlugin[]> {
  const args = [
    ...PLUGIN_LISTING_ARGS,
    ...(features.includes('remote_plugin') ? REMOTE_CATALOG_OFF : []),
    ...pluginFeatureArgs(plugins),
  ];
  const listed = await listing("the machine's plugins", cli, run, timeoutMs, args, cwd, signal);
  const installed = isTable(listed) ? listed['installed'] : undefined;
  if (
    !Array.isArray(installed) ||
    !installed.every(
      (entry) =>
        isTable(entry) &&
        typeof entry['pluginId'] === 'string' &&
        typeof entry['name'] === 'string' &&
        typeof entry['enabled'] === 'boolean',
    )
  )
    throw listingFailure(
      "the machine's plugins",
      'HARNESS_TURN_FAILED',
      'plugin list printed an unexpected shape.',
    );
  return installed.map((entry) => {
    const { pluginId, name, enabled } = entry as unknown as InstalledPlugin;
    return { pluginId, name, enabled };
  });
}
