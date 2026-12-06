import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cliWithEnvironment,
  preflightCli,
  runCli,
  standardJobTreeCli,
  type CliCommand,
  type CliResult,
} from './cli.js';
import { PROBE_OWNER_PREFIX, PROBE_RECOVERY_SLOTS } from './probe-directory.js';
import { cleanupWindowsProbes, type ProbeCleanupRequest } from './windows-probe-cleanup.js';
import { runWindowsProbe } from './windows-probe-runner.js';
import { createCodexHarness } from './index.js';

vi.mock('./windows-probe-runner.js', { spy: true });
vi.mock('./windows-probe-cleanup.js', { spy: true });
vi.mock('node:fs/promises', { spy: true });

const FLAGS = '--json --model --sandbox --cd --skip-git-repo-check --output-schema --config';
const LEFT =
  'Codex readiness check could not remove its temporary folder. Check that the Codex CLI starts and responds, then retry preflight.';
const cli: CliCommand = standardJobTreeCli({ command: process.execPath, prefix: [] });
const answer = (args: string[]): CliResult => ({
  code: 0,
  stdout: '',
  output: args.includes('--version')
    ? 'codex-cli 0.160.0'
    : args.includes('--help')
      ? FLAGS
      : 'Logged in using ChatGPT',
});

describe('controlled Windows readiness recovery through public preflight, without native Windows helpers', () => {
  let root: string;
  let requests: ProbeCleanupRequest[];

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'gg-recovery-unit-'));
    // These controls exercise receipt/ownership decisions, not native Windows behavior.
    // Keep their real disposable filesystem and mocked native seams on every CI platform.
    vi.stubGlobal('process', { ...process, platform: 'win32' });
    for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, root);
    requests = [];
    vi.mocked(runWindowsProbe).mockImplementation((_cli, args) =>
      Promise.resolve({
        result: answer(args),
        started: true,
        releaseConfirmed: true,
        released: Promise.resolve(true),
        closed: Promise.resolve(),
      }),
    );
    // Controlled release seam, real exclusive publication and nonrecursive filesystem removal.
    vi.mocked(cleanupWindowsProbes).mockImplementation(async (entries) => {
      requests.push(...entries);
      for (const entry of entries) {
        await fs.rmdir(entry.directory.path).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') throw error;
        });
        await fs.unlink(entry.record.path);
      }
      return entries.map(() => 'removed');
    });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    await fs.rm(root, { recursive: true, force: true });
  });

  const slots = async (root: string): Promise<string[]> =>
    (await fs.readdir(root)).filter((name) => /^gg-codex-probe-owner-\d+\.json$/.test(name));

  it('removes a proven pre-creation failure without an unstopped-CLI claim or opaque fallback', async () => {
    vi.mocked(runWindowsProbe).mockResolvedValueOnce({
      result: { code: null, output: '', stdout: '', spawnError: 'probe containment unavailable' },
      started: false,
      releaseConfirmed: true,
      released: Promise.resolve(true),
      closed: Promise.resolve(),
    });
    const result = await preflightCli(cli, runCli, 1000);
    expect(result).toMatchObject({ state: 'unknown', ok: false });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toContain('could not establish Windows process containment');
    expect(JSON.stringify(result)).not.toContain('did not confirm that it stopped');
    expect(runWindowsProbe).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(1);
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('preserves an ambiguous post-start failure and its original failure instead of claiming release', async () => {
    vi.mocked(runWindowsProbe).mockResolvedValueOnce({
      result: {
        code: null,
        output: '',
        stdout: '',
        spawnError: 'timed out after 10 ms',
        terminationUnconfirmed: true,
      },
      started: undefined,
      releaseConfirmed: false,
      released: new Promise<boolean>(() => undefined),
      closed: Promise.resolve(),
    });
    const result = await preflightCli(cli, runCli, 10);
    expect(result.state).toBe('unknown');
    expect(result.problems).toHaveLength(2);
    expect(result.problems[1]).toContain('did not confirm that it stopped');
    expect(requests).toEqual([]);
    const slot = join(root, (await slots(root))[0]!);
    const record = JSON.parse(await fs.readFile(slot, 'utf8')) as { state: string; name: string };
    expect(record.state).toBe('managed');
    expect(await fs.readdir(join(root, record.name))).toEqual([]);
  });

  it('shares one empty cwd across four no-turn commands and removes only its owned empty directory', async () => {
    const seen: string[] = [];
    vi.mocked(runWindowsProbe).mockImplementation(async (command, args) => {
      seen.push(command.cwd!);
      expect(await fs.readdir(command.cwd!)).toEqual([]);
      return {
        result: answer(args),
        started: true,
        releaseConfirmed: true,
        released: Promise.resolve(true),
        closed: Promise.resolve(),
      };
    });
    expect(await preflightCli(cli, runCli, 1000)).toEqual({
      state: 'ready',
      ok: true,
      version: '0.160.0',
      authenticated: true,
      problems: [],
    });
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(1);
    expect(requests).toHaveLength(1);
    expect(await slots(root)).toEqual([]);
    await expect(fs.access(seen[0]!)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('retries a failed released cleanup once per later readiness call and preserves the old result', async () => {
    vi.mocked(cleanupWindowsProbes).mockResolvedValueOnce(['failed']);
    const first = await preflightCli(cli, runCli, 1000);
    expect(first).toEqual({ state: 'unknown', ok: false, problems: [LEFT] });
    const slot = join(root, (await slots(root))[0]!);
    const prior = JSON.parse(await fs.readFile(slot, 'utf8')) as { name: string; state: string };
    expect(prior.state).toBe('released');
    vi.mocked(cleanupWindowsProbes).mockResolvedValueOnce(['failed']);
    const deferred = vi.fn();
    expect((await preflightCli(cli, runCli, 1000, deferred)).state).toBe('ready');
    expect(deferred).toHaveBeenCalledTimes(1);
    expect(JSON.parse(await fs.readFile(slot, 'utf8'))).toMatchObject(prior);
    expect((await preflightCli(cli, runCli, 1000)).state).toBe('ready');
    await expect(fs.access(join(root, prior.name))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(first).toEqual({ state: 'unknown', ok: false, problems: [LEFT] });
  });

  it('recovers a released folder even when the CLI later disappears, without creating another cwd', async () => {
    vi.mocked(cleanupWindowsProbes).mockResolvedValueOnce(['failed']);
    await preflightCli(cli, runCli, 1000);
    expect(await slots(root)).toHaveLength(1);
    vi.mocked(runWindowsProbe).mockClear();
    const result = await preflightCli(undefined, runCli, 1000);
    expect(result.state).toBe('cli-missing');
    expect(runWindowsProbe).not.toHaveBeenCalled();
    expect(await fs.readdir(root)).toEqual([]);
  });

  it('keeps new harness readiness available while a prior eligible cleanup remains deferred', async () => {
    vi.mocked(cleanupWindowsProbes).mockResolvedValueOnce(['failed']);
    const original = await preflightCli(cli, runCli, 1000);
    const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const harness = createCodexHarness({
      codexBinary: process.execPath,
      cliRunner: (_command, args) => Promise.resolve(answer(args)),
      logger,
    });
    vi.mocked(cleanupWindowsProbes).mockResolvedValueOnce(['failed']);
    expect((await harness.preflight()).state).toBe('ready');
    expect(logger.warn).toHaveBeenCalledWith(
      { code: 'CODEX_PROBE_CLEANUP_DEFERRED' },
      'Codex readiness cleanup will retry a released temporary folder.',
    );
    logger.warn.mockImplementation(() => {
      throw new Error('PRIVATE_LOG_ERROR');
    });
    vi.mocked(cleanupWindowsProbes).mockResolvedValueOnce(['failed']);
    expect((await harness.preflight()).state).toBe('ready');
    expect(original).toEqual({ state: 'unknown', ok: false, problems: [LEFT] });
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(root);
  });

  it('keeps a missing-CLI fact when its housekeeping root cannot be inspected', async () => {
    const blocked = join(root, 'not-a-directory');
    await fs.writeFile(blocked, 'unchanged');
    for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, blocked);
    expect((await preflightCli(undefined, runCli, 1000)).state).toBe('cli-missing');
    expect(await fs.readFile(blocked, 'utf8')).toBe('unchanged');
    expect(runWindowsProbe).not.toHaveBeenCalled();
  });

  it('publishes late native release without deleting until a distinct invocation', async () => {
    let release!: (value: boolean) => void;
    const late = new Promise<boolean>((resolve) => {
      release = resolve;
    });
    vi.mocked(runWindowsProbe).mockResolvedValueOnce({
      result: {
        code: null,
        stdout: '',
        output: 'PRIVATE',
        spawnError: 'timed out after 10 ms',
        terminationUnconfirmed: true,
      },
      started: true,
      releaseConfirmed: false,
      released: late,
      closed: Promise.resolve(),
    });
    const first = await preflightCli(cli, runCli, 10);
    expect(first.problems).toHaveLength(2);
    expect(first.problems[1]).toContain('did not confirm that it stopped.');
    expect(requests).toEqual([]);
    const slot = join(root, (await slots(root))[0]!);
    const before = JSON.parse(await fs.readFile(slot, 'utf8')) as { name: string; state: string };
    expect(before.state).toBe('managed');
    expect((await preflightCli(cli, runCli, 1000)).state).toBe('ready');
    expect(requests.every((entry) => basename(entry.directory.path) !== before.name)).toBe(true);
    release(true);
    await vi.waitFor(async () =>
      expect(JSON.parse(await fs.readFile(slot, 'utf8'))).toMatchObject({ state: 'released' }),
    );
    await expect(fs.access(join(root, before.name))).resolves.toBeUndefined();
    expect((await preflightCli(cli, runCli, 1000)).state).toBe('ready');
    await expect(fs.access(join(root, before.name))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(JSON.stringify(first)).not.toContain('PRIVATE');
  });

  it('keeps opaque results even if they claim ordinary completion', async () => {
    const custom = vi.fn((_command: CliCommand, args: string[]) => Promise.resolve(answer(args)));
    expect((await preflightCli(cli, custom, 1000)).state).toBe('ready');
    const directory = custom.mock.calls[0]![0].cwd!;
    expect(await fs.readdir(directory)).toEqual([]);
    expect(requests).toEqual([]);
    expect((await fs.readdir(root)).some((name) => name.endsWith('.retained'))).toBe(true);
    await preflightCli(cli, runCli, 1000);
    expect(await fs.readdir(directory)).toEqual([]);
  });

  it('retains an unmarked configured executable without treating its path as lifetime proof', async () => {
    const configured = {
      command: process.execPath,
      prefix: [fileURLToPath(new URL('./fixtures/readiness-cli.mjs', import.meta.url)), 'ready'],
    };
    const result = await preflightCli(
      cliWithEnvironment(configured, { ...process.env }),
      runCli,
      5000,
    );
    expect(result.state).toBe('ready');
    expect(runWindowsProbe).not.toHaveBeenCalled();
    expect(requests).toEqual([]);
    const folders = (await fs.readdir(root)).filter((name) =>
      /^gg-codex-probe-[0-9a-f]{8}$/.test(name),
    );
    expect(folders).toHaveLength(1);
    expect(await fs.readdir(join(root, folders[0]!))).toEqual([]);
  });

  it('preserves the maintained Job contract across the harness environment copy', async () => {
    expect(
      (await preflightCli(cliWithEnvironment(cli, { FIXTURE: 'only' }), runCli, 1000)).state,
    ).toBe('ready');
    expect(runWindowsProbe).toHaveBeenCalledTimes(4);
    expect(requests).toHaveLength(1);
  });

  it('reports native containment unavailability with fixed output-free guidance', async () => {
    vi.mocked(runWindowsProbe).mockResolvedValueOnce({
      result: {
        code: null,
        stdout: 'PRIVATE_PATH',
        output: 'PRIVATE_TOKEN',
        spawnError: 'probe containment unavailable',
      },
      started: true,
      releaseConfirmed: false,
      released: Promise.resolve(false),
      closed: Promise.resolve(),
    });
    const result = await preflightCli(cli, runCli, 1000);
    expect(result.state).toBe('unknown');
    expect(result.problems[0]).toBe(
      'Codex CLI check could not establish Windows process containment. Check that the Codex CLI starts and responds, then retry preflight.',
    );
    expect(JSON.stringify(result)).not.toContain('PRIVATE');
    expect(requests).toEqual([]);
    await vi.waitFor(async () => expect(await slots(root)).toEqual([]));
  });

  it.each([
    'truncated',
    'oversized',
    'foreign',
    'outside',
    'pending',
    'extra',
    'token',
    'creator',
    'state-array',
    'wrong-volume',
    'route',
  ])('preserves %s metadata byte-for-byte', async (kind) => {
    vi.mocked(cleanupWindowsProbes).mockResolvedValueOnce(['failed']);
    await preflightCli(cli, runCli, 1000);
    const slot = join(root, (await slots(root))[0]!);
    const record = JSON.parse(await fs.readFile(slot, 'utf8')) as Record<string, unknown>;
    const content =
      kind === 'truncated'
        ? '{'
        : kind === 'oversized'
          ? 'x'.repeat(4097)
          : JSON.stringify({
              ...record,
              ...(kind === 'foreign'
                ? { kind: 'someone-else' }
                : kind === 'outside'
                  ? { name: '../outside' }
                  : kind === 'pending'
                    ? { state: 'pending' }
                    : kind === 'token'
                      ? { token: 'foreign' }
                      : kind === 'creator'
                        ? { creator: -1 }
                        : kind === 'state-array'
                          ? { state: ['released'] }
                          : kind === 'wrong-volume'
                            ? {
                                directory: {
                                  ...(record.directory as object),
                                  volumeRoot: 'foreign-volume',
                                },
                              }
                            : kind === 'route'
                              ? { route: [] }
                              : { extra: true }),
            });
    await fs.writeFile(slot, content);
    await preflightCli(cli, runCli, 1000);
    expect(await fs.readFile(slot, 'utf8')).toBe(content);
    expect(requests).toHaveLength(1);
  });

  it('bounds slot discovery and refuses full foreign slots before runner admission', async () => {
    await preflightCli(cli, runCli, 1000);
    const registry = root;
    for (let slot = 0; slot < PROBE_RECOVERY_SLOTS; slot++)
      await fs.writeFile(join(registry, `${PROBE_OWNER_PREFIX}${slot}.json`), 'foreign');
    vi.mocked(runWindowsProbe).mockClear();
    await expect(preflightCli(cli, runCli, 1000)).rejects.toThrow('slots unavailable');
    expect(runWindowsProbe).not.toHaveBeenCalled();
    for (let slot = 0; slot < PROBE_RECOVERY_SLOTS; slot++)
      expect(await fs.readFile(join(registry, `${PROBE_OWNER_PREFIX}${slot}.json`), 'utf8')).toBe(
        'foreign',
      );
  });

  it('preserves legacy unmarked names without enumerating TEMP', async () => {
    const old = join(root, 'gg-codex-probe-12345678');
    await fs.mkdir(old);
    await fs.writeFile(join(old, 'foreign'), 'outside bytes');
    await preflightCli(cli, runCli, 1000);
    expect(await fs.readFile(join(old, 'foreign'), 'utf8')).toBe('outside bytes');
  });

  it.each(['ESRCH', 'EPERM'])(
    'creator %s never authorizes deletion of an unproved folder',
    async (code) => {
      vi.mocked(runWindowsProbe).mockResolvedValueOnce({
        result: {
          code: null,
          stdout: '',
          output: '',
          spawnError: 'timed out after 10 ms',
          terminationUnconfirmed: true,
        },
        started: true,
        releaseConfirmed: false,
        released: new Promise<boolean>(() => undefined),
        closed: Promise.resolve(),
      });
      await preflightCli(cli, runCli, 10);
      const slot = join(root, (await slots(root))[0]!);
      const data = JSON.parse(await fs.readFile(slot, 'utf8')) as {
        creator: number;
        name: string;
        state: string;
      };
      data.creator = 123456;
      await fs.writeFile(slot, JSON.stringify(data));
      const kill = process.kill;
      vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
        if (pid === 123456 && signal === 0)
          throw Object.assign(new Error('PRIVATE_LIVENESS'), { code });
        return kill(pid, signal);
      });
      expect((await preflightCli(cli, runCli, 1000)).state).toBe('ready');
      expect(await fs.readdir(join(root, data.name))).toEqual([]);
      expect(requests.every((entry) => basename(entry.directory.path) !== data.name)).toBe(true);
      expect((await fs.readdir(root)).some((name) => name.endsWith('.retained'))).toBe(
        code === 'ESRCH',
      );
    },
  );
});

describe.runIf(process.platform === 'win32')('native readiness Job and filesystem release', () => {
  let root: string;
  const children: { child: ChildProcess; close: Promise<void> }[] = [];
  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'gg-recovery-native-'));
    for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, root);
  });
  afterEach(async () => {
    for (const entry of children.splice(0)) {
      if (entry.child.exitCode === null && entry.child.signalCode === null) entry.child.kill();
      await entry.close;
    }
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  });

  async function requestIn(parent = root): Promise<ProbeCleanupRequest> {
    await fs.mkdir(parent, { recursive: true });
    const directory = join(parent, 'gg-codex-probe-12345678');
    const record = join(parent, 'record.json');
    await fs.mkdir(directory);
    await fs.writeFile(record, 'fixture');
    const id = async (path: string) => {
      const stats = await fs.lstat(path, { bigint: true });
      return { path, dev: String(stats.dev), ino: String(stats.ino) };
    };
    const ancestors: ProbeCleanupRequest['ancestors'] = [];
    for (let current = parent; ; current = dirname(current)) {
      ancestors.unshift(await id(current));
      if (current === parse(current).root) break;
    }
    return {
      ancestors,
      directory: await id(directory),
      record: { ...(await id(record)), text: 'fixture' },
    };
  }

  it('preserves inherited harmless environment sentinels without falling back to the outer environment', async () => {
    const actual = await vi.importActual<{ runWindowsProbe: typeof runWindowsProbe }>(
      './windows-probe-runner.js',
    );
    vi.stubEnv('GG_PROBE_OMITTED', 'outer harmless sentinel');
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      GG_PROBE_ENV_SENTINEL: 'harmless spaces \u2713\nsecond line',
    };
    delete env.GG_PROBE_OMITTED;
    const execution = await actual.runWindowsProbe(
      {
        command: process.execPath,
        prefix: [
          '-e',
          'process.stdout.write(JSON.stringify({sentinel:process.env.GG_PROBE_ENV_SENTINEL,omitted:process.env.GG_PROBE_OMITTED??null}))',
        ],
        cwd: root,
        env,
      },
      [],
      10000,
    );
    await execution.closed;
    expect(execution.started).toBe(true);
    expect(execution.releaseConfirmed).toBe(true);
    expect(execution.result.code).toBe(0);
    expect(JSON.parse(execution.result.stdout)).toEqual({
      sentinel: env.GG_PROBE_ENV_SENTINEL,
      omitted: null,
    });
  }, 20000);

  it('reports an actual missing helper as no-start without claiming an unstopped CLI', async () => {
    const actual = await vi.importActual<{ runWindowsProbe: typeof runWindowsProbe }>(
      './windows-probe-runner.js',
    );
    vi.stubEnv('SystemRoot', join(root, 'absent-system-root'));
    const execution = await actual.runWindowsProbe(
      { command: process.execPath, prefix: [], cwd: root },
      ['--version'],
      1000,
    );
    await execution.closed;
    expect(execution.started).toBe(false);
    expect(execution.releaseConfirmed).toBe(true);
    expect(await execution.released).toBe(true);
    expect(execution.result.spawnError).toBe('probe containment unavailable');
    expect(execution.result).not.toHaveProperty('terminationUnconfirmed');
  }, 10000);

  it('reports a native pre-creation target failure as no-start while preserving ENOENT', async () => {
    const actual = await vi.importActual<{ runWindowsProbe: typeof runWindowsProbe }>(
      './windows-probe-runner.js',
    );
    const execution = await actual.runWindowsProbe(
      { command: join(root, 'absent-cli.exe'), prefix: [], cwd: root },
      [],
      10000,
    );
    await execution.closed;
    expect(execution.started).toBe(false);
    expect(execution.releaseConfirmed).toBe(true);
    expect(execution.result.spawnError).toBe('ENOENT');
    expect(execution.result).not.toHaveProperty('terminationUnconfirmed');
  }, 20000);

  it.each(['ancestor', 'directory', 'record'] as const)(
    'refuses the same file index with a different recorded %s volume',
    async (part) => {
      const actual = await vi.importActual<{ cleanupWindowsProbes: typeof cleanupWindowsProbes }>(
        './windows-probe-cleanup.js',
      );
      const request = await requestIn();
      const wrong = structuredClone(request);
      const identity = part === 'ancestor' ? wrong.ancestors[0]! : wrong[part];
      identity.dev = String(BigInt(identity.dev) + 1n);
      expect(await actual.cleanupWindowsProbes([wrong])).toEqual(['changed']);
      expect(await fs.readdir(request.directory.path)).toEqual([]);
      expect(await fs.readFile(request.record.path, 'utf8')).toBe('fixture');
      expect(await actual.cleanupWindowsProbes([request])).toEqual(['removed']);
    },
    20000,
  );

  it('holds checked native guard identities against rename even when the CLI cwd is elsewhere', async () => {
    const actual = await vi.importActual<{ runWindowsProbe: typeof runWindowsProbe }>(
      './windows-probe-runner.js',
    );
    const parent = join(root, 'guarded-parent');
    const request = await requestIn(parent);
    const ready = join(root, 'ready');
    const stop = join(root, 'stop');
    const source =
      'const fs=require("node:fs");fs.writeFileSync(process.argv[1],"ready");const timer=setInterval(()=>{if(fs.existsSync(process.argv[2]))clearInterval(timer)},10)';
    // Deliberately keep the fixture cwd outside the checked parent: a cwd lock cannot explain refusal.
    const pending = actual.runWindowsProbe(
      { command: process.execPath, prefix: ['-e', source, ready, stop], cwd: root },
      [],
      15000,
      request,
    );
    try {
      await vi.waitFor(async () => expect(await fs.readFile(ready, 'utf8')).toBe('ready'), {
        timeout: 15000,
      });
      await expect(fs.rename(parent, join(root, 'renamed-parent'))).rejects.toMatchObject({
        code: expect.stringMatching(/EPERM|EACCES|EBUSY/),
      });
      expect(await fs.readFile(request.record.path, 'utf8')).toBe('fixture');
    } finally {
      await fs.writeFile(stop, 'stop');
      const execution = await pending;
      await execution.closed;
    }
    const execution = await pending;
    expect(execution.releaseConfirmed).toBe(true);
    expect(execution.result.code).toBe(0);
    await fs.rename(parent, join(root, 'renamed-parent'));
  }, 30000);

  it('admits no CLI when the native route has a mismatched volume with the same file index', async () => {
    const actual = await vi.importActual<{ runWindowsProbe: typeof runWindowsProbe }>(
      './windows-probe-runner.js',
    );
    const request = await requestIn();
    request.directory.dev = String(BigInt(request.directory.dev) + 1n);
    const witness = join(root, 'must-not-start');
    const execution = await actual.runWindowsProbe(
      {
        command: process.execPath,
        prefix: ['-e', 'require("node:fs").writeFileSync(process.argv[1],"started")', witness],
        cwd: root,
      },
      [],
      10000,
      request,
    );
    await execution.closed;
    expect(execution.started).toBe(false);
    expect(execution.releaseConfirmed).toBe(true);
    expect(execution.result.spawnError).toBe('probe containment unavailable');
    await expect(fs.access(witness)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readFile(request.record.path, 'utf8')).toBe('fixture');
    expect(await fs.readdir(request.directory.path)).toEqual([]);
  }, 20000);

  it('refuses cleanup when an existing ancestor DELETE handle conflicts with its traversal guard', async () => {
    const actual = await vi.importActual<{ cleanupWindowsProbes: typeof cleanupWindowsProbes }>(
      './windows-probe-cleanup.js',
    );
    const request = await requestIn(join(root, 'guarded-parent'));
    const script = String.raw`
$ErrorActionPreference='Stop'
$request=([Console]::In.ReadLine() | ConvertFrom-Json)
$parameters=New-Object System.CodeDom.Compiler.CompilerParameters
$parameters.GenerateInMemory=$true
$parameters.Win32Resource=[string]$request.resource
[void]$parameters.ReferencedAssemblies.Add('System.dll')
Add-Type -CompilerParameters $parameters -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class GuardFixture {
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
  public static extern SafeFileHandle CreateFile(string path,uint access,uint share,IntPtr security,uint creation,uint flags,IntPtr template);
}
'@ | Out-Null
$handle=[GuardFixture]::CreateFile([string]$request.path,0x10000,7,[IntPtr]::Zero,3,0x02200000,[IntPtr]::Zero)
if($handle.IsInvalid){throw 'disposable handle unavailable'}
try {[Console]::Out.WriteLine('READY');[void][Console]::In.ReadLine()}finally{$handle.Dispose()}
`;
    const child = spawn(
      join(
        process.env.SystemRoot ?? 'C:\\Windows',
        'System32/WindowsPowerShell/v1.0/powershell.exe',
      ),
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(script, 'utf16le').toString('base64'),
      ],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const close = new Promise<void>((resolve) => child.once('close', () => resolve()));
    children.push({ child, close });
    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString('utf8');
    });
    child.stderr.resume();
    child.stdin.write(
      JSON.stringify({
        path: dirname(request.directory.path),
        resource: fileURLToPath(new URL('./probe-empty.res', import.meta.url)),
      }) + '\n',
    );
    try {
      await vi.waitFor(() => expect(output).toContain('READY'), { timeout: 10000 });
      expect(await actual.cleanupWindowsProbes([request])).toEqual(['changed']);
      expect(await fs.readFile(request.record.path, 'utf8')).toBe('fixture');
      expect(await fs.readdir(request.directory.path)).toEqual([]);
    } finally {
      child.stdin.end('\n');
      await close;
    }
    expect(await actual.cleanupWindowsProbes([request])).toEqual(['removed']);
  }, 30000);

  it('runs public no-turn readiness with actual Jobs and preserves the long cwd limit', async () => {
    const native = await vi.importActual<{ runWindowsProbe: typeof runWindowsProbe }>(
      './windows-probe-runner.js',
    );
    const cleanup = await vi.importActual<{ cleanupWindowsProbes: typeof cleanupWindowsProbes }>(
      './windows-probe-cleanup.js',
    );
    vi.mocked(runWindowsProbe).mockImplementation(native.runWindowsProbe);
    vi.mocked(cleanupWindowsProbes).mockImplementation(cleanup.cleanupWindowsProbes);
    let longTemp = root;
    while (longTemp.length < 226 - 21) longTemp = join(longTemp, 'segment-abcdefghij');
    longTemp = join(longTemp, 'x'.repeat(226 - longTemp.length - 1));
    await fs.mkdir(longTemp, { recursive: true });
    for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, longTemp);
    const result = await preflightCli(
      standardJobTreeCli({
        command: process.execPath,
        prefix: [fileURLToPath(new URL('./fixtures/readiness-cli.mjs', import.meta.url)), 'ready'],
      }),
      runCli,
      5000,
    );
    expect(result).toEqual({
      state: 'ready',
      ok: true,
      version: '0.160.0',
      authenticated: true,
      problems: [],
    });
    expect(await fs.readdir(longTemp)).toEqual([]);
  }, 30_000);

  it('refuses an actual live closed-pipe cwd holder, then removes the same identity after close', async () => {
    const actual = await vi.importActual<{ cleanupWindowsProbes: typeof cleanupWindowsProbes }>(
      './windows-probe-cleanup.js',
    );
    const directory = join(root, 'gg-codex-probe-12345678');
    await fs.mkdir(directory);
    const record = join(root, 'record.json');
    await fs.writeFile(record, 'fixture');
    const parents: { path: string; dev: string; ino: string }[] = [];
    const path = await import('node:path');
    for (let current = root; ; current = path.dirname(current)) {
      parents.unshift({
        path: current,
        dev: String((await fs.lstat(current, { bigint: true })).dev),
        ino: String((await fs.lstat(current, { bigint: true })).ino),
      });
      if (current === path.parse(current).root) break;
    }
    const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},15000)'], {
      cwd: directory,
      windowsHide: true,
      stdio: 'ignore',
    });
    const close = new Promise<void>((resolve) => child.once('close', () => resolve()));
    children.push({ child, close });
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve);
      child.once('error', reject);
    });
    const request: ProbeCleanupRequest = {
      ancestors: parents,
      directory: {
        path: directory,
        dev: String((await fs.lstat(directory, { bigint: true })).dev),
        ino: String((await fs.lstat(directory, { bigint: true })).ino),
      },
      record: {
        path: record,
        dev: String((await fs.lstat(record, { bigint: true })).dev),
        ino: String((await fs.lstat(record, { bigint: true })).ino),
        text: 'fixture',
      },
    };
    expect(await actual.cleanupWindowsProbes([request])).toEqual(['held']);
    expect(child.exitCode).toBeNull();
    expect(await fs.readFile(record, 'utf8')).toBe('fixture');
    child.kill();
    await close;
    expect(await actual.cleanupWindowsProbes([request])).toEqual(['removed']);
  }, 20_000);

  it('does not mistake root/pipes close for release of an actual Job descendant', async () => {
    const actual = await vi.importActual<{ runWindowsProbe: typeof runWindowsProbe }>(
      './windows-probe-runner.js',
    );
    const witness = join(root, 'descendant-started');
    // detached avoids Node's own parent-exit Job, while the non-breakaway outer probe Job
    // still contains the descendant. The child handshake proves the holder actually started.
    const childSource =
      'require("node:fs").writeFileSync(process.argv[1],"started");setTimeout(()=>{},15000)';
    const source = `const{spawn}=require('node:child_process');const fs=require('node:fs');const c=spawn(process.execPath,['-e',${JSON.stringify(childSource)},${JSON.stringify(witness)}],{stdio:'ignore',detached:true,windowsHide:true});c.unref();const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(witness)})){clearInterval(timer);process.stdout.write('DESCENDANT_STARTED')}},10)`;
    const execution = await actual.runWindowsProbe(
      { command: process.execPath, prefix: [], cwd: root },
      ['-e', source],
      3000,
    );
    expect(execution.result.output).toContain('DESCENDANT_STARTED');
    expect(execution.result.spawnError).toBe('timed out after 3000 ms');
    expect(execution.releaseConfirmed).toBe(true);
    expect(await execution.released).toBe(true);
    await execution.closed;
  }, 20_000);
});
