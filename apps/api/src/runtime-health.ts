import { SupervisorHealthSchema } from './supervisor-health.js';
import { z } from 'zod';
import type { Container } from './container.js';
import { ShutdownStateSchema } from './shutdown.js';

const count = z.int().nonnegative();
const counters = z.strictObject({
  running: count,
  queued: count,
  paused: count,
  waiting: count,
  pendingWebhooks: count,
  pendingEvents: count,
});
export const RuntimeHealthSchema = z.strictObject({
  state: z.enum(['Healthy', 'Recovering', 'Waiting', 'Degraded', 'Blocked', 'Stopped']),
  phase: ShutdownStateSchema.shape.phase,
  store: z.enum(['ok', 'error']),
  worker: z.enum(['idle', 'busy', 'draining', 'unknown']),
  work: z.strictObject({
    running: count,
    queued: count,
    waiting: count,
    paused: count,
    uncertain: count,
  }),
  integrations: z.strictObject({
    ollama: z.enum(['off', 'idle', 'refreshing', 'ready', 'error', 'unknown']),
    pendingWebhooks: count,
    pendingEvents: count,
  }),
  safeToDrain: z.boolean(),
  supervisor: SupervisorHealthSchema.optional(),
});
type Health = z.infer<typeof RuntimeHealthSchema>;

async function readCounters(container: Container): Promise<z.infer<typeof counters> | undefined> {
  try {
    // No history, bodies, error details, owner IDs or thread contents are selected.
    const result = await container.handle.client.execute(
      "SELECT count(*) FILTER (WHERE status='running') AS running," +
        " count(*) FILTER (WHERE status='queued') AS queued," +
        " count(*) FILTER (WHERE status='paused') AS paused," +
        " count(*) FILTER (WHERE status='waiting') AS waiting," +
        " (SELECT count(*) FROM webhook_receipts WHERE status='pending') AS pendingWebhooks," +
        " (SELECT count(*) FROM event_receipts WHERE status='pending') AS pendingEvents" +
        " FROM runs WHERE status IN ('running','queued','paused','waiting')",
    );
    return counters.parse(result.rows[0]);
  } catch {
    return undefined;
  }
}

async function readDiscovery(container: Container): Promise<Health['integrations']['ollama']> {
  try {
    // Local observation only: no discovery refresh, CLI starts, external probes or model use.
    const { connection, discovery } = await container.ollama.view();
    return connection.enabled ? discovery.state : 'off';
  } catch {
    return 'unknown';
  }
}

/** Re-read these synchronous facts immediately before admitting an idle-only drain. */
export function idleNow(container: Container, observedEpoch?: number): boolean {
  const worker = container.manager.runtimeActivity();
  return (
    container.shutdown.state().phase === 'running' &&
    worker.state === 'idle' &&
    (observedEpoch === undefined || worker.epoch === observedEpoch) &&
    !worker.reconciling &&
    !worker.held &&
    !worker.unconfirmed &&
    !container.polls.checking &&
    !container.voice.busy
  );
}

function status(health: Omit<Health, 'state'>, recovering: boolean): Health['state'] {
  if (health.phase === 'ready' || health.phase === 'stopped' || health.phase === 'exiting')
    return 'Stopped';
  if (health.store === 'error' || health.work.uncertain || health.phase.endsWith('-failed'))
    return 'Blocked';
  if (recovering) return 'Recovering';
  if (['error', 'unknown'].includes(health.integrations.ollama)) return 'Degraded';
  if (
    health.phase !== 'running' ||
    (health.worker === 'idle' &&
      (health.work.waiting ||
        health.work.paused ||
        health.integrations.pendingWebhooks ||
        health.integrations.pendingEvents))
  )
    return 'Waiting';
  return 'Healthy';
}

export async function runtimeHealth(container: Container): Promise<Health> {
  const observed = await readCounters(container);
  const ollama = observed ? await readDiscovery(container) : 'unknown';
  const activity = container.manager.runtimeActivity();
  // Zero placeholders on store failure are never authority to restart. Consumers
  // must check store + safeToDrain and use the conditional, authenticated control.
  const { running, queued, waiting, paused, pendingWebhooks, pendingEvents } = observed ?? {
    running: 0,
    queued: 0,
    waiting: 0,
    paused: 0,
    pendingWebhooks: 0,
    pendingEvents: 0,
  };
  const report: Omit<Health, 'state'> = {
    phase: container.shutdown.state().phase,
    store: observed ? 'ok' : 'error',
    worker:
      activity.state === 'idle' && (container.polls.checking || container.voice.busy)
        ? 'busy'
        : activity.state,
    work: { running, queued, waiting, paused, uncertain: activity.held + activity.unconfirmed },
    integrations: { ollama, pendingWebhooks, pendingEvents },
    safeToDrain:
      !!observed && idleNow(container) && !running && !queued && !pendingEvents && !pendingWebhooks,
  };
  return { ...report, state: status(report, activity.reconciling) };
}
