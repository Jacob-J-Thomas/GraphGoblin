import { z } from 'zod';
import { InferenceContextSchema } from './harness.js';
import { ExecutionLimitsSchema } from './loop.js';
import {
  JsonSchemaSchema,
  JsonValueSchema,
  HarnessIdSchema,
  SlugSchema,
  TimestampSchema,
  UlidSchema,
  EffortSchema,
} from './common.js';
import { ClassifierBindingSchema, ClassifierModelIdSchema } from './classifiers.js';
import { HarnessDefaultsSchema } from './evaluation.js';
import { OutcomeSchema, WaitKindSchema } from './nodes.js';
import { WebhookDeliverySchema } from './delivery.js';
import { DeletionApprovalSchema } from './deletion.js';
import {
  GatewayMcpServerSchema,
  MAX_MCP_SERVERS,
  McpServerIdSchema,
  ToolsByHarnessSchema,
  TurnToolEvidenceSchema,
} from './tools.js';

/**
 * The tool access a run pins at admission (ADR-0096): the owner's configured availability per
 * harness, and the gateway servers the run's steps select across its subloop graph. `mcpServers`
 * names those servers; `servers` holds their pinned definitions, kept in storage for the engine
 * and never returned by a run API (`publicRunPin`). A run admitted before tool access existed pins
 * the empty default.
 */
const RunToolPinObject = z.strictObject({
  byHarness: ToolsByHarnessSchema.prefault({}),
  mcpServers: z.array(McpServerIdSchema).max(MAX_MCP_SERVERS).default([]),
  servers: z.array(GatewayMcpServerSchema).max(MAX_MCP_SERVERS).optional(),
});
/** A stored pin whose ids disagree with its definitions is damaged and fails here, not later. */
export const RunToolPinSchema = RunToolPinObject.superRefine((pin, context) => {
  if (
    pin.servers &&
    (pin.servers.length !== pin.mcpServers.length ||
      pin.servers.some((server, index) => server.id !== pin.mcpServers[index]))
  )
    context.addIssue({
      code: 'custom',
      path: ['mcpServers'],
      message: 'mcpServers must name exactly the pinned servers, in their order',
    });
});
export type RunToolPin = z.infer<typeof RunToolPinSchema>;
/** The tool pin as run APIs and the event log carry it: configured access and server ids only. */
export const PublicRunToolPinSchema = RunToolPinObject.omit({ servers: true });
export type PublicRunToolPin = z.infer<typeof PublicRunToolPinSchema>;

