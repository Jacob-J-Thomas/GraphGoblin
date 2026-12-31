import { z } from 'zod';
import { DecisionConfigSchema } from './evaluation.js';
export { DecisionConfigSchema, type DecisionConfig } from './evaluation.js';
import {
  EffortSchema,
  ExpressionSchema,
  HarnessIdSchema,
  type HarnessId,
  ModelNameSchema,
  JsonSchemaSchema,
  RepairPolicySchema,
  SlugSchema,
  TemplateSchema,
  TimestampSchema,
  UlidSchema,
} from './common.js';
import { field } from './meta.js';
import { CodexConfigOverridesSchema } from './codex-config.js';
import {
  CollectionSelectionSchema,
  InjectedMessageSchema,
  MessageSelectionSchema,
  MutationListSchema,
} from './mutations.js';
import { ReturnChannelSchema } from './thread.js';
import {
  InactiveWebhookConfigSchema,
  PollItemsSchema,
  WebhookConfigSchema,
} from './trigger-integrations.js';
import { ScheduledTaskInvocationSchema } from './scheduled-task.js';
import { StepToolAccessSchema, type StepToolAccess } from './tools.js';

export const NodeKindSchema = z.enum([
  'trigger',
  'decision',
  'inference',
  'script',
  'mutate',
  'subloop',
  'wait',
  'heartbeat',
  'exit',
]);
export type NodeKind = z.infer<typeof NodeKindSchema>;

/** Which surfaces may start or wake a node. */
export const ExposeToSchema = z
  .array(z.enum(['ui', 'api', 'mcp']))
  .min(1)
  .default(['ui', 'api', 'mcp']);

const RouteLabelSchema = SlugSchema.refine((s) => s !== 'in', 'a route may not be named "in"');

// ---------------------------------------------------------------------------
// Probe: shared by heartbeat nodes and poll triggers.
// ---------------------------------------------------------------------------

export const ProbeSchema = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('http'),
    method: z.enum(['GET', 'POST', 'HEAD']).default('GET'),
    url: TemplateSchema,
    headers: z.record(z.string(), TemplateSchema).optional(),
    body: TemplateSchema.optional(),
    timeoutSeconds: z.number().int().positive().max(300).default(30),
  }),
  z.strictObject({
    kind: z.literal('script'),
    command: z.string().min(1),
    args: z.array(TemplateSchema).default([]),
    timeoutSeconds: z.number().int().positive().max(3600).default(60),
  }),
  z.strictObject({ kind: z.literal('signal-count'), name: SlugSchema }),
  z.strictObject({ kind: z.literal('none') }),
]);
export type Probe = z.infer<typeof ProbeSchema>;

// ---------------------------------------------------------------------------
// Trigger
// ---------------------------------------------------------------------------

const DedupeKeySchema = ExpressionSchema.optional().meta(
  field('JSONata producing a key; a repeated key does not start another run.'),
);

const ManualTriggerConfigSchema = z.strictObject({
  type: z.literal('manual'),
  inputSchema: JsonSchemaSchema.optional().meta(
    field('JSON Schema the manual input must satisfy.'),
  ),
  exposeTo: ExposeToSchema.meta(
    field('Surfaces that may start the run: the web app, the REST API, MCP.'),
  ),
});
const CronTriggerConfigSchema = z.strictObject({
  type: z.literal('cron'),
  expression: z
    .string()
    .min(1)
    .max(256)
    .meta(field('Cron expression, five or six fields.', { control: 'cron' })),
  timezone: z
    .string()
    .min(1)
    .max(64)
    .default('UTC')
    .meta(field('IANA time zone the expression is evaluated in.', { control: 'cron-timezone' })),
  missedFirePolicy: z
    .enum(['skip', 'run-once', 'run-each'])
    .default('skip')
    .meta(field('What to do with fires missed while the server was down.')),
  enabled: z.boolean().default(true).meta(field('Whether the schedule is armed.')),
  scheduledTask: ScheduledTaskInvocationSchema.optional().meta(
    field('Saved task meaning and separate result routing; context is retrieved by the loop.'),
  ),
});
const EventTriggerConfigSchema = z.strictObject({
  type: z.literal('event'),
  enabled: z.boolean().default(true).meta(field('Whether the event entry accepts deliveries.')),
  eventType: SlugSchema.meta(field('Inbound event type that fires the trigger.')),
  dedupeKey: DedupeKeySchema,
});
const PollTriggerConfigSchema = z.strictObject({
  type: z.literal('poll'),
  intervalSeconds: z.number().int().min(5).max(86_400).meta(field('Seconds between probes.')),
  probe: ProbeSchema.meta(
    field('What to call on each poll: HTTP, a script, a signal count, or nothing.'),
  ),
  fireWhen: ExpressionSchema.meta(
    field('JSONata over the probe result; a run starts when it is true.'),
  ),
  dedupeKey: DedupeKeySchema,
  items: PollItemsSchema.optional().meta(
    field(
      'Optional bounded item fanout; validate all per-item keys before dedupe lookup or admission.',
    ),
  ),
  enabled: z.boolean().default(true).meta(field('Whether the poller is armed.')),
});
const pollItemsCheck = (
  config: { items?: unknown; dedupeKey?: string | undefined },
  context: z.RefinementCtx,
) => {
  if (config.items && config.dedupeKey !== undefined)
    context.addIssue({
      code: 'custom',
      path: ['dedupeKey'],
      message: 'Items mode uses items.dedupeKey; remove the single-result dedupeKey',
    });
};

