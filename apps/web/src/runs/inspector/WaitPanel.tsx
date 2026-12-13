import type { RunRecord } from '@graphgoblin/contracts';
import type { LoopDefinition } from '@graphgoblin/contracts';
import { nodeName } from '../projections.js';
import { runs } from '@graphgoblin/api-client';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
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
}: {
  run: RunRecord;
  definition?: LoopDefinition | undefined;
  availability?: WriteGate;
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
  const answerRef = useRef<HTMLParagraphElement>(null);
  // Preserve local scroll space while focus outlives a completed form and its prompt.
  const [answerHeight, setAnswerHeight] = useState<number>();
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
  const activeWait = run.status === 'waiting' ? waiting : undefined;
  const formWait =
    activeWait?.kind === 'input' || activeWait?.kind === 'signal' ? activeWait : undefined;
  // Keep the destination's card, column and response group in place after the form goes.
  const showAnswer = formWait !== undefined || outcome !== undefined;
  return (
    <>
      {showAnswer ? (
        <Card
          title={
            formWait ? (
              <>
                <KindChip kind="wait" size="sm" />
                {formWait.kind === 'input'
                  ? 'Input requested'
                  : `Waiting for signal "${formWait.signalName ?? ''}"`}
              </>
            ) : undefined
          }
        >
          {/* One column that shrinks with the card, whose text breaks anywhere when a word
              cannot fit: the prompt, the form and its labels stay inside the card at 320 px
              with 200% text (#563). */}
          <div ref={columnRef} className="grid grid-cols-[minmax(0,1fr)] gap-5 wrap-anywhere">
            {formWait ? (
              <>
                <p className="min-w-0 text-sm wrap-anywhere text-muted">
                  At {nodeName(definition, formWait.nodeId)}
                </p>
                {formWait.prompt ? (
                  <BoundedValue
                    value={formWait.prompt}
                    text
                    tone="heading"
                    label="Prompt"
                    labelled
                    className="-mx-3"
                  />
                ) : null}
              </>
            ) : null}
            <div
              className="flex min-w-0 flex-col gap-2"
              style={{ minHeight: formWait ? undefined : answerHeight }}
            >
              {/* Focus pins this non-actionable destination inside a long form's response group.
                  On success, keep the whole card's space until focus leaves: removing its header,
                  prompt and form must not clip the destination or clamp the reader's scroll. */}
              <p
                ref={answerRef}
                tabIndex={-1}
                onFocus={(event) => {
                  setAnswerHeight(
                    event.currentTarget.closest('section')?.getBoundingClientRect().height,
                  );
                }}
                onBlur={() => setAnswerHeight(undefined)}
                className="min-w-0 self-start text-sm wrap-anywhere text-muted focus:sticky focus:top-4 focus:z-10 focus:bg-surface-raised focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              >
                Wait answer
              </p>
              {formWait ? (
                <JsonSchemaForm
                  // One form per wait: the next wait (even at the same node) starts empty, while a
                  // refetch of the same wait keeps what was typed. `waitId` is the park identity.
                  key={JSON.stringify([
                    formWait.nodeId,
                    formWait.kind,
                    formWait.waitId,
                    formWait.signalName ?? null,
                    formWait.inputSchema ?? null,
                  ])}
                  schema={formWait.kind === 'input' ? formWait.inputSchema : undefined}
                  submitLabel={formWait.kind === 'input' ? 'Submit input' : 'Send signal'}
                  // The draft stays editable during an outage; only sending waits for a fresh read.
                  busy={respond.isPending || availability.blocked !== undefined}
                  onSubmit={(value) => {
                    // Keyboard submission reaches here even while the button is disabled.
                    if (!availability.open()) return;
                    const chosen: Answer = {
                      runId: run.id,
                      waitId: formWait.waitId,
                      value,
                      target:
                        formWait.kind === 'signal'
                          ? { kind: 'signal', name: formWait.signalName ?? '' }
                          : { kind: 'input' },
                      gate: availability,
                    };
                    // A new explicit submission is a new outcome, even when its words repeat (#626).
                    setOutcome({
                      answer: chosen,
                      requested: createNoticeOccurrence(),
                      failure: createNoticeOccurrence(),
                    });
                    // Hand off only this form's focus, before Submit disables. Invalid and blocked
                    // submissions never get here; later responses never reclaim the reader's focus.
                    const active = document.activeElement;
                    if (
                      active instanceof HTMLElement &&
                      columnRef.current?.contains(active.closest('form'))
                    )
                      answerRef.current?.focus({ preventScroll: true });
                    respond.mutate(chosen);
                  }}
                />
              ) : null}
              {formWait && shown && failure !== undefined ? (
                <Notice
                  kind="error"
                  occurrence={shown.failure}
                  aria-label={`${answerName(shown.answer)} failed`}
                >
                  {failure}
                </Notice>
              ) : null}
            </div>
          </div>
        </Card>
      ) : null}
      {activeWait && !formWait ? (
        <Card>
          <p className="min-w-0 text-sm wrap-anywhere">
            Waiting for {activeWait.kind}
            {activeWait.until ? ` until ${formatDateTime(activeWait.until)}` : ''} at{' '}
            <code className="wrap-anywhere">{nodeName(definition, activeWait.nodeId)}</code>.
          </p>
        </Card>
      ) : null}
      {/* One outcome slot across form removal and other wait kinds keeps its notice lifetime. */}
      {notice}
    </>
  );
}
