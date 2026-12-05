import {
  GraphGoblinApiError,
  runs,
  type GraphGoblinClient,
  type RunSnapshot,
} from '@graphgoblin/api-client';
import { isTerminal } from '@graphgoblin/domain';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState, type RefObject } from 'react';
import { Link, useNavigate } from 'react-router';
import { isCurrentCredential } from '../../api/api-key.js';
import { useApi } from '../../api/context.js';
import {
  CredentialChangedError,
  sendUnder,
  type Credential,
} from '../../api/credential-dispatch.js';
import { keys } from '../../api/queries.js';
import { Icon } from '../../components/icons/index.js';
import {
  Button,
  Checkbox,
  createNoticeOccurrence,
  Dialog,
  Notice,
  Select,
  type NoticeOccurrence,
} from '../../components/ui/index.js';
import { ReplayConsequences } from './ReplayConsequences.js';
import { errorMessage, isOfflineError } from '../../lib/utils.js';

/**
 * Whether the inspector may send a write for the run it shows (#416). The inspector issues a new
 * gate whenever the visit, the run, the outage boundary or the accepted credential changes, so a
 * gate captured earlier (by an open review, a queued mutation or a pending preview) stays spent
 * after a reconnect, an A→B→A visit or an API-key change (#562). Outside the inspector, `OPEN_GATE`
 * keeps ordinary behaviour.
 */
export interface WriteGate {
  /** Why this view cannot send writes now; undefined while it can. */
  readonly blocked: string | undefined;
  /** This gate is still the view's current one and its live connectivity and read checks pass. */
  readonly open: () => boolean;
  /** The visit that issued this gate is still shown (an outage alone does not end it). */
  readonly shown: () => boolean;
  /**
   * The accepted credential this gate was issued under (#562). A write chosen under it is sent only
   * while it is still the accepted one, checked where the key to send is read, and an outcome that
   * settles under another is not shown. Without one, writes keep ordinary behaviour.
   */
  readonly credential?: Credential | undefined;
}

export const OPEN_GATE: WriteGate = { blocked: undefined, open: () => true, shown: () => true };

export const NOT_SENT =
  'Not sent: this view lost its connection to the run. Read the run again before retrying.';

/** A review closed because this browser's accepted API key changed (#562); `trigger` reopens it. */
export const reviewClosedByKey = (trigger: string) =>
  `Review closed: this browser's API key changed. Nothing was sent. Open ${trigger} again to choose with the current key.`;

/** A write chosen before this browser's accepted API key changed, refused before it was sent. */
export const notSentByKey = (action: string) =>
  `Not sent: this browser's API key changed before ${action} was sent. Choose it again to send with the current key.`;

/**
 * A write sent before this browser's accepted API key changed, settled after it (#562), unless its
 * own answer refused the key it was sent with (`refusedByKey`, #649).
 */
export const requestedBeforeKey = (action: string) =>
  `${action} was requested before this browser's API key changed. Its outcome isn't shown under the current key; check Runs before trying again.`;

/**
 * A review closed by an accepted API-key change after a choice from it was already sent (#649).
 * Only that it was sent is said: never that nothing was sent, nor that choice's answer or IDs.
 */
export const reviewClosedAfterSend = (trigger: string) =>
  `Review closed: this browser's API key changed. A choice from this review was already sent, and its outcome isn't shown under the current key. Check Runs before opening ${trigger} again.`;

/** Lasting guidance for `reviewClosedAfterSend`, naming the review and its trigger. */
export const reviewSentGuidance = (review: string, trigger: string) =>
  `The ${review} review closed because the API key changed. A choice from it was already sent; its outcome is not shown under the current key. Check Runs before opening ${trigger} again.`;

/** Guidance for a choice refused before dispatch from a review that already sent one (#649). */
export const notSentAfterEarlier = (action: string, next: string) =>
  `This ${action} was not sent, but an earlier choice from the same review was. ${next}`;

/** A write whose own answer refused the API key it was sent with (#649): its outcome is known. */
export const refusedByKey = (action: string) =>
  `${action} was refused: the API didn't accept the API key it was sent with. Choose it again with an accepted API key.`;

/** Lasting guidance for `refusedByKey`. */
export const refusedByKeyGuidance = (action: string) =>
  `${action} was refused because the API did not accept its API key. Choose ${action} again with an accepted API key.`;

/**
 * Whether a write that failed with `error` was handed on to be sent (#649): one refused before
 * dispatch, by its gate or where its key is read, was not.
 */
