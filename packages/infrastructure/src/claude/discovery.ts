import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path/posix';

/** Read-only file-system observations; injected in tests instead of spying on `node:fs`. */
export interface ClaudeDiscoverySeams {
  /** A regular file (after following links) that this user may execute. */
  isExecutableFile(path: string): boolean;
  realpath(path: string): string;
}

export type ClaudeDiscoverySource = 'path' | 'documented' | 'default';

export interface ClaudeDiscovery {
  /** Absolute real path of the executable to launch. */
  binary: string;
  source: ClaudeDiscoverySource;
}

const nodeSeams: ClaudeDiscoverySeams = {
  isExecutableFile(path) {
    try {
      if (!statSync(path).isFile()) return false;
      accessSync(path, constants.X_OK);
      return true;
    } catch {
      return false;
    }
  },
  realpath: (path) => realpathSync(path),
};

type PosixHost = 'darwin' | 'linux';
const GLOBAL_CLAUDE = '/usr/local/bin/claude';
const HOMEBREW_CLAUDE = '/opt/homebrew/bin/claude';

/**
 * The native installer's location; also the reported path when nothing is found. A home that is
 * not absolute (an empty or relative `HOME`) would resolve against the working directory, so the
 * first system location stands in for it and every candidate stays absolute.
 */
export function defaultClaude(platform: PosixHost, home: string): string {
  return isAbsolute(home)
    ? join(home, '.local', 'bin', 'claude')
    : platform === 'linux'
      ? GLOBAL_CLAUDE
      : HOMEBREW_CLAUDE;
}

/**
 * POSIX search order when no executable is configured (#813, #919): each absolute `PATH` entry in
 * order, then the native installer and system locations. Homebrew is macOS-only.
 * Relative `PATH` entries and a non-absolute home are skipped so the working directory
 * never supplies the CLI. An absolute `PATH` entry is the operator's own configuration and is
 * trusted even when it points into a checkout. A LaunchAgent's `PATH` usually omits
 * `~/.local/bin`, which is why the documented locations follow.
 */
export function claudeCandidates(
  platform: PosixHost,
  pathVariable: string | undefined,
  home: string,
): { path: string; source: Exclude<ClaudeDiscoverySource, 'default'> }[] {
  const seen = new Set<string>();
  const candidates: { path: string; source: Exclude<ClaudeDiscoverySource, 'default'> }[] = [];
  const add = (path: string, source: 'path' | 'documented'): void => {
    if (seen.has(path)) return;
    seen.add(path);
    candidates.push({ path, source });
  };
  for (const directory of (pathVariable ?? '').split(':'))
    if (directory && isAbsolute(directory)) add(join(directory, 'claude'), 'path');
  add(defaultClaude(platform, home), 'documented');
  if (platform === 'darwin') add(HOMEBREW_CLAUDE, 'documented');
  add(GLOBAL_CLAUDE, 'documented');
  return candidates;
}

/**
 * Resolve the first executable candidate to its real path. Identity (version and required
 * options) is checked afterwards by the same preflight and turn checks as on Windows. When no
 * candidate exists, the native installer location is returned so the ordinary start refusal
 * reports the CLI as missing.
 */
export function discoverPosixClaude(
  platform: PosixHost,
  pathVariable: string | undefined,
  home: string,
  seams: ClaudeDiscoverySeams = nodeSeams,
): ClaudeDiscovery {
  for (const candidate of claudeCandidates(platform, pathVariable, home)) {
    if (!seams.isExecutableFile(candidate.path)) continue;
    let binary: string;
    try {
      binary = seams.realpath(candidate.path);
    } catch {
      continue;
    }
    if (isAbsolute(binary)) return { binary, source: candidate.source };
  }
  return { binary: defaultClaude(platform, home), source: 'default' };
}
