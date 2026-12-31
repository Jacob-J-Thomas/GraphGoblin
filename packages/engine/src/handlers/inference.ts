import {
  COMMAND_PREVIEW_MAX,
  MAX_INSTRUCTIONS_LENGTH,
  PROGRESS_SUMMARY_MAX,
  type ContextThread,
  type Effort,
  type FallbackReason,
  type HarnessId,
  type JsonValue,
  type NodeProgress,
  type PatchOperation,
  type ProgressItemStatus,
  type Usage,
  type MissingSession,
} from '@graphgoblin/contracts';
import {
  applyPatch,
  observeTemplate,
  pinnedToolSettings,
  resolveToolAccess,
  selectedServers,
  threadView,
  toolEvidence,
  unknownServerMessage,
  validateJson,
  systemChatIssues,
} from '@graphgoblin/domain';
import {
  authoredFailure,
  nodeWorkingDirectory,
  renderAuthored,
  transformFailure,
} from '../authored-failure.js';
import { ArtifactStoreError, RunCancelledError, RunFailureError, isAbortError } from '../errors.js';
import {
  errorDiagnostic,
  INTERNAL_FAILURE_MESSAGE,
  InternalRunFailureError,
  type InferenceRecordingOperation,
} from '../failure-publication.js';
import type { NodeContext, NodeHandler, NodeResult } from '../handler.js';
import type {
  HarnessItem,
  HarnessEvent,
  HarnessPort,
  HarnessResult,
  HarnessSession,
  HarnessSessionRecord,
  HarnessStartRequest,
  HarnessTurnRequest,
  ResolvedToolAccess,
} from '../ports.js';
import {
  binding,
  visitTurn,
  provenance,
  submission,
  recoveryFailure,
  canContinueTurn,
  type PendingTurn,
} from './inference-turn.js';
import {
  mapHarnessFailure,
  isHarnessFailureCode,
  harnessFailureEvidence,
  harnessFailureRank,
  harnessFailureSubmission,
  isPinnedRefusal,
  mergeHarnessFailure,
  type HarnessFailureEvidence,
} from './inference-failure.js';
import {
  DEFAULT_REPAIR_PROMPT,
  addUsage,
  jsonOrText,
  makeMessage,
  messagePatch,
  outputPatch,
  runMutations,
  toJson,
  usagePatch,
  withTimeout,
} from './common.js';

import { admitInferencePrompt } from './inference-context.js';

const ZERO_USAGE: Usage = {
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  reasoningOutputTokens: 0,
};

const CONTINUATION_PROMPT =
  'The previous turn was interrupted before GraphGoblin recorded its result. Continue the task from where you left off and finish it.';

function progressSummary(item: HarnessItem): string {
  if (item.type === 'error') return 'Harness reported an error';
  if (item.type === 'tool-call') {
    const diagnostic = item.summary.indexOf(' failed: ');
    if (diagnostic >= 0)
      return `${item.summary.slice(0, diagnostic)} failed`.slice(0, PROGRESS_SUMMARY_MAX);
  }
  return item.summary.slice(0, PROGRESS_SUMMARY_MAX);
}

function safeStatus(status: HarnessItem['status']): ProgressItemStatus | undefined {
  return status === 'ok' || status === 'failed' || status === 'running' ? status : undefined;
}

function progressFor(item: HarnessItem): NodeProgress {
  const reportedStatus = safeStatus(item.status);
  if (item.type !== 'command') {
    return {
      item: {
        id: item.id,
        type: item.type,
        summary: progressSummary(item),
        ...(reportedStatus ? { status: reportedStatus } : {}),
      },
    };
  }

  const candidateExitCode = item.exitCode;
  const exitCode =
    typeof candidateExitCode === 'number' && Number.isInteger(candidateExitCode)
      ? candidateExitCode
      : undefined;
  const status: ProgressItemStatus =
    reportedStatus === 'failed' || (exitCode !== undefined && exitCode !== 0)
      ? 'failed'
      : reportedStatus === 'ok' || exitCode === 0
        ? 'ok'
        : 'running';
  return {
    item: {
      id: item.id,
      type: item.type,
      summary: progressSummary(item),
      commandPreview: (item.commandPreview ?? item.summary)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, COMMAND_PREVIEW_MAX),
      ...(exitCode !== undefined ? { exitCode } : {}),
      status,
    },
  };
}

interface TurnFailures {
  evidence?: HarnessFailureEvidence | undefined;
  rejected: boolean;
  /** The turn reported an item that could be an effect: a command, file change, tool or search. */
  effect?: boolean;
  acceptanceFailure?: { error: unknown };
  recording: { operation: InferenceRecordingOperation }[];
}

function recordingFault(
  ctx: NodeContext<'inference'>,
  pending: PendingTurn,
  state: TurnFailures,
  operation: InferenceRecordingOperation,
  error: unknown,
): void {
  state.recording.push({ operation });
  ctx.ports.logger.error(
    {
      runId: ctx.run.id,
      nodeId: ctx.node.id,
      turnId: pending.turn.turnId,
      operation,
      error: errorDiagnostic(error),
    },
    'inference recording failed',
  );
}
function observe(state: TurnFailures, error: unknown): void {
  state.evidence = mergeHarnessFailure(state.evidence, harnessFailureEvidence(error));
}

function requireAcceptanceRecording(state: TurnFailures): void {
  if (state.acceptanceFailure) throw state.acceptanceFailure.error;
}

