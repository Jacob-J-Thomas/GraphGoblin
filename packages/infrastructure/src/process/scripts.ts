import { spawn, type ChildProcess } from 'node:child_process';
import type { ScriptPort, ScriptRunRequest, ScriptRunResult } from '@graphgoblin/engine';
import { BoundedOutputCapture } from './output-capture.js';

export interface ProcessScriptsOptions {
  /** Cap on captured stdout and stderr, each. Default 10 MiB. */
  maxOutputBytes?: number;
  /** Environment the script inherits before the request's own variables are applied. Default: this process's environment. */
  baseEnv?: NodeJS.ProcessEnv;
  /** Injected for tests. */
  spawnImpl?: typeof spawn;
  platform?: NodeJS.Platform;
}

/** `taskkill` exit code when no process with the PID exists. */
const TASKKILL_NOT_FOUND = 128;

const hasExited = (child: ChildProcess): boolean =>
  child.exitCode !== null || child.signalCode !== null;

const GROUP_EXIT_POLL_MS = 25;
/** Below every caller's own kill deadline (the Claude runner allows 5 seconds). */
const GROUP_EXIT_LIMIT_MS = 4000;

/**
 * POSIX: wait until a signalled process group has no members. Only `ESRCH` proves absence; any
 * other answer (including `EPERM`) keeps waiting until the bound, which then reports `false`. A
 * descendant that left the group with `setsid` is outside this guarantee.
 */
export function waitForProcessGroupExit(
  groupId: number,
  probe: (groupId: number) => void = (id) => process.kill(-id, 0),
  limitMs = GROUP_EXIT_LIMIT_MS,
  intervalMs = GROUP_EXIT_POLL_MS,
): Promise<boolean> {
  const deadline = performance.now() + limitMs;
  return new Promise((resolve) => {
    const check = (): void => {
      try {
        probe(groupId);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
          resolve(true);
          return;
        }
      }
      if (performance.now() >= deadline) resolve(false);
      else setTimeout(check, intervalMs);
    };
    check();
  });
}

/**
 * Kill a process and everything it started. Windows has no process groups or POSIX signals, so
 * `taskkill /T /F` is used there; elsewhere the child was started detached as a group leader and
 * the whole group is signalled.
 *
 * On Windows a root that is verifiably gone counts as released: Node has observed its exit, or
 * taskkill found no process with its PID and Node then reports the exit. A root Node saw exit is
 * never signalled, because Node has closed its handle and Windows may already have reused the PID.
 * Any other taskkill failure leaves the state undetermined and reports `false`. A descendant that
 * inherited the root's output keeps it open; callers confirm release only when it closes.
 *
 * On macOS the group is reported released only once it has no members left (or already had none),
 * matching the Windows meaning of `true`; a group still populated at the bound reports `false`.
 * Other POSIX hosts report release once the group signal is delivered, as before.
 */
