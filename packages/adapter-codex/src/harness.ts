import { readinessFailure } from '@graphgoblin/domain';
import type { Effort } from '@graphgoblin/contracts';
import {
  harnessFailureSubmission,
  type HarnessEvent,
  type HarnessPort,
  type HarnessPreflight,
  type HarnessResult,
  type HarnessSession,
  type HarnessStartRequest,
  type HarnessTurnRequest,
  type Logger,
} from '@graphgoblin/engine';
import type { ThreadEvent } from '@openai/codex-sdk';
import {
  bundledCli,
  cliFor,
  preflightCli,
  runCli,
  type CliCommand,
  type CliRunner,
} from './cli.js';
import { toolClient, type CodexClientFactory } from './client.js';
import { TurnAccumulator } from './events.js';
import { clientOptions, threadOptions, type ResolvedSettings } from './options.js';
import { EventQueue } from './queue.js';
import { inspectMachine, planTools, redact, type ToolPlan } from './tools.js';

export type { CodexClientFactory, CodexClientLike, CodexThreadLike } from './client.js';

export interface CodexHarnessOptions {
  /** Path to a `codex` executable (or a `.js` launcher). Default: the CLI bundled with the SDK. */
  codexBinary?: string;
  logger?: Logger;
  /** Model when a request names none. Default `gpt-6-luna`. */
  model?: string;
  /** Effort when a request names none. Default `low`. */
  effort?: Effort;
  /** Environment for the CLI. Default: inherit this process's environment. */
  env?: Record<string, string>;
  /** Timeout for each direct CLI call: preflight checks and the listings before a turn. Default 15 s. */
  preflightTimeoutMs?: number;
  /**
   * Acknowledgement bound after a turn is aborted: the CLI's output must end within it, or the
   * turn fails `HARNESS_TERMINATION_UNCONFIRMED`. Default 5 s, the harness bound of ADR-0049.
   */
  cancelGraceMs?: number;
  /**
   * Injected for tests. Default: the SDK's `Codex`, started after the read-only listings the
   * turn's tool access needs (`tools.ts`, ADR-0096).
   */
  clientFactory?: CodexClientFactory;
  /** Injected for tests. Default: spawn the CLI (preflight and the per-turn listings). */
  cliRunner?: CliRunner;
}

export const DEFAULT_MODEL = 'gpt-6-luna';
const DEFAULT_EFFORT: Effort = 'low';

function abortError(): Error {
  return new DOMException('The Codex turn was aborted', 'AbortError');
}

const TERMINATION_UNCONFIRMED = 'HARNESS_TERMINATION_UNCONFIRMED';

function terminationUnconfirmed(graceMs: number): Error {
  return Object.assign(
    new Error(
      `Codex CLI termination was not confirmed: its output stayed open ${graceMs} ms after the turn was aborted, so a process it started may still be running`,
    ),
    { code: TERMINATION_UNCONFIRMED, retriable: false },
  );
}

/** A turn result rejects only with errors built by this harness, never with a non-object. */
function isTerminationUnconfirmed(error: unknown): boolean {
  return String((error as { code?: unknown }).code).toUpperCase() === TERMINATION_UNCONFIRMED;
}

/**
 * `HarnessPort` over `@openai/codex-sdk`.
 *
 * Tool access: each turn's `--config` follows its resolved access, instructions and raw overrides
 * as `tools.ts` describes (ADR-0096), on fresh and resumed turns alike. Codex's event stream
 * reports no MCP server status, so no `tools` event is emitted.
 *
 * Cancellation: the SDK accepts an `AbortSignal` per turn and passes it to `child_process.spawn`,
 * which kills the CLI process when it fires. The SDK keeps the child private, so no pid is
 * reachable and a GraphGoblin-side tree kill is not possible. The SDK's event stream ends only when
 * the CLI's stdout closes, which a process the CLI started can hold open after the kill. An aborted
 * turn therefore stops waiting after `cancelGraceMs` and fails `HARNESS_TERMINATION_UNCONFIRMED`
 * instead of waiting for that stream (ADR-0049). Verified on 2026-10-02 (CLI 0.160.0,
 * `workspace-write` and `danger-full-access`) that aborting mid-command also ends the shell command
 * Codex was running, because Codex runs commands inside its own job object. See
 * docs/06-harness-integration.md, "Cancellation".
 */
export class CodexHarness implements HarnessPort {
  readonly id = 'codex' as const;
  private readonly model: string;
  private readonly effort: Effort;
  private readonly clientFactory: CodexClientFactory;
  private readonly cliRunner: CliRunner;

  constructor(private readonly options: CodexHarnessOptions = {}) {
    this.model = options.model ?? DEFAULT_MODEL;
    this.effort = options.effort ?? DEFAULT_EFFORT;
    this.cliRunner = options.cliRunner ?? runCli;
    this.clientFactory =
      options.clientFactory ??
      ((o, plan) =>
        toolClient(o, plan, (workingDirectory, signal, needs) =>
          inspectMachine(
            this.cli(),
            this.cliRunner,
            this.cliTimeoutMs,
            workingDirectory,
            signal,
            needs,
          ),
        ));
  }

