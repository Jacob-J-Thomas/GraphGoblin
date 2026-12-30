import type { RunRecord, WaitSpec } from '@graphgoblin/contracts';
import type { LoopDefinition } from '@graphgoblin/contracts';
import { nodeName } from '../projections.js';
import { runs } from '@graphgoblin/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState, type RefObject } from 'react';
import { useApi } from '../../api/context.js';
import { CredentialChangedError } from '../../api/credential-dispatch.js';
import { keys } from '../../api/queries.js';
import {
  BoundedValue,
  Card,
  createNoticeOccurrence,
  Notice,
  type NoticeOccurrence,
} from '../../components/ui/index.js';
import { KindChip } from '../../editor/KindChip.js';
import { JsonSchemaForm } from '../../forms/JsonSchemaForm.js';
import { errorMessage, formatDateTime } from '../../lib/utils.js';
import {
  crossed,
  handOffFocus,
  notSentByKey,
  OPEN_GATE,
  refusedByKey,
  refusedKey,
  requestedBeforeKey,
  sameCredential,
  sendWrite,
  type WriteGate,
} from './RunControls.js';

type Answer = {
  runId: string;
  waitId: string;
  value: unknown;
  target: { kind: 'input' } | { kind: 'signal'; name: string };
  gate: WriteGate;
};

const answerName = (answer: Answer) =>
  answer.target.kind === 'signal' ? 'Send signal' : 'Submit input';

/**
 * The notices one submission's outcome is shown in (#626), created when it is chosen. A refetch, a
 * gate change or the run moving on keeps them: a closed outcome stays closed, and a shown one is
 * neither announced again nor given its time again. The next submission gets new ones, so the same
 * words show again. Closing only removes the words; nothing is sent, reset or invoked.
 */
type Outcome = { answer: Answer; requested: NoticeOccurrence; failure: NoticeOccurrence };

/**
 * Why a waiting run is parked and what is expected next (#885). Only what the wait records is
 * named: an absent time, signal name or child ID is left out, never guessed. `until` is a wake
 * time only for timers and heartbeats; other kinds can repeat their timeout there, so theirs is
 * ignored. A timeout is its own sentence, even when it equals the wake time.
 */
function describeWait(waiting: WaitSpec | undefined): string {
  if (!waiting) return 'Wait details are unavailable. Check the timeline for updates.';
  const reason = waitReason(waiting);
  return waiting.timeoutAt
    ? `${reason} This wait may time out at ${formatDateTime(waiting.timeoutAt)}.`
    : reason;
}

/** What the run waits for and what happens once it comes, for each kind of wait. */
function waitReason(waiting: WaitSpec): string {
  switch (waiting.kind) {
    case 'input':
      return 'Waiting for input. When the form below is available, submit your answer to continue.';
    case 'signal':
      return waiting.signalName
        ? `Waiting for a matching "${waiting.signalName}" signal. The run continues when it arrives.`
        : 'Waiting for a matching signal. The run continues when it arrives.';
    case 'timer':
      return waiting.until
        ? `Waiting for timer. It is set for ${formatDateTime(waiting.until)}. The run continues automatically when it fires.`
        : 'Waiting for timer. The run continues automatically when it fires.';
    case 'heartbeat':
      return waiting.until
        ? `Waiting for the next heartbeat at ${formatDateTime(waiting.until)}. The loop will check again automatically.`
        : 'Waiting for the next heartbeat. The loop will check again automatically.';
    case 'child':
      return waiting.childRunId
        ? `Waiting for child run ${waiting.childRunId} to finish. The parent will then handle its outcome.`
        : 'Waiting for a child run to finish. The parent will then handle its outcome.';
  }
}

/**
 * The run header's explanation of a waiting run (#885), on a line of its own in the header's
 * wrapping row: lasting context, never a notice timed or closed away (#626). The header alone
 * gives it; the panel below keeps only the forms that answer a wait.
 */
export function WaitDescription({ waiting }: { waiting: WaitSpec | undefined }) {
  return <p className="min-w-0 basis-full text-sm wrap-anywhere">{describeWait(waiting)}</p>;
}

