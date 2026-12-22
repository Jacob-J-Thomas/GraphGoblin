import { lstat, open, realpath } from 'node:fs/promises';
import { join, normalize } from 'node:path';
import { z } from 'zod';
import type { LaunchPaths } from './instance-identity.js';

const healthState = z.enum(['Healthy', 'Recovering', 'Waiting', 'Degraded', 'Blocked', 'Stopped']);
const adapterState = z.enum([
  'Healthy',
  'Waiting',
  'Degraded',
  'Blocked',
  'not-configured',
  'unknown',
]);
const time = z.iso.datetime().max(32);
const normalizedTime = time.transform((value) => new Date(value).toISOString());
const incidentFields = {
  attempts: z.int().min(0).max(1_000_000),
  durationSeconds: z.int().min(0).max(3_155_760_000),
  actionable: z.boolean(),
};
const incidentOutput = z.strictObject({
  ...incidentFields,
  code: z.string().max(48),
  startedAt: time,
  updatedAt: time,
  resolvedAt: time.nullable(),
  impact: z.string().max(120),
  guidance: z.string().max(192),
});
export const SupervisorHealthSchema = z.strictObject({
  state: healthState,
  code: z.string().max(48),
  checkedAt: time,
  lastReadyAt: time.nullable(),
  adapter: adapterState,
  watcherRecent: z.boolean(),
  current: incidentOutput.nullable(),
  external: incidentOutput.nullable(),
  history: z.array(incidentOutput).max(32),
});
type Report = z.infer<typeof SupervisorHealthSchema>;
const incidentInput = z.object({
  ...incidentFields,
  code: z.string().max(64),
  startedAt: normalizedTime,
  updatedAt: normalizedTime,
  resolvedAt: normalizedTime.nullable(),
  impact: z.unknown(),
});
const observation = z.object({
  version: z.literal(1),
  state: healthState,
  code: z.string().max(64),
  checkedAt: normalizedTime,
  lastReadyAt: normalizedTime.nullable(),
  adapter: z.string().max(64),
  current: incidentInput.nullable(),
  external: incidentInput.nullable(),
  history: z.array(incidentInput).max(32),
});
const settingsSchema = z.object({
  launcher: z.string().max(4096),
  interval: z.int().min(1).max(300).default(15),
});
const configSchema = z.object({
  Port: z.int().positive().max(65535),
  Enrollment: z.object({
    Version: z.literal(2),
    Launch: z.string().regex(/^v2:[a-f0-9]{64}$/),
    Database: z.literal('file'),
    DataDir: z.string(),
    Lookup: z.string(),
    Target: z.string(),
  }),
});

// Treat even a private watcher file as untrusted input. Never surface its
// diagnostic text, command lines, identifiers, exception or delivery metadata.
const guides = new Map<string, string>([
  ['foreign-listener', 'Check the enrolled port and its owner. Leave the other service running.'],
  ['upgrade-required', 'Use the coordinated launcher update with the same store.'],
  ['store-held', 'Check the store owner and port. Leave the ownership locks intact.'],
  ['owner-uncertain', 'Verify the gateway owner before attempting a restart.'],
  ['store-error', 'Check disk space, access and store integrity. Preserve backups.'],
  ['worker-error', 'Check the worker and active runs before a managed restart.'],
  ['retry-limit', 'Check the launcher and gateway logs. Automatic recovery is rate limited.'],
  ['drain-failed', 'Inspect active work and shutdown state before choosing a recovery action.'],
  ['hung', 'Check active work and use a managed drain only when safe.'],
  ['control-invalid', 'Check supervision settings and the recorded stop intent.'],
  ['adapter', 'Check the configured integration and its pending work.'],
  ['web-unavailable', 'Check the installed web application and gateway configuration.'],
  ['web-stale', 'Complete a coordinated build of the web application before restarting.'],
  ['launch-failed', 'Check the local launcher log. Automatic recovery retries within its limit.'],
  [
    'control-missing',
    'Check the service folder beside the launcher, or install supervision again.',
  ],
  ['absent', 'Check automatic startup and the local launcher log.'],
]);
const watcherCodes = new Set([
  ...guides.keys(),
  'maintenance',
  'starting',
  'stopped',
  'disabled',
  'dependency',
  'busy',
  'ready',
  'auth-required',
  'draining',
]);
function safeCode(code: string): string {
  return watcherCodes.has(code) ? code : 'unknown';
}
function incident(entry: z.infer<typeof incidentInput>, kind: 'current' | 'external' | 'history') {
  const outside =
    kind === 'external' ||
    (kind === 'history' && entry.impact === 'Integration admission is held.');
  const code = outside ? 'adapter' : safeCode(entry.code);
  return {
    code,
    startedAt: entry.startedAt,
    updatedAt: entry.updatedAt,
    resolvedAt: entry.resolvedAt,
    durationSeconds: entry.durationSeconds,
    attempts: entry.attempts,
    actionable: entry.actionable,
    impact: outside ? 'Integration admission is held.' : 'Gateway work may be unavailable.',
    guidance:
      guides.get(code) ?? 'Check System Health, the installed configuration and local logs.',
  };
}

