import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { acquireDataDirLock, dataDirLockState } from './data-dir-lock.js';
import * as identities from './windows-process-identity.js';

const creationTime = '134388256826197750';
const foreignPid = process.pid + 1;
let directory: string;

beforeEach(async () => {
  directory = await realpath(await mkdtemp(join(tmpdir(), 'gg-wmi-exit-')));
  vi.spyOn(identities, 'ownWindowsProcessIdentity').mockResolvedValue(creationTime);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

async function owner(kind: 'main' | 'guard' | 'database') {
  const filename = kind === 'database' ? 'external.db.graphgoblin.lock' : 'graphgoblin.lock';
  const token = randomUUID();
  const guard = join(directory, `${filename}.reclaim`);
  if (kind === 'guard') await mkdir(guard);
  const path = kind === 'guard' ? join(guard, `${token}.json`) : join(directory, filename);
  const record = JSON.stringify({
    pid: foreignPid,
    windowsCreationTime: creationTime,
    ...(kind === 'guard' ? { token } : {}),
  });
  await writeFile(path, record);
  return { path, record, filename };
}

function liveness(afterQuery: () => 'alive' | 'ESRCH' | 'EPERM' | 'EIO') {
  return vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
    expect(pid).toBe(foreignPid);
    expect(signal).toBe(0);
    const state = afterQuery();
    if (state !== 'alive') throw Object.assign(new Error('probe fixture'), { code: state });
    return true;
  });
}

describe.each(['main', 'guard', 'database'] as const)('WMI holder exit: %s', (kind) => {
  it.each([undefined, creationTime])(
    'recognizes a holder that exits while WMI returns %s, without changing status-inspected bytes',
    async (identity) => {
      const fixture = await owner(kind);
      let queried = false;
      const kill = liveness(() => (queried ? 'ESRCH' : 'alive'));
      const query = vi.spyOn(identities, 'windowsProcessIdentity').mockImplementation(async () => {
        // Model exit in the await, after the first successful liveness probe.
        await Promise.resolve();
        queried = true;
        return identity
          ? { identity }
          : { reason: 'WMI returned no valid process creation identity' };
      });
      expect(await dataDirLockState(directory, fixture.filename)).toEqual({ state: 'free' });
      expect(kill).toHaveBeenCalledTimes(2);
      expect(query).toHaveBeenCalledExactlyOnceWith(foreignPid);
      expect(await readFile(fixture.path, 'utf8')).toBe(fixture.record);
      const lock = await acquireDataDirLock(directory, fixture.filename);
      expect(lock.reclaimed).toEqual({ file: kind !== 'guard', guard: kind === 'guard' });
      await lock.release();
      expect(query).toHaveBeenCalledTimes(1);
    },
  );

  it('keeps ordinary contention for a matching live holder', async () => {
    const fixture = await owner(kind);
    liveness(() => 'alive');
    vi.spyOn(identities, 'windowsProcessIdentity').mockResolvedValue({ identity: creationTime });
    expect(await dataDirLockState(directory, fixture.filename)).toMatchObject({
      state: 'held',
      detail: expect.stringContaining('another GraphGoblin process holds this store'),
    });
    await expect(acquireDataDirLock(directory, fixture.filename)).rejects.toThrow(
      'another GraphGoblin process holds',
    );
    expect(await readFile(fixture.path, 'utf8')).toBe(fixture.record);
  });

  it.each(['alive', 'EPERM', 'EIO'] as const)(
    'keeps uncertainty when WMI fails and post-query liveness is %s',
    async (state) => {
      const fixture = await owner(kind);
      let queried = false;
      liveness(() => (queried ? state : 'alive'));
      vi.spyOn(identities, 'windowsProcessIdentity').mockImplementation(async () => {
        await Promise.resolve();
        queried = true;
        return { reason: 'Windows process identity query timed out after 5000 ms' };
      });
      expect(await dataDirLockState(directory, fixture.filename)).toMatchObject({
        state: 'held',
        detail:
          'Store ownership could not be verified (Windows process identity query timed out after 5000 ms)',
      });
      await expect(acquireDataDirLock(directory, fixture.filename)).rejects.toThrow(
        'Store ownership could not be verified',
      );
      expect(await readFile(fixture.path, 'utf8')).toBe(fixture.record);
    },
  );
});
