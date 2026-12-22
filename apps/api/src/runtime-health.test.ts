import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createTestApp, type TestApp } from './testing/test-app.js';
import { createStopRecorder } from './stop-intent.js';

let fixture: TestApp;
afterEach(async () => {
  vi.restoreAllMocks();
  await fixture?.close();
});
const marker = () => join(fixture.dataDir, 'graphgoblin-stop.json');
async function drainHeaders() {
  const snapshot = (await fixture.app.inject('/system/shutdown')).json<{ controlToken: string }>();
  return { 'x-graphgoblin-shutdown-token': snapshot.controlToken };
}
const operate = (headers: Record<string, string>, payload: Record<string, unknown>) =>
  fixture.app.inject({ method: 'POST', url: '/system/shutdown', headers, payload });
const maintenance = { action: 'drain', idleOnly: true };

it('reports only aggregate counts and permits a fresh idle maintenance drain without recording a user stop', async () => {
  fixture = await createTestApp();
  const health = await fixture.app.inject('/system/health');
  expect(health.json()).toEqual({
    state: 'Healthy',
    phase: 'running',
    store: 'ok',
    worker: 'idle',
    work: { queued: 0, running: 0, paused: 0, waiting: 0, uncertain: 0 },
    integrations: { ollama: 'off', pendingWebhooks: 0, pendingEvents: 0 },
    safeToDrain: true,
  });
  const headers = await drainHeaders();
  expect((await operate({}, maintenance)).statusCode).toBe(409);
  expect((await operate(headers, { action: 'force', idleOnly: true })).statusCode).toBe(409);
  expect((await operate(headers, { action: 'wait' })).statusCode).toBe(409);
  expect((await operate(headers, maintenance)).statusCode).toBe(202);
  expect(existsSync(marker())).toBe(false);
});

it('fails closed on an unreadable store, no diagnostic text or stale stop authority', async () => {
  fixture = await createTestApp();
  const headers = await drainHeaders();
  vi.spyOn(fixture.container.handle.client, 'execute').mockRejectedValue(
    new Error('PRIVATE DIAGNOSTIC'),
  );
  const health = await fixture.app.inject('/system/health');
  expect(health.json()).toMatchObject({ state: 'Blocked', store: 'error', safeToDrain: false });
  expect(health.body).not.toContain('PRIVATE DIAGNOSTIC');
  expect((await operate(headers, maintenance)).statusCode).toBe(409);
  expect(existsSync(marker())).toBe(false);
});

it('rejects maintenance when a worker starts during the asynchronous observation', async () => {
  fixture = await createTestApp();
  const headers = await drainHeaders();
  const worker = fixture.container.manager.runtimeActivity();
  vi.spyOn(fixture.container.manager, 'runtimeActivity')
    .mockReturnValueOnce(worker)
    .mockReturnValueOnce(worker)
    .mockReturnValue({ ...worker, state: 'busy' });
  expect((await operate(headers, maintenance)).statusCode).toBe(409);
  expect(fixture.container.shutdown.state().phase).toBe('running');
  expect(existsSync(marker())).toBe(false);
});

it('holds maintenance if work arrived and finished during observation', async () => {
  fixture = await createTestApp();
  const initial = fixture.container.manager.runtimeActivity();
  vi.spyOn(fixture.container.manager, 'runtimeActivity')
    .mockReturnValueOnce(initial)
    .mockReturnValue({ ...initial, epoch: initial.epoch + 2 });
  expect((await operate(await drainHeaders(), maintenance)).statusCode).toBe(409);
  expect(fixture.container.shutdown.state().phase).toBe('running');
  expect(existsSync(marker())).toBe(false);
});

it('distinguishes cached discovery outages and recovery from store failure', async () => {
  fixture = await createTestApp();
  const source = fixture.container.ollama;
  const snapshot = await source.view();
  vi.spyOn(source, 'view').mockResolvedValueOnce({
    ...snapshot,
    connection: { ...snapshot.connection, enabled: true },
    discovery: { ...snapshot.discovery, state: 'error' },
  });
  expect((await fixture.app.inject('/system/health')).json()).toMatchObject({
    state: 'Degraded',
    store: 'ok',
    integrations: { ollama: 'error' },
  });
  expect((await fixture.app.inject('/system/health')).json()).toMatchObject({
    state: 'Healthy',
    store: 'ok',
    integrations: { ollama: 'off' },
  });
});

it('records an intentional stop against the observed launch identity and protects it against stale controls', async () => {
  fixture = await createTestApp();
  const identity = (await fixture.app.inject('/healthz')).headers['x-graphgoblin-launch-identity'];
  expect(
    (await operate({ 'x-graphgoblin-shutdown-token': 'stale' }, { action: 'drain' })).statusCode,
  ).toBe(409);
  expect(existsSync(marker())).toBe(false);
  expect((await operate(await drainHeaders(), { action: 'drain' })).statusCode).toBe(202);
  expect(JSON.parse(readFileSync(marker(), 'utf8'))).toEqual({
    version: 1,
    pid: process.pid,
    startedAt: expect.any(Number),
    requestedAt: expect.stringMatching(/Z$/),
    launch: identity,
  });
});

it('never writes through an aliased marker or a replaced directory', async () => {
  fixture = await createTestApp();
  const file = join(fixture.dataDir, 'unrelated.txt');
  writeFileSync(file, 'keep');
  linkSync(file, marker());
  expect(() => fixture.container.recordIntentionalStop()).toThrow('Unsafe stop marker');
  unlinkSync(marker());
  expect(readFileSync(file, 'utf8')).toBe('keep');
  const dir = join(fixture.dataDir, 'dir');
  mkdirSync(dir);
  const record = createStopRecorder(dir, 'fixture');
  renameSync(dir, dir + '-original');
  mkdirSync(dir);
  expect(record).toThrow('directory changed');
  expect(existsSync(join(dir, 'graphgoblin-stop.json'))).toBe(false);
});

it('continues a requested stop when its marker cannot be written', async () => {
  fixture = await createTestApp();
  const file = join(fixture.dataDir, 'unrelated.txt');
  writeFileSync(file, 'keep');
  linkSync(file, marker());
  const response = await operate(await drainHeaders(), { action: 'drain' });
  expect(response.statusCode).toBe(202);
  expect(response.json<{ phase: string }>().phase).not.toBe('running');
  expect(readFileSync(file, 'utf8')).toBe('keep');
});

it('records a stop under a data directory reached through a linked parent', () => {
  const base = mkdtempSync(join(tmpdir(), 'gg-stop-'));
  const link = join(base, 'link');
  try {
    mkdirSync(join(base, 'real', 'data'), { recursive: true });
    symlinkSync(join(base, 'real'), link, 'junction');
    createStopRecorder(join(link, 'data'), 'fixture')();
    expect(
      JSON.parse(readFileSync(join(base, 'real', 'data', 'graphgoblin-stop.json'), 'utf8')),
    ).toMatchObject({ version: 1, launch: 'fixture' });
  } finally {
    rmSync(link, { force: true });
    rmSync(base, { recursive: true, force: true });
  }
});

it('does not expose counts or allow maintenance to unauthenticated clients', async () => {
  fixture = await createTestApp({ requireApiKey: true });
  expect((await fixture.app.inject('/system/health')).statusCode).toBe(401);
  expect((await operate({}, maintenance)).statusCode).toBe(401);
  expect(existsSync(marker())).toBe(false);
});