/** Inactive entries retain authored fields without inventing a runnable configuration. */
const inactiveEnabled = z
  .literal(false)
  .meta(field('Inactive entries are never registered or executed.'));

export const TriggerConfigSchema = z.union([
  ManualTriggerConfigSchema,
  CronTriggerConfigSchema,
  CronTriggerConfigSchema.partial()
    .extend({ type: z.literal('cron'), enabled: inactiveEnabled })
    .meta(
      field('An inactive cron entry with optional configuration.', { title: 'cron (inactive)' }),
    ),
  InactiveWebhookConfigSchema,
  WebhookConfigSchema,
  EventTriggerConfigSchema,
  EventTriggerConfigSchema.partial()
    .extend({ type: z.literal('event'), enabled: inactiveEnabled })
    .meta(
      field('An inactive event entry with optional configuration.', { title: 'event (inactive)' }),
    ),
  PollTriggerConfigSchema.superRefine(pollItemsCheck),
  PollTriggerConfigSchema.partial()
    .extend({ type: z.literal('poll'), enabled: inactiveEnabled })
    .superRefine(pollItemsCheck)
    .meta(
      field('An inactive poll entry with optional configuration.', { title: 'poll (inactive)' }),
    ),
]);
export type TriggerConfig = z.infer<typeof TriggerConfigSchema>;

// ---------------------------------------------------------------------------
// Inference
// ---------------------------------------------------------------------------

export const SessionPolicySchema = z.discriminatedUnion('policy', [
  z.strictObject({ policy: z.literal('fresh') }),
  z.strictObject({ policy: z.literal('resume-previous') }),
  z.strictObject({
    policy: z.literal('resume-named'),
    key: SlugSchema.meta(
      field(
        'Nodes and runs of this loop using the same name and harness share a conversation. Use a different name for a separate conversation.',
        { title: 'Conversation name' },
      ),
    ),
  }),
  z.strictObject({
    // Opt-in: fresh stays the inference default. Input/template controls independently select
    // loop context; owning a provider conversation never changes the shared thread.
    policy: z.literal('resume-own'),
    // No default or product-imposed cap. Safe positive integers keep the visit modulo exact;
    // N completed visits share a conversation, and visit N+1 starts fresh. Retries/repairs
    // remain inside a visit. This bounds conversations, not provider turns or tokens.
    resetAfterVisits: z
      .number()
      .int()
      .positive()
      .max(Number.MAX_SAFE_INTEGER)
      .optional()
      .meta(
        field(
          'Leave blank for no automatic reset. After this many completed visits, the next visit starts a new conversation. For example, 2 groups visits 1-2, 3-4, and so on. Retries and repairs do not count as additional visits. Shared loop context is kept.',
          { title: 'Reset after visits' },
        ),
      ),
  }),
]);
export type SessionPolicy = z.infer<typeof SessionPolicySchema>;

