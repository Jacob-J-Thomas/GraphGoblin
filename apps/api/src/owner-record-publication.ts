import { execFile } from 'node:child_process';
import { link } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const unavailableLinks = new Set(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM']);

// Fixed code, no interpolated paths. Zero flags forbid both replacement and cross-volume copy.
// A late helper after its parent dies can publish only a complete, dead-owner record; it cannot
// overwrite a successor. The caller holds the reclamation guard while it is alive.
const moveCommand = `$ErrorActionPreference='Stop'; try {
  Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class GraphGoblinOwnerMove { [DllImport("kernel32.dll", EntryPoint="MoveFileExW", CharSet=CharSet.Unicode, SetLastError=true)] private static extern bool MoveFileEx(string source, string destination, int flags); public static string Move(string source, string destination) { if (MoveFileEx(source, destination, 0)) return "GG_MOVE:OK"; int error = Marshal.GetLastWin32Error(); return "GG_MOVE:ERROR:" + error.ToString(System.Globalization.CultureInfo.InvariantCulture); } }';
  [Console]::Out.Write([GraphGoblinOwnerMove]::Move($env:GG_OWNER_STAGE, $env:GG_OWNER_FINAL))
} catch { [Console]::Out.Write('GG_MOVE:HELPER'); exit 1 }`;

const nativeCodes: Readonly<Record<string, string>> = {
  '2': 'ENOENT',
  '3': 'ENOENT',
  '5': 'EACCES',
  '17': 'EXDEV',
  '32': 'EBUSY',
  '80': 'EEXIST',
  '183': 'EEXIST',
};

function publicationFailure(path: string, detail: string, code: string, cause?: unknown): Error {
  return Object.assign(
    new Error(`Store owner publication failed (${detail}): ${path}`, { cause }),
    {
      code,
    },
  );
}

/** Publish complete, closed sibling bytes atomically, never replacing an existing destination. */
export async function publishOwnerRecord(
  staging: string,
  path: string,
): Promise<'linked' | 'moved'> {
  if (dirname(staging) !== dirname(path))
    throw publicationFailure(path, 'staging is not in the owner directory', 'EXDEV');
  let linkFailure: unknown;
  try {
    await link(staging, path);
    return 'linked';
  } catch (error) {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    if (process.platform !== 'win32') {
      if (typeof code !== 'string' || !unavailableLinks.has(code)) throw error;
      throw publicationFailure(
        path,
        `hard-link publication is unavailable (${code}); use storage that supports hard links for the data directory and database, or move the stopped store there before retrying`,
        'ENOTSUP',
        error,
      );
    }
    // A no-replace/no-copy move is safe after any other Windows link failure. Filesystem
    // drivers need not agree on an "unsupported" code. Existing/missing names still refuse.
    if (code === 'EEXIST' || code === 'ENOENT') throw error;
    linkFailure = error;
  }

  let output: string;
  try {
    const result = await execute(
      join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      ['-NoProfile', '-NonInteractive', '-Command', moveCommand],
      {
        windowsHide: true,
        timeout: 5000,
        maxBuffer: 128,
        env: { ...process.env, GG_OWNER_STAGE: staging, GG_OWNER_FINAL: path },
      },
    );
    output = result.stdout;
  } catch (error) {
    // A timeout or lost response can follow a completed move. The caller checks both paths by
    // exact record bytes and keeps any unverifiable ownership before releasing its guard.
    const timedOut = error instanceof Error && 'killed' in error && error.killed === true;
    throw publicationFailure(
      path,
      timedOut
        ? 'exclusive Windows move timed out after 5000 ms'
        : 'exclusive Windows move helper failed',
      timedOut ? 'ETIMEDOUT' : 'EIO',
      new AggregateError([linkFailure, error], 'Hard-link and Windows move publication failed', {
        cause: linkFailure,
      }),
    );
  }
  if (output === 'GG_MOVE:OK') return 'moved';
  const native = /^GG_MOVE:ERROR:([0-9]{1,5})(?![\s\S])/.exec(output)?.[1];
  throw Object.assign(
    publicationFailure(
      path,
      native
        ? `exclusive Windows move returned ${native}`
        : 'exclusive Windows move returned invalid output',
      native ? (nativeCodes[native] ?? 'EIO') : 'EIO',
      linkFailure,
    ),
    native === undefined ? {} : { nativeCode: Number(native) },
  );
}
