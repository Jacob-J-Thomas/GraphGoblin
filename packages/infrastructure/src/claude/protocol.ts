import { StringDecoder } from 'node:string_decoder';
import type { Effort, JsonSchema, Usage } from '@graphgoblin/contracts';
import { COMMAND_PREVIEW_MAX } from '@graphgoblin/contracts';
import type { HarnessEvent, HarnessItem, HarnessResult } from '@graphgoblin/engine';
import type { ReportedMcpServer } from '@graphgoblin/contracts';
import {
  CLAUDE_RECOVERY_HINT,
  ClaudeHarnessError,
  claudeDiagnosticName,
  protocolError,
} from './errors.js';
import type { ClaudeLaunch, ClaudePolicy } from './policy.js';
type ObjectValue = Record<string, unknown>;
const object = (value: unknown): value is ObjectValue =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const SESSION = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
export function validClaudeSessionId(value: unknown): value is string {
  return typeof value === 'string' && SESSION.test(value);
}
export function authCategory(text: string): 'claude.ai' | null {
  try {
    const value: unknown = JSON.parse(text);
    return object(value) && value.authMethod === 'claude.ai' ? 'claude.ai' : null;
  } catch {
    return null;
  }
}
const REQUIRED_FLAGS = [
  '--safe-mode',
  '--restricted',
  '--setting-sources',
  '--strict-mcp-config',
  '--tools',
  '--allowedTools',
  '--permission-mode',
  '--permission-prompts',
  '--effort',
  '--json-schema',
  '--output-format',
  '--input-format',
  '--model',
  '--verbose',
  '--print',
  '--no-session-persistence',
  '--resume',
  // #715: declared servers, GraphGoblin plugin exclusion and step instructions.
  '--mcp-config',
  '--settings',
  '--append-system-prompt',
  '--include-hook-events',
];
/**
 * The release every launch path was natively qualified on: marker metadata and the
 * non-inferencing shouldQuery probe since 2.1.326, tool access, the MCP status gate and the
 * inherited user scope since 2.1.358 (#715).
 */