export const HarnessOptionsSchema = z.strictObject({
  sandbox: z
    .enum(['read-only', 'workspace-write', 'danger-full-access'])
    .default('workspace-write')
    .meta(
      field(
        'Sandbox or tool policy. Claude requires an explicit supported policy and provides no OS/read-path confinement.',
        { control: 'claude-policy' },
      ),
    ),
  approval: z
    .enum(['never', 'on-request'])
    .default('never')
    .meta(
      field('Whether the harness may stop to ask before acting.', {
        advanced: true,
        control: 'claude-approval',
      }),
    ),
  networkAccess: z
    .boolean()
    .optional()
    .meta(field('Let commands in the sandbox reach the network.', { advanced: true })),
  webSearch: z
    .boolean()
    .optional()
    .meta(field('Let the model search the web.', { advanced: true })),
  configOverrides: CodexConfigOverridesSchema.optional().meta(
    field(
      'Raw Codex configuration. Each dotted key segment must use letters, digits, _ or -, and not __proto__, constructor or prototype.',
      {
        advanced: true,
        jsonEditor: true,
      },
    ),
  ),
});
export type HarnessOptions = z.infer<typeof HarnessOptionsSchema>;

/**
 * Most UTF-16 code units of instructions, as authored and as rendered. Harnesses receive them on
 * the command line, which Windows caps at 32,767 characters for everything together, so this
 * leaves room for the rest of the arguments and for quoting.
 */
export const MAX_INSTRUCTIONS_LENGTH = 16_000;

/** Harness-neutral system or developer instructions for one inference step. */
export const StepInstructionsSchema = z.strictObject({ template: TemplateSchema });
export type StepInstructions = z.infer<typeof StepInstructionsSchema>;

/**
 * One harness to try when the primary cannot start the turn. Model and effort inherit within the
 * entry's harness from loop, owner, then process defaults, exactly as the step's own would.
 */
export const FallbackEntrySchema = z.strictObject({
  harness: HarnessIdSchema.meta(field('Harness to try next.')),
  model: ModelNameSchema.optional().meta(
    field('Model; inherits within this harness from loop, owner, then process defaults.'),
  ),
  effort: EffortSchema.optional().meta(
    field('Reasoning effort; inherits within this harness like the model.'),
  ),
});
export type FallbackEntry = z.infer<typeof FallbackEntrySchema>;

/** One static policy refusal, at the path of the field it concerns. */
export interface PolicyIssue {
  path: (string | number)[];
  message: string;
}

/** The parts of an inference step that the harnesses' static policies read. */
export interface StepPolicyInput {
  session: SessionPolicy;
  harnessOptions: HarnessOptions;
  tools?: StepToolAccess | undefined;
  instructions?: StepInstructions | undefined;
  contextFiles?: { path: string; template: string }[] | undefined;
  output: { schema?: { repair: { enabled: boolean } } | undefined };
}

/**
 * Static native Claude policy validation, shared by authored contracts and the adapter boundary.
 * Tool access, instructions and web search are all admitted.
 */
export function claudePolicyIssues(options: HarnessOptions): PolicyIssue[] {
  const issues: PolicyIssue[] = [];
  const add = (name: string, message: string) =>
    issues.push({ path: ['harnessOptions', name], message });
  if (options.approval !== 'never') add('approval', 'Claude on-request approval is unsupported');
  if (options.sandbox !== 'read-only' && options.sandbox !== 'danger-full-access')
    add(
      'sandbox',
      'Claude workspace-write cannot enforce the requested boundary; choose an explicit supported policy',
    );
  if (options.networkAccess === false)
    add('networkAccess', 'Claude command network isolation is unsupported');
  if (options.configOverrides && Object.keys(options.configOverrides).length)
    add('configOverrides', 'Claude raw configuration overrides are unsupported');
  return issues;
}

/**
 * Ollama v1 is a fresh, tool-free text turn with only the rendered prompt; labels do not claim OS
 * confinement. Instructions are refused rather than sent as a system message: Ollama context
 * admission is qualified for the prompt alone.
 */
export function ollamaPolicyIssues(config: StepPolicyInput): PolicyIssue[] {
  const issues: PolicyIssue[] = [];
  const add = (path: string[], message: string) => issues.push({ path, message });
  if (config.session.policy !== 'fresh')
    add(['session', 'policy'], 'Ollama supports fresh sessions only');
  if (config.harnessOptions.sandbox !== 'read-only')
    add(['harnessOptions', 'sandbox'], 'Ollama requires the tool-free read-only policy');
  if (config.harnessOptions.approval !== 'never')
    add(['harnessOptions', 'approval'], 'Ollama does not support approval prompts');
  for (const name of ['webSearch', 'networkAccess'] as const)
    if (config.harnessOptions[name] === true)
      add(['harnessOptions', name], 'Ollama model tool access is unsupported');
  if (
    config.harnessOptions.configOverrides &&
    Object.keys(config.harnessOptions.configOverrides).length
  )
    add(
      ['harnessOptions', 'configOverrides'],
      'Ollama raw configuration overrides are unsupported',
    );
  if (config.contextFiles?.length)
    add(['contextFiles'], 'Ollama context files are unsupported; include text in the prompt');
  if (config.tools?.configured !== undefined)
    add(['tools', 'configured'], 'Ollama has no configured tools; remove tool access');
  if (config.tools?.mcpServers?.length)
    add(['tools', 'mcpServers'], 'Ollama MCP servers are unsupported');
  if (config.instructions !== undefined)
    add(['instructions'], 'Ollama instructions are unsupported; include them in the prompt');
  if (config.output.schema?.repair.enabled)
    add(
      ['output', 'schema', 'repair', 'enabled'],
      'Ollama same-session schema repair is unsupported',
    );
  return issues;
}

