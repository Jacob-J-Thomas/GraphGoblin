import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { runWindowsProbe } from './windows-probe-runner.js';

vi.mock('node:child_process', { spy: true });

class Helper extends EventEmitter {
  pid: number | undefined = 12345;
  stdout = new PassThrough();
  stderr = new PassThrough();
  stdin = new PassThrough();
  kill = vi.fn(() => true);
  message(value: unknown): void {
    this.stdout.write(JSON.stringify(value) + '\n');
  }
  close(): void {
    this.emit('close', 0, null);
  }
}

let helper: Helper;
const cli = { command: process.execPath, prefix: ['fixture.mjs'], cwd: 'private-fixture' };
beforeEach(() => {
  vi.useFakeTimers();
  helper = new Helper();
  vi.mocked(spawn).mockReturnValue(helper as unknown as ReturnType<typeof spawn>);
});
afterEach(() => {
  helper.close();
  helper.stdout.destroy();
  helper.stderr.destroy();
  helper.stdin.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('keeps a valid result and native release separate from helper close', async () => {
  const pending = runWindowsProbe(cli, ['--version'], 1000);
  helper.message({
    kind: 'result',
    code: 0,
    output: 'codex-cli 0.160.0',
    stdout: 'codex-cli 0.160.0',
    started: true,
    released: true,
  });
  const execution = await pending;
  expect(execution.result).toEqual({
    code: 0,
    output: 'codex-cli 0.160.0',
    stdout: 'codex-cli 0.160.0',
  });
  expect(execution.releaseConfirmed).toBe(true);
  expect(execution.started).toBe(true);
  expect(await execution.released).toBe(true);
  let closed = false;
  void execution.closed.then(() => {
    closed = true;
  });
  await Promise.resolve();
  expect(closed).toBe(false);
  helper.close();
  await execution.closed;
});

it('publishes a late Job release without rewriting the original unconfirmed timeout', async () => {
  const pending = runWindowsProbe(cli, ['--version'], 1000);
  helper.message({
    kind: 'result',
    code: null,
    output: '',
    stdout: '',
    spawnError: 'timed out after 1000 ms',
    terminationUnconfirmed: true,
    started: true,
    released: false,
  });
  const execution = await pending;
  const original = JSON.stringify(execution.result);
  expect(execution.releaseConfirmed).toBe(false);
  helper.message({ kind: 'released' });
  helper.close();
  expect(await execution.released).toBe(true);
  expect(JSON.stringify(execution.result)).toBe(original);
  await execution.closed;
});

it.each([
  'not JSON PRIVATE_PAYLOAD',
  'null',
  '[]',
  '{"kind":"released"}',
  '{"kind":"other"}',
  '{"kind":"result","code":0,"output":"","stdout":"","released":true}',
  '{"kind":"result","started":false,"code":0,"output":"","stdout":"","released":true}',
  '{"kind":"result","started":false,"code":null,"output":"PRIVATE","stdout":"","released":true,"spawnError":"probe containment unavailable"}',
  '{"kind":"result","started":false,"code":null,"output":"","stdout":"","released":false,"spawnError":"probe containment unavailable"}',
  '{"kind":"result","started":true,"code":"0","output":"","stdout":"","released":true}',
  '{"kind":"result","started":true,"code":0,"output":[],"stdout":"","released":true}',
  '{"kind":"result","started":true,"code":0,"output":"","stdout":[],"released":true}',
  '{"kind":"result","started":true,"code":0,"output":"","stdout":"","released":"true"}',
  '{"kind":"result","started":true,"code":0,"output":"","stdout":"","released":true,"spawnError":42}',
  '{"kind":"result","started":true,"code":0,"output":"","stdout":"","released":false}',
  '{"kind":"result","started":true,"code":null,"output":"","stdout":"","released":true}',
  '{"kind":"result","started":true,"code":0,"output":"","stdout":"","released":true,"terminationUnconfirmed":true}',
  '{"kind":"result","started":true,"code":0,"output":"","stdout":"","released":true,"extra":"PRIVATE"}',
])('refuses malformed helper protocol without exposing it: %s', async (message) => {
  const pending = runWindowsProbe(cli, ['--version'], 1000);
  helper.stdout.write(message + '\n');
  helper.close();
  const execution = await pending;
  expect(execution.result).toEqual({
    code: null,
    output: '',
    stdout: '',
    spawnError: 'probe containment unavailable',
    terminationUnconfirmed: true,
  });
  expect(await execution.released).toBe(false);
  expect(execution.started).toBeUndefined();
});

it('reports a helper that could not spawn as proven no-start without inventing an unstopped CLI', async () => {
  helper.pid = undefined;
  const pending = runWindowsProbe(cli, ['--version'], 1000);
  helper.emit('error', new Error('PRIVATE_MISSING_HELPER'));
  helper.close();
  const execution = await pending;
  expect(execution.started).toBe(false);
  expect(execution.releaseConfirmed).toBe(true);
  expect(await execution.released).toBe(true);
  expect(execution.result).toEqual({
    code: null,
    output: '',
    stdout: '',
    spawnError: 'probe containment unavailable',
  });
  await execution.closed;
});

it('treats synchronous helper spawn rejection as no-start and closes its lifecycle', async () => {
  vi.mocked(spawn).mockImplementationOnce(() => {
    throw new Error('PRIVATE_SPAWN_ARGUMENT');
  });
  const execution = await runWindowsProbe(cli, ['--version'], 1000);
  expect(execution.started).toBe(false);
  expect(execution.releaseConfirmed).toBe(true);
  expect(await execution.released).toBe(true);
  expect(execution.result).not.toHaveProperty('terminationUnconfirmed');
  await execution.closed;
});

it('accepts only explicit empty pre-creation failure as native no-start evidence', async () => {
  const pending = runWindowsProbe(cli, ['--version'], 1000);
  helper.message({
    kind: 'result',
    code: null,
    output: '',
    stdout: '',
    spawnError: 'probe containment unavailable',
    started: false,
    released: true,
  });
  helper.close();
  const execution = await pending;
  expect(execution.started).toBe(false);
  expect(execution.releaseConfirmed).toBe(true);
  expect(execution.result).not.toHaveProperty('terminationUnconfirmed');
  expect(await execution.released).toBe(true);
});

it('inherits the intended environment without placing harmless sentinel values in cmdlet input', async () => {
  const env = { GG_PROBE_ENV_SENTINEL: 'harmless sentinel with spaces and unicode \u2713' };
  const pending = runWindowsProbe({ ...cli, env }, ['--version'], 1000);
  const options = vi.mocked(spawn).mock.calls[0]?.[2];
  expect(options?.env).toEqual(env);
  const wire = String(helper.stdin.read());
  expect(wire).not.toContain(env.GG_PROBE_ENV_SENTINEL);
  expect(wire).not.toContain('GG_PROBE_ENV_SENTINEL');
  expect((JSON.parse(wire) as { payload: object }).payload).not.toHaveProperty('environment');
  helper.message({
    kind: 'result',
    code: 0,
    output: 'ok',
    stdout: 'ok',
    started: true,
    released: true,
  });
  helper.close();
  expect((await pending).result.stdout).toBe('ok');
});

it('does not mint a release receipt after corrupt late protocol', async () => {
  const pending = runWindowsProbe(cli, ['--version'], 1000);
  helper.message({
    kind: 'result',
    code: null,
    output: '',
    stdout: '',
    spawnError: 'timed out after 1000 ms',
    terminationUnconfirmed: true,
    started: true,
    released: false,
  });
  const execution = await pending;
  helper.stdout.write('PRIVATE_INVALID\n');
  helper.message({ kind: 'released' });
  helper.close();
  expect(await execution.released).toBe(false);
  expect(execution.result.spawnError).toBe('timed out after 1000 ms');
});

it('bounds helper lifetime and signals only the exact owned helper', async () => {
  const pending = runWindowsProbe(cli, ['--version'], 1000);
  await vi.advanceTimersByTimeAsync(9000);
  const execution = await pending;
  expect(helper.kill).toHaveBeenCalledTimes(1);
  expect(execution.result.terminationUnconfirmed).toBe(true);
  expect(await execution.released).toBe(false);
});

it('bounds incomplete protocol retention', async () => {
  const pending = runWindowsProbe(cli, ['--version'], 1000);
  helper.stdout.write(Buffer.alloc(4 * 1024 * 1024 + 1, 'x'));
  helper.close();
  expect((await pending).result.spawnError).toBe('probe containment unavailable');
  expect(helper.kill).toHaveBeenCalledTimes(1);
});

it.each(['error', 'stdin', 'close'])(
  'keeps an unavailable %s observation conservative',
  async (event) => {
    const pending = runWindowsProbe(cli, ['--version'], 1000);
    if (event === 'error') helper.emit('error', new Error('PRIVATE_ERROR'));
    if (event === 'stdin') helper.stdin.emit('error', new Error('PRIVATE_PIPE_ERROR'));
    helper.close();
    const execution = await pending;
    expect(execution.result.spawnError).toBe('probe containment unavailable');
    expect(await execution.released).toBe(false);
  },
);

it('decodes a UTF-8 character split across protocol chunks', async () => {
  const pending = runWindowsProbe({ ...cli, env: { FIXTURE: 'only' } }, ['--version'], 1000);
  const text = 'warning \u{1f642}';
  const bytes = Buffer.from(
    JSON.stringify({
      kind: 'result',
      code: 0,
      output: text,
      stdout: text,
      started: true,
      released: true,
    }) + '\n',
  );
  const split = bytes.indexOf(Buffer.from('\u{1f642}')) + 2;
  helper.stdout.write(bytes.subarray(0, split));
  helper.stdout.write(bytes.subarray(split));
  helper.close();
  expect((await pending).result.stdout).toBe(text);
});