function matches(left: string, right: string): boolean {
  return normalize(left).toLowerCase() === normalize(right).toLowerCase();
}
async function ordinaryDirectory(path: string): Promise<boolean> {
  const info = await lstat(path);
  return info.isDirectory() && matches(await realpath(path), path);
}
async function boundedFile(file: string, limit: number): Promise<unknown> {
  const before = await lstat(file, { bigint: true });
  if (!before.isFile() || before.nlink !== 1n || before.size > BigInt(limit)) return undefined;
  const handle = await open(file, 'r');
  try {
    const opened = await handle.stat({ bigint: true });
    if (
      !opened.isFile() ||
      opened.ino !== before.ino ||
      opened.dev !== before.dev ||
      opened.nlink !== 1n ||
      opened.size !== before.size
    )
      return undefined;
    const data = Buffer.alloc(Number(opened.size) + 1);
    const { bytesRead } = await handle.read(data);
    if (bytesRead !== Number(opened.size)) return undefined;
    return JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, bytesRead)),
    ) as unknown;
  } finally {
    await handle.close();
  }
}

/** Only called for a managed Windows launcher root admitted before startup. */
export async function supervisorHealth(
  root: string,
  paths: LaunchPaths,
  port: number,
  launch: string,
  now = Date.now(),
): Promise<Report | undefined> {
  if (paths.database.kind !== 'file') return undefined;
  try {
    const service = join(root, 'service');
    if (!(await ordinaryDirectory(root)) || !(await ordinaryDirectory(service))) return undefined;
    const settings = settingsSchema.parse(await boundedFile(join(service, 'settings.json'), 65536));
    const launcher = join(root, 'GraphGoblin.exe');
    if (!matches(settings.launcher, launcher)) return undefined;
    const config = configSchema.parse(await boundedFile(launcher + '.json', 1048576));
    const bound = config.Enrollment;
    if (
      config.Port !== port ||
      bound.Launch !== launch ||
      !matches(paths.dataDir, bound.DataDir) ||
      !matches(paths.database.target, bound.Target) ||
      !matches(paths.database.lookup, bound.Lookup)
    )
      return undefined;
    const record = observation.parse(await boundedFile(join(service, 'health.json'), 131072));
    const age = now - Date.parse(record.checkedAt);
    if (
      age < -30_000 ||
      record.current?.resolvedAt ||
      record.external?.resolvedAt ||
      record.history.some((entry) => !entry.resolvedAt)
    )
      return undefined;
    return SupervisorHealthSchema.parse({
      state: record.state,
      code: safeCode(record.code),
      checkedAt: record.checkedAt,
      lastReadyAt: record.lastReadyAt,
      adapter: adapterState.safeParse(record.adapter).data ?? 'unknown',
      watcherRecent: age < Math.max(90, settings.interval * 4) * 1000,
      current: record.current && incident(record.current, 'current'),
      external: record.external && incident(record.external, 'external'),
      history: record.history.reverse().map((entry) => incident(entry, 'history')),
    });
  } catch {
    // Configuration updates, partial writes and access failures never block the gateway.
    return undefined;
  }
}
