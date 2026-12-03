import { runs, type RunSnapshot } from '@graphgoblin/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { useApi } from '../../api/context.js';
import { CredentialChangedError } from '../../api/credential-dispatch.js';
import { keys } from '../../api/queries.js';
import {
  Button,
  createNoticeOccurrence,
  Dialog,
  Notice,
  type NoticeOccurrence,
} from '../../components/ui/index.js';
import { errorMessage, isOfflineError } from '../../lib/utils.js';
import { ReplayConsequences } from './ReplayConsequences.js';
import {
  crossed,
  dispatched,
  expiredReviewFocus,
  NOT_SENT,
  notSentAfterEarlier,
  notSentByKey,
  refusedByKey,
  refusedByKeyGuidance,
  refusedKey,
  requestedBeforeKey,
  reviewClosedAfterSend,
  reviewClosedByKey,
  reviewSentGuidance,
  sameCredential,
  sendWrite,
  useClosedByKey,
  WRAPPING_LABEL,
  type WriteGate,
} from './RunControls.js';

/** The consent under review: the run, node and observed sequence shown when it was opened. */
export interface ScriptReview {
  gate: WriteGate;
  runId: string;
  nodeId: string;
  observedSeq: number;
}

/** A retry as chosen: the visit that chose it and the review it was chosen in, frozen. */
interface Retry {
  owner: object;
  kind: 'resume' | 'replay';
  review: ScriptReview;
}

/** The inspector view's script retry for the run it shows (#416). */
export interface ScriptRetry {
  /** The view's write gate now: a review opens under it, and a retry is sent only under it. */
  readonly availability: WriteGate;
  /** A retry this visit chose is queued or in flight; no review opens and none other is sent. */
  readonly pending: boolean;
  /** Why this visit's latest retry failed, until a new review replaces that report. */
  readonly failure: string | undefined;
  /**
   * This visit's latest retry was sent under an earlier accepted credential and settled under a
   * later one (#562): only that it was requested is reported, never its outcome.
   */
  readonly notice: string | undefined;
  /** The review whose retry succeeded: that review is finished. */
  readonly completed: ScriptReview | undefined;
  /** Send `kind` with the consent of `review`, which must be open under the current gate. */
  readonly send: (kind: 'resume' | 'replay', review: ScriptReview) => void;
  /** Clear this visit's settled report as a new review opens; a pending retry keeps it. */
  readonly reset: (review: ScriptReview) => void;
  /** Presentation follows the actual retry/review, even when its controls are withheld. */
  readonly failureOccurrence: NoticeOccurrence | undefined;
  readonly noticeOccurrence: NoticeOccurrence | undefined;
  readonly failureKind: 'warning' | 'error';
  readonly failureGuidance: string | undefined;
  readonly noticeGuidance: string | undefined;
  /** `sent`: a retry from that review was already sent (#649). */
  readonly reviewNotice:
    { occurrence: NoticeOccurrence; closed: boolean; sent: boolean } | undefined;
  readonly recordClosedReview: (review: ScriptReview) => void;
  /** A retry chosen in `review` was sent and settled without completing it (#649). */
  readonly sent: (review: ScriptReview) => boolean;
}

/**
 * The inspector's script retry (#416), owned by the view rather than by the run section that
 * presents it. The section is withheld while an unproved row cannot be presented; a retry sent or
 * queued before that stays the only one, and the controls shown again stay disabled until it
 * settles and then report its actual outcome. A retry belongs to the visit (`owner`) that chose
 * it: another run, or a later visit, shows neither its pending state nor its outcome.
 */