  private get cliTimeoutMs(): number {
    return this.options.preflightTimeoutMs ?? 15_000;
  }

  /** The CLI sessions use, with the sessions' environment: preflight and the listings run it. */
  private cli(): CliCommand | undefined {
    const cli = this.options.codexBinary ? cliFor(this.options.codexBinary) : bundledCli();
    return cli && this.options.env ? { ...cli, env: this.options.env } : cli;
  }

  preflight(): Promise<HarnessPreflight> {
    return preflightCli(this.cli(), this.cliRunner, this.cliTimeoutMs).catch(() =>
      readinessFailure('codex', 'unknown'),
    );
  }

  start(request: HarnessStartRequest, signal: AbortSignal): HarnessSession {
    return this.open(request, signal, undefined);
  }

  /**
   * Resumed turns carry the node's full settings, tool access and instructions included, so
   * `resumeThread` gets the same options and configuration as `startThread`.
   */
  resume(sessionId: string, request: HarnessStartRequest, signal: AbortSignal): HarnessSession {
    return this.open(request, signal, sessionId);
  }

  /** A configuration the CLI cannot be given is refused before any CLI work. */
  private open(
    request: HarnessStartRequest,
    signal: AbortSignal,
    resumeId: string | undefined,
  ): HarnessSession {
    let plan: ToolPlan;
    try {
      plan = planTools(request);
    } catch (error) {
      return refusedSession(error as RefusalError, this.options.logger);
    }
    return this.run(this.resolve(request), plan, request.turn, signal, resumeId);
  }

  private resolve(request: HarnessStartRequest): ResolvedSettings {
    return {
      model: request.model ?? this.model,
      effort: request.effort ?? this.effort,
      options: request.options,
      workingDirectory: request.workingDirectory,
    };
  }

