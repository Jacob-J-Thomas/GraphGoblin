import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { acquireDatabaseLock, acquireDataDirLock, dataDirLockState } from './data-dir-lock.js';
import * as identity from './windows-process-identity.js';
import * as publication from './owner-record-publication.js';

vi.mock('node:fs/promises', async (original) => {
  const actual = await original<typeof fs>();
  return { ...actual, open: vi.fn(actual.open), unlink: vi.fn(actual.unlink) };
});
vi.mock('./owner-record-publication.js', async (original) => {
  const actual = await original<typeof publication>();
  return { publishOwnerRecord: vi.fn(actual.publishOwnerRecord) };
});
const actual = await vi.importActual<typeof fs>('node:fs/promises');
const actualPublication = await vi.importActual<typeof publication>(
  './owner-record-publication.js',
);
let directory: string;

beforeEach(async () => {
  directory = await fs.mkdtemp(join(await fs.realpath(tmpdir()), 'gg-publication-'));
  vi.spyOn(identity, 'ownWindowsProcessIdentity').mockResolvedValue('134388256826197770');
  vi.mocked(publication.publishOwnerRecord).mockImplementation(
    actualPublication.publishOwnerRecord,
  );
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.mocked(fs.open).mockReset();
  vi.mocked(fs.unlink).mockReset();
  vi.mocked(publication.publishOwnerRecord).mockReset();
  await actual.rm(directory, { recursive: true, force: true });
});

it.each(['directory', 'database'] as const)(
  'never exposes an empty, partial or unclosed %s owner record',
  async (kind) => {
    const database = join(directory, 'store.db');
    const path =
      kind === 'directory' ? join(directory, 'graphgoblin.lock') : `${database}.graphgoblin.lock`;
    const observations: { phase: string; publicBytes: string | undefined; guarded: boolean }[] = [];
    let closed = 0;
    async function observe(phase: string) {
      const publicBytes = await actual.readFile(path, 'utf8').catch((error: unknown) => {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
        throw error;
      });
      const state = await dataDirLockState(directory, basename(path));
      observations.push({ phase, publicBytes, guarded: state.state === 'held' });
    }
    vi.mocked(fs.open).mockImplementation(async (target, flags, mode) => {
      const handle = await actual.open(target, flags, mode);
      if (flags !== 'wx') return handle;
      await observe('opened');
      return new Proxy(handle, {
        get(real, key) {
          if (key === 'writeFile')
            return async (data: string, encoding: BufferEncoding) => {
              await real.writeFile(data.slice(0, 7), encoding);
              await observe('partial');
              await real.writeFile(data.slice(7), encoding);
              await observe('written');
            };
          if (key === 'close')
            return async () => {
              await observe('before-close');
              await real.close();
              closed++;
            };
          const value: unknown = Reflect.get(real, key, real);
          const forwarded: unknown = typeof value === 'function' ? value.bind(real) : value;
          return forwarded;
        },
      });
    });
    const lock = await (kind === 'directory'
      ? acquireDataDirLock(directory)
      : acquireDatabaseLock(database));
    try {
      expect(observations).toEqual(
        ['opened', 'partial', 'written', 'before-close'].map((phase) => ({
          phase,
          publicBytes: undefined,
          guarded: true,
        })),
      );
      expect(closed).toBe(1);
      expect(JSON.parse(await actual.readFile(path, 'utf8'))).toMatchObject({ pid: process.pid });
    } finally {
      await lock.release();
    }
    expect(await actual.readdir(directory)).toEqual([]);
  },
);

it('keeps an unrelated staging name and refuses an unreadable legacy owner without deletion advice', async () => {
  const path = join(directory, 'graphgoblin.lock');
  const staging = `${path}.${randomUUID()}.tmp`;
  await actual.writeFile(staging, '{"pid":');
  await actual.writeFile(path, '{"pid":');
  const error = await acquireDataDirLock(directory).catch((caught: unknown) => caught);
  expect(error).toBeInstanceOf(Error);
  expect(String(error)).toContain(path);
  expect(String(error)).toContain('could not be verified');
  expect(String(error)).not.toMatch(/delete|remove the|manually/i);
  expect(await actual.readFile(path, 'utf8')).toBe('{"pid":');
  expect(await actual.readFile(staging, 'utf8')).toBe('{"pid":');
});

