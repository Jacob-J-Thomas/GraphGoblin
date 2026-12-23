import { RESOURCE_OWNERSHIP_REWIND_SQL } from './testing/resource-ownership.js';
import { readFile } from 'node:fs/promises';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { RunRecord, WebhookDelivery } from '@graphgoblin/contracts';
import { LoopDefinitionSchema } from '@graphgoblin/contracts';
import { FIXTURE_TS, fakeUlid, samplePin, sampleThread } from '@graphgoblin/contracts/testing';
import { FakeClock } from '@graphgoblin/engine/testing';
import { drizzle } from 'drizzle-orm/libsql';
import * as schema from './schema.js';
import { openMemoryDatabase, type DatabaseHandle } from './db.js';
import { SqliteDeliveryRunRepository } from './delivery-runs.js';
import { SqliteEventStore } from './events.js';

let handle: DatabaseHandle;
let repo: SqliteDeliveryRunRepository;
let events: SqliteEventStore;
const run: RunRecord = {
  id: fakeUlid('delivery'),
  ownerId: 'local',
  loopId: fakeUlid('loop'),
  versionId: fakeUlid('version'),
  pinned: samplePin(),
  invocationId: fakeUlid('inv'),
  status: 'succeeded',
  iteration: 1,
  createdAt: FIXTURE_TS,
  lastEventSeq: 0,
  parentRunId: fakeUlid('parent'),
};
const state: WebhookDelivery = {
  id: 'delivery-id',
  channel: { kind: 'webhook', url: 'https://example.test' },
  status: 'pending',
  attempts: 1,
  maxAttempts: 5,
  inFlight: true,
  acknowledgement: 'unknown',
  effectMayHaveHappened: true,
  acknowledgementUncertain: false,
};
beforeEach(async () => {
  handle = await openMemoryDatabase();
  repo = new SqliteDeliveryRunRepository(handle.db);
  events = new SqliteEventStore(handle.db, new FakeClock());
  await repo.create(run, sampleThread());
});
afterEach(() => handle.close());

async function migrateHistoricalReturns() {
  // Restore a pre-0015 ledger prefix and remove the later index before replaying it.
  await handle.client.execute('DROP INDEX runs_owner_history_idx');
  await handle.client.execute('DROP INDEX runs_replay_intent_idx');
  await handle.client.execute('ALTER TABLE runs DROP COLUMN replay_intent_observed_seq');
  await handle.client.execute('ALTER TABLE runs DROP COLUMN replay_intent_node_id');
  // Rewind migration 0022 together with the older ledger used by this historical fixture.
  for (const statement of RESOURCE_OWNERSHIP_REWIND_SQL) await handle.client.execute(statement);
  await handle.client.execute('DROP TRIGGER runs_deletion_activity');
  await handle.client.execute('DROP TRIGGER runs_deletion_dependency_insert');
  await handle.client.execute('DROP TRIGGER runs_deletion_revision');
  await handle.client.execute('DROP TRIGGER runs_deletion_relationship');
  await handle.client.execute('DROP TRIGGER runs_replay_source_update');
  await handle.client.execute('DROP INDEX runs_replay_source_idx');
  await handle.client.execute('ALTER TABLE runs DROP COLUMN replay_source_run_id');
  await handle.client.execute('DROP INDEX runs_deletion_approval_idx');
  await handle.client.execute('ALTER TABLE runs DROP COLUMN deletion_approval');
  await handle.client.execute('ALTER TABLE runs DROP COLUMN deletion_revision');
  await handle.client.execute('DROP INDEX runs_loop_owner_history_idx');
  // A pre-0015 fixture must not retain the later targeted Event ledger.
  await handle.client.execute('DROP TABLE event_receipts');
  await handle.client.execute('DROP INDEX run_events_reached_idx');
  await handle.client.execute('DROP INDEX run_events_gate_idx');
  await handle.client.execute('DROP INDEX run_events_fresh_session_idx');

  await handle.client.execute('ALTER TABLE runs DROP COLUMN thread_snapshot_replay_state');
  await handle.client.execute('DELETE FROM __drizzle_migrations WHERE created_at>=1792454400000');
  await handle.migrate();
}

it('freezes the historical import budget in migration 0015', async () => {
  const migration = await readFile(
    new URL('../../drizzle/0015_webhook_delivery_journal.sql', import.meta.url),
    'utf8',
  );
  // #246 fixed the historical import budget at five; runtime policy changes must not rewrite it.
  expect(migration).toContain("'attempts', 1, 'maxAttempts', 5,");
});