export function useScriptRetry({
  owner,
  availability,
}: {
  owner: object;
  availability: WriteGate;
}): ScriptRetry {
  const client = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // The retry that settled under a later accepted credential than it was sent under (#562).
  const [requested, setRequested] = useState<Retry>();
  // The review a retry was sent from and settled without completing it (#649): that review is
  // never said to have sent nothing.
  const [sentFrom, setSentFrom] = useState<ScriptReview>();
  const [occurrences] = useState(
    () => new WeakMap<Retry, { failure: NoticeOccurrence; requested: NoticeOccurrence }>(),
  );
  // Only the presentation of an expired review survives the controls. The actual dialog still
  // ends with its section, and the real review remains the immutable consent captured there.
  const [reviewNotice, setReviewNotice] = useState<{
    owner: object;
    review: ScriptReview;
    occurrence: NoticeOccurrence;
    closed: boolean;
  }>();
  const recordClosedReview = useCallback(
    (review: ScriptReview) =>
      setReviewNotice((current) =>
        current?.owner === owner && current.review === review && !current.closed
          ? { ...current, closed: true }
          : current,
      ),
    [owner],
  );
  const action = useMutation({
    mutationFn: ({ kind, review }: Retry) =>
      sendWrite(client, review.gate, (client) => {
        const command = { observedSeq: review.observedSeq, retryUncertainScript: true as const };
        return kind === 'resume'
          ? runs.resume(client, review.runId, command)
          : runs.replay(client, review.runId, review.nodeId, command);
      }),
    onError: (error, retry) => {
      void queryClient.invalidateQueries({ queryKey: keys.run(retry.review.runId) });
      if (dispatched(error)) setSentFrom(retry.review);
      // One the API refused for its own key has that known outcome, reported as refused (#649).
      if (
        !(error instanceof CredentialChangedError) &&
        !refusedKey(error) &&
        crossed(retry.review.gate)
      )
        setRequested(retry);
    },
    onSuccess: (next, retry) => {
      const { kind, review } = retry;
      if (crossed(review.gate)) {
        // Neither its new run nor a navigation to it is shown under the current credential.
        setRequested(retry);
        void queryClient.invalidateQueries({ queryKey: keys.run(review.runId) });
      } else if (kind === 'replay') {
        if (review.gate.shown()) void navigate(`/runs/${next.id}`);
      } else {
        void queryClient.invalidateQueries({ queryKey: keys.run(review.runId) });
      }
    },
  });
  // The latest retry this view sent, only while the visit that chose it is shown.
  const own = action.variables?.owner === owner ? action.variables : undefined;
  const pending = own !== undefined && action.isPending;
  const name = own?.kind === 'replay' ? 'Replay' : 'Resume';
  // Its outcome is shown only under the accepted credential it was chosen under.
  // Refused for its own key: the one outcome shown under another credential (#649).
  const keyRefused =
    own !== undefined &&
    action.isError &&
    refusedKey(action.error) &&
    !sameCredential(own.review.gate, availability);
  // For a retry refused before dispatch: an earlier one from the same review was sent (#649).
  const earlier = own !== undefined && sentFrom === own.review;
  const failure =
    own && action.isError
      ? action.error instanceof CredentialChangedError
        ? notSentByKey(name)
        : keyRefused
          ? refusedByKey(name)
          : requested !== own && sameCredential(own.review.gate, availability)
            ? errorMessage(action.error)
            : undefined
      : undefined;
  const notSent =
    action.error instanceof CredentialChangedError || failure === NOT_SENT || keyRefused;
  const uncertain = failure !== undefined && isOfflineError(action.error);
  const notice = own && requested === own && !pending ? requestedBeforeKey(name) : undefined;
  return {
    availability,
    pending,
    failure,
    notice,
    failureOccurrence: own ? occurrences.get(own)?.failure : undefined,
    noticeOccurrence: own ? occurrences.get(own)?.requested : undefined,
    failureKind: notSent || uncertain ? 'warning' : 'error',
    failureGuidance:
      failure === undefined
        ? undefined
        : action.error instanceof CredentialChangedError
          ? earlier
            ? notSentAfterEarlier(
                name,
                'Check Runs before opening Recover script again with the current API key.',
              )
            : 'Nothing was sent. Open Recover script again with the current API key to choose ' +
              name +
              '.'
          : keyRefused
            ? refusedByKeyGuidance(name)
            : failure === NOT_SENT
              ? earlier
                ? notSentAfterEarlier(name, 'Read the run again before retrying.')
                : 'Nothing was sent. Read the run again before retrying.'
              : uncertain
                ? "The script retry's outcome could not be confirmed. Check Runs before trying again."
                : undefined,
    noticeGuidance:
      notice === undefined
        ? undefined
        : name +
          ' was requested under the earlier API key. Its outcome is not shown under the current key. Check Runs before trying again.',
    reviewNotice:
      reviewNotice?.owner === owner
        ? { ...reviewNotice, sent: reviewNotice.review === sentFrom }
        : undefined,
    sent: (review) => review === sentFrom,
    recordClosedReview,
    completed: own && action.isSuccess ? own.review : undefined,
    send: (kind, review) => {
      if (pending || review.gate !== availability || !availability.open()) return;
      const retry = { owner, kind, review };
      occurrences.set(retry, {
        failure: createNoticeOccurrence(),
        requested: createNoticeOccurrence(),
      });
      action.mutate(retry);
    },
    reset: (review) => {
      // Resetting would detach the view from a retry still unresolved, and hide its outcome.
      if (pending) return;
      action.reset();
      setRequested(undefined);
      setReviewNotice({ owner, review, occurrence: createNoticeOccurrence(), closed: false });
    },
  };
}

