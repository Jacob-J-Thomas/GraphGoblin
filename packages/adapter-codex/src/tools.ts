import {
  invalidCodexConfigKeyPath,
  plainCodexConfigSegment,
  type GatewayMcpServer,
  type ToolConfigured,
} from '@graphgoblin/contracts';
import type { HarnessStartRequest } from '@graphgoblin/engine';
import type { CodexOptions } from '@openai/codex-sdk';
import {
  configuredServers,
  installedPlugins,
  isolationDefaults,
  isTable,
  layerConfig,
  listedFeatures,
  listedServers,
  overrideRefusal,
  serverSwitches,
  table,
  type InstalledPlugin,
} from './isolation.js';
import type { CliCommand, CliRunner } from './cli.js';
import { sanitizeConfig } from './options.js';

/**
 * Codex tool access (ADR-0096, #714): what one turn's `--config` arguments say, from the
 * engine's resolved access, the step's instructions and the node's raw overrides.
 *
 * - **`inherit`**: no isolation switch. Configured plugins, standalone MCP servers, ChatGPT apps,
 *   memories, hooks, sub-agents, goals and the `notify` program follow the machine's effective
 *   Codex configuration; GraphGoblin never forces a disabled feature on and never edits it.
 * - **`isolated`**: nothing configured is inherited. Plugins and the other isolated features are
 *   switched off, `notify` is emptied, and every standalone server the CLI lists is switched off
 *   by name. A newer feature such as `multi_agent_v2` is switched off when the CLI's
 *   `features list` names it, since the CLI refuses a key for a feature it does not know.
 * - **Declared servers**: each gateway server the step selects becomes `mcp_servers.<id>.*` with
 *   `enabled=true`, in either mode. An id that is also a server name in the machine's
 *   configuration (standalone or plugin-owned) is refused before the turn: the override would
 *   merge into that server instead of declaring a new one.
 * - **Instructions**: the step's rendered instructions become `developer_instructions`. They
 *   replace a `developer_instructions` value from the machine's configuration for the turn;
 *   `AGENTS.md` files are unaffected. A node whose raw overrides also set `developer_instructions`
 *   is refused rather than silently choosing one.
 * - **GraphGoblin's own plugin** (ADR-0096 §2) is off inside loop turns. Whenever plugins can load,
 *   the CLI's plugin listing for the turn's directory identifies it by manifest name; each
 *   enabled copy is switched off with `plugins.<id>.enabled=false`. An id the dotted key cannot
 *   address refuses the turn instead.
 *
 * Order of the layers, a later one winning key path by key path:
 *
 * 1. `isolated` only: `mcp_servers.<name>.enabled=false` for each listed standalone server, and
 *    the isolation defaults with each listed newer feature (`LISTED_ISOLATED_FEATURES`).
 * 2. `isolated` only: the isolation defaults (`isolationDefaults`).
 * 3. Declared servers.
 * 4. Instructions.
 * 5. The node's raw `configOverrides`, an advanced Codex-only control applied after the defaults as
 *    ADR-0063 decided. It may deliberately turn back on something `isolated` switched off (for
 *    example `features.plugins=true`, or one machine server), and may adjust a declared server.
 * 6. The GraphGoblin plugin exclusion, after the raw overrides so that none can undo it.
 * 7. The SDK's thread options (model, effort, sandbox, approval, network access, web search),
 *    emitted by the SDK after all of these, so explicit node settings always win.
 *
 * Codex's `exec --experimental-json` stream reports no MCP server status (CLI 0.179.0 emits none,
 * even for a server that fails to start), so the harness emits no `tools` event.
 */

type Config = NonNullable<CodexOptions['config']>;

/** GraphGoblin's own Codex plugin: its manifest name (`apps/plugin-codex/plugin/graphgoblin`). */
export const GRAPHGOBLIN_PLUGIN = 'graphgoblin';

/**
 * A plugin id one dotted `--config` key can address: `<plugin>@<marketplace>` of plain segments.
 * CLI 0.179.0 accepts and applies `plugins.graphgoblin@graphgoblin-local.enabled=false`; an id with
 * a dot, a quote or other punctuation cannot be passed as one key part.
 */
const ADDRESSABLE_PLUGIN_ID = /^[A-Za-z0-9_-]+@[A-Za-z0-9_-]+$/;

/**
 * Declared env values shorter than this are not redacted from error text: they cannot be told
 * apart from ordinary words and codes, and the contract already says env values are not secrets.
 */
const REDACT_MIN_LENGTH = 4;

/** One turn's tool access, decided before any CLI work. */
export interface ToolPlan {
  configured: ToolConfigured;
  /** Layers 2 to 5: the configuration that does not depend on the machine. */
  config: Config;
  /** Ids of the declared gateway servers, in selected order. */
  declared: readonly string[];
  /** `features.plugins` after layer 5, when a layer sets it to a boolean. */
  plugins: boolean | undefined;
  /** Declared env values, never to be reported. */
  secrets: readonly string[];
}

