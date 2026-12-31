import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';
import type { GatewayMcpServer } from '@graphgoblin/contracts';
import { ClaudeHarnessError } from './errors.js';
import type { ClaudeLaunch } from './policy.js';
import { GRAPHGOBLIN_PLUGIN } from './protocol.js';

/**
 * The `--mcp-config` document for the declared gateway servers (#715): stdio servers with their
 * command, arguments and extra environment. `toolTimeoutSeconds` maps to Claude's documented
 * per-server `timeout`, which caps each tool call in milliseconds. Claude has no per-server
 * startup timeout; {@link launchEnvironment} maps `startupTimeoutSeconds` to `MCP_TIMEOUT`.
 */
export function mcpConfigDocument(servers: readonly GatewayMcpServer[]): string {
  return JSON.stringify({
    mcpServers: Object.fromEntries(
      servers.map((server) => [
        server.id,
        {
          type: 'stdio',
          command: server.command,
          args: [...server.args],
          ...(server.env ? { env: Object.fromEntries(Object.entries(server.env)) } : {}),
          ...(server.toolTimeoutSeconds === undefined
            ? {}
            : { timeout: server.toolTimeoutSeconds * 1000 }),
        },
      ]),
    ),
  });
}

/** Claude's documented MCP startup wait when `MCP_TIMEOUT` is unset. */
export const DEFAULT_MCP_STARTUP_MS = 30_000;

/** The longest startup any declared server asked for, else Claude's default. */
export function mcpStartupMs(servers: readonly GatewayMcpServer[]): number {
  const asked = servers.flatMap((server) =>
    server.startupTimeoutSeconds === undefined ? [] : [server.startupTimeoutSeconds * 1000],
  );
  return asked.length ? Math.max(...asked) : DEFAULT_MCP_STARTUP_MS;
}

/**
 * Environment one turn adds to the subscription environment (#715). Whenever MCP servers can load,
 * `MCP_CONNECTION_NONBLOCKING=0` makes Claude wait for them at startup, so the init record and the
 * pre-prompt status report every server, claude.ai connectors included. `MCP_TIMEOUT` is
 * process-wide: the longest declared startup timeout also applies to inherited servers. The
 * isolated launch with declared servers runs without `--safe-mode`, so it also turns off claude.ai
 * connectors and automatic memory, which safe mode would otherwise suppress.
 */
export function launchEnvironment(
  launch: ClaudeLaunch,
  servers: readonly GatewayMcpServer[],
): NodeJS.ProcessEnv {
  const declared = servers.length > 0;
  if (launch.configured === 'isolated' && !declared) return {};
  return {
    MCP_CONNECTION_NONBLOCKING: '0',
    ...(servers.some((server) => server.startupTimeoutSeconds !== undefined)
      ? { MCP_TIMEOUT: String(mcpStartupMs(servers)) }
      : {}),
    ...(launch.configured === 'isolated'
      ? { ENABLE_CLAUDEAI_MCP_SERVERS: 'false', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }
      : {}),
  };
}

/** Fresh names tried before a run of name collisions fails. */
const PRIVATE_DIRECTORY_ATTEMPTS = 4;

/** A per-turn `--mcp-config` file and its private folder, removed by `dispose`. */
export interface McpConfigFile {
  path: string;
  dispose(): Promise<void>;
}

/**
 * Writes the declared servers to `mcp-config.json` (mode 0600) inside a fresh, exclusively created
 * folder (mode 0700) under the gateway's temporary directory, never the authored working
 * directory. On Windows the modes are ignored and the per-user temporary folder's access control
 * applies. `dispose` removes the folder; it never throws.
 */
export async function writeMcpConfig(servers: readonly GatewayMcpServer[]): Promise<McpConfigFile> {
  for (let attempt = 1; ; attempt += 1) {
    const directory = join(tmpdir(), `gg-claude-mcp-${randomBytes(6).toString('hex')}`);
    try {
      await mkdir(directory, { mode: 0o700 });
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code !== 'EEXIST' ||
        attempt === PRIVATE_DIRECTORY_ATTEMPTS
      )
        throw new ClaudeHarnessError(
          'HARNESS_TURN_FAILED',
          'Claude could not create the private folder for its declared MCP servers',
        );
      continue;
    }
    const dispose = async () => {
      try {
        await rm(directory, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // Removal is retried above; a later failure must not replace the turn's own outcome.
      }
    };
    const path = join(directory, 'mcp-config.json');
    try {
      await writeFile(path, mcpConfigDocument(servers), { flag: 'wx', mode: 0o600 });
    } catch {
      await dispose();
      throw new ClaudeHarnessError(
        'HARNESS_TURN_FAILED',
        'Claude could not write the configuration of its declared MCP servers',
      );
    }
    return { path, dispose };
  }
}

/** Admin-managed settings files that can enable a plugin beyond `--settings` (per platform). */
export function managedSettingsFiles(platform: NodeJS.Platform): string[] {
  return platform === 'win32'
    ? ['C:\\Program Files\\ClaudeCode\\managed-settings.json']
    : ['/Library/Application Support/ClaudeCode/managed-settings.json'];
}

const unreadable = () =>
  new ClaudeHarnessError(
    'HARNESS_INVALID_CONFIGURATION',
    'Claude configuration files could not be read to apply tool access; check the permissions of the Claude settings and MCP configuration files',
  );
const absent = (error: unknown) =>
  ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