/** A notice moves only focus it owns; another control keeps deliberate focus. */
function focusAfterScriptNotice(content: HTMLElement | null, target: HTMLElement | null): void {
  if (content?.closest('[data-notice]')?.contains(document.activeElement)) target?.focus();
}

/** Consent is an action: opening or cancelling this dialog never resumes a script. */
export function ScriptRecovery({
  run,
  retry,
}: {
  run: RunSnapshot;
  /** The view's retry, from `useScriptRetry` for the visit showing this run. */
  retry: ScriptRetry;
}) {
  const { availability } = retry;
  // A review belongs to the gate it was opened under: an outage, a reconnect (#416) or another
  // accepted API key (#562) expires it. It is presentation: it ends with the section that shows
  // it, and once its retry succeeds.
  const [review, setReview] = useState<ScriptReview>();
  const open = review !== undefined && review.gate === availability && review !== retry.completed;
  const expiry = useClosedByKey(
    availability,
    open ? review.gate : undefined,
    retry.pending,
    review !== undefined && retry.sent(review),
  );
  const triggerRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const pageNoticeRef = useRef<HTMLSpanElement>(null);
  const pageFailureRef = useRef<HTMLSpanElement>(null);
  const modalFailureRef = useRef<HTMLSpanElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const { recordClosedReview } = retry;
  useEffect(() => {
    if ((expiry.closed || expiry.attempted) && review) recordClosedReview(review);
  }, [expiry.closed, expiry.attempted, review, recordClosedReview]);
  const nodeId = run.failure?.nodeId ?? run.currentNodeId;
  const eligible = Boolean(run.recovery.scriptConsent && nodeId);
  // A review a choice was already sent from is never said to have sent nothing (#649); while that
  // choice reports its own outcome, no second notice is shown.
  const reviewSent = expiry.attempted || retry.reviewNotice?.sent === true;
  const reviewClosed =
    (expiry.closed || expiry.attempted || retry.reviewNotice?.closed === true) &&
    !(reviewSent && retry.failure !== undefined);
  const notice =
    retry.notice ??
    (reviewClosed
      ? reviewSent
        ? reviewClosedAfterSend('Recover script')
        : reviewClosedByKey('Recover script')
      : undefined);
  const noticeOccurrence =
    retry.notice !== undefined ? retry.noticeOccurrence : retry.reviewNotice?.occurrence;
  const guidance =
    retry.noticeGuidance ??
    (reviewClosed
      ? reviewSent
        ? reviewSentGuidance('Recover script', 'Recover script')
        : 'The Recover script review closed because the API key changed. Nothing was sent. Open Recover script again with the current key.'
      : !open
        ? retry.failureGuidance
        : undefined);
  // A requested prior-key retry retains safe guidance even when consent is no longer eligible.
  if (!eligible && notice === undefined && retry.failureGuidance === undefined) return null;
  const unavailable = availability.blocked !== undefined;
  const replayAction = run.recovery.replay.find((node) => node.nodeId === nodeId)?.action;
  const uncertain =
    run.failure?.code === 'SCRIPT_OUTCOME_UNCERTAIN' ||
    run.failure?.script?.state === 'outcome-uncertain';
  const canResume =
    run.recovery.resume.allowed || run.recovery.resume.code === 'SCRIPT_CONSENT_REQUIRED';
  const send = (kind: 'resume' | 'replay') => {
    if (review) retry.send(kind, review);
  };
  return (
    <>
      {/* A retry already queued or sent stays the only one until it settles, even after an outage
          expired its review or the section showing it was withheld: reopening would reset it and
          hide its outcome (#416). */}
      {eligible ? (
        <Button
          ref={triggerRef}
          variant="outline"
          className={WRAPPING_LABEL.md}
          disabled={unavailable || retry.pending}
          onClick={() => {
            if (retry.pending || !availability.open()) return;
            if (!nodeId) return;
            const nextReview = {
              gate: availability,
              runId: run.id,
              nodeId,
              observedSeq: run.recovery.observedSeq,
            };
            retry.reset(nextReview);
            expiry.clear();
            setReview(nextReview);
          }}
        >
          Recover script
        </Button>
      ) : null}
      {/* Necessary recovery context and the return target outlive optional presentation. */}
      <p
        ref={statusRef}
        data-script-recovery-feedback=""
        tabIndex={-1}
        className={guidance ? 'text-sm wrap-anywhere text-muted' : 'sr-only'}
      >
        {guidance ?? 'Script recovery feedback'}
      </p>
      {notice !== undefined && noticeOccurrence !== undefined ? (
        <Notice
          kind="warning"
          occurrence={noticeOccurrence}
          aria-label="Script recovery notice"
          onClose={() =>
            focusAfterScriptNotice(
              pageNoticeRef.current,
              triggerRef.current && !triggerRef.current.disabled
                ? triggerRef.current
                : statusRef.current,
            )
          }
        >
          <span ref={pageNoticeRef}>{notice}</span>
        </Notice>
      ) : null}
      {/* A write already sent keeps its outcome after an outage expires the review. */}
      {retry.failure !== undefined && retry.failureOccurrence !== undefined && !open ? (
        <Notice
          kind={retry.failureKind}
          occurrence={retry.failureOccurrence}
          aria-label="Script recovery failure"
          onClose={() =>
            focusAfterScriptNotice(
              pageFailureRef.current,
              triggerRef.current && !triggerRef.current.disabled
                ? triggerRef.current
                : statusRef.current,
            )
          }
        >
          <span ref={pageFailureRef}>{retry.failure}</span>
        </Notice>
      ) : null}
      {/* The real review is a sibling: optional notice suppression can never unmount it. */}
      <Dialog
        open={open && eligible}
        returnFocus={() =>
          expiredReviewFocus(expiry.expired, triggerRef.current, statusRef.current)
        }
        onClose={() => {
          if (!retry.pending) setReview(undefined);
        }}
        title="Recover script"
        footer={
          <>
            <Button
              className={WRAPPING_LABEL.md}
              onClick={() => send('resume')}
              disabled={retry.pending || unavailable || !canResume}
            >
              Resume
            </Button>
            <Button
              variant="outline"
              className={WRAPPING_LABEL.md}
              onClick={() => send('replay')}
              disabled={
                retry.pending ||
                unavailable ||
                !run.recovery.replay.some(
                  (node) =>
                    node.nodeId === nodeId &&
                    !node.action.allowed &&
                    node.action.code === 'SCRIPT_CONSENT_REQUIRED',
                )
              }
            >
              Replay
            </Button>
            <Button
              ref={cancelRef}
              variant="outline"
              className={WRAPPING_LABEL.md}
              onClick={() => setReview(undefined)}
              disabled={retry.pending}
            >
              Cancel
            </Button>
          </>
        }
      >
        <p>
          {uncertain
            ? 'The previous script attempt may already have produced its effect. Resume runs the script again and may repeat that effect.'
            : 'Resume tries this script again in the same run.'}
        </p>
        {!canResume && !run.recovery.resume.allowed ? (
          <p>Resume unavailable: {run.recovery.resume.message}</p>
        ) : null}
        <ReplayConsequences
          effects={run.recovery.replay.find((node) => node.nodeId === nodeId)?.effects ?? []}
        />
        <p>
          Replay starts a new run from this node and runs the script again. Cancel leaves this run
          failed without running anything.
        </p>
        {replayAction &&
        !replayAction.allowed &&
        replayAction.code !== 'SCRIPT_CONSENT_REQUIRED' ? (
          <p>Replay unavailable: {replayAction.message}</p>
        ) : null}
        {retry.failure !== undefined && retry.failureOccurrence !== undefined && open ? (
          <Notice
            kind={retry.failureKind}
            occurrence={retry.failureOccurrence}
            aria-label="Script recovery failure"
            onClose={() => focusAfterScriptNotice(modalFailureRef.current, cancelRef.current)}
          >
            <span ref={modalFailureRef}>{retry.failure}</span>
          </Notice>
        ) : null}
        {open && retry.failureGuidance ? (
          <p className="text-sm text-muted">{retry.failureGuidance}</p>
        ) : null}
      </Dialog>
    </>
  );
}