/** Recording is secondary: it cannot replace the selected evidence or authorize another call. */
async function recordSubmission(
  ctx: NodeContext<'inference'>,
  pending: PendingTurn,
  state: TurnFailures,
  value: Parameters<typeof submission>[2],
  marker?: Parameters<typeof submission>[3],
): Promise<void> {
  try {
    await submission(ctx, pending, value, marker);
  } catch (error) {
    recordingFault(ctx, pending, state, 'harness.submission', error);
    if (marker) state.acceptanceFailure = { error };
  }
}

async function recordSession(
  ctx: NodeContext<'inference'>,
  row: HarnessSessionRecord,
  event: Extract<HarnessEvent, { type: 'session' }>,
): Promise<void> {
  await ctx.services.record({
    type: 'harness.session',
    nodeId: ctx.node.id,
    harness: row.harness,
    sessionId: event.sessionId,
    mode: event.mode,
    ...(row.model ? { model: row.model } : {}),
    ...(row.effort ? { effort: row.effort } : {}),
  });
}
/** Fold every provider boundary into the same invocation's evidence, independently of writes. */
async function consume(
  ctx: NodeContext<'inference'>,
  session: HarnessSession,
  row: HarnessSessionRecord,
  pending: PendingTurn,
  state: TurnFailures,
): Promise<HarnessResult> {
  let resumed: Extract<HarnessEvent, { type: 'session' }> | undefined;
  async function* events() {
    try {
      yield* session.events;
    } catch (error) {
      if (!(error instanceof RunFailureError) || isHarnessFailureCode(error.code)) {
        observe(state, error);
        state.rejected = true;
      }
      throw error;
    }
  }
  for await (const event of events()) {
    switch (event.type) {
      case 'session':
        row.sessionId = event.sessionId;
        pending.sessionId = event.sessionId;
        row.status = 'active';
        row.updatedAt = ctx.services.now();
        await ctx.ports.sessions.upsert({ ...row });
        if (event.mode === 'resumed') resumed = event;
        else await recordSession(ctx, row, event);
        break;
      case 'submitted':
        await recordSubmission(ctx, pending, state, 'submitted', event.marker);
        break;
      case 'item':
        if (possibleEffect(event.item)) state.effect = true;
        await ctx.services.record({
          type: 'node.progress',
          nodeId: ctx.node.id,
          progress: progressFor(event.item),
        });
        break;
      case 'usage':
        await ctx.services.record({
          type: 'harness.usage',
          nodeId: ctx.node.id,
          usage: event.usage,
          harness: row.harness,
          ...(row.model ? { model: row.model } : {}),
        });
        break;
      case 'error':
        observe(state, event);
        await recordSubmission(
          ctx,
          pending,
          state,
          harnessFailureSubmission(state.evidence!, pending.submission, pending.accepted),
        );
        break;
      case 'tools':
        await ctx.services.record({
          type: 'harness.tools',
          nodeId: ctx.node.id,
          visitId: pending.turn.visitId,
          turnId: pending.turn.turnId,
          reported: event.reported,
        });
        break;
      case 'turn-complete':
        break;
    }
  }
  let result: HarnessResult;
  try {
    result = await session.result;
  } catch (error) {
    if (!(error instanceof RunFailureError) || isHarnessFailureCode(error.code)) {
      observe(state, error);
      state.rejected = true;
    }
    throw error;
  }
  // Keep the requested handle as provenance immediately, but claim reuse only on success.
  if (resumed) await recordSession(ctx, row, resumed);
  return result;
}

/** An explicitly returned native candidate stays authoritative, including undefined or null. */
function outputCandidate(result: HarnessResult): unknown {
  return Object.hasOwn(result, 'structured') ? result.structured : jsonOrText(result.finalText);
}

function noteFor(item: HarnessItem): string | undefined {
  switch (item.type) {
    case 'command':
      return `Ran: ${item.summary}`;
    case 'file-change':
      return `Changed: ${item.summary}`;
    case 'tool-call':
      return `Tool: ${item.summary}`;
    default:
      return undefined;
  }
}

/** Items that report text or thinking only; any other item could be an effect. */
const INERT_ITEMS = new Set<HarnessItem['type']>(['message', 'reasoning', 'error']);

/** An item that could have acted: anything but text, thinking or adapter-declared inert evidence. */
function possibleEffect(item: HarnessItem): boolean {
  return item.inert !== true && !INERT_ITEMS.has(item.type);
}

/** One entry of a step's harness chain: its own harness, or a fallback entry. */
interface Attempt {
  harness: HarnessId;
  model?: string | undefined;
  effort?: Effort | undefined;
  fallbackIndex?: number;
}
interface Selection {
  model: string;
  effort: Effort;
}
/** Whether a failure of this attempt may still move to the next entry. */
interface AttemptReport {
  eligible: boolean;
}
/** A failed attempt, as fallback evidence records it. */
interface AttemptRecord {
  harness: HarnessId;
  model?: string;
  effort?: Effort;
  code: string;
}

const FALLBACK_CODES = new Set<string>([
  'HARNESS_QUOTA_EXHAUSTED',
  'HARNESS_NOT_AUTHENTICATED',
  'HARNESS_NOT_INSTALLED',
]);
const READINESS_REFUSALS = new Set<string>([
  'HARNESS_CLI_INCOMPATIBLE',
  'HARNESS_MODEL_UNAVAILABLE',
]);

function detailRecord(details: unknown): Record<string, unknown> {
  return typeof details === 'object' && details !== null && !Array.isArray(details)
    ? (details as Record<string, unknown>)
    : {};
}

