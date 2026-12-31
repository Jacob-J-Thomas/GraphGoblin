import { z } from 'zod';
import { field } from './meta.js';

/**
 * Tool access for inference steps (ADR-0096). Three layers, like model and effort: owner Settings
 * (`tools`), the loop's `settings.tools`, and the inference step's `tools`. The engine resolves
 * them once per run, pins the result with the selected server definitions, and hands the adapter
 * one resolved access per turn. Ollama is always tool-free and takes no part in any layer.
 */

/** Most gateway servers the registry holds, and most a loop or step may select. */
export const MAX_MCP_SERVERS = 32;

/**
 * Identifier of a gateway-declared MCP server. It is one key segment valid both as a Codex TOML
 * bare key (`mcp_servers.<id>`) and as a Claude tool prefix (`mcp__<id>__<tool>`): a lowercase
 * letter, then lowercase letters, digits or hyphens, at most 63 characters. No underscore is
 * admitted, so an id can never contain Claude's `__` separator.
 */
export const McpServerIdSchema = z
  .string()
  .regex(
    /^[a-z][a-z0-9-]{0,62}$/,
    'must start with a lowercase letter and use lowercase letters, digits or -',
  );
export type McpServerId = z.infer<typeof McpServerIdSchema>;

const NO_NUL = (value: string) => !value.includes('\0');
/** Text handed to a spawned process: bounded and free of NUL, which no OS argument can carry. */
const processText = (max: number) =>
  z.string().max(max).refine(NO_NUL, 'must not contain a NUL character');

/** POSIX `/…`, Windows drive `X:\…` or `X:/…`, or UNC `\\…`, as the gateway host spells it. */
const ABSOLUTE_PATH = /^(?:\/|[A-Za-z]:[\\/]|\\\\)/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const MAX_ENV_ENTRIES = 32;

/** Positions of ids already seen earlier in the list. */
function repeatedIndexes(ids: readonly string[]): number[] {
  const seen = new Set<string>();
  const repeated: number[] = [];
  for (const [index, id] of ids.entries()) {
    if (seen.has(id)) repeated.push(index);
    else seen.add(id);
  }
  return repeated;
}

/**
 * A stdio MCP server declared once on the gateway (owner Settings) and started by the harness for
 * the turns that select it. The command runs on the gateway host with the harness's own
 * environment plus `env`.
 */
export const GatewayMcpServerSchema = z.strictObject({
  id: McpServerIdSchema.meta(
    field(
      'Name loops use to select this server: a lowercase letter, then lowercase letters, digits or -.',
    ),
  ),
  command: processText(4096)
    .min(1)
    .regex(ABSOLUTE_PATH, 'must be an absolute path on the gateway host')
    .meta(field('Absolute path of the server program on the gateway host.')),
  args: z
    .array(processText(4096))
    .max(64)
    .default([])
    .meta(field('Arguments passed to the program, in order.')),
  env: z
    .record(z.string().regex(ENV_NAME, 'must be an environment variable name'), processText(4096))
    .refine((env) => Object.keys(env).length <= MAX_ENV_ENTRIES, {
      message: `at most ${MAX_ENV_ENTRIES} environment variables`,
    })
    .optional()
    .meta(
      field(
        'Extra environment variables for the server. Stored as plain Settings and shown to anyone who can read them: never put secrets here.',
        { advanced: true },
      ),
    ),
  startupTimeoutSeconds: z
    .number()
    .int()
    .min(1)
    .max(600)
    .optional()
    .meta(
      field('Seconds the harness waits for the server to start; the harness default when blank.', {
        advanced: true,
      }),
    ),
  toolTimeoutSeconds: z
    .number()
    .int()
    .min(1)
    .max(3600)
    .optional()
    .meta(
      field('Seconds one tool call may take; the harness default when blank.', { advanced: true }),
    ),
});
export type GatewayMcpServer = z.infer<typeof GatewayMcpServerSchema>;

/**
 * Configured tool availability. `inherit`: the harness loads the owner's effective configured
 * extensions (plugins, skills, MCP servers, apps, hooks and the like) as ADR-0096 §1 describes,
 * never forcing a disabled one on; explicit sandbox, approval, network and web-search settings
 * still win, and GraphGoblin's own plugin stays excluded (§2). `isolated`: no configured extension
 * is loaded; only built-in tools and the gateway servers the step selects.
 */
export const ToolConfiguredSchema = z
  .enum(['inherit', 'isolated'])
  .meta(
    field(
      'inherit loads the configured plugins, skills, MCP servers, apps and hooks the harness already has; isolated loads none of them, only built-in tools and selected gateway servers.',
    ),
  );
export type ToolConfigured = z.infer<typeof ToolConfiguredSchema>;

