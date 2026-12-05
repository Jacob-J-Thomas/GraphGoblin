import { GraphGoblinApiError, unwrap, type ResponseBody } from '@graphgoblin/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import { useApi } from '../api/context.js';
import {
  Button,
  createNoticeOccurrence,
  Dialog,
  Notice,
  type NoticeOccurrence,
} from '../components/ui/index.js';
import { focusFallback } from '../lib/focus.js';

type ShutdownState = ResponseBody<'/system/shutdown', 'get'>;
function checkedSnapshot(snapshot: ShutdownState): ShutdownState {
  if (typeof snapshot.controlToken !== 'string' || snapshot.controlToken === '')
    throw new Error('Gateway shutdown response is missing its control token.');
  if (!Object.hasOwn(PHASE_TITLE, snapshot.phase))
    throw new Error('Gateway shutdown response has an invalid phase.');
  return snapshot;
}

const KEY = ['gateway-shutdown'] as const;
const PHASE_TITLE: Record<ShutdownState['phase'], string> = {
  running: 'Gateway is running',
  draining: 'Gateway is draining',
  'awaiting-choice': 'Gateway is draining',
  forcing: 'Gateway is force stopping',
  'drain-failed': 'Gateway drain failed',
  'force-failed': 'Force stop failed',
  exiting: 'Gateway is exiting after failed cleanup',
  ready: 'Gateway is stopping',
  stopped: 'Gateway stopped',
};
const TERMINAL = new Set<ShutdownState['phase']>(['ready', 'stopped', 'exiting']);

/** A closing listener can answer a final keep-alive GET before transport closure. */
class ClosingShutdownRead extends GraphGoblinApiError {
  followUpAvailable = true;

  constructor(response: Response) {
    super(
      { status: response.status, code: 'HTTP_503', detail: response.statusText },
      { serverSent: false },
    );
  }
}

function fastifyClosingResponse(response: Response, body: unknown): boolean {
  if (response.status !== 503 || !body || typeof body !== 'object' || Array.isArray(body))
    return false;
  const value = body as Record<string, unknown>;
  return (
    Object.keys(value).length === 3 &&
    value['statusCode'] === 503 &&
    value['error'] === 'Service Unavailable' &&
    value['message'] === 'Service Unavailable'
  );
}