it.each([
  ['return.delivered', '{"channel":{"kind":"webhook"}}'],
  ['return.failed', '{"channel":{"kind":"webhook","url":"https://example.test"}}'],
  ['return.failed', '{"channel":{"kind":"webhook","url":"https://example.test"},"error":42}'],
  ['return.delivered', '{"channel":{"kind":"webhook","url":"https://example.test"},"target":17}'],
  [
    'return.delivered',
    '{"channel":{"kind":"webhook","url":"https://example.test"},"unexpectedEvidence":"keep-this-damaged-record"}',
  ],
  ['return.delivered', '{"channel":{"kind":"webhook","url":"https://example.test"},"target":null}'],
  [
    'return.failed',
    '{"channel":{"kind":"webhook","url":"https://example.test","secretRef":17},"error":"failed"}',
  ],
  [
    'return.failed',
    '{"channel":{"kind":"webhook","url":"https://example.test","extra":true},"error":"failed"}',
  ],
  [
    'return.failed',
    '{"channel":{"kind":"webhook","url":"https://example.test"},"error":"failed","target":"unexpected"}',
  ],
  ['return.delivered', JSON.stringify({ channel: state.channel, target: 'x'.repeat(4097) })],
  ['return.failed', JSON.stringify({ channel: state.channel, error: 'x'.repeat(4001) })],
  [
    'return.delivered',
    JSON.stringify({ channel: { ...state.channel, secretRef: 'x'.repeat(129) } }),
  ],
])('migration preserves shape-damaged %s receipts byte for byte (%s)', async (type, payload) => {
  await handle.client.execute({
    sql: 'INSERT INTO run_events (run_id,seq,ts,type,payload) VALUES (?,?,?,?,?)',
    args: [run.id, 1, FIXTURE_TS, type, payload],
  });
  await migrateHistoricalReturns();

  const result = await handle.client.execute({
    sql: 'SELECT type,payload FROM run_events WHERE run_id=?',
    args: [run.id],
  });
  expect(result.rows).toMatchObject([{ type, payload }]);
  expect((await repo.get(run.id))?.deliveries).toBeUndefined();
});

it('does not append a delivery journal for an absent run', async () => {
  const deletedId = fakeUlid('deleted run');
  expect(
    await events.append(deletedId, [{ type: 'delivery.attempted', delivery: state }], {
      requireRun: true,
    }),
  ).toEqual([]);
  expect(await events.read(deletedId)).toEqual([]);
});

it.each(
  [['corrupt'], 'corrupt', 17, [null], [17], [true], [{ kind: 'webhook' }]].map((defaults) => ({
    defaults,
  })),
)(
  'migration isolates a damaged pending returnDefaults (%j) alongside a healthy run',
  async ({ defaults }) => {
    const definition = LoopDefinitionSchema.parse({
      schemaVersion: 4,
      name: 'Pending return fixture',
      nodes: [
        { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } },
        {
          id: 'done',
          kind: 'exit',
          label: 'Done',
          config: { returns: '42', destinations: [state.channel] },
        },
      ],
      edges: [{ id: 'a', from: { node: 'start', port: 'out' }, to: { node: 'done' } }],
    });
    await handle.client.execute({
      sql: 'INSERT INTO loop_versions (id,loop_id,version,status,definition,created_at) VALUES (?,?,1,?,?,?)',
      args: [run.versionId, run.loopId, 'published', JSON.stringify(definition), FIXTURE_TS],
    });
    const healthyId = fakeUlid('healthy pending');
    await repo.create({ ...run, id: healthyId }, sampleThread());
    for (const id of [run.id, healthyId])
      await events.append(id, [
        { type: 'exit.evaluated', nodeId: 'done', outcome: 'success' },
        { type: 'run.finished', status: 'succeeded', outcome: 'success', result: 42 },
      ]);
    const thread = sampleThread();
    const damaged = JSON.stringify({
      ...thread,
      invocation: { ...thread.invocation, returnDefaults: defaults },
    });
    await handle.client.execute({
      sql: 'UPDATE runs SET initial_thread=? WHERE id=?',
      args: [damaged, run.id],
    });
    const before = await handle.client.execute({
      sql: 'SELECT * FROM run_events WHERE run_id=?',
      args: [run.id],
    });
    await migrateHistoricalReturns();
    expect(
      (
        await handle.client.execute({
          sql: 'SELECT initial_thread FROM runs WHERE id=?',
          args: [run.id],
        })
      ).rows[0]?.['initial_thread'],
    ).toBe(damaged);
    expect(
      (
        await handle.client.execute({
          sql: 'SELECT * FROM run_events WHERE run_id=?',
          args: [run.id],
        })
      ).rows,
    ).toEqual(before.rows);
    expect((await repo.get(healthyId))?.deliveries).toMatchObject([
      { status: 'pending', attempts: 1 },
    ]);
  },
);

