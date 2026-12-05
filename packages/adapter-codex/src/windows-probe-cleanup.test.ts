import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type * as util from 'node:util';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  cleanupWindowsProbes,
  PROBE_CLEANUP_TIMEOUT_MS,
  type ProbeCleanupRequest,
} from './windows-probe-cleanup.js';

interface Execution extends Promise<{ stdout: string }> {
  child: { stdin?: { end(value: string): void } };
}
const execute = vi.hoisted(() => vi.fn<(...args: unknown[]) => Execution>());
vi.mock('node:util', async (importOriginal) => {
  const actual = await importOriginal<typeof util>();
  const childProcess = await import('node:child_process');
  return {
    ...actual,
    // Supply only the native helper boundary. No PowerShell or filesystem mutation runs here.
    promisify: (fn: (...args: never[]) => unknown) =>
      fn === childProcess.execFile ? execute : actual.promisify(fn),
  };
});

const request: ProbeCleanupRequest = {
  ancestors: [{ path: 'private-root', dev: '9', ino: '1' }],
  directory: { path: 'private-probe', dev: '9', ino: '2' },
  record: { path: 'private-record', dev: '9', ino: '3', text: 'bound ownership record' },
};
function response(stdout: string, withStdin = true) {
  const end = vi.fn<(value: string) => void>();
  execute.mockReturnValueOnce(
    Object.assign(Promise.resolve({ stdout }), { child: withStdin ? { stdin: { end } } : {} }),
  );
  return end;
}
beforeEach(() => {
  execute.mockReset();
  vi.stubGlobal('process', { ...process, platform: 'win32' });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('does no helper work for an empty recovery pass', async () => {
  expect(await cleanupWindowsProbes([])).toEqual([]);
  expect(execute).not.toHaveBeenCalled();
});

it('keeps every request unavailable off Windows without starting a helper', async () => {
  vi.stubGlobal('process', { ...process, platform: 'linux' });
  expect(await cleanupWindowsProbes([request, request])).toEqual(['unavailable', 'unavailable']);
  expect(execute).not.toHaveBeenCalled();
});

it('preserves the ordered native outcomes and passes the exact bound requests once', async () => {
  vi.stubEnv('SystemRoot', 'fixture-windows');
  const outcomes = ['removed', 'held', 'changed', 'failed', 'unavailable'];
  const entries = outcomes.map(() => request);
  const end = response(JSON.stringify(outcomes));
  expect(await cleanupWindowsProbes(entries)).toEqual(outcomes);
  expect(execute).toHaveBeenCalledExactlyOnceWith(
    join('fixture-windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', expect.any(String)],
    { windowsHide: true, timeout: PROBE_CLEANUP_TIMEOUT_MS, maxBuffer: 16_384 },
  );
  expect(end).toHaveBeenCalledExactlyOnceWith(
    JSON.stringify({
      resource: fileURLToPath(new URL('./probe-empty.res', import.meta.url)),
      entries,
    }),
  );
});

it('uses the existing Windows fallback without requiring a writable helper stdin', async () => {
  vi.stubEnv('SystemRoot', undefined);
  response('["held"]', false);
  expect(await cleanupWindowsProbes([request])).toEqual(['held']);
  expect(execute.mock.calls[0]?.[0]).toBe(
    join('C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'),
  );
});

it.each([
  'not JSON PRIVATE_NATIVE_ERROR',
  'null',
  '{}',
  '[]',
  '["removed", "removed"]',
  '[42]',
  '[null]',
  '["PRIVATE_NATIVE_ERROR"]',
  '[{"outcome":"removed"}]',
])('rejects an incomplete or unrecognized helper result: %s', async (stdout) => {
  response(stdout);
  expect(await cleanupWindowsProbes([request])).toEqual(['unavailable']);
  expect(execute).toHaveBeenCalledOnce();
});

it('does not manufacture removal proof when helper launch throws', async () => {
  execute.mockImplementationOnce(() => {
    throw new Error('PRIVATE_LAUNCH_ERROR');
  });
  expect(await cleanupWindowsProbes([request, request])).toEqual(['unavailable', 'unavailable']);
});

it('keeps a rejected or timed-out helper unavailable without a second attempt', async () => {
  const failed = Object.assign(Promise.reject(new Error('PRIVATE_TIMEOUT')), { child: {} });
  execute.mockReturnValueOnce(failed);
  expect(await cleanupWindowsProbes([request])).toEqual(['unavailable']);
  expect(execute).toHaveBeenCalledOnce();
});