/**
 * Static Codex policy. Codex receives step instructions as `developer_instructions`, so raw
 * overrides that also set that key would give the turn two sets of instructions; the adapter
 * refuses such a turn, and authoring reports it first.
 */
export function codexPolicyIssues(config: StepPolicyInput): PolicyIssue[] {
  const overrides = Object.keys(config.harnessOptions.configOverrides ?? {});
  return config.instructions !== undefined &&
    overrides.some((key) => key.split('.')[0] === 'developer_instructions')
    ? [
        {
          path: ['harnessOptions', 'configOverrides'],
          message:
            'Codex receives the step instructions as developer_instructions; remove developer_instructions from the raw overrides or remove the step instructions',
        },
      ]
    : [];
}

/** The static policy of `harness` for this step. */
export function harnessPolicyIssues(harness: HarnessId, config: StepPolicyInput): PolicyIssue[] {
  if (harness === 'claude') return claudePolicyIssues(config.harnessOptions);
  if (harness === 'ollama') return ollamaPolicyIssues(config);
  return codexPolicyIssues(config);
}

/**
 * Static fallback rules. The step must start fresh; no entry may repeat the primary's or an
 * earlier entry's harness and model; and each entry on another harness must pass that harness's
 * policy for this step's options, tools and instructions. Codex raw configuration overrides
 * therefore stay valid only when every harness in the chain is Codex. An Ollama entry has no
 * configured tools to load, so the step's configured availability does not concern it; selected
 * servers and instructions do.
 */
export function fallbackPolicyIssues(
  config: StepPolicyInput & {
    harness: HarnessId;
    model?: string | undefined;
    fallback?: FallbackEntry[] | undefined;
  },
): PolicyIssue[] {
  if (!config.fallback) return [];
  const issues: PolicyIssue[] = [];
  if (config.session.policy !== 'fresh')
    issues.push({
      path: ['fallback'],
      message:
        'Fallback needs a fresh session; a resumed conversation cannot move to another model',
    });
  const key = (harness: HarnessId, model: string | undefined) => `${harness}\0${model ?? ''}`;
  const primary = key(config.harness, config.model);
  const seen = new Set([primary]);
  for (const [index, entry] of config.fallback.entries()) {
    const position = `Fallback ${index + 1}`;
    const entryKey = key(entry.harness, entry.model);
    if (seen.has(entryKey))
      issues.push({
        path: ['fallback', index],
        message:
          entryKey === primary
            ? `${position} repeats the primary harness and model`
            : `${position} repeats an earlier fallback harness and model`,
      });
    seen.add(entryKey);
    const step =
      entry.harness === 'ollama' && config.tools
        ? { ...config, tools: { mcpServers: config.tools.mcpServers } }
        : config;
    if (entry.harness !== config.harness)
      for (const issue of harnessPolicyIssues(entry.harness, step))
        issues.push({
          path: ['fallback', index, 'harness'],
          message: `${position} cannot run this step: ${issue.message}`,
        });
  }
  return issues;
}

