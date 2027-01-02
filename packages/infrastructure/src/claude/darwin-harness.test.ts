import { describe, expect, it } from 'vitest';
import { HarnessOptionsSchema } from '@graphgoblin/contracts';
import type { HarnessEvent, HarnessStartRequest } from '@graphgoblin/engine';
import { ClaudeHarness, type ClaudeHarnessOptions } from './harness.js';
import { CLAUDE_INITIALIZE_ID } from './protocol.js';
import type { ClaudeCliRunner, ClaudeProcessRequest, ClaudeProcessResult } from './process.js';
import type { ClaudeDiscoverySeams } from './discovery.js';

/** #813: macOS admission, discovery, environment and policy through the same contract as Windows. */
const id = '22222222-2222-4222-8222-222222222222';
const help = [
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
  '--mcp-config',
  '--settings',
  '--append-system-prompt',
  '--include-hook-events',
].join(' ');
const initialized = {
  type: 'control_response',
  response: { subtype: 'success', request_id: CLAUDE_INITIALIZE_ID, response: { commands: [] } },
};
const outcome = (stdout = '', extra: Partial<ClaudeProcessResult> = {}): ClaudeProcessResult => ({
  stdout,
  exitCode: 0,
  aborted: false,
  timedOut: false,
  overflow: false,
  ...extra,
});
const lines = (records: unknown[]) =>
  records.map((record) => JSON.stringify(record)).join('\n') + '\n';
const init = (tools: string[], model: string) => ({
  type: 'system',
  subtype: 'init',
  session_id: id,
  tools,
  permissionMode: 'dontAsk',
  model,
  apiKeySource: 'none',
  mcp_servers: [],
  plugins: [],
  skills: [],
});
const result = (model: string, probe = false) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  session_id: id,
  result: probe ? '' : 'finished',
  ...(probe
    ? {
        num_turns: 0,
        duration_api_ms: 0,
        total_cost_usd: 0,
        usage: { input_tokens: 0, output_tokens: 0 },
        modelUsage: {},
      }
    : { usage: { input_tokens: 2, output_tokens: 3 }, modelUsage: { [model]: {} } }),
});
const toolsOf = (command: ClaudeProcessRequest) =>
  command.args[command.args.indexOf('--tools') + 1]!.split(',');
const modelOf = (command: ClaudeProcessRequest) =>
  command.args[command.args.indexOf('--model') + 1]!;

function fakeCli(options: { auth?: string; missing?: boolean } = {}) {
  const calls: ClaudeProcessRequest[] = [];
  const runner: ClaudeCliRunner = async (command, onStdout) => {
    await Promise.resolve();
    calls.push(command);
    if (options.missing)
      return outcome('', {
        exitCode: null,
        spawnCode: 'ENOENT',
        startRefusal: 'executable-missing',
      });
    if (command.args.includes('--version')) return outcome('2.1.358 (Claude Code)');
    if (command.args.includes('--help')) return outcome(help);
    if (command.args.includes('auth'))
      return outcome(
        options.auth ??
          JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', email: 'PRIVATE' }),
      );
    if (command.args.includes('--no-session-persistence'))
      return outcome(
        lines([
          initialized,
          init(toolsOf(command), modelOf(command)),
          result(modelOf(command), true),
        ]),
      );
    const model = modelOf(command);
    for (const record of [initialized, init(toolsOf(command), model), result(model)])
      onStdout?.(Buffer.from(JSON.stringify(record) + '\n'));
    return outcome('');
  };
  return { calls, runner };
}
const installed: ClaudeDiscoverySeams = {
  isExecutableFile: (path) => path === '/Users/owner/.local/bin/claude',
  realpath: () => '/Users/owner/.local/share/claude/versions/2.1.358',
};
const macEnv = {
  PATH: '/opt/homebrew/bin:/usr/bin:/bin',
  HOME: '/Users/owner',
  TMPDIR: '/private/tmp/owner',
  USER: 'owner',
  ANTHROPIC_API_KEY: 'PRIVATE',
  CLAUDE_CODE_OAUTH_TOKEN: 'PRIVATE',
};
const harness = (
  platform: NodeJS.Platform,
  runner: ClaudeCliRunner,
  extra: ClaudeHarnessOptions = {},
) => new ClaudeHarness({ runner, platform, env: macEnv, discovery: installed, ...extra });
const request = (model = 'claude-haiku-5-5'): HarnessStartRequest => ({
  workingDirectory: 'synthetic-workspace',
  model,
  effort: 'low',
  tools: { configured: 'isolated', mcpServers: [] },
  options: HarnessOptionsSchema.parse({ sandbox: 'read-only', approval: 'never' }),
  turn: { prompt: 'synthetic prompt' },
});
async function drain(events: AsyncIterable<HarnessEvent>) {
  const values: HarnessEvent[] = [];
  for await (const event of events) values.push(event);
  return values;
}

