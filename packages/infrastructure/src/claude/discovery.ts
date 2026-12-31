import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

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

/** The native installer's location; also the reported path when nothing is found. */
export function macosDefaultClaude(home: string): string {
  return join(home, '.local', 'bin', 'claude');
}

/**
 * macOS search order when no executable is configured (#813): each absolute `PATH` entry in
 * order, then the documented install locations (native installer, Apple-silicon and Intel
 * Homebrew). Relative `PATH` entries are skipped so the working directory never supplies the CLI.
 * A LaunchAgent's `PATH` usually omits `~/.local/bin`, which is why the documented locations follow.
 */
export function macosClaudeCandidates(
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
  for (const path of [
    macosDefaultClaude(home),
    '/opt/homebrew/bin/claude',
    '/usr/local/bin/claude',
  ])
    add(path, 'documented');
  return candidates;
}

/**
 * Resolve the first executable candidate to its real path. Identity (version and required
 * options) is checked afterwards by the same preflight and turn checks as on Windows. When no
 * candidate exists, the native installer location is returned so the ordinary start refusal
 * reports the CLI as missing.
 */
export function discoverMacosClaude(
  pathVariable: string | undefined,
  home: string,
  seams: ClaudeDiscoverySeams = nodeSeams,
): ClaudeDiscovery {
  for (const candidate of macosClaudeCandidates(pathVariable, home)) {
    if (!seams.isExecutableFile(candidate.path)) continue;
    let binary: string;
    try {
      binary = seams.realpath(candidate.path);
    } catch {
      continue;
    }
    if (isAbsolute(binary)) return { binary, source: candidate.source };
  }
  return { binary: macosDefaultClaude(home), source: 'default' };
}
