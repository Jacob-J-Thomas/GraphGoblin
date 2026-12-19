import { supervisorHealth } from '../supervisor-health.js';
import { RuntimeHealthSchema, runtimeHealth, idleNow } from '../runtime-health.js';
import { randomUUID } from 'node:crypto';
import { ShutdownActionSchema, ShutdownStateSchema, ShutdownTransitionError } from '../shutdown.js';
import { readinessOperation } from '../readiness-operation.js';
import { z } from 'zod';
import {
  HarnessPreflightSchema,
  HarnessIdSchema,
  HarnessDefaultsSchema,
  StorageStatusSchema,
} from '@graphgoblin/contracts';
import type { Container } from '../container.js';
import { PreflightReportSchema, containerPreflightSources, runPreflight } from '../preflight.js';
import { API_VERSION, type ApiInstance } from '../types.js';
import { instanceIdentity, launchIdentity, launchPaths } from '../instance-identity.js';

const ShutdownSnapshotSchema = ShutdownStateSchema.extend({ controlToken: z.string() });

const PreflightSchema = HarnessPreflightSchema.extend({ harness: HarnessIdSchema });

export function registerSystemRoutes(
  app: ApiInstance,
  container: Container,
  windowsLauncherRoot?: string,
): void {
  // Both digests are captured once from the loaded effective configuration and one observation of
  // its store and serving paths, so an alias changed between two resolutions cannot split them.
  const paths = launchPaths(container.config);
  const identity = instanceIdentity(container.config, paths);
  const launch = launchIdentity(container.config, paths);
  app.get(
    '/system/health',
    {
      schema: {
        tags: ['system'],
        summary:
          'Read redacted worker, store and integration signals without starting external probes',
        description:
          'Counts are unavailable when store is error. A safeToDrain observation never grants authority to stop. Submit an idleOnly drain with a fresh shutdown token for a conditional maintenance stop.',
        response: { 200: RuntimeHealthSchema },
      },
    },
    async (_request, reply) => {
      const address = app.server.address();
      const port = address && typeof address !== 'string' ? address.port : container.config.port;
      const supervisor =
        process.platform === 'win32' && windowsLauncherRoot
          ? await supervisorHealth(windowsLauncherRoot, paths, port, launch)
          : undefined;
      const health = await runtimeHealth(container);
      reply.header('Cache-Control', 'no-store');
      reply.header('X-GraphGoblin-Launch-Identity', launch);
      reply.header('X-GraphGoblin-Pid', process.pid);
      reply.header('X-GraphGoblin-Phase', health.phase);
      return supervisor ? { ...health, supervisor } : health;
    },
  );
  app.get(
    '/system/storage',
    {
      schema: {
        tags: ['system'],
        summary: 'Cached capacity, bounded cleanup and reusable SQLite storage',
        description:
          'Observation only; never grants consent or starts cleanup. File-byte counts describe removed file lengths, not promised physical free space. SQLite reusable bytes are internal free pages, not OS-reclaimed storage.',
        response: { 200: StorageStatusSchema },
      },
    },
    () => container.historyCleanup.status(),
  );
  const incarnation = randomUUID();
  const snapshot = (state: ReturnType<Container['shutdown']['state']>) => ({
    ...state,
    controlToken: `${incarnation}:${container.shutdown.controlRevision()}:${state.phase}`,
  });
  app.get(
    '/system/model-defaults',
    {
      schema: {
        tags: ['system'],
        summary: 'Process model and effort defaults, before loop and owner overrides',
        response: { 200: HarnessDefaultsSchema },
      },
    },
    () => container.config.defaults,
  );
  app.get(
    '/system/shutdown',
    {
      schema: {
        tags: ['system'],
        summary: 'Observe gateway drain and force-stop state',
        response: { 200: ShutdownSnapshotSchema },
      },
    },
    () => snapshot(container.shutdown.state()),
  );
  app.post(
    '/system/shutdown',
    {
      schema: {
        tags: ['system'],
        summary: 'Drain, keep waiting, or explicitly force-stop the gateway',
        body: z.strictObject({
          action: ShutdownActionSchema,
          idleOnly: z.literal(true).optional(),
        }),
        headers: z.looseObject({ 'x-graphgoblin-shutdown-token': z.string().min(1).optional() }),
        response: { 202: ShutdownSnapshotSchema, 409: ShutdownSnapshotSchema },
      },
    },
    async (request, reply) => {
      const observed = request.headers['x-graphgoblin-shutdown-token'];
      const { idleOnly, action } = request.body;
      const epoch = idleOnly ? container.manager.runtimeActivity().epoch : undefined;
      const safe =
        !idleOnly ||
        (action === 'drain' &&
          observed !== undefined &&
          observed === snapshot(container.shutdown.state()).controlToken &&
          (await runtimeHealth(container)).safeToDrain &&
          idleNow(container, epoch));
      const current = snapshot(container.shutdown.state());
      // No await between comparison and dispatch: a delayed force must not acknowledge
      // cleanup failure from another tab, or act on another gateway incarnation.
      if (!safe || (observed !== undefined && observed !== current.controlToken)) {
        reply.status(409);
        return current;
      }
      try {
        // A fresh manual drain/force commits operator intent. Never write it on
        // stale, refused or maintenance requests, or while simply acknowledging a wait.
        if (!idleOnly && current.phase === 'running' && action !== 'wait') {
          try {
            container.recordIntentionalStop();
          } catch {
            // The operator's stop still happens. A watcher that observes this shutdown holds the
            // gateway stopped as well, so only a missed observation can bring it back automatically.
            request.log.warn(
              'Could not record stop intent. Continuing the requested shutdown; disable automatic startup to keep it stopped.',
            );
          }
        }
        const state = await container.requestShutdown(action);
        reply.status(202);
        return snapshot(state);
      } catch (error) {
        if (!(error instanceof ShutdownTransitionError)) throw error;
        reply.status(409);
        return snapshot(error.state);
      }
    },
  );
  app.get(
    '/healthz',
    {
      schema: {
        tags: ['system'],
        summary: 'Liveness check',
        response: { 200: z.object({ status: z.literal('ok') }) },
      },
    },
    (_request, reply) => {
      reply.header('X-GraphGoblin-Instance', identity);
      reply.header('X-GraphGoblin-Launch-Identity', launch);
      reply.header('X-GraphGoblin-Pid', process.pid);
      reply.header('X-GraphGoblin-Phase', container.shutdown.state().phase);
      return { status: 'ok' as const };
    },
  );

  app.get(
    '/version',
    {
      schema: {
        tags: ['system'],
        summary: 'API name and version',
        response: { 200: z.object({ name: z.string(), version: z.string() }) },
      },
    },
    () => ({ name: 'graphgoblin-api', version: API_VERSION }),
  );

  app.get(
    '/system/preflight',
    {
      schema: {
        tags: ['system'],
        summary:
          'First-run preflight: Node, data directory, master key, database, harnesses, Jev, default model',
        response: { 200: PreflightReportSchema },
      },
    },
    () => runPreflight(containerPreflightSources(container)),
  );

  app.get(
    '/harness/preflight',
    {
      schema: {
        tags: ['system'],
        summary: 'Check prerequisites and service readiness for each configured harness',
        response: { 200: z.object({ items: z.array(PreflightSchema) }) },
      },
    },
    async () => {
      const readiness = readinessOperation(container.ports.harnesses);
      const items = await Promise.all(
        Object.entries(container.ports.harnesses)
          .filter(([, adapter]) => adapter !== undefined)
          .map(async ([id]) => {
            const harness = HarnessIdSchema.parse(id);
            return { harness, ...(await readiness.probe(harness)) };
          }),
      );
      if (items.length === 0)
        items.push({
          harness: 'codex',
          state: 'cli-missing',
          ok: false,
          problems: ['no harness adapter is configured'],
        });
      return { items };
    },
  );
}
