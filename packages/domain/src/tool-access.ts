import type {
  GatewayMcpServer,
  HarnessId,
  LoopDefinition,
  LoopToolSettings,
  OwnerToolSettings,
  RunToolPin,
  StepToolAccess,
  ToolConfigured,
  TurnToolEvidence,
} from '@graphgoblin/contracts';
import type { ValidationIssue } from './validation-issue.js';

/**
 * Tool access resolution (ADR-0096), layered like model and effort. Configured availability comes
 * from the step, then the loop's `settings.tools.byHarness`, then the owner's Settings, then the
 * process default `inherit`. The server selection is the step's own list when it has one, else the
 * loop's, else none: registry servers are off unless selected. Selected ids resolve against the
 * owner's registry as the run pinned it. Ollama has no configured tools and takes no servers, so it
 * always resolves to `isolated` with none, whatever the layers say.
 */

/** The process default when no layer chooses: the harness's effective configured extensions. */
export const PROCESS_TOOL_CONFIGURED: ToolConfigured = 'inherit';

export interface ToolAccessInput {
  harness: HarnessId;
  step?: StepToolAccess | undefined;
  loop?: LoopToolSettings | undefined;
  owner: OwnerToolSettings;
}

export interface ResolvedTools {
  configured: ToolConfigured;
  mcpServers: GatewayMcpServer[];
}

export interface ToolAccessResolution {
  access: ResolvedTools;
  /** Selected ids the registry does not declare, with where the selection was authored. */
  missing: { id: string; path: string }[];
}

/** The authored server selection a step runs with: its own list, else the loop's. */
export function selectedServers(
  step: StepToolAccess | undefined,
  loop: LoopToolSettings | undefined,
): { ids: string[]; source: 'step' | 'loop' | 'none' } {
  if (step?.mcpServers) return { ids: step.mcpServers, source: 'step' };
  if (loop?.mcpServers) return { ids: loop.mcpServers, source: 'loop' };
  return { ids: [], source: 'none' };
}

export function resolveToolAccess(input: ToolAccessInput): ToolAccessResolution {
  if (input.harness === 'ollama')
    return { access: { configured: 'isolated', mcpServers: [] }, missing: [] };
  const harness = input.harness;
  const configured =
    input.step?.configured ??
    input.loop?.byHarness?.[harness]?.configured ??
    input.owner.byHarness[harness]?.configured ??
    PROCESS_TOOL_CONFIGURED;
  const selection = selectedServers(input.step, input.loop);
  const prefix =
    selection.source === 'step' ? 'config.tools.mcpServers.' : 'settings.tools.mcpServers.';
  const mcpServers: GatewayMcpServer[] = [];
  const missing: ToolAccessResolution['missing'] = [];
  for (const [index, id] of selection.ids.entries()) {
    const server = input.owner.mcpServers.find((candidate) => candidate.id === id);
    if (server) mcpServers.push(server);
    else missing.push({ id, path: prefix + index });
  }
  return { access: { configured, mcpServers }, missing };
}

/** The evidence a turn records for its resolved access: configured availability and server ids. */
export function toolEvidence(access: {
  configured: ToolConfigured;
  mcpServers: readonly GatewayMcpServer[];
}): TurnToolEvidence {
  return {
    configured: access.configured,
    mcpServers: access.mcpServers.map((server) => server.id),
  };
}

export function unknownServerMessage(id: string): string {
  return `MCP server "${id}" is not declared in Settings. Declare it under Settings, Tool access, or remove it from the selection.`;
}

/**
 * Tool access problems in a definition against the owner's tool settings: selected ids the
 * registry does not declare (the loop's list once, each step's own list per step), and fallback
 * entries that cannot run the step's resolved selection. Ollama is tool-free, so an Ollama fallback
 * of a step that selects servers, directly or from the loop, cannot run it. Every issue is an error:
 * it blocks publication and manual starts, and a running turn refuses it before any provider work.
 */
export function toolAccessIssues(
  definition: LoopDefinition,
  owner: OwnerToolSettings,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const declared = new Set(owner.mcpServers.map((server) => server.id));
  const loop = definition.settings.tools;
  for (const [index, id] of (loop?.mcpServers ?? []).entries())
    if (!declared.has(id))
      issues.push({
        code: 'MCP_SERVER_UNKNOWN',
        severity: 'error',
        message: unknownServerMessage(id),
        path: `settings.tools.mcpServers.${index}`,
      });
  for (const node of definition.nodes) {
    if (node.kind !== 'inference') continue;
    const { config } = node;
    for (const [index, id] of (config.tools?.mcpServers ?? []).entries())
      if (!declared.has(id) && config.harness !== 'ollama')
        issues.push({
          code: 'MCP_SERVER_UNKNOWN',
          severity: 'error',
          message: unknownServerMessage(id),
          nodeId: node.id,
          path: `config.tools.mcpServers.${index}`,
        });
    // The primary's own selection; an Ollama primary takes none, so its fallbacks inherit none.
    if (config.harness === 'ollama') continue;
    const selection = selectedServers(config.tools, loop);
    for (const [index, entry] of (config.fallback ?? []).entries())
      if (entry.harness === 'ollama' && selection.ids.length)
        issues.push({
          code: 'TOOL_ACCESS_UNSUPPORTED',
          severity: 'error',
          message: `Fallback ${index + 1} cannot run this step: Ollama is tool-free, but the step selects MCP servers${selection.source === 'loop' ? ' from the loop settings' : ''}.`,
          nodeId: node.id,
          path: `config.fallback.${index}.harness`,
        });
  }
  return issues;
}

/** Every server id a definition selects: its loop settings' list and each step's own list. */
export function definitionServerIds(
  definition: Pick<LoopDefinition, 'settings' | 'nodes'>,
): string[] {
  const ids = new Set(definition.settings.tools?.mcpServers ?? []);
  for (const node of definition.nodes)
    if (node.kind === 'inference')
      for (const id of node.config.tools?.mcpServers ?? []) ids.add(id);
  return [...ids];
}

/**
 * A run's tool pin narrowed to the servers its definitions select, across the subloop graph it
 * admits: only those definitions are kept. Configured availability is kept as pinned.
 */
export function narrowToolPin(
  pin: RunToolPin,
  definitions: readonly Pick<LoopDefinition, 'settings' | 'nodes'>[],
): RunToolPin {
  const selected = new Set(definitions.flatMap(definitionServerIds));
  const servers = (pin.servers ?? []).filter((server) => selected.has(server.id));
  return { byHarness: pin.byHarness, mcpServers: servers.map((server) => server.id), servers };
}

/** The owner tool settings a run pin resolves against: its pinned definitions only. */
export function pinnedToolSettings(pin: RunToolPin): OwnerToolSettings {
  return { byHarness: pin.byHarness, mcpServers: [...(pin.servers ?? [])] };
}