export const MINIMUM_CLAUDE_VERSION = '2.1.358';
export const CLAUDE_INITIALIZE_ID = 'graphgoblin-initialize';
/** Asks the CLI for MCP server status before the prompt is released (#715). */
export const CLAUDE_MCP_STATUS_ID = 'graphgoblin-mcp-status';
/** Both turns and probes ask the same native process for Claude-authored command provenance. */
export function claudeInput(prompt: string, probe = false): string {
  return (
    [
      {
        type: 'control_request',
        request_id: CLAUDE_INITIALIZE_ID,
        request: { subtype: 'initialize' },
      },
      {
        type: 'user',
        session_id: '',
        parent_tool_use_id: null,
        ...(probe ? { shouldQuery: false } : {}),
        // Ordinary noninteractive whitespace also refuses inference if shouldQuery is absent.
        // Empty strings can mean continuation; synthetic/meta input bypasses that second guard.
        message: { role: 'user', content: probe ? ' ' : prompt },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n'
  );
}
/**
 * Gated input for a turn with declared servers (#715): the initialize and MCP status requests go
 * first, and the prompt record ({@link claudePromptRecord}) is written only after every declared
 * server reported `connected`. A refused turn closes the input without it, so nothing is
 * submitted.
 */
export function claudeGateInput(): string {
  return (
    [
      {
        type: 'control_request',
        request_id: CLAUDE_INITIALIZE_ID,
        request: { subtype: 'initialize' },
      },
      {
        type: 'control_request',
        request_id: CLAUDE_MCP_STATUS_ID,
        request: { subtype: 'mcp_status' },
      },
    ]
      .map((record) => JSON.stringify(record))
      .join('\n') + '\n'
  );
}
/** The prompt record released after the gate; the same record {@link claudeInput} sends. */
export function claudePromptRecord(prompt: string): string {
  return claudeInput(prompt).split('\n')[1]! + '\n';
}
/** Only retain the numeric identity, never arbitrary executable output in public diagnostics. */
export function installedClaudeVersion(text: string): string | undefined {
  return /^(\d{1,6}\.\d{1,6}\.\d{1,6})(?:\s|$)/.exec(text.trim())?.[1];
}
/** Newer releases must still advertise every capability required by the launch policy. */
export function verifyInstalledCapabilities(versionText: string, helpText: string): string {
  const version = installedClaudeVersion(versionText);
  // Each message is one detail sentence; preflight appends the next step.
  if (!version)
    throw new ClaudeHarnessError(
      'HARNESS_UNSUPPORTED_POLICY',
      'Claude CLI version could not be identified.',
    );
  const parts = version.split('.').map(Number);
  const minimum = MINIMUM_CLAUDE_VERSION.split('.').map(Number);
  const difference = parts.map((part, index) => part - minimum[index]!).find((part) => part !== 0);
  if (difference !== undefined && difference < 0)
    throw new ClaudeHarnessError(
      'HARNESS_UNSUPPORTED_POLICY',
      `Claude CLI ${version} is older than the minimum version ${MINIMUM_CLAUDE_VERSION}.`,
    );
  const advertisedFlags = helpText.split(/\s+/).map((token) => token.replace(/,$/, ''));
  const missing = REQUIRED_FLAGS.filter((flag) => !advertisedFlags.includes(flag));
  if (missing.length)
    throw new ClaudeHarnessError(
      'HARNESS_UNSUPPORTED_POLICY',
      `Claude CLI ${version} does not list required options: ${missing.join(', ')}.`,
    );
  return version;
}
/** Bounded UTF-8 JSONL; parsing never retains invalid source text in an error. */
export class JsonLines {
  private readonly decoder = new StringDecoder('utf8');
  private pending = '';
  constructor(private readonly maxLineBytes = 1024 * 1024) {}
  push(chunk: Buffer): ObjectValue[] {
    this.pending += this.decoder.write(chunk);
    return this.consume(false);
  }
  finish(): ObjectValue[] {
    this.pending += this.decoder.end();
    return this.consume(true);
  }
  private consume(final: boolean): ObjectValue[] {
    const records: ObjectValue[] = [];
    let end = this.pending.indexOf('\n');
    while (end !== -1) {
      const line = this.pending.slice(0, end).replace(/\r$/, '');
      this.pending = this.pending.slice(end + 1);
      if (line.trim()) records.push(this.parse(line));
      end = this.pending.indexOf('\n');
    }
    if (Buffer.byteLength(this.pending) > this.maxLineBytes)
      throw new ClaudeHarnessError(
        'HARNESS_OUTPUT_LIMIT',
        'Claude output line exceeds the configured limit',
      );
    if (final && this.pending.trim()) {
      records.push(this.parse(this.pending));
      this.pending = '';
    }
    return records;
  }
  private parse(line: string): ObjectValue {
    if (Buffer.byteLength(line) > this.maxLineBytes)
      throw new ClaudeHarnessError(
        'HARNESS_OUTPUT_LIMIT',
        'Claude output line exceeds the configured limit',
      );
    try {
      const parsed: unknown = JSON.parse(line);
      if (!object(parsed)) throw protocolError();
      return parsed;
    } catch {
      throw protocolError();
    }
  }
}
const policyError = (message: string): ClaudeHarnessError =>
  new ClaudeHarnessError('HARNESS_UNSUPPORTED_POLICY', `${message}. ${CLAUDE_RECOVERY_HINT}`);
const bounded = (text: string, max = 200) => text.replace(/\s+/g, ' ').trim().slice(0, max);
const outputText = (value: unknown): string => {
  if (typeof value !== 'string') throw protocolError();
  if (value.length > 512 * 1024)
    throw new ClaudeHarnessError(
      'HARNESS_OUTPUT_LIMIT',
      'Claude text exceeds the configured limit',
    );
  return value;
};
function usageFrom(value: unknown): Usage {
  if (!object(value)) throw protocolError();
  const n = (key: string, required = false): number => {
    const number = value[key];
    if (number === undefined && !required) return 0;
    if (typeof number !== 'number' || !Number.isSafeInteger(number) || number < 0)
      throw protocolError();
    return number;
  };
  const cachedInputTokens = n('cache_read_input_tokens');
  return {
    inputTokens: n('input_tokens', true) + n('cache_creation_input_tokens') + cachedInputTokens,
    outputTokens: n('output_tokens', true),
    cachedInputTokens,
    reasoningOutputTokens: 0,
  };
}
/** Classify documented native category/status fields; never inspect provider message text. */
function nativeFailure(category: unknown, status?: unknown): ClaudeHarnessError {
  if (category === 'authentication_failed' || status === 401 || status === 403)
    return new ClaudeHarnessError('HARNESS_NOT_AUTHENTICATED', 'Claude authentication failed');
  if (category === 'quota_exceeded' || category === 'usage_limit')
    return new ClaudeHarnessError(
      'HARNESS_QUOTA_EXHAUSTED',
      'Claude account quota exhausted; check the account allowance and retry when it resets',
    );
  if (category === 'rate_limit' || status === 429)
    return new ClaudeHarnessError(
      'HARNESS_QUOTA_EXHAUSTED',
      'Claude account rate limit reached',
      true,
    );
  const transient =
    category === 'server_error' ||
    (typeof status === 'number' && Number.isInteger(status) && status >= 500 && status <= 599);
  return new ClaudeHarnessError(
    transient ? 'HARNESS_TRANSPORT_FAILED' : 'HARNESS_TURN_FAILED',
    transient
      ? 'Claude connection or provider service failed; check connectivity and retry'
      : 'Claude turn failed',
    transient,
  );
}
export interface ClaudePolicyEvidence extends ClaudePolicy {
  advertisedPluginCount: number;
  advertisedSkillCount: number;
  builtinPlugins: string[];
  builtinSkills: string[];
}
/** The tool access a launch requested; defaults to the isolated base policy. */
export type ClaudeAccess = Pick<
  ClaudeLaunch,
  'configured' | 'builtins' | 'permissionMode' | 'declared'
>;
export interface ClaudeAccumulatorOptions {
  policy: ClaudePolicy;
  /** #715: the turn's launch; absent means the isolated base policy (readiness probes). */
  access?: ClaudeAccess;
  /** #715: the prompt waits for an MCP status reply that shows every declared server connected. */
  gate?: true;
  model: string;
  effort?: Effort;
  mode: 'fresh' | 'resumed';
  resumeId?: string;
  schema?: JsonSchema;
  /** Native shouldQuery:false initialization: no assistant content or nonzero usage is allowed. */
  probe?: true;
}
/** GraphGoblin's own Claude plugin (apps/plugin-claude), excluded inside loop turns (ADR-0096 §2). */
export const GRAPHGOBLIN_PLUGIN = 'graphgoblin';
const ownPluginPrefix = GRAPHGOBLIN_PLUGIN + ':';
const ownPluginError = (where: string): ClaudeHarnessError =>
  new ClaudeHarnessError(
    'HARNESS_UNSUPPORTED_POLICY',
    `GraphGoblin's own Claude plugin loaded inside a loop turn (${where}); disable it for the gateway's account or use isolated tool access`,
  );
/** Claude's MCP tool prefix for a server name: characters outside [A-Za-z0-9_-] become `_`. */
export function mcpToolPrefix(server: string): string {
  return `mcp__${server.replace(/[^A-Za-z0-9_-]/g, '_')}__`;
}
/** Most MCP servers one turn may report, as the turn tool evidence admits. */
const MAX_REPORTED_SERVERS = 256;
/** Most tools one init may advertise. */
const MAX_ADVERTISED_TOOLS = 4096;
/**
 * Call names that stand for an advertised tool under another name. Claude Code 2.1.358 advertises
 * its delegation tool as `Task` in init (also for `--tools Agent`), while the model calls it
 * `Agent` (natively observed). Only an advertised `Task` admits an `Agent` call.
 */
const TOOL_CALL_ALIASES: Readonly<Record<string, string>> = Object.freeze({ Agent: 'Task' });
/** Most models one inherited result may report, the requested model and sub-agents' models. */
const MAX_REPORTED_MODELS = 16;
/**
 * Validated provider MCP status: name and status only. Server configuration, environment,
 * arguments, URLs, tool lists and errors are never read or retained.
 */
function reportedServers(value: unknown, invalid: () => ClaudeHarnessError): ReportedMcpServer[] {
  if (!Array.isArray(value) || value.length > MAX_REPORTED_SERVERS) throw invalid();
  const servers: ReportedMcpServer[] = [];
  const names = new Set<string>();
  for (const entry of value) {
    if (
      !object(entry) ||
      typeof entry.name !== 'string' ||
      !entry.name ||
      entry.name.length > 256 ||
      typeof entry.status !== 'string' ||
      !entry.status ||
      entry.status.length > 64 ||
      names.has(entry.name)
    )
      throw invalid();
    names.add(entry.name);
    servers.push({ name: entry.name, status: entry.status });
  }
  return servers;
}
/** A hook lifecycle or plugin installation record. */
function inheritedActionRecord(record: ObjectValue): boolean {
  return (
    record.type === 'system' &&
    typeof record.subtype === 'string' &&
    ['hook_started', 'hook_response', 'hook_progress', 'plugin_install'].includes(record.subtype)
  );
}
/** Init identifies the session; only assistant content or a successful result proves consumption. */
export class ClaudeAccumulator {
  private submitted = false;
  private id: string | undefined;
  private bootstrapId: string | undefined;
  private completed: HarnessResult | undefined;
  private readonly items: HarnessItem[] = [];
  private readonly toolIds = new Map<string, string>();
  private serial = 0;
  private evidence: ClaudePolicyEvidence | undefined;
  private builtinCommands = new Set<string>();
  private initializedCommands = false;
  /** Exactly the tools init advertised for this session (#715). */
  private advertised = new Set<string>();
  private readonly access: ClaudeAccess;
  private gateReported = false;
  /** Inherited hook ids and the item each reports under. */
  private readonly hookItems = new Map<string, string>();
  constructor(private readonly options: ClaudeAccumulatorOptions) {
    this.access = options.access ?? {
      configured: 'isolated',
      builtins: options.policy.tools,
      permissionMode: 'dontAsk',
      declared: [],
    };
  }
  /** True once the MCP status reply showed every declared server connected (#715). */
  get gateOpen(): boolean {
    return this.gateReported;
  }
  private get inherit(): boolean {
    return this.access.configured === 'inherit';
  }
  get policyEvidence(): ClaudePolicyEvidence {
    if (!this.evidence) throw protocolError();
    return this.evidence;
  }
  push(record: ObjectValue): HarnessEvent[] {
    if (this.completed) {
      // An inherited hook can report after the result: a SessionEnd hook runs at teardown and an
      // async hook's response lands late (review P2-B). It is still reported as a non-inert
      // progress item, but the completed outcome (text, usage, structured output and transcript)
      // stays as it was. Any other record after the result is still a protocol failure.
      if (this.inherit && inheritedActionRecord(record)) return this.inheritedAction(record);
      throw protocolError(record);
    }
    if (
      record.type === 'control_response' &&
      this.options.gate &&
      object(record.response) &&
      record.response.request_id === CLAUDE_MCP_STATUS_ID
    )
      return this.mcpStatus(record);
    if (record.type === 'control_response') return this.initializeCommands(record);
    if (record.type === 'system' && record.subtype === 'init') return this.initialize(record);
    if (inheritedActionRecord(record)) {
      // Inherited hooks and plugin installs are the owner's configuration, and they can act: each
      // becomes a non-inert item, so the fallback guard counts it as a possible effect.
      if (this.inherit) return this.inheritedAction(record);
      throw policyError(
        `Claude hooks and plugin installation cannot run under this launch policy (record system/${claudeDiagnosticName(record.subtype)})`,
      );
    }
    if (record.type === 'system' && record.subtype === 'commands_changed')
      return this.commandsChanged(record);
    if (record.type === 'system' && record.subtype === 'ui_invalidate')
      return this.uiInvalidate(record);
    if (!this.id) throw protocolError(record);
    if (record.type === 'assistant' && record.error !== undefined)
      throw nativeFailure(record.error);
    if (record.type === 'assistant') {
      if (this.options.probe)
        throw policyError('Claude launch check unexpectedly started inference');
      const events = this.assistant(record);
      return events.length ? [...this.accepted('claude.assistant'), ...events] : events;
    }
    if (record.type === 'user') return this.toolResults(record);
    if (record.type === 'result') return this.complete(record);
    // Other post-init records carry no stored execution evidence, including future status events.
    return [];
  }
  finish(): HarnessResult {
    if (!this.completed) throw protocolError();
    return this.completed;
  }
  /**
   * An inherited hook or plugin install, as a possible effect (#715). Only the hook event and the
   * outcome word are kept, never the hook's name, command, output or exit details.
   */
  private inheritedAction(record: ObjectValue): HarnessEvent[] {
    if (record.subtype === 'plugin_install')
      return [
        this.item({
          type: 'other',
          summary: 'Claude plugin installation',
          detail: { kind: 'plugin-install' },
        }),
      ];
    const hookId =
      typeof record.hook_id === 'string' && record.hook_id && record.hook_id.length <= 128
        ? record.hook_id
        : undefined;
    const known = hookId === undefined ? undefined : this.hookItems.get(hookId);
    if (record.subtype === 'hook_progress' && known !== undefined) return [];
    const event = claudeDiagnosticName(record.hook_event);
    const response = record.subtype === 'hook_response';
    const outcome = response ? claudeDiagnosticName(record.outcome) : undefined;
    const id = known ?? 'claude-hook-' + String(++this.serial);
    if (hookId !== undefined && known === undefined) {
      if (this.hookItems.size >= 1000) throw protocolError(record);
      this.hookItems.set(hookId, id);
    }
    return [
      this.item(
        {
          type: 'other',
          summary: `Claude hook ${event}` + (response ? ` ${outcome}` : ''),
          status: response ? (record.outcome === 'success' ? 'ok' : 'failed') : 'running',
          detail: { kind: 'hook', event, ...(outcome === undefined ? {} : { outcome }) },
        },
        id,
      ),
    ];
  }
  /** UI cache invalidation is metadata, never session, prompt-delivery or execution evidence. */
  private uiInvalidate(record: ObjectValue): HarnessEvent[] {
    if (
      typeof record.event !== 'string' ||
      !record.event ||
      record.event.length > 100 ||
      !validClaudeSessionId(record.uuid) ||
      !validClaudeSessionId(record.session_id)
    )
      throw protocolError(record);
    const expected = this.id ?? this.bootstrapId;
    if (expected !== undefined && expected !== record.session_id) throw protocolError(record);
    if (!this.id) this.bootstrapId = record.session_id;
    return [];
  }
  /** Documented command-cache metadata carries no execution evidence and may precede native init. */
  private commandsChanged(record: ObjectValue): HarnessEvent[] {
    if (
      !validClaudeSessionId(record.session_id) ||
      !validClaudeSessionId(record.uuid) ||
      !Array.isArray(record.commands)
    )
      throw protocolError();
    const expected = this.id ?? this.bootstrapId;
    if (expected !== undefined && expected !== record.session_id) throw protocolError();
    this.builtinCommands = this.commandNames(record.commands);
    if (!this.id) this.bootstrapId = record.session_id;
    return [];
  }
  private commandNames(commands: unknown[]): Set<string> {
    if (commands.length > 1000) throw protocolError();
    const names = new Set<string>();
    for (const command of commands) {
      if (
        !object(command) ||
        typeof command.name !== 'string' ||
        !command.name ||
        command.name.length > 100 ||
        typeof command.description !== 'string' ||
        command.description.length > 16384 ||
        typeof command.argumentHint !== 'string' ||
        command.argumentHint.length > 1000 ||
        (command.aliases !== undefined &&
          (!Array.isArray(command.aliases) ||
            command.aliases.some((alias) => typeof alias !== 'string' || alias.length > 100)))
      )
        throw protocolError();
      if (command.name.startsWith(ownPluginPrefix)) throw ownPluginError('command metadata');
      if (command.builtin !== true) {
        // Inherited skills and commands are the owner's configuration, not built-ins.
        if (this.inherit) continue;
        throw policyError(
          `Claude command metadata includes an unverified customization: ${claudeDiagnosticName(command.name)}`,
        );
      }
      names.add(command.name);
    }
    return names;
  }
  private initializeCommands(record: ObjectValue): HarnessEvent[] {
    const response = record.response;
    if (
      this.initializedCommands ||
      this.id ||
      !object(response) ||
      response.subtype !== 'success' ||
      response.request_id !== CLAUDE_INITIALIZE_ID ||
      !object(response.response) ||
      !Array.isArray(response.response.commands)
    )
      throw protocolError(record);
    this.builtinCommands = this.commandNames(response.response.commands);
    this.initializedCommands = true;
    return [];
  }
  /**
   * Declared servers must be connected, and must be the ones GraphGoblin declared: a reported
   * server of that name from another source (a configured server) is a collision. `where` names
   * the record for diagnostics.
   */
  private checkDeclared(entries: unknown[], reported: ReportedMcpServer[], where: string): void {
    for (const id of this.access.declared) {
      const index = reported.findIndex((server) => server.name === id);
      const source = index === -1 ? undefined : (entries[index] as ObjectValue).source;
      if (typeof source === 'string' && source !== 'dynamic')
        throw new ClaudeHarnessError(
          'HARNESS_INVALID_CONFIGURATION',
          `Claude declared MCP server ${id} collides with a configured MCP server of the same name; rename the gateway server`,
        );
      const status = index === -1 ? 'missing' : reported[index]!.status;
      if (status !== 'connected')
        throw new ClaudeHarnessError(
          'HARNESS_INVALID_CONFIGURATION',
          `Claude declared MCP server ${id} did not connect (${where} status ${claudeDiagnosticName(status)}); check the server's command, arguments and startup time`,
        );
    }
  }
  /** Reported servers must be declared (isolated) and must never be GraphGoblin's own plugin. */
  private checkReported(reported: ReportedMcpServer[]): void {
    for (const server of reported) {
      if (server.name.startsWith(`plugin:${GRAPHGOBLIN_PLUGIN}:`))
        throw ownPluginError('MCP server');
      if (!this.inherit && !this.access.declared.includes(server.name))
        throw policyError('Claude reported an MCP server that was not declared');
    }
  }
  /** The pre-prompt MCP status reply of a gated turn (#715). */
  private mcpStatus(record: ObjectValue): HarnessEvent[] {
    const response = record.response as ObjectValue;
    if (this.gateReported || this.id) throw protocolError(record);
    if (response.subtype !== 'success')
      throw new ClaudeHarnessError(
        'HARNESS_CLI_INCOMPATIBLE',
        `Claude CLI did not report MCP server status before the turn. ${CLAUDE_RECOVERY_HINT}`,
      );
    const body = response.response;
    const entries = object(body) ? body.mcpServers : undefined;
    const invalid = () => policyError('Claude MCP server status metadata is invalid');
    const reported = reportedServers(entries, invalid);
    this.checkReported(reported);
    this.checkDeclared(entries as unknown[], reported, 'startup');
    this.gateReported = true;
    return [];
  }
  private initialize(record: ObjectValue): HarnessEvent[] {
    if (this.id) throw protocolError(record);
    if (!this.initializedCommands)
      throw policyError('Claude built-in command provenance is missing');
    if (this.options.gate && !this.gateReported) throw protocolError(record);
    if (!validClaudeSessionId(record.session_id)) throw protocolError(record);
    if (this.bootstrapId !== undefined && this.bootstrapId !== record.session_id)
      throw protocolError(record);
    if (this.options.resumeId !== undefined && record.session_id !== this.options.resumeId)
      throw new ClaudeHarnessError(
        'HARNESS_PROTOCOL_ERROR',
        `Claude resumed session does not match the requested session. ${CLAUDE_RECOVERY_HINT}`,
      );
    const expectedBuiltins =
      this.options.schema === undefined
        ? this.access.builtins
        : [...this.access.builtins, 'StructuredOutput'];
    const tools = record.tools,
      plugins = record.plugins,
      skills = record.skills,
      mcp = record.mcp_servers;
    if (
      record.model !== this.options.model ||
      record.permissionMode !== this.access.permissionMode ||
      record.apiKeySource !== 'none' ||
      !Array.isArray(mcp)
    )
      throw policyError(
        'Claude effective model/auth/tool/customization policy differs from the requested policy',
      );
    const reported = reportedServers(mcp, () =>
      policyError('Claude MCP server policy metadata is invalid'),
    );
    this.checkReported(reported);
    this.checkDeclared(mcp, reported, 'init');
    if (
      !Array.isArray(tools) ||
      tools.length > MAX_ADVERTISED_TOOLS ||
      !tools.every((tool): tool is string => typeof tool === 'string')
    )
      throw policyError('Claude tool policy metadata is invalid');
    const prefixes = reported.map((server) => mcpToolPrefix(server.name));
    let builtinCount = 0;
    for (const tool of tools) {
      // MCP tools are admitted only under a reported server's prefix; every other advertised
      // tool is a built-in and must be one the launch named.
      const admitted = tool.startsWith('mcp__')
        ? prefixes.some((prefix) => tool.startsWith(prefix) && tool.length > prefix.length)
        : expectedBuiltins.includes(tool);
      if (!admitted)
        throw policyError(`Claude advertised an unexpected tool: ${claudeDiagnosticName(tool)}`);
      if (!tool.startsWith('mcp__')) builtinCount += 1;
    }
    if (builtinCount !== expectedBuiltins.length || new Set(tools).size !== tools.length)
      throw policyError('Claude advertised tool set differs from the requested policy');
    if (!Array.isArray(plugins) || plugins.length > 1000)
      throw policyError('Claude plugin policy metadata is invalid');
    const builtinPlugins: string[] = [];
    for (const plugin of plugins) {
      if (
        !object(plugin) ||
        typeof plugin.name !== 'string' ||
        !plugin.name ||
        plugin.name.length > 100 ||
        /\s/.test(plugin.name)
      )
        throw policyError('Claude plugin policy metadata is invalid');
      if (plugin.name === GRAPHGOBLIN_PLUGIN) throw ownPluginError('plugin');
      if (plugin.path !== 'builtin' || plugin.source !== plugin.name + '@builtin') {
        // Inherited plugins are the owner's configuration; their paths are never retained.
        if (this.inherit) continue;
        throw policyError(
          `Claude advertised a plugin without built-in provenance: ${claudeDiagnosticName(plugin.name)}`,
        );
      }
      builtinPlugins.push(plugin.name);
    }
    if (!Array.isArray(skills) || skills.length > 1000)
      throw policyError('Claude skill policy metadata is invalid');
    const builtinSkills: string[] = [];
    for (const skill of skills) {
      if (typeof skill !== 'string') throw policyError('Claude skill policy metadata is invalid');
      if (skill.startsWith(ownPluginPrefix)) throw ownPluginError('skill');
      if (!this.builtinCommands.has(skill)) {
        if (this.inherit) continue;
        throw policyError(
          `Claude advertised a skill without built-in provenance: ${claudeDiagnosticName(skill)}`,
        );
      }
      builtinSkills.push(skill);
    }
    this.id = record.session_id;
    this.advertised = new Set(tools);
    this.evidence = {
      ...this.options.policy,
      advertisedPluginCount: plugins.length,
      advertisedSkillCount: skills.length,
      builtinPlugins,
      builtinSkills,
    };
    const mcpTools = tools.length - builtinCount;
    // Launch and policy evidence the adapter reports about itself: never an action.
    const item: HarnessItem = {
      id: 'claude-policy',
      type: 'other',
      inert: true,
      summary:
        'Claude account login; ' +
        (this.options.policy.boundary === 'builtin-tools'
          ? 'read-only built-in tools; no OS sandbox'
          : 'full access; commands unconfined') +
        (this.inherit ? '; configured tools inherited' : ''),
      detail: {
        sandbox: this.evidence.sandbox,
        approval: this.evidence.approval,
        permissionMode: this.access.permissionMode,
        tools: [...this.access.builtins],
        structuredOutputCarrier: this.options.schema === undefined ? null : 'StructuredOutput',
        authMethod: this.evidence.authMethod,
        inputTransport: 'stream-json',
        promptDeliveryProof: 'assistant-or-result',
        requestedModel: this.options.model,
        requestedEffort: this.options.effort ?? null,
        effectiveEffort: null,
        boundary: this.evidence.boundary,
        network: this.evidence.network,
        configuredTools: this.access.configured,
        advertisedMcpToolCount: mcpTools,
        advertisedPluginCount: this.evidence.advertisedPluginCount,
        advertisedSkillCount: this.evidence.advertisedSkillCount,
        builtinPlugins: [...this.evidence.builtinPlugins],
        builtinSkills: [...this.evidence.builtinSkills],
      },
    };
    this.items.push(item);
    // MCP status is reported whenever this launch can load MCP servers; the safe-mode isolated
    // launch cannot, so it reports nothing.
    const canLoadMcp = this.inherit || this.access.declared.length > 0;
    return [
      { type: 'session', sessionId: this.id, mode: this.options.mode },
      ...(canLoadMcp ? [{ type: 'tools' as const, reported }] : []),
      { type: 'item', item },
    ];
  }
  private accepted(marker: 'claude.assistant' | 'claude.result'): HarnessEvent[] {
    if (this.submitted) return [];
    this.submitted = true;
    return [{ type: 'submitted', marker }];
  }
  private item(item: Omit<HarnessItem, 'id'>, id?: string): HarnessEvent {
    if (this.items.length >= 10000)
      throw new ClaudeHarnessError(
        'HARNESS_OUTPUT_LIMIT',
        'Claude transcript exceeds the configured item limit',
      );
    const next = { ...item, id: id ?? 'claude-' + String(++this.serial) };
    this.items.push(next);
    return { type: 'item', item: next };
  }
  /** The pinned native schema carrier is metadata transport, not an execution capability. */
  private isOutputCarrier(tool: string): boolean {
    return this.options.schema !== undefined && tool === 'StructuredOutput';
  }
  private assistant(record: ObjectValue): HarnessEvent[] {
    if (!object(record.message) || !Array.isArray(record.message.content)) throw protocolError();
    const events: HarnessEvent[] = [];
    for (const content of record.message.content) {
      if (!object(content)) throw protocolError();
      if (content.type === 'text' || content.type === 'thinking') {
        const text = outputText(content.type === 'text' ? content.text : content.thinking);
        events.push(
          this.item({
            type: content.type === 'text' ? 'message' : 'reasoning',
            summary: bounded(text),
            detail: { text: text.slice(0, 16 * 1024) },
          }),
        );
      } else if (content.type === 'tool_use') {
        // Exactly the tools this session advertised; the carrier is advertised only with a schema.
        if (
          typeof content.name !== 'string' ||
          !this.advertised.has(TOOL_CALL_ALIASES[content.name] ?? content.name) ||
          (content.name === 'StructuredOutput' && !this.isOutputCarrier(content.name))
        )
          throw policyError(
            `Claude attempted an unavailable tool: ${claudeDiagnosticName(content.name)}`,
          );
        if (
          typeof content.id !== 'string' ||
          !content.id ||
          this.toolIds.has(content.id) ||
          !object(content.input)
        )
          throw protocolError();
        this.toolIds.set(content.id, content.name);
        if (this.isOutputCarrier(content.name)) {
          events.push(
            this.item(
              {
                type: 'other',
                summary: 'Claude structured output',
                status: 'running',
                // The answer's carrier, not an action.
                inert: true,
                detail: { carrier: 'StructuredOutput', kind: 'schema-output' },
              },
              content.id,
            ),
          );
          continue;
        }
        const file =
          typeof content.input.file_path === 'string'
            ? bounded(content.input.file_path)
            : undefined;
        const command =
          content.name === 'Bash' && typeof content.input.command === 'string'
            ? bounded(content.input.command, COMMAND_PREVIEW_MAX)
            : undefined;
        events.push(
          this.item(
            {
              type:
                content.name === 'Bash'
                  ? 'command'
                  : ['Write', 'Edit'].includes(content.name)
                    ? 'file-change'
                    : 'tool-call',
              summary: content.name + (file ? ' ' + file : ''),
              status: 'running',
              ...(command !== undefined ? { commandPreview: command } : {}),
              detail: {
                tool: content.name,
                ...(file ? { file } : {}),
                ...(command !== undefined ? { command } : {}),
              },
            },
            content.id,
          ),
        );
      }
    }
    return events;
  }
  private toolResults(record: ObjectValue): HarnessEvent[] {
    if (!object(record.message) || !Array.isArray(record.message.content)) throw protocolError();
    const events: HarnessEvent[] = [];
    for (const content of record.message.content) {
      if (!object(content)) throw protocolError();
      if (content.type !== 'tool_result') continue;
      if (typeof content.tool_use_id !== 'string' || !this.toolIds.has(content.tool_use_id))
        throw protocolError();
      if (Object.hasOwn(content, 'is_error') && typeof content.is_error !== 'boolean')
        throw protocolError();
      const tool = this.toolIds.get(content.tool_use_id)!;
      this.toolIds.delete(content.tool_use_id);
      const failed = content.is_error === true;
      if (this.isOutputCarrier(tool)) {
        events.push(
          this.item(
            {
              type: 'other',
              summary: 'Claude structured output' + (failed ? ' failed' : ' completed'),
              status: failed ? 'failed' : 'ok',
              inert: true,
              detail: { carrier: 'StructuredOutput', kind: 'schema-output' },
            },
            content.tool_use_id,
          ),
        );
        continue;
      }
      events.push(
        this.item(
          {
            type:
              tool === 'Bash'
                ? 'command'
                : ['Write', 'Edit'].includes(tool)
                  ? 'file-change'
                  : 'tool-call',
            summary: tool + (failed ? ' failed' : ' completed'),
            status: failed ? 'failed' : 'ok',
            detail: {
              tool,
              ...(!failed && typeof content.content === 'string'
                ? { output: content.content.slice(0, 16 * 1024) }
                : {}),
            },
          },
          content.tool_use_id,
        ),
      );
    }
    return events;
  }
  private complete(record: ObjectValue): HarnessEvent[] {
    if (record.session_id !== this.id)
      throw new ClaudeHarnessError(
        'HARNESS_PROTOCOL_ERROR',
        `Claude result session does not match the announced session. ${CLAUDE_RECOVERY_HINT}`,
      );
    if (record.is_error !== false || record.subtype !== 'success') {
      throw nativeFailure(undefined, record.api_error_status);
    }
    if (this.toolIds.size > 0) throw protocolError();
    if (this.options.probe) {
      const usage = usageFrom(record.usage);
      if (
        record.num_turns !== 0 ||
        record.duration_api_ms !== 0 ||
        record.total_cost_usd !== 0 ||
        !object(record.modelUsage) ||
        Object.keys(record.modelUsage).length !== 0 ||
        usage.inputTokens !== 0 ||
        usage.outputTokens !== 0
      )
        throw policyError('Claude launch check did not confirm zero inference usage');
      this.completed = { finalText: '', usage, items: this.items };
      return [];
    }
    // Inherited sub-agents may run on their own configured model (Claude's Explore agent defaults
    // to Haiku), so `inherit` admits further models beside the requested one, which must be there.
    const models = object(record.modelUsage) ? Object.keys(record.modelUsage) : undefined;
    if (
      !models ||
      models.length > MAX_REPORTED_MODELS ||
      !Object.hasOwn(record.modelUsage as ObjectValue, this.options.model) ||
      (models.length !== 1 && !this.inherit)
    )
      throw policyError('Claude actual model differs from the requested model');
    const finalText = outputText(record.result),
      usage = usageFrom(record.usage);
    // The engine owns schema validation and the authored repair policy. A missing native field
    // remains an explicit undefined candidate, so valid-looking final text cannot replace it.
    const structured = record.structured_output;
    this.completed = {
      finalText,
      usage,
      // The transcript as of the result: a late inherited hook never changes the outcome.
      items: [...this.items],
      ...(this.options.schema ? { structured } : {}),
    };
    return [...this.accepted('claude.result'), { type: 'usage', usage }, { type: 'turn-complete' }];
  }
}