export const InferenceConfigSchema = z
  .strictObject({
    harness: HarnessIdSchema.default('codex').meta(field('Harness that runs the session.')),
    model: ModelNameSchema.optional().meta(
      field('Model; inherits within this harness from loop, owner, then process defaults.', {
        control: 'model',
      }),
    ),
    effort: EffortSchema.optional().meta(
      field(
        'Reasoning effort; inherits within this harness like the model. Catalog effort is guidance only.',
        {
          control: 'effort',
        },
      ),
    ),
    // Context is the editor's presentation only; the editor shows prompt before session.
    session: SessionPolicySchema.default({ policy: 'fresh' }).meta(
      field(
        'Choose whether each visit starts a new conversation or resumes an existing one. Prompt, input and context files determine the information supplied for the visit.',
        { context: true },
      ),
    ),
    prompt: z
      .strictObject({ template: TemplateSchema })
      .meta(field('Liquid template rendered against the thread.', { context: true })),
    input: MutationListSchema.default([]).meta(
      field('Mutations applied to the thread view the template sees.', {
        context: true,
        jsonEditor: true,
      }),
    ),
    contextFiles: z
      .array(z.strictObject({ path: z.string().min(1).max(1024), template: TemplateSchema }))
      .max(32)
      .optional()
      .meta(
        field('Files written under the working directory before the session starts.', {
          advanced: true,
          context: true,
          group: 'Files',
          jsonEditor: true,
        }),
      ),
    instructions: StepInstructionsSchema.optional().meta(
      field(
        'System or developer instructions, a Liquid template rendered against the thread like the prompt. Codex receives them as developer instructions and Claude as an appended system prompt. Not available for Ollama.',
        { advanced: true, context: true, group: 'Instructions' },
      ),
    ),
    harnessOptions: HarnessOptionsSchema.prefault({}).meta(
      field('Sandbox, approval, network, web search, and raw config overrides.', {
        group: 'Harness options',
      }),
    ),
    tools: StepToolAccessSchema.optional().meta(
      field(
        'Configured tools (inherit or isolated) and the gateway MCP servers from Settings this step uses. Blank fields inherit from the loop, then owner Settings. Not available for Ollama.',
        { advanced: true, group: 'Tool access', jsonEditor: true },
      ),
    ),
    fallback: z
      .array(FallbackEntrySchema)
      .min(1)
      .max(3)
      .optional()
      .meta(
        field(
          'Harnesses tried in order when this one is out of quota, signed out, not installed or not ready, and the turn ran no tool, command or file change. Each must support this step’s options; the session must be fresh.',
          { advanced: true, group: 'Harness fallback', jsonEditor: true },
        ),
      ),
    output: z
      .strictObject({
        capture: z
          .enum(['auto', 'text'])
          .optional()
          .meta(
            field(
              'Omitted or auto uses existing JSON-or-text capture; text captures final text verbatim.',
              { advanced: true },
            ),
          ),
        captureTranscript: z
          .enum(['artifact', 'none'])
          .default('artifact')
          .meta(field('Keep the session transcript as an artifact, or not.', { advanced: true })),
        toMessages: z
          .enum(['final', 'final-and-notes', 'none'])
          .default('final')
          .meta(field("What the answer adds to the thread's messages.", { advanced: true })),
        transforms: MutationListSchema.default([]).meta(
          field('Mutations applied to the answer before it lands.', {
            advanced: true,
            jsonEditor: true,
          }),
        ),
        schema: z
          .strictObject({
            jsonSchema: JsonSchemaSchema,
            native: z.boolean().default(true),
            repair: RepairPolicySchema.prefault({}),
          })
          .optional()
          .meta(
            field('JSON Schema the answer must satisfy, with repair turns when it does not.', {
              advanced: true,
            }),
          ),
      })
      .prefault({})
      .meta(
        field(
          'Transcript capture, how the answer lands in messages, transforms, and an optional output schema with repair.',
          { advanced: true, group: 'Output' },
        ),
      ),
    timeoutSeconds: z
      .number()
      .int()
      .positive()
      .max(86_400)
      .optional()
      .meta(
        field('Optional watchdog; a timeout fails the run.', { advanced: true, group: 'Limits' }),
      ),
  })
  .superRefine((config, ctx) => {
    if (config.output.capture === 'text' && config.output.schema)
      ctx.addIssue({
        code: 'custom',
        path: ['output', 'schema'],
        message: 'Text capture cannot also require a structured output schema',
      });
    // The rendered text is bounded again before dispatch; a template already over it never fits.
    if (config.instructions && config.instructions.template.length > MAX_INSTRUCTIONS_LENGTH)
      ctx.addIssue({
        code: 'custom',
        path: ['instructions', 'template'],
        message: `Instructions are limited to ${MAX_INSTRUCTIONS_LENGTH} characters, because harnesses receive them on the command line`,
      });
    for (const issue of [
      ...harnessPolicyIssues(config.harness, config),
      ...fallbackPolicyIssues(config),
    ])
      ctx.addIssue({ code: 'custom', ...issue });
  });