  private run(
    settings: ResolvedSettings,
    plan: ToolPlan,
    turn: HarnessTurnRequest,
    signal: AbortSignal,
    resumeId: string | undefined,
  ): HarnessSession {
    const logger = this.options.logger;
    const client = this.clientFactory(
      clientOptions(plan.config, this.options.codexBinary, this.options.env),
      plan,
    );
    const perThread = threadOptions(settings);
    logger?.debug(
      {
        model: settings.model,
        effort: settings.effort,
        providerEffort: perThread.modelReasoningEffort,
      },
      'codex: reasoning effort sent to the CLI',
    );
    const thread = resumeId
      ? client.resumeThread(resumeId, perThread)
      : client.startThread(perThread);

    const controller = new AbortController();
    // After an abort the CLI's output must end within the acknowledgement bound. A descendant that
    // inherited its stdout can hold the SDK's stream open after the CLI is killed; then the turn is
    // reported as unconfirmed termination rather than awaited indefinitely.
    const grace = this.options.cancelGraceMs ?? 5_000;
    let finished = false;
    let acknowledgement: ReturnType<typeof setTimeout> | undefined;
    // The one step currently waiting. Each wait registers here and unregisters when its step
    // settles, so nothing long-lived keeps a consumed step (or its event) reachable. Until the
    // turn finishes, the pump only ever waits in `bounded`, and it moves from one step to the next
    // within a single microtask chain, so the deadline (a timer) always finds a wait registered.
    let interrupt: ((error: Error) => void) | undefined;
    controller.signal.addEventListener(
      'abort',
      () => {
        if (finished) return;
        acknowledgement = setTimeout(() => interrupt?.(terminationUnconfirmed(grace)), grace);
      },
      { once: true },
    );
    const bounded = <T>(work: Promise<T>): Promise<T> =>
      new Promise<T>((resolve, reject) => {
        interrupt = reject;
        // The work's outcome is observed even after the deadline has won; the wait unregisters
        // as soon as the step settles.
        work
          .finally(() => {
            interrupt = undefined;
          })
          .then(resolve, reject);
      });
    const onAbort = (): void => controller.abort();
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });

    const queue = new EventQueue<HarnessEvent>();
    const accumulator = new TurnAccumulator(resumeId ? 'resumed' : 'fresh');

    let resolveId!: (id: string) => void;
    let rejectId!: (error: unknown) => void;
    const sessionId = new Promise<string>((resolve, reject) => {
      resolveId = resolve;
      rejectId = reject;
    });
    // The engine reads ids from events; nobody may await this promise, so never leave it unhandled.
    sessionId.catch(() => undefined);

    let accepted = false;
    let nativeResumeId: string | undefined;
    let announced: string | undefined;
    const announce = (id: string): void => {
      if (announced === id) return;
      announced = id;
      resolveId(id);
      queue.push({ type: 'session', sessionId: id, mode: resumeId ? 'resumed' : 'fresh' });
    };
    // A requested handle is provenance, not evidence of reuse. Await native thread.started.

    const pump = async (): Promise<HarnessResult> => {
      let iterator: AsyncIterator<ThreadEvent | { type: string }> | undefined;
      let exhausted = false;
      try {
        if (controller.signal.aborted) throw abortError();
        const streamed = await bounded(
          thread.runStreamed(turn.prompt, {
            ...(turn.outputSchema ? { outputSchema: turn.outputSchema } : {}),
            signal: controller.signal,
          }),
        );
        iterator = streamed.events[Symbol.asyncIterator]();
        for (;;) {
          const step = await bounded(
            iterator.next().catch((error: unknown) => {
              exhausted = true;
              throw error;
            }),
          );
          if (step.done) {
            exhausted = true;
            break;
          }
          const event = step.value;
          for (const out of accumulator.push(event)) {
            if (out.type === 'submitted') accepted = true;
            if (out.type === 'session') {
              if (resumeId && out.sessionId !== resumeId) {
                controller.abort();
                throw Object.assign(new Error('Codex did not resume the requested conversation'), {
                  code: 'HARNESS_SESSION_MISSING',
                  submission: 'session-missing',
                  retriable: false,
                });
              }
              if (resumeId) {
                nativeResumeId = out.sessionId;
                resolveId(out.sessionId);
              } else announce(out.sessionId);
            } else queue.push(out);
          }
        }
      } catch (error) {
        // Even cancellation cannot discard higher-ranked terminal evidence from this boundary.
        accumulator.fail(error);
        // Close the stream as `for await` would. Never await it: after an unconfirmed termination
        // the SDK's generator is still waiting for output that may never end, and its cleanup
        // (closing the reader and killing the CLI) runs whenever that wait ends.
        if (iterator && !exhausted) iterator.return?.().catch(() => undefined);
      } finally {
        finished = true;
        clearTimeout(acknowledgement);
        signal.removeEventListener('abort', onAbort);
      }

      const outcome = accumulator.finish();
      if (
        controller.signal.aborted &&
        outcome.failure?.code.toUpperCase() !== TERMINATION_UNCONFIRMED &&
        outcome.failure?.code.toUpperCase() !== 'HARNESS_SESSION_MISSING'
      ) {
        queue.close();
        const error = abortError();
        rejectId(error);
        throw error;
      }
      if (outcome.failure) {
        const { code, retriable } = outcome.failure;
        // A declared server's env value never reaches a report, whatever the CLI printed.
        const message = redact(outcome.failure.message, plan.secrets);
        logger?.warn({ code, retriable, sessionId: announced }, `codex turn failed: ${message}`);
        const fallback =
          !accepted &&
          [
            'HARNESS_NOT_INSTALLED',
            'HARNESS_NOT_AUTHENTICATED',
            'HARNESS_ARGUMENTS_REJECTED',
          ].includes(code)
            ? 'definitely-not-submitted'
            : 'delivery-uncertain';
        const submission = harnessFailureSubmission(outcome.failure, fallback, accepted);
        queue.push({ type: 'error', code, message, retriable, submission });
        queue.close();
        const error = Object.assign(new Error(message), { code, retriable, submission });
        rejectId(error);
        throw error;
      }
      // Initialization alone cannot prove reuse when a missing-session refusal follows it.
      if (nativeResumeId) announce(nativeResumeId);
      queue.close();
      return {
        finalText: outcome.finalText,
        ...(turn.outputSchema ? parseStructured(outcome.finalText) : {}),
        usage: outcome.usage,
        items: outcome.items,
      };
    };
    const result = pump();
    // Consumers may cancel without awaiting the result; keep that from becoming unhandled.
    result.catch(() => undefined);

    return {
      sessionId,
      events: queue,
      result,
      // The acknowledgement bound settles the result after an abort; only unconfirmed termination
      // is a cleanup failure, as for the Claude harness.
      cancel: async () => {
        controller.abort();
        await result.then(
          () => undefined,
          (error: unknown) => {
            if (isTerminationUnconfirmed(error)) throw error;
          },
        );
      },
    };
  }
}

/** A refusal `planTools` raised: a pinned configuration refusal, definitely not submitted. */
type RefusalError = Error & {
  code: string;
  retriable: boolean;
  submission: 'definitely-not-submitted';
};

/** A turn refused before the CLI starts: nothing was submitted, and nothing needs cancelling. */
function refusedSession(refusal: RefusalError, logger: Logger | undefined): HarnessSession {
  const { code, message, retriable, submission } = refusal;
  logger?.warn({ code, retriable }, `codex turn failed: ${message}`);
  const queue = new EventQueue<HarnessEvent>();
  queue.push({ type: 'error', code, message, retriable, submission });
  queue.close();
  const result = Promise.reject(refusal);
  result.catch(() => undefined);
  const sessionId = Promise.reject(refusal);
  sessionId.catch(() => undefined);
  return { sessionId, events: queue, result, cancel: () => Promise.resolve() };
}

/** With an output schema, Codex's final message is the JSON document. Validation is the engine's. */
function parseStructured(text: string): { structured?: unknown } {
  try {
    return { structured: JSON.parse(text) as unknown };
  } catch {
    return {};
  }
}

export function createCodexHarness(options: CodexHarnessOptions = {}): CodexHarness {
  return new CodexHarness(options);
}