/** A pinned refusal: the run's pinned definition cannot run as sent, so it is not resumable. */
export function invalidConfiguration(message: string): Error {
  return Object.assign(new Error(message), {
    code: 'HARNESS_INVALID_CONFIGURATION',
    retriable: false,
    submission: 'definitely-not-submitted' as const,
  });
}

/** An unpaired UTF-16 surrogate, which a TOML string cannot carry (the CLI would misread it). */
const LONE_SURROGATE = /\p{Cs}/u;

function unencodable(what: string): Error {
  return invalidConfiguration(
    `${what} cannot be passed through --config, so the turn did not start: the text contains an unpaired UTF-16 surrogate, which a TOML string cannot carry.`,
  );
}

/** `mcp_servers.<id>.*` for one declared gateway server, refused when it cannot be encoded. */
function declaredServer(server: GatewayMcpServer): readonly [string, Config] {
  const { id } = server;
  const label = `The gateway MCP server ${JSON.stringify(id.slice(0, 100))}`;
  if (!plainCodexConfigSegment(id))
    throw invalidConfiguration(
      `${label} cannot be declared through --config, so the turn did not start: its id must be one plain key.`,
    );
  const env = Object.entries(server.env ?? {});
  const unplain = env.find(([name]) => !plainCodexConfigSegment(name));
  if (unplain)
    throw invalidConfiguration(
      `${label} cannot be declared through --config, so the turn did not start: the environment variable name ${JSON.stringify(unplain[0].slice(0, 100))} is not one plain key.`,
    );
  if (LONE_SURROGATE.test(server.command)) throw unencodable(`${label}'s command`);
  if (server.args.some((arg) => LONE_SURROGATE.test(arg)))
    throw unencodable(`An argument of ${label.charAt(0).toLowerCase()}${label.slice(1)}`);
  const odd = env.find(([, value]) => LONE_SURROGATE.test(value));
  if (odd) throw unencodable(`${label}'s environment variable ${odd[0]}`);
  return [
    id,
    table([
      ['command', server.command],
      ['args', [...server.args]],
      ...(env.length ? [['env', table(env)] as const] : []),
      ...(server.startupTimeoutSeconds !== undefined
        ? [['startup_timeout_sec', server.startupTimeoutSeconds] as const]
        : []),
      ...(server.toolTimeoutSeconds !== undefined
        ? [['tool_timeout_sec', server.toolTimeoutSeconds] as const]
        : []),
      ['enabled', true],
    ]),
  ];
}

/**
 * Layers 2 to 5 of a turn's configuration. Throws a pinned refusal for a raw override key the CLI
 * cannot read as plain segments (review round 1), for instructions set twice, and for a declared
 * server or instructions the configuration cannot encode.
 */
export function planTools(
  request: Pick<HarnessStartRequest, 'options' | 'tools' | 'instructions'>,
): ToolPlan {
  const { options, tools } = request;
  const unplain = invalidCodexConfigKeyPath(options.configOverrides);
  if (unplain !== undefined) throw overrideRefusal(unplain.join('.'));
  const overrides = sanitizeConfig(options.configOverrides ?? {}) as Config;
  // An empty rendering adds nothing: it must not erase configured developer instructions.
  const instructions = request.instructions || undefined;
  if (instructions !== undefined) {
    if (Object.hasOwn(layerConfig(overrides), 'developer_instructions'))
      throw invalidConfiguration(
        'The step sets instructions and its Codex configOverrides also set developer_instructions, so the turn did not start: keep one of them.',
      );
    if (LONE_SURROGATE.test(instructions)) throw unencodable("The step's instructions");
  }
  const servers = tools.mcpServers.map(declaredServer);
  const config = layerConfig(
    tools.configured === 'isolated' ? isolationDefaults() : table(),
    servers.length ? table([['mcp_servers', table(servers)]]) : table(),
    instructions !== undefined ? table([['developer_instructions', instructions]]) : table(),
    overrides,
  );
  const features = config['features'];
  const plugins = isTable(features) ? features['plugins'] : undefined;
  return {
    configured: tools.configured,
    config,
    declared: servers.map(([id]) => id),
    plugins: typeof plugins === 'boolean' ? plugins : undefined,
    secrets: [
      ...new Set(
        tools.mcpServers.flatMap((server) =>
          Object.values(server.env ?? {}).filter((value) => value.length >= REDACT_MIN_LENGTH),
        ),
      ),
    ].sort((a, b) => b.length - a.length),
  };
}

/** Replace every declared env value in text the harness reports. */
export function redact(text: string, secrets: readonly string[]): string {
  return secrets.reduce((out, secret) => out.split(secret).join('[redacted]'), text);
}