export type InferenceConfig = z.infer<typeof InferenceConfigSchema>;

// ---------------------------------------------------------------------------
// Script
// ---------------------------------------------------------------------------

export const ScriptConfigSchema = z
  .strictObject({
    command: z.string().min(1).max(4096).meta(field('Program to run.')),
    args: z
      .array(TemplateSchema)
      .max(256)
      .default([])
      .meta(field('Arguments; each may be a Liquid template.')),
    cwd: z
      .string()
      .min(1)
      .max(4096)
      .default('workspace')
      .meta(field('`workspace` for the run working directory, or a path.')),
    env: z
      .record(z.string(), z.string().max(8192))
      .optional()
      .meta(
        field('Extra environment; values may be `secret:<name>`.', {
          advanced: true,
          group: 'Process',
        }),
      ),
    stdin: z
      .enum(['thread', 'last-output', 'none'])
      .default('thread')
      .meta(
        field('What the program reads on standard input.', {
          advanced: true,
          group: 'Input and output',
        }),
      ),
    stdout: z
      .enum(['patch', 'last-output', 'ignore'])
      .default('last-output')
      .meta(
        field('How standard output is used: a JSON Patch, the last output, or ignored.', {
          advanced: true,
          group: 'Input and output',
        }),
      ),
    exitCodeRoutes: z
      .record(z.string().regex(/^\d{1,3}$/), RouteLabelSchema)
      .optional()
      .meta(
        field('Exit code to route label; an unmapped non-zero code fails the run.', {
          advanced: true,
          group: 'Input and output',
        }),
      ),
    timeoutSeconds: z
      .number()
      .int()
      .positive()
      .max(86_400)
      .optional()
      .meta(
        field('Optional watchdog; a timeout fails the run.', { advanced: true, group: 'Process' }),
      ),
  })
  .superRefine((cfg, ctx) => {
    const labels = Object.values(cfg.exitCodeRoutes ?? {});
    if (labels.includes('out')) {
      // allowed: mapping a code explicitly to the default port
      return;
    }
    if (new Set(labels).size !== labels.length) {
      ctx.addIssue({
        code: 'custom',
        message: 'exit code routes should map to distinct labels',
        path: ['exitCodeRoutes'],
      });
    }
  });
export type ScriptConfig = z.infer<typeof ScriptConfigSchema>;

// ---------------------------------------------------------------------------
// Mutate
// ---------------------------------------------------------------------------

export const MutateConfigSchema = z.strictObject({
  operations: MutationListSchema.min(1).meta(
    field(
      'Operations applied in order: set, delete, append-message, inject, truncate, drop, replace, redact, coerce.',
    ),
  ),
});
export type MutateConfig = z.infer<typeof MutateConfigSchema>;

// ---------------------------------------------------------------------------
// Subloop
// ---------------------------------------------------------------------------

export const SubloopInputMappingSchema = z.strictObject({
  mode: z
    .enum(['inherit', 'project', 'fresh'])
    .default('inherit')
    .meta(
      field("Inherit the parent's thread, project parts of it, or start the child fresh.", {
        title: 'Input mode',
      }),
    ),
  exclude: z
    .array(z.enum(['messages', 'artifacts', 'vars', 'lastOutput', 'outputs']))
    .optional()
    .meta(field("Parts of the parent's thread the child does not inherit.", { advanced: true })),
  vars: z
    .record(SlugSchema, ExpressionSchema)
    .optional()
    .meta(field("Child variables, each a JSONata over the parent's thread.", { advanced: true })),
  messages: MessageSelectionSchema.optional().meta(
    field("Which of the parent's messages the child gets.", { advanced: true }),
  ),
  artifacts: CollectionSelectionSchema.optional().meta(
    field("Which of the parent's artifacts the child gets.", { advanced: true }),
  ),
  inject: z
    .array(InjectedMessageSchema)
    .max(64)
    .optional()
    .meta(field("Messages added to the child's thread.", { advanced: true })),
  trigger: z
    .strictObject({ payload: ExpressionSchema })
    .optional()
    .meta(field("JSONata building the child's trigger payload.", { advanced: true })),
});
export type SubloopInputMapping = z.infer<typeof SubloopInputMappingSchema>;

