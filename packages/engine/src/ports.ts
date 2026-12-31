import type { ReplayState, ThreadCheckpoint } from '@graphgoblin/domain';
import type { TriggerAdmissionPort } from './admission.js';
import type {
  PromptSubmission,
  ChoiceAnswer,
  ChoiceOption,
  ClassifierBinding,
  RouteDeclaration,
  ClassifierPrimitive,
  ScoreAnswer,
  HarnessDefaults,
  HarnessPreflight as ContractHarnessPreflight,
  ModelCatalogEntry,
  ContextThread,
  Effort,
  HarnessId,
  HarnessOptions,
  GatewayMcpServer,
  OwnerToolSettings,
  JsonSchema,
  ReportedMcpServer,
  ToolConfigured,
  SystemChatBinding,
  JsonValue,
  LoopVersionRecord,
  ProgressItemStatus,
  RunEvent,
  RunRecord,
  RunStatus,
  ScriptExecutionState,
  Usage,
  WorkingDirectorySpec,
  WebhookAttemptResult,
} from '@graphgoblin/contracts';

/**
 * Ports the engine depends on. Adapters implement them; `@graphgoblin/engine/testing` ships
 * in-memory fakes for every one so the engine can be tested without I/O.
 * See docs/02-architecture.md and docs/05-execution-engine.md.
 */

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

/** A run event before the store assigns `runId`, `seq`, and `ts`. */
export type EventDraft = DistributiveOmit<RunEvent, 'runId' | 'seq' | 'ts'>;

export interface ClockPort {
  now(): Date;
}

export interface IdPort {
  /** A new ULID. */
  next(): string;
}