/**
 * The reason a failed attempt may move to the next fallback entry, or undefined. Only provider
 * unavailability qualifies: quota, sign-in or installation refusals, an incompatible CLI or an
 * unavailable model. The caller separately requires that the turn was the authored task and showed
 * no item that could be an effect, and that nothing timed out or was cancelled.
 */
export function fallbackReason(error: unknown): FallbackReason | undefined {
  if (!(error instanceof RunFailureError)) return undefined;
  if (FALLBACK_CODES.has(error.code)) return error.code as FallbackReason;
  const details = detailRecord(error.options.details);
  if (
    error.code === 'HARNESS_TURN_FAILED' &&
    READINESS_REFUSALS.has(String(details['adapterCode']))
  )
    return details['adapterCode'] as FallbackReason;
  if (error.code === 'EVALUATION_UNAVAILABLE' && details['code'] === 'MODEL_UNAVAILABLE')
    return 'MODEL_UNAVAILABLE';
  return undefined;
}

function attemptRecord(
  entry: Attempt,
  selection: Selection | undefined,
  error: unknown,
): AttemptRecord {
  const model = selection?.model ?? entry.model;
  const effort = selection?.effort ?? entry.effort;
  return {
    harness: entry.harness,
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    code:
      error instanceof RunFailureError
        ? error.code
        : error instanceof RunCancelledError
          ? 'CANCELLED'
          : 'INTERNAL_ERROR',
  };
}

/** The final failure of a chain that switched at least once lists every attempt's code. */
function withFallbackEvidence(error: unknown, tried: readonly AttemptRecord[]): unknown {
  if (tried.length < 2 || !(error instanceof RunFailureError)) return error;
  const options: RunFailureError['options'] = {
    ...error.options,
    details: {
      ...detailRecord(error.options.details),
      fallback: tried.map((item) => ({ ...item })),
    },
  };
  return error instanceof InternalRunFailureError
    ? new InternalRunFailureError(error.message, options)
    : new RunFailureError(error.code, error.message, options);
}

async function recordSwitch(
  ctx: NodeContext<'inference'>,
  visitId: string,
  pending: { reason: FallbackReason; from: AttemptRecord },
  entry: Attempt,
  selection: Selection | undefined,
): Promise<void> {
  const { code: _code, ...from } = pending.from;
  const model = selection?.model ?? entry.model;
  const effort = selection?.effort ?? entry.effort;
  await ctx.services.record({
    type: 'harness.fallback',
    nodeId: ctx.node.id,
    visitId,
    reason: pending.reason,
    from,
    to: {
      harness: entry.harness,
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {}),
    },
    fallbackIndex: entry.fallbackIndex!,
  });
}

/** Provenance comes from this run's open logical visit, never a session repository row. */
function missingSessionFailure(
  ctx: NodeContext<'inference'>,
  visitId: string,
  entry: Attempt,
  selection: Selection,
  task?: PendingTurn,
): RunFailureError {
  const { config } = ctx;
  const origin: MissingSession['origin'] =
    (!task || (task.turn.promptKind === 'authored' && task.turn.resumeSessionId)) &&
    config.session.policy !== 'fresh'
      ? config.session.policy
      : 'current-visit';
  const sessionId = task?.sessionId ?? task?.turn.resumeSessionId;
  const missingSession: MissingSession = {
    visitId,
    harness: entry.harness,
    origin,
    model: selection.model,
    effort: selection.effort,
    ...(sessionId ? { sessionId } : {}),
    ...(entry.fallbackIndex !== undefined ? { fallbackIndex: entry.fallbackIndex } : {}),
  };
  return new RunFailureError(
    'HARNESS_SESSION_MISSING',
    `The ${entry.harness} session ${sessionId ? `"${sessionId}"` : '(no recorded handle)'} from ${origin} is missing. Choose Start fresh session for node "${ctx.node.id}" to continue without its prior provider conversation.`,
    {
      nodeId: ctx.node.id,
      resumable: false,
      missingSession,
      ...(task ? { inference: provenance(task) } : {}),
    },
  );
}