/** Parsed JSON, or undefined when absent or invalid (print mode ignores invalid settings). */
async function readJson(path: string): Promise<unknown> {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (absent(error)) return undefined;
    throw unreadable();
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/** `graphgoblin@<source>` ids a settings document enables. */
function enabledOwnPlugins(document: unknown): string[] {
  if (typeof document !== 'object' || document === null) return [];
  const enabled = (document as { enabledPlugins?: unknown }).enabledPlugins;
  if (typeof enabled !== 'object' || enabled === null || Array.isArray(enabled)) return [];
  return Object.entries(enabled)
    .filter(([id, on]) => id.startsWith(`${GRAPHGOBLIN_PLUGIN}@`) && on === true)
    .map(([id]) => id);
}

/** Where Claude loads the owner's configuration from, read without changing anything. */
export interface ClaudeConfigSources {
  /** The account's home (`HOME`, or `USERPROFILE` on Windows); ignored unless absolute. */
  home: string | undefined;
  workingDirectory: string;
  managed: readonly string[];
}

/**
 * GraphGoblin's own plugin (ADR-0096 §2) is identified by its plugin name in Claude's own
 * sources, read-only: `enabledPlugins` in the managed, user, project and local settings, and a
 * plugin folder in the user's skills directory (`<name>@skills-dir`, the documented local install
 * of apps/plugin-claude). Returns the ids to turn off for the session with `--settings`, which
 * Claude applies above user, project and local settings (natively qualified for the skills-dir
 * and inline sources on 2.1.358). Managed settings rank above `--settings`, so a plugin they
 * enable refuses the turn before launch. The init record's provenance check stays the backstop.
 */
export async function ownPluginExclusions(sources: ClaudeConfigSources): Promise<string[]> {
  for (const path of sources.managed)
    if (enabledOwnPlugins(await readJson(path)).length)
      throw new ClaudeHarnessError(
        'HARNESS_UNSUPPORTED_POLICY',
        "GraphGoblin's own Claude plugin is enabled by managed settings and cannot be excluded from loop turns; use isolated tool access",
      );
  const ids = new Set<string>();
  const cwd = resolve(sources.workingDirectory);
  const home = sources.home && isAbsolute(sources.home) ? sources.home : undefined;
  const settings = [
    ...(home ? [join(home, '.claude', 'settings.json')] : []),
    join(cwd, '.claude', 'settings.json'),
    join(cwd, '.claude', 'settings.local.json'),
  ];
  for (const path of settings)
    for (const id of enabledOwnPlugins(await readJson(path))) ids.add(id);
  if (home) {
    const skills = join(home, '.claude', 'skills');
    let entries: string[] = [];
    try {
      entries = await readdir(skills);
    } catch (error) {
      if (!absent(error)) throw unreadable();
    }
    for (const entry of entries.slice(0, 1000)) {
      const manifest = await readJson(join(skills, entry, '.claude-plugin', 'plugin.json'));
      if (
        typeof manifest === 'object' &&
        manifest !== null &&
        (manifest as { name?: unknown }).name === GRAPHGOBLIN_PLUGIN
      )
        ids.add(`${GRAPHGOBLIN_PLUGIN}@skills-dir`);
    }
  }
  return [...ids].sort();
}

/** Session settings that turn the given plugin ids off. */
export function exclusionSettings(ids: readonly string[]): string {
  return JSON.stringify({ enabledPlugins: Object.fromEntries(ids.map((id) => [id, false])) });
}

/** Server names in an `mcpServers` object. */
function serverNames(container: unknown): string[] {
  if (typeof container !== 'object' || container === null) return [];
  const servers = (container as { mcpServers?: unknown }).mcpServers;
  return typeof servers === 'object' && servers !== null && !Array.isArray(servers)
    ? Object.keys(servers)
    : [];
}

/**
 * In `inherit`, Claude keeps a declared `--mcp-config` server and silently drops a configured
 * server of the same name (natively observed on 2.1.358), so a collision is refused before launch,
 * as Codex refuses it. Configured stdio and remote servers live in the user (`~/.claude.json`
 * `mcpServers`), local (`~/.claude.json` `projects[<dir>].mcpServers`) and project (`.mcp.json`)
 * scopes; only their names are read. claude.ai connectors (`claude.ai …`) and plugin servers
 * (`plugin:…`) cannot share a declared id's spelling.
 */
export async function declaredCollisions(
  sources: ClaudeConfigSources,
  declared: readonly string[],
): Promise<string[]> {
  if (!declared.length) return [];
  const cwd = resolve(sources.workingDirectory);
  const directories = new Set([cwd]);
  try {
    directories.add(await realpath(cwd));
  } catch {
    // A working directory that cannot be resolved is reported by the launch itself.
  }
  const names = new Set(serverNames(await readJson(join(cwd, '.mcp.json'))));
  const home = sources.home && isAbsolute(sources.home) ? sources.home : undefined;
  if (home) {
    const state = await readJson(join(home, '.claude.json'));
    for (const name of serverNames(state)) names.add(name);
    const projects =
      typeof state === 'object' && state !== null
        ? (state as { projects?: unknown }).projects
        : undefined;
    if (typeof projects === 'object' && projects !== null)
      for (const directory of directories)
        if (Object.hasOwn(projects, directory))
          for (const name of serverNames((projects as Record<string, unknown>)[directory]))
            names.add(name);
  }
  return declared.filter((id) => names.has(id));
}
