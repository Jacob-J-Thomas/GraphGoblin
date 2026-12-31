import type { PromptProvenance, RunEvent, TurnSubmission } from '@graphgoblin/contracts';
import type { NodeContext } from '../handler.js';
import type { HarnessEvent } from '../ports.js';
import { RunFailureError } from '../errors.js';

type Turn = Extract<RunEvent, { type: 'harness.turn' }>;
type FreshSession = NonNullable<Extract<RunEvent, { type: 'run.resumed' }>['freshSession']>;
export interface PendingTurn {
  turn: Pick<
    Turn,
    | 'visitId'
    | 'turnId'
    | 'prompt'
    | 'promptKind'
    | 'resumeSessionId'
    | 'harness'
    | 'context'
    | 'fallbackIndex'
    | 'instructions'
    | 'tools'
  >;
  submission: PromptProvenance['submission'];
  sessionId?: string;
  accepted: boolean;
  acceptanceObserved?: boolean;
  intentUnconfirmed?: boolean;
}

/** A turn's fallback entry, rendered instructions and tool selection, copied only when present. */
export function binding(
  source: Pick<Turn, 'fallbackIndex' | 'instructions' | 'tools'>,
): Pick<Turn, 'fallbackIndex' | 'instructions' | 'tools'> {
  return {
    ...(source.fallbackIndex !== undefined ? { fallbackIndex: source.fallbackIndex } : {}),
    ...(source.instructions !== undefined ? { instructions: source.instructions } : {}),
    ...(source.tools ? { tools: source.tools } : {}),
  };
}

/** The first start since this node last finished identifies one visit across retries/restarts. */
export function visitTurn(
  events: readonly RunEvent[],
  nodeId: string,
): {
  visitId: string;
  pending?: PendingTurn;
  completedVisits: number;
  completedAttempt?: number;
  freshSession?: FreshSession;
} {
  let visitId = '';
  let pending: PendingTurn | undefined;
  let completedVisits = 0;
  let attempt: number | undefined;
  let completedAttempt: number | undefined;
  let freshSession: FreshSession | undefined;
  for (const event of events) {
    if (
      event.type === 'run.resumed' &&
      event.freshSession?.nodeId === nodeId &&
      event.freshSession.visitId === visitId
    ) {
      freshSession = event.freshSession;
      pending = undefined;
    }
    if (event.type === 'run.failed' && event.failure.nodeId === nodeId) {
      const evidence = event.failure.inference;
      if (evidence?.visitId === visitId) {
        // Terminal provenance survives a failed classification append. An uninvoked task
        // also carries its exact intent if a read could not resolve an ambiguous append.
        if (evidence.retry && evidence.submission === 'definitely-not-submitted')
          pending = {
            turn: {
              visitId,
              turnId: evidence.turnId,
              promptKind: evidence.promptKind,
              ...evidence.retry,
            },
            submission: evidence.submission,
            accepted: false,
            ...(evidence.sessionId ? { sessionId: evidence.sessionId } : {}),
          };
        else if (pending?.turn.turnId === evidence.turnId) {
          pending.submission = evidence.submission;
          if (evidence.sessionId) pending.sessionId = evidence.sessionId;
        }
      }
    }
    if (!('nodeId' in event) || event.nodeId !== nodeId) continue;
    if (event.type === 'node.finished') {
      // Durable completion, not a locally finished session row, advances continuity/reset.
      completedVisits += 1;
      completedAttempt = attempt;
      visitId = '';
      pending = undefined;
      freshSession = undefined;
    }
    if (event.type === 'node.started') {
      attempt = event.attempt;
      if (!visitId) visitId = event.runId + ':' + event.seq;
    }
    if (event.type === 'harness.turn' && event.visitId === visitId) {
      pending = {
        turn: {
          visitId: event.visitId,
          turnId: event.turnId,
          prompt: event.prompt,
          promptKind: event.promptKind,
          harness: event.harness,
          ...(event.context ? { context: event.context } : {}),
          ...(event.resumeSessionId ? { resumeSessionId: event.resumeSessionId } : {}),
          ...binding(event),
        },
        submission: 'delivery-uncertain',
        accepted: false,
        ...(event.resumeSessionId ? { sessionId: event.resumeSessionId } : {}),
      };
    }
    // A recorded switch settles the failed attempt: it was refused without an effect, so a
    // recovery never continues it. The next attempt records its own turn.
    if (event.type === 'harness.fallback' && event.visitId === visitId) pending = undefined;
    if (pending && event.type === 'harness.session') pending.sessionId = event.sessionId;
    if (pending && event.type === 'harness.submission' && event.turnId === pending.turn.turnId) {
      pending.submission =
        event.submission === 'submitted' ? 'delivery-uncertain' : event.submission;
      pending.accepted ||= event.marker !== undefined;
    }
  }
  return {
    visitId,
    completedVisits,
    ...(completedAttempt === undefined ? {} : { completedAttempt }),
    ...(pending ? { pending } : {}),
    ...(freshSession ? { freshSession } : {}),
  };
}