export interface Logger {
  debug(obj: Record<string, unknown>, msg: string): void;
  info(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
}

/** Indexed recovery evidence. At most three event payloads, plus definition-bounded identities. */
export interface RecoveryFacts {
  observedSeq: number;
  lifecycle: RunEvent | undefined;
  failed: Extract<RunEvent, { type: 'run.failed' }> | undefined;
  resumed: Extract<RunEvent, { type: 'run.resumed' }> | undefined;
  reachedNodeIds: string[];
}

export interface EventStorePort {
  /** Independent of history length: indexed latest markers and one existence seek per node. */
  recoveryFacts(runId: string, nodeIds: readonly string[]): Promise<RecoveryFacts>;
  /**
   * Append in order, atomically, assigning strictly increasing `seq` per run. Returns the stored
   * events. With `expectedLastSeq`, the append happens only if the run's last `seq` is exactly
   * that (0 for an empty log); otherwise nothing is written and `AppendConflictError` is thrown.
   * Implementations must validate every complete event against RunEventSchema before persisting
   * any part of the batch. Invalid generated records throw RunFailureError(EVENT_INVALID).
   * `requireRun` checks run existence in the same transaction; a deleted run returns no events.
   */
  append(
    runId: string,
    drafts: readonly EventDraft[],
    options?: { expectedLastSeq?: number; requireRun?: boolean },
  ): Promise<RunEvent[]>;
  /** Events after `afterSeq` (default 0), oldest first, at most `limit` of them when given. */
  read(runId: string, afterSeq?: number, limit?: number): Promise<RunEvent[]>;
  subscribe(runId: string, listener: (event: RunEvent) => void): () => void;
}

/** Field-level changes to a run record; `undefined` clears a field. */
export type RunRecordChanges = {
  [K in Exclude<keyof RunRecord, 'deliveries' | 'finalizedAt' | 'deletionApproval'>]?:
    RunRecord[K] | undefined;
};

export interface RunRepository {
  create(run: RunRecord, initialThread: ContextThread): Promise<void>;
  get(runId: string): Promise<RunRecord | undefined>;
  update(runId: string, changes: RunRecordChanges): Promise<RunRecord>;
  /**
   * Compare-and-set: apply `changes` only if the run's status is one of `from`.
   * Optional guards require the exact recorded wait and/or durable event tail, atomically with
   * the status. The observation guard prevents recovery from claiming past a new failure.
   * Returns the updated record, or undefined when either precondition did not match. Lifecycle
   * transitions go through this so delayed acknowledgements cannot clobber a later wait.
   */
  transition(
    runId: string,
    from: readonly RunStatus[],
    changes: RunRecordChanges,
    guard?: { waitId?: string; observedSeq?: number },
  ): Promise<RunRecord | undefined>;
  /**
   * Record a cancel request once: set `cancelRequestedAt` only when it is unset and the status is
   * one of `from`, atomically. Returns the updated record, or undefined when another request got
   * there first or the status did not match, so concurrent cancels append one audit event.
   */
  claimCancel(
    runId: string,
    from: readonly RunStatus[],
    at: string,
  ): Promise<RunRecord | undefined>;
  /** Raw identities for per-run recovery; must not decode run JSON while enumerating. */
  listRecoveryCandidates(): Promise<{ id: string; terminal: boolean }[]>;
  /** Active-use checks need only references; damaged run JSON must not block unrelated loops. */
  listRunReferences(
    statuses: readonly RunStatus[],
  ): Promise<Pick<RunRecord, 'id' | 'loopId' | 'versionId'>[]>;
  /**
   * Record that everything after the run's terminal status is done: timers dropped, children
   * cancelled, returns delivered, parent woken. Until then recovery enumerates the terminal run.
   */
  markFinalized(runId: string): Promise<void>;
  /** Forget a finalization: the run is leaving its terminal status (a resume of a failure). */
  clearFinalized(runId: string): Promise<void>;
  listChildren(parentRunId: string): Promise<RunRecord[]>;
  getInitialThread(runId: string): Promise<ContextThread | undefined>;
  getThread(runId: string): Promise<ContextThread | undefined>;
  /** Save the thread and replay state after `seq` together, after that event is durable. */
  saveThread(
    runId: string,
    thread: ContextThread,
    seq: number,
    replayState: ReplayState,
  ): Promise<void>;
  /**
   * A snapshot and sequence; absent replay state means its prefix must still be read. With
   * `atOrBefore`, a checkpoint after that sequence is not decoded and reads as absent, so damage
   * to it never blocks an earlier historical read (D-016).
   */
  getThreadCheckpoint(runId: string, atOrBefore?: number): Promise<ThreadCheckpoint | undefined>;
}

export interface LoopRepository {
  getSystemChatBinding(loopId: string): Promise<SystemChatBinding | undefined>;
  getVersion(versionId: string): Promise<LoopVersionRecord | undefined>;
  getLatestPublished(loopId: string): Promise<LoopVersionRecord | undefined>;
  getPublished(loopId: string, version: number): Promise<LoopVersionRecord | undefined>;
}

export interface HarnessSessionRecord {
  runId: string;
  nodeId: string;
  attempt: number;
  harness: HarnessId;
  sessionId?: string;
  status: 'starting' | 'active' | 'finished' | 'failed';
  model?: string;
  effort?: Effort;
  /** For `resume-named` sessions: `${loopId}:${key}`. */
  scopeKey?: string;
  updatedAt: string;
}

export interface HarnessSessionRepository {
  upsert(row: HarnessSessionRecord): Promise<void>;
  forNode(runId: string, nodeId: string): Promise<HarnessSessionRecord | undefined>;
  /** Exact row for the last durably completed visit, whose final attempt comes from its log.
   * Attempts restart on each visit: the highest attempt can belong to an older visit.
   * Harness is part of selection even though the current immutable node pins its harness.
   */
  forNodeAttempt(
    runId: string,
    nodeId: string,
    attempt: number,
    harness: HarnessId,
  ): Promise<HarnessSessionRecord | undefined>;
  latestWithSession(runId: string, harness: HarnessId): Promise<HarnessSessionRecord | undefined>;
  byScopeKey(scopeKey: string, harness: HarnessId): Promise<HarnessSessionRecord | undefined>;
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

export type HarnessItemType =
  'message' | 'reasoning' | 'command' | 'file-change' | 'tool-call' | 'search' | 'error' | 'other';

export interface HarnessItem {
  id: string;
  type: HarnessItemType;
  summary: string;
  /** Bounded, one-line command text for safe progress display. */
  commandPreview?: string;
  /** Process exit code when the harness reports one. */
  exitCode?: number;
  /** Allowlisted harness item state when the SDK reports one. */
  status?: ProgressItemStatus;
  /**
   * The adapter asserts the item performs no action: its own launch or policy evidence, or the
   * carrier of the structured answer. Only an inert item is exempt from the fallback guard, which
   * otherwise treats every item but a message, reasoning or error as a possible effect.
   */
  inert?: true;
  detail?: JsonValue;
}

export type HarnessEvent =
  | { type: 'session'; sessionId: string; mode: 'fresh' | 'resumed' }
  /**
   * The MCP servers the provider reported for this turn, in its own names and status words, when
   * the harness reports them. The engine joins them with the selection it pinned into the turn's
   * `TurnToolEvidence`; an adapter never echoes the selection back.
   */
  | { type: 'tools'; reported: ReportedMcpServer[] }
  | { type: 'item'; item: HarnessItem }
  | { type: 'usage'; usage: Usage }
  | { type: 'turn-complete' }
  | {
      type: 'submitted';
      marker:
        | 'claude.assistant'
        | 'claude.result'
        | 'codex.turn.started'
        | 'ollama.response'
        | 'fake.accepted';
    }
  | {
      type: 'error';
      code: string;
      message: string;
      retriable: boolean;
      submission: PromptSubmission;
    };

export interface HarnessTurnRequest {
  prompt: string;
  outputSchema?: JsonSchema;
}

/**
 * The tool access one turn runs with, resolved by the engine from owner Settings, the loop and the
 * step, and pinned for the run at admission (ADR-0096). `mcpServers` carries the pinned gateway
 * definitions of the selected servers, never ids for the adapter to look up. Ollama turns always
 * receive `isolated` with no servers.
 */
export interface ResolvedToolAccess {
  configured: ToolConfigured;
  mcpServers: readonly GatewayMcpServer[];
}

export interface HarnessStartRequest {
  workingDirectory: string;
  model?: string;
  effort?: Effort;
  options: HarnessOptions;
  /** Required: resolved and pinned by the engine. An adapter refuses what it cannot apply. */
  tools: ResolvedToolAccess;
  /** The step's harness-neutral instructions, already rendered; absent when the step has none. */
  instructions?: string;
  turn: HarnessTurnRequest;
}

export interface HarnessResult {
  finalText: string;
  structured?: unknown;
  usage: Usage;
  items: HarnessItem[];
}

export interface HarnessSession {
  sessionId: Promise<string>;
  events: AsyncIterable<HarnessEvent>;
  result: Promise<HarnessResult>;
  cancel(): Promise<void>;
}

export type HarnessPreflight = ContractHarnessPreflight;

export interface HarnessPort {
  readonly id: HarnessId;
  preflight(): Promise<HarnessPreflight>;
  /** Optional model-specific admission. Checks complete rendered prompts without inference. */
  contextWindow?(
    request: HarnessStartRequest,
    signal: AbortSignal,
  ): Promise<{
    contextTokens: number;
    outputReserveTokens: number;
    profile: string;
    fits(prompt: string): boolean;
  }>;
  start(request: HarnessStartRequest, signal: AbortSignal): HarnessSession;
  /**
   * Continue an existing session. The request carries the node's full session settings (model,
   * effort, harness options, working directory), the same as `start`, so a resumed turn never
   * falls back to harness or machine defaults.
   */
  resume(sessionId: string, request: HarnessStartRequest, signal: AbortSignal): HarnessSession;
}

// ---------------------------------------------------------------------------
// Decisions and structured completions
// ---------------------------------------------------------------------------

export interface ChoiceRequest {
  question: string;
  options: ChoiceOption[];
  context: JsonValue;
  model?: string;
  effort?: Effort;
}

export type ChoiceResult = ChoiceAnswer;

export interface ModelCatalogPort {
  list(): Promise<ModelCatalogEntry[]>;
}

export interface PrimitiveRequest {
  question: string;
  context: JsonValue;
  model?: string;
  effort?: Effort;
}

export interface NoulRequest extends PrimitiveRequest {
  criteria: { true: string; false: string };
}
export interface ClassifierNoulResult {
  type: 'noul';
  trueProbability: number;
}
export interface LlmRouteRequest {
  instructions: string;
  routes: RouteDeclaration[];
  context: JsonValue;
  model: string;
  effort: Effort;
  /** The tool access the judgment runs with; required, and the engine always sends `TOOL_FREE`. */
  tools: ResolvedToolAccess;
}
export interface LlmRouteResult {
  route: string;
  confidence: number;
  reasoning: string;
}
export interface ScoreRequest extends PrimitiveRequest {
  anchors: string[];
}
export type ScoreResult = ScoreAnswer;

export interface DeciderPort {
  readonly id: 'codex';
  available(): boolean;
  route(request: LlmRouteRequest, signal: AbortSignal): Promise<LlmRouteResult>;
}

/** Primitive-specific provider snapshot; an in-flight request retains its resolved configuration. */
export interface ClassifierPort {
  choose(request: ChoiceRequest, signal: AbortSignal): Promise<ChoiceResult>;
  classifyNoul(request: NoulRequest, signal: AbortSignal): Promise<ClassifierNoulResult>;
  score(request: ScoreRequest, signal: AbortSignal): Promise<ScoreResult>;
}

export type ClassifierUnavailableReason =
  | 'CLASSIFIER_MODEL_NOT_FOUND'
  | 'CLASSIFIER_PRIMITIVE_UNSUPPORTED'
  | 'CLASSIFIER_MODEL_DISABLED'
  | 'CLASSIFIER_SECRET_MISSING'
  | 'CLASSIFIER_SECRET_UNREADABLE';

export type ClassifierResolution =
  | {
      status: 'ready';
      classifier: ClassifierPort;
      provenance: { provider: string; classifierId: string; model: string };
    }
  | { status: 'unavailable'; reason: ClassifierUnavailableReason; message: string };

export interface ClassifierRegistryPort {
  /**
   * The execution binding a new run pins for the catalog entry `modelId` (ADR-0041), or undefined
   * when the owner has no such entry.
   */
  bind(ownerId: string, modelId: string): Promise<ClassifierBinding | undefined>;
  /**
   * A client for the binding a run pinned. Provider, model, endpoint, primitives and secret name
   * come from the binding; the entry's existence, its enabled switch and the secret's value are
   * checked now, so a removed or disabled classifier is unavailable and never substituted.
   */
  resolve(
    ownerId: string,
    modelId: string,
    primitive: ClassifierPrimitive,
    binding: ClassifierBinding,
  ): Promise<ClassifierResolution>;
}

/**
 * Structured judgments (LLM routes, output-transform and coerce repairs) are tool-free: they never
 * load configured plugins, apps, memories or hooks, which would add latency to every call and give
 * a classification step authority it does not need. The engine sends this with every such call.
 */
export const TOOL_FREE: ResolvedToolAccess = Object.freeze({
  configured: 'isolated',
  mcpServers: Object.freeze([]),
});

/** A single structured completion. Honour abort by cancelling provider work and cleaning resources.
 * The engine owns the deadline; adapters must not add a hidden completion cutoff.
 */
export interface StructuredPort {
  complete(
    request: {
      prompt: string;
      schema: JsonSchema;
      model?: string;
      effort?: Effort;
      workingDirectory?: string;
      /**
       * The tool access the completion runs with. Required, so no caller or adapter can fall back
       * to inheriting configured extensions; the engine always sends `TOOL_FREE`.
       */
      tools: ResolvedToolAccess;
      /** Harness-neutral system or developer instructions, already rendered. */
      instructions?: string;
    },
    signal: AbortSignal,
  ): Promise<{ value: unknown; usage?: Usage }>;
}

// ---------------------------------------------------------------------------
// Processes, workspace, timers, probes, delivery, artifacts, secrets
// ---------------------------------------------------------------------------

export interface ScriptRunRequest {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** False limits the process to the explicitly supplied environment. */
  inheritEnv?: boolean;
  stdin?: string;
  timeoutMs?: number;
  /** Opt-in raw-byte stdout bound; callers must check stdoutOverflow before parsing. */
  maxStdoutBytes?: number;
  maxStderrBytes?: number;
  signal: AbortSignal;
}

export interface ScriptRunResult {
  /** Proven start refusal, unknown disposition, or observed process termination. */
  state: ScriptExecutionState;
  /** Tree termination failed or close was not observed by the native cleanup deadline. */
  terminationUnconfirmed?: true;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  /** Captured raw bytes, before UTF-8 decoding; excludes synthetic spawn diagnostics. */
  stdoutBytes: number;
  stderrBytes: number;
  timedOut: boolean;
  /** True when the stream exceeded its raw-byte capture cap, including the default cap. */
  stdoutOverflow: boolean;
  stderrOverflow: boolean;
}

export interface ScriptPort {
  run(request: ScriptRunRequest): Promise<ScriptRunResult>;
}

export interface WorkspacePort {
  /** Resolve and ensure a run's working directory. */
  resolve(
    spec: Exclude<WorkingDirectorySpec, { kind: 'template' }>,
    runId: string,
  ): Promise<string>;
  /** Write a file; relative paths resolve against `dir`. Returns the absolute path. */
  writeFile(dir: string, path: string, content: string): Promise<string>;
}

export interface TimerPort {
  /** Arm or re-arm the run's timer named `key`: one timer per run and key (an upsert). */
  schedule(runId: string, key: string, at: Date): Promise<void>;
  cancel(runId: string, key?: string): Promise<void>;
  /**
   * Listeners may return a promise. Implementations await it and remove the fired timer only
   * afterwards, so delivery is at-least-once: a fire interrupted by a crash fires again after a
   * restart. Returning false defers acknowledgement (for example, an early delivery).
   * Listeners must therefore be idempotent.
   */
  onFire(
    listener: (runId: string, key: string) => void | boolean | Promise<void | boolean>,
  ): () => void;
}

/** Shared byte bound for HTTP probe bodies and items-mode script stdout (64 KiB). */
export const PROBE_MAX_BODY_BYTES = 65_536;

export interface ProbeRequest {
  method: 'GET' | 'POST' | 'HEAD';
  url: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs: number;
}

export interface ProbeResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  json?: unknown;
}

export interface HttpProbePort {
  /**
   * Accepts at most PROBE_MAX_BODY_BYTES (64 KiB) of decompressed body bytes.
   * Rejects overflow with ProbeBodyOverflowError before decoding or JSON parsing.
   * Body-less responses retain their representation-length metadata without a body read.
   */
  fetch(request: ProbeRequest, signal: AbortSignal): Promise<ProbeResponse>;
}

export interface ReturnDeliveryPort {
  webhook(
    url: string,
    payload: JsonValue,
    secret: string | undefined,
    deliveryId: string,
  ): Promise<WebhookAttemptResult>;
  log(runId: string, payload: JsonValue): void;
}

export interface ArtifactStorePort {
  /** Publish complete bytes, or throw ArtifactStoreError(ARTIFACT_WRITE_FAILED). */
  put(kind: string, content: string, runId: string): Promise<{ ref: string; bytes: number }>;
  /** Undefined means missing/invalid reference; corrupt bytes throw ArtifactStoreError(ARTIFACT_CORRUPT). */
  get(ref: string): Promise<string | undefined>;
}

export interface SecretsPort {
  resolve(name: string): Promise<string | undefined>;
}

export interface EngineSettings {
  /** Last-resort model and effort, below node, loop, and owner defaults. */
  defaults: HarnessDefaults;
  /**
   * The owner's default model and effort (Settings), read when a run starts or resumes. Either may
   * be absent; the configured defaults above then apply.
   */
  ownerDefaults?: (ownerId: string) => Promise<HarnessDefaults>;
  /**
   * The owner's Settings `tools` (configured availability and the declared MCP servers), read when
   * a top-level run starts and pinned for its whole life. Absent means none are declared.
   */
  ownerTools?: (ownerId: string) => Promise<OwnerToolSettings>;
  maxConcurrentRuns: number;
}

export interface EnginePorts {
  clock: ClockPort;
  ids: IdPort;
  logger: Logger;
  events: EventStorePort;
  runs: RunRepository;
  admission: TriggerAdmissionPort;
  loops: LoopRepository;
  sessions: HarnessSessionRepository;
  harnesses: Partial<Record<HarnessId, HarnessPort>>;
  deciders: DeciderPort[];
  classifiers: ClassifierRegistryPort;
  modelCatalog: ModelCatalogPort;
  structured?: StructuredPort;
  scripts: ScriptPort;
  workspace: WorkspacePort;
  timers: TimerPort;
  probes: HttpProbePort;
  delivery: ReturnDeliveryPort;
  artifacts: ArtifactStorePort;
  secrets: SecretsPort;
}
