import { afterEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessOptionsSchema, type GatewayMcpServer } from '@graphgoblin/contracts';
import type { HarnessEvent, HarnessStartRequest } from '@graphgoblin/engine';
import { ClaudeHarness } from './harness.js';
import type { ClaudeHarnessError } from './errors.js';
import {
  CLAUDE_INITIALIZE_ID,
  CLAUDE_MCP_STATUS_ID,
  claudeGateInput,
  claudeInput,
  claudePromptRecord,
} from './protocol.js';
import type { ClaudeCliRunner, ClaudeProcessRequest, ClaudeProcessResult } from './process.js';

// #715 through the public harness with a scripted runner: launch arguments, environment, the
// declared-server gate, the private MCP configuration and GraphGoblin plugin exclusion.
const id = '11111111-1111-4111-8111-111111111111';
const help =
  '--safe-mode --restricted --setting-sources --strict-mcp-config --tools --allowedTools --permission-mode --permission-prompts --effort --json-schema --output-format --input-format --model --verbose --print --no-session-persistence --resume --mcp-config --settings --append-system-prompt --include-hook-events';
const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});
async function folder(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'gg-claude-tool-harness-'));
  folders.push(path);
  return path;
}
const outcome = (extra: Partial<ClaudeProcessResult> = {}): ClaudeProcessResult => ({
  stdout: '',
  exitCode: 0,
  aborted: false,
  timedOut: false,
  overflow: false,
  ...extra,
});
const arg = (command: ClaudeProcessRequest, flag: string) =>
  command.args[command.args.indexOf(flag) + 1]!;
const echo: GatewayMcpServer = { id: 'gg-echo', command: '/usr/bin/echo-mcp', args: [] };
interface Script {
  /** MCP status the CLI reports before the prompt; omitted means it reports nothing. */
  status?: unknown[] | 'error' | 'silent' | 'exit';
  /** Init overrides; tools and permission mode default to what the launch asked for. */
  init?: Record<string, unknown>;
  /** Records after init, before the result. */
  middle?: unknown[];
  /** Records after the result, as a teardown or async hook may report. */
  after?: unknown[];
  /** Runs while the turn's last readiness check (auth) is answered. */
  onAuth?: () => void;
}
interface Observed {
  calls: ClaudeProcessRequest[];
  released: (string | undefined)[];
  /** The MCP configuration file's path, mode and content while the turn ran. */
  config?: { path: string; mode: number; text: string };
}
function harness(
  script: Script = {},
  options: Partial<ConstructorParameters<typeof ClaudeHarness>[0]> = {},
): { claude: ClaudeHarness; seen: Observed } {
  const seen: Observed = { calls: [], released: [] };
  const runner: ClaudeCliRunner = async (command, onStdout) => {
    seen.calls.push(command);
    if (command.args.includes('--version')) return outcome({ stdout: '2.1.358 (Claude Code)' });
    if (command.args.includes('--help')) return outcome({ stdout: help });
    if (command.args.includes('auth')) {
      script.onAuth?.();
      return outcome({ stdout: '{"authMethod":"claude.ai"}' });
    }
    if (command.args.includes('--mcp-config')) {
      const path = arg(command, '--mcp-config');
      seen.config = {
        path,
        mode: (await stat(path)).mode & 0o777,
        text: await readFile(path, 'utf8'),
      };
    }
    const emit = (record: unknown): ClaudeHarnessError | undefined => {
      try {
        onStdout?.(Buffer.from(JSON.stringify(record) + '\n'));
        return undefined;
      } catch (error) {
        return error as ClaudeHarnessError;
      }
    };
    const fail =
      emit({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: CLAUDE_INITIALIZE_ID,
          response: { commands: [] },
        },
      }) ??
      (command.heldStdin &&
      script.status !== undefined &&
      !['silent', 'exit'].includes(script.status as string)
        ? emit({
            type: 'control_response',
            response: {
              subtype: script.status === 'error' ? 'error' : 'success',
              request_id: CLAUDE_MCP_STATUS_ID,
              response: { mcpServers: script.status === 'error' ? undefined : script.status },
            },
          })
        : undefined);
    if (fail) return outcome({ callbackError: fail, exitCode: null });
    if (command.heldStdin) {
      if (script.status === 'exit') return outcome();
      let released: string | undefined;
      try {
        released = await new Promise<string | undefined>((resolve, reject) => {
          command.heldStdin!.then(resolve, reject);
          command.signal.addEventListener('abort', () => resolve(undefined), { once: true });
        });
      } catch (error) {
        return outcome({ callbackError: error as ClaudeHarnessError, exitCode: null });
      }
      if (command.signal.aborted) return outcome({ aborted: true, exitCode: null });
      seen.released.push(released);
      if (released === undefined) return outcome();
    }
    const tools = arg(command, '--tools').split(',');
    for (const record of [
      {
        type: 'system',
        subtype: 'init',
        session_id: id,
        tools,
        permissionMode: arg(command, '--permission-mode'),
        model: 'claude-haiku-5-5',
        apiKeySource: 'none',
        mcp_servers: [],
        plugins: [],
        skills: [],
        ...script.init,
      },
      ...(script.middle ?? []),
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: id,
        result: 'done',
        usage: { input_tokens: 1, output_tokens: 1 },
        modelUsage: { 'claude-haiku-5-5': {} },
      },
      ...(script.after ?? []),
    ]) {
      const error = emit(record);
      if (error) return outcome({ callbackError: error, exitCode: null });
    }
    return outcome();
  };
  return {
    claude: new ClaudeHarness({
      runner,
      platform: 'darwin',
      binary: '/opt/claude',
      env: { PATH: '/usr/bin', HOME: '/nonexistent-gg-home', USER: 'owner' },
      managedSettings: [],
      ...options,
    }),
    seen,
  };
}
const request = (
  configured: 'inherit' | 'isolated',
  mcpServers: GatewayMcpServer[] = [],
  extra: Partial<HarnessStartRequest> = {},
): HarnessStartRequest => ({
  workingDirectory: '/nonexistent-gg-workspace',
  model: 'claude-haiku-5-5',
  effort: 'low',
  tools: { configured, mcpServers },
  options: HarnessOptionsSchema.parse({ sandbox: 'read-only', approval: 'never' }),
  turn: { prompt: 'synthetic task' },
  ...extra,
});
async function drain(events: AsyncIterable<HarnessEvent>) {
  const values: HarnessEvent[] = [];
  for await (const event of events) values.push(event);
  return values;
}
const turnCall = (seen: Observed) =>
  seen.calls.find(
    (call) => call.args.includes('--model') && !call.args.includes('--no-session-persistence'),
  )!;