export function provenance(pending: PendingTurn): PromptProvenance {
  return {
    visitId: pending.turn.visitId,
    turnId: pending.turn.turnId,
    promptKind: pending.turn.promptKind,
    submission: pending.submission,
    ...(pending.sessionId ? { sessionId: pending.sessionId } : {}),
    ...(pending.intentUnconfirmed
      ? {
          retry: {
            harness: pending.turn.harness,
            prompt: pending.turn.prompt,
            ...(pending.turn.context ? { context: pending.turn.context } : {}),
            ...(pending.turn.resumeSessionId
              ? { resumeSessionId: pending.turn.resumeSessionId }
              : {}),
            ...binding(pending.turn),
          },
        }
      : {}),
  };
}

export async function submission(
  ctx: NodeContext<'inference'>,
  pending: PendingTurn,
  state: TurnSubmission,
  marker?: Extract<HarnessEvent, { type: 'submitted' }>['marker'],
): Promise<void> {
  // Observed acceptance prevents a safe resend even if its append fails. Only durable
  // acceptance (accepted) authorizes continuing an inherited authored conversation.
  pending.acceptanceObserved ||= marker !== undefined;
  // Once accepted, a later refusal cannot make resending this turn safe.
  pending.submission =
    state === 'submitted' ||
    ((pending.accepted || pending.acceptanceObserved) && state === 'definitely-not-submitted')
      ? 'delivery-uncertain'
      : state;
  await ctx.services.record({
    type: 'harness.submission',
    nodeId: ctx.node.id,
    visitId: pending.turn.visitId,
    turnId: pending.turn.turnId,
    submission: state === 'submitted' ? 'submitted' : pending.submission,
    ...(marker ? { marker } : {}),
  });
  // Recovery eligibility must use durable acceptance, including if this append fails.
  pending.accepted ||= marker !== undefined;
}

/** An inherited handle alone cannot establish this authored task's conversation (D-022). */
export function canContinueTurn(pending: PendingTurn): boolean {
  return (
    !!pending.sessionId &&
    (pending.accepted ||
      pending.turn.promptKind !== 'authored' ||
      pending.sessionId !== pending.turn.resumeSessionId)
  );
}

export function recoveryFailure(pending: PendingTurn, nodeId: string): RunFailureError {
  const missing = pending.submission === 'session-missing';
  return new RunFailureError(
    missing ? 'HARNESS_SESSION_MISSING' : 'HARNESS_DELIVERY_UNCERTAIN',
    missing
      ? 'The recorded provider session is missing or refused. An explicit fresh-session choice is required.'
      : 'Prompt delivery is uncertain and no usable session was established for this task. An inherited conversation without durable acceptance cannot be continued. Use Replay from the node for a deliberate new attempt.',
    { nodeId, resumable: false, inference: provenance(pending) },
  );
}