export function killTree(
  child: ChildProcess,
  platform: NodeJS.Platform = process.platform,
  spawnImpl: typeof spawn = spawn,
): Promise<boolean> {
  if (child.pid === undefined) return Promise.resolve(true);
  if (platform === 'win32') {
    if (hasExited(child)) return Promise.resolve(true);
    return new Promise((resolve) => {
      let killer: ChildProcess;
      try {
        killer = spawnImpl('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch {
        try {
          child.kill();
        } catch {
          /* no confirmed root cleanup */
        }
        resolve(false);
        return;
      }
      // Killing just the root is best effort; it never establishes tree cleanup.
      killer.once('error', () => {
        try {
          child.kill();
        } catch {
          /* no confirmed root cleanup */
        }
        resolve(false);
      });
      killer.once('close', (code) => {
        if (code !== TASKKILL_NOT_FOUND) resolve(code === 0);
        // No process has the PID, so the root is no longer running: it exited on its own before
        // taskkill looked. Release is claimed once Node reports that exit; the caller's deadline
        // bounds this wait.
        else if (hasExited(child)) resolve(true);
        else child.once('exit', () => resolve(true));
      });
    });
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
    // macOS: a delivered signal is not an exit, so release waits until the group is empty (#813).
    // Linux keeps reporting delivery: in the container, Node runs as PID 1 without an init and
    // never reaps orphaned grandchildren, whose zombies would keep the group populated.
    return platform === 'darwin' ? waitForProcessGroupExit(child.pid) : Promise.resolve(true);
  } catch (error) {
    // macOS: no process has this group id, which is exactly the release condition.
    if (platform === 'darwin' && (error as NodeJS.ErrnoException).code === 'ESRCH')
      return Promise.resolve(true);
    try {
      child.kill('SIGKILL');
    } catch {
      /* no confirmed root cleanup */
    }
    return Promise.resolve(false);
  }
}

export class ProcessScripts implements ScriptPort {
  private readonly maxOutputBytes: number;
  private readonly baseEnv: NodeJS.ProcessEnv;
  private readonly spawnImpl: typeof spawn;
  private readonly platform: NodeJS.Platform;

  constructor(options: ProcessScriptsOptions = {}) {
    this.maxOutputBytes = options.maxOutputBytes ?? 10 * 1024 * 1024;
    this.baseEnv = options.baseEnv ?? process.env;
    this.spawnImpl = options.spawnImpl ?? spawn;
    this.platform = options.platform ?? process.platform;
  }

  run(request: ScriptRunRequest): Promise<ScriptRunResult> {
    const notStarted: ScriptRunResult = {
      state: 'definitely-not-started',
      exitCode: null,
      stdout: '',
      stderr: '',
      stdoutBytes: 0,
      stderrBytes: 0,
      timedOut: false,
      stdoutOverflow: false,
      stderrOverflow: false,
    };
    // Do not spawn and then kill a command whose cancellation is already known.
    if (request.signal.aborted) return Promise.resolve(notStarted);
    const stdout = new BoundedOutputCapture(request.maxStdoutBytes ?? this.maxOutputBytes);
    const stderr = new BoundedOutputCapture(request.maxStderrBytes ?? this.maxOutputBytes);
    return new Promise((resolve) => {
      let child: ChildProcess;
      try {
        child = this.spawnImpl(request.command, request.args, {
          cwd: request.cwd,
          env: { ...(request.inheritEnv === false ? {} : this.baseEnv), ...request.env },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
          detached: this.platform !== 'win32',
          shell: false,
        });
      } catch {
        // Node rejects some commands synchronously (notably .cmd/.bat with EINVAL).
        resolve({
          ...notStarted,
          stderr: request.maxStderrBytes === undefined ? 'spawn failed: PROCESS_START_FAILED' : '',
        });
        return;
      }

      let spawned = false;
      child.once('spawn', () => {
        spawned = true;
      });
      let timedOut = false;
      let settled = false;
      let killing: Promise<boolean> | undefined;
      let closed = false;
      let treeConfirmed = false;
      let closeCode: number | null = null;
      let cleanupTimer: ReturnType<typeof setTimeout> | undefined;
      child.stdout?.on('data', (chunk: Buffer) => {
        if (!settled) stdout.append(chunk);
      });
      child.stderr?.on('data', (chunk: Buffer) => {
        if (!settled) stderr.append(chunk);
      });

      const kill = (): void => {
        if (settled || killing) return;
        // Five seconds bounds acknowledgement of explicit native termination, not normal drain.
        cleanupTimer = setTimeout(() => finish(null, 'outcome-uncertain', true), 5000);
        killing = killTree(child, this.platform, this.spawnImpl);
        void killing.then((confirmed) => {
          if (!confirmed) finish(null, 'outcome-uncertain', true);
          else {
            treeConfirmed = true;
            if (closed) finish(closeCode);
          }
        });
      };
      const timer =
        request.timeoutMs !== undefined
          ? setTimeout(() => {
              timedOut = true;
              kill();
            }, request.timeoutMs)
          : undefined;
      const onAbort = (): void => kill();
      const finish = (
        exitCode: number | null,
        state: ScriptRunResult['state'] = 'completed',
        terminationUnconfirmed = false,
      ): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        clearTimeout(cleanupTimer);
        request.signal.removeEventListener('abort', onAbort);
        const errorText = stderr.text();
        resolve({
          state,
          exitCode,
          ...(terminationUnconfirmed ? { terminationUnconfirmed: true as const } : {}),
          timedOut,
          stdout: stdout.text(),
          stdoutBytes: stdout.byteLength,
          stderrBytes: stderr.byteLength,
          stderr:
            state === 'definitely-not-started' && request.maxStderrBytes === undefined
              ? `${errorText}${errorText ? '\n' : ''}spawn failed: PROCESS_START_FAILED`
              : errorText,
          stderrOverflow: stderr.overflow,
          stdoutOverflow: stdout.overflow,
        });
      };

      child.on('error', () => {
        if (spawned) kill();
        finish(null, spawned ? 'outcome-uncertain' : 'definitely-not-started');
      });
      child.on('close', (code) => {
        closed = true;
        closeCode = code;
        if (!killing || treeConfirmed) finish(code);
      });

      if (request.signal.aborted) onAbort();
      else request.signal.addEventListener('abort', onAbort, { once: true });
      if (child.stdin) {
        child.stdin.on('error', () => undefined);
        if (request.stdin !== undefined) child.stdin.end(request.stdin);
        else child.stdin.end();
      }
    });
  }
}