it('projects a whole page in one indexed delivery query', async () => {
  for (let i = 1; i < 20; i++)
    await repo.create({ ...run, id: fakeUlid('page-' + i) }, sampleThread());
  await events.append(run.id, [{ type: 'delivery.attempted', delivery: state }]);
  const queries: string[] = [];
  const measured = new SqliteDeliveryRunRepository(
    drizzle(handle.client, {
      schema,
      logger: {
        logQuery(query) {
          queries.push(query);
        },
      },
    }),
  );
  const page = await measured.page({ ownerId: 'local', limit: 20 });
  expect(page.items).toHaveLength(20);
  expect(page.items.find((item) => item.id === run.id)?.deliveries).toEqual([state]);
  expect(page.items.filter((item) => item.deliveries === undefined)).toHaveLength(19);
  const projections = queries.filter((query) => query.includes('from "run_events"'));
  expect(projections).toHaveLength(1);
  expect(projections[0]).toContain('INDEXED BY run_events_delivery_idx');
  expect(projections[0]).toContain('"run_events"."type" in (?, ?, ?, ?)');
  const plan = await handle.client.execute({
    sql: "EXPLAIN QUERY PLAN SELECT seq FROM run_events INDEXED BY run_events_delivery_idx WHERE run_id=? AND type IN ('delivery.queued','delivery.attempted','delivery.attempt_finished','delivery.finished') ORDER BY seq",
    args: [run.id],
  });
  expect(
    plan.rows.some(
      (row) =>
        typeof row['detail'] === 'string' && row['detail'].includes('run_events_delivery_idx'),
    ),
  ).toBe(true);
  expect(await measured.listChildren('no-such-parent')).toEqual([]);
});

it('projects the same journal state through detail, lists, child reads and pages', async () => {
  expect(await repo.get('missing')).toBeUndefined();
  expect((await repo.get(run.id))?.deliveries).toBeUndefined();
  await events.append(run.id, [{ type: 'delivery.attempted', delivery: state }]);
  const final = {
    ...state,
    status: 'delivered' as const,
    inFlight: false,
    acknowledgement: 'accepted' as const,
  };
  await events.append(run.id, [{ type: 'delivery.finished', delivery: final }]);
  expect((await repo.get(run.id))?.deliveries).toEqual([final]);
  expect((await repo.list())[0]?.deliveries).toEqual([final]);
  expect((await repo.page({ ownerId: 'local' })).items[0]?.deliveries).toEqual([final]);
  expect((await repo.listChildren(run.parentRunId!))[0]?.deliveries).toEqual([final]);
});

it.each(['{broken', '{}', 'null'])(
  'diagnoses damaged delivery journal data (%s)',
  async (payload) => {
    await events.append(run.id, [{ type: 'delivery.attempted', delivery: state }]);
    await handle.client.execute({
      sql: 'UPDATE run_events SET payload = ? WHERE run_id = ?',
      args: [payload, run.id],
    });
    await expect(repo.get(run.id)).rejects.toMatchObject({
      code: 'HISTORY_UNREADABLE',
      runId: run.id,
    });
    await repo.create({ ...run, id: fakeUlid('healthy delivery') }, sampleThread());
    expect((await repo.page({ ownerId: 'local' })).items.map((item) => item.id)).toEqual([
      fakeUlid('healthy delivery'),
    ]);
    expect((await repo.list()).map((item) => item.id)).toEqual([fakeUlid('healthy delivery')]);
  },
);

it('one-off migration converts historical webhook outcomes without retrying or changing other sinks', async () => {
  // Historical rows deliberately bypass the current writer, which rejects the old shape.
  const rows = [
    { type: 'return.delivered', payload: { channel: state.channel, target: state.channel.url } },
    { type: 'return.failed', payload: { channel: state.channel, error: 'old failure' } },
    { type: 'return.delivered', payload: { channel: { kind: 'caller' } } },
  ];
  for (const [index, row] of rows.entries())
    await handle.client.execute({
      sql: 'INSERT INTO run_events (run_id, seq, ts, type, payload) VALUES (?, ?, ?, ?, ?)',
      args: [run.id, index + 1, FIXTURE_TS, row.type, JSON.stringify(row.payload)],
    });
  await migrateHistoricalReturns();

  const migrated = await events.read(run.id);
  expect(migrated).toMatchObject([
    {
      type: 'delivery.finished',
      delivery: { status: 'delivered', attempts: 1, maxAttempts: 1, acknowledgement: 'accepted' },
    },
    {
      type: 'delivery.finished',
      delivery: {
        status: 'failed',
        acknowledgement: 'unknown',
        lastError: { code: 'historical_failure', message: 'old failure' },
      },
    },
    { type: 'return.delivered', channel: { kind: 'caller' } },
  ]);
  await handle.migrate();
  expect(await events.read(run.id)).toEqual(migrated);
});