/** Gateway servers a loop or step selects, by id: unique, at most 32. */
export const McpServerSelectionSchema = z
  .array(McpServerIdSchema)
  .max(MAX_MCP_SERVERS)
  .superRefine((ids, context) => {
    for (const index of repeatedIndexes(ids))
      context.addIssue({
        code: 'custom',
        path: [index],
        message: `MCP server "${ids[index]}" is selected more than once`,
      });
  });

/** Configured availability for one harness; omitted inherits from the next layer down. */
export const HarnessToolDefaultsSchema = z.strictObject({
  configured: ToolConfiguredSchema.optional().meta(
    field(
      'inherit loads the configured plugins, skills, MCP servers, apps and hooks this harness already has; isolated loads none of them. Inherits from the next layer when blank.',
    ),
  ),
});
export type HarnessToolDefaults = z.infer<typeof HarnessToolDefaultsSchema>;

/** Per-harness configured availability. Only Codex and Claude have configured tools. */
export const ToolsByHarnessSchema = z.strictObject({
  codex: HarnessToolDefaultsSchema.optional(),
  claude: HarnessToolDefaultsSchema.optional(),
});
export type ToolsByHarness = z.infer<typeof ToolsByHarnessSchema>;

/**
 * Owner Settings key `tools`: configured availability per harness (the process default is
 * `inherit`) and the gateway MCP server registry. Registry servers are off unless a loop or step
 * selects them.
 */
export const OwnerToolSettingsSchema = z.strictObject({
  byHarness: ToolsByHarnessSchema.prefault({}).meta(
    field(
      'Configured tool availability per harness for every loop that does not set its own; inherit when blank.',
    ),
  ),
  mcpServers: z
    .array(GatewayMcpServerSchema)
    .max(MAX_MCP_SERVERS)
    .superRefine((servers, context) => {
      for (const index of repeatedIndexes(servers.map((server) => server.id)))
        context.addIssue({
          code: 'custom',
          path: [index, 'id'],
          message: `MCP server id "${servers[index]?.id}" is declared more than once`,
        });
    })
    .default([])
    .meta(
      field(
        'MCP servers declared on the gateway. Loops and steps select them by id; none runs unless selected.',
        { jsonEditor: true },
      ),
    ),
});
export type OwnerToolSettings = z.infer<typeof OwnerToolSettingsSchema>;

/**
 * A loop's `settings.tools`: its default configured availability per harness and its default
 * server selection. Both apply to the loop's Codex and Claude steps only; a step's own selection
 * replaces the loop's, and Ollama steps stay tool-free.
 */
export const LoopToolSettingsSchema = z.strictObject({
  byHarness: ToolsByHarnessSchema.optional().meta(
    field(
      'Configured tool availability per harness for this loop’s steps; owner Settings when blank.',
    ),
  ),
  mcpServers: McpServerSelectionSchema.optional().meta(
    field(
      'Gateway MCP servers this loop’s Codex and Claude steps use unless a step selects its own.',
    ),
  ),
});
export type LoopToolSettings = z.infer<typeof LoopToolSettingsSchema>;

/**
 * An inference step's `tools`. `configured` overrides the loop and owner layers for this step's
 * harness. `mcpServers` replaces the loop's selection (an empty list selects none). Not available
 * for Ollama.
 */
export const StepToolAccessSchema = z.strictObject({
  configured: ToolConfiguredSchema.optional().meta(
    field(
      'inherit loads the configured plugins, skills, MCP servers, apps and hooks the harness already has; isolated loads none of them. Inherits from the loop, then owner Settings, when blank.',
    ),
  ),
  mcpServers: McpServerSelectionSchema.optional().meta(
    field(
      'Gateway MCP servers this step uses, replacing the loop’s selection; an empty list uses none.',
    ),
  ),
});
export type StepToolAccess = z.infer<typeof StepToolAccessSchema>;

/** One MCP server as the provider reported it for a turn, in the provider's own words. */
export const ReportedMcpServerSchema = z.strictObject({
  name: z.string().min(1).max(256),
  status: z.string().min(1).max(64),
});
export type ReportedMcpServer = z.infer<typeof ReportedMcpServerSchema>;

/**
 * Per-turn tool evidence: the effective selection the run pinned for this turn (configured
 * availability and selected server ids) and, where the harness reports one, the provider's MCP
 * server status. Configured servers inherited from the owner's harness config appear only in
 * `reported`, under the provider's names.
 */
export const TurnToolEvidenceSchema = z.strictObject({
  configured: ToolConfiguredSchema,
  mcpServers: z.array(McpServerIdSchema).max(MAX_MCP_SERVERS),
  reported: z.array(ReportedMcpServerSchema).max(256).optional(),
});
export type TurnToolEvidence = z.infer<typeof TurnToolEvidenceSchema>;