export function dispatched(error: unknown): boolean {
  return (
    !(error instanceof CredentialChangedError) &&
    !(error instanceof Error && error.message === NOT_SENT)
  );
}

/**
 * Whether a write's own answer refused the API key it was sent with (#649). Its outcome is then
 * known, refused, even though that refusal changes this browser's accepted credential.
 */
export function refusedKey(error: unknown): boolean {
  return error instanceof GraphGoblinApiError && error.status === 401;
}

/** A write chosen under `gate` whose credential is no longer the accepted one, checked live. */
export function crossed(gate: WriteGate): boolean {
  return gate.credential !== undefined && !isCurrentCredential(gate.credential);
}

/** Whether two gates were issued under the same accepted credential. */
export function sameCredential(a: WriteGate, b: WriteGate): boolean {
  return (
    a.credential?.generation === b.credential?.generation &&
    a.credential?.rejected === b.credential?.rejected
  );
}

/** Checked immediately before each API write, after any queued or delayed mutation step. */
export function assertOpen(gate: WriteGate): void {
  if (crossed(gate)) throw new CredentialChangedError();
  if (!gate.open()) throw new Error(NOT_SENT);
}

/**
 * Send one write chosen under `gate`: its checks pass now, and the request is sent only under the
 * gate's credential, compared again where the key is read after every later await (#562).
 */
export async function sendWrite<T>(
  client: GraphGoblinClient,
  gate: WriteGate,
  send: (client: GraphGoblinClient) => Promise<T>,
): Promise<T> {
  assertOpen(gate);
  return sendUnder(client, gate.credential, send);
}

/**
 * Whether a review open under the view's previous gate was closed by an accepted API-key change
 * (#562), rather than by an outage or the reader (`expired`). `shown` is the gate of the review
 * shown open now, if any. It says that nothing was sent (`closed`) only when no write chosen in it
 * is still unsettled (`sending`), which reports its own outcome, and none was already sent from it
 * (`sent`, #649): such a review is `attempted`, and only that a choice from it was sent is said.
 * Reopening, or choosing anything else, clears it.
 */
export function useClosedByKey(
  availability: WriteGate,
  shown: WriteGate | undefined,
  sending: boolean,
  sent = false,
): {
  readonly expired: boolean;
  readonly closed: boolean;
  readonly attempted: boolean;
  readonly clear: () => void;
} {
  const [seen, setSeen] = useState({ availability, shown });
  const [expiry, setExpiry] = useState<'closed' | 'sending' | 'sent'>();
  if (seen.availability !== availability || seen.shown !== shown) {
    setSeen({ availability, shown });
    if (
      seen.availability !== availability &&
      seen.shown !== undefined &&
      seen.shown === seen.availability &&
      !sameCredential(seen.availability, availability)
    )
      setExpiry(sending ? 'sending' : sent ? 'sent' : 'closed');
  }
  return {
    expired: expiry !== undefined,
    closed: expiry === 'closed',
    attempted: expiry === 'sent',
    clear: () => setExpiry(undefined),
  };
}

/**
 * Where focus goes when a review closes: one an API-key change expired returns to its trigger while
 * that can take focus, otherwise to `fallback`, the controls' visible return target: the status
 * line that reports it, or the view's anchor while that line has nothing to show (#620). Other
 * closings keep the dialog's own return. The API-key prompt asks for focus only after every dialog
 * has closed, so this never takes focus from it.
 */
export function expiredReviewFocus(
  expired: boolean,
  trigger: HTMLButtonElement | null,
  fallback: HTMLElement | null,
): HTMLElement | null | undefined {
  if (!expired) return undefined;
  return trigger && !trigger.disabled ? trigger : fallback;
}

/**
 * Where keyboard focus goes when a chosen command takes effect (#269). Its control disables while
 * the command is sent, and the updated run may then remove it or keep it disabled. If that control
 * held focus, focus moves first, before anything disables, to `anchor`. The anchor is a stable,
 * non-interactive element such as the run heading, so focus never falls to the page body or onto
 * another command. Focus anywhere else is the reader's own and is left alone, then and after the
 * command settles.
 */
export function handOffFocus(control: HTMLElement, anchor: HTMLElement | null): void {
  if (anchor && control === document.activeElement) anchor.focus();
}

