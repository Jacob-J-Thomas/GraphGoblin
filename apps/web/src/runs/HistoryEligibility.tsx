import { useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { runs } from '@graphgoblin/api-client';
import type { DeletionPreview } from '@graphgoblin/contracts';
import { useApi } from '../api/context.js';
import { CredentialChangedError, sendUnder } from '../api/credential-dispatch.js';
import {
  Button,
  createNoticeOccurrence,
  Dialog,
  Notice,
  type NoticeOccurrence,
} from '../components/ui/index.js';
import { errorMessage, isOfflineError } from '../lib/utils.js';
import {
  crossed,
  dispatched,
  expiredReviewFocus,
  notSentByKey,
  OPEN_GATE,
  refusedByKey,
  refusedByKeyGuidance,
  refusedKey,
  requestedBeforeKey,
  reviewClosedAfterSend,
  reviewClosedByKey,
  sameCredential,
  sendWrite,
  useClosedByKey,
  type WriteGate,
} from './inspector/RunControls.js';

/** A delete-ready review: the explicit run IDs and action frozen when it opened, under its gate. */
export interface HistoryReview {
  readonly ids: string[];
  readonly action: 'mark' | 'withdraw';
  readonly gate: WriteGate;
  readonly preview?: DeletionPreview;
}

/** What the API answered a sent confirmation. */
export type HistoryResult =
  { readonly saved: true } | { readonly saved: false; readonly error: unknown };

/** A confirmation as sent, with the review it was sent from, and what happened to it. */
interface Sent {
  /** This confirmation's identity: a later one replaces it, and its late answer is dropped. */
  readonly ticket: NoticeOccurrence;
  readonly owner: object;
  readonly review: HistoryReview;
  /** The browser itself has dismissed the review it was sent from. */
  readonly released: boolean;
  /** Absent while it is in flight. */
  readonly result?: HistoryResult;
  /** It settled after the accepted credential it was sent under changed (#562). */
  readonly crossed?: boolean;
}

/** One owner's delete-ready confirmation (#416). */
export interface HistoryConfirmation {
  /** The write gate now: a review opens under it, and a confirmation is sent only under it. */
  readonly availability: WriteGate;
  /** A confirmation this owner sent is in flight; no other is sent until it settles. */
  readonly pending: boolean;
  /** It still holds the review controls: the browser has not dismissed its review. */
  readonly holding: boolean;
  /**
   * This owner's latest settled confirmation, until a new review or review dismissal clears it.
   * Closing only its optional notice leaves this outcome intact.
   * `crossed`: it settled under a later accepted credential than it was sent under (#562).
   */
  readonly settled:
    | {
        readonly review: HistoryReview;
        readonly result: HistoryResult;
        readonly crossed: boolean;
        /** The sent confirmation owns its notice across controls and modal presentations. */
        readonly occurrence: NoticeOccurrence;
      }
    | undefined;
  /** Send the confirmation `review` asks for; it must be open, current and previewed. */
  readonly confirm: (review: HistoryReview) => void;
  /** The browser dismissed the review of the pending confirmation. */
  readonly release: () => void;
  /** Clear a settled confirmation; a pending one keeps its report. */
  readonly clear: () => void;
}

/**
 * The delete-ready confirmation, owned apart from the controls that present it. The inspector
 * calls this for the view (`owner` is its visit), so a confirmation sent before its run section
 * was withheld keeps holding the controls shown again, and reports there, until it settles;
 * another run or a later visit shows neither its pending state nor its outcome. The review
 * itself, with its preview, stays with the controls and ends with them.
 */
export function useHistoryConfirmation({
  owner,
  availability,
  onConfirmed,
}: {
  owner: object;
  /** The inspector's write gate (#416); the Runs list keeps ordinary behaviour. */
  availability: WriteGate;
  onConfirmed?: ((confirmedIds: string[]) => void) | undefined;
}): HistoryConfirmation {
  const client = useApi();
  const queryClient = useQueryClient();
  const [sent, setSent] = useState<Sent>();
  const own = sent?.owner === owner ? sent : undefined;
  const pending = own !== undefined && own.result === undefined;
  const update = (ticket: object, change: (current: Sent) => Sent | undefined) =>
    setSent((current) => (current?.ticket === ticket ? change(current) : current));
  return {
    availability,
    pending,
    holding: own !== undefined && own.result === undefined && !own.released,
    settled: own?.result && {
      review: own.review,
      result: own.result,
      crossed: own.crossed === true,
      occurrence: own.ticket,
    },
    confirm: (review) => {
      const { preview } = review;
      if (!preview || pending || review.gate !== availability || !review.gate.open()) return;
      const ticket = createNoticeOccurrence();
      setSent({ ticket, owner, review, released: false });
      const send = async () => {
        try {
          await sendWrite(client, review.gate, (client) =>
            runs.confirmDeletion(client, {
              runIds: review.ids,
              action: review.action,
              token: preview.token,
              confirmed: true,
            }),
          );
        } catch (error) {
          // One its own answer refused for its key has a known outcome, reported as refused (#649).
          const late =
            !(error instanceof CredentialChangedError) &&
            !refusedKey(error) &&
            crossed(review.gate);
          update(ticket, (current) => ({
            ...current,
            result: { saved: false, error },
            crossed: late,
          }));
          return;
        }
        const late = crossed(review.gate);
        update(ticket, (current) => ({ ...current, result: { saved: true }, crossed: late }));
        if (!late) onConfirmed?.(review.ids);
        await queryClient.invalidateQueries({ queryKey: ['runs'] });
      };
      void send();
    },
    release: () => {
      if (own !== undefined && own.result === undefined)
        update(own.ticket, (current) => ({ ...current, released: true }));
    },
    clear: () => {
      if (own?.result !== undefined) update(own.ticket, () => undefined);
    },
  };
}

const UNCERTAIN =
  'The change may or may not have been saved: the GraphGoblin API could not be reached. Review the history again once connected.';

const UNCERTAIN_RECOVERY =
  'The change may or may not have been saved. Review the history again once connected before trying again.';
const CROSSED_RECOVERY =
  "The earlier request's outcome is not shown under the current API key. Check Runs before trying again.";
const NOT_SENT_RECOVERY = 'Nothing was sent. Choose the action again with the current API key.';
const CLOSED_REVIEW_RECOVERY = 'Open a new review with the current API key.';
/** One review covers at most this many runs; a larger selection keeps both actions disabled. */
const SELECTION_LIMIT = 500;
/** Durable guidance, like recovery: visible, describing the disabled actions, not announced. */
const SELECTION_GUIDANCE =
  'Deselect runs until 500 or fewer remain to review or withdraw delete-ready marks.';
const SENT_REVIEW_RECOVERY =
  'A confirmation from the closed review was already sent; its outcome is not shown under the current API key. Check Runs before opening a new review.';

const CONFIRM_NAME = { mark: 'Confirm delete-ready selection', withdraw: 'Confirm withdrawal' };
const TRIGGER_NAME = {
  mark: 'Review delete-ready history',
  withdraw: 'Withdraw delete-ready mark',
};

interface HistoryNotice {
  readonly text: string;
  readonly kind: 'warning' | 'error';
  readonly occurrence: NoticeOccurrence;
  /** Necessary context remains outside the optional notice, including after it is dismissed. */
  readonly recovery?: string;
}

type HistoryReport = Omit<HistoryNotice, 'kind'> & { readonly kind: 'report' };

/** A close moves only focus held by the disappearing notice, never an unrelated control. */
function focusAfterNoticeClose(content: HTMLElement | null, target: HTMLElement | null): void {
  if (content?.closest('[data-notice]')?.contains(document.activeElement)) target?.focus();
}

/** A confirmation sent from `review` failed after dispatch (#649): that review did send one. */
function sentFromReview(
  settled: HistoryConfirmation['settled'],
  review: HistoryReview | undefined,
): boolean {
  if (settled === undefined || review === undefined || settled.review !== review) return false;
  const { result } = settled;
  return !result.saved && dispatched(result.error);
}

/**
 * Where a settled confirmation is reported: its failure in the review it was sent from while that
 * review is open and current, everything else beside the controls, never in a newer review. Only
 * under the accepted credential it was sent under (#562): one that settled under a later one says
 * only that it was requested, or that it was refused when its own answer refused its key (#649),
 * and an earlier credential's outcome is not shown.
 */
function report(
  settled: HistoryConfirmation['settled'],
  active: HistoryReview | undefined,
  availability: WriteGate,
): { review?: HistoryNotice; controls?: HistoryNotice | HistoryReport } {
  if (!settled) return {};
  const { review, result, occurrence } = settled;
  const name = CONFIRM_NAME[review.action];
  if (!result.saved && result.error instanceof CredentialChangedError)
    return {
      controls: {
        text: notSentByKey(name),
        kind: 'warning',
        occurrence,
        recovery: NOT_SENT_RECOVERY,
      },
    };
  if (settled.crossed)
    return {
      controls: {
        text: requestedBeforeKey(name),
        kind: 'warning',
        occurrence,
        recovery: CROSSED_RECOVERY,
      },
    };
  // Its own answer refused the key it was sent with: that outcome is known and said (#649).
  if (!result.saved && refusedKey(result.error) && !sameCredential(review.gate, availability))
    return {
      controls: {
        text: refusedByKey(name),
        kind: 'warning',
        occurrence,
        recovery: refusedByKeyGuidance(name),
      },
    };
  if (!sameCredential(review.gate, availability)) return {};
  if (result.saved) {
    const count = review.ids.length;
    const noun = count === 1 ? 'run' : 'runs';
    return {
      controls: {
        text:
          review.action === 'mark'
            ? `${count} ${noun} marked delete-ready.`
            : `Deletion approval withdrawn for ${count} ${noun}.`,
        kind: 'report',
        occurrence,
      },
    };
  }
  const reason = errorMessage(result.error);
  const offline = isOfflineError(result.error);
  const failure: HistoryNotice = {
    text: reason,
    kind: offline ? 'warning' : 'error',
    occurrence,
    ...(offline ? { recovery: UNCERTAIN_RECOVERY } : {}),
  };
  if (review === active) return { review: failure };
  return {
    controls: {
      ...failure,
      text: offline ? UNCERTAIN : `Not saved: ${reason}`,
    },
  };
}

/** Freeze the explicit IDs at review time: polling and new history cannot extend consent. */
export function HistoryEligibilityControls({
  runIds,
  confirmation,
}: {
  runIds: string[];
  /** The owner's confirmation, from `useHistoryConfirmation`. */
  confirmation: HistoryConfirmation;
}) {
  const client = useApi();
  const { availability } = confirmation;
  const [review, setReview] = useState<HistoryReview>();
  const [error, setError] = useState<HistoryNotice>();
  const [reviewOccurrence, setReviewOccurrence] = useState(createNoticeOccurrence);
  const [closedOccurrence, setClosedOccurrence] = useState(createNoticeOccurrence);
  const selectionRef = useRef<HTMLSpanElement>(null);
  const reportRef = useRef<HTMLSpanElement>(null);
  const controlNoticeRef = useRef<HTMLSpanElement>(null);
  const blockedNoticeRef = useRef<HTMLSpanElement>(null);
  const errorNoticeRef = useRef<HTMLSpanElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const markRef = useRef<HTMLButtonElement>(null);
  const withdrawRef = useRef<HTMLButtonElement>(null);
  const guidanceId = useId();
  const generationRef = useRef(0);
  // A review belongs to the gate it was opened under: an outage, a reconnect, another visit or
  // another accepted API key expires it, together with any preview that arrives late for it. A
  // saved one is finished.
  const done = confirmation.settled?.result.saved && confirmation.settled.review === review;
  const active = review?.gate === availability && !done ? review : undefined;
  const expiry = useClosedByKey(
    availability,
    active?.gate,
    confirmation.pending,
    sentFromReview(confirmation.settled, review),
  );
  const reported = report(confirmation.settled, active, availability);
  // A review a confirmation was already sent from never says that nothing was sent (#649).
  const closed =
    review && (expiry.closed || expiry.attempted)
      ? (expiry.attempted ? reviewClosedAfterSend : reviewClosedByKey)(TRIGGER_NAME[review.action])
      : undefined;
  const shownError = error ?? reported.review;
  const controlsNotice =
    reported.controls ??
    (closed
      ? {
          text: closed,
          kind: 'warning' as const,
          occurrence: closedOccurrence,
          recovery: expiry.attempted ? SENT_REVIEW_RECOVERY : CLOSED_REVIEW_RECOVERY,
        }
      : undefined);
  const unavailable = availability.blocked !== undefined;
  const tooMany = runIds.length > SELECTION_LIMIT;
  const guidance = tooMany
    ? SELECTION_GUIDANCE
    : !runIds.length
      ? 'Select runs to review or withdraw their delete-ready marks.'
      : undefined;
  // A sent confirmation keeps its review, open or expired by an outage, until it settles: no
  // replacement review opens over it, so its outcome is still reported here (#416). Withholding
  // these controls ends the review but not that hold.
  const held = confirmation.holding || (confirmation.pending && review !== undefined);

  const dismiss = () => {
    generationRef.current++;
    // A failure reported in this review is dismissed with it.
    if (reported.review !== undefined) confirmation.clear();
    setReview(undefined);
    setError(undefined);
  };
  const begin = async (action: 'mark' | 'withdraw') => {
    const gate = availability;
    if (held || !gate.open()) return;
    const request = ++generationRef.current;
    const ids = [...runIds];
    const occurrence = createNoticeOccurrence();
    setReviewOccurrence(occurrence);
    setClosedOccurrence(createNoticeOccurrence());
    setReview({ ids, action, gate });
    setError(undefined);
    expiry.clear();
    confirmation.clear();
    try {
      // The preview's token is taken only under the credential the review was opened under.
      const preview = await sendUnder(client, gate.credential, (client) =>
        runs.previewDeletion(client, ids),
      );
      if (generationRef.current === request && gate.open())
        setReview({ ids, action, gate, preview });
    } catch (failure) {
      if (generationRef.current === request)
        setError({ text: errorMessage(failure), kind: 'error', occurrence });
    }
  };
  const blocked =
    active?.action === 'mark' && active.preview?.items.some((item) => item.reasons.length > 0);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          ref={markRef}
          size="sm"
          variant="outline"
          wrap
          disabled={!runIds.length || tooMany || unavailable || held}
          aria-describedby={guidance ? guidanceId : undefined}
          onClick={() => void begin('mark')}
        >
          Review delete-ready history
        </Button>
        <Button
          ref={withdrawRef}
          size="sm"
          variant="ghost"
          wrap
          disabled={!runIds.length || tooMany || unavailable || held}
          aria-describedby={guidance ? guidanceId : undefined}
          onClick={() => void begin('withdraw')}
        >
          Withdraw delete-ready mark
        </Button>
        <span
          ref={selectionRef}
          tabIndex={-1}
          className="text-sm text-muted"
          aria-live="polite"
          aria-atomic="true"
        >
          {runIds.length} selected
        </span>
        {/* A non-live fallback remains focusable after the optional outcome notice disappears. */}
        <span ref={reportRef} tabIndex={-1} className="sr-only">
          History selection feedback
        </span>
      </div>
      {guidance ? (
        <p id={guidanceId} className="mt-2 text-sm text-muted">
          {guidance}
        </p>
      ) : null}
      {controlsNotice ? (
        <>
          <Notice
            {...(controlsNotice.kind === 'report'
              ? ({ kind: 'report', tone: 'good' } as const)
              : { kind: controlsNotice.kind })}
            occurrence={controlsNotice.occurrence}
            aria-label="History result"
            className="mt-2"
            onClose={() => focusAfterNoticeClose(controlNoticeRef.current, selectionRef.current)}
          >
            <span ref={controlNoticeRef}>{controlsNotice.text}</span>
          </Notice>
          {controlsNotice.recovery ? (
            <p className="mt-2 text-sm text-muted">{controlsNotice.recovery}</p>
          ) : null}
        </>
      ) : null}
      <Dialog
        open={active !== undefined}
        returnFocus={() =>
          expiredReviewFocus(
            expiry.expired,
            review?.action === 'withdraw' ? withdrawRef.current : markRef.current,
            reportRef.current,
          ) ?? (reported.controls ? selectionRef.current : undefined)
        }
        onClose={(reason) => {
          if (confirmation.pending && reason !== 'dismissed') return;
          // The browser has already closed the review of a pending confirmation: that review no
          // longer holds the controls, though a new one cannot be confirmed until it settles.
          if (confirmation.pending) confirmation.release();
          dismiss();
        }}
        title={
          active?.action === 'mark'
            ? 'Mark selected history delete-ready?'
            : 'Withdraw deletion approval?'
        }
        footer={
          <>
            <Button
              ref={cancelRef}
              variant="outline"
              wrap
              disabled={confirmation.pending}
              onClick={dismiss}
            >
              Cancel
            </Button>
            <Button
              wrap
              disabled={
                confirmation.pending ||
                unavailable ||
                !active?.preview ||
                Boolean(blocked) ||
                shownError !== undefined
              }
              onClick={() => {
                if (active) confirmation.confirm(active);
              }}
            >
              {confirmation.pending
                ? 'Saving…'
                : active?.action === 'mark'
                  ? 'Confirm delete-ready selection'
                  : 'Confirm withdrawal'}
            </Button>
          </>
        }
      >
        <div className="grid gap-3 text-sm">
          <p>
            {active?.action === 'mark'
              ? 'Only the run IDs listed below become eligible for deletion under storage pressure. Cleanup can permanently remove this history and its owned, unshared workspaces and artifacts. New history stays retained. You can withdraw approval before cleanup starts.'
              : 'These runs stay retained. Approval for related parent, child and replay history is also withdrawn so required records remain protected.'}
          </p>
          <p>
            Active, paused and unfinished history is protected. Required parent, child and replay
            records must be reviewed together. Artifacts referenced by retained runs stay protected.
          </p>
          <ul className="grid gap-2">
            {(
              active?.preview?.items ??
              active?.ids.map((runId) => ({ runId, reasons: [] })) ??
              []
            ).map((item) => (
              <li key={item.runId} className="wrap-anywhere">
                <code>{item.runId}</code>
                {item.reasons.map((reason) => (
                  <p key={reason} className="text-muted">
                    {reason}
                  </p>
                ))}
              </li>
            ))}
          </ul>
          {!active?.preview && shownError === undefined ? (
            <p role="status">Checking selected history…</p>
          ) : null}
          {blocked ? (
            <>
              <Notice
                kind="warning"
                occurrence={reviewOccurrence}
                aria-label="Protected history"
                onClose={() => focusAfterNoticeClose(blockedNoticeRef.current, cancelRef.current)}
              >
                <span ref={blockedNoticeRef}>No history will be marked.</span>
              </Notice>
              <p>Resolve every protected record and review the selection again.</p>
            </>
          ) : null}
          {shownError !== undefined ? (
            <>
              <Notice
                kind={shownError.kind}
                occurrence={shownError.occurrence}
                aria-label="History review error"
                onClose={() => focusAfterNoticeClose(errorNoticeRef.current, cancelRef.current)}
              >
                <span ref={errorNoticeRef}>{shownError.text}</span>
              </Notice>
              {shownError.recovery ? <p>{shownError.recovery}</p> : null}
              <p>Cancel and review again.</p>
            </>
          ) : null}
        </div>
      </Dialog>
    </>
  );
}

/** The Runs list's delete-ready controls: one owner, ordinary availability. */
export function HistoryEligibility({
  runIds,
  onConfirmed,
}: {
  runIds: string[];
  onConfirmed?: (confirmedIds: string[]) => void;
}) {
  const [owner] = useState(() => ({}));
  const confirmation = useHistoryConfirmation({ owner, availability: OPEN_GATE, onConfirmed });
  return <HistoryEligibilityControls runIds={runIds} confirmation={confirmation} />;
}
