import { z } from 'zod';
import { EventNameSchema } from './trigger-integrations.js';
import { ScheduledTaskInvocationSchema } from './scheduled-task.js';
import {
  JsonValueSchema,
  SlugSchema,
  TimestampSchema,
  UlidSchema,
  JsonSchemaSchema,
} from './common.js';

/** Where a run came from. See docs/03-domain-model.md. */
export const InvocationSourceSchema = z.enum([
  'manual.ui',
  'manual.api',
  'manual.mcp',
  'cron',
  'webhook',
  'event',
  'poll',
  'subloop',
]);
export type InvocationSource = z.infer<typeof InvocationSourceSchema>;

export const TriggerKindSchema = z.enum(['manual', 'cron', 'webhook', 'event', 'poll']);
export type TriggerKind = z.infer<typeof TriggerKindSchema>;

/** The normalised payload that starts a run, whatever the source. */
export const TriggerEnvelopeSchema = z.strictObject({
  nodeId: SlugSchema,
  kind: TriggerKindSchema,
  payload: JsonValueSchema,
  receivedAt: TimestampSchema,
  dedupeKey: z.string().max(512).optional(),
  eventType: EventNameSchema.optional(),
});
export type TriggerEnvelope = z.infer<typeof TriggerEnvelopeSchema>;

export const CallerSchema = z.strictObject({
  kind: z.enum(['user', 'api-key', 'mcp-client', 'run', 'system']),
  id: z.string().min(1).max(256),
  label: z.string().max(256).optional(),
});
export type Caller = z.infer<typeof CallerSchema>;

/**
 * Return channels are declared on exit nodes; callers may also supply defaults. There is no
 * loop-to-loop channel: a loop that needs another loop's result calls it as an awaited subloop
 * (ADR-0044).
 */
export const WebhookReturnChannelSchema = z.strictObject({
  kind: z.literal('webhook'),
  url: z.url(),
  secretRef: z.string().max(128).optional(),
});

export const NonWebhookReturnChannelSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('caller') }),
  z.strictObject({
    kind: z.literal('file'),
    path: z.string().min(1).max(4096),
    format: z.enum(['json', 'markdown', 'text']).default('json'),
  }),
  z.strictObject({ kind: z.literal('log') }),
]);
const [callerReturnChannel, ...otherReturnChannels] = NonWebhookReturnChannelSchema.options;
export const ReturnChannelSchema = z.discriminatedUnion('kind', [
  callerReturnChannel,
  WebhookReturnChannelSchema,
  ...otherReturnChannels,
]);
export type ReturnChannel = z.infer<typeof ReturnChannelSchema>;

/**
 * Provenance of a run forked by `POST /runs/{id}/replay`: the source run and the node the fork
 * started at. See "Replay and debugging" in docs/05-execution-engine.md.
 */
export const ReplayOriginSchema = z.strictObject({
  runId: UlidSchema,
  nodeId: SlugSchema,
});
export type ReplayOrigin = z.infer<typeof ReplayOriginSchema>;

export const InvocationSchema = z.strictObject({
  id: UlidSchema,
  source: InvocationSourceSchema,
  caller: CallerSchema.optional(),
  trigger: TriggerEnvelopeSchema,
  returnDefaults: z.array(ReturnChannelSchema).optional(),
  /** Set only on a run forked from another run by replay-at-node. */
  replayOf: ReplayOriginSchema.optional(),
  /** Frozen task meaning from the pinned cron entry; routing never selects provider history. */
  scheduledTask: ScheduledTaskInvocationSchema.optional(),
});
export type Invocation = z.infer<typeof InvocationSchema>;

export const MessageRoleSchema = z.enum(['system', 'user', 'assistant', 'tool', 'note']);
export type MessageRole = z.infer<typeof MessageRoleSchema>;

export const MessageSchema = z.strictObject({
  id: z.string().min(1).max(64),
  role: MessageRoleSchema,
  content: z.string(),
  nodeId: SlugSchema,
  ts: TimestampSchema,
  tags: z.array(z.string().max(64)).max(32).optional(),
});
export type Message = z.infer<typeof MessageSchema>;

export const ArtifactKindSchema = z.enum(['transcript', 'file', 'diff', 'json', 'text']);
export type ArtifactKind = z.infer<typeof ArtifactKindSchema>;

export const ArtifactSchema = z.strictObject({
  id: z.string().min(1).max(64),
  kind: ArtifactKindSchema,
  ref: z.string().min(1).max(4096),
  nodeId: SlugSchema,
  label: z.string().max(256).optional(),
  bytes: z.number().int().nonnegative().optional(),
});
export type Artifact = z.infer<typeof ArtifactSchema>;

export const UsageSchema = z.strictObject({
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  cachedInputTokens: z.number().int().nonnegative().default(0),
  reasoningOutputTokens: z.number().int().nonnegative().default(0),
});
export type Usage = z.infer<typeof UsageSchema>;

export const NodeOutputSchema = z.strictObject({
  nodeId: SlugSchema,
  value: JsonValueSchema,
  schemaRef: z.string().max(256).optional(),
  at: TimestampSchema,
});
export type NodeOutput = z.infer<typeof NodeOutputSchema>;

/**
 * The context thread: the run's shared state. Nodes change it only through JSON Patch.
 * Shape is Draft (docs/03-domain-model.md, ADR-0013 pending). Mutable regions are
 * /messages, /vars, /artifacts, /outputs, /lastOutput. The engine owns /run, /invocation, /counters and /gates.
 */
export const ContextThreadSchema = z.strictObject({
  schemaVersion: z.literal(1),
  run: z.strictObject({
    id: UlidSchema,
    loopId: UlidSchema,
    versionId: UlidSchema,
    parentRunId: UlidSchema.optional(),
    iteration: z.number().int().positive(),
  }),
  invocation: InvocationSchema,
  messages: z.array(MessageSchema),
  vars: z.record(z.string(), JsonValueSchema),
  artifacts: z.array(ArtifactSchema),
  outputs: z.record(z.string(), NodeOutputSchema),
  lastOutput: NodeOutputSchema.optional(),
  gates: z.record(SlugSchema, z.strictObject({ passes: z.number().int().positive() })).default({}),
  counters: z.strictObject({
    nodeVisits: z.record(z.string(), z.number().int().nonnegative()),
    usage: UsageSchema,
  }),
});
export type ContextThread = z.infer<typeof ContextThreadSchema>;

/** Declared loop variables: name to JSON Schema. */
export const VariableDeclarationsSchema = z.record(SlugSchema, JsonSchemaSchema);
export type VariableDeclarations = z.infer<typeof VariableDeclarationsSchema>;
