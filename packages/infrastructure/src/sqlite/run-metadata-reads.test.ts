import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { drizzle } from 'drizzle-orm/libsql';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunRecord } from '@graphgoblin/contracts';
import { FIXTURE_TS, fakeUlid, samplePin, sampleThread } from '@graphgoblin/contracts/testing';
import { openDatabase, openMemoryDatabase, type Database, type DatabaseHandle } from './db.js';
import { SqliteDeletionEligibility } from './deletion-eligibility.js';
import { SqliteRunRepository, type RunPageFilter } from './runs.js';
import { schema } from './schema.js';
import { openStoreBefore } from './testing/shipped-migrations.js';

const PAGE_BYTES = 4096;
const MARKER = 'snapshot-filler ';
const run: RunRecord = {
  id: fakeUlid('metadata-run'),
  ownerId: 'local',
  loopId: fakeUlid('loop'),
  versionId: fakeUlid('version'),
  pinned: samplePin(),
  invocationId: fakeUlid('invocation'),
  status: 'succeeded',
  iteration: 1,
  lastEventSeq: 3,
  createdAt: FIXTURE_TS,
  finishedAt: FIXTURE_TS,
};
/** A checkpoint far larger than a page, so SQLite keeps nearly all of it in overflow pages. */
const largeThread = sampleThread({ vars: { filler: MARKER.repeat(16_384) } });

describe('run metadata reads', () => {
  let directory: string;
  let url: string;
  let file: string;
  let handle: DatabaseHandle | undefined;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'gg-run-metadata-'));
    file = join(directory, 'store.db');
    url = pathToFileURL(file).href;
  });
  afterEach(async () => {
    handle?.close();
    handle = undefined;
    globalThis.gc?.();
    await rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  /**
   * Overwrite every page that holds nothing but checkpoint text, so following the chain through
   * them is an error. An overflow page is a four-byte pointer to the next one, then payload; the
   * first can also hold the end of the metadata, which a metadata read may need.
   */
  async function damageSnapshotPages(): Promise<number> {
    const store = await open(file, 'r+');
    try {
      const { size } = await store.stat();
      const page = Buffer.alloc(PAGE_BYTES);
      let damaged = 0;
      for (let offset = 0; offset < size; offset += PAGE_BYTES) {
        await store.read(page, 0, PAGE_BYTES, offset);
        const text = page.toString('latin1', 4);
        const start = text.indexOf(MARKER);
        if (start < 0 || start >= MARKER.length) continue;
        if (!MARKER.repeat(PAGE_BYTES / MARKER.length).startsWith(text.slice(start))) continue;
        await store.write(Buffer.alloc(PAGE_BYTES, 0xff), 0, PAGE_BYTES, offset);
        damaged += 1;
      }
      return damaged;
    } finally {
      await store.close();
    }
  }

  it('lists, reads and scans runs without reading a page of their thread checkpoints', async () => {
    handle = openDatabase({ url });
    await handle.migrate();
    const seeded = new SqliteRunRepository(handle.db);
    await seeded.create(run, sampleThread());
    await seeded.saveThread(run.id, largeThread, 3, { strict: true });
    await seeded.markFinalized(run.id);
    const stored = await seeded.get(run.id);
    await handle.client.execute('PRAGMA wal_checkpoint(TRUNCATE)');
    handle.close();
    expect(await damageSnapshotPages()).toBeGreaterThan(50);

    handle = openDatabase({ url });
    const runs = new SqliteRunRepository(handle.db);
    // The control: SQLite itself reports the checkpoint's chain as broken. Reading it would throw,
    // and a failed statement keeps the file open on Windows.
    const check = await handle.client.execute('PRAGMA integrity_check');
    expect(JSON.stringify(check.rows)).toMatch(/overflow|page/i);
    expect(stored).toMatchObject({ pinned: samplePin(), finalizedAt: expect.any(String) });
    expect(await runs.get(run.id)).toEqual(stored);
    expect((await runs.page({ ownerId: 'local', limit: 60 })).items).toEqual([stored]);
    expect(await runs.listRecoveryCandidates()).toEqual([]);
  });

  it('upgrades a stored run in place, keeping its checkpoint, indexes and triggers', async () => {
    const old = await openStoreBefore(url, '0030_run_metadata_reads');
    const objects =
      "SELECT type, name, sql FROM sqlite_master WHERE type IN ('index','trigger') AND sql IS NOT NULL AND name <> 'runs_owner_history_idx' ORDER BY type, name";
    const rows =
      'SELECT id, thread_snapshot, thread_snapshot_seq, thread_snapshot_replay_state, finalized_at, pinned, deletion_revision FROM runs ORDER BY id';
    const without = { ...run, id: fakeUlid('no-checkpoint'), invocationId: fakeUlid('other') };
    let before;
    try {
      const seeded = new SqliteRunRepository(old.db);
      await seeded.create(run, sampleThread());
      await seeded.saveThread(run.id, largeThread, 3, { strict: true });
      await seeded.create(without, sampleThread());
      await seeded.clearThreadSnapshot(without.id);
      before = {
        rows: (await old.client.execute(rows)).rows,
        objects: (await old.client.execute(objects)).rows,
      };
    } finally {
      old.close();
    }

    handle = openDatabase({ url });
    await handle.migrate();
    expect((await handle.client.execute(rows)).rows).toEqual(before.rows);
    expect((await handle.client.execute(objects)).rows).toEqual(before.objects);
    expect(await new SqliteRunRepository(handle.db).getThread(run.id)).toEqual(largeThread);
    expect(await new SqliteRunRepository(handle.db).getThread(without.id)).toBeUndefined();
    const columns = await handle.client.execute("SELECT name FROM pragma_table_info('runs')");
    expect(columns.rows.at(-1)?.['name']).toBe('thread_snapshot');
    await handle.migrate();
    expect(await handle.pendingMigrations()).toBe(0);
  });
});

