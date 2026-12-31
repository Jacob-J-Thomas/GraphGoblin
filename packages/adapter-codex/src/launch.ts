import { Buffer } from 'node:buffer';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CodexOptions, ThreadOptions } from '@openai/codex-sdk';
import { isTable } from './isolation.js';
import { invalidConfiguration } from './tools.js';

/**
 * The size of a turn's launch (#906 review round 2, N2). Selected gateway server definitions,
 * instructions and raw overrides all travel as `--config` arguments, so enough of them can make a
 * command line the operating system refuses to start. Without this check the spawn fails with a
 * cause that reads like a missing executable, which would even let the step fall back to another
 * harness. The turn is refused before the SDK spawns anything instead.
 */

type Config = NonNullable<CodexOptions['config']>;
type ConfigValue = Config[string];

/** Windows `CreateProcess` refuses a command line of this many UTF-16 units or more. */
export const WINDOWS_COMMAND_LINE_LIMIT = 32_767;
/** Below macOS `ARG_MAX` (1 MiB for arguments, environment and their pointers), with margin. */
export const POSIX_ARGUMENT_BYTES_LIMIT = 1_000_000;
/** Linux `MAX_ARG_STRLEN`: one argument or environment string, its terminating NUL included. */
export const LINUX_STRING_BYTES_LIMIT = 131_072;
/** Counted for the binary when the SDK resolves its own: a full Windows `MAX_PATH`. */
const SDK_BINARY = 'x'.repeat(260);
/** The variable the SDK adds to the CLI's environment when it is not set. */
const ORIGINATOR = ['CODEX_INTERNAL_ORIGINATOR_OVERRIDE', 'codex_sdk_ts'] as const;
const SHORTEN =
  'select fewer MCP servers or shorten their definitions, the step instructions or the Codex configOverrides';

const BARE_KEY = /^[A-Za-z0-9_-]+$/;

function tomlValue(value: ConfigValue): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(tomlValue).join(', ')}]`;
  if (isTable(value))
    return `{${Object.entries(value)
      .map(
        ([key, child]) => `${BARE_KEY.test(key) ? key : JSON.stringify(key)} = ${tomlValue(child)}`,
      )
      .join(', ')}}`;
  return String(value);
}

function overrides(config: Config, prefix: string, out: string[]): string[] {
  const entries = Object.entries(config);
  if (prefix && !entries.length) out.push(`${prefix}={}`);
  for (const [key, child] of entries) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (isTable(child)) overrides(child, path, out);
    else out.push(`${path}=${tomlValue(child)}`);
  }
  return out;
}

/**
 * The arguments `@openai/codex-sdk` 0.179.0 (`CodexExec.run`) passes the CLI for one of this
 * adapter's turns: the configuration as dotted `--config` overrides in TOML, then the thread
 * options `threadOptions` sets, the output schema's temporary file and the resumed thread. The
 * prompt travels on stdin and is not part of the command line.
 */
export function launchArgs(
  config: Config,
  thread: ThreadOptions,
  resumeId: string | undefined,
  outputSchema: boolean,
): string[] {
  const args = ['exec', '--experimental-json'];
  for (const override of overrides(config, '', [])) args.push('--config', override);
  if (thread.model) args.push('--model', thread.model);
  if (thread.sandboxMode) args.push('--sandbox', thread.sandboxMode);
  if (thread.workingDirectory) args.push('--cd', thread.workingDirectory);
  if (thread.skipGitRepoCheck) args.push('--skip-git-repo-check');
  if (outputSchema) args.push('--output-schema', join(tmpdir(), 'gg-schema-XXXXXX', 'schema.json'));
  if (thread.modelReasoningEffort)
    args.push('--config', `model_reasoning_effort="${thread.modelReasoningEffort}"`);
  if (thread.networkAccessEnabled !== undefined)
    args.push('--config', `sandbox_workspace_write.network_access=${thread.networkAccessEnabled}`);
  if (thread.webSearchMode) args.push('--config', `web_search="${thread.webSearchMode}"`);
  if (thread.approvalPolicy) args.push('--config', `approval_policy="${thread.approvalPolicy}"`);
  if (resumeId) args.push('resume', '--', resumeId);
  return args;
}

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
 * A pinned refusal when the launch would not start, else undefined. Windows counts the quoted
 * command line; elsewhere the bytes of the arguments and the environment the SDK passes (the
 * binary's own path counted as `MAX_PATH` when the SDK resolves it), and Linux also each string.
 */
export function oversizedLaunch(
  binary: string | undefined,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform,
): Error | undefined {
  const argv = [binary ?? SDK_BINARY, ...args];
  if (platform === 'win32') {
    const length = argv.reduce(
      (total, arg, index) => total + (index ? 1 : 0) + windowsQuotedLength(arg),
      0,
    );
    return length < WINDOWS_COMMAND_LINE_LIMIT
      ? undefined
      : invalidConfiguration(
          `The Codex command line would be too long for Windows (${length} of at most ${WINDOWS_COMMAND_LINE_LIMIT - 1} characters), so the turn did not start: ${SHORTEN}.`,
        );
  }
  const variables: Record<string, string | undefined> = { [ORIGINATOR[0]]: ORIGINATOR[1], ...env };
  const environment = Object.entries(variables)
    .filter((entry): entry is [string, string] => entry[1] !== undefined)
    .map(([name, value]) => `${name}=${value}`);
  const strings = [...argv, ...environment];
  if (platform === 'linux') {
    const long = strings.find((text) => Buffer.byteLength(text) >= LINUX_STRING_BYTES_LIMIT);
    if (long !== undefined) {
      // Named by its key or variable name only: a value may be a declared or inherited secret.
      const name = long.includes('=')
        ? ` ${JSON.stringify(long.slice(0, long.indexOf('=')).slice(0, 100))}`
        : '';
      return invalidConfiguration(
        `The Codex launch argument${name} would be too long for Linux (${Buffer.byteLength(long) + 1} of at most ${LINUX_STRING_BYTES_LIMIT} bytes), so the turn did not start: ${SHORTEN}.`,
      );
    }
  }
  const bytes =
    strings.reduce((total, text) => total + Buffer.byteLength(text) + 1, 0) +
    8 * (strings.length + 2);
  return bytes <= POSIX_ARGUMENT_BYTES_LIMIT
    ? undefined
    : invalidConfiguration(
        `The Codex launch arguments and environment would be too long (${bytes} of at most ${POSIX_ARGUMENT_BYTES_LIMIT} bytes), so the turn did not start: ${SHORTEN}.`,
      );
}