export const SubloopOutputMappingSchema = z.strictObject({
  mode: z
    .enum(['result-only', 'merge', 'custom'])
    .default('result-only')
    .meta(
      field("Return only the child's result, merge its thread, or apply a custom patch.", {
        title: 'Output mode',
      }),
    ),
  resultTo: z
    .strictObject({ lastOutput: z.boolean().default(true), var: SlugSchema.optional() })
    .prefault({})
    .meta(
      field("Where the child's return payload lands: the last output, a variable, or both.", {
        advanced: true,
      }),
    ),
  vars: z
    .strictObject({
      strategy: z.enum(['child-wins', 'parent-wins', 'explicit']).default('child-wins'),
      map: z.record(SlugSchema, ExpressionSchema).optional(),
    })
    .optional()
    .meta(field("How the child's variables merge into the parent's.", { advanced: true })),
  messages: MessageSelectionSchema.optional().meta(
    field("Which of the child's messages the parent gets.", { advanced: true }),
  ),
  artifacts: CollectionSelectionSchema.optional().meta(
    field("Which of the child's artifacts the parent gets.", { advanced: true }),
  ),
  custom: z
    .strictObject({ patch: ExpressionSchema })
    .optional()
    .meta(field('JSONata producing a JSON Patch for the parent thread.', { advanced: true })),
  usage: z
    .enum(['roll-up', 'separate'])
    .default('roll-up')
    .meta(
      field("Add the child's token usage to the parent's, or keep it separate.", {
        advanced: true,
      }),
    ),
});
export type SubloopOutputMapping = z.infer<typeof SubloopOutputMappingSchema>;

export const SubloopConfigSchema = z.strictObject({
  loopRef: z
    .strictObject({
      loopId: UlidSchema,
      version: z.union([z.literal('latest'), z.number().int().positive()]).default('latest'),
    })
    .meta(field('The child loop and the version to pin (`latest` or a number).')),
  input: SubloopInputMappingSchema.prefault({}).meta(
    field('How the child thread is built from the parent: inherit, project, or fresh.', {
      group: 'Input mapping',
    }),
  ),
  output: SubloopOutputMappingSchema.prefault({}).meta(
    field('How the child result flows back into the parent thread.', {
      group: 'Output mapping',
    }),
  ),
  depthLimitOverride: z
    .number()
    .int()
    .positive()
    .max(64)
    .optional()
    .meta(
      field('Raise or lower the nesting limit for this node.', { advanced: true, group: 'Limits' }),
    ),
});
export type SubloopConfig = z.infer<typeof SubloopConfigSchema>;

// ---------------------------------------------------------------------------
// Wait
// ---------------------------------------------------------------------------

const WaitCommon = {
  timeoutSeconds: z
    .number()
    .int()
    .positive()
    .max(31_536_000)
    .optional()
    .meta(field('Give up after this long.')),
  onTimeout: z
    .enum(['continue', 'fail-run'])
    .default('continue')
    .meta(field('Continue with `lastOutput = { timedOut: true }`, or fail the run.')),
};

export const WaitConfigSchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('input'),
    prompt: TemplateSchema.meta(field('Liquid template shown to whoever provides the input.')),
    inputSchema: JsonSchemaSchema.optional().meta(field('JSON Schema the input must satisfy.')),
    exposeTo: ExposeToSchema.meta(field('Surfaces that may provide the input.')),
    ...WaitCommon,
  }),
  z.strictObject({
    mode: z.literal('duration'),
    seconds: z.number().int().positive().max(31_536_000).meta(field('How long to wait.')),
    ...WaitCommon,
  }),
  z.strictObject({
    mode: z.literal('until'),
    timestamp: TemplateSchema.meta(
      field('When to resume: a Liquid template that renders an ISO 8601 timestamp.'),
    ),
    ...WaitCommon,
  }),
  z.strictObject({
    mode: z.literal('signal'),
    name: SlugSchema.meta(field('Signal name to wait for.')),
    filter: ExpressionSchema.optional().meta(field('JSONata predicate over the signal payload.')),
    ...WaitCommon,
  }),
]);
export type WaitConfig = z.infer<typeof WaitConfigSchema>;

// ---------------------------------------------------------------------------
// Heartbeat
// ---------------------------------------------------------------------------