/** Names are optional decoration: restricted/unavailable run reads must never hide the choice. */
function RunLink({ id }: { id: string }) {
  const client = useApi();
  const name = useQuery({
    queryKey: ['shutdown-run-name', id],
    queryFn: async ({ signal }) => {
      const run = unwrap(await client.GET('/runs/{id}', { params: { path: { id } }, signal }));
      return run.pinned.name;
    },
    retry: false,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  return (
    <Link className="text-link underline wrap-anywhere" to={`/runs/${id}`}>
      {name.data ? `${name.data} — ${id}` : id}
    </Link>
  );
}

function Work({ ids }: { ids: string[] }) {
  return ids.length ? (
    <ul className="max-h-40 list-disc overflow-auto pl-5">
      {ids.map((id) => (
        <li key={id}>
          <RunLink id={id} />
        </li>
      ))}
    </ul>
  ) : (
    <p>No active run identities reported. Cleanup may still be finishing.</p>
  );
}

/** A phase/incarnation token change unmounts this confirmation and requires a new choice. */
function ShutdownChoices({
  state,
  choose,
  fallbackFocusId,
  occurrence,
}: {
  state: ShutdownState;
  choose: (choice: 'wait' | 'force', token: string) => void;
  /** Takes focus when the confirmation closes because this whole choice set was replaced. */
  fallbackFocusId: string;
  occurrence: NoticeOccurrence;
}) {
  const [confirm, setConfirm] = useState(false);
  const openerRef = useRef<HTMLButtonElement>(null);
  const restoreOpenerRef = useRef(false);
  const canForce = state.choices.includes('force');
  const canWait = state.choices.includes('wait');
  const failedForce = state.phase === 'force-failed';
  const ids = state.activeRunIds;
  const submittedRef = useRef(false);
  const closeConfirmation = () => {
    restoreOpenerRef.current = true;
    setConfirm(false);
  };
  const send = (choice: 'wait' | 'force') => {
    // A sent choice unmounts these controls while it is pending: focus the durable heading.
    submittedRef.current = true;
    setConfirm(false);
    choose(choice, state.controlToken);
    if (choice === 'wait') document.getElementById(fallbackFocusId)?.focus();
  };
  return (
    <>
      <Notice
        kind="decision"
        tone={failedForce ? 'bad' : 'warn'}
        title="Shutdown choice"
        occurrence={occurrence}
        actions={
          <>
            {canWait ? (
              <Button size="sm" onClick={() => send('wait')}>
                Keep waiting
              </Button>
            ) : null}
            {canForce ? (
              <Button
                size="sm"
                variant="destructive"
                ref={(node) => {
                  openerRef.current = node;
                  if (!node || confirm || !restoreOpenerRef.current) return;
                  restoreOpenerRef.current = false;
                  // The shared notice removes its background presentation while a modal is
                  // open. Its replacement opener can arrive after Dialog has returned focus.
                  const active = document.activeElement;
                  if (
                    active === document.body ||
                    active === document.getElementById(fallbackFocusId) ||
                    active === node
                  )
                    node.focus();
                }}
                onClick={() => setConfirm(true)}
              >
                {failedForce ? 'Force exit' : 'Force stop'}
              </Button>
            ) : null}
          </>
        }
      >
        {failedForce
          ? 'Cleanup is unconfirmed. Force exit requires another confirmation.'
          : 'Keep waiting, or review the active work before confirming a force stop.'}
      </Notice>
      {/* Keep the real confirmation outside the background notice's removable presentation. */}
      {confirm && canForce ? (
        <Dialog
          open
          onClose={closeConfirmation}
          // A replacement opener is focused when its presentation returns. A sent choice or
          // changed token instead keeps focus on the durable heading.
          returnFocus={() =>
            (!submittedRef.current && openerRef.current) || document.getElementById(fallbackFocusId)
          }
          title={failedForce ? 'Force exit after failed cleanup?' : 'Force stop active work?'}
          footer={
            <>
              <Button variant="outline" onClick={closeConfirmation}>
                Go back
              </Button>
              <Button variant="destructive" onClick={() => send('force')}>
                {failedForce ? 'Confirm force exit' : 'Confirm force stop'}
              </Button>
            </>
          }
        >
          <p>
            {failedForce
              ? 'Exit without confirmed cleanup. The lock stays for next-start reclamation; native processes may still need inspection.'
              : 'Interrupt the active executors and queued family work listed below, including required children. Already saved waits and paused runs stay saved.'}
          </p>
          <Work ids={ids} />
          <p>
            External effects may be uncertain. Interrupted work does not automatically resume;
            inspect the run evidence before an explicit replay. Work may finish or a required child
            may start while you decide.
          </p>
        </Dialog>
      ) : null}
    </>
  );
}

/** Optional prose; the last observation, work and recovery instructions live outside it. */
function ShutdownPhaseNotice({
  state,
  occurrence,
}: {
  state: ShutdownState;
  occurrence: NoticeOccurrence;
}) {
  if (state.phase === 'stopped')
    return (
      <Notice kind="report" tone="good" title="Gateway confirmed stopped" occurrence={occurrence} />
    );
  if (state.phase === 'drain-failed')
    return (
      <Notice kind="error" title="Shutdown cleanup needs inspection" occurrence={occurrence}>
        The listener, store and lock remain held. Inspect gateway logs before another action.
      </Notice>
    );
  return (
    <Notice
      kind="warning"
      title={
        state.phase === 'exiting' ? 'Exiting without confirmed cleanup' : 'Shutdown in progress'
      }
      occurrence={occurrence}
    >
      {PHASE_TITLE[state.phase]}.
    </Notice>
  );
}

type ShutdownMessage = {
  kind: 'report' | 'error';
  title: string;
  text: string;
  recovery?: string;
  occurrence: NoticeOccurrence;
};

/** Observation never sends a shutdown action, including on unmount, reload or navigation. */
export function ShutdownNotice() {
  const client = useApi();
  const cache = useQueryClient();
  const [message, setMessage] = useState<ShutdownMessage>();
  const headingId = useId();
  const action = useMutation({
    retry: false,
    mutationFn: async ({ choice, token }: { choice: 'wait' | 'force'; token: string }) => {
      await cache.cancelQueries({ queryKey: KEY });
      const result = await client.POST('/system/shutdown', {
        body: { action: choice },
        params: { header: { 'x-graphgoblin-shutdown-token': token } },
      });
      if (result.response.status === 409 && result.error)
        return { state: checkedSnapshot(result.error), conflict: true };
      return { state: checkedSnapshot(unwrap(result)), conflict: false };
    },
    onSuccess: ({ state, conflict }) => {
      cache.setQueryData(KEY, state);
      setMessage(
        conflict
          ? {
              kind: 'report',
              title: 'Shutdown state changed',
              text: 'Shutdown changed in another tab or control. Showing the current gateway state.',
              occurrence: createNoticeOccurrence(),
            }
          : undefined,
      );
    },
    onError: (error) => {
      const refused =
        error instanceof GraphGoblinApiError && (error.status === 401 || error.status === 403);
      setMessage({
        kind: 'error',
        title: refused ? 'Shutdown action refused' : 'Shutdown outcome unknown',
        text: refused
          ? 'The shutdown action was refused. Actions require system:write permission.'
          : 'The action outcome is unknown. It will not be retried automatically. Check gateway state before trying again.',
        recovery: refused
          ? 'Last shutdown action: refused. Acting on shutdown requires system:write permission.'
          : 'Last shutdown action: outcome unknown. Check gateway state before trying again; no action is retried automatically.',
        occurrence: createNoticeOccurrence(),
      });
      void cache.invalidateQueries({ queryKey: KEY });
    },
  });
  const status = useQuery({
    queryKey: KEY,
    queryFn: async ({ signal }) => {
      const previous = cache.getQueryState<ShutdownState>(KEY);
      // The allowance lives on the cached error, so remounts cannot replenish it. Consume
      // before sending the observation; another 503 or any intervening error must stop.
      if (previous?.error instanceof ClosingShutdownRead) previous.error.followUpAvailable = false;
      const result = await client.GET('/system/shutdown', { signal, cache: 'no-store' });
      if (
        previous?.error === null &&
        previous.data &&
        Object.hasOwn(PHASE_TITLE, previous.data.phase) &&
        previous.data.phase !== 'running' &&
        previous.data.controlToken &&
        fastifyClosingResponse(result.response, result.error)
      )
        throw new ClosingShutdownRead(result.response);
      return checkedSnapshot(unwrap(result));
    },
    enabled: !action.isPending,
    retry: false,
    staleTime: 1000,
    // A running gateway is checked every ten seconds, a shutting-down one every two, so
    // ready/exiting still observe HTTP closure. Only the exact closing-listener 503 after a
    // validated non-running snapshot permits one more GET at the same two-second cadence;
    // an observed stop ends polling, and no later error or closing 503 resumes it.
    // Other failures stop polling: an explicit check or reachability recovery reads again.
    // No action is ever retried, and a 503 is never reported as confirmed closure.
    refetchInterval: (query) =>
      query.state.data?.phase !== 'stopped' &&
      query.state.error instanceof ClosingShutdownRead &&
      query.state.error.followUpAvailable
        ? 2000
        : query.state.error || query.state.data?.phase === 'stopped'
          ? false
          : query.state.data?.phase === 'running'
            ? 10_000
            : 2000,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const state = status.data;
  // This observer lives in the app layout, outside route remounts. A validated phase entry
  // (including its incarnation token) or a new failed read owns the occurrence, not its prose
  // or its Notice presentation. Polls of that same entry do not reopen dismissed prose.
  const [observation, setObservation] = useState(() => ({
    token: state?.controlToken,
    phase: state?.phase,
    error: status.error,
    occurrence: createNoticeOccurrence(),
  }));
  if (
    observation.token !== state?.controlToken ||
    observation.phase !== state?.phase ||
    observation.error !== status.error
  )
    setObservation({
      token: state?.controlToken,
      phase: state?.phase,
      error: status.error,
      occurrence: createNoticeOccurrence(),
    });
  const networkFailure = status.error instanceof GraphGoblinApiError && status.error.status === 0;
  // A key without system:read cannot observe shutdown; that is not a shutdown to report.
  const forbidden =
    status.error instanceof GraphGoblinApiError &&
    (status.error.status === 401 || status.error.status === 403);
  const hidden = (!state || state.phase === 'running') && (!status.error || forbidden) && !message;
  // The notice leaving the page (the gateway is running again) drops focus held inside it;
  // give it to the page's heading rather than leaving it on BODY. Only focus the notice held
  // moves: the last element to take focus must have been inside it (its dialog included).
  const sectionRef = useRef<HTMLElement>(null);
  const heldFocusRef = useRef(false);
  useEffect(() => {
    const track = (event: FocusEvent) => {
      heldFocusRef.current =
        event.target instanceof Node && (sectionRef.current?.contains(event.target) ?? false);
    };
    document.addEventListener('focusin', track);
    return () => document.removeEventListener('focusin', track);
  }, []);
  useEffect(() => {
    if (!hidden) return;
    if (heldFocusRef.current && document.activeElement === document.body)
      focusFallback(document.querySelector('main h1') ?? document.querySelector('h1'));
    heldFocusRef.current = false;
  }, [hidden]);
  if (hidden) return null;
  const closing = state !== undefined && networkFailure;
  const terminal = state !== undefined && TERMINAL.has(state.phase);
  const available = !status.error && !terminal && !action.isPending;
  const failedForce = state?.phase === 'force-failed';
  const ids = state?.activeRunIds ?? [];
  const unconfirmed = state?.unconfirmedRunIds ?? [];
  // A confirmed stop and a connection lost after a snapshot share one final heading, whichever
  // read ended observation; the notices and detail below keep the two outcomes distinct.
  const ended = closing || (!status.error && state?.phase === 'stopped');
  const title = ended
    ? 'Gateway stopped or disconnected'
    : status.error
      ? 'Cannot read gateway shutdown state'
      : state
        ? PHASE_TITLE[state.phase]
        : 'Gateway shutdown state unavailable';
  const send = (choice: 'wait' | 'force', token: string) => {
    setMessage(undefined);
    action.mutate({ choice, token });
  };
  return (
    <section
      ref={sectionRef}
      aria-label="Gateway shutdown"
      className="grid gap-2 border-b border-default bg-surface-sunken px-6 py-3 text-sm wrap-anywhere"
    >
      <h2 id={headingId} tabIndex={-1} className="font-semibold text-heading">
        {title}
      </h2>
      {state && available && state.choices.length > 0 ? (
        <ShutdownChoices
          key={state.controlToken}
          state={state}
          choose={send}
          fallbackFocusId={headingId}
          occurrence={observation.occurrence}
        />
      ) : status.error ? (
        <Notice
          kind={closing ? 'warning' : 'error'}
          title={closing ? 'Shutdown connection closed' : 'Shutdown status unavailable'}
          occurrence={observation.occurrence}
        >
          {closing
            ? 'The gateway may have stopped or disconnected. Check gateway state before another action.'
            : 'The current state cannot be verified. Check the connection and system:read permission.'}
        </Notice>
      ) : state && state.phase !== 'running' && state.choices.length === 0 ? (
        <ShutdownPhaseNotice state={state} occurrence={observation.occurrence} />
      ) : null}
      {state && status.error ? (
        <p>
          Last observed state: {PHASE_TITLE[state.phase]}. The current gateway state cannot be
          verified.
        </p>
      ) : null}
      {closing || terminal ? (
        <p>
          {closing
            ? 'The shutdown connection closed; the gateway may have stopped. Check its process if the disconnect was unexpected.'
            : state?.phase === 'stopped'
              ? 'The gateway confirmed that it stopped. This page keeps the last observed state.'
              : 'HTTP is closing. This page keeps the last observed state.'}
        </p>
      ) : null}
      {state && state.phase !== 'running' && !terminal ? (
        <>
          <p>
            Independent starts are refused. Active work is finishing; queued independent work
            remains recoverable after restart. Durable waits and paused runs remain saved.
          </p>
          {state.phase === 'awaiting-choice' ? (
            <p>
              The gateway grace period elapsed. Keep waiting without a hidden kill timer, or
              deliberately interrupt the active work.
            </p>
          ) : state.phase === 'forcing' ? (
            <p>
              Interrupting active work and checking cleanup before releasing the store. External
              effects may be uncertain.
            </p>
          ) : null}
          {state.phase === 'draining' ? (
            <p>
              Waiting never starts a browser countdown. Any further choice comes from the gateway.
            </p>
          ) : null}
          {state.error ? <p>{state.error}</p> : null}
          {failedForce ? (
            <p>
              A further force exits with failure without confirmed cleanup. The store lock stays for
              reclamation on the next start. Inspect logs and native processes first.
            </p>
          ) : null}
          {state.phase === 'drain-failed' ? (
            <p>
              The listener, store and lock remain held. Inspect gateway logs; no further choice is
              available.
            </p>
          ) : null}
        </>
      ) : null}
      {state && state.phase !== 'running' ? (
        <div className="grid gap-2">
          {terminal && state.error ? <p>{state.error}</p> : null}
          <p>Last observed work:</p>
          <Work ids={ids} />
          {unconfirmed.length ? (
            <div>
              <p>Unconfirmed termination evidence (may be from an earlier stop):</p>
              <Work ids={unconfirmed} />
            </div>
          ) : null}
        </div>
      ) : null}
      {status.error && !closing ? (
        <p>Shutdown status is unavailable. Check the connection and system:read permission.</p>
      ) : null}
      <p>No shutdown action will be retried automatically.</p>
      {message ? (
        <>
          {message.kind === 'report' ? (
            <Notice kind="report" tone="info" title={message.title} occurrence={message.occurrence}>
              {message.text}
            </Notice>
          ) : (
            <Notice kind="error" title={message.title} occurrence={message.occurrence}>
              {message.text}
            </Notice>
          )}
          {message.recovery ? <p>{message.recovery}</p> : null}
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {status.error ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setMessage(undefined);
              void status.refetch();
            }}
          >
            Check gateway state
          </Button>
        ) : null}
      </div>
    </section>
  );
}
