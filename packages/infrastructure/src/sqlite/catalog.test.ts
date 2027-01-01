import { RESOURCE_OWNERSHIP_REWIND_SQL } from './testing/resource-ownership.js';
import {
  applyShippedSqlToHistoricalTestFixture,
  shippedSqlMigrationCount,
} from './testing/shipped-migrations.js';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openDatabase, openMemoryDatabase, type DatabaseHandle } from './db.js';
import {
  DEFAULT_MODEL_CATALOG,
  SqliteModelCatalog,
  SqliteSettings,
  readPreMigrationModelCatalog,
} from './settings.js';
import { modelCatalog } from './schema.js';

function previousMigrations(dir: string, count: number): string {
  const folder = join(dir, 'migrations');
  mkdirSync(join(folder, 'meta'), { recursive: true });
  const source = fileURLToPath(new URL('../../drizzle/', import.meta.url));
  const journal = JSON.parse(readFileSync(join(source, 'meta/_journal.json'), 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter((entry) => entry.idx < count);
  writeFileSync(join(folder, 'meta/_journal.json'), JSON.stringify(journal));
  for (const entry of journal.entries)
    copyFileSync(join(source, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`));
  return folder;
}

async function upgrade(check: (db: DatabaseHandle) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'gg-catalog-'));
  // 1.0.0 database: checkpoint migration is present, max-effort/source migrations are absent.
  const folder = previousMigrations(dir, 3);
  const url = `file:${join(dir, 'legacy.db').replace(/\\/g, '/')}`;
  const old = openDatabase({ url, migrationsFolder: folder });
  try {
    await old.migrate();
    for (const [model, displayName, efforts, defaultEffort, enabled] of [
      ['gpt-6-luna', 'GPT-6 Luna', '["minimal","low","medium","high","xhigh"]', 'low', 1],
      ['gpt-6-sol', 'Edited Sol', '["low"]', 'low', 0],
      ['hand-added', 'Custom', '["high"]', 'high', 0],
    ] as const) {
      await old.client.execute({
        sql: 'INSERT INTO model_catalog (harness, model, display_name, efforts, default_effort, enabled) VALUES (?, ?, ?, ?, ?, ?)',
        args: ['codex', model, displayName, efforts, defaultEffort, enabled],
      });
    }
  } finally {
    old.close();
  }
  const current = openDatabase({ url });
  try {
    // All shipped SQL after the fixture's three historical catalog migrations.
    expect(await current.pendingMigrations()).toBe(shippedSqlMigrationCount() - 3);
    await expect(current.migrate()).rejects.toMatchObject({ code: 'STORE_UNSUPPORTED' });
    await applyShippedSqlToHistoricalTestFixture(current);
    await check(current);
    expect(await current.pendingMigrations()).toBe(0);
    const before = await current.client.execute('SELECT * FROM model_catalog');
    await current.migrate();
    expect((await current.client.execute('SELECT * FROM model_catalog')).rows).toEqual(before.rows);
  } finally {
    current.close();
    // Windows can retain libsql's file handles briefly after close; retry cleanup as in db tests.
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(
      () => undefined,
    );
  }
}

describe('model catalog source migration and repository', () => {
  it('seeds GPT-6.1 Terra enabled with medium default immediately after Sol 6.1', async () => {
    const handle = await openMemoryDatabase();
    try {
      const catalog = new SqliteModelCatalog(handle.db);
      expect(await catalog.seed()).toBe(DEFAULT_MODEL_CATALOG.length);
      const terraIndex = DEFAULT_MODEL_CATALOG.findIndex(
        (entry) => entry.model === 'gpt-6.1-terra',
      );
      expect(DEFAULT_MODEL_CATALOG[terraIndex - 1]?.model).toBe('gpt-6.1-sol');
      expect(await catalog.findOne('codex', 'gpt-6.1-terra')).toEqual({
        harness: 'codex',
        model: 'gpt-6.1-terra',
        source: 'harness',
        displayName: 'GPT-6.1 Terra',
        efforts: ['none', 'low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'medium',
        enabled: true,
      });
      expect(await catalog.isAllowed('codex', 'gpt-6.1-terra', 'none')).toBe(true);
      expect(await catalog.isAllowed('codex', 'gpt-6.1-terra', 'medium')).toBe(true);
    } finally {
      handle.close();
    }
  });

  it('adds only missing Terra to an existing catalog and preserves owner switches, defaults and custom entries', async () => {
    const handle = await openMemoryDatabase();
    try {
      const catalog = new SqliteModelCatalog(handle.db);
      const settings = new SqliteSettings(handle.db, {
        now: () => new Date('2026-11-07T00:00:00Z'),
      });
      const earlier = DEFAULT_MODEL_CATALOG.filter((entry) => entry.model !== 'gpt-6.1-terra');
      expect(await catalog.seed(earlier)).toBe(earlier.length);
      await catalog.setEnabled('codex', 'gpt-6.1-sol', false);
      await catalog.setEnabled('claude', 'claude-fable-5-1', false);
      await catalog.upsert({
        harness: 'local',
        model: 'owner-model',
        source: 'litellm',
        displayName: 'Owner model',
        efforts: ['high'],
        defaultEffort: 'high',
        enabled: false,
      });
      const defaults = { byHarness: { codex: { model: 'gpt-6-luna', effort: 'low' } } };
      await settings.set('local', 'defaults', defaults);
      const before = await catalog.list();

      expect(await catalog.seed()).toBe(1);
      expect((await catalog.list()).filter((entry) => entry.model !== 'gpt-6.1-terra')).toEqual(
        before,
      );
      expect(await catalog.findOne('codex', 'gpt-6.1-terra')).toMatchObject({ enabled: true });
      expect(await settings.get('local', 'defaults')).toEqual(defaults);

      await catalog.setEnabled('codex', 'gpt-6.1-terra', false);
      const after = await catalog.list();
      expect(await catalog.seed()).toBe(0);
      expect(await catalog.list()).toEqual(after);
      expect(await catalog.isAllowed('codex', 'gpt-6.1-terra', 'medium')).toBe(false);
      expect(await settings.get('local', 'defaults')).toEqual(defaults);
    } finally {
      handle.close();
    }
  });

  it('enables previously blocked Fable once, then preserves owner switches and every other row', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gg-fable-migration-'));
    const url = `file:${join(dir, 'catalog.db').replaceAll('\\', '/')}`;
    const old = openDatabase({ url, migrationsFolder: previousMigrations(dir, 11) });
    try {
      await old.migrate();
      const catalog = new SqliteModelCatalog(old.db);
      await catalog.seed();
      // Historical fixture has no model_discovery table; current repository reads require it.
      for (const [harness, model] of [
        ['claude', 'claude-fable-5-1'],
        ['claude', 'claude-opus-5-5'],
        ['codex', 'gpt-6-luna'],
      ])
        await old.client.execute({
          sql: 'UPDATE model_catalog SET enabled = 0 WHERE harness = ? AND model = ?',
          args: [harness!, model!],
        });
    } finally {
      old.close();
    }
    const current = openDatabase({ url });
    try {
      const catalog = new SqliteModelCatalog(current.db);
      const before = await current.db
        .select()
        .from(modelCatalog)
        .orderBy(modelCatalog.harness, modelCatalog.model);
      expect(await current.pendingMigrations()).toBe(shippedSqlMigrationCount() - 11);
      await expect(current.migrate()).rejects.toMatchObject({ code: 'STORE_UNSUPPORTED' });
      // Exercise the historical SQL in isolation; format-4 startup cannot admit a pre-baseline store.
      await applyShippedSqlToHistoricalTestFixture(current);
      expect(await catalog.list()).toEqual(
        before.map((entry) =>
          entry.harness === 'claude' && entry.model === 'claude-fable-5-1'
            ? { ...entry, enabled: true }
            : entry,
        ),
      );
      await catalog.setEnabled('claude', 'claude-fable-5-1', false);
      await catalog.seed();
      expect(await catalog.findOne('claude', 'claude-fable-5-1')).toMatchObject({ enabled: false });
      expect(await current.pendingMigrations()).toBe(0);
    } finally {
      current.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(
        () => undefined,
      );
    }
  });
  it('reads current-format base catalog before discovery migrations without joining new tables', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gg-pre-discovery-catalog-'));
    const url = `file:${join(dir, 'catalog.db').replaceAll('\\', '/')}`;
    const old = openDatabase({ url, migrationsFolder: previousMigrations(dir, 26) });
    try {
      await old.migrate();
      await new SqliteModelCatalog(old.db).seed();
      await old.client.execute({
        sql: 'UPDATE model_catalog SET enabled = 0 WHERE harness = ? AND model = ?',
        args: ['codex', 'gpt-6-luna'],
      });
      await old.client.execute({
        sql: 'INSERT INTO model_catalog (harness, model, source, display_name, efforts, default_effort, enabled) VALUES (?, ?, ?, ?, ?, ?, ?)',
        args: ['ollama', 'exact:tag', 'harness', 'Saved exact model', '["none"]', 'none', 0],
      });
      expect(
        (
          await old.client.execute(
            "SELECT name FROM sqlite_master WHERE name IN ('ollama_connection', 'model_discovery')",
          )
        ).rows,
      ).toEqual([]);
      const rows = await readPreMigrationModelCatalog(old.db);
      expect(
        rows.find((row) => row.harness === 'codex' && row.model === 'gpt-6-luna')?.enabled,
      ).toBe(false);
      expect(rows.find((row) => row.harness === 'ollama')).toEqual({
        harness: 'ollama',
        model: 'exact:tag',
        source: 'harness',
        displayName: 'Saved exact model',
        efforts: ['none'],
        defaultEffort: 'none',
        enabled: false,
      });
      expect(rows.every((row) => row.availability === undefined)).toBe(true);
    } finally {
      old.close();
      // Release native libsql statements before removing the SQLite sidecars on Windows.
      globalThis.gc?.();
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    }
  });
  it('adds missing harness models enabled to an existing store and keeps every owner switch', async () => {
    const handle = await openMemoryDatabase();
    try {
      const catalog = new SqliteModelCatalog(handle.db);
      const added = [
        ['claude', 'claude-sonnet-5-5', 'Claude Sonnet 5.5', 'high'],
        ['claude', 'claude-haiku-5-5', 'Claude Haiku 5.5', 'high'],
        ['claude', 'claude-fable-5-2', 'Claude Fable 5.2', 'high'],
        ['claude', 'claude-opus-5-6', 'Claude Opus 5.6', 'high'],
        ['claude', 'claude-sonnet-5-6', 'Claude Sonnet 5.6', 'high'],
        ['codex', 'gpt-6.3-astra', 'GPT-6.3 Astra', 'medium'],
      ] as const;
      const addedIds = new Set<string>(added.map(([, model]) => model));
      const earlier = DEFAULT_MODEL_CATALOG.filter((entry) => !addedIds.has(entry.model));
      expect(await catalog.seed(earlier)).toBe(earlier.length);
      await catalog.setEnabled('claude', 'claude-opus-5-5', false);
      await catalog.setEnabled('codex', 'gpt-6-luna', false);
      await catalog.setEnabled('claude', 'claude-fable-5-1', false);
      await catalog.setEnabled('codex', 'gpt-6.2-astra', false);
      const before = await catalog.list();

      expect(await catalog.seed()).toBe(added.length);
      const after = await catalog.list();
      for (const [harness, model, displayName, defaultEffort] of added)
        expect(after.find((entry) => entry.model === model)).toEqual({
          harness,
          model,
          source: 'harness',
          displayName,
          efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          defaultEffort,
          enabled: true,
        });
      expect(after.filter((entry) => !addedIds.has(entry.model))).toEqual(before);

      // Later owner disablement of a new model survives the next startup seed.
      await catalog.setEnabled('claude', 'claude-haiku-5-5', false);
      await catalog.setEnabled('claude', 'claude-fable-5-2', false);
      await catalog.setEnabled('codex', 'gpt-6.3-astra', false);
      const disabled = await catalog.list();
      expect(await catalog.seed()).toBe(0);
      expect(await catalog.list()).toEqual(disabled);
      expect(await catalog.findOne('claude', 'claude-haiku-5-5')).toMatchObject({
        enabled: false,
      });
      expect(await catalog.findOne('claude', 'claude-sonnet-5-5')).toMatchObject({
        enabled: true,
      });
      expect(await catalog.findOne('claude', 'claude-opus-5-5')).toMatchObject({
        enabled: false,
      });
    } finally {
      handle.close();
    }
  });
  it('adds source on a fresh database and defaults direct legacy inserts to harness', async () => {
    const handle = await openMemoryDatabase();
    try {
      const columns = (await handle.client.execute('PRAGMA table_info(model_catalog)')).rows;
      expect(columns.find((row) => row['name'] === 'source')).toMatchObject({
        notnull: 1,
        dflt_value: "'harness'",
      });
      const catalog = new SqliteModelCatalog(handle.db);
      expect(await catalog.seed()).toBe(DEFAULT_MODEL_CATALOG.length);
      expect((await catalog.list()).every((row) => row.source === 'harness')).toBe(true);
      expect(await catalog.findOne('claude', 'claude-fable-5-1')).toMatchObject({ enabled: true });
      expect(await catalog.findOne('codex', 'missing')).toBeUndefined();
      expect(await catalog.setEnabled('codex', 'missing', true)).toBeUndefined();
      const before = (await catalog.findOne('codex', 'gpt-6-luna'))!;
      expect(await catalog.setEnabled('codex', before.model, false)).toEqual({
        ...before,
        enabled: false,
      });
      expect(await catalog.setEnabled('codex', before.model, true)).toEqual(before);
    } finally {
      handle.close();
    }
  });

  it('preserves seeded, edited, and hand-added 1.0.0 rows, then refreshes only seed metadata', async () => {
    await upgrade(async (handle) => {
      const catalog = new SqliteModelCatalog(handle.db);
      const rows = await catalog.list();
      expect(rows).toHaveLength(3);
      expect(rows.every((row) => row.source === 'harness')).toBe(true);
      expect(await catalog.findOne('codex', 'gpt-6-sol')).toMatchObject({
        displayName: 'Edited Sol',
        efforts: ['low'],
        defaultEffort: 'low',
        enabled: false,
      });
      const hand = await catalog.findOne('codex', 'hand-added');
      expect(hand).toMatchObject({
        displayName: 'Custom',
        efforts: ['high'],
        defaultEffort: 'high',
        enabled: false,
      });
      await catalog.seed();
      expect(await catalog.findOne('codex', 'gpt-6-sol')).toEqual({
        ...DEFAULT_MODEL_CATALOG.find((row) => row.model === 'gpt-6-sol')!,
        enabled: false,
      });
      expect(await catalog.findOne('codex', 'hand-added')).toEqual(hand);
      await catalog.setEnabled('codex', 'gpt-6-luna', false);
      expect(await catalog.seed()).toBe(0);
      expect((await catalog.findOne('codex', 'gpt-6-luna'))?.enabled).toBe(false);
    });
  });

  it('runs the previous release without SQL rollback and retains provenance on re-upgrade', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'gg-catalog-rollback-'));
    const folder = previousMigrations(dir, 4);
    const url = `file:${join(dir, 'rollback.db').replace(/\\/g, '/')}`;
    let handle = openDatabase({ url });
    try {
      await handle.migrate();
      const catalog = new SqliteModelCatalog(handle.db);
      await catalog.seed();
      await catalog.setEnabled('codex', 'gpt-6-luna', false);
      await catalog.upsert({
        harness: 'local',
        model: 'local-model',
        source: 'litellm',
        displayName: 'Local',
        efforts: ['low'],
        defaultEffort: 'low',
        enabled: false,
      });
      const rows = (await handle.client.execute('SELECT * FROM model_catalog')).rows;
      const ledger = (await handle.client.execute('SELECT * FROM __drizzle_migrations')).rows;
      handle.close();
      handle = openDatabase({ url, migrationsFolder: folder });
      expect(await handle.pendingMigrations()).toBe(0);
      // Emulate the previous release's SQL migrator, not current-format startup admission.
      await applyShippedSqlToHistoricalTestFixture(handle, folder);
      expect((await handle.client.execute('SELECT * FROM model_catalog')).rows).toEqual(rows);
      expect((await handle.client.execute('SELECT * FROM __drizzle_migrations')).rows).toEqual(
        ledger,
      );
      await handle.client.execute({
        sql: 'INSERT INTO model_catalog (harness, model, display_name, efforts, default_effort, enabled) VALUES (?, ?, ?, ?, ?, ?)',
        args: ['codex', 'old-insert', 'Old insert', '["low"]', 'low', 0],
      });
      const after = (await handle.client.execute('SELECT * FROM model_catalog')).rows;
      handle.close();
      handle = openDatabase({ url });
      expect(await handle.pendingMigrations()).toBe(0);
      await handle.migrate();
      expect((await handle.client.execute('SELECT * FROM model_catalog')).rows).toEqual(after);
      expect((await handle.client.execute('SELECT * FROM __drizzle_migrations')).rows).toEqual(
        ledger,
      );
      const upgraded = new SqliteModelCatalog(handle.db);
      expect(await upgraded.findOne('local', 'local-model')).toMatchObject({
        source: 'litellm',
        enabled: false,
      });
      expect(await upgraded.findOne('codex', 'old-insert')).toMatchObject({
        source: 'harness',
        enabled: false,
      });
      expect(await upgraded.findOne('codex', 'gpt-6-luna')).toMatchObject({ enabled: false });
    } finally {
      handle.close();
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }).catch(
        () => undefined,
      );
    }
  });

  it('never refreshes a LiteLLM row that shares a seed key and toggles either source', async () => {
    const handle = await openMemoryDatabase();
    try {
      const catalog = new SqliteModelCatalog(handle.db);
      const local = {
        ...DEFAULT_MODEL_CATALOG[0]!,
        source: 'litellm' as const,
        displayName: 'Local',
        efforts: ['high' as const],
        defaultEffort: 'high' as const,
        enabled: false,
      };
      await catalog.upsert(local);
      await catalog.seed();
      expect(await catalog.findOne(local.harness, local.model)).toEqual(local);
      expect(await catalog.setEnabled(local.harness, local.model, true)).toEqual({
        ...local,
        enabled: true,
      });
    } finally {
      handle.close();
    }
  });

  it('can roll back the column and migration record without losing model data', async () => {
    const handle = await openMemoryDatabase();
    try {
      const catalog = new SqliteModelCatalog(handle.db);
      await catalog.seed();
      const rows = (await catalog.list()).map(({ source: _source, ...row }) => row);
      await handle.client.execute('ALTER TABLE model_catalog DROP COLUMN source');
      await handle.client.execute('DROP TABLE classifier_models');
      expect(
        (await handle.client.execute("SELECT name FROM sqlite_master WHERE name LIKE 'template_%'"))
          .rows,
      ).toEqual([]);
      expect(
        (await handle.client.execute('PRAGMA table_info(runs)')).rows.map((row) => row.name),
      ).not.toContain('template_subject');
      await handle.client.execute('DROP TABLE webhook_receipts');
      await handle.client.execute('DROP TABLE event_receipts');
      await handle.client.execute('DROP INDEX run_events_reached_idx');
      await handle.client.execute('DROP INDEX run_events_gate_idx');
      await handle.client.execute('DROP INDEX run_events_fresh_session_idx');
      // Reconstruct this empty pre-0008 table before replaying historical SQL.
      await handle.client.execute('DROP TABLE webhook_endpoints');
      await handle.client.execute(
        'CREATE TABLE webhook_endpoints(id text PRIMARY KEY,owner_id text NOT NULL,loop_id text NOT NULL,version_id text NOT NULL,trigger_node_id text NOT NULL,token text NOT NULL,secret_ref text NOT NULL,signature_header text NOT NULL,replay_window_seconds integer NOT NULL,enabled integer NOT NULL,created_at text NOT NULL)',
      );
      await handle.client.execute('DROP INDEX runs_trigger_dedupe_idx');
      // Roll back the later schema too before replaying its shipped structural migrations.
      for (const statement of [
        'DROP INDEX runs_owner_history_idx',
        'DROP INDEX runs_replay_intent_idx',
        'ALTER TABLE runs DROP COLUMN replay_intent_observed_seq',
        'ALTER TABLE runs DROP COLUMN replay_intent_node_id',
        ...RESOURCE_OWNERSHIP_REWIND_SQL,
        'DROP TRIGGER runs_deletion_activity',
        'DROP TRIGGER runs_deletion_relationship',
        'DROP TRIGGER runs_replay_source_update',
        'DROP TRIGGER runs_deletion_dependency_insert',
        'DROP TRIGGER runs_deletion_revision',
        'DROP INDEX runs_replay_source_idx',
        'ALTER TABLE runs DROP COLUMN replay_source_run_id',
        'DROP INDEX runs_deletion_approval_idx',
        'ALTER TABLE runs DROP COLUMN deletion_approval',
        'ALTER TABLE runs DROP COLUMN deletion_revision',
        'DROP INDEX runs_loop_owner_history_idx',
        'DROP TRIGGER loop_versions_snapshot_immutable',
        'DROP TRIGGER loop_versions_snapshot_pinned',
        'DROP INDEX runs_version_idx',
        'ALTER TABLE runs DROP COLUMN pinned',
        'ALTER TABLE runs DROP COLUMN thread_snapshot_replay_state',
      ])
        await handle.client.execute(statement);
      await handle.client.execute(
        'DELETE FROM __drizzle_migrations WHERE created_at >= 1791136800000',
      );
      expect(await handle.pendingMigrations()).toBe(shippedSqlMigrationCount() - 4);
      await expect(handle.migrate()).rejects.toMatchObject({ code: 'STORE_UNSUPPORTED' });
      await applyShippedSqlToHistoricalTestFixture(handle);
      expect(await catalog.list()).toEqual(rows.map((row) => ({ ...row, source: 'harness' })));
    } finally {
      handle.close();
    }
  });
});
