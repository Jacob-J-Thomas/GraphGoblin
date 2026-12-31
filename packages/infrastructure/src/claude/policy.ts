import {
  claudePolicyIssues,
  HarnessOptionsSchema,
  type Effort,
  type HarnessOptions,
  type ClaudePolicy as ContractClaudePolicy,
} from '@graphgoblin/contracts';
import type { ResolvedToolAccess } from '@graphgoblin/engine';
import { claudeModelCapabilities } from './models.js';
export { CLAUDE_MODEL } from './models.js';
import { ClaudeHarnessError } from './errors.js';
export type ClaudePolicy = ContractClaudePolicy;
const unsupported = (message: string): never => {
  throw new ClaudeHarnessError('HARNESS_UNSUPPORTED_POLICY', message);
};
/** Native hosts whose launch policy has been qualified with the owner-installed CLI (#813). */
const QUALIFIED_PLATFORMS: readonly NodeJS.Platform[] = ['win32', 'darwin'];
export function isQualifiedClaudePlatform(platform: NodeJS.Platform): boolean {
  return QUALIFIED_PLATFORMS.includes(platform);
}
/**
 * Native Windows and macOS sandbox policy: no filesystem/OS sandbox and no prompt approvals. Both
 * platforms launch with identical arguments; only executable discovery and the child environment
 * differ. This is the readiness-probed base policy; a turn's tool access widens it with
 * {@link claudeLaunch}.
 */
export function claudePolicy(
  options: HarnessOptions,
  platform: NodeJS.Platform = process.platform,
): ClaudePolicy {
  if (!isQualifiedClaudePlatform(platform))
    unsupported('Claude policy is verified only on native Windows and macOS');
  const parsedOptions = HarnessOptionsSchema.safeParse(options);
  if (!parsedOptions.success) return unsupported('Claude policy configuration is invalid');
  const issue = claudePolicyIssues(parsedOptions.data)[0];
  if (issue) unsupported(issue.message);
  const readOnly = options.sandbox === 'read-only';
  return {
    sandbox: readOnly ? 'read-only' : 'danger-full-access',
    approval: 'never',
    permissionMode: 'dontAsk',
    tools: readOnly ? ['Read', 'Glob', 'Grep'] : ['Read', 'Glob', 'Grep', 'Edit', 'Write', 'Bash'],
    authMethod: 'claude.ai',
    boundary: readOnly ? 'builtin-tools' : 'unconfined',
    network: 'unconfined',
  };
}
export const SUPPRESSION_ARGS = [
  '--safe-mode',
  '--setting-sources',
  '',
  '--strict-mcp-config',
] as const;
/** `inherit`: the owner's user scope only, with every hook visible in the stream (#715). */
export const INHERIT_ARGS = ['--setting-sources', 'user', '--include-hook-events'] as const;
/** Built-in web tools that `webSearch: true` adds to either sandbox (#715). */
export const WEB_TOOLS = ['WebSearch', 'WebFetch'] as const;
/**
 * Built-ins `inherit` adds to either sandbox so configured skills and delegation stay usable
 * (ADR-0096 §1). The names are the ones Claude Code 2.1.358 advertises: `--tools Agent` and
 * `--tools Task` both advertise `Task`, which the model then calls as `Agent`.
 */
export const DELEGATION_TOOLS = ['Skill', 'Task'] as const;
/**
 * One turn's effective launch (#715, ADR-0096). `isolated` loads nothing the owner configured:
 * the sandbox's built-in tools, web tools when asked, and only the declared gateway servers.
 * `inherit` loads the owner's effective Claude configuration (settings, MCP servers, plugins,
 * skills, claude.ai connectors, instructions and hooks) and adds `Skill` and `Task` so skills and
 * sub-agents can run, while `--tools` still bounds every other built-in to the sandbox.
 */
