import { access, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import * as sqlite from '@graphgoblin/infrastructure/sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config.js';
import { createApiKey, runCreateApiKeyCli } from './create-api-key.js';
import * as locks from './data-dir-lock.js';
import { StartupCleanupError } from './startup-cleanup.js';

// The fault seams mirror the startup-cleanup tests: real SQLite handles and leases are used, while
// close and release faults are injected at their public methods.
vi.mock('@graphgoblin/infrastructure/sqlite', async (original) => {
  const actual = await original<typeof sqlite>();
  return { ...actual, openDatabase: vi.fn(actual.openDatabase) };
});
vi.mock('./data-dir-lock.js', async (original) => {
  const actual = await original<typeof locks>();
  return {
    ...actual,
    acquireDataDirLock: vi.fn(actual.acquireDataDirLock),
    acquireDatabaseLock: vi.fn(actual.acquireDatabaseLock),
  };
});

const actualSqlite = await vi.importActual<typeof sqlite>('@graphgoblin/infrastructure/sqlite');
const actualLocks = await vi.importActual<typeof locks>('./data-dir-lock.js');

type Fault =
  'database-migrate' | 'database-close' | 'database-lease-release' | 'directory-lease-release';

function injected(fault: Fault) {
  return Object.assign(new Error(`injected ${fault} failure`), { code: 'EIO' });
}

let dataDir: string;
let database: string;
let tempRoot: string;
let faults: Map<Fault, Error>;
let calls: string[];
const held: locks.DataDirLock[] = [];

function wrapLease(kind: 'database' | 'directory', lease: locks.DataDirLock): locks.DataDirLock {
  held.push(lease);
  return {
    ...lease,
    async release() {
      const step: Fault = `${kind}-lease-release`;
      calls.push(step);
      const fault = faults.get(step);
      if (fault) throw fault;
      return lease.release();
    },
  };
}

beforeEach(async () => {
  tempRoot = await realpath(await mkdtemp(join(tmpdir(), 'gg-create-key-cleanup-')));
  dataDir = tempRoot;
  database = join(dataDir, 'graphgoblin.db');
  faults = new Map();
  calls = [];

  vi.mocked(sqlite.openDatabase).mockImplementation((options) => {
    const handle = actualSqlite.openDatabase(options);
    return {
      ...handle,
      async migrate(migrationOptions) {
        calls.push('database-migrate');
        const fault = faults.get('database-migrate');
        if (fault) throw fault;
        return handle.migrate(migrationOptions);
      },
      close() {
        calls.push('database-close');
        // Close the real handle, then report an ambiguous close as a controlled fault.
        handle.close();
        const fault = faults.get('database-close');
        if (fault) throw fault;
      },
    };
  });
  vi.mocked(locks.acquireDataDirLock).mockImplementation(
    async (directory: string, filename?: string, attestation?: { attestLocalArtifact: true }) =>
      wrapLease(
        'directory',
        attestation
          ? await actualLocks.acquireDataDirLock(directory, filename, attestation)
          : await actualLocks.acquireDataDirLock(directory, filename),
      ),
  );
  vi.mocked(locks.acquireDatabaseLock).mockImplementation(
    async (file: string, attestation?: { attestLocalArtifact: true }) =>
      wrapLease(
        'database',
        attestation
          ? await actualLocks.acquireDatabaseLock(file, attestation)
          : await actualLocks.acquireDatabaseLock(file),
      ),
  );
});

afterEach(async () => {
  // A failed close intentionally retains leases. Release only these fixture-owned leases afterward.
  for (const lease of held.splice(0)) await lease.release().catch(() => undefined);
  vi.mocked(sqlite.openDatabase).mockReset();
  vi.mocked(locks.acquireDataDirLock).mockReset();
  vi.mocked(locks.acquireDatabaseLock).mockReset();
  await rm(tempRoot, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
});

function config() {
  return loadConfig({
    GG_DATA_DIR: dataDir,
    GG_DB_URL: pathToFileURL(database).href,
    GG_OLLAMA_ENABLED: 'false',
  });
}

function retainedBoth() {
  return [
    { resource: 'database-lease', path: database },
    { resource: 'directory-lease', path: dataDir },
  ];
}

async function failure(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error('API key creation unexpectedly succeeded');
    },
    (error: unknown) => error,
  );
}

