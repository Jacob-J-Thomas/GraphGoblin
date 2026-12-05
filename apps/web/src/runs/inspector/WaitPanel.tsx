import type { RunRecord } from '@graphgoblin/contracts';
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
  // The answer is reported even once the run has moved on from the wait it answered.
  if (run.status !== 'waiting' || !waiting) return notice;
  if (waiting.kind !== 'input' && waiting.kind !== 'signal') {
    // The run's current wait: lasting context, never an outcome timed or closed away (#626).
    return (
      <>
        <Card>
          <p className="min-w-0 text-sm wrap-anywhere">
            Waiting for {waiting.kind}
            {waiting.until ? ` until ${formatDateTime(waiting.until)}` : ''} at{' '}
            <code className="wrap-anywhere">{nodeName(definition, waiting.nodeId)}</code>.
          </p>
        </Card>
        {notice}
      </>
    );
  }
  return (
    <Card
      title={
        <>
          <KindChip kind="wait" size="sm" />
          {waiting.kind === 'input'
            ? 'Input requested'
            : `Waiting for signal "${waiting.signalName ?? ''}"`}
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
