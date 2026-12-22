import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { loadConfig } from './config.js';
import { createApiProcessFixture, eventually, listening } from './testing/api-subprocess.js';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { link, mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { buildApp } from './app.js';
import { createTestApp } from './testing/test-app.js';
import { launchIdentity, launchPaths, type LaunchPaths } from './instance-identity.js';
import { supervisorHealth } from './supervisor-health.js';

const launch = 'v2:' + 'a'.repeat(64);
const now = Date.parse('2026-12-12T12:00:00Z');
const startedAt = '2026-12-12T11:59:00.0000000Z';
const checkedAt = '2026-12-12T12:00:00.0000000Z';
const entry = {
  startedAt,
  updatedAt: checkedAt,
  resolvedAt: null,
  code: 'store-held',
  attempts: 2,
  actionable: true,
  durationSeconds: 60,
  impact: 'PRIVATE',
  guidance: 'PRIVATE',
  delivery: 'PRIVATE',
  id: 'PRIVATE',
};
const observation = {
  version: 1,
  state: 'Blocked',
  code: 'busy',
  checkedAt,
  lastReadyAt: startedAt,
  adapter: 'Blocked',
  current: entry,
  external: { ...entry, code: 'PRIVATE' },
  gateway: { private: 'PRIVATE' },
  history: [
    { ...entry, resolvedAt: checkedAt },
    { ...entry, resolvedAt: checkedAt, code: 'hung' },
  ],
};
let root: string, paths: LaunchPaths;
const service = () => join(root, 'service');
const health = () => join(service(), 'health.json');
const read = (age = 0) => supervisorHealth(root, paths, 4747, launch, now + age);
async function save(data: unknown) {
  await writeFile(health(), JSON.stringify(data));
}
async function enroll(expected: LaunchPaths, port: number, digest: string) {
  if (expected.database.kind !== 'file') throw new Error('expected SQLite file');
  await writeFile(
    join(root, 'GraphGoblin.exe.json'),
    JSON.stringify({
      Port: port,
      DataDir: expected.dataDir,
      Environment: { ignored: 'PRIVATE' },
      Enrollment: {
        Version: 2,
        DataDir: expected.dataDir,
        Launch: digest,
        Database: 'file',
        Lookup: expected.database.lookup,
        Target: expected.database.target,
      },
    }),
  );
}
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'gg-watch-read-')));
  await mkdir(service());
  const database = join(root, 'db.sqlite');
  paths = {
    checkout: root,
    dataDir: root,
    database: { kind: 'file', lookup: database, target: database },
    webDist: null,
    goblinDist: null,
  };
  await writeFile(
    join(service(), 'settings.json'),
    JSON.stringify({ launcher: join(root, 'GraphGoblin.exe'), interval: 15 }),
  );
  await enroll(paths, 4747, launch);
  await save(observation);
});
afterEach(async () => {
  // libSQL may retain a native statement until its JS wrapper is collected.
  globalThis.gc?.();
  await rm(root, { recursive: true, force: true, maxRetries: 5 });
});

