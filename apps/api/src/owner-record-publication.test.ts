import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { execute, link } = vi.hoisted(() => ({
  execute:
    vi.fn<(program: string, args: string[], options: unknown) => Promise<{ stdout: string }>>(),
  link: vi.fn<(source: string, destination: string) => Promise<void>>(),
}));
vi.mock('node:child_process', () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for('nodejs.util.promisify.custom')]: execute }),
}));
vi.mock('node:fs/promises', () => ({ link }));
import { publishOwnerRecord } from './owner-record-publication.js';

const platform = process.platform;
const staging = join("store with space and $;' quotes", 'owner.tmp');
const path = join("store with space and $;' quotes", 'owner.lock');
const failure = (code: string) => Object.assign(new Error('synthetic publication fault'), { code });

beforeEach(() => {
  link.mockReset().mockResolvedValue(undefined);
  execute.mockReset().mockResolvedValue({ stdout: 'GG_MOVE:OK' });
});
afterEach(() => Object.defineProperty(process, 'platform', { value: platform }));

it('publishes with one exclusive link and does not start a helper', async () => {
  await expect(publishOwnerRecord(staging, path)).resolves.toBe('linked');
  expect(link).toHaveBeenCalledExactlyOnceWith(staging, path);
  expect(execute).not.toHaveBeenCalled();
});

it.each(['EEXIST', 'ENOENT'])(
  'preserves Windows link error %s without a fallback attempt',
  async (code) => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const error = failure(code);
    link.mockRejectedValue(error);
    await expect(publishOwnerRecord(staging, path)).rejects.toBe(error);
    expect(execute).not.toHaveBeenCalled();
  },
);

it('preserves an unclassified non-Windows link failure', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  link.mockRejectedValue('synthetic non-error');
  await expect(publishOwnerRecord(staging, path)).rejects.toBe('synthetic non-error');
  expect(execute).not.toHaveBeenCalled();
});

it('refuses a cross-directory staging path before attempting publication', async () => {
  await expect(publishOwnerRecord(join('other', 'owner.tmp'), path)).rejects.toMatchObject({
    code: 'EXDEV',
  });
  expect(link).not.toHaveBeenCalled();
});

it.each(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM'])(
  'explains non-Windows hard-link refusal %s with actionable storage guidance',
  async (code) => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const cause = failure(code);
    link.mockRejectedValue(cause);
    const error = await publishOwnerRecord(staging, path).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'ENOTSUP', cause });
    expect(String(error)).toContain(path);
    expect(String(error)).toContain('use storage that supports hard links');
    expect(String(error)).toContain('move the stopped store there before retrying');
    expect(String(error)).not.toMatch(/delete|reset/i);
    expect(execute).not.toHaveBeenCalled();
  },
);

it.each(['EACCES', 'EXDEV', 'EIO', 'EINVAL'])(
  'preserves non-Windows link failure %s without an unsupported-storage claim',
  async (code) => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const error = failure(code);
    link.mockRejectedValue(error);
    await expect(publishOwnerRecord(staging, path)).rejects.toBe(error);
    expect(execute).not.toHaveBeenCalled();
  },
);

it.each(['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM', 'EISDIR', 'EINVAL', 'EACCES', 'EIO', 'EXDEV'])(
  'uses a bounded no-replace/no-copy Windows operation after %s',
  async (code) => {
    Object.defineProperty(process, 'platform', { value: 'win32' });
    link.mockRejectedValue(failure(code));
    await expect(publishOwnerRecord(staging, path)).resolves.toBe('moved');
    expect(link).toHaveBeenCalledExactlyOnceWith(staging, path);
    expect(execute).toHaveBeenCalledOnce();
    const [program, args, options] = execute.mock.calls[0]!;
    expect(program).toMatch(/System32[/\\]WindowsPowerShell[/\\]v1.0[/\\]powershell.exe$/);
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command']);
    expect(args[3]).toContain('MoveFileExW');
    expect(args[3]).toContain('MoveFileEx(source, destination, 0)');
    expect(args[3]).toContain('::Move($env:GG_OWNER_STAGE, $env:GG_OWNER_FINAL)');
    expect(args[3]).not.toContain(staging);
    expect(args[3]).not.toContain(path);
    expect(options).toMatchObject({
      windowsHide: true,
      timeout: 5000,
      maxBuffer: 128,
      env: { GG_OWNER_STAGE: staging, GG_OWNER_FINAL: path },
    });
  },
);

it('attempts the same safe Windows fallback for an unclassified link failure', async () => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  link.mockRejectedValue('synthetic non-error');
  await expect(publishOwnerRecord(staging, path)).resolves.toBe('moved');
  expect(execute).toHaveBeenCalledOnce();
});

it.each([
  ['0', 'EIO'],
  ['2', 'ENOENT'],
  ['3', 'ENOENT'],
  ['5', 'EACCES'],
  ['17', 'EXDEV'],
  ['32', 'EBUSY'],
  ['80', 'EEXIST'],
  ['183', 'EEXIST'],
  ['9999', 'EIO'],
])('keeps native refusal %s as %s', async (native, code) => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const cause = failure('EPERM');
  link.mockRejectedValue(cause);
  execute.mockResolvedValue({ stdout: `GG_MOVE:ERROR:${native}` });
  await expect(publishOwnerRecord(staging, path)).rejects.toMatchObject({
    code,
    cause,
    nativeCode: Number(native),
  });
  expect(execute).toHaveBeenCalledOnce();
});

it.each([
  '',
  'GG_MOVE:0',
  'GG_MOVE:OK\n',
  ' GG_MOVE:OK',
  'GG_MOVE:OKsuffix',
  'GG_MOVE:OKGG_MOVE:OK',
  'GG_MOVE:ERROR:0\n',
  'GG_MOVE:HELPER',
  'untrusted diagnostic\nsecret',
  'x'.repeat(129),
])('refuses invalid helper output %j without printing it', async (stdout) => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const cause = failure('ENOTSUP');
  link.mockRejectedValue(cause);
  execute.mockResolvedValue({ stdout });
  const error = await publishOwnerRecord(staging, path).catch((caught: unknown) => caught);
  expect(error).toMatchObject({ code: 'EIO', cause });
  expect(String(error)).toContain('invalid output');
  if (stdout) expect(String(error)).not.toContain(stdout);
});

it.each([false, true])('reports helper failure/timeout (killed: %s) once', async (killed) => {
  Object.defineProperty(process, 'platform', { value: 'win32' });
  const linkCause = failure('ENOTSUP');
  link.mockRejectedValue(linkCause);
  const cause = Object.assign(new Error('synthetic helper failure'), { killed });
  execute.mockRejectedValue(cause);
  await expect(publishOwnerRecord(staging, path)).rejects.toMatchObject({
    code: killed ? 'ETIMEDOUT' : 'EIO',
    cause: { cause: linkCause, errors: [linkCause, cause] },
  });
  expect(execute).toHaveBeenCalledOnce();
});