describe('run list plans', () => {
  let handle: DatabaseHandle;
  beforeEach(async () => {
    handle = await openMemoryDatabase();
  });
  afterEach(() => handle.close());

  /** SQLite's plan for the one statement a read issues. */
  async function planOf(read: (db: Database) => Promise<unknown>): Promise<string> {
    const statements: { query: string; params: unknown[] }[] = [];
    const db = drizzle(handle.client, {
      schema,
      logger: { logQuery: (query, params) => statements.push({ query, params }) },
    });
    await read(db);
    expect(statements).toHaveLength(1);
    const { query, params } = statements[0]!;
    const rows = await handle.client.execute({
      sql: `EXPLAIN QUERY PLAN ${query}`,
      args: params.map((value) => (typeof value === 'number' ? value : String(value))),
    });
    return JSON.stringify(rows.rows.map((row) => row['detail']));
  }
  const plan = (filter: Omit<RunPageFilter, 'ownerId'>) =>
    planOf((db) => new SqliteRunRepository(db).page({ ownerId: 'local', limit: 60, ...filter }));

  const cursor = { createdAt: FIXTURE_TS, id: run.id };
  const HISTORY = 'runs_owner_history_idx (owner_id=?';
  const STATUS = 'runs_owner_status_idx (owner_id=? AND status=?)';
  const PARENT = 'runs_parent_idx (parent_run_id=?)';
  const LOOP = 'runs_loop_owner_history_idx (loop_id=? AND owner_id=?';
  const parentRunId = run.id;
  const loopId = run.loopId;

  describe.each<[string, Pick<RunPageFilter, 'cursor'>]>([
    ['on the first page', {}],
    ['after a cursor', { cursor }],
  ])('%s', (_page, position) => {
    it.each<[string, Omit<RunPageFilter, 'ownerId'>, string]>([
      ['no filter', {}, HISTORY],
      ['a time bound', { before: FIXTURE_TS }, HISTORY],
      ['root runs only', { parentRunId: null }, HISTORY],
      ['one finished status', { status: ['succeeded'] }, HISTORY],
      ['several finished statuses', { status: ['succeeded', 'failed'] }, HISTORY],
      ['active and finished statuses', { status: ['running', 'succeeded'] }, HISTORY],
      ['root runs of one status', { parentRunId: null, status: ['succeeded'] }, HISTORY],
      ['a loop', { loopId }, LOOP],
      ['a loop and one status', { loopId, status: ['succeeded'] }, LOOP],
      ['a loop and several statuses', { loopId, status: ['running', 'waiting'] }, LOOP],
    ])('reads %s in list order, without sorting the history', async (_name, filter, index) => {
      const steps = await plan({ ...filter, ...position });
      expect(steps).toContain(`USING INDEX ${index}`);
      expect(steps).not.toContain('TEMP B-TREE');
    });

    it.each<[string, Omit<RunPageFilter, 'ownerId'>, string]>([
      ['one active status', { status: ['waiting'] }, STATUS],
      ['several active statuses', { status: ['running', 'waiting'] }, STATUS],
      ['a parent', { parentRunId }, PARENT],
      ['a parent and one status', { parentRunId, status: ['succeeded'] }, PARENT],
      ['a parent and an active status', { parentRunId, status: ['running'] }, PARENT],
      ['a parent and several statuses', { parentRunId, status: ['succeeded', 'failed'] }, PARENT],
      ['a parent and a loop', { parentRunId, loopId }, PARENT],
      ['a parent, a loop and one status', { parentRunId, loopId, status: ['failed'] }, PARENT],
    ])('finds the few runs of %s, then sorts them', async (_name, filter, index) => {
      expect(await plan({ ...filter, ...position })).toContain(`USING INDEX ${index}`);
    });
  });

  it('keeps the status in the list index, so that other statuses are skipped inside it', async () => {
    const columns = await handle.client.execute("PRAGMA index_info('runs_owner_history_idx')");
    expect(columns.rows.map((row) => row['name'])).toEqual([
      'owner_id',
      'created_at',
      'id',
      'status',
    ]);
  });

  it('seeks the runs of a deletion preview by ID', async () => {
    const ids = [run.id, fakeUlid('another-run')];
    expect(
      await planOf((db) => new SqliteDeletionEligibility(db).preview('local', ids)),
    ).not.toContain('(owner_id=?');
  });
});
