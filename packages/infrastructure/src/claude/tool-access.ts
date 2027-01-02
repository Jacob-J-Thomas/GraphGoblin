import { randomBytes } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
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
const MCP_FOLDER_PREFIX = 'gg-claude-mcp-';
const MCP_FOLDER = /^gg-claude-mcp-[0-9a-f]{12}$/;
/** Private MCP folders of turns running in this process, never swept. */
const activeMcpFolders = new Set<string>();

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
export async function writeMcpConfig(
  servers: readonly GatewayMcpServer[],
  temporary: string = tmpdir(),
): Promise<McpConfigFile> {
  for (let attempt = 1; ; attempt += 1) {
    const directory = join(temporary, `${MCP_FOLDER_PREFIX}${randomBytes(6).toString('hex')}`);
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
    activeMcpFolders.add(directory);
    const dispose = async () => {
      try {
        await rm(directory, { recursive: true, force: true, maxRetries: 3 });
      } catch {
        // Removal is retried above; a later failure must not replace the turn's own outcome.
      }
      activeMcpFolders.delete(directory);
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

/** Age after which a private MCP folder is taken as left behind by a stopped gateway. */
export const STALE_MCP_FOLDER_MS = 24 * 60 * 60 * 1000;

/**
 * Removes private MCP folders a crashed or killed gateway left behind (#715): only folders with
 * this adapter's exact name shape, real directories (never links), owned by the gateway's own
 * account on POSIX (the per-user temporary folder on Windows), last changed longer ago than
 * {@link STALE_MCP_FOLDER_MS}, and never one a turn of this process is using. The CLI reads the
 * file only at launch. Failures are ignored; returns how many folders were removed.
 */
export async function sweepStaleMcpConfigs(
  temporary: string = tmpdir(),
  now: number = Date.now(),
): Promise<number> {
  let removed = 0;
  let names: string[];
  try {
    names = await readdir(temporary);
  } catch {
    return 0;
  }
  const uid = process.getuid?.();
  for (const name of names) {
    const directory = join(temporary, name);
    if (!MCP_FOLDER.test(name) || activeMcpFolders.has(directory)) continue;
    try {
      const entry = await lstat(directory);
      if (
        !entry.isDirectory() ||
        (uid !== undefined && entry.uid !== uid) ||
        now - entry.mtimeMs <= STALE_MCP_FOLDER_MS
      )
        continue;
      await rm(directory, { recursive: true, force: true });
      removed += 1;
    } catch {
      // Another process may have removed it, or it is not ours to remove.
    }
  }
  return removed;
}

/** Windows `CreateProcess` refuses a command line of this many UTF-16 units or more. */
export const WINDOWS_COMMAND_LINE_LIMIT = 32_767;
/** Below macOS `ARG_MAX` (1 MiB for arguments, environment and their pointers), with margin. */
export const POSIX_ARGUMENT_BYTES_LIMIT = 1_000_000;
/** Linux MAX_ARG_STRLEN, 32 pages on a 4 KiB-page host, including the NUL. */
const LINUX_STRING_BYTES_LIMIT = 131_072;

/** The length of one argument as Node (libuv) quotes it on a Windows command line. */
function windowsQuotedLength(arg: string): number {
  if (!arg) return 2;
  if (!/[ \t"]/.test(arg)) return arg.length;
  if (!/["\\]/.test(arg)) return arg.length + 2;
  let extra = 2;
  let slashes = 0;
  for (const character of arg) {
    if (character === '\\') slashes += 1;
    else {
      // Backslashes before a quote are doubled and the quote is escaped.
      if (character === '"') extra += slashes + 1;
      slashes = 0;
    }
  }
  // Trailing backslashes are doubled before the closing quote.
  return arg.length + extra + slashes;
}

/**
 * Refuses a launch the operating system would refuse to start (#715): long instructions or an
 * output schema travel on the command line. Without this check the spawn fails with a cause that
 * reads like a missing executable. Windows counts the quoted command line, POSIX the bytes of
 * the arguments and environment. Linux also caps each individual string. Returns a typed refusal, or undefined when the launch fits.
 */
export function oversizedLaunch(
  binary: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): ClaudeHarnessError | undefined {
  const argv = [binary, ...args];
  if (platform === 'win32') {
    const length = argv.reduce(
      (total, arg, index) => total + (index ? 1 : 0) + windowsQuotedLength(arg),
      0,
    );
    return length < WINDOWS_COMMAND_LINE_LIMIT
      ? undefined
      : new ClaudeHarnessError(
          'HARNESS_INVALID_CONFIGURATION',
          `Claude launch is too long for the Windows command line (${length} of at most ${WINDOWS_COMMAND_LINE_LIMIT - 1} characters); shorten the step instructions or the output schema`,
        );
  }
  const entries = Object.entries(env).filter(
    (entry): entry is [string, string] => entry[1] !== undefined,
  );
  const strings = [...argv, ...entries.map(([name, value]) => name + '=' + value)];
  let bytes = 8 * (strings.length + 2);
  for (const value of strings) {
    const size = Buffer.byteLength(value) + 1;
    if (platform === 'linux' && size > LINUX_STRING_BYTES_LIMIT)
      return new ClaudeHarnessError(
        'HARNESS_INVALID_CONFIGURATION',
        `A Claude launch argument or environment entry exceeds the Linux limit of ${LINUX_STRING_BYTES_LIMIT} bytes including its terminator. Shorten the step instructions, schema or environment.`,
      );
    bytes += size;
  }
  return bytes <= POSIX_ARGUMENT_BYTES_LIMIT
    ? undefined
    : new ClaudeHarnessError(
        'HARNESS_INVALID_CONFIGURATION',
        `Claude launch arguments are too long (${bytes} of at most ${POSIX_ARGUMENT_BYTES_LIMIT} bytes); shorten the step instructions or the output schema`,
      );
}

/** Admin-managed settings files that can enable a plugin beyond `--settings` (per platform). */
export async function managedSettingsFiles(platform: NodeJS.Platform): Promise<string[]> {
  if (platform === 'linux') {
    const files = ['/etc/claude-code/managed-settings.json'];
    const folder = '/etc/claude-code/managed-settings.d';
    try {
      for (const name of (await readdir(folder)).sort())
        if (!name.startsWith('.') && name.endsWith('.json')) files.push(folder + '/' + name);
    } catch (error) {
      if (!absent(error)) throw unreadable();
    }
    return files;
  }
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

/**
 * Where an inherited launch loads the owner's configuration from, read without changing
 * anything. `inherit` runs with `--setting-sources user`, so only the user scope and managed
 * policy matter; the working directory's project and local configuration never loads.
 */
export interface ClaudeConfigSources {
  /** The account's home (`HOME`, or `USERPROFILE` on Windows); ignored unless absolute. */
  home: string | undefined;
  managed: readonly string[];
}

/**
 * GraphGoblin's own plugin (ADR-0096 §2) is identified by its plugin name in the sources an
 * inherited launch loads, read-only: `enabledPlugins` in the managed and user settings, and a
 * plugin folder in the user's skills directory (`<name>@skills-dir`, the documented local install
 * of apps/plugin-claude). Returns the ids to turn off for the session with `--settings`, which
 * Claude applies above user settings (natively qualified for the skills-dir and inline sources on
 * 2.1.358, also with `--setting-sources user`). Managed settings rank above `--settings`, so a
 * plugin they enable refuses the turn before launch. The init record's provenance check stays the
 * backstop.
 */
export async function ownPluginExclusions(sources: ClaudeConfigSources): Promise<string[]> {
  for (const path of sources.managed)
    if (enabledOwnPlugins(await readJson(path)).length)
      throw new ClaudeHarnessError(
        'HARNESS_UNSUPPORTED_POLICY',
        "GraphGoblin's own Claude plugin is enabled by managed settings and cannot be excluded from loop turns; use isolated tool access",
      );
  const home = sources.home && isAbsolute(sources.home) ? sources.home : undefined;
  if (!home) return [];
  const ids = new Set(enabledOwnPlugins(await readJson(join(home, '.claude', 'settings.json'))));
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
 * as Codex refuses it. With `--setting-sources user` the only configured stdio and remote servers
 * that load are the user scope's (`~/.claude.json` `mcpServers`); local-scope and project servers
 * do not load (natively qualified), so they cannot collide. Only names are read. claude.ai
 * connectors (`claude.ai …`) and plugin servers (`plugin:…`) cannot share a declared id's spelling.
 */
export async function declaredCollisions(
  sources: ClaudeConfigSources,
  declared: readonly string[],
): Promise<string[]> {
  const home = sources.home && isAbsolute(sources.home) ? sources.home : undefined;
  if (!declared.length || !home) return [];
  const names = new Set(serverNames(await readJson(join(home, '.claude.json'))));
  return declared.filter((id) => names.has(id));
}