export interface ClaudeLaunch {
  policy: ClaudePolicy;
  configured: ResolvedToolAccess['configured'];
  /** Exactly the built-in tools named in `--tools`. */
  builtins: readonly string[];
  /**
   * `dontAsk` with explicit allow rules when every tool is known before launch (isolated).
   * `bypassPermissions` in `inherit`, where configured servers are only known after start and
   * Claude allow rules cannot name all MCP tools (`mcp__*` allow rules are skipped); deny rules
   * still apply, and `--tools` still bounds the built-ins.
   */
  permissionMode: 'dontAsk' | 'bypassPermissions';
  /** Declared gateway server ids, in request order. */
  declared: readonly string[];
}
/** The turn's launch, refusing what this adapter cannot apply before any CLI work. */
export function claudeLaunch(
  options: HarnessOptions,
  tools: ResolvedToolAccess,
  platform: NodeJS.Platform = process.platform,
): ClaudeLaunch {
  const policy = claudePolicy(options, platform);
  if (tools.configured !== 'inherit' && tools.configured !== 'isolated')
    unsupported('Claude tool access configuration is invalid');
  const declared = tools.mcpServers.map((server) => server.id);
  if (new Set(declared).size !== declared.length)
    throw new ClaudeHarnessError(
      'HARNESS_INVALID_CONFIGURATION',
      'Claude declared MCP server ids must be unique',
    );
  return {
    policy,
    configured: tools.configured,
    builtins: [
      ...policy.tools,
      ...(tools.configured === 'inherit' ? DELEGATION_TOOLS : []),
      ...(options.webSearch === true ? WEB_TOOLS : []),
    ],
    permissionMode: tools.configured === 'inherit' ? 'bypassPermissions' : 'dontAsk',
    declared,
  };
}
/** Session inputs a launch may add; each is absent unless the turn needs it. */
export interface ClaudeLaunchInputs {
  /** Private per-turn `--mcp-config` file holding the declared servers. */
  mcpConfig?: string;
  /** Session `--settings` JSON, used only to exclude GraphGoblin's own plugin in `inherit`. */
  settings?: string;
  /** Rendered step instructions, appended to Claude's system prompt. */
  instructions?: string;
}
/**
 * Launch arguments before the model, effort and transport options. The isolated launch without
 * declared servers is the readiness-probed launch. `--safe-mode` also ignores `--mcp-config`
 * servers (natively qualified on 2.1.358), so an isolated launch with declared servers replaces
 * it with the narrower suppressions it still needs: no user, project or local settings, only the
 * declared MCP servers, and (in the environment) no claude.ai connectors or automatic memory.
 *
 * `inherit` loads the owner's user scope only (`--setting-sources user`). Print mode has no
 * workspace trust check, so the working directory's `.claude/settings*.json`, `.mcp.json`,
 * `CLAUDE.md`, skills, agents and commands, which an earlier step or a cloned folder could have
 * written, never start servers, run hooks or add instructions (natively qualified on 2.1.358).
 * `--include-hook-events` puts every inherited hook in the stream, so the fallback guard sees it.
 */
export function launchArgs(launch: ClaudeLaunch, inputs: ClaudeLaunchInputs = {}): string[] {
  const readOnly = launch.policy.sandbox === 'read-only';
  const isolated = launch.configured === 'isolated';
  const allowed = isolated
    ? [
        ...launch.builtins
          .filter((tool) => !readOnly || (WEB_TOOLS as readonly string[]).includes(tool))
          .map((tool) => (tool === 'Bash' ? 'Bash(*)' : tool)),
        ...launch.declared.map((id) => `mcp__${id}__*`),
      ]
    : [];
  return [
    ...(isolated
      ? inputs.mcpConfig === undefined
        ? SUPPRESSION_ARGS
        : ['--setting-sources', '', '--strict-mcp-config']
      : INHERIT_ARGS),
    ...(isolated && readOnly ? ['--restricted'] : []),
    ...(inputs.mcpConfig === undefined ? [] : ['--mcp-config', inputs.mcpConfig]),
    ...(inputs.settings === undefined ? [] : ['--settings', inputs.settings]),
    '--tools',
    launch.builtins.join(','),
    '--permission-mode',
    launch.permissionMode,
    ...(allowed.length ? ['--allowedTools', allowed.join(',')] : []),
    '--permission-prompts',
    'none',
    ...(inputs.instructions === undefined ? [] : ['--append-system-prompt', inputs.instructions]),
  ];
}
/** The readiness probe's launch: the isolated base policy with no web tools or servers. */
export function policyArgs(policy: ClaudePolicy): string[] {
  return launchArgs({
    policy,
    configured: 'isolated',
    builtins: policy.tools,
    permissionMode: 'dontAsk',
    declared: [],
  });
}
/** Validate already resolved settings; inheritance belongs exclusively to the shared engine resolver. */
export function resolvedClaudeSettings(input: { model?: string; effort?: Effort }): {
  model: string;
  effort: Effort;
} {
  const { model, effort } = input;
  const entry = claudeModelCapabilities().find((entry) => entry.model === model);
  if (!entry)
    throw new ClaudeHarnessError(
      'HARNESS_INVALID_CONFIGURATION',
      'Claude model must be the explicit supported catalog model',
    );
  if (effort === undefined || !entry.efforts.includes(effort))
    throw new ClaudeHarnessError('HARNESS_INVALID_CONFIGURATION', 'Claude effort is unsupported');
  return { model: entry.model, effort };
}