async function present(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

function expectTagged(
  error: unknown,
  primary: unknown,
  cleanup: [Fault, string][],
  retained: { resource: string; path: string }[],
) {
  expect(error).toBeInstanceOf(StartupCleanupError);
  const tagged = error as StartupCleanupError;
  expect(tagged.primary).toBe(primary);
  expect(tagged.errors[0]).toBe(primary);
  expect(tagged.cause).toBe(primary);
  expect(tagged.cleanup.map(({ operation, code }) => [operation, code])).toEqual(cleanup);
  expect(tagged.cleanup.map(({ error: secondary }) => secondary)).toEqual(
    cleanup.map(([step]) => faults.get(step)),
  );
  expect(tagged.retained).toEqual(retained);
  return tagged;
}

describe('createApiKey cleanup', () => {
  it('keeps the operation failure primary and retains both leases when database close fails', async () => {
    const primary = injected('database-migrate');
    const close = injected('database-close');
    faults.set('database-migrate', primary);
    faults.set('database-close', close);

    const error = await failure(createApiKey(config(), { label: 'test', scopes: ['runs:write'] }));

    const tagged = expectTagged(error, primary, [['database-close', 'EIO']], retainedBoth());
    expect(tagged.errors[1]).toBe(close);
    expect(calls).toEqual(['database-migrate', 'database-close']);
    expect(await present(join(dataDir, 'graphgoblin.lock'))).toBe(true);
    expect(await present(`${database}.graphgoblin.lock`)).toBe(true);
    expect(JSON.parse(await readFile(join(dataDir, 'graphgoblin.lock'), 'utf8'))).toMatchObject({
      pid: process.pid,
    });
    expect(JSON.parse(await readFile(`${database}.graphgoblin.lock`, 'utf8'))).toMatchObject({
      pid: process.pid,
    });
    expect(await actualLocks.dataDirLockState(dataDir)).toMatchObject({ state: 'held' });
    expect(tagged.message).not.toContain('injected database-close failure');
  });

  it('makes a close-only failure primary and keeps both file-store leases', async () => {
    const close = injected('database-close');
    faults.set('database-close', close);

    const error = await failure(createApiKey(config(), { label: 'test', scopes: ['runs:write'] }));

    expectTagged(error, close, [], retainedBoth());
    expect(calls).toEqual(['database-migrate', 'database-close']);
    expect(await present(join(dataDir, 'graphgoblin.lock'))).toBe(true);
    expect(await present(`${database}.graphgoblin.lock`)).toBe(true);
    expect(JSON.parse(await readFile(join(dataDir, 'graphgoblin.lock'), 'utf8'))).toMatchObject({
      pid: process.pid,
    });
    expect(JSON.parse(await readFile(`${database}.graphgoblin.lock`, 'utf8'))).toMatchObject({
      pid: process.pid,
    });
    expect(await actualLocks.dataDirLockState(dataDir)).toMatchObject({ state: 'held' });
  });

  it('attempts both lease releases in order and attaches release faults to the operation failure', async () => {
    const primary = injected('database-migrate');
    faults.set('database-migrate', primary);
    faults.set('database-lease-release', injected('database-lease-release'));
    faults.set('directory-lease-release', injected('directory-lease-release'));

    const error = await failure(createApiKey(config(), { label: 'test', scopes: ['runs:write'] }));

    expectTagged(
      error,
      primary,
      [
        ['database-lease-release', 'EIO'],
        ['directory-lease-release', 'EIO'],
      ],
      retainedBoth(),
    );
    expect(calls).toEqual([
      'database-migrate',
      'database-close',
      'database-lease-release',
      'directory-lease-release',
    ]);
    expect(await present(join(dataDir, 'graphgoblin.lock'))).toBe(true);
    expect(await present(`${database}.graphgoblin.lock`)).toBe(true);
  });

  it('throws the exact operation error when close and both releases succeed', async () => {
    const primary = injected('database-migrate');
    faults.set('database-migrate', primary);

    const error = await failure(createApiKey(config(), { label: 'test', scopes: ['runs:write'] }));

    expect(error).toBe(primary);
    expect(calls).toEqual([
      'database-migrate',
      'database-close',
      'database-lease-release',
      'directory-lease-release',
    ]);
    expect(await present(join(dataDir, 'graphgoblin.lock'))).toBe(false);
    expect(await present(`${database}.graphgoblin.lock`)).toBe(false);
  });

  it('uses the first release failure as primary when key creation otherwise succeeds', async () => {
    const release = injected('database-lease-release');
    faults.set('database-lease-release', release);

    const error = await failure(createApiKey(config(), { label: 'test', scopes: ['runs:write'] }));

    const tagged = expectTagged(
      error,
      release,
      [],
      [{ resource: 'database-lease', path: database }],
    );
    expect(tagged.message).toContain(`ownership retained: database lease ${database}`);
    expect(calls).toEqual([
      'database-migrate',
      'database-close',
      'database-lease-release',
      'directory-lease-release',
    ]);
    expect(await present(join(dataDir, 'graphgoblin.lock'))).toBe(false);
    expect(await present(`${database}.graphgoblin.lock`)).toBe(true);
  });

  it('escapes legal control and line-separator characters in retained-path CLI diagnostics', async () => {
    dataDir = join(tempRoot, 'legal\u0085\u2028retained-directory');
    database = join(tempRoot, 'legal\u2029external', 'keys.db');
    const primary = injected('database-migrate');
    faults.set('database-migrate', primary);
    faults.set('database-close', injected('database-close'));
    const out: string[] = [];
    const err: string[] = [];

    const code = await runCreateApiKeyCli({
      argv: ['--create-api-key', 'test'],
      env: { GG_DATA_DIR: dataDir, GG_DB_URL: pathToFileURL(database).href },
      write: (text) => out.push(text),
      writeError: (text) => err.push(text),
    });

    const diagnostic = err.join('');
    expect(code).toBe(1);
    expect(out).toEqual([]);
    expect(diagnostic).toBe(
      `could not create the API key: ${primary.message}\ncleanup also failed: database-close (EIO); ownership retained: database lease ${database.replace('\u2029', '\\u2029')}, data-directory lease ${dataDir.replace('\u0085', '\\u0085').replace('\u2028', '\\u2028')}\n`,
    );
    expect(diagnostic).not.toContain('injected database-close failure');
    expect(await present(join(dataDir, 'graphgoblin.lock'))).toBe(true);
    expect(await present(`${database}.graphgoblin.lock`)).toBe(true);
  });
});
