import { createStopRecorder } from './stop-intent.js';
import { launchIdentity, launchPaths, type LaunchPaths } from './instance-identity.js';
import { SpeechService } from './chat/speech-service.js';
import { VoiceService, VoiceScripts } from './chat/voice-service.js';
import { ShutdownController, type ShutdownAction } from './shutdown.js';
import { existsSync } from 'node:fs';
import {
  createSystemChatDefinition,
  selectSystemChatHarness,
  validateHarnessDefaults,
} from '@graphgoblin/domain';
import { mkdir, realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { CodexDecider, createCodexAdapters } from '@graphgoblin/adapter-codex';
import {
  FsStorageCapacity,
  ChatAudioStore,
  OwnedRunResources,
  type StorageCapacityPort,
} from '@graphgoblin/infrastructure/fs';
import {
  HttpProbes,
  HttpWebhookDelivery,
  createReturnDelivery,
} from '@graphgoblin/infrastructure/http';
import {
  MacSpeechEngine,
  ProcessScripts,
  type SpeechEngine,
} from '@graphgoblin/infrastructure/process';
import { createOllamaServices, type OllamaServices } from '@graphgoblin/infrastructure/ollama';
import { CronScheduler, TimerService } from '@graphgoblin/infrastructure/scheduler';
import {
  DEFAULT_MODEL_CATALOG,
  projectStartupModelCatalog,
  openReadOnlyDatabaseClient,
  databaseView,
  readPreMigrationModelCatalog,
  SqliteApiKeys,
  SqliteChatRepository,
  SqliteEventStore,
  SqliteTriggerAdmission,
  SqliteLoopRepository,
  SqliteModelCatalog,
  SqliteOllamaRepository,
  SqliteClassifierModels,
  type SqliteRunRepository,
  SqliteDeliveryRunRepository,
  SqliteDeletionEligibility,
  SqliteRunResources,
  SqliteHistoryCleanup,
  SqliteSecrets,
  SqliteSessionRepository,
  SqliteSettings,
  SqliteTimerStore,
  SqliteInboundEvents,
  SqliteScheduleStore,
  SqliteWebhookEndpoints,
  databaseFilePath,
  openDatabase,
  guardCurrentStore,
  type DatabaseHandle,
} from '@graphgoblin/infrastructure/sqlite';
import {
  HarnessDefaultsSchema,
  OwnerToolSettingsSchema,
  type OwnerToolSettings,
  type HarnessDefaults,
  type HarnessId,
} from '@graphgoblin/contracts';
import {
  RunManager,
  type ClockPort,
  type ClassifierRegistryPort,
  type DeciderPort,
  type EnginePorts,
  type EngineSettings,
  type HarnessPort,
  type HttpProbePort,
  type IdPort,
  type Logger,
  type ScriptPort,
  type StructuredPort,
} from '@graphgoblin/engine';
import type { ApiConfig } from './config.js';
import { BUILTIN_CLASSIFIER, ClassifierRegistry } from './classifier-registry.js';
import { acquireDataDirLock, acquireDatabaseLock, type DataDirLock } from './data-dir-lock.js';
import { ProcessDefaultsRefusedError } from './defaults-refusal.js';
import { ClaudeHarness } from '@graphgoblin/infrastructure/claude';
import { UlidIds } from './ids.js';
import { loadMasterKey } from './master-key.js';
import { macosDatabaseFile, requireMacosLocalKey } from './macos-local-key.js';
import {
  cleanupStep,
  withStartupCleanup,
  type RetainedOwnership,
  type StartupCleanupFailure,
} from './startup-cleanup.js';
import { explainStoreRefusal } from './store-refusal.js';
import { firstIssue, OwnerSettingsInvalidError } from './owner-settings.js';
import { PollTriggers } from './triggers/poll.js';
import { TriggerService } from './triggers/trigger-service.js';
import { TemplateCatalog } from './templates/catalog.js';
import { HistoryCleanup } from './history-cleanup.js';
/** The single owner of a 1.0 installation. Every table carries it so multi-tenancy is a data change, not a schema change. */
export const LOCAL_OWNER = 'local';

/** The secret the Jev decider reads its API key from. */
export const JEV_SECRET = 'jev-api-key';

/** Notified after a secret is set or deleted, so adapters that cache a secret can re-read it. */
export type SecretChangeHook = (ownerId: string, name: string) => Promise<void>;

export interface ContainerOverrides {
  storageCapacity?: StorageCapacityPort;
  templateCatalogRoot?: string;
  clock?: ClockPort;
  ids?: IdPort;
  logger?: Logger;
  harnesses?: Partial<Record<HarnessId, HarnessPort>>;
  /** Explicit service replacement for deterministic lifecycle and transport fixtures. */
  ollama?: OllamaServices;
  deciders?: DeciderPort[];
  classifiers?: ClassifierRegistryPort;
  structured?: StructuredPort;
  masterKey?: Buffer;
  /** The detached Mac launcher uses only a verified local key source. */
  localKeySource?: 'macos';
  probes?: HttpProbePort;
  scripts?: ScriptPort;
  speech?: SpeechEngine;
  /** Extra secret-change hooks, run after the container's own. */
  secretHooks?: SecretChangeHook[];
  /** Skip starting the timer, cron, and poll-trigger pollers (tests drive `timers.poll()`, `cron.recover()`, `cron.poll()`, and `polls.poll()` directly). */
  startTimers?: boolean;
}

export interface Container {
  ollama: OllamaServices;
  chatAudio: ChatAudioStore;
  voice: VoiceService;
  speech: SpeechService;
  historyCleanup: HistoryCleanup;
  templates: { catalog: TemplateCatalog };
  config: ApiConfig;
  handle: DatabaseHandle;
  ports: EnginePorts;
  settings: EngineSettings;
  manager: RunManager;
  timers: TimerService;
  cron: CronScheduler;
  triggers: TriggerService;
  polls: PollTriggers;
  masterKey: Buffer;
  classifierRegistry: ClassifierRegistry;
  repos: {
    deletionEligibility: SqliteDeletionEligibility;
    runs: SqliteRunRepository;
    loops: SqliteLoopRepository;
    sessions: SqliteSessionRepository;
    events: SqliteEventStore;
    settings: SqliteSettings;
    apiKeys: SqliteApiKeys;
    chat: SqliteChatRepository;
    catalog: SqliteModelCatalog;
    classifiers: SqliteClassifierModels;
    schedules: SqliteScheduleStore;
    endpoints: SqliteWebhookEndpoints;
    inbound: SqliteInboundEvents;
    secretsFor(ownerId: string): SqliteSecrets;
  };
  /** Tell adapters a secret changed. The settings routes call this after a set or delete. */
  onSecretChanged(ownerId: string, name: string): Promise<void>;
  onClassifierChanged(ownerId: string, id: string): Promise<void>;
  /** Migrate, seed, recover runs, re-arm triggers, and start timers and cron under the data-directory lock. */
  start(): Promise<void>;
  /** Close independent admission before awaiting startup completion. */
  prepareShutdown(): void;
  shutdown: ShutdownController;
  /**
   * The one observation of the store and serving paths that the gateway's identity headers and its
   * stop record share, taken once from the loaded configuration.
   */
  readonly launchPaths: LaunchPaths;
  recordIntentionalStop(): void;
  requestShutdown(action: ShutdownAction): ReturnType<ShutdownController['request']>;
  waitForShutdown(): Promise<void>;
  /** Resource finalizer for the composition root, after drain and HTTP close. Also owns failed-start teardown. */
  dispose(): Promise<void>;
  stop(): Promise<void>;
}

/** Strict harness-scoped owner defaults; invalid persisted configuration is never silently ignored. */
export async function readOwnerDefaults(
  settings: Pick<SqliteSettings, 'get'>,
  ownerId: string,
): Promise<HarnessDefaults> {
  const value = await settings.get(ownerId, 'defaults');
  return HarnessDefaultsSchema.parse(value ?? { byHarness: {} });
}

/**
 * The owner's Settings `tools`: configured availability per harness and declared MCP servers. A
 * stored value the contract refuses throws `OwnerSettingsInvalidError` (422), never a server error.
 */
export async function readOwnerTools(
  settings: Pick<SqliteSettings, 'get'>,
  ownerId: string,
): Promise<OwnerToolSettings> {
  const parsed = OwnerToolSettingsSchema.safeParse((await settings.get(ownerId, 'tools')) ?? {});
  if (!parsed.success)
    throw new OwnerSettingsInvalidError('tools', firstIssue(parsed.error.issues));
  return parsed.data;
}

const silentLogger: Logger = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export async function createContainer(
  config: ApiConfig,
  overrides: ContainerOverrides = {},
): Promise<Container> {
  // Own the directory before even opening SQLite or generating the master key. Direct container
  // callers get the same protection as main(); ownership lasts until stop() finishes.
  const attest = { attestLocalArtifact: true } as const;
  const macosLease =
    overrides.localKeySource === 'macos'
      ? await acquireDataDirLock(config.dataDir, undefined, attest)
      : undefined;
  const lock = macosLease ?? (await acquireDataDirLock(config.dataDir));
  let databaseLock: DataDirLock | undefined;
  let databaseLockFile: string | undefined;
  let opened: DatabaseHandle | undefined;
  // A failed read-only close, and whether it is the startup failure itself.
  let readonlyClose: { failure: unknown; primary: boolean } | undefined;
  try {
    const logger = overrides.logger ?? silentLogger;
    const clock = overrides.clock ?? { now: () => new Date() };
    const ids = overrides.ids ?? new UlidIds(clock);
    if (!config.dbUrl.startsWith(':memory:') && !config.dbUrl.includes('mode=memory')) {
      await mkdir(config.dataDir, { recursive: true });
    }
    // GG_DB_URL may point outside the data directory; create the database file's directory too.
    const dbFile = databaseFilePath(config.dbUrl);
    // A fresh external parent must stay absent when pure defaults admission fails. Once the
    // database lock is held, inspect/validate again: another writer may have created it meanwhile.
    if (dbFile && !existsSync(dbFile))
      validateProcessDefaults(config.defaults, DEFAULT_MODEL_CATALOG);
    if (macosLease) {
      const file = await macosDatabaseFile(config.dataDir, config.dbUrl, dbFile);
      const lease = await acquireDatabaseLock(file, attest);
      databaseLock = lease;
      databaseLockFile = file;
      await requireMacosLocalKey(
        config.dataDir,
        macosLease,
        lease,
        config.masterKey !== undefined || overrides.masterKey !== undefined,
      );
    } else if (dbFile) {
      databaseLock = await acquireDatabaseLock(dbFile);
      databaseLockFile = dbFile;
    }
    // An unsupported store stops startup with the data directory, the found and required formats
    // and the explicit reset command; nothing is converted or removed (ADR-0042).
    const refuseStore = explainStoreRefusal({
      dataDir: config.dataDir,
      ...(dbFile ? { databaseFile: dbFile } : {}),
    });
    // Validate catalog semantics without a mutable SQLite connection or any startup writes.
    let startupCatalog = DEFAULT_MODEL_CATALOG;
    let startupReadiness: 'fresh' | 'current' | undefined;
    if (dbFile && existsSync(dbFile)) {
      const readonlyClient = openReadOnlyDatabaseClient(dbFile);
      let inspected = false;
      try {
        const state = await guardCurrentStore(readonlyClient).catch(refuseStore);
        startupReadiness = state;
        if (state === 'current') {
          const stored = await readPreMigrationModelCatalog(databaseView(readonlyClient));
          startupCatalog = projectStartupModelCatalog(stored);
        }
        inspected = true;
      } finally {
        // A close failure never displaces a guard or catalog failure already propagating.
        try {
          readonlyClient.close();
        } catch (error) {
          readonlyClose = { failure: error, primary: inspected };
        }
      }
      if (readonlyClose) throw readonlyClose.failure;
    }
    validateProcessDefaults(config.defaults, startupCatalog);
    if (dbFile) await mkdir(dirname(dbFile), { recursive: true });
    const handle = openDatabase({ url: config.dbUrl });
    opened = handle;
    const { db } = handle;
    startupReadiness ??= await guardCurrentStore(handle.client).catch(refuseStore);
    // Retain conservative preflight validation for external databases, even though the database
    // sidecar now protects their writer ownership independently of the directory lock.
    const databaseRelativePath = dbFile
      ? relative(await realpath(config.dataDir), await realpath(dbFile))
      : undefined;
    const preflightProtected =
      databaseRelativePath !== undefined &&
      databaseRelativePath !== '..' &&
      !databaseRelativePath.startsWith('..' + sep) &&
      !isAbsolute(databaseRelativePath);
    const masterKey =
      overrides.masterKey ??
      (await loadMasterKey({
        dataDir: config.dataDir,
        ...(config.masterKey ? { masterKey: config.masterKey } : {}),
      }));

    const runs = new SqliteDeliveryRunRepository(db);
    const loops = new SqliteLoopRepository(db, clock, ids);
    const sessions = new SqliteSessionRepository(db);
    const events = new SqliteEventStore(db, clock);
    const settingsRepo = new SqliteSettings(db, clock);
    const apiKeys = new SqliteApiKeys(db, clock, ids);
    const chat = new SqliteChatRepository(db, clock, ids);
    const chatAudio = new ChatAudioStore(config.dataDir);
    let audioTimer: ReturnType<typeof setInterval> | undefined;
    let audioCleaning: Promise<void> | undefined;
    const cleanupAudio = (startup = false): Promise<void> => {
      audioCleaning ??= (async () => {
        for (const id of await chat.cleanupAudio(clock.now().toISOString(), 100)) {
          await chatAudio.remove(id);
          await chat.audioDeleted(id);
        }
        await chatAudio.cleanup({
          protectedIds: await chat.protectedAudioIds(),
          olderThanMs: clock.now().getTime() - (startup ? 0 : 60 * 60_000),
          limit: 100,
        });
      })().finally(() => {
        audioCleaning = undefined;
      });
      return audioCleaning;
    };
    const catalog = new SqliteModelCatalog(db);
    const ollama =
      overrides.ollama ??
      createOllamaServices({
        repository: new SqliteOllamaRepository(db),
        clock,
        logger,
        defaults: { enabled: config.ollamaEnabled, baseUrl: config.ollamaUrl },
      });
    let ollamaStopping: Promise<void> | undefined;
    const stopOllama = (): Promise<void> => (ollamaStopping ??= ollama.stop());
    const classifiers = new SqliteClassifierModels(db);
    const secretsFor = (ownerId: string): SqliteSecrets =>
      new SqliteSecrets(db, clock, masterKey, ownerId);
    const timers = new TimerService(new SqliteTimerStore(db), clock, {
      pollIntervalMs: config.timerPollMs,
      logger,
    });
    const schedules = new SqliteScheduleStore(db, clock, ids);
    const endpoints = new SqliteWebhookEndpoints(db, clock, ids);
    const inbound = new SqliteInboundEvents(db);
    let admissionClosed = false;
    const cron = new CronScheduler(schedules, clock, {
      admissionOpen: () => !admissionClosed,
      pollIntervalMs: config.timerPollMs,
      logger,
    });

    // Real adapters back whatever the caller did not override. Building them is cheap and has no
    // side effects: the Codex CLI is only spawned when a session starts, and Jev only calls out when
    // a decision runs.
    const codex = createCodexAdapters({
      logger,
      ...(config.defaults.byHarness.codex?.model !== undefined
        ? { model: config.defaults.byHarness.codex.model }
        : {}),
      ...(config.defaults.byHarness.codex?.effort !== undefined
        ? { effort: config.defaults.byHarness.codex.effort }
        : {}),
      ...(config.codexBinary ? { codexBinary: config.codexBinary } : {}),
    });
    const ownerSecrets = secretsFor(LOCAL_OWNER);
    const classifierRegistry = new ClassifierRegistry(classifiers, secretsFor, logger);
    const secretHooks: SecretChangeHook[] = [
      (ownerId, name) => {
        classifierRegistry.secretChanged(ownerId, name);
        return Promise.resolve();
      },
      ...(overrides.secretHooks ?? []),
    ];
    const structured = overrides.structured ?? codex.structured;

    const ownedResources = new OwnedRunResources(config.dataDir, new SqliteRunResources(db));
    const historyCleanup = new HistoryCleanup(
      overrides.storageCapacity ?? new FsStorageCapacity(),
      new SqliteHistoryCleanup(db, ownedResources),
      [
        { name: 'data', path: config.dataDir },
        ...(dbFile ? [{ name: 'database' as const, path: dirname(dbFile) }] : []),
      ],
      clock,
      logger,
    );
    const processScripts = overrides.scripts ?? new ProcessScripts();
    const ports: EnginePorts = {
      clock,
      ids,
      logger,
      events,
      runs,
      admission: new SqliteTriggerAdmission(handle.db, events, clock),
      loops,
      sessions,
      harnesses: overrides.harnesses ?? {
        codex: codex.harness,
        claude: new ClaudeHarness({
          ...(config.claudeBinary ? { binary: config.claudeBinary } : {}),
        }),
        ollama: ollama.harness,
      },
      modelCatalog: catalog,
      // LLM evaluation uses Codex; all classifier primitives use the owner registry.
      deciders: overrides.deciders ?? [new CodexDecider(structured)],
      classifiers: overrides.classifiers ?? classifierRegistry,
      structured,
      scripts: processScripts,
      workspace: ownedResources.workspace,
      timers,
      probes: overrides.probes ?? new HttpProbes(),
      delivery: createReturnDelivery({
        webhooks: new HttpWebhookDelivery(clock),
        logger,
      }),
      artifacts: ownedResources.artifacts,
      secrets: ownerSecrets,
    };
    const voice = new VoiceService(
      {
        config,
        masterKey,
        repos: { settings: settingsRepo, secretsFor, loops, chat, runs },
        ports,
      },
      processScripts,
    );
    ports.scripts = new VoiceScripts(processScripts, voice);
    const macSpeech = new MacSpeechEngine(processScripts, join(config.dataDir, 'voice', 'speech'));
    // A leftover that cannot be removed now is no reason to keep the gateway from starting.
    await macSpeech.sweep().catch(() => logger.warn({}, 'Old speech files could not be removed'));
    const speech = new SpeechService(overrides.speech ?? macSpeech);
    const templateCatalog = new TemplateCatalog(
      overrides.templateCatalogRoot ??
        fileURLToPath(
          new URL(import.meta.url.endsWith('.ts') ? '../templates' : './catalog', import.meta.url),
        ),
    );
    const templates = { catalog: templateCatalog };
    const settings: EngineSettings = {
      defaults: config.defaults,
      maxConcurrentRuns: config.maxConcurrentRuns,
      // Harness-scoped Settings defaults are read at run start; GG_DEFAULTS are the fallback.
      ownerDefaults: (ownerId) => readOwnerDefaults(settingsRepo, ownerId),
      ownerTools: (ownerId) => readOwnerTools(settingsRepo, ownerId),
    };
    const manager = new RunManager(ports, settings);
    const polls = new PollTriggers({
      probes: ports.probes,
      scripts: ports.scripts,
      manager,
      hasDedupe: (loopId, nodeId, key) => runs.hasTriggerDedupe(loopId, nodeId, key),
      findSeen: (loopId, nodeId, keys) => runs.findTriggerDedupeKeys(loopId, nodeId, keys),
      clock,
      logger,
      scriptCwd: config.dataDir,
      tickMs: config.timerPollMs,
    });
    const triggers = new TriggerService({
      loops,
      runs,
      schedules,
      endpoints,
      inbound,
      manager,
      eventAdmission: ports.admission.events,
      cron,
      secretsFor,
      clock,
      ids,
      logger,
      webhookRateLimit: config.hookRateLimitPerMinute,
      polls,
    });

    const prepareShutdown = (): void => {
      voice.stop();
      speech.stop();
      void stopOllama().catch(() => logger.warn({}, 'Ollama discovery could not stop cleanly'));
      void historyCleanup.stop();
      admissionClosed = true;
      manager.closeIndependentAdmission();
      cron.stop();
      polls.stop();
      triggers.stop();
    };
    const paths = launchPaths(config);
    // The marker lives in the configured data directory, which this container already holds.
    const recordIntentionalStop = createStopRecorder(config.dataDir, launchIdentity(config, paths));
    const shutdown = new ShutdownController(
      manager,
      config.shutdownGraceMs,
      prepareShutdown,
      logger,
    );
    let starting: Promise<void> | undefined;
    let stopping: Promise<void> | undefined;
    let disposing: Promise<void> | undefined;
    const dispose = (): Promise<void> => {
      disposing ??= (async () => {
        clearInterval(audioTimer);
        await audioCleaning?.catch(() => undefined);
        await chatAudio.close();
        await voice.close();
        await speech.close();
        await stopOllama();
        await historyCleanup.stop();
        cron.stop();
        polls.stop();
        triggers.stop();
        timers.stop();
        manager.stop();
        await manager.waitForWebhookRecovery();
        await manager.waitForIdle();
        try {
          handle.close();
        } finally {
          try {
            await databaseLock?.release();
          } finally {
            await lock.release();
          }
          shutdown.stopped();
        }
      })();
      return disposing;
    };
    const stop = (): Promise<void> => {
      stopping ??= (async () => {
        // Direct callers may stop during migration or recovery. Keep ownership until startup
        // finishes, then shut down; otherwise a new owner could recover while this one starts.
        if (starting && !disposing) prepareShutdown();
        await starting?.catch(() => undefined);
        if (starting && !disposing) await shutdown.drain();
        await dispose();
      })();
      return stopping;
    };

    const finalizeResources = (): Promise<void> => {
      stopping ??= (async () => {
        // Resource closure also serializes with startup; it never releases a migrating store.
        await starting?.catch(() => undefined);
        await dispose();
      })();
      return stopping;
    };

    return {
      ollama,
      chatAudio,
      voice,
      speech,
      historyCleanup,
      templates,
      config,
      handle,
      ports,
      settings,
      manager,
      timers,
      cron,
      triggers,
      polls,
      masterKey,
      classifierRegistry,
      repos: {
        deletionEligibility: new SqliteDeletionEligibility(db),
        runs,
        loops,
        sessions,
        events,
        settings: settingsRepo,
        apiKeys,
        chat,
        catalog,
        classifiers,
        schedules,
        endpoints,
        inbound,
        secretsFor,
      },
      async onSecretChanged(ownerId, name) {
        for (const hook of secretHooks) await hook(ownerId, name);
      },
      onClassifierChanged(ownerId, id) {
        classifierRegistry.invalidate(ownerId, id);
        return Promise.resolve();
      },
      start() {
        if (stopping) return Promise.reject(new Error('container has been stopped'));
        starting ??= (async () => {
          try {
            await handle
              .migrate({
                skipDefinitionValidation: preflightProtected && startupReadiness === 'current',
              })
              .catch(refuseStore);
            await classifiers.seedBuiltin(LOCAL_OWNER, BUILTIN_CLASSIFIER);
            if (config.jevApiKey && (await ownerSecrets.resolve(JEV_SECRET)) === undefined) {
              await ownerSecrets.set(JEV_SECRET, config.jevApiKey.value);
              logger.info({}, `seeded jev-api-key from ${config.jevApiKey.source}`);
            }
            await catalog.seed();
            await chat.ensureGateway(
              LOCAL_OWNER,
              createSystemChatDefinition({
                name: 'Gateway chat',
                harness: selectSystemChatHarness({
                  ownerDefaults: await readOwnerDefaults(settingsRepo, LOCAL_OWNER),
                  processDefaults: config.defaults,
                }),
              }),
            );
            await chat.recoverAudioReservations();
            await cleanupAudio(true);
            if (!admissionClosed) ollama.start();
            if (overrides.startTimers !== false) {
              audioTimer = setInterval(() => {
                void cleanupAudio().catch(() =>
                  logger.warn({}, 'chat audio cleanup could not finish'),
                );
              }, 60_000);
              audioTimer.unref();
            }
            await manager.start();
            await historyCleanup.start(overrides.startTimers !== false);
            if (!admissionClosed) {
              triggers.start();
              await triggers.armAll();
            }
            if (overrides.startTimers !== false) {
              timers.start();
              if (!admissionClosed) await cron.start();
              if (!admissionClosed) polls.start();
              else cron.stop();
            }
          } catch (error) {
            await dispose();
            throw error;
          }
        })();
        return starting;
      },
      dispose: finalizeResources,
      prepareShutdown,
      shutdown,
      launchPaths: paths,
      recordIntentionalStop,
      requestShutdown: (action) => shutdown.request(action),
      waitForShutdown: () => shutdown.ready,
      stop,
    };
  } catch (error) {
    throw await settleFailedSetup(error, {
      lock,
      dataDir: config.dataDir,
      ...(databaseLock && databaseLockFile
        ? { databaseLock: { lease: databaseLock, file: databaseLockFile } }
        : {}),
      opened,
      readonlyClose,
    });
  }
}

/**
 * Cleanup after createContainer setup failed (#560). The original failure stays first. A SQLite
 * close that did not confirm may leave a connection open, so both acquired leases are then kept
 * and reported. Otherwise the database lease and then the directory lease are each released once,
 * even if the first release fails. With nothing to report, the original object is returned.
 */
async function settleFailedSetup(
  primary: unknown,
  setup: {
    lock: DataDirLock;
    dataDir: string;
    databaseLock?: { lease: DataDirLock; file: string };
    opened: DatabaseHandle | undefined;
    readonlyClose: { failure: unknown; primary: boolean } | undefined;
  },
): Promise<unknown> {
  const cleanup: StartupCleanupFailure[] = [];
  const retained: RetainedOwnership[] = [];
  let closed = true;
  if (setup.readonlyClose) {
    closed = false;
    if (!setup.readonlyClose.primary)
      cleanup.push(cleanupStep('readonly-database-close', setup.readonlyClose.failure));
  }
  if (setup.opened) {
    try {
      setup.opened.close();
    } catch (error) {
      closed = false;
      cleanup.push(cleanupStep('database-close', error));
    }
  }
  const { databaseLock } = setup;
  const directoryLease: RetainedOwnership = { resource: 'directory-lease', path: setup.dataDir };
  if (!closed) {
    // Never release ownership while an unconfirmed connection may still be open.
    if (databaseLock) retained.push({ resource: 'database-lease', path: databaseLock.file });
    retained.push(directoryLease);
    return withStartupCleanup(primary, cleanup, retained);
  }
  if (databaseLock)
    await databaseLock.lease.release().catch((error: unknown) => {
      cleanup.push(cleanupStep('database-lease-release', error));
      retained.push({ resource: 'database-lease', path: databaseLock.file });
    });
  await setup.lock.release().catch((error: unknown) => {
    cleanup.push(cleanupStep('directory-lease-release', error));
    retained.push(directoryLease);
  });
  return withStartupCleanup(primary, cleanup, retained);
}

function validateProcessDefaults(
  defaults: HarnessDefaults,
  catalog: typeof DEFAULT_MODEL_CATALOG,
): void {
  const [firstIssue, ...moreIssues] = validateHarnessDefaults({
    loopDefaults: { byHarness: {} },
    ownerDefaults: { byHarness: {} },
    processDefaults: defaults,
    catalog,
  });
  if (firstIssue) throw new ProcessDefaultsRefusedError([firstIssue, ...moreIssues], defaults);
}