export const inferenceHandler: NodeHandler<'inference'> = {
  kind: 'inference',
  async execute(ctx) {
    const { config } = ctx;
    const visit = visitTurn(await ctx.services.events(), ctx.node.id);
    let recovered = visit.pending;
    if (recovered?.submission === 'delivery-uncertain' && !canContinueTurn(recovered))
      throw recoveryFailure(recovered, ctx.node.id);
    // The step's own harness, then its fallback entries in order (#906). Each entry's model and
    // effort inherit within its own harness through the same resolver. Chain index 0 is the step's
    // own harness; fallback entry i is chain index i + 1.
    const fresh = visit.freshSession;
    const chain: Attempt[] = [
      { harness: config.harness, model: config.model, effort: config.effort },
      ...(config.fallback ?? []).map((entry, fallbackIndex) => ({ ...entry, fallbackIndex })),
    ];
    const entryIndex = (fallbackIndex: number | undefined, what: string): number => {
      const index = fallbackIndex === undefined ? 0 : fallbackIndex + 1;
      // The definition is pinned, so a recorded entry the step does not have is damaged history.
      if (index >= chain.length)
        throw new Error(
          `${what} names fallback entry ${String(fallbackIndex)}, which the pinned step does not have`,
        );
      return index;
    };
    // An explicit fresh-session choice names the entry whose conversation went missing, with the
    // model and effort it was given; it applies to that entry only, and the visit starts there.
    const restartAt = fresh ? entryIndex(fresh.fallbackIndex, 'The fresh-session choice') : 0;
    if (fresh)
      chain[restartAt] = { ...chain[restartAt]!, model: fresh.model, effort: fresh.effort };
    let first = restartAt;
    if (recovered) {
      // A recovered turn always postdates any fresh choice, so its own entry decides. A repair or
      // continuation is retried or continued there, exactly as on the step's own harness, never
      // re-run as a new authored task. An authored task that never reached its provider restarts
      // where the visit starts, keeping its recorded identity only when it belongs to that entry.
      const recoveredAt = entryIndex(recovered.turn.fallbackIndex, 'The recovered turn');
      if (
        recovered.turn.promptKind === 'authored' &&
        recovered.submission === 'definitely-not-submitted'
      ) {
        if (recoveredAt !== restartAt) recovered = undefined;
      } else first = recoveredAt;
    }
    // Only an authored task that may not have reached the provider can move to another harness.
    const fallbackAllowed =
      !recovered ||
      (recovered.submission === 'definitely-not-submitted' &&
        recovered.turn.promptKind === 'authored');
    const select = (entry: Attempt) =>
      ctx.services.resolveModel(entry.harness, entry.model, entry.effort);
    let firstSelection: Selection | undefined;
    let firstFailure: RunFailureError | undefined;
    try {
      firstSelection = await select(chain[first]!);
    } catch (error) {
      // fallbackReason only qualifies a RunFailureError.
      if (!fallbackAllowed || first + 1 >= chain.length || !fallbackReason(error)) throw error;
      firstFailure = error as RunFailureError;
    }
    if (recovered?.submission === 'session-missing' && firstSelection)
      throw missingSessionFailure(ctx, visit.visitId, chain[first]!, firstSelection, recovered);
    const workingDirectory = nodeWorkingDirectory(
      await ctx.services.workingDirectory(),
      ctx.node.id,
    );

    // Input transforms shape only the view the prompt sees; they are not persisted.
    const viewThread: ContextThread = config.input.length
      ? (
          await runMutations(ctx, ctx.thread, config.input, undefined, (fact, index, kind) =>
            transformFailure(ctx.node.id, 'inference.input', fact, index, kind),
          )
        ).thread
      : ctx.thread;
    const view = threadView(viewThread) as unknown as Record<string, unknown>;

    for (const [fileIndex, file] of (config.contextFiles ?? []).entries()) {
      await ctx.ports.workspace.writeFile(
        workingDirectory,
        file.path,
        await renderAuthored(
          { nodeId: ctx.node.id, boundary: 'inference.contextFiles.template', fileIndex },
          file.template,
          view,
        ),
      );
    }
    // Rendered once per visit like the prompt and recorded with every turn, so a retry,
    // continuation or repair sends exactly the same text. A recovered turn keeps its own.
    const instructions = recovered
      ? recovered.turn.instructions
      : config.instructions
        ? await renderAuthored(
            { nodeId: ctx.node.id, boundary: 'inference.instructions.template' },
            config.instructions.template,
            view,
          )
        : undefined;
    // Harnesses receive instructions on the command line; refuse text that cannot fit before any
    // provider work, instead of a misleading process start failure.
    if (instructions !== undefined && instructions.length > MAX_INSTRUCTIONS_LENGTH)
      throw new RunFailureError(
        'TEMPLATE_ERROR',
        `The rendered instructions are ${instructions.length} characters; at most ${MAX_INSTRUCTIONS_LENGTH} can be sent to a harness. Shorten the instructions template or what it includes.`,
        {
          nodeId: ctx.node.id,
          resumable: false,
          details: {
            boundary: 'inference.instructions.template',
            length: instructions.length,
            max: MAX_INSTRUCTIONS_LENGTH,
          },
        },
      );
    let authoredPrompt: string | undefined;
    const renderPrompt = async () =>
      (authoredPrompt ??=
        visit.freshSession?.prompt ??
        (await renderAuthored(
          { nodeId: ctx.node.id, boundary: 'inference.prompt.template' },
          config.prompt.template,
          view,
        )));
    const timeout = withTimeout(ctx.signal, config.timeoutSeconds, () =>
      Object.assign(new Error('inference timeout'), { code: 'HARNESS_TIMEOUT' }),
    );

    const runAttempt = async (
      entry: Attempt,
      selection: Selection,
      recoveredTurn: PendingTurn | undefined,
      report: AttemptReport,
    ): Promise<NodeResult> => {
      const harnessId = entry.harness;
      const harness: HarnessPort | undefined = ctx.ports.harnesses[harnessId];
      const { model, effort } = selection;
      const resolution = resolveToolAccess({
        harness: harnessId,
        step: config.tools,
        loop: ctx.definition.settings.tools,
        owner: pinnedToolSettings(ctx.run.pinned.tools),
      });
      const unknown = resolution.missing[0];
      if (unknown)
        throw new RunFailureError(
          'EVALUATION_INVALID_CONFIGURATION',
          unknownServerMessage(unknown.id),
          {
            nodeId: ctx.node.id,
            resumable: false,
            details: { code: 'MCP_SERVER_UNKNOWN', path: unknown.path },
          },
        );
      if (
        entry.fallbackIndex !== undefined &&
        harnessId === 'ollama' &&
        selectedServers(config.tools, ctx.definition.settings.tools).ids.length
      )
        throw new RunFailureError(
          'EVALUATION_INVALID_CONFIGURATION',
          `Fallback ${entry.fallbackIndex + 1} cannot run this step: Ollama is tool-free, but the step selects MCP servers.`,
          {
            nodeId: ctx.node.id,
            resumable: false,
            details: {
              code: 'TOOL_ACCESS_UNSUPPORTED',
              path: `config.fallback.${entry.fallbackIndex}.harness`,
            },
          },
        );
      const tools: ResolvedToolAccess = resolution.access;
      const missingFailure = (task?: PendingTurn): RunFailureError =>
        missingSessionFailure(ctx, visit.visitId, entry, selection, task);
      let pending = recoveredTurn;
      let resumeId: string | undefined;
      let prompt: string;
      let promptKind: PendingTurn['turn']['promptKind'] = 'authored';
      if (pending) {
        if (pending.submission === 'definitely-not-submitted') {
          prompt = pending.turn.prompt;
          promptKind = pending.turn.promptKind;
          resumeId = pending.turn.resumeSessionId;
        } else {
          resumeId = pending.sessionId;
          prompt = CONTINUATION_PROMPT;
          promptKind = 'continuation';
        }
      } else {
        prompt = await renderPrompt();
        // A step with fallbacks starts fresh (contract rule), so only its own harness resumes.
        if (visit.freshSession) {
          // This explicit choice applies only to this logical visit; the authored policy stays.
          resumeId = undefined;
        } else if (config.session.policy === 'resume-previous') {
          resumeId = (await ctx.ports.sessions.latestWithSession(ctx.run.id, harnessId))?.sessionId;
        } else if (config.session.policy === 'resume-named') {
          resumeId = (
            await ctx.ports.sessions.byScopeKey(
              `${ctx.thread.run.loopId}:${config.session.key}`,
              harnessId,
            )
          )?.sessionId;
        } else if (config.session.policy === 'resume-own' && visit.completedVisits > 0) {
          const reset = config.session.resetAfterVisits;
          // Pending turns above retain #244's exact retry/continuation and inherited-ID rules,
          // including at a reset boundary. Forks/children have separate run IDs and logs.
          if (reset === undefined || visit.completedVisits % reset !== 0) {
            const previous =
              visit.completedAttempt === undefined
                ? undefined
                : await ctx.ports.sessions.forNodeAttempt(
                    ctx.run.id,
                    ctx.node.id,
                    visit.completedAttempt,
                    harnessId,
                  );
            if (!previous?.sessionId) throw missingFailure();
            resumeId = previous.sessionId;
          }
        }
      }
      report.eligible &&= promptKind === 'authored';
      let admittedContext: Awaited<ReturnType<typeof admitInferencePrompt>>['context'] | undefined;
      if (harness?.contextWindow) {
        try {
          const window = await harness.contextWindow(
            {
              workingDirectory,
              model,
              effort,
              options: config.harnessOptions,
              tools,
              ...(instructions !== undefined ? { instructions } : {}),
              turn: {
                prompt,
                ...(config.output.schema?.native
                  ? { outputSchema: config.output.schema.jsonSchema }
                  : {}),
              },
            },
            timeout.signal,
          );
          const admitted = await admitInferencePrompt({
            prompt,
            template: config.prompt.template,
            thread: viewThread,
            allowHistoryTrim:
              !recoveredTurn &&
              !visit.freshSession &&
              ctx.node.id === 'respond' &&
              systemChatIssues(ctx.definition).length === 0,
            window,
          });
          prompt = admitted.prompt;
          admittedContext = admitted.context;
        } catch (error) {
          if (timeout.timedOut())
            throw new RunFailureError(
              'INFERENCE_TIMEOUT',
              `Inference exceeded ${config.timeoutSeconds ?? 0}s before context admission; no provider inference was submitted.`,
              { nodeId: ctx.node.id, resumable: true },
            );
          if (ctx.signal.aborted || isAbortError(error)) throw new RunCancelledError();
          if (error instanceof RunFailureError) throw error;
          throw mapHarnessFailure(error, undefined, ctx.node.id, harnessId).failure;
        }
      }
      const beginTurn = (
        text: string,
        kind: PendingTurn['turn']['promptKind'],
        id?: string,
      ): PendingTurn => {
        const turn = {
          visitId: visit.visitId,
          turnId: ctx.services.newId(),
          harness: harnessId,
          prompt: text,
          promptKind: kind,
          ...(admittedContext
            ? {
                context:
                  kind === 'authored'
                    ? admittedContext
                    : { ...admittedContext, retainedHistoryPairs: 0, omittedHistoryPairs: 0 },
              }
            : {}),
          ...(id ? { resumeSessionId: id } : {}),
          ...binding({
            ...(entry.fallbackIndex !== undefined ? { fallbackIndex: entry.fallbackIndex } : {}),
            ...(instructions !== undefined ? { instructions } : {}),
            tools: toolEvidence(tools),
          }),
        };
        return {
          turn,
          submission: 'delivery-uncertain',
          accepted: false,
          ...(id ? { sessionId: id } : {}),
        };
      };
      const recordTurn = (task: PendingTurn) =>
        ctx.services.record({ type: 'harness.turn', nodeId: ctx.node.id, ...task.turn });
      // A safe retry retains the original turn identity and exact rendered prompt.
      if (!pending || pending.submission !== 'definitely-not-submitted') {
        pending = beginTurn(prompt, promptKind, resumeId);
        // A crash after this append may occur on either side of invocation: uncertain by default.
      } else {
        // Re-record the same task intent before another invocation. This resets any init-only ID
        // from the refused invocation, so a fresh retry cannot recover into that unused session.
        pending = {
          turn: pending.turn,
          submission: 'delivery-uncertain',
          accepted: false,
          ...(resumeId ? { sessionId: resumeId } : {}),
        };
      }

      const row: HarnessSessionRecord = {
        runId: ctx.run.id,
        nodeId: ctx.node.id,
        attempt: ctx.attempt,
        harness: harnessId,
        status: 'starting',
        model,
        effort,
        updatedAt: ctx.services.now(),
        ...(resumeId ? { sessionId: resumeId } : {}),
        ...(config.session.policy === 'resume-named'
          ? { scopeKey: `${ctx.thread.run.loopId}:${config.session.key}` }
          : {}),
      };
      const schema = config.output.schema;
      const turn: HarnessTurnRequest = {
        prompt,
        ...(schema?.native ? { outputSchema: schema.jsonSchema } : {}),
      };
      const sessionRequest = (next: HarnessTurnRequest): HarnessStartRequest => ({
        workingDirectory,
        model,
        effort,
        options: config.harnessOptions,
        tools,
        ...(instructions !== undefined ? { instructions } : {}),
        turn: next,
      });

      let afterResultFailure: RunFailureError | undefined;
      let result: HarnessResult;
      let session: HarnessSession | undefined;
      let invoking = false;
      let intentUnconfirmed = true;
      pending.intentUnconfirmed = true;
      const failures: TurnFailures = { rejected: false, recording: [] };
      let usage: Usage = ZERO_USAGE;
      try {
        // Initial tasks, exact retries and repairs share the same guarded intent boundary.
        await recordTurn(pending);
        intentUnconfirmed = false;
        pending.intentUnconfirmed = false;
        await ctx.ports.sessions.upsert({ ...row });
        if (!harness) {
          throw new RunFailureError(
            'HARNESS_NOT_INSTALLED',
            `harness "${harnessId}" is not configured`,
            { nodeId: ctx.node.id },
          );
        }
        invoking = true;
        // F3's one retry uses F4's selected evidence, including acceptance and recording faults.
        for (let retry = 0; ; retry += 1) {
          session = resumeId
            ? harness.resume(resumeId, sessionRequest(turn), timeout.signal)
            : harness.start(sessionRequest(turn), timeout.signal);
          try {
            result = await consume(ctx, session, row, pending, failures);
            requireAcceptanceRecording(failures);
            failures.evidence = undefined;
            break;
          } catch (error) {
            const selected = mapHarnessFailure(error, failures.evidence, ctx.node.id, harnessId);
            const state = harnessFailureSubmission(
              selected.evidence,
              pending.submission,
              pending.accepted || pending.acceptanceObserved,
            );
            if (
              retry >= 1 ||
              selected.failure.code !== 'HARNESS_TRANSPORT_FAILED' ||
              !selected.evidence.retriable ||
              state !== 'definitely-not-submitted' ||
              failures.acceptanceFailure ||
              failures.recording.length ||
              timeout.signal.aborted
            )
              throw error;
            failures.evidence = selected.evidence;
            try {
              await session.cancel();
            } catch (cleanupError) {
              observe(failures, cleanupError);
              failures.rejected = true;
              throw error;
            }
            await recordSubmission(ctx, pending, failures, state);
            if (failures.recording.length) throw error;
            // Establish the exact retry intent before its fallible append. Recovery must not
            // confuse the retired handle with a new invocation that has not happened yet.
            session = undefined;
            invoking = false;
            pending = {
              turn: pending.turn,
              submission: 'delivery-uncertain',
              accepted: false,
              ...(resumeId ? { sessionId: resumeId } : {}),
              intentUnconfirmed: true,
            };
            intentUnconfirmed = true;
            failures.evidence = undefined;
            failures.rejected = false;
            await recordTurn(pending);
            intentUnconfirmed = false;
            pending.intentUnconfirmed = false;
            invoking = true;
          }
        }
        usage = addUsage(usage, result.usage);
        // The turn answered: anything that fails from here on stays on this harness.
        report.eligible = false;

        // Structured output: validate, then repair on the same session as the policy allows.
        let output: JsonValue;
        if (schema) {
          let candidate: unknown = outputCandidate(result);
          let validation = validateJson(schema.jsonSchema, candidate);
          let attempts = 0;
          while (!validation.ok && schema.repair.enabled && attempts < schema.repair.maxAttempts) {
            attempts += 1;
            const sessionId = row.sessionId;
            if (!sessionId) break;
            const rendered = await observeTemplate(schema.repair.prompt ?? DEFAULT_REPAIR_PROMPT, {
              ...view,
              schema: JSON.stringify(schema.jsonSchema, null, 2),
              value: JSON.stringify(candidate ?? null, null, 2),
              errors: validation.errors,
              attempt: attempts,
            });
            if (!rendered.ok) {
              afterResultFailure = authoredFailure(
                {
                  nodeId: ctx.node.id,
                  boundary: 'inference.output.schema.repair.prompt',
                  attempt: attempts,
                },
                { kind: 'template', fact: rendered.fact },
              );
              throw afterResultFailure;
            }
            const repairPrompt = rendered.value;
            // Establish the repair task and release the completed handle before persistence:
            // an append can commit and then throw, without any repair invocation having started.
            session = undefined;
            invoking = false;
            pending = beginTurn(repairPrompt, 'repair', sessionId);
            intentUnconfirmed = true;
            pending.intentUnconfirmed = true;
            await recordTurn(pending);
            intentUnconfirmed = false;
            pending.intentUnconfirmed = false;
            failures.evidence = undefined;
            failures.rejected = false;
            invoking = true;
            session = harness.resume(
              sessionId,
              sessionRequest({ prompt: repairPrompt, outputSchema: schema.jsonSchema }),
              timeout.signal,
            );
            const repairResult = await consume(ctx, session, row, pending, failures);
            requireAcceptanceRecording(failures);
            failures.evidence = undefined;
            usage = addUsage(usage, repairResult.usage);
            result = {
              ...result,
              items: [...result.items, ...repairResult.items],
              finalText: repairResult.finalText,
            };
            candidate = outputCandidate(repairResult);
            validation = validateJson(schema.jsonSchema, candidate);
          }
          if (validation.ok) {
            output = toJson(candidate);
          } else if (schema.repair.onFailure === 'continue-raw') {
            output = toJson(candidate);
          } else {
            throw new RunFailureError(
              'OUTPUT_SCHEMA_MISMATCH',
              `harness output does not match the required schema: ${validation.errors.join('; ')}`,
              {
                nodeId: ctx.node.id,
                details: { errors: validation.errors, value: toJson(candidate) },
              },
            );
          }
        } else {
          output =
            config.output.capture === 'text' ? result.finalText : jsonOrText(result.finalText);
        }

        // Build the patch: transcript artifact, messages, output, usage.
        const patch: PatchOperation[] = [];
        let working = ctx.thread;
        if (config.output.captureTranscript === 'artifact') {
          const stored = await ctx.ports.artifacts.put(
            'transcript',
            JSON.stringify(result.items),
            ctx.run.id,
          );
          patch.push({
            op: 'add',
            path: '/artifacts/-',
            value: toJson({
              id: ctx.services.newId(),
              kind: 'transcript',
              ref: stored.ref,
              nodeId: ctx.node.id,
              bytes: stored.bytes,
              label: `transcript ${ctx.node.id}`,
            }),
          });
        }
        if (config.output.toMessages !== 'none') {
          if (config.output.toMessages === 'final-and-notes') {
            for (const item of result.items) {
              const note = noteFor(item);
              if (note) patch.push(messagePatch(makeMessage(ctx, 'note', note, ['harness-note'])));
            }
          }
          patch.push(messagePatch(makeMessage(ctx, 'assistant', result.finalText)));
        }
        patch.push(...outputPatch(working, ctx.node.id, output, ctx.services.now()));
        patch.push(...usagePatch(working, usage));
        working = applyPatch(working, patch);

        if (config.output.transforms.length) {
          const transformed = await runMutations(
            ctx,
            working,
            config.output.transforms,
            undefined,
            (fact, index, kind) => {
              afterResultFailure = transformFailure(
                ctx.node.id,
                'inference.output.transforms',
                fact,
                index,
                kind,
              );
              return afterResultFailure;
            },
          );
          patch.push(...transformed.patch);
        }

        row.status = 'finished';
        row.updatedAt = ctx.services.now();
        await ctx.ports.sessions.upsert({ ...row });
        return { kind: 'done', patch, route: 'out' };
      } catch (error) {
        let failure: unknown = error;
        if (!session && invoking && !(error instanceof RunCancelledError)) {
          observe(failures, error);
          failures.rejected = true;
        }
        if (intentUnconfirmed) {
          // Establishing the current intent preceded this fallible append. Reconcile only against
          // the real log; a failed read must retain the intent, never restore the completed handle.
          try {
            const turnId = pending.turn.turnId;
            const history = await ctx.ports.events.read(ctx.run.id);
            if (!history.some((event) => event.type === 'harness.turn' && event.turnId === turnId))
              await recordTurn(pending);
            pending.intentUnconfirmed = false;
          } catch (recordError) {
            recordingFault(ctx, pending, failures, 'turn.intent.reconcile', recordError);
          }
        }
        const unconfirmed = () =>
          failures.evidence?.code.toUpperCase() === 'HARNESS_TERMINATION_UNCONFIRMED';
        if (session && !unconfirmed()) {
          try {
            await session.cancel();
          } catch (cleanupError) {
            observe(failures, cleanupError);
            // Cleanup participates in the same fold. Safety evidence can supersede an engine
            // failure too; an ordinary cleanup diagnostic cannot replace a non-provider cause.
            if (harnessFailureRank(failures.evidence!) >= 4) failures.rejected = true;
            else
              ctx.ports.logger.warn(
                {
                  nodeId: ctx.node.id,
                  code: mapHarnessFailure(cleanupError, undefined, ctx.node.id, harnessId).failure
                    .code,
                },
                'harness cleanup failed',
              );
          }
        }
        if (timeout.timedOut()) {
          observe(failures, {
            code: 'HARNESS_TIMEOUT',
            message: 'inference exceeded ' + (config.timeoutSeconds ?? 0) + 's',
            retriable: true,
          });
          failures.rejected = true;
        }
        if (failures.evidence && (failures.rejected || harnessFailureRank(failures.evidence) >= 4))
          failure = mapHarnessFailure(failures.evidence, undefined, ctx.node.id, harnessId).failure;
        if (
          !unconfirmed() &&
          !timeout.timedOut() &&
          (error instanceof RunCancelledError || isAbortError(error) || ctx.signal.aborted)
        )
          failure = new RunCancelledError();
        if (failure instanceof ArtifactStoreError && failure.code === 'ARTIFACT_WRITE_FAILED')
          failure = new RunFailureError(failure.code, failure.message, {
            nodeId: ctx.node.id,
            details: { ref: failure.ref },
          });
        if (
          !(failure instanceof RunCancelledError) &&
          (!(failure instanceof RunFailureError) ||
            (failure.code === 'INTERNAL_ERROR' && !(failure instanceof InternalRunFailureError)))
        ) {
          const { details, ...options } = failure instanceof RunFailureError ? failure.options : {};
          ctx.ports.logger.error(
            {
              runId: ctx.run.id,
              nodeId: ctx.node.id,
              turnId: pending.turn.turnId,
              error: errorDiagnostic(failure),
              details,
            },
            'inference execution failed',
          );
          failure = new InternalRunFailureError(INTERNAL_FAILURE_MESSAGE, {
            ...options,
            nodeId: options.nodeId ?? ctx.node.id,
          });
        }

        // An item that could be an effect, a recording fault, a timeout or a cancel keeps the
        // failure on this harness: moving on could repeat an effect or hide what happened.
        if (
          failures.effect ||
          failures.recording.length ||
          failures.acceptanceFailure ||
          timeout.timedOut() ||
          ctx.signal.aborted
        )
          report.eligible = false;
        // Decide first, persist second. Even a before/after-commit storage exception can only add
        // details.recording; it cannot change cause, submission, cancellation precedence or retry.
        const state =
          failures.rejected && failures.evidence
            ? harnessFailureSubmission(
                failures.evidence,
                session ? pending.submission : 'definitely-not-submitted',
                pending.accepted || pending.acceptanceObserved,
              )
            : session
              ? pending.submission
              : 'definitely-not-submitted';
        await recordSubmission(ctx, pending, failures, state);
        if (!(failure instanceof RunCancelledError)) {
          row.status = 'failed';
          row.updatedAt = ctx.services.now();
          try {
            await ctx.ports.sessions.upsert({ ...row });
          } catch (recordError) {
            recordingFault(ctx, pending, failures, 'harness.status', recordError);
          }
        }
        if (failure instanceof RunFailureError) {
          const uncertain = pending.submission === 'delivery-uncertain';
          const missing = pending.submission === 'session-missing';
          // Only a generic turn failure becomes delivery uncertainty. A pinned argument,
          // configuration or policy refusal is a specific cause and keeps its own non-resumable
          // code after acceptance too, for example a request the provider refused (#243, #244).
          const code = missing
            ? 'HARNESS_SESSION_MISSING'
            : uncertain &&
                failure.code === 'HARNESS_TURN_FAILED' &&
                !isPinnedRefusal(failures.evidence)
              ? 'HARNESS_DELIVERY_UNCERTAIN'
              : failure.code;
          const details = failure.options.details;
          const message = missing
            ? missingFailure(pending).message
            : failure !== afterResultFailure && uncertain && !canContinueTurn(pending)
              ? failure.message +
                (/[.!?]$/.test(failure.message) ? ' ' : '. ') +
                recoveryFailure(pending, ctx.node.id).message
              : failure.message;
          const options: RunFailureError['options'] = {
            ...failure.options,
            inference: provenance(pending),
            ...(missing ? { missingSession: missingFailure(pending).options.missingSession } : {}),
            ...(code === 'HARNESS_TERMINATION_UNCONFIRMED'
              ? {
                  details: {
                    ...(typeof details === 'object' && details !== null && !Array.isArray(details)
                      ? details
                      : { cause: details ?? null }),
                    interruptedByStop:
                      timeout.signal.reason instanceof RunFailureError &&
                      timeout.signal.reason.code === 'RUN_INTERRUPTED_BY_STOP',
                  },
                }
              : {}),
            ...(failures.recording.length
              ? {
                  details: {
                    ...(typeof details === 'object' && details !== null && !Array.isArray(details)
                      ? details
                      : { cause: details ?? null }),
                    ...(code === 'HARNESS_TERMINATION_UNCONFIRMED'
                      ? {
                          interruptedByStop:
                            timeout.signal.reason instanceof RunFailureError &&
                            timeout.signal.reason.code === 'RUN_INTERRUPTED_BY_STOP',
                        }
                      : {}),
                    recording: failures.recording,
                  },
                }
              : {}),
            resumable:
              !missing &&
              (!uncertain || canContinueTurn(pending)) &&
              failure.options.resumable !== false,
          };
          failure =
            code === 'INTERNAL_ERROR' && failure instanceof InternalRunFailureError
              ? new InternalRunFailureError(message, options)
              : new RunFailureError(code, message, options);
        }
        throw failure;
      }
    };

    const tried: AttemptRecord[] = [];
    let pendingSwitch: { reason: FallbackReason; from: AttemptRecord } | undefined;
    try {
      for (let index = first; ; index += 1) {
        const entry = chain[index]!;
        const report: AttemptReport = { eligible: index === first ? fallbackAllowed : true };
        let selection: Selection | undefined;
        try {
          if (index === first) {
            if (firstFailure) throw firstFailure;
            selection = firstSelection;
          } else selection = await select(entry);
        } catch (error) {
          if (pendingSwitch)
            await recordSwitch(ctx, visit.visitId, pendingSwitch, entry, undefined);
          pendingSwitch = undefined;
          const reason =
            report.eligible && index + 1 < chain.length ? fallbackReason(error) : undefined;
          tried.push(attemptRecord(entry, undefined, error));
          if (!reason) throw withFallbackEvidence(error, tried);
          pendingSwitch = { reason, from: tried.at(-1)! };
          continue;
        }
        if (pendingSwitch) await recordSwitch(ctx, visit.visitId, pendingSwitch, entry, selection);
        pendingSwitch = undefined;
        try {
          return await runAttempt(
            entry,
            selection!,
            index === first ? recovered : undefined,
            report,
          );
        } catch (error) {
          const reason =
            report.eligible && index + 1 < chain.length ? fallbackReason(error) : undefined;
          tried.push(attemptRecord(entry, selection, error));
          if (!reason) throw withFallbackEvidence(error, tried);
          pendingSwitch = { reason, from: tried.at(-1)! };
        }
      }
    } finally {
      timeout.dispose();
    }
  },
};