/** What the machine's Codex configuration holds, as far as a turn needs to know. */
export interface MachineTools {
  /** Standalone server names (plugins off): an isolated turn switches each off. */
  standalone?: readonly string[];
  /** Every server name the turn's configuration lists, for the declared-server name check. */
  servers?: readonly string[];
  /** Installed plugins, for GraphGoblin plugin detection. */
  plugins?: readonly InstalledPlugin[];
  /** The feature names the CLI lists, for keys only some CLI versions accept. */
  features?: readonly string[];
}

/** Which read-only listings a turn needs before it starts. */
export interface MachineNeeds {
  standalone: boolean;
  /** Feature names: an isolated turn's newer features, and the plugin listing's remote catalog. */
  features: boolean;
  servers: boolean;
  plugins: boolean;
  /** The turn's own plugin feature, applied to the listings that depend on it. */
  pluginFeature: boolean | undefined;
}

export function machineNeeds(plan: ToolPlan): MachineNeeds {
  const pluginsCanLoad = plan.plugins !== false;
  const isolated = plan.configured === 'isolated';
  return {
    standalone: isolated,
    features: isolated || pluginsCanLoad,
    // An isolated turn with plugins off has no server beyond the standalone listing.
    servers: plan.declared.length > 0 && (!isolated || pluginsCanLoad),
    plugins: pluginsCanLoad,
    pluginFeature: plan.plugins,
  };
}

/**
 * The listings `needs` asks for, one after another, each with the turn's CLI, environment,
 * working directory and signal. Each is read-only and starts no server or plugin.
 */
export async function inspectMachine(
  cli: CliCommand | undefined,
  run: CliRunner,
  timeoutMs: number,
  cwd: string | undefined,
  signal: AbortSignal | undefined,
  needs: MachineNeeds,
): Promise<MachineTools> {
  const standalone = needs.standalone
    ? await configuredServers(cli, run, timeoutMs, cwd, signal)
    : undefined;
  signal?.throwIfAborted();
  const features = needs.features
    ? await listedFeatures(cli, run, timeoutMs, cwd, signal)
    : undefined;
  signal?.throwIfAborted();
  const servers = needs.servers
    ? await listedServers(cli, run, timeoutMs, cwd, signal, needs.pluginFeature)
    : undefined;
  signal?.throwIfAborted();
  const plugins = needs.plugins
    ? await installedPlugins(cli, run, timeoutMs, cwd, signal, needs.pluginFeature, features ?? [])
    : undefined;
  return {
    ...(standalone ? { standalone } : {}),
    ...(features ? { features } : {}),
    ...(servers ? { servers } : {}),
    ...(plugins ? { plugins } : {}),
  };
}

/**
 * The turn's complete configuration: the plan with the machine-dependent layers 1 and 6. Refuses
 * a declared server whose id the machine already configures (pinned, not resumable) and an enabled
 * GraphGoblin plugin it cannot switch off (the machine's configuration, so resumable once fixed).
 */
export function turnConfig(plan: ToolPlan, machine: MachineTools): Config {
  const configured = new Set([...(machine.standalone ?? []), ...(machine.servers ?? [])]);
  const clash = plan.declared.find((id) => configured.has(id));
  if (clash !== undefined)
    throw invalidConfiguration(
      `The gateway MCP server ${JSON.stringify(clash)} has the same name as an MCP server in the machine's Codex configuration, so the turn did not start: rename one of them.`,
    );
  const own = (machine.plugins ?? []).filter(
    (plugin) => plugin.name === GRAPHGOBLIN_PLUGIN && plugin.enabled,
  );
  const unaddressable = own.find((plugin) => !ADDRESSABLE_PLUGIN_ID.test(plugin.pluginId));
  if (unaddressable)
    throw Object.assign(
      new Error(
        `Codex would load GraphGoblin's own plugin ${JSON.stringify(unaddressable.pluginId.slice(0, 100))} from the machine's configuration and cannot switch it off for this turn, so the turn did not start: disable that plugin in the Codex configuration, or use isolated tool access.`,
      ),
      { code: 'HARNESS_TURN_FAILED', retriable: false, submission: 'definitely-not-submitted' },
    );
  const exclusion = own.length
    ? table([
        [
          'plugins',
          table(own.map((plugin) => [plugin.pluginId, table([['enabled', false]])] as const)),
        ],
      ])
    : table();
  const isolated = plan.configured === 'isolated';
  return layerConfig(
    isolated ? serverSwitches(machine.standalone ?? []) : table(),
    // The defaults again, now with the newer features this CLI lists; the plan's own layers follow,
    // so a raw override still wins.
    isolated ? isolationDefaults(machine.features ?? []) : table(),
    plan.config,
    exclusion,
  );
}