/** Everything a command sends, frozen when it is chosen: a refetch can replace these options. */
type Command =
  | { kind: 'cancel' | 'pause'; runId: string; gate: WriteGate }
  | { kind: 'resume'; runId: string; gate: WriteGate; observedSeq: number }
  | {
      kind: 'replay';
      runId: string;
      gate: WriteGate;
      nodeId: string;
      observedSeq: number;
      consent: boolean;
    };

/** The control each command is chosen with, as its outcome names it. */
const COMMAND_NAME: Record<Command['kind'], string> = {
  pause: 'Pause',
  resume: 'Resume',
  cancel: 'Cancel run',
  replay: 'Replay',
};

/** Closing optional prose moves only focus held by that prose, never the operation or review. */
function focusAfterCommandNotice(content: HTMLElement | null, target: HTMLElement | null): void {
  if (content?.closest('[data-notice]')?.contains(document.activeElement)) target?.focus();
}

/**
 * The command feedback line's look, with the shared focus ring. Without guidance it is drawn
 * hidden, for assistive technology only; it then takes focus only in a view without a focus
 * anchor, and shows itself while it holds focus (#620).
 */
const FEEDBACK_LINE =
  'text-sm wrap-anywhere text-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus';

/** Recovery decisions and their explanations always come from the server. */
export function RunControls({
  run,
  availability = OPEN_GATE,
  focusAnchor,
}: {
  run: RunSnapshot;
  availability?: WriteGate;
  /**
   * A stable, non-interactive element of the view (the inspector's run heading). It takes focus
   * from a chosen command's control before that control disables or disappears (#269), and from
   * a command, the Replay review or a command notice that leaves while holding focus when the
   * feedback line has no guidance to show (#620). Without one, the controls' own feedback line
   * takes it, and shows itself while it holds focus.
   */
  focusAnchor?: RefObject<HTMLElement | null>;
}) {
  const client = useApi();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  // The gate a replay review was opened under. A new gate (an outage, a reconnect, another
  // accepted API key) expires it.
  const [review, setReview] = useState<WriteGate>();
  const open = review !== undefined && review === availability;
  const [nodeId, setNodeId] = useState('');
  const [consent, setConsent] = useState(false);
  const [replaySeq, setReplaySeq] = useState(run.recovery.observedSeq);
  // A replay chosen in the review opened last was already sent (#649), so that review is never
  // said to have sent nothing. Opening Replay... again starts a review that has sent nothing.
  const [reviewSent, setReviewSent] = useState(false);
  // A command sent under an earlier accepted credential that settled under a later one (#562):
  // only that it was requested is shown, never its IDs, error text or new run.
  const [requested, setRequested] = useState<Command>();
  // Each explicit command owns one opaque occurrence. This local weak association retains that
  // handle through modal/page handoffs without changing the captured Command or its mutation.
  const [commandOccurrences] = useState(() => new WeakMap<Command, NoticeOccurrence>());
  const [reviewOccurrence, setReviewOccurrence] = useState(createNoticeOccurrence);
  const controlNoticeRef = useRef<HTMLSpanElement>(null);
  const pageFailureRef = useRef<HTMLSpanElement>(null);
  const modalFailureRef = useRef<HTMLSpanElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  // The visible place focus returns to when a command, the Replay review or optional prose
  // that held it leaves (#620): the command feedback while it shows guidance, otherwise the
  // view's anchor (the run heading), never the empty line only assistive technology reads.
  // Set on every render, before the commit that removes the element reads it.
  const returnRef = useRef<() => HTMLElement | null>(() => null);
  // A run command removed while it has focus, because the run is last observed (#620) or its
  // status no longer offers it, hands that focus to that visible place. Only focus the command
  // itself held moves: focus in a dialog, a prompt, another control or another page stays
  // where it is, and commands offered again take none back. Each ref is stable, so a
  // re-render never runs its cleanup.
  const keepFocus = useCallback(
    (command: HTMLButtonElement | null) => () => {
      if (command !== null && command === document.activeElement) returnRef.current()?.focus();
    },
    [],
  );
  const replayTrigger = useCallback(
    (trigger: HTMLButtonElement | null) => {
      triggerRef.current = trigger;
      const release = keepFocus(trigger);
      return () => {
        triggerRef.current = null;
        release();
      };
    },
    [keepFocus],
  );
  const refresh = (runId: string) =>
    void queryClient.invalidateQueries({ queryKey: keys.run(runId) });
  const action = useMutation({
    mutationFn: (command: Command) =>
      sendWrite(client, command.gate, (client) => {
        switch (command.kind) {
          case 'replay':
            return runs.replay(client, command.runId, command.nodeId, {
              observedSeq: command.observedSeq,
              ...(command.consent ? { retryUncertainScript: true } : {}),
            });
          case 'resume':
            return runs.resume(client, command.runId, { observedSeq: command.observedSeq });
          default:
            return runs[command.kind](client, command.runId);
        }
      }),
    onSuccess: (next, command) => {
      refresh(command.runId);
      if (command.kind === 'replay') setReview(undefined);
      if (crossed(command.gate)) setRequested(command);
      // A sent replay opens its new run only while the visit that asked for it is shown, under
      // the credential it was sent with.
      else if (command.kind === 'replay' && command.gate.shown()) void navigate(`/runs/${next.id}`);
    },
    onError: (error, command) => {
      refresh(command.runId);
      // A replay sent from its review stays sent: that review never says nothing was sent (#649).
      if (command.kind === 'replay' && dispatched(error)) setReviewSent(true);
      // One the API refused for its own key has that known outcome, reported as refused (#649).
      if (!(error instanceof CredentialChangedError) && !refusedKey(error) && crossed(command.gate))
        setRequested(command);
    },
  });
  const expiry = useClosedByKey(
    availability,
    open ? review : undefined,
    action.isPending,
    reviewSent,
  );
  const { resume, replay } = run.recovery;
  const unavailable = availability.blocked !== undefined;
  const selected = replay.find((node) => node.nodeId === nodeId);
  const needsConsent =
    selected && !selected.action.allowed && selected.action.code === 'SCRIPT_CONSENT_REQUIRED';
  // An outcome is shown only under the accepted credential its command was chosen under; one
  // refused at dispatch for that reason says only that.
  const command = action.variables;
  // A write whose own answer refused the API key it was sent with has that one known outcome
  // under another credential (#649): it says it was refused, never its answer, IDs or new run.
  const keyRefused =
    action.isError &&
    command !== undefined &&
    refusedKey(action.error) &&
    !sameCredential(command.gate, availability);
  const failure =
    action.isError && command
      ? action.error instanceof CredentialChangedError
        ? notSentByKey(COMMAND_NAME[command.kind])
        : keyRefused
          ? refusedByKey(COMMAND_NAME[command.kind])
          : sameCredential(command.gate, availability) && requested !== command
            ? errorMessage(action.error)
            : undefined
      : undefined;
  // A review a choice was already sent from says only that, unless that choice reports its own
  // outcome (#649).
  const reviewSentNotice = expiry.attempted && failure === undefined;
  const notice = requested
    ? requestedBeforeKey(COMMAND_NAME[requested.kind])
    : expiry.closed
      ? reviewClosedByKey('Replay...')
      : reviewSentNotice
        ? reviewClosedAfterSend('Replay...')
        : undefined;
  const failureOccurrence = command ? commandOccurrences.get(command) : undefined;
  const noticeOccurrence = requested ? commandOccurrences.get(requested) : reviewOccurrence;
  // Refused before dispatch, or for its key by its own answer: a warning rather than an error.
  const notSent =
    action.error instanceof CredentialChangedError || failure === NOT_SENT || keyRefused;
  const uncertain = failure !== undefined && isOfflineError(action.error);
  // A retry refused before dispatch, from a review an earlier choice was already sent from, never
  // says nothing was sent (#649).
  const earlier = command?.kind === 'replay' && reviewSent;
  const failureRecovery =
    failure === undefined
      ? undefined
      : action.error instanceof CredentialChangedError && command
        ? earlier
          ? notSentAfterEarlier(
              'Replay',
              'Check Runs before choosing Replay again with the current API key.',
            )
          : 'Nothing was sent. Choose ' +
            COMMAND_NAME[command.kind] +
            ' again with the current API key.'
        : keyRefused && command
          ? refusedByKeyGuidance(COMMAND_NAME[command.kind])
          : failure === NOT_SENT
            ? earlier
              ? notSentAfterEarlier('Replay', 'Read the run again before retrying.')
              : 'Nothing was sent. Read the run again before retrying.'
            : uncertain
              ? "The command's outcome could not be confirmed. Check Runs before trying again."
              : undefined;
  // Necessary current-key guidance remains ordinary content after the optional notice closes.
  // It never includes an earlier key's error, IDs or new-run link.
  const noticeRecovery = requested
    ? COMMAND_NAME[requested.kind] +
      ' was requested under the earlier API key. Its outcome is not shown under the current key. Check Runs before trying again.'
    : expiry.closed
      ? 'The Replay review closed because the API key changed. Nothing was sent. Open Replay... again with the current key.'
      : reviewSentNotice
        ? reviewSentGuidance('Replay', 'Replay...')
        : undefined;
  const guidance = noticeRecovery ?? (!open ? failureRecovery : undefined);
  returnRef.current = () =>
    (guidance === undefined ? focusAnchor?.current : undefined) ?? statusRef.current;
  // A second pointer click stays in the same intent even if a fast retry already failed again.
  // Use the browser's click count instead of introducing a debounce window; keyboard clicks are 0.
  // Nothing is queued once the gate the command captured is spent.
  // If the chosen control (`from`) held focus, focus moves to the anchor just before it disables (#269).
  const send = (command: Command, clickCount = 0, from?: HTMLElement) => {
    if (clickCount > 1 || !command.gate.open()) return;
    setRequested(undefined);
    expiry.clear();
    commandOccurrences.set(command, createNoticeOccurrence());
    if (from) handOffFocus(from, focusAnchor?.current ?? statusRef.current);
    action.mutate(command);
  };
  // A parent run that the server's resume decision names, linked read-only. The link stays while
  // the run is last observed (#620).
  const parentLink =
    !resume.allowed && resume.parentRunId ? (
      <Link to={`/runs/${resume.parentRunId}`} className="text-link underline">
        Open parent {resume.parentRunId}
      </Link>
    ) : null;
  return (
    <div className="grid min-w-0 max-w-xl gap-2">
      {/* While the run is last observed (#620), commands that cannot be sent are not offered, and
          the record's resume explanation, which can contradict a newer event's status, is not
          shown; only its parent link stays, in the same place, so focus on it stays too. This
          component stays mounted, so a command in flight, its feedback and the review's choices
          are kept. */}
      {!unavailable ? (
        <div className="flex flex-wrap items-center gap-2">
          {!isTerminal(run.status) && run.status !== 'paused' ? (
            <Button
              ref={keepFocus}
              variant="outline"
              wrap
              onClick={(event) =>
                send({ kind: 'pause', runId: run.id, gate: availability }, 0, event.currentTarget)
              }
              disabled={action.isPending}
            >
              <Icon name="paused" /> Pause
            </Button>
          ) : null}
          <Button
            ref={keepFocus}
            variant="outline"
            wrap
            onClick={(event) =>
              send(
                {
                  kind: 'resume',
                  runId: run.id,
                  gate: availability,
                  observedSeq: run.recovery.observedSeq,
                },
                event.detail,
                event.currentTarget,
              )
            }
            disabled={action.isPending || !resume.allowed}
            aria-describedby={`resume-reason-${run.id}`}
          >
            <Icon name="running" /> Resume
          </Button>
          {!isTerminal(run.status) ? (
            <Button
              ref={keepFocus}
              variant="destructive"
              wrap
              onClick={(event) =>
                send({ kind: 'cancel', runId: run.id, gate: availability }, 0, event.currentTarget)
              }
              disabled={action.isPending}
            >
              <Icon name="cancelled" /> Cancel run
            </Button>
          ) : null}
          <Button
            ref={replayTrigger}
            variant="outline"
            wrap
            onClick={() => {
              if (!availability.open()) return;
              action.reset();
              setRequested(undefined);
              expiry.clear();
              setReviewOccurrence(createNoticeOccurrence());
              setReviewSent(false);
              setReplaySeq(run.recovery.observedSeq);
              setConsent(false);
              setNodeId(
                replay.find((node) => node.action.allowed)?.nodeId ?? replay[0]?.nodeId ?? '',
              );
              setReview(availability);
            }}
            disabled={action.isPending}
          >
            Replay...
          </Button>
        </div>
      ) : null}
      {!unavailable || parentLink ? (
        <p id={`resume-reason-${run.id}`} className="text-sm wrap-anywhere text-muted">
          {unavailable
            ? null
            : resume.allowed
              ? `Resume continues run ${run.id}.`
              : `Resume unavailable: ${resume.message}`}
          {parentLink ? <> {parentLink}</> : null}
        </p>
      ) : null}
      {/* A stable, non-live return target survives optional prose, an unsettled command and
          the commands hidden while the run is last observed. Without guidance it is hidden,
          so focus goes to the anchor instead while there is one (#620). */}
      <p
        ref={statusRef}
        data-run-command-feedback=""
        tabIndex={-1}
        className={guidance ? FEEDBACK_LINE : `${FEEDBACK_LINE} sr-only focus:not-sr-only`}
      >
        {guidance ?? 'Run command feedback'}
      </p>
      {notice !== undefined && noticeOccurrence !== undefined ? (
        <Notice
          kind="warning"
          occurrence={noticeOccurrence}
          aria-label="Run command notice"
          onClose={() =>
            focusAfterCommandNotice(
              controlNoticeRef.current,
              triggerRef.current && !triggerRef.current.disabled
                ? triggerRef.current
                : returnRef.current(),
            )
          }
        >
          <span ref={controlNoticeRef}>{notice}</span>
        </Notice>
      ) : null}
      {failure !== undefined && failureOccurrence !== undefined && !open ? (
        <Notice
          kind={notSent || uncertain ? 'warning' : 'error'}
          occurrence={failureOccurrence}
          aria-label="Run command failure"
          onClose={() =>
            focusAfterCommandNotice(
              pageFailureRef.current,
              triggerRef.current && !triggerRef.current.disabled
                ? triggerRef.current
                : returnRef.current(),
            )
          }
        >
          <span ref={pageFailureRef}>{failure}</span>
        </Notice>
      ) : null}
      {/* A review the loss closes returns focus to the controls' visible return target, since
          its opener, Replay..., is hidden then (#620). A review closed by an API-key change
          returns to its trigger while that can take focus, otherwise to that same target; one
          closed in any other way keeps the dialog's own return. */}
      <Dialog
        open={open}
        title="Replay as a new run"
        returnFocus={() =>
          unavailable
            ? returnRef.current()
            : expiredReviewFocus(expiry.expired, triggerRef.current, returnRef.current())
        }
        onClose={() => {
          if (!action.isPending) setReview(undefined);
        }}
        footer={
          <>
            <Button
              wrap
              disabled={
                action.isPending ||
                unavailable ||
                !(selected?.action.allowed || (needsConsent && consent))
              }
              onClick={(event) => {
                if (!review) return;
                send(
                  {
                    kind: 'replay',
                    runId: run.id,
                    gate: review,
                    nodeId,
                    observedSeq: replaySeq,
                    consent,
                  },
                  event.detail,
                );
              }}
            >
              Create replay run
            </Button>
            <Button
              ref={cancelRef}
              variant="outline"
              wrap
              disabled={action.isPending}
              onClick={() => setReview(undefined)}
            >
              Cancel
            </Button>
          </>
        }
      >
        <p className="wrap-anywhere">
          Source run {run.id}. The fork starts from recorded state before the selected node.
        </p>
        <ReplayConsequences effects={selected?.effects ?? []} />
        <label htmlFor={`replay-node-${run.id}`}>Replay from node</label>
        <Select
          id={`replay-node-${run.id}`}
          value={nodeId}
          onChange={(event) => {
            setNodeId(event.target.value);
            setConsent(false);
          }}
          aria-describedby={`replay-reason-${run.id}`}
        >
          {replay.map((node) => (
            <option key={node.nodeId} value={node.nodeId}>
              {node.label} ({node.nodeId})
            </option>
          ))}
        </Select>
        <p id={`replay-reason-${run.id}`} aria-live="polite">
          {selected
            ? selected.action.allowed
              ? 'Replay is available at this node.'
              : selected.action.message
            : run.recovery.replayDefault.allowed
              ? 'No replay node selected.'
              : run.recovery.replayDefault.message}
        </p>
        {needsConsent ? (
          <label>
            <Checkbox checked={consent} onChange={(event) => setConsent(event.target.checked)} />I
            explicitly allow the current uncertain script to run again; its effect may already have
            happened.
          </label>
        ) : null}
        {selected && !selected.action.allowed && selected.action.replayRunId ? (
          <Link to={`/runs/${selected.action.replayRunId}`} className="wrap-anywhere">
            Open existing replay {selected.action.replayRunId}
          </Link>
        ) : null}
        {failure !== undefined && failureOccurrence !== undefined && open ? (
          <>
            <Notice
              kind={notSent || uncertain ? 'warning' : 'error'}
              occurrence={failureOccurrence}
              aria-label="Run command failure"
              onClose={() => focusAfterCommandNotice(modalFailureRef.current, cancelRef.current)}
            >
              <span ref={modalFailureRef}>{failure}</span>
            </Notice>
            {failureRecovery ? <p className="text-sm text-muted">{failureRecovery}</p> : null}
          </>
        ) : null}
      </Dialog>
    </div>
  );
}