describe('inherited Claude turns (#715)', () => {
  it('loads configured tools with sandbox-bounded built-ins and reports MCP status', async () => {
    const { claude, seen } = harness({
      init: {
        mcp_servers: [{ name: 'claude.ai Gmail', status: 'needs-auth', source: 'claudeai' }],
      },
    });
    const session = claude.start(request('inherit'), new AbortController().signal);
    await expect(session.result).resolves.toMatchObject({ finalText: 'done' });
    const events = await drain(session.events);
    expect(events).toContainEqual({
      type: 'tools',
      reported: [{ name: 'claude.ai Gmail', status: 'needs-auth' }],
    });
    const call = turnCall(seen);
    expect(call.args.slice(0, 9)).toEqual([
      '--setting-sources',
      'user',
      '--include-hook-events',
      '--tools',
      'Read,Glob,Grep,Skill,Task',
      '--permission-mode',
      'bypassPermissions',
      '--permission-prompts',
      'none',
    ]);
    expect(call.args).not.toContain('--settings');
    expect(call.env).toMatchObject({ MCP_CONNECTION_NONBLOCKING: '0', USER: 'owner' });
    expect(call.env).not.toHaveProperty('ENABLE_CLAUDEAI_MCP_SERVERS');
    expect(call.stdin).toBe(claudeInput('synthetic task'));
    expect(call.heldStdin).toBeUndefined();
  });
  it('turns GraphGoblin’s own plugin off for the session when the account has it (macOS HOME)', async () => {
    const account = await folder();
    await mkdir(join(account, '.claude', 'skills', 'graphgoblin', '.claude-plugin'), {
      recursive: true,
    });
    await writeFile(
      join(account, '.claude', 'skills', 'graphgoblin', '.claude-plugin', 'plugin.json'),
      JSON.stringify({ name: 'graphgoblin' }),
    );
    const { claude, seen } = harness(
      {},
      { env: { PATH: '/usr/bin', HOME: account, USER: 'owner' } },
    );
    await claude.start(request('inherit'), new AbortController().signal).result;
    expect(arg(turnCall(seen), '--settings')).toBe(
      '{"enabledPlugins":{"graphgoblin@skills-dir":false}}',
    );
  });
  it('reads the Windows account home from USERPROFILE', async () => {
    const account = await folder();
    await mkdir(join(account, '.claude'), { recursive: true });
    await writeFile(
      join(account, '.claude', 'settings.json'),
      JSON.stringify({ enabledPlugins: { 'graphgoblin@market': true } }),
    );
    const { claude, seen } = harness(
      {},
      {
        platform: 'win32',
        binary: 'C:\\claude.exe',
        env: { Path: 'x', USERPROFILE: account, HOME: '/ignored' },
      },
    );
    await claude.start(request('inherit'), new AbortController().signal).result;
    expect(arg(turnCall(seen), '--settings')).toBe(
      '{"enabledPlugins":{"graphgoblin@market":false}}',
    );
    expect(turnCall(seen).args).toContain('bypassPermissions');
  });
  it('refuses before any CLI work when managed settings enable the plugin or a declared id collides', async () => {
    const root = await folder();
    const managed = join(root, 'managed.json');
    await writeFile(managed, JSON.stringify({ enabledPlugins: { 'graphgoblin@corp': true } }));
    const refused = harness({}, { managedSettings: [managed] });
    const session = refused.claude.start(request('inherit'), new AbortController().signal);
    await expect(session.result).rejects.toMatchObject({ code: 'HARNESS_UNSUPPORTED_POLICY' });
    expect((await drain(session.events)).at(-1)).toMatchObject({
      submission: 'definitely-not-submitted',
    });
    expect(refused.seen.calls).toHaveLength(0);
    // A user-scope server collides; a project server of that name never loads, so it cannot.
    await writeFile(join(root, '.mcp.json'), JSON.stringify({ mcpServers: { 'gg-echo': {} } }));
    const connected = [{ name: 'gg-echo', status: 'connected', source: 'dynamic' }];
    const projectOnly = harness({ status: connected, init: { mcp_servers: connected } });
    await expect(
      projectOnly.claude.start(
        request('inherit', [echo], { workingDirectory: root }),
        new AbortController().signal,
      ).result,
    ).resolves.toMatchObject({ finalText: 'done' });
    const account = await folder();
    await writeFile(
      join(account, '.claude.json'),
      JSON.stringify({ mcpServers: { 'gg-echo': {} } }),
    );
    const collision = harness({}, { env: { PATH: '/usr/bin', HOME: account, USER: 'owner' } });
    await expect(
      collision.claude.start(
        request('inherit', [echo], { workingDirectory: root }),
        new AbortController().signal,
      ).result,
    ).rejects.toMatchObject({
      code: 'HARNESS_INVALID_CONFIGURATION',
      message: expect.stringContaining('gg-echo collides with a configured MCP server'),
    });
    expect(collision.seen.calls).toHaveLength(0);
    // Isolated access reads no owner configuration: the same folders are irrelevant there.
    const reported = [{ name: 'gg-echo', status: 'connected', source: 'dynamic' }];
    const isolated = harness(
      { status: reported, init: { mcp_servers: reported } },
      { managedSettings: [managed] },
    );
    await expect(
      isolated.claude.start(
        request('isolated', [echo], { workingDirectory: root }),
        new AbortController().signal,
      ).result,
    ).resolves.toMatchObject({ finalText: 'done' });
  });
  it('refuses a plugin that still loads at init as a policy failure', async () => {
    const { claude } = harness({
      init: {
        plugins: [{ name: 'graphgoblin', path: '/PRIVATE', source: 'graphgoblin@elsewhere' }],
      },
    });
    const session = claude.start(request('inherit'), new AbortController().signal);
    await expect(session.result).rejects.toMatchObject({
      code: 'HARNESS_UNSUPPORTED_POLICY',
      message: expect.stringContaining(
        "GraphGoblin's own Claude plugin loaded inside a loop turn (plugin)",
      ),
    });
    expect(JSON.stringify(await drain(session.events))).not.toContain('PRIVATE');
  });
});