it('projects closed, newest-first history, current and integration impact without native diagnostics', async () => {
  const report = await read();
  expect(report).toMatchObject({
    watcherRecent: true,
    adapter: 'Blocked',
    state: 'Blocked',
    lastReadyAt: '2026-12-12T11:59:00.000Z',
    current: {
      code: 'store-held',
      attempts: 2,
      durationSeconds: 60,
      actionable: true,
      impact: 'Gateway work may be unavailable.',
    },
    external: { code: 'adapter', impact: 'Integration admission is held.' },
    history: [{ code: 'hung' }, { code: 'store-held' }],
  });
  expect(JSON.stringify(report)).not.toContain('PRIVATE');
  expect((await read(90_000))?.watcherRecent).toBe(false);
  await save({
    ...observation,
    code: 'PRIVATE',
    adapter: 'PRIVATE',
    current: { ...entry, code: 'constructor' },
  });
  expect(await read()).toMatchObject({
    code: 'unknown',
    adapter: 'unknown',
    current: { code: 'unknown' },
  });
});
it('names every reason the watcher records', async () => {
  // Every code apps/windows-launcher/Supervisor.cs and its lifecycle gate write to health.json.
  const codes = [
    'absent',
    'auth-required',
    'busy',
    'control-invalid',
    'control-missing',
    'dependency',
    'disabled',
    'drain-failed',
    'draining',
    'foreign-listener',
    'hung',
    'launch-failed',
    'maintenance',
    'owner-uncertain',
    'ready',
    'retry-limit',
    'starting',
    'stopped',
    'store-error',
    'store-held',
    'upgrade-required',
    'web-stale',
    'web-unavailable',
    'worker-error',
  ];
  for (const code of codes) {
    await save({ ...observation, code, current: { ...entry, code } });
    expect(await read()).toMatchObject({ code, current: { code } });
  }
  for (const code of ['web-stale', 'launch-failed', 'control-missing']) {
    await save({ ...observation, code, current: { ...entry, code } });
    expect((await read())?.current?.guidance).not.toBe(
      'Check System Health, the installed configuration and local logs.',
    );
  }
});
it('requires the enrolled launcher, physical store, v2 identity and actual port', async () => {
  expect(await supervisorHealth(root, paths, 7474, launch)).toBeUndefined();
  expect(await supervisorHealth(root, paths, 4747, 'v2:' + 'b'.repeat(64))).toBeUndefined();
  expect(
    await supervisorHealth(root, { ...paths, dataDir: service() }, 4747, launch),
  ).toBeUndefined();
  expect(
    await supervisorHealth(
      root,
      {
        ...paths,
        database: { kind: 'file', lookup: join(root, 'db.sqlite'), target: join(root, 'another') },
      },
      4747,
      launch,
    ),
  ).toBeUndefined();
  await writeFile(
    join(service(), 'settings.json'),
    JSON.stringify({ launcher: join(root, 'different.exe') }),
  );
  expect(await read()).toBeUndefined();
});
it.each([
  { state: 'PRIVATE' },
  { version: 2 },
  { checkedAt: 'PRIVATE' },
  { history: Array(33).fill({ ...entry, resolvedAt: checkedAt }) },
  { external: { ...entry, attempts: -1 } },
  { current: { ...entry, durationSeconds: 1.5 } },
  { history: [entry] },
  { gateway: { logs: 'x'.repeat(131072) } },
])('omits malformed or oversized observation %#', async (change) => {
  await save({ ...observation, ...change });
  expect(await read()).toBeUndefined();
});
it('ignores a hardlinked health file or a torn update', async () => {
  await writeFile(health(), '{');
  expect(await read()).toBeUndefined();
  await save(observation);
  await link(health(), join(root, 'other'));
  expect(await read()).toBeUndefined();
});
it('exposes the optional field only through a matching Windows managed HTTP route', async () => {
  const t = await createTestApp({
    env: { GG_DB_URL: 'file:' + join(root, 'test.db').replaceAll('\\', '/') },
  });
  const app = await buildApp(t.container, { logger: false, windowsLauncherRoot: root });
  try {
    expect((await t.app.inject('/system/health')).json()).not.toHaveProperty('supervisor');
    const bound = launchPaths(t.container.config);
    await enroll(bound, t.container.config.port, launchIdentity(t.container.config, bound));
    const response = await app.inject('/system/health');
    expect(response.statusCode).toBe(200);
    if (process.platform === 'win32')
      expect(response.json()).toMatchObject({
        supervisor: { state: 'Blocked', external: { code: 'adapter' } },
      });
    else expect(response.json()).not.toHaveProperty('supervisor');
    expect(response.body).not.toContain('PRIVATE');
    await save({ invalid: true });
    const after = await app.inject('/system/health');
    expect(after.json()).not.toHaveProperty('supervisor');
    expect(after.json()).toMatchObject({ store: 'ok', worker: 'idle' });
  } finally {
    await app.close();
    await t.close();
  }
});

it.runIf(process.platform === 'win32')(
  'passes the private admitted root through the built managed entry',
  async () => {
    const f = await createApiProcessFixture({ prefix: 'gg-watcher-entry-' });
    try {
      const token = await f.createKey();
      const exe = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32');
      const exec = promisify(execFile);
      const sid = /"(S-1-[0-9-]+)"/.exec(
        (await exec(join(exe, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { windowsHide: true }))
          .stdout,
      )?.[1];
      expect(sid).toBeDefined();
      await exec(
        join(exe, 'icacls.exe'),
        [
          root,
          '/inheritance:r',
          '/grant:r',
          '*' + sid + ':(OI)(CI)F',
          '*S-1-5-18:(OI)(CI)F',
          '*S-1-5-32-544:(OI)(CI)F',
        ],
        { windowsHide: true },
      );
      const child = f.run([], { GG_WINDOWS_LAUNCHER_LOG_DIR: root });
      await eventually(() => {
        if (child.exited) throw new Error('managed fixture exited');
        return listening(f.port);
      });
      const origin = 'http://127.0.0.1:' + f.port;
      const headers = { authorization: 'Bearer ' + token };
      const identity = (await fetch(origin + '/healthz', { headers })).headers.get(
        'x-graphgoblin-launch-identity',
      );
      expect(identity).toBeTruthy();
      const bind = launchPaths(loadConfig(f.env));
      await enroll(bind, f.port, identity!);
      const response = await fetch(origin + '/system/health', { headers });
      expect(response.status).toBe(200);
      expect(
        ((await response.json()) as { supervisor?: { adapter: string } }).supervisor?.adapter,
      ).toBe('Blocked');
      const shutdown = await fetch(origin + '/system/shutdown', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'drain' }),
      });
      expect(shutdown.status).toBe(202);
      expect(await child.waitForExit(90_000)).toEqual({ code: 0, signal: null });
    } finally {
      await f.dispose();
    }
  },
  // A managed start and drain, budgeted like shutdown-process.test.ts under full-parallel load.
  120_000,
);