it.each(['succeeded', 'running', 'resumed', 'receipted'] as const)(
  'one-off migration queues only the current unfinished return, including invocation defaults (%s)',
  async (status) => {
    await repo.update(run.id, {
      status: status === 'resumed' ? 'running' : status === 'receipted' ? 'succeeded' : status,
    });
    const definition = LoopDefinitionSchema.parse({
      schemaVersion: 4,
      name: 'Old pending return',
      nodes: [
        { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } },
        {
          id: 'done',
          kind: 'exit',
          label: 'Done',
          config: { returns: '42', destinations: [state.channel] },
        },
      ],
      edges: [{ id: 'a', from: { node: 'start', port: 'out' }, to: { node: 'done' } }],
    });
    await handle.client.execute({
      sql: 'INSERT INTO loop_versions (id, loop_id, version, status, definition, created_at) VALUES (?, ?, 1, ?, ?, ?)',
      args: [run.versionId, run.loopId, 'published', JSON.stringify(definition), FIXTURE_TS],
    });
    const thread = sampleThread();
    thread.invocation.returnDefaults = [
      state.channel,
      { kind: 'webhook', url: 'https://default.test' },
    ];
    await handle.client.execute({
      sql: 'UPDATE runs SET initial_thread = ? WHERE id = ?',
      args: [JSON.stringify(thread), run.id],
    });
    await events.append(run.id, [
      { type: 'exit.evaluated', nodeId: 'done', outcome: 'success' },
      { type: 'run.finished', status: 'succeeded', outcome: 'success', result: { value: 42 } },
    ]);
    if (status === 'resumed')
      await events.append(run.id, [
        { type: 'run.resumed', actor: { kind: 'system', id: 'fixture' } },
        { type: 'run.started', attempt: 2 },
      ]);
    if (status === 'receipted')
      for (const [index, channel] of thread.invocation.returnDefaults.entries())
        await handle.client.execute({
          sql: 'INSERT INTO run_events (run_id,seq,ts,type,payload) VALUES (?,?,?,?,?)',
          args: [run.id, 3 + index, FIXTURE_TS, 'return.delivered', JSON.stringify({ channel })],
        });
    await migrateHistoricalReturns();
    const migrated = await events.read(run.id);
    if (status === 'receipted') {
      expect(migrated.filter((event) => event.type === 'delivery.attempt_finished')).toEqual([]);
      expect((await repo.get(run.id))?.deliveries).toMatchObject([
        { status: 'delivered', attempts: 1, maxAttempts: 1 },
        { status: 'delivered', attempts: 1, maxAttempts: 1 },
      ]);
      await handle.migrate();
      expect(await events.read(run.id)).toEqual(migrated);
      return;
    }
    if (status === 'resumed') {
      expect(migrated).toHaveLength(4);
      expect((await repo.get(run.id))?.deliveries).toBeUndefined();
      return;
    }
    expect(migrated.filter((event) => event.type === 'delivery.attempt_finished')).toHaveLength(2);
    expect((await repo.get(run.id))?.deliveries).toMatchObject([
      { status: 'pending', attempts: 1, acknowledgement: 'unknown' },
      { status: 'pending', attempts: 1, acknowledgement: 'unknown' },
    ]);
    expect((await repo.get(run.id))?.lastEventSeq).toBe(4);
    await handle.migrate();
    expect(await events.read(run.id)).toEqual(migrated);
  },
);

it('exposes and clears the existing durable finalization acknowledgement across run reads', async () => {
  expect((await repo.get(run.id))?.finalizedAt).toBeUndefined();
  await repo.markFinalized(run.id);
  const marked = await repo.get(run.id);
  expect(marked?.finalizedAt).toEqual(expect.any(String));
  expect((await repo.list())[0]?.finalizedAt).toBe(marked?.finalizedAt);
  expect((await repo.page({ ownerId: 'local' })).items[0]?.finalizedAt).toBe(marked?.finalizedAt);
  expect((await repo.listChildren(run.parentRunId!))[0]?.finalizedAt).toBe(marked?.finalizedAt);
  await repo.clearFinalized(run.id);
  expect((await repo.get(run.id))?.finalizedAt).toBeUndefined();
});