export const HeartbeatConfigSchema = z
  .strictObject({
    intervalSeconds: z
      .number()
      .int()
      .min(1)
      .max(86_400)
      .meta(field('Seconds between beats; the run is parked in between.')),
    probe: ProbeSchema.default({ kind: 'none' }).meta(
      field('What to do on each beat: HTTP, a script, a signal count, or nothing.'),
    ),
    until: ExpressionSchema.optional().meta(
      field('JSONata over `{ probe, thread, beat }`; stops when true.'),
    ),
    maxBeats: z
      .number()
      .int()
      .positive()
      .max(100_000)
      .optional()
      .meta(field('Stop after this many beats.')),
    deadline: TemplateSchema.optional().meta(field('Stop at this time.')),
    onExhausted: z
      .enum(['continue', 'fail-run'])
      .default('continue')
      .meta(field('Continue with `lastOutput = { exhausted: true }`, or fail the run.')),
    record: z
      .enum(['summary', 'full'])
      .default('summary')
      .meta(field('Record a summary or the full probe result on each `heartbeat.beat`.')),
  })
  .refine(
    (c) => c.until !== undefined || c.maxBeats !== undefined || c.deadline !== undefined,
    'heartbeat needs at least one of until, maxBeats, or deadline',
  );
export type HeartbeatConfig = z.infer<typeof HeartbeatConfigSchema>;

// ---------------------------------------------------------------------------
// Exit
// ---------------------------------------------------------------------------

export const OutcomeSchema = z.enum(['success', 'failure', 'exhausted']);
export type Outcome = z.infer<typeof OutcomeSchema>;

/** Exits are terminal. Exhausted records an unsuccessful budget outcome, with authored returns. */
export const ExitConfigSchema = z.strictObject({
  outcome: OutcomeSchema.default('success').meta(
    field(
      'Terminal outcome; Exhausted produces run status exhausted and preserves the return value.',
    ),
  ),
  returns: z
    .union([z.literal('none'), ExpressionSchema])
    .default('none')
    .meta(
      field(
        'JSONata return mapping, or none. None returns nothing: the run has no result and no destination receives anything. Gate decisions replace lastOutput; prefer outputs.<workNode>.value.',
      ),
    ),
  destinations: z
    .array(ReturnChannelSchema)
    .max(16)
    .default([{ kind: 'caller' }])
    .meta(
      field(
        'Return destinations; caller by default. No delivery when returns is none. With returns none and no destinations, the exit is quiet.',
      ),
    ),
});
export type ExitConfig = z.infer<typeof ExitConfigSchema>;

// ---------------------------------------------------------------------------
// Node envelope
// ---------------------------------------------------------------------------

const NodeBase = {
  id: SlugSchema,
  label: z.string().min(1).max(120),
  ui: z.strictObject({ x: z.number(), y: z.number() }).default({ x: 0, y: 0 }),
};

export const NodeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ ...NodeBase, kind: z.literal('trigger'), config: TriggerConfigSchema }),
  z.strictObject({ ...NodeBase, kind: z.literal('decision'), config: DecisionConfigSchema }),
  z.strictObject({ ...NodeBase, kind: z.literal('inference'), config: InferenceConfigSchema }),
  z.strictObject({ ...NodeBase, kind: z.literal('script'), config: ScriptConfigSchema }),
  z.strictObject({ ...NodeBase, kind: z.literal('mutate'), config: MutateConfigSchema }),
  z.strictObject({ ...NodeBase, kind: z.literal('subloop'), config: SubloopConfigSchema }),
  z.strictObject({ ...NodeBase, kind: z.literal('wait'), config: WaitConfigSchema }),
  z.strictObject({ ...NodeBase, kind: z.literal('heartbeat'), config: HeartbeatConfigSchema }),
  z.strictObject({ ...NodeBase, kind: z.literal('exit'), config: ExitConfigSchema }),
]);
export type Node = z.infer<typeof NodeSchema>;
export type NodeInput = z.input<typeof NodeSchema>;
export type NodeOfKind<K extends NodeKind> = Extract<Node, { kind: K }>;

/** Zod schema for each node kind's config, keyed by kind. Used by editors and validators. */
export const NodeConfigSchemas = {
  trigger: TriggerConfigSchema,
  decision: DecisionConfigSchema,
  inference: InferenceConfigSchema,
  script: ScriptConfigSchema,
  mutate: MutateConfigSchema,
  subloop: SubloopConfigSchema,
  wait: WaitConfigSchema,
  heartbeat: HeartbeatConfigSchema,
  exit: ExitConfigSchema,
} as const;

/** Unused in schemas but exported for completeness of the wait spec vocabulary. */
export const WaitKindSchema = z.enum(['input', 'timer', 'signal', 'heartbeat', 'child']);
export type WaitKind = z.infer<typeof WaitKindSchema>;

export const TimestampLike = TimestampSchema;