/** The run waits on input or a signal: a form for it, generated from the wait node's schema. */
export function WaitPanel({
  run,
  definition,
  availability = OPEN_GATE,
  focusAnchor,
}: {
  run: RunRecord;
  definition?: LoopDefinition | undefined;
  availability?: WriteGate;
  /**
   * A stable, non-interactive element of the view (the inspector's run heading). An accepted
   * answer's own focused field or Submit hands its focus here before Submit disables and the
   * answered form goes (#269). Without one, focus is left where it is.
   */
  focusAnchor?: RefObject<HTMLElement | null> | undefined;
}) {
  const client = useApi();
  const queryClient = useQueryClient();
  const waiting = run.waiting;
  // An answer that settled under a later accepted credential than it was sent under (#562).
  const [requested, setRequested] = useState<Answer>();
  // Where each submission's outcome is shown, set as it is chosen (#626).
  const [outcome, setOutcome] = useState<Outcome>();
  // The open form's column: only focus inside its form is handed on when an answer is accepted.
  const columnRef = useRef<HTMLDivElement>(null);
  const respond = useMutation({
    // A refetch may replace mutation callbacks while onMutate is pending. Keep the
    // submitted snapshot in variables so answer A can never acquire wait B's identity, and
    // check its gate again right before sending: an outage meanwhile sends nothing (#416), and
    // neither does another accepted API key (#562).
    mutationFn: ({ runId, waitId, value, target, gate }: Answer) =>
      sendWrite(client, gate, async (client) => {
        if (target.kind === 'signal') {
          await runs.signal(client, runId, target.name, waitId, value as never);
        } else {
          await runs.provideInput(client, runId, waitId, (value ?? null) as never);
        }
      }),
    onSuccess: (_result, answer) => {
      void queryClient.invalidateQueries({ queryKey: keys.run(answer.runId) });
      if (crossed(answer.gate)) setRequested(answer);
    },
    onError: (error, answer) => {
      // One the API refused for its own key has that known outcome, reported as refused (#649).
      if (!(error instanceof CredentialChangedError) && !refusedKey(error) && crossed(answer.gate))
        setRequested(answer);
    },
  });
  const answer = respond.variables;
  // This submission's own notices: a refetch never hands them to another answer.
  const shown = answer !== undefined && outcome?.answer === answer ? outcome : undefined;
  // Crossed-key outcomes stay private. The optional report shares the answer's occurrence, but
  // the uncertainty and recovery guidance are lasting non-live context, present before and after
  // that report closes or expires. Neither closing nor moving branches changes the answer.
  const notice =
    shown && requested === shown.answer && !respond.isPending ? (
      <div className="grid min-w-0 gap-2">
        <p className="min-w-0 text-sm wrap-anywhere text-muted">
          {answerName(shown.answer)} outcome is not shown under the current API key. Check Runs
          before trying again.
        </p>
        <Notice
          kind="report"
          tone="info"
          occurrence={shown.requested}
          aria-label={`${answerName(shown.answer)} requested`}
        >
          {requestedBeforeKey(answerName(shown.answer))}
        </Notice>
      </div>
    ) : null;
  const failure =
    answer && respond.isError
      ? respond.error instanceof CredentialChangedError
        ? notSentByKey(answerName(answer))
        : refusedKey(respond.error) && !sameCredential(answer.gate, availability)
          ? refusedByKey(answerName(answer))
          : requested !== answer && sameCredential(answer.gate, availability)
            ? errorMessage(respond.error)
            : undefined
      : undefined;
  // The answer is reported even once the run has moved on from the wait it answered. The run
  // header explains every wait (#885); a timer, heartbeat or child wait has nothing to answer here.
  if (run.status !== 'waiting' || !waiting) return notice;
  if (waiting.kind !== 'input' && waiting.kind !== 'signal') return notice;
  return (
    <Card
      title={
        <>
          <KindChip kind="wait" size="sm" />
          {/* The form names its signal, even with the header updating or out of view (#885). */}
          {waiting.kind === 'input'
            ? 'Input requested'
            : waiting.signalName
              ? `Waiting for signal "${waiting.signalName}"`
              : 'Signal payload'}
        </>
      }
    >
      {/* One column that shrinks with the card, whose text breaks anywhere when a word cannot
          fit: the prompt, the form and its labels stay inside the card at 320 px with 200%
          text (#563). */}
      <div ref={columnRef} className="grid grid-cols-[minmax(0,1fr)] gap-5 wrap-anywhere">
        <p className="min-w-0 text-sm wrap-anywhere text-muted">
          At {nodeName(definition, waiting.nodeId)}
        </p>
        {waiting.prompt ? (
          <BoundedValue
            value={waiting.prompt}
            text
            tone="heading"
            label="Prompt"
            labelled
            className="-mx-3"
          />
        ) : null}
        <JsonSchemaForm
          // One form per wait: the next wait (even at the same node) starts empty, while a refetch
          // of the same wait keeps what was typed. `waitId` is the observed park identity.
          key={JSON.stringify([
            waiting.nodeId,
            waiting.kind,
            waiting.waitId,
            waiting.signalName ?? null,
            waiting.inputSchema ?? null,
          ])}
          schema={waiting.kind === 'input' ? waiting.inputSchema : undefined}
          submitLabel={waiting.kind === 'input' ? 'Submit input' : 'Send signal'}
          // The draft stays editable during an outage; only sending waits for a fresh read.
          busy={respond.isPending || availability.blocked !== undefined}
          onSubmit={(value) => {
            // Keyboard submission reaches here even while the button is disabled.
            if (!availability.open()) return;
            const chosen: Answer = {
              runId: run.id,
              waitId: waiting.waitId,
              value,
              target:
                waiting.kind === 'signal'
                  ? { kind: 'signal', name: waiting.signalName ?? '' }
                  : { kind: 'input' },
              gate: availability,
            };
            // A new explicit submission is a new outcome, even when its words repeat (#626).
            setOutcome({
              answer: chosen,
              requested: createNoticeOccurrence(),
              failure: createNoticeOccurrence(),
            });
            // Its own focused field or Submit hands focus to the run heading before Submit
            // disables and the answered form goes (#269). Blocked and invalid submissions never
            // get here; focus anywhere else is the reader's own, and no response moves it.
            const active = document.activeElement;
            if (
              active instanceof HTMLElement &&
              columnRef.current?.contains(active.closest('form'))
            )
              handOffFocus(active, focusAnchor?.current ?? null);
            respond.mutate(chosen);
          }}
        />
        {shown && failure !== undefined ? (
          <Notice
            kind="error"
            occurrence={shown.failure}
            aria-label={`${answerName(shown.answer)} failed`}
          >
            {failure}
          </Notice>
        ) : null}
        {notice}
      </div>
    </Card>
  );
}
