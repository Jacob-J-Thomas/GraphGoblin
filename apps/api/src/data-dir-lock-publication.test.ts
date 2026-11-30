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
  return {
    ...actual,
    open: vi.fn(actual.open),
    readFile: vi.fn(actual.readFile),
    unlink: vi.fn(actual.unlink),
  };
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
  vi.mocked(fs.readFile).mockReset();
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

async function moveStagedRecord(staging: string, target: string) {
  // Controlled unit boundary: the final filesystem state of a successful exclusive move.
  await actual.link(staging, target);
  await actual.unlink(staging);
  return 'moved' as const;
}

it.each(['directory', 'database'] as const)(
  'verifies exact moved %s ownership before returning a releasable lease',
  async (kind) => {
    const database = join(directory, 'store.db');
    const databaseBytes = Buffer.from('unchanged database fixture');
    if (kind === 'database') await actual.writeFile(database, databaseBytes);
    vi.mocked(publication.publishOwnerRecord).mockImplementationOnce(moveStagedRecord);
    const lock = await (kind === 'directory'
      ? acquireDataDirLock(directory)
      : acquireDatabaseLock(database));
    expect(await lock.release()).toBe('removed');
    expect(await lock.release()).toBe('removed');
    if (kind === 'database') expect(await actual.readFile(database)).toEqual(databaseBytes);
    expect(await actual.readdir(directory)).toEqual(kind === 'database' ? ['store.db'] : []);
  },
);

it.each(
  (['directory', 'database'] as const).flatMap((kind) =>
    (['foreign', 'missing', 'different-bytes'] as const).map((replacement) => ({
      kind,
      replacement,
    })),
  ),
)(
  'refuses moved $kind ownership with $replacement public bytes before granting a lease',
  async ({ kind, replacement }) => {
    const database = join(directory, 'store.db');
    const databaseBytes = Buffer.from('unchanged database fixture');
    if (kind === 'database') await actual.writeFile(database, databaseBytes);
    const path =
      kind === 'directory' ? join(directory, 'graphgoblin.lock') : `${database}.graphgoblin.lock`;
    let remaining: string | undefined;
    vi.mocked(publication.publishOwnerRecord).mockImplementationOnce(async (staging, target) => {
      const record = await actual.readFile(staging, 'utf8');
      await moveStagedRecord(staging, target);
      if (replacement === 'missing') await actual.unlink(target);
      else {
        remaining =
          replacement === 'foreign'
            ? JSON.stringify({ pid: process.pid + 1, token: randomUUID() })
            : `${record}\n`;
        await actual.writeFile(target, remaining);
      }
      return 'moved';
    });
    let leaseReturned = false;
    const error = await (
      kind === 'directory' ? acquireDataDirLock(directory) : acquireDatabaseLock(database)
    ).then(
      (lock) => {
        leaseReturned = true;
        return lock;
      },
      (caught: unknown) => caught,
    );
    expect(leaseReturned).toBe(false);
    expect(error).toBeInstanceOf(Error);
    if (remaining === undefined)
      await expect(actual.readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
    else {
      expect(String(error)).toContain('published owner record does not match this acquisition');
      expect(await actual.readFile(path, 'utf8')).toBe(remaining);
    }
    expect(vi.mocked(fs.unlink).mock.calls.filter(([target]) => target === path)).toHaveLength(0);
    if (kind === 'database') expect(await actual.readFile(database)).toEqual(databaseBytes);
  },
);

it.each(['once', 'persistent', 'unlink-denied'] as const)(
  'refuses a moved verification-read failure with ownership-safe cleanup (%s)',
  async (fault) => {
    const path = join(directory, 'graphgoblin.lock');
    const primary = Object.assign(new Error('synthetic public verification read refusal'), {
      code: 'EACCES',
    });
    let moved = false;
    let reads = 0;
    vi.mocked(publication.publishOwnerRecord).mockImplementationOnce(async (staging, target) => {
      await moveStagedRecord(staging, target);
      moved = true;
      return 'moved';
    });
    vi.mocked(fs.readFile).mockImplementation(async (target, options) => {
      if (moved && target === path && (reads++ === 0 || fault === 'persistent')) throw primary;
      return actual.readFile(target, options);
    });
    if (fault === 'unlink-denied')
      vi.mocked(fs.unlink).mockImplementation(async (target) => {
        if (target === path)
          throw Object.assign(new Error('synthetic owned unlink refusal'), { code: 'EPERM' });
        await actual.unlink(target);
      });
    const error = await acquireDataDirLock(directory).catch((caught: unknown) => caught);
    expect(reads).toBe(2);
    if (fault === 'once') {
      expect(error).toBe(primary);
      expect(await actual.readdir(directory)).toEqual([]);
      const lock = await acquireDataDirLock(directory);
      await lock.release();
    } else {
      expect(error).toMatchObject({
        primary,
        cleanup: [
          { operation: fault === 'persistent' ? 'main-record-lookup' : 'main-record-unlink' },
        ],
        retained: [{ resource: 'lock-record', path }],
      });
      await expect(acquireDataDirLock(directory)).rejects.toThrow(
        `another GraphGoblin process holds ${path}`,
      );
      expect(await actual.readFile(path, 'utf8')).toContain('"pid":');
    }
    expect(vi.mocked(fs.unlink).mock.calls.filter(([target]) => target === path)).toHaveLength(
      fault === 'persistent' ? 0 : fault === 'once' ? 2 : 1,
    );
  },
);

it('keeps the original direct-link collision as the ownership refusal cause', async () => {
  const cause = Object.assign(new Error('synthetic exact link collision'), { code: 'EEXIST' });
  vi.mocked(publication.publishOwnerRecord).mockRejectedValueOnce(cause);
  const error = await acquireDataDirLock(directory).catch((caught: unknown) => caught);
  expect(error).toMatchObject({ name: 'StoreOwnershipRefusedError', cause });
  expect(String(error)).toContain('an owner record appeared during exclusive publication');
  expect(await actual.readdir(directory)).toEqual([]);
});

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