export const RunStatusSchema = z.enum([
  'queued',
  'running',
  'waiting',
  'paused',
  'succeeded',
  'failed',
  'cancelled',
  'exhausted',
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = [
  'succeeded',
  'failed',
  'cancelled',
  'exhausted',
];

/**
 * Typed reasons a run can fail. See the resiliency model in docs/05-execution-engine.md.
 * Every code except INTERNAL_ERROR is an "unavoidable" condition; INTERNAL_ERROR is a bug.
 */
export const RunErrorCodeSchema = z.enum([
  'HARNESS_NOT_INSTALLED',
  'HARNESS_NOT_AUTHENTICATED',
  'HARNESS_QUOTA_EXHAUSTED',
  'HARNESS_TURN_FAILED',
  'HARNESS_TRANSPORT_FAILED',
  'HARNESS_OUTPUT_LIMIT',
  'RUN_DEADLINE_EXCEEDED',
  'STRUCTURED_COMPLETION_TIMEOUT',
  'RUN_INTERRUPTED_BY_STOP',
  'SCRIPT_TERMINATION_UNCONFIRMED',
  'HARNESS_DELIVERY_UNCERTAIN',
  'HARNESS_SESSION_MISSING',
  'HARNESS_TERMINATION_UNCONFIRMED',
  'WORKING_DIRECTORY_MISSING',
  'SCRIPT_EXIT_CODE',
  'SCRIPT_START_FAILED',
  'SCRIPT_OUTCOME_UNCERTAIN',
  'SCRIPT_TIMEOUT',
  'INFERENCE_TIMEOUT',
  'INFERENCE_CONTEXT_LIMIT',
  'INFERENCE_CONTEXT_UNSUPPORTED',
  'OUTPUT_SCHEMA_MISMATCH',
  'ARTIFACT_WRITE_FAILED',
  'SUBLOOP_DEPTH_EXCEEDED',
  'SUBLOOP_NOT_FOUND',
  // A stored definition the current contract refuses (an exit that publishes an Event, ADR-0044).
  'LOOP_UPGRADE_REQUIRED',
  // Factual historical failures retain their original cause during the offline cutover.
  'DECISION_NO_ROUTE',
  'EVALUATION_UNAVAILABLE',
  'EVALUATION_PROVIDER_FAILED',
  'EVALUATION_INVALID_CONFIGURATION',
  'EVALUATION_INVALID_RESPONSE',
  'EVALUATION_RESULT_REJECTED',
  'EVALUATION_EXPRESSION_FAILED',
  'DECIDER_UNAVAILABLE',
  'SECRET_MISSING',
  'TEMPLATE_ERROR',
  'TEMPLATE_PREREQUISITE_UNAVAILABLE',
  'TEMPLATE_ISOLATION_UNAVAILABLE',
  'TEMPLATE_REPORT_UNAVAILABLE',
  'TEMPLATE_AUTHORITY_REFUSED',
  'TEMPLATE_BINDING_CHANGED',
  'EXPRESSION_ERROR',
  'MUTATION_ERROR',
  'WAIT_TIMEOUT',
  'HEARTBEAT_EXHAUSTED',
  'HTTP_PROBE_BODY_OVERFLOW',
  'RETURN_DELIVERY_FAILED',
  'MAX_NODE_VISITS',
  'EVENT_INVALID',
  'INTERNAL_ERROR',
]);
export type RunErrorCode = z.infer<typeof RunErrorCodeSchema>;

export const ScriptExecutionStateSchema = z.enum([
  'definitely-not-started',
  'outcome-uncertain',
  'completed',
]);
export type ScriptExecutionState = z.infer<typeof ScriptExecutionStateSchema>;

/** The logical visit survives retries; each dispatched process has a fresh dispatch identity. */
export const ScriptFailureSchema = z.strictObject({
  visitId: z.string().min(1).max(128),
  dispatchId: UlidSchema.optional(),
  state: ScriptExecutionStateSchema,
  exitCode: z.number().int().optional(),
});

export const PromptSubmissionSchema = z.enum([
  'definitely-not-submitted',
  'delivery-uncertain',
  'session-missing',
]);
export type PromptSubmission = z.infer<typeof PromptSubmissionSchema>;
/** Current turn evidence, including positively observed submission before an outcome is known. */
export const TurnSubmissionSchema = z.enum([...PromptSubmissionSchema.options, 'submitted']);
export type TurnSubmission = z.infer<typeof TurnSubmissionSchema>;
/**
 * What one inference turn is bound to besides its prompt, recorded with the turn so a retry,
 * continuation or repair reuses it exactly: the fallback entry it runs on (absent for the step's
 * own harness), the rendered instructions, and the tool selection the run pinned.
 */
export const TurnBindingShape = {
  fallbackIndex: z.number().int().min(0).max(2).optional(),
  instructions: z.string().optional(),
  tools: TurnToolEvidenceSchema.optional(),
};

/**
 * Why a step moved to its next fallback harness: the provider refused the turn for quota, sign-in
 * or installation, or was not ready (an incompatible CLI, an unavailable model), and the turn showed
 * no tool, command or file item.
 */
export const FallbackReasonSchema = z.enum([
  'HARNESS_QUOTA_EXHAUSTED',
  'HARNESS_NOT_AUTHENTICATED',
  'HARNESS_NOT_INSTALLED',
  'HARNESS_CLI_INCOMPATIBLE',
  'HARNESS_MODEL_UNAVAILABLE',
  'MODEL_UNAVAILABLE',
]);
export type FallbackReason = z.infer<typeof FallbackReasonSchema>;

export const PromptProvenanceSchema = z.strictObject({
  visitId: z.string().min(1).max(64),
  turnId: UlidSchema,
  submission: PromptSubmissionSchema,
  promptKind: z.enum(['authored', 'repair', 'continuation']),
  sessionId: z.string().min(1).max(256).optional(),
  /** Exact uninvoked intent when its separate log append could not be reconciled. */
  retry: z
    .strictObject({
      harness: HarnessIdSchema,
      prompt: z.string(),
      context: InferenceContextSchema.optional(),
      resumeSessionId: z.string().min(1).max(256).optional(),
      ...TurnBindingShape,
    })
    .optional(),
});
export type PromptProvenance = z.infer<typeof PromptProvenanceSchema>;

/** A missing conversation's identity and the exact selection that must be retained. */
export const MissingSessionSchema = z.strictObject({
  visitId: z.string().min(1).max(64),
  harness: HarnessIdSchema,
  sessionId: z.string().min(1).max(256).optional(),
  origin: z.enum(['resume-previous', 'resume-named', 'resume-own', 'current-visit']),
  model: z.string().min(1),
  effort: EffortSchema,
  /** The fallback entry whose conversation is missing; absent for the step's own harness. */
  fallbackIndex: z.number().int().min(0).max(2).optional(),
});
export type MissingSession = z.infer<typeof MissingSessionSchema>;

export const FreshSessionChoiceSchema = MissingSessionSchema.extend({
  nodeId: SlugSchema,
  failureSeq: z.number().int().positive(),
  priorContextCarried: z.literal(false),
  /** Original authored task, when this visit had already recorded one. */
  prompt: z.string().optional(),
});

export const RunFailureSchema = z.strictObject({
  code: RunErrorCodeSchema,
  message: z.string().max(10_000),
  nodeId: SlugSchema.optional(),
  resumable: z.boolean(),
  details: JsonValueSchema.optional(),
  script: ScriptFailureSchema.optional(),
  inference: PromptProvenanceSchema.optional(),
  missingSession: MissingSessionSchema.optional(),
});
export type RunFailure = z.infer<typeof RunFailureSchema>;

/** Why a run is parked and what wakes it. */
export const WaitSpecSchema = z.strictObject({
  /** Opaque identity of this recorded park. Return it with input and signals. */
  waitId: z.string().min(1).max(64),
  nodeId: SlugSchema,
  kind: WaitKindSchema,
  until: TimestampSchema.optional(),
  prompt: z.string().max(10_000).optional(),
  inputSchema: JsonSchemaSchema.optional(),
  signalName: SlugSchema.optional(),
  childRunId: UlidSchema.optional(),
  beat: z.number().int().nonnegative().optional(),
  /** When a wait with a timeout times out; `until` is its own deadline (a timer or next beat). */
  timeoutAt: TimestampSchema.optional(),
  /**
   * The `node.started` sequence that produced this park, used to bound event reads.
   * `waitId` is the identity returned by callers and carried in timer keys.
   */
  startedSeq: z.number().int().positive(),
});
export type WaitSpec = z.infer<typeof WaitSpecSchema>;

/**
 * The model and effort defaults a run inherits below its own loop's defaults, resolved when the
 * run is created and kept for its whole life (ADR-0041): later Settings or `GG_DEFAULTS` changes
 * reach new runs only. A subloop child inherits its parent's; a replay fork keeps its source's.
 */
export const PinnedDefaultsSchema = z.strictObject({
  /** The owner's Settings defaults when the run was created. */
  owner: HarnessDefaultsSchema,
  /** The process defaults (`GG_DEFAULTS`) when the run was created. */
  process: HarnessDefaultsSchema,
});
export type PinnedDefaults = z.infer<typeof PinnedDefaultsSchema>;

/**
 * What a run's `versionId` pins: an immutable definition record (ADR-0041). A published start pins
 * that published version; a draft start pins a snapshot of the draft frozen when the run was
 * created, so later draft edits never reach it.
 */
export const RunPinSchema = z.strictObject({
  /** `published`: a published loop version. `draft`: the snapshot of the draft taken at start. */
  source: z.enum(['published', 'draft']),
  /** The loop version number: the published number, or the draft's number when it was frozen. */
  version: z.number().int().positive(),
  /** The loop name in the pinned definition; renaming the loop later does not change it. */
  name: z.string().min(1).max(120),
  /** Readable label: `<name> v<version>`, or `<name> draft v<version>` for a draft snapshot. */
  label: z.string().min(1).max(160),
  defaults: PinnedDefaultsSchema,
  limits: ExecutionLimitsSchema,
  /**
   * The execution binding of every classifier the pinned definition references, by catalog id,
   * taken at start (a child inherits its parent's for the ids they share). A classifier missing at
   * start has no binding, and its decision fails without consulting the current catalog.
   */
  classifiers: z.record(ClassifierModelIdSchema, ClassifierBindingSchema),
  /**
   * The tool access pinned when the run was created (`RunToolPinSchema`), so a later Settings
   * change never reaches a running, resumed or retried turn. A child inherits its parent's; a
   * replay fork keeps its source's.
   */
  tools: RunToolPinSchema.prefault({}),
});
export type RunPin = z.infer<typeof RunPinSchema>;

/** A run pin as run APIs and the `run.queued` event carry it: no server definitions. */
export const PublicRunPinSchema = RunPinSchema.extend({
  tools: PublicRunToolPinSchema.prefault({}),
});
export type PublicRunPin = z.infer<typeof PublicRunPinSchema>;

/** Strip the pinned server definitions, which never leave storage. */
export function publicRunPin(pin: RunPin): PublicRunPin {
  const { servers: _servers, ...tools } = pin.tools;
  return { ...pin, tools };
}

export const RunRecordSchema = z.strictObject({
  id: UlidSchema,
  ownerId: z.string().min(1).max(128),
  loopId: UlidSchema,
  /**
   * The immutable definition record the run executes for its whole life: a published version, or
   * the draft snapshot taken when the run was created (ADR-0041). `pinned` describes it.
   */
  versionId: UlidSchema,
  pinned: RunPinSchema,
  parentRunId: UlidSchema.optional(),
  invocationId: UlidSchema,
  status: RunStatusSchema,
  currentNodeId: SlugSchema.optional(),
  iteration: z.number().int().positive(),
  waiting: WaitSpecSchema.optional(),
  cancelRequestedAt: TimestampSchema.optional(),
  pausedAt: TimestampSchema.optional(),
  failure: RunFailureSchema.optional(),
  outcome: OutcomeSchema.optional(),
  result: JsonValueSchema.optional(),
  /** Webhook delivery is independent of execution status; absent when no webhook is queued. */
  deliveries: z.array(WebhookDeliverySchema).optional(),
  /** Explicit, revocable approval for this history only; absent means retain. */
  deletionApproval: DeletionApprovalSchema.optional(),
  createdAt: TimestampSchema,
  startedAt: TimestampSchema.optional(),
  finishedAt: TimestampSchema.optional(),
  /** Existing durable finalization marker: absent until returns and terminal cleanup finish.
   * A failed delivery is final too; inspect deliveries and return.failed for its outcome.
   * Exposing the existing marker avoids a second stored completion state (ADR-0057).
   */
  finalizedAt: TimestampSchema.optional(),
  lastEventSeq: z.number().int().nonnegative(),
});
export type RunRecord = z.infer<typeof RunRecordSchema>;

/** A run record as run APIs return it: its pin carries no server definitions. */
export const PublicRunRecordSchema = RunRecordSchema.extend({ pinned: PublicRunPinSchema });
export type PublicRunRecord = z.infer<typeof PublicRunRecordSchema>;

/** The run record every run API returns. */
export function publicRun(run: RunRecord): PublicRunRecord {
  return { ...run, pinned: publicRunPin(run.pinned) };
}

/** Present-tense recovery decisions; computed on reads, never stored in the run row. */
export const RecoveryRefusalCodeSchema = z.enum([
  'RUN_ACTIVE',
  'RUN_FINISHED',
  'RUN_CANCELLED',
  'FAILURE_NOT_RESUMABLE',
  'SCRIPT_CONSENT_REQUIRED',
  'SESSION_RECOVERY_REQUIRED',
  'PARENT_RECOVERY_REQUIRED',
  'REPLAY_NODE_NOT_REACHED',
  'DEFINITION_UNAVAILABLE',
  'STATE_UNAVAILABLE',
  'RECOVERY_STALE',
  'SHUTTING_DOWN',
]);
export type RecoveryRefusalCode = z.infer<typeof RecoveryRefusalCodeSchema>;
export const RecoveryActionSchema = z.discriminatedUnion('allowed', [
  z.strictObject({ allowed: z.literal(true) }),
  z.strictObject({
    allowed: z.literal(false),
    code: RecoveryRefusalCodeSchema,
    message: z.string(),
    parentRunId: UlidSchema.optional(),
    replayRunId: UlidSchema.optional(),
  }),
]);
export type RecoveryAction = z.infer<typeof RecoveryActionSchema>;
export const RecoveryCommandSchema = z.strictObject({
  observedSeq: z.number().int().nonnegative(),
  retryUncertainScript: z.literal(true).optional(),
});
export type RecoveryCommand = z.infer<typeof RecoveryCommandSchema>;
export const ReplayIntentSchema = z.strictObject({
  sourceRunId: UlidSchema,
  nodeId: SlugSchema,
  observedSeq: z.number().int().nonnegative(),
});
export type ReplayIntent = z.infer<typeof ReplayIntentSchema>;
export const RunRecoverySchema = z.strictObject({
  observedSeq: z.number().int().nonnegative(),
  resume: RecoveryActionSchema,
  replayDefault: RecoveryActionSchema,
  replay: z.array(
    z.strictObject({
      nodeId: SlugSchema,
      label: z.string(),
      action: RecoveryActionSchema,
      effects: z.array(
        z.strictObject({
          nodeId: SlugSchema,
          label: z.string(),
          kind: z.enum(['script', 'inference', 'subloop', 'delivery']),
        }),
      ),
    }),
  ),
  scriptConsent: z
    .strictObject({ failureSeq: z.number().int().positive(), nodeId: SlugSchema })
    .optional(),
  replayOf: z.strictObject({ runId: UlidSchema, nodeId: SlugSchema }).optional(),
});
export type RunRecovery = z.infer<typeof RunRecoverySchema>;
/** A run as `GET /runs/{id}` returns it: the public record plus its recovery options. */
export const RunSnapshotSchema = PublicRunRecordSchema.extend({ recovery: RunRecoverySchema });
export type RunSnapshot = z.infer<typeof RunSnapshotSchema>;