describe('declared servers gate the prompt (#715)', () => {
  const connected = [{ name: 'gg-echo', status: 'connected', source: 'dynamic' }];
  it('writes a private configuration, releases the prompt once connected and removes the file', async () => {
    const { claude, seen } = harness({
      status: connected,
      init: { mcp_servers: connected, tools: ['Read', 'Glob', 'Grep', 'mcp__gg-echo__echo_nonce'] },
      middle: [
        {
          type: 'assistant',
          message: {
            content: [{ type: 'tool_use', id: 't1', name: 'mcp__gg-echo__echo_nonce', input: {} }],
          },
        },
        {
          type: 'user',
          message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'nonce' }] },
        },
      ],
    });
    const server = {
      ...echo,
      env: { TOKEN: 'PRIVATE_TOKEN' },
      startupTimeoutSeconds: 7,
      toolTimeoutSeconds: 9,
    };
    const session = claude.start(request('isolated', [server]), new AbortController().signal);
    const result = await session.result;
    expect(result.items.map((item) => item.summary)).toContain(
      'mcp__gg-echo__echo_nonce completed',
    );
    const call = turnCall(seen);
    expect(call.stdin).toBe(claudeGateInput());
    expect(seen.released).toEqual([claudePromptRecord('synthetic task')]);
    expect(call.args.slice(0, 6)).toEqual([
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--restricted',
      '--mcp-config',
      seen.config!.path,
    ]);
    expect(call.args).toContain('mcp__gg-echo__*');
    expect(call.env).toMatchObject({
      MCP_CONNECTION_NONBLOCKING: '0',
      MCP_TIMEOUT: '7000',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    });
    expect(seen.config!.path.startsWith(tmpdir())).toBe(true);
    expect(seen.config!.path).not.toContain('nonexistent-gg-workspace');
    if (process.platform !== 'win32') expect(seen.config!.mode).toBe(0o600);
    expect(JSON.parse(seen.config!.text)).toMatchObject({
      mcpServers: {
        'gg-echo': { command: '/usr/bin/echo-mcp', env: { TOKEN: 'PRIVATE_TOKEN' }, timeout: 9000 },
      },
    });
    await expect(stat(seen.config!.path)).rejects.toMatchObject({ code: 'ENOENT' });
    const events = await drain(session.events);
    expect(events).toContainEqual({
      type: 'tools',
      reported: [{ name: 'gg-echo', status: 'connected' }],
    });
    expect(JSON.stringify(events)).not.toContain('PRIVATE_TOKEN');
  });
  it.each([
    [
      [{ name: 'gg-echo', status: 'failed', source: 'dynamic' }],
      'HARNESS_INVALID_CONFIGURATION',
      'did not connect (startup status failed)',
    ],
    [[], 'HARNESS_INVALID_CONFIGURATION', 'did not connect (startup status missing)'],
    ['error', 'HARNESS_CLI_INCOMPATIBLE', 'did not report MCP server status'],
    [
      'exit',
      'HARNESS_TURN_FAILED',
      'stopped before reporting the status of its declared MCP servers',
    ],
  ] as const)('never submits when the status is %j', async (status, code, message) => {
    const { claude, seen } = harness({ status: status as NonNullable<Script['status']> });
    const session = claude.start(request('inherit', [echo]), new AbortController().signal);
    await expect(session.result).rejects.toMatchObject({
      code,
      message: expect.stringContaining(message),
    });
    expect((await drain(session.events)).at(-1)).toMatchObject({
      type: 'error',
      code,
      submission: 'definitely-not-submitted',
    });
    expect(seen.released).toEqual([]);
    await expect(stat(seen.config!.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('gives up at the startup deadline without submitting', async () => {
    const { claude, seen } = harness({ status: 'silent' }, { mcpGateSlackMs: 10 });
    const session = claude.start(
      request('isolated', [{ ...echo, startupTimeoutSeconds: 1 }]),
      new AbortController().signal,
    );
    await expect(session.result).rejects.toMatchObject({
      code: 'HARNESS_TIMEOUT',
      retriable: true,
      message: expect.stringContaining('before the startup deadline'),
    });
    expect((await drain(session.events)).at(-1)).toMatchObject({
      submission: 'definitely-not-submitted',
    });
    await expect(stat(seen.config!.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('removes the configuration after a cancellation during the gate', async () => {
    const { claude, seen } = harness({ status: 'silent' });
    const controller = new AbortController();
    const session = claude.start(request('isolated', [echo]), controller.signal);
    while (!seen.config) await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    await expect(session.result).rejects.toMatchObject({ name: 'AbortError' });
    expect((await drain(session.events)).at(-1)).toBeUndefined();
    await expect(stat(seen.config.path)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('launches nothing when cancelled after the readiness checks, before the turn starts', async () => {
    const controller = new AbortController();
    const { claude, seen } = harness({ status: connected, onAuth: () => controller.abort() });
    const session = claude.start(request('isolated', [echo]), controller.signal);
    await expect(session.result).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen.calls.some((call) => call.heldStdin !== undefined)).toBe(false);
    expect(seen.config).toBeUndefined();
  });
});

describe('instructions and web search (#715)', () => {
  it('appends the same instructions on a fresh turn and its resume', async () => {
    const { claude, seen } = harness();
    const withInstructions = request('isolated', [], {
      instructions: 'Start every reply with GG-OK.',
    });
    await claude.start(withInstructions, new AbortController().signal).result;
    await claude.resume(id, withInstructions, new AbortController().signal).result;
    const turns = seen.calls.filter((call) => call.args.includes('--append-system-prompt'));
    expect(turns).toHaveLength(2);
    for (const turn of turns)
      expect(arg(turn, '--append-system-prompt')).toBe('Start every reply with GG-OK.');
    expect(turns[1]!.args).toContain('--resume');
  });
  it('adds WebSearch and WebFetch in both modes', async () => {
    for (const configured of ['inherit', 'isolated'] as const) {
      const { claude, seen } = harness();
      await claude.start(
        request(configured, [], {
          options: HarnessOptionsSchema.parse({
            sandbox: 'read-only',
            approval: 'never',
            webSearch: true,
          }),
        }),
        new AbortController().signal,
      ).result;
      expect(arg(turnCall(seen), '--tools')).toBe(
        configured === 'inherit'
          ? 'Read,Glob,Grep,Skill,Task,WebSearch,WebFetch'
          : 'Read,Glob,Grep,WebSearch,WebFetch',
      );
    }
  });
});

describe('review fixes through the harness (#715 review)', () => {
  it.each([
    [
      'win32',
      'C:\\claude.exe',
      { Path: 'x', USERPROFILE: '/nonexistent-gg-home' },
      33_000,
      'Windows command line',
    ],
    [
      'darwin',
      '/opt/claude',
      { PATH: '/usr/bin', HOME: '/nonexistent-gg-home', USER: 'owner' },
      1_100_000,
      'arguments are too long',
    ],
  ] as const)(
    'refuses an oversized %s launch before any process, never as a spawn failure',
    async (platform, binary, env, size, message) => {
      const { claude, seen } = harness({}, { platform, binary, env });
      const session = claude.start(
        request('isolated', [], { instructions: 'x'.repeat(size) }),
        new AbortController().signal,
      );
      await expect(session.result).rejects.toMatchObject({
        code: 'HARNESS_INVALID_CONFIGURATION',
        message: expect.stringContaining(message),
      });
      expect((await drain(session.events)).at(-1)).toMatchObject({
        submission: 'definitely-not-submitted',
      });
      expect(seen.calls.some((call) => call.args.includes('--append-system-prompt'))).toBe(false);
    },
  );
  it('sweeps stale private MCP folders at preflight and before the first gated turn', async () => {
    const temporary = await folder();
    const old = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const stale = async (name: string) => {
      await mkdir(join(temporary, name));
      await utimes(join(temporary, name), old, old);
    };
    await stale('gg-claude-mcp-0123456789ab');
    const reported = [{ name: 'gg-echo', status: 'connected', source: 'dynamic' }];
    const { claude } = harness(
      { status: reported, init: { mcp_servers: reported } },
      { temporaryDirectory: temporary },
    );
    await claude.preflight();
    expect(await readdir(temporary)).toEqual([]);
    await stale('gg-claude-mcp-ba9876543210');
    const turn = harness(
      { status: reported, init: { mcp_servers: reported } },
      { temporaryDirectory: temporary },
    );
    await turn.claude.start(request('isolated', [echo]), new AbortController().signal).result;
    await turn.claude.start(request('isolated', [echo]), new AbortController().signal).result;
    expect(turn.seen.config!.path.startsWith(temporary)).toBe(true);
    expect(await readdir(temporary)).toEqual([]);
  });
  it('passes inherited hook items through as possible effects', async () => {
    const { claude } = harness({
      middle: [
        {
          type: 'system',
          subtype: 'hook_started',
          hook_id: 'h1',
          hook_event: 'UserPromptSubmit',
          session_id: id,
        },
      ],
    });
    const session = claude.start(request('inherit'), new AbortController().signal);
    await session.result;
    const items = (await drain(session.events)).flatMap((event) =>
      event.type === 'item' ? [event.item] : [],
    );
    expect(items).toContainEqual(
      expect.objectContaining({ summary: 'Claude hook UserPromptSubmit', status: 'running' }),
    );
    expect(items.find((item) => item.summary.startsWith('Claude hook'))?.inert).toBeUndefined();
  });
});

describe('hook records after the result (#715 review P2-B)', () => {
  const sessionEnd = (subtype: string, extra: Record<string, unknown> = {}) => ({
    type: 'system',
    subtype,
    hook_id: 'end-1',
    hook_name: 'SessionEnd',
    hook_event: 'SessionEnd',
    session_id: id,
    ...extra,
  });
  it('keeps an inherited turn’s outcome and reports a late hook as a possible effect', async () => {
    const { claude } = harness({
      after: [
        sessionEnd('hook_started'),
        sessionEnd('hook_response', { outcome: 'success', stdout: 'PRIVATE_OUTPUT' }),
        { type: 'system', subtype: 'plugin_install', session_id: id },
      ],
    });
    const session = claude.start(request('inherit'), new AbortController().signal);
    const result = await session.result;
    expect(result.finalText).toBe('done');
    expect(result.items.some((item) => item.summary.startsWith('Claude hook'))).toBe(false);
    const events = await drain(session.events);
    expect(events.at(-1)).toEqual({ type: 'turn-complete' });
    const late = events.flatMap((event) => (event.type === 'item' ? [event.item] : []));
    expect(late.map((item) => item.summary)).toEqual(
      expect.arrayContaining([
        'Claude hook SessionEnd',
        'Claude hook SessionEnd success',
        'Claude plugin installation',
      ]),
    );
    expect(
      late.filter((item) => item.summary.startsWith('Claude hook')).every((item) => !item.inert),
    ).toBe(true);
    expect(JSON.stringify(events)).not.toContain('PRIVATE');
  });
  it.each([
    [
      'an assistant record',
      { type: 'assistant', message: { content: [{ type: 'text', text: 'late' }] } },
    ],
    ['a second result', { type: 'result', subtype: 'success', is_error: false, session_id: id }],
    ['an unknown system record', { type: 'system', subtype: 'future_status', session_id: id }],
  ])('still fails an inherited turn on %s after the result', async (_name, record) => {
    const { claude } = harness({ after: [record] });
    await expect(
      claude.start(request('inherit'), new AbortController().signal).result,
    ).rejects.toMatchObject({
      code: 'HARNESS_PROTOCOL_ERROR',
    });
  });
  it('still fails an isolated turn on a hook record after the result', async () => {
    const { claude } = harness({ after: [sessionEnd('hook_started')] });
    await expect(
      claude.start(request('isolated'), new AbortController().signal).result,
    ).rejects.toMatchObject({
      code: 'HARNESS_PROTOCOL_ERROR',
    });
  });
});