it.each([false, true])(
  'never overwrites a destination appearing immediately before publication (attested: %s)',
  async (attested) => {
    const path = join(directory, 'graphgoblin.lock');
    const foreign = JSON.stringify({ pid: process.pid + 1, token: randomUUID() });
    vi.mocked(publication.publishOwnerRecord).mockImplementationOnce(async (staging, target) => {
      await actual.writeFile(target, foreign, { flag: 'wx' });
      return actualPublication.publishOwnerRecord(staging, target);
    });
    await expect(
      attested
        ? acquireDataDirLock(directory, undefined, { attestLocalArtifact: true })
        : acquireDataDirLock(directory),
    ).rejects.toThrow(
      `Store ownership could not be verified (an owner record appeared during exclusive publication): ${path}`,
    );
    expect(await actual.readFile(path, 'utf8')).toBe(foreign);
    expect(await actual.readdir(directory)).toEqual(['graphgoblin.lock']);
  },
);

it.each([false, true])(
  'settles an ambiguous completed publication without losing its original failure (rollback denied: %s)',
  async (denied) => {
    const path = join(directory, 'graphgoblin.lock');
    const primary = Object.assign(new Error('synthetic lost publication response'), {
      code: 'ETIMEDOUT',
    });
    vi.mocked(publication.publishOwnerRecord).mockImplementationOnce(async (staging, target) => {
      await actual.link(staging, target);
      await actual.unlink(staging); // Same final state as a completed no-replace move.
      throw primary;
    });
    vi.mocked(fs.unlink).mockImplementation(async (target) => {
      if (denied && target === path)
        throw Object.assign(new Error('synthetic rollback refusal'), { code: 'EACCES' });
      await actual.unlink(target);
    });
    const error = await acquireDataDirLock(directory).catch((caught: unknown) => caught);
    expect(vi.mocked(fs.unlink).mock.calls.filter(([target]) => target === path)).toHaveLength(1);
    if (denied) {
      expect(error).toMatchObject({
        primary,
        cleanup: [{ operation: 'main-record-unlink', code: 'EACCES' }],
        retained: [{ resource: 'lock-record', path }],
      });
      expect(JSON.parse(await actual.readFile(path, 'utf8'))).toMatchObject({ pid: process.pid });
      await expect(acquireDataDirLock(directory)).rejects.toThrow(
        `another GraphGoblin process holds ${path}`,
      );
    } else {
      expect(error).toBe(primary);
      expect(await actual.readdir(directory)).toEqual([]);
      expect(await dataDirLockState(directory)).toEqual({ state: 'free' });
    }
  },
);

it('does not retry a refused staging unlink or let retained unpublished bytes block later acquisition', async () => {
  const path = join(directory, 'graphgoblin.lock');
  const primary = Object.assign(new Error('synthetic staging unlink refusal'), { code: 'EACCES' });
  let staging: string | undefined;
  vi.mocked(fs.unlink).mockImplementation(async (target) => {
    if (String(target).startsWith(`${path}.`) && String(target).endsWith('.tmp')) {
      staging = String(target);
      throw primary;
    }
    await actual.unlink(target);
  });
  const error = await acquireDataDirLock(directory).catch((caught: unknown) => caught);
  expect(error).toMatchObject({ primary, retained: [{ resource: 'lock-record', path: staging }] });
  expect(vi.mocked(fs.unlink).mock.calls.filter(([target]) => target === staging)).toHaveLength(1);
  expect(await dataDirLockState(directory)).toEqual({ state: 'free' });
  vi.mocked(fs.unlink).mockImplementation(actual.unlink);
  const lock = await acquireDataDirLock(directory);
  await lock.release();
  expect(await actual.readdir(directory)).toEqual([basename(staging!)]);
});