describe('native Linux Claude adapter (#919)', () => {
  const env = {
    HOME: '/home/worker',
    PATH: './untrusted:/usr/bin',
    USER: 'worker',
    CLAUDE_CONFIG_DIR: '/ignore',
    ANTHROPIC_API_KEY: 'PRIVATE',
    CLAUDE_CODE_OAUTH_TOKEN: 'PRIVATE',
  };
  const discovery: ClaudeDiscoverySeams = {
    isExecutableFile: (path) => path === '/home/worker/.local/bin/claude',
    realpath: () => '/opt/cli/version',
  };
  it('runs isolated read-only turns and probes with only the Linux service login and the same resolved CLI', async () => {
    const { calls, runner } = fakeCli();
    const source = { ...env };
    const subject = harness('linux', runner, { env: source, discovery });
    source.HOME = '/changed';
    source.PATH = '/other';
    expect(await subject.preflight()).toMatchObject({
      ok: true,
      authMethod: 'claude.ai',
      state: 'ready',
    });
    const session = subject.start(request(), new AbortController().signal);
    expect((await session.result).finalText).toBe('finished');
    await drain(session.events);
    expect(new Set(calls.map((c) => c.binary))).toEqual(new Set(['/opt/cli/version']));
    expect(calls.at(-1)!.args).toEqual(
      expect.arrayContaining([
        '--restricted',
        '--strict-mcp-config',
        '--permission-mode',
        'dontAsk',
        'Read,Glob,Grep',
      ]),
    );
    for (const { env: child } of calls) {
      expect(child.HOME).toBe('/home/worker');
      expect(child.PATH).toBe('/usr/bin');
      expect(child.ANTHROPIC_API_KEY).toBeUndefined();
      expect(child.CLAUDE_CODE_OAUTH_TOKEN).toBeUndefined();
      expect(child.CLAUDE_CONFIG_DIR).toBeUndefined();
    }
  });
  it('refuses relative configured paths before launching and never reinterprets a relative home', async () => {
    const { runner, calls } = fakeCli();
    for (const config of [
      { env, binary: './claude' },
      { env: { ...env, HOME: 'relative' } },
      { env: { ...env, HOME: '' } },
    ]) {
      const subject = harness('linux', runner, config);
      for (const launch of [
        () => subject.start(request(), new AbortController().signal),
        () => subject.resume(id, request(), new AbortController().signal),
      ]) {
        const session = launch();
        await expect(session.result).rejects.toMatchObject({
          code: 'HARNESS_INVALID_CONFIGURATION',
        });
        await drain(session.events);
      }
      expect((await subject.preflight()).ok).toBe(false);
    }
    expect(calls).toHaveLength(0);
  });
  it('reports a missing Linux CLI independently of subscription failures', async () => {
    const missing = fakeCli({ missing: true });
    const facts = await harness('linux', missing.runner, {
      env,
      discovery: { isExecutableFile: () => false, realpath: () => '' },
    }).preflight();
    expect(facts.state).toBe('cli-missing');
    expect(facts.problems.join(' ')).toContain('PATH');
    expect(missing.calls[0]?.binary).toBe('/home/worker/.local/bin/claude');
    const signedOut = fakeCli({ auth: JSON.stringify({ loggedIn: false }) });
    expect(
      await harness('linux', signedOut.runner, { env, binary: '/opt/claude' }).preflight(),
    ).toMatchObject({ ok: false, state: 'auth' });
    expect(signedOut.calls[0]?.binary).toBe('/opt/claude');
  });
});
describe('native macOS Claude adapter (#813)', () => {
  it('is ready on darwin, launching every check with the discovered real path and the macOS environment', async () => {
    const { calls, runner } = fakeCli();
    const facts = await harness('darwin', runner).preflight();
    expect(facts).toMatchObject({
      ok: true,
      state: 'ready',
      authMethod: 'claude.ai',
      version: '2.1.358',
    });
    expect(facts.supportedPolicies.map((policy) => policy.sandbox)).toEqual([
      'read-only',
      'danger-full-access',
    ]);
    expect(new Set(calls.map((call) => call.binary))).toEqual(
      new Set(['/Users/owner/.local/share/claude/versions/2.1.358']),
    );
    for (const call of calls)
      expect(call.env).toEqual({
        PATH: '/opt/homebrew/bin:/usr/bin:/bin',
        HOME: '/Users/owner',
        TMPDIR: '/private/tmp/owner',
        USER: 'owner',
        LOGNAME: 'owner',
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      });
    expect(JSON.stringify(facts)).not.toMatch(/\/Users\/owner|PRIVATE/);
  });

  it('keeps an explicitly configured executable instead of discovering one', async () => {
    const { calls, runner } = fakeCli();
    await harness('darwin', runner, { binary: '/configured/claude' }).preflight();
    expect(new Set(calls.map((call) => call.binary))).toEqual(new Set(['/configured/claude']));
  });

  it('reports a missing CLI at the native installer location as cli-missing', async () => {
    const { calls, runner } = fakeCli({ missing: true });
    const facts = await harness('darwin', runner, {
      discovery: { isExecutableFile: () => false, realpath: () => '' },
    }).preflight();
    expect(facts).toMatchObject({ ok: false, state: 'cli-missing' });
    expect(facts.problems.join(' ')).toMatch(
      /not found on PATH, in the documented install locations/,
    );
    expect(calls[0]?.binary).toBe('/Users/owner/.local/bin/claude');
  });

  it('names the places searched when the CLI vanishes between the checks of a turn and its launch', async () => {
    const cli = fakeCli();
    const runner: ClaudeCliRunner = async (command, onStdout) =>
      command.args.includes('--input-format') && !command.args.includes('--no-session-persistence')
        ? outcome('', { exitCode: null, spawnCode: 'ENOENT', startRefusal: 'executable-missing' })
        : cli.runner(command, onStdout);
    const session = harness('darwin', runner).start(request(), new AbortController().signal);
    await expect(session.result).rejects.toMatchObject({
      code: 'HARNESS_NOT_INSTALLED',
      message:
        'The Claude executable was not found on PATH, in the documented install locations or at GG_CLAUDE_BINARY; install the Claude CLI or set GG_CLAUDE_BINARY',
    });
    await drain(session.events);
  });

  it('never searches a relative home when HOME is empty', async () => {
    const observed: string[] = [];
    const { runner } = fakeCli({ missing: true });
    await harness('darwin', runner, {
      env: { ...macEnv, HOME: '', PATH: '' },
      discovery: {
        isExecutableFile: (path) => (observed.push(path), false),
        realpath: () => '',
      },
    }).preflight();
    expect(observed.length).toBeGreaterThan(0);
    expect(observed.every((path) => path.startsWith('/'))).toBe(true);
  });

  it('launches every check and the turn of one start with the same discovery result', async () => {
    let discoveries = 0;
    const flipping: ClaudeDiscoverySeams = {
      isExecutableFile: () => true,
      realpath: () => `/versions/claude-${++discoveries}`,
    };
    const { calls, runner } = fakeCli();
    const subject = harness('darwin', runner, { discovery: flipping });
    await subject.preflight();
    const before = calls.length;
    const session = subject.start(request(), new AbortController().signal);
    await session.result;
    await drain(session.events);
    expect(new Set(calls.slice(0, before).map((call) => call.binary))).toEqual(
      new Set(['/versions/claude-1']),
    );
    expect(new Set(calls.slice(before).map((call) => call.binary))).toEqual(
      new Set(['/versions/claude-2']),
    );
  });

  it('reports both policies from the macOS preflight failure path', async () => {
    const { runner } = fakeCli();
    const facts = await harness('darwin', runner, {
      discovery: {
        isExecutableFile: () => {
          throw new Error('PRIVATE');
        },
        realpath: () => '',
      },
    }).preflight();
    expect(facts.ok).toBe(false);
    expect(facts.supportedPolicies.map((policy) => policy.sandbox)).toEqual([
      'read-only',
      'danger-full-access',
    ]);
    expect(JSON.stringify(facts)).not.toContain('PRIVATE');
  });

  it.each([
    JSON.stringify({ loggedIn: false }),
    JSON.stringify({ loggedIn: true, authMethod: 'console' }),
    JSON.stringify({ loggedIn: true, authMethod: '' }),
    'not json',
  ])('classifies auth status %s exactly as on Windows', async (auth) => {
    const mac = await harness('darwin', fakeCli({ auth }).runner).preflight();
    const windows = await harness('win32', fakeCli({ auth }).runner).preflight();
    expect(mac.ok).toBe(false);
    expect({ ...mac, supportedPolicies: [] }).toEqual({ ...windows, supportedPolicies: [] });
  });

  it.each(['claude-haiku', 'haiku', 'claude-3-haiku', 'claude-haiku-5-5-latest'])(
    'refuses the alias or unlisted model %s before any launch',
    async (model) => {
      const { calls, runner } = fakeCli();
      const session = harness('darwin', runner).start(request(model), new AbortController().signal);
      await expect(session.result).rejects.toMatchObject({ code: 'HARNESS_INVALID_CONFIGURATION' });
      expect(calls).toHaveLength(0);
    },
  );

  it('runs an exact Haiku turn with launch arguments identical to Windows and reports the model used', async () => {
    const mac = fakeCli();
    const windows = fakeCli();
    const macSession = harness('darwin', mac.runner).start(request(), new AbortController().signal);
    const windowsSession = harness('win32', windows.runner).start(
      request(),
      new AbortController().signal,
    );
    const [macResult, windowsResult] = await Promise.all([
      macSession.result,
      windowsSession.result,
    ]);
    await Promise.all([drain(macSession.events), drain(windowsSession.events)]);
    expect(macResult.finalText).toBe('finished');
    expect(macResult).toEqual(windowsResult);
    const turnArgs = (calls: ClaudeProcessRequest[]) => calls.at(-1)!.args;
    expect(turnArgs(mac.calls)).toEqual(turnArgs(windows.calls));
    expect(turnArgs(mac.calls)).toEqual(
      expect.arrayContaining([
        '--restricted',
        '--tools',
        'Read,Glob,Grep',
        '--model',
        'claude-haiku-5-5',
      ]),
    );
    expect(mac.calls.at(-1)!.binary).toBe('/Users/owner/.local/share/claude/versions/2.1.358');
  });

  it('never blames the Windows path-length limit for a refused start on macOS', async () => {
    const cli = fakeCli();
    const runner: ClaudeCliRunner = async (command, onStdout) =>
      command.args.includes('--input-format') && !command.args.includes('--no-session-persistence')
        ? outcome('', { exitCode: null, spawnCode: 'ENOENT' })
        : cli.runner(command, onStdout);
    const session = harness('darwin', runner).start(
      { ...request(), workingDirectory: `/tmp/${'d'.repeat(300)}` },
      new AbortController().signal,
    );
    const error = await session.result.catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'HARNESS_TURN_FAILED' });
    expect(String((error as Error).message)).not.toMatch(/Windows|258/);
    await drain(session.events);
  });

  it('still refuses hosts without a qualified launch policy', async () => {
    const { calls, runner } = fakeCli();
    expect(await harness('freebsd', runner).preflight()).toMatchObject({
      ok: false,
      supportedPolicies: [],
    });
    expect(calls).toHaveLength(0);
  });
});
