import { WaitSpecSchema, type RunRecord, type WaitSpec } from '@graphgoblin/contracts';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeApi, problem, runRecord } from '../../__fixtures__/fake-api.js';
import { renderWith } from '../../__fixtures__/render.js';
import { Button, NoticeAnnouncer, REPORT_NOTICE_MS } from '../../components/ui/index.js';
import { currentCredential, useApiKeyStore } from '../../api/api-key.js';
import {
  NOT_SENT,
  notSentByKey,
  OPEN_GATE,
  requestedBeforeKey,
  type WriteGate,
} from './RunControls.js';
import { WaitPanel } from './WaitPanel.js';

const noteSchema = { type: 'object', properties: { note: { type: 'string' } } };

const waiting = (startedSeq: number, lastEventSeq = 5): RunRecord =>
  runRecord({
    id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    status: 'waiting',
    lastEventSeq,
    waiting: {
      waitId: String(startedSeq),
      nodeId: 'ask',
      kind: 'input',
      prompt: 'Why?',
      inputSchema: noteSchema,
      startedSeq,
    },
  });

// These are actual WaitKindSchema members and WaitSpec fields, validated in each test.
const durableWaits = [
  {
    waitId: 'timer-9',
    nodeId: 'clock',
    kind: 'timer',
    until: '2026-12-03T12:00:00.000Z',
    startedSeq: 9,
  },
  {
    waitId: 'heartbeat-9',
    nodeId: 'pulse',
    kind: 'heartbeat',
    until: '2026-12-03T12:01:00.000Z',
    beat: 2,
    startedSeq: 9,
  },
  {
    waitId: 'child-9',
    nodeId: 'launch',
    kind: 'child',
    childRunId: '01ARZ3NDEKTSV4RRFFQ69G5FAX',
    startedSeq: 9,
  },
] satisfies WaitSpec[];

/** The run as the inspector refetches it: the same wait again, then the next wait. */
function Harness({ runs, availability }: { runs: RunRecord[]; availability?: WriteGate }) {
  const [index, setIndex] = useState(0);
  return (
    <>
      <Button onClick={() => setIndex(index + 1)}>Refetch</Button>
      <WaitPanel run={runs[index]!} {...(availability ? { availability } : {})} />
    </>
  );
}

afterEach(() => {
  vi.useRealTimers();
});

/** Visible text only: the shared announcer's copy of a notice's words is left out (#626). */
const VISIBLE = { ignore: 'script, style, [data-notice-announcer] *' };

/** One channel of the shared notice announcer: what a screen reader is told about notices. */
function spoken(politeness: 'polite' | 'assertive'): HTMLElement {
  const channel = document.querySelector<HTMLElement>(
    `[data-notice-announcer] [data-notice-channel="${politeness}"]`,
  );
  if (!channel) throw new Error('No notice announcer is mounted.');
  return channel;
}

/** The announcement that channel holds for exactly `words`, if any. */
function said(politeness: 'polite' | 'assertive', words: string): Element | undefined {
  return [...spoken(politeness).children].find((node) => node.textContent === words);
}

/** Required guidance is readable without becoming a second notice or live announcement. */
function expectUncertainOutcome(action = 'Submit input'): HTMLElement {
  const context = screen.getByText(
    `${action} outcome is not shown under the current API key. Check Runs before trying again.`,
  );
  expect(context).toBeVisible();
  expect(context.closest('[data-notice], [aria-live], [role="alert"], [role="status"]')).toBeNull();
  return context;
}

/** The whole current wait, including a deadline when supplied and the recorded node. */
function expectDurableWait(wait: WaitSpec): HTMLElement {
  const context = screen.getByText(`Waiting for ${wait.kind}`, { exact: false });
  const until = wait.until ? ` until ${new Date(wait.until).toLocaleString()}` : '';
  expect(context).toHaveTextContent(`Waiting for ${wait.kind}${until} at ${wait.nodeId}.`);
  expect(context).toBeVisible();
  expect(context.closest('[data-notice], [aria-live], [role="alert"], [role="status"]')).toBeNull();
  expect(screen.queryByRole('form')).not.toBeInTheDocument();
  return context;
}

/** How many writes the panel sent; reads by the app's providers are left out. */
const writes = (api: FakeApi) => api.calls.filter((call) => call.method !== 'GET').length;

/** Move the faked report clock on. */
function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

it.each(durableWaits)('keeps the complete $kind wait beyond report time (#626)', (spec) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const api = new FakeApi();
  const wait = WaitSpecSchema.parse(spec);
  const run = runRecord({ status: 'waiting', waiting: wait, lastEventSeq: wait.startedSeq });
  renderWith(
    <>
      <WaitPanel run={run} />
      <NoticeAnnouncer />
    </>,
    '/',
    api,
  );
  const context = expectDurableWait(wait);
  expect(screen.queryByRole('button', { name: 'Dismiss notice' })).not.toBeInTheDocument();
  advance(10 * REPORT_NOTICE_MS);
  expect(expectDurableWait(wait)).toBe(context);
  expect(spoken('polite')).toBeEmptyDOMElement();
  expect(spoken('assertive')).toBeEmptyDOMElement();
  expect(writes(api)).toBe(0);
  expect(run.waiting).toEqual(wait);
});

describe('WaitPanel', () => {
  it('keeps the form for the same wait, and starts a fresh one for the next wait', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    renderWith(<Harness runs={[waiting(3), waiting(3, 6), waiting(9, 7)]} />, '/', api);
    await user.type(screen.getByLabelText('note'), 'typed for the first wait');

    // A refetch of the same wait (a newer snapshot) keeps what was typed.
    await user.click(screen.getByRole('button', { name: 'Refetch' }));
    expect(screen.getByLabelText('note')).toHaveValue('typed for the first wait');

    // The next wait at the same node (another visit, another schema perhaps): it starts empty.
    await user.click(screen.getByRole('button', { name: 'Refetch' }));
    await waitFor(() => expect(screen.getByLabelText('note')).toHaveValue(''));
  });
});

it('submits the identity associated with the displayed input form', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  const run = waiting(3);
  renderWith(<WaitPanel run={run} />, '/', api);
  await user.type(screen.getByLabelText('note'), 'answer');
  await user.click(screen.getByRole('button', { name: 'Submit input' }));
  await waitFor(() => expect(api.callsTo('POST', '/runs/' + run.id + '/input')).toHaveLength(1));
  expect(api.callsTo('POST', '/runs/' + run.id + '/input')[0]!.body).toEqual({
    waitId: '3',
    input: { note: 'answer' },
  });
});

it('sends empty text, null, zero and false as entered, and no JSON input as null (#235)', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  const inputs = (id: string) => api.callsTo('POST', `/runs/${id}/input`);
  const typed = runRecord({
    id: '01ARZ3NDEKTSV4RRFFQ69G5FAW',
    status: 'waiting',
    lastEventSeq: 5,
    waiting: {
      waitId: '4',
      nodeId: 'ask',
      kind: 'input',
      inputSchema: {
        type: 'object',
        properties: {
          untouched: { type: 'string' },
          note: { type: 'string' },
          details: { type: 'null' },
          count: { type: 'integer' },
          approved: { type: 'boolean' },
        },
      },
      startedSeq: 4,
    },
  });
  api.runs.set(typed.id, typed);
  const view = renderWith(<WaitPanel run={typed} />, '/', api);
  await user.type(screen.getByLabelText('note'), 'x');
  await user.clear(screen.getByLabelText('note'));
  await user.type(screen.getByLabelText('details'), 'null');
  await user.type(screen.getByLabelText('count'), '0');
  await user.click(
    within(screen.getByRole('radiogroup', { name: 'approved' })).getByRole('radio', {
      name: 'No',
    }),
  );
  await user.click(screen.getByRole('button', { name: 'Submit input' }));
  await waitFor(() => expect(inputs(typed.id)).toHaveLength(1));
  expect(inputs(typed.id)[0]!.body).toStrictEqual({
    waitId: '4',
    input: { note: '', details: null, count: 0, approved: false },
  });
  view.unmount();

  // No schema: a JSON editor. The endpoint takes an input, so none is sent as null; "" stays "".
  const free = runRecord({
    id: '01ARZ3NDEKTSV4RRFFQ69G5FAX',
    status: 'waiting',
    lastEventSeq: 5,
    waiting: { waitId: '5', nodeId: 'ask', kind: 'input', startedSeq: 5 },
  });
  api.runs.set(free.id, free);
  renderWith(<WaitPanel run={free} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Submit input' }));
  await waitFor(() => expect(inputs(free.id)).toHaveLength(1));
  expect(inputs(free.id)[0]!.body).toStrictEqual({ waitId: '5', input: null });
  api.runs.set(free.id, free);
  await user.type(screen.getByLabelText('Input (JSON)'), '""');
  await user.click(screen.getByRole('button', { name: 'Submit input' }));
  await waitFor(() => expect(inputs(free.id)).toHaveLength(2));
  expect(inputs(free.id)[1]!.body).toStrictEqual({ waitId: '5', input: '' });
});

it('binds the displayed identity before an asynchronous mutation can see a newer wait', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  const view = renderWith(<Harness runs={[waiting(3), waiting(3), waiting(9)]} />, '/', api);
  let release!: () => void;
  let submitted = false;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  view.queryClient.setDefaultOptions({
    mutations: {
      retry: false,
      onMutate: () => {
        submitted = true;
        return gate;
      },
    },
  });
  // Apply the public client's configured mutation delay while still showing visit A.
  await user.click(screen.getByRole('button', { name: 'Refetch' }));
  await user.type(screen.getByLabelText('note'), 'answer for A');
  await user.click(screen.getByRole('button', { name: 'Submit input' }));
  await waitFor(() => expect(submitted).toBe(true));
  await user.click(screen.getByRole('button', { name: 'Refetch' }));
  expect(screen.getByLabelText('note')).toHaveValue('');
  expect(api.callsTo('POST', '/runs/' + waiting(3).id + '/input')).toHaveLength(0);
  release();
  await waitFor(() =>
    expect(api.callsTo('POST', '/runs/' + waiting(3).id + '/input')).toHaveLength(1),
  );
  expect(api.callsTo('POST', '/runs/' + waiting(3).id + '/input')[0]!.body).toEqual({
    waitId: '3',
    input: { note: 'answer for A' },
  });
});

const offline: WriteGate = {
  blocked: 'This browser is offline.',
  open: () => false,
  shown: () => true,
};

let latest: WriteGate | undefined;

/** The inspector's gate as an outage and a post-loss read replace it. */
function GatedHarness({ run }: { run: RunRecord }) {
  const [gate, setGate] = useState<WriteGate>(offline);
  return (
    <>
      <Button
        onClick={() => {
          const current: WriteGate = {
            blocked: undefined,
            open: () => latest === current,
            shown: () => true,
          };
          latest = current;
          setGate(current);
        }}
      >
        Read again
      </Button>
      <WaitPanel run={run} availability={gate} />
    </>
  );
}

it('keeps the same wait draft through an outage and sends nothing from the button or keyboard (#416)', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  const run = waiting(3);
  renderWith(<GatedHarness run={run} />, '/', api);
  const note = screen.getByLabelText('note');
  await user.type(note, 'kept draft');
  expect(screen.getByRole('button', { name: 'Submit input' })).toBeDisabled();
  await user.type(note, '{Enter}');
  await user.click(screen.getByRole('button', { name: 'Submit input' }));
  expect(api.callsTo('POST', `/runs/${run.id}/input`)).toHaveLength(0);
  expect(note).toHaveValue('kept draft');

  await user.click(screen.getByRole('button', { name: 'Read again' }));
  expect(screen.getByLabelText('note')).toHaveValue('kept draft');
  await user.click(screen.getByRole('button', { name: 'Submit input' }));
  await waitFor(() => expect(api.callsTo('POST', `/runs/${run.id}/input`)).toHaveLength(1));
  expect(api.callsTo('POST', `/runs/${run.id}/input`)[0]!.body).toEqual({
    waitId: '3',
    input: { note: 'kept draft' },
  });
});

it('does not send a queued answer whose gate expired before dispatch, and says so (#416)', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  const run = waiting(3);
  let open = true;
  const gate: WriteGate = { blocked: undefined, open: () => open, shown: () => true };
  const view = renderWith(<WaitPanel run={run} availability={gate} />, '/', api);
  let release!: () => void;
  let queued = false;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  // The client's mutation cache delays every mutation before its API call. Unlike default
  // options set after the panel mounted, the cache's own callback is read at dispatch.
  view.queryClient.getMutationCache().config.onMutate = () => {
    queued = true;
    return held;
  };
  try {
    await user.type(screen.getByLabelText('note'), 'answer');
    await user.click(screen.getByRole('button', { name: 'Submit input' }));
    await waitFor(() => expect(queued).toBe(true));
    // The connection is lost while the answer waits to be sent.
    open = false;
    release();
    expect(await screen.findByText(NOT_SENT, VISIBLE)).toBeInTheDocument();
    expect(api.callsTo('POST', `/runs/${run.id}/input`)).toHaveLength(0);
    expect(screen.getByLabelText('note')).toHaveValue('answer');
  } finally {
    release();
  }
});

it('bounds a long prompt and offers the whole text (#259)', async () => {
  const user = userEvent.setup();
  const prompt = 'p'.repeat(10_000);
  const run = runRecord({
    id: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
    status: 'waiting',
    lastEventSeq: 5,
    waiting: {
      waitId: '3',
      nodeId: 'ask',
      kind: 'input',
      prompt,
      inputSchema: noteSchema,
      startedSeq: 3,
    },
  });
  renderWith(<WaitPanel run={run} />, '/', new FakeApi());
  const shown = screen.getByLabelText('Prompt');
  expect(shown.textContent).toBe(`${prompt.slice(0, 4_096)}…`);
  expect(shown).toHaveClass('wrap-anywhere', 'min-w-0');
  expect(screen.getByText('Showing the first 4,096 of 10,000 characters.')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Show all of Prompt' }));
  expect(screen.getByRole('region', { name: 'Prompt' }).textContent).toBe(prompt);
});

describe('answers follow the accepted API key they were chosen under (#562)', () => {
  /** The inspector's gate under the credential accepted when it was issued. */
  function keyedGate(): WriteGate {
    const credential = currentCredential();
    return { blocked: undefined, credential, open: () => true, shown: () => true };
  }

  const signalRun = runRecord({
    id: '01ARZ3NDEKTSV4RRFFQ69G5FAW',
    status: 'waiting',
    lastEventSeq: 5,
    waiting: { waitId: '4', nodeId: 'hold', kind: 'signal', signalName: 'go', startedSeq: 4 },
  });

  it('does not send a signal chosen under another key, and names it', async () => {
    useApiKeyStore.getState().save('gg_A');
    const user = userEvent.setup();
    const api = new FakeApi();
    const gate = keyedGate();
    useApiKeyStore.getState().save('gg_B');
    renderWith(<WaitPanel run={signalRun} availability={gate} />, '/', api);
    await user.click(screen.getByRole('button', { name: 'Send signal' }));
    expect(await screen.findByText(notSentByKey('Send signal'), VISIBLE)).toBeInTheDocument();
    expect(api.callsTo('POST', `/runs/${signalRun.id}/signals/go`)).toHaveLength(0);
  });

  it('reports an answer accepted after the key changed only as requested, even once the run moved on', async () => {
    useApiKeyStore.getState().save('gg_A');
    const user = userEvent.setup();
    const api = new FakeApi();
    const run = waiting(3);
    let answer!: (response: Response) => void;
    api.override(
      'POST /runs/:id/input',
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const gate = keyedGate();
    const { waiting: _wait, ...rest } = run;
    const moved: RunRecord = { ...rest, status: 'running' };
    renderWith(
      <>
        <Harness runs={[run, moved]} availability={gate} />
        <NoticeAnnouncer />
      </>,
      '/',
      api,
    );
    await user.type(screen.getByLabelText('note'), 'sent as A');
    await user.click(screen.getByRole('button', { name: 'Submit input' }));
    await waitFor(() => expect(api.callsTo('POST', `/runs/${run.id}/input`)).toHaveLength(1));
    useApiKeyStore.getState().save('gg_B');
    answer(Response.json({ run: { ...run, status: 'running' } }));
    expect(
      await screen.findByText(requestedBeforeKey('Submit input'), VISIBLE),
    ).toBeInTheDocument();
    await waitFor(() => expect(said('polite', requestedBeforeKey('Submit input'))).toBeDefined());
    const report = said('polite', requestedBeforeKey('Submit input'));
    // The run read again no longer waits; the report stays.
    await user.click(screen.getByRole('button', { name: 'Refetch' }));
    expect(screen.queryByLabelText('note')).not.toBeInTheDocument();
    expect(screen.getByText(requestedBeforeKey('Submit input'), VISIBLE)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // It moved with the run as the same report, so it is not announced again (#626).
    await waitFor(() => expect(said('polite', requestedBeforeKey('Submit input'))).toBe(report));
  });

  /** Answer under key A that settles once the key is B: no old-key outcome is exposed. */
  async function requestAcrossKeys(
    user: ReturnType<typeof userEvent.setup>,
    shown: RunRecord[],
    response?: Response,
  ) {
    useApiKeyStore.getState().save('gg_A');
    const api = new FakeApi();
    let answer!: (response: Response) => void;
    api.override(
      'POST /runs/:id/input',
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const gate = keyedGate();
    renderWith(
      <>
        <Harness runs={shown} availability={gate} />
        <NoticeAnnouncer />
      </>,
      '/',
      api,
    );
    await user.type(screen.getByLabelText('note'), 'sent as A');
    await user.click(screen.getByRole('button', { name: 'Submit input' }));
    const destination = screen.getByText('Wait answer');
    expect(destination).toHaveFocus();
    await waitFor(() => expect(api.callsTo('POST', `/runs/${shown[0]!.id}/input`)).toHaveLength(1));
    useApiKeyStore.getState().save('gg_B');
    answer(response ?? Response.json({ run: { ...shown[0]!, status: 'running' } }));
    const report = await screen.findByRole('group', { name: 'Submit input requested' });
    expect(report).toHaveAttribute('data-notice', 'report');
    expect(report).toHaveTextContent(requestedBeforeKey('Submit input'));
    expectUncertainOutcome();
    expect(screen.getByText('Wait answer')).toBe(destination);
    expect(destination).toHaveFocus();
    expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
    await waitFor(() => expect(said('polite', requestedBeforeKey('Submit input'))).toBeDefined());
    expect(spoken('polite').children).toHaveLength(1);
    expect(spoken('assertive')).toBeEmptyDOMElement();
    return { api, report };
  }

  it('clears a requested report after its time, paused while hovered, keeping the wait (#626)', async () => {
    // Only the report's clock is faked, and it moves with real time, so the answer still settles.
    vi.useFakeTimers({ shouldAdvanceTime: true, toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const user = userEvent.setup({
      advanceTimers: (ms) => {
        vi.advanceTimersByTime(ms);
      },
    });
    const run = waiting(3);
    const { waiting: _wait, ...rest } = run;
    const { api, report } = await requestAcrossKeys(user, [run, { ...rest, status: 'running' }]);
    const context = expectUncertainOutcome();
    const words = context.textContent;
    const sent = writes(api);
    advance(REPORT_NOTICE_MS / 2);
    fireEvent.mouseEnter(report);
    advance(10 * REPORT_NOTICE_MS);
    expect(report).toBeInTheDocument();
    fireEvent.mouseLeave(report);
    advance(REPORT_NOTICE_MS / 2 + 1_000);
    expect(screen.queryByRole('group', { name: 'Submit input requested' })).toBeNull();
    expect(said('polite', requestedBeforeKey('Submit input'))).toBeUndefined();
    // The wait, its node, its prompt and the draft stay, and nothing more was sent.
    expect(screen.getByText('At ask')).toBeInTheDocument();
    expect(screen.getByLabelText('Prompt')).toHaveTextContent('Why?');
    expect(screen.getByLabelText('note')).toHaveValue('sent as A');
    expect(screen.getByRole('button', { name: 'Submit input' })).toBeEnabled();
    expect(expectUncertainOutcome()).toBe(context);
    expect(context).toHaveTextContent(words);
    expect(writes(api)).toBe(sent);
    await user.click(screen.getByRole('button', { name: 'Refetch' }));
    expect(screen.queryByLabelText('note')).not.toBeInTheDocument();
    expectUncertainOutcome();
    expect(screen.queryByRole('group', { name: 'Submit input requested' })).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(writes(api)).toBe(sent);
  });

  it('keeps a closed requested report closed once the run moves on, sending nothing (#626)', async () => {
    const user = userEvent.setup();
    const run = waiting(3);
    const { waiting: _wait, ...rest } = run;
    const { api, report } = await requestAcrossKeys(user, [run, { ...rest, status: 'running' }]);
    const context = expectUncertainOutcome();
    const words = context.textContent;
    const sent = writes(api);
    await user.click(within(report).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByText(requestedBeforeKey('Submit input'))).toBeNull();
    expect(expectUncertainOutcome()).toBe(context);
    expect(context).toHaveTextContent(words);
    expect(screen.getByLabelText('note')).toHaveValue('sent as A');
    await user.click(screen.getByRole('button', { name: 'Refetch' }));
    expect(screen.queryByLabelText('note')).not.toBeInTheDocument();
    expect(screen.queryByText(requestedBeforeKey('Submit input'))).toBeNull();
    expect(said('polite', requestedBeforeKey('Submit input'))).toBeUndefined();
    expectUncertainOutcome();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(writes(api)).toBe(sent);
  });

  describe.each(['close', 'expire'] as const)('when the requested report can %s', (ending) => {
    it.each(durableWaits)(
      'keeps $kind context and crossed-key guidance through branch changes (#626)',
      async (spec) => {
        vi.useFakeTimers({
          shouldAdvanceTime: true,
          toFake: ['setTimeout', 'clearTimeout', 'Date'],
        });
        const user = userEvent.setup({
          advanceTimers: (ms) => {
            vi.advanceTimersByTime(ms);
          },
        });
        const run = waiting(3);
        const wait = WaitSpecSchema.parse(spec);
        const parked = { ...run, waiting: wait, lastEventSeq: wait.startedSeq };
        const { waiting: _wait, ...rest } = run;
        const { api } = await requestAcrossKeys(user, [
          run,
          parked,
          { ...rest, status: 'running' },
          parked,
        ]);
        const sent = writes(api);
        const announcement = said('polite', requestedBeforeKey('Submit input'));
        advance(REPORT_NOTICE_MS / 2);
        await user.click(screen.getByRole('button', { name: 'Refetch' }));
        const context = expectDurableWait(wait);
        expectUncertainOutcome();
        await waitFor(() =>
          expect(said('polite', requestedBeforeKey('Submit input'))).toBe(announcement),
        );
        const report = screen.getByRole('group', { name: 'Submit input requested' });
        if (ending === 'close')
          await user.click(within(report).getByRole('button', { name: 'Dismiss notice' }));
        else advance(REPORT_NOTICE_MS / 2 + 1_000);
        // Moving a report keeps its remaining time; either ending removes only that report.
        expect(screen.queryByRole('group', { name: 'Submit input requested' })).toBeNull();
        expect(expectDurableWait(wait)).toBe(context);
        expectUncertainOutcome();
        advance(10 * REPORT_NOTICE_MS);
        expect(expectDurableWait(wait)).toBe(context);
        expectUncertainOutcome();
        expect(spoken('polite')).toBeEmptyDOMElement();
        expect(spoken('assertive')).toBeEmptyDOMElement();
        expect(writes(api)).toBe(sent);

        // Running and another presentation of the same durable wait never reopen the report.
        await user.click(screen.getByRole('button', { name: 'Refetch' }));
        expect(screen.queryByText(`Waiting for ${wait.kind}`, { exact: false })).toBeNull();
        expectUncertainOutcome();
        await user.click(screen.getByRole('button', { name: 'Refetch' }));
        expectDurableWait(wait);
        expectUncertainOutcome();
        expect(screen.queryByRole('group', { name: 'Submit input requested' })).toBeNull();
        expect(spoken('polite')).toBeEmptyDOMElement();
        expect(spoken('assertive')).toBeEmptyDOMElement();
        expect(writes(api)).toBe(sent);
      },
    );
  });

  it('keeps an old-key failure private after the requested report closes (#626)', async () => {
    const user = userEvent.setup();
    const privateError = 'Private previous-key details for run 01ARZ3NDEKTSV4RRFFQ69G5FAX';
    const { api, report } = await requestAcrossKeys(
      user,
      [waiting(3)],
      problem(409, 'OLD_KEY_PRIVATE', privateError),
    );
    const sent = writes(api);
    expect(document.body).not.toHaveTextContent(privateError);
    expect(screen.queryByRole('group', { name: 'Submit input failed' })).toBeNull();
    await user.click(within(report).getByRole('button', { name: 'Dismiss notice' }));
    expectUncertainOutcome();
    expect(document.body).not.toHaveTextContent(/OLD_KEY_PRIVATE|01ARZ3NDEKTSV4RRFFQ69G5FAX/);
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(writes(api)).toBe(sent);
  });
});

it('lays its prompt and form out in one shrinkable column whose text breaks anywhere (#563)', () => {
  renderWith(<WaitPanel run={waiting(3)} />, '/', new FakeApi());
  const form = screen.getByRole('form', { name: 'Submit input' });
  const column = form.parentElement!.parentElement!;
  // One minmax(0, 1fr) track: no single long label, word or button can widen the card.
  expect(column.className).toContain('grid-cols-[minmax(0,1fr)]');
  expect(column.className).toContain('wrap-anywhere');
  expect(within(column).getAllByText('Why?').length).toBeGreaterThan(0);
  expect(within(column).getByText('At ask')).toBeInTheDocument();
});

/** The inspector's gate as its connection drops and the run is read again. */
function OutageHarness({ run }: { run: RunRecord }) {
  const [gate, setGate] = useState<WriteGate>(OPEN_GATE);
  return (
    <>
      <Button onClick={() => setGate(offline)}>Lose connection</Button>
      <Button onClick={() => setGate(OPEN_GATE)}>Read again</Button>
      <WaitPanel run={run} availability={gate} />
      <NoticeAnnouncer />
    </>
  );
}

it('closes a failure silently, keeping the draft and the outage, and shows it again for a new submit (#626)', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  const run = waiting(3);
  const words = 'This wait was already answered. (WAIT_ANSWERED)';
  api.override('POST /runs/:id/input', () =>
    problem(409, 'WAIT_ANSWERED', 'This wait was already answered.'),
  );
  const inputs = () => api.callsTo('POST', `/runs/${run.id}/input`);
  renderWith(<OutageHarness run={run} />, '/', api);
  await user.type(screen.getByLabelText('note'), 'kept draft');
  await user.click(screen.getByRole('button', { name: 'Submit input' }));
  const failure = await screen.findByRole('group', { name: 'Submit input failed' });
  expect(failure).toHaveAttribute('data-notice', 'error');
  expect(failure).toHaveTextContent(words);
  // The visible group is no live region: its words go through the one shared announcer.
  expect(failure.closest('[aria-live], [role="alert"], [role="status"]')).toBeNull();
  expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
  await waitFor(() => expect(said('assertive', words)).toBeDefined());
  const first = said('assertive', words);

  // Closed during an outage: nothing is sent, reset or announced, and sending stays blocked.
  await user.click(screen.getByRole('button', { name: 'Lose connection' }));
  expect(screen.getByRole('button', { name: 'Submit input' })).toBeDisabled();
  const sent = writes(api);
  await user.click(within(failure).getByRole('button', { name: 'Dismiss notice' }));
  expect(screen.queryByRole('group', { name: 'Submit input failed' })).toBeNull();
  expect(screen.queryByText(/already answered|dismissed/i)).toBeNull();
  expect(said('assertive', words)).toBeUndefined();
  const note = screen.getByLabelText('note');
  expect(note).toHaveValue('kept draft');
  expect(screen.getByRole('button', { name: 'Submit input' })).toBeDisabled();
  await user.type(note, '{Enter}');
  expect(writes(api)).toBe(sent);

  // Read again, the same answer's failure stays closed. A new submit is a new failure: shown and
  // announced again with the same words, for the same captured wait and draft.
  await user.click(screen.getByRole('button', { name: 'Read again' }));
  expect(screen.queryByRole('group', { name: 'Submit input failed' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Submit input' }));
  await waitFor(() => expect(inputs()).toHaveLength(2));
  expect(await screen.findByRole('group', { name: 'Submit input failed' })).toHaveTextContent(
    words,
  );
  await waitFor(() => expect(said('assertive', words)).toBeDefined());
  expect(said('assertive', words)).not.toBe(first);
  expect(inputs()[1]!.body).toEqual({ waitId: '3', input: { note: 'kept draft' } });
});

/** The real heading remains available to other inspector controls; this panel owns its focus. */
function LocalFocusHarness({
  runs,
  availability,
}: {
  runs: RunRecord[];
  availability?: WriteGate;
}) {
  const [index, setIndex] = useState(0);
  return (
    <>
      <h1 tabIndex={-1}>Run</h1>
      <Button onClick={() => setIndex(index + 1)}>Refetch</Button>
      <Button>Read elsewhere</Button>
      <WaitPanel run={runs[index]!} {...(availability ? { availability } : {})} />
    </>
  );
}

describe('an accepted answer keeps focus beside its draft (#809)', () => {
  it.each(['twelve fields', 'tall JSON textarea'] as const)(
    'keeps a %s draft through refusal and reserves its focused destination through success',
    async (layout) => {
      const user = userEvent.setup();
      const api = new FakeApi();
      const signal = layout === 'tall JSON textarea';
      const spec = signal
        ? { kind: 'signal' as const, signalName: 'go' }
        : {
            kind: 'input' as const,
            inputSchema: {
              type: 'object',
              properties: Object.fromEntries(
                Array.from({ length: 12 }, (_, index) => [`field${index + 1}`, { type: 'string' }]),
              ),
            },
          };
      const run = runRecord({
        status: 'waiting',
        lastEventSeq: 5,
        waiting: {
          waitId: '4',
          nodeId: 'hold',
          startedSeq: 4,
          prompt: 'Context before the answer. '.repeat(80),
          ...spec,
        },
      });
      const { waiting: _wait, ...rest } = run;
      const label = signal ? 'Send signal' : 'Submit input';
      const path = `/runs/${run.id}/${signal ? 'signals/go' : 'input'}`;
      let answer!: (response: Response) => void;
      api.override(
        signal ? 'POST /runs/:id/signals/:name' : 'POST /runs/:id/input',
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      );
      renderWith(<LocalFocusHarness runs={[run, { ...rest, status: 'running' }]} />, '/', api);
      const form = screen.getByRole('form', { name: label });
      const group = form.parentElement!;
      const destination = screen.getByText('Wait answer');
      const focus = vi.spyOn(destination, 'focus');
      const draft = screen.getByLabelText(signal ? 'Input (JSON)' : 'field12');
      const value = signal ? JSON.stringify({ note: 'kept draft' }, null, 2) : 'kept draft';
      expect(within(form).getAllByRole('textbox')).toHaveLength(signal ? 1 : 12);
      if (signal) draft.style.height = '1200px';
      // jsdom has no layout. Include the removed prompt/header in the measured card;
      // browser QA establishes sticky visibility and scroll preservation at narrow widths.
      const measure = vi
        .spyOn(form.closest('section')!, 'getBoundingClientRect')
        .mockReturnValue(new DOMRect(0, -900, 320, 1500));
      fireEvent.change(draft, { target: { value } });
      await user.click(draft);
      const submit = screen.getByRole('button', { name: label });
      if (signal) await user.click(submit);
      else await user.keyboard('{Enter}');
      expect(destination).toHaveFocus();
      expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
      expect(measure).toHaveBeenCalledTimes(1);
      expect(group.style.minHeight).toBe('');
      await waitFor(() => expect(api.callsTo('POST', path)).toHaveLength(1));
      await waitFor(() => expect(submit).toBeDisabled());
      answer(problem(409, 'WAIT_ANSWERED', 'This wait was already answered.'));
      const failure = await screen.findByRole('group', { name: `${label} failed` });
      expect(destination).toHaveFocus();
      expect(screen.getByLabelText(signal ? 'Input (JSON)' : 'field12')).toBe(draft);
      expect(draft).toHaveValue(value);
      expect(failure).toHaveTextContent('This wait was already answered.');
      expect(failure.parentElement).toBe(group);
      expect(form.previousElementSibling).toBe(destination);
      expect(group.style.minHeight).toBe('');

      // Only another explicit submit sends again, with the same retained value.
      await user.click(screen.getByRole('button', { name: 'Read elsewhere' }));
      expect(destination).not.toHaveFocus();
      await user.click(submit);
      expect(destination).toHaveFocus();
      expect(measure).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(api.callsTo('POST', path)).toHaveLength(2));
      expect(api.callsTo('POST', path)[1]!.body).toEqual(api.callsTo('POST', path)[0]!.body);
      answer(Response.json({ run: { ...rest, status: 'running' } }));
      await waitFor(() => expect(submit).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'Refetch' }));
      expect(screen.queryByRole('form')).not.toBeInTheDocument();
      expect(screen.queryByLabelText('Prompt')).not.toBeInTheDocument();
      expect(screen.getByText('Wait answer')).toBe(destination);
      expect(destination).toHaveFocus();
      expect(group.style.minHeight).toBe('1500px');
      expect(focus).toHaveBeenCalledTimes(2);
      await user.tab();
      expect(destination).not.toHaveFocus();
      expect(group.style.minHeight).toBe('');
      expect(focus).toHaveBeenCalledTimes(2);
      expect(api.callsTo('POST', path)).toHaveLength(2);
    },
  );

  it.each(['keyboard signal', 'pointer signal', 'keyboard input'] as const)(
    'hands off a %s before disabling and keeps the refused draft beside its error',
    async (submission) => {
      const user = userEvent.setup();
      const api = new FakeApi();
      const signal = submission !== 'keyboard input';
      const run = signal
        ? runRecord({
            status: 'waiting',
            lastEventSeq: 5,
            waiting: {
              waitId: '4',
              nodeId: 'hold',
              kind: 'signal',
              signalName: 'go',
              startedSeq: 4,
            },
          })
        : waiting(3);
      const label = signal ? 'Send signal' : 'Submit input';
      const path = `/runs/${run.id}/${signal ? 'signals/go' : 'input'}`;
      let answer!: (response: Response) => void;
      api.override(
        signal ? 'POST /runs/:id/signals/:name' : 'POST /runs/:id/input',
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      );
      renderWith(<LocalFocusHarness runs={[run]} />, '/', api);
      const draft = screen.getByLabelText(signal ? 'Input (JSON)' : 'note');
      const form = screen.getByRole('form', { name: label });
      const submit = screen.getByRole('button', { name: label });
      const destination = screen.getByText('Wait answer');
      const focus = vi.spyOn(destination, 'focus');
      const disabledAtHandoff: boolean[] = [];
      destination.addEventListener('focus', () => {
        disabledAtHandoff.push(submit.hasAttribute('disabled'));
      });
      expect(destination.tagName).toBe('P');
      expect(destination).toBeVisible();
      expect(destination).toHaveAttribute('tabindex', '-1');
      expect(destination.closest('form')).toBeNull();
      expect(form.previousElementSibling).toBe(destination);
      await user.type(draft, signal ? '"kept draft"' : 'kept draft');
      if (submission === 'pointer signal') await user.click(submit);
      else if (signal) {
        await user.tab();
        expect(submit).toHaveFocus();
        await user.keyboard('{Enter}');
      } else await user.keyboard('{Enter}');
      expect(destination).toHaveFocus();
      expect(focus).toHaveBeenCalledTimes(1);
      expect(focus).toHaveBeenCalledWith({ preventScroll: true });
      expect(disabledAtHandoff).toEqual([false]);
      expect(screen.getByRole('heading', { name: 'Run' })).not.toHaveFocus();
      await waitFor(() => expect(api.callsTo('POST', path)).toHaveLength(1));
      await waitFor(() => expect(submit).toBeDisabled());
      // Enter on the destination cannot send again.
      await user.keyboard('{Enter}');
      answer(problem(409, 'WAIT_ANSWERED', 'This wait was already answered.'));
      const failure = await screen.findByRole('group', { name: `${label} failed` });
      expect(failure).toHaveTextContent('This wait was already answered.');
      expect(screen.getByText('Wait answer')).toBe(destination);
      expect(destination).toHaveFocus();
      expect(focus).toHaveBeenCalledTimes(1);
      expect(screen.getByLabelText(signal ? 'Input (JSON)' : 'note')).toBe(draft);
      expect(draft).toHaveValue(signal ? '"kept draft"' : 'kept draft');
      expect(
        Array.from(form.parentElement!.children).filter((node) => !node.hasAttribute('hidden')),
      ).toEqual([destination, form, failure]);
      expect(form.parentElement).toHaveClass('gap-2');
      expect(submit).toBeEnabled();
      expect(api.callsTo('POST', path)).toHaveLength(1);
      // This verifies forward DOM order only; the registered browser suite measures real Tab
      // counts, visibility, scrolling and spacing at both narrow viewports.
      expect(destination.compareDocumentPosition(draft) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING,
      );
    },
  );

  it('keeps the same visible, non-actionable destination when success removes the form', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const run = waiting(3);
    let answer!: (response: Response) => void;
    api.override(
      'POST /runs/:id/input',
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const { waiting: _wait, ...rest } = run;
    renderWith(<LocalFocusHarness runs={[run, { ...rest, status: 'running' }]} />, '/', api);
    const destination = screen.getByText('Wait answer');
    const focus = vi.spyOn(destination, 'focus');
    await user.type(screen.getByLabelText('note'), 'answer{Enter}');
    expect(destination).toHaveFocus();
    const submit = screen.getByRole('button', { name: 'Submit input' });
    await waitFor(() => expect(api.callsTo('POST', `/runs/${run.id}/input`)).toHaveLength(1));
    answer(Response.json({ run: { ...rest, status: 'running' } }));
    await waitFor(() => expect(submit).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Refetch' }));
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Prompt')).not.toBeInTheDocument();
    expect(screen.getByText('Wait answer')).toBe(destination);
    expect(destination).toBeVisible();
    expect(destination).toHaveFocus();
    expect(destination.tagName).toBe('P');
    expect(focus).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Run' })).not.toHaveFocus();
    expect(api.callsTo('POST', `/runs/${run.id}/input`)).toHaveLength(1);
    expect(api.callsTo('POST', `/runs/${run.id}/input`)[0]!.body).toEqual({
      waitId: '3',
      input: { note: 'answer' },
    });
  });

  it.each(['refusal', 'success'] as const)(
    'does not reclaim focus after the reader moves before a %s',
    async (outcome) => {
      const user = userEvent.setup();
      const api = new FakeApi();
      const run = waiting(3);
      const { waiting: _wait, ...rest } = run;
      let answer!: (response: Response) => void;
      api.override(
        'POST /runs/:id/input',
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      );
      renderWith(<LocalFocusHarness runs={[run, { ...rest, status: 'running' }]} />, '/', api);
      const destination = screen.getByText('Wait answer');
      const group = destination.parentElement!;
      vi.spyOn(destination.closest('section')!, 'getBoundingClientRect').mockReturnValue(
        new DOMRect(0, -900, 320, 1500),
      );
      const focus = vi.spyOn(destination, 'focus');
      await user.type(screen.getByLabelText('note'), 'answer{Enter}');
      expect(destination).toHaveFocus();
      await waitFor(() => expect(api.callsTo('POST', `/runs/${run.id}/input`)).toHaveLength(1));
      const reader = screen.getByRole('button', { name: 'Read elsewhere' });
      await user.click(reader);
      answer(
        outcome === 'refusal'
          ? problem(409, 'WAIT_ANSWERED', 'This wait was already answered.')
          : Response.json({ run: { ...rest, status: 'running' } }),
      );
      if (outcome === 'refusal') {
        await screen.findByRole('group', { name: 'Submit input failed' });
        expect(screen.getByLabelText('note')).toHaveValue('answer');
      } else {
        await waitFor(() =>
          expect(screen.getByRole('button', { name: 'Submit input' })).toBeEnabled(),
        );
        fireEvent.click(screen.getByRole('button', { name: 'Refetch' }));
        expect(screen.queryByRole('form')).not.toBeInTheDocument();
      }
      expect(reader).toHaveFocus();
      expect(group.style.minHeight).toBe('');
      expect(focus).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Wait answer')).toBe(destination);
      expect(api.callsTo('POST', `/runs/${run.id}/input`)).toHaveLength(1);
    },
  );

  it('moves no focus for blocked or invalid submissions, or an answer sent elsewhere', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const run = waiting(3);
    const blocked = renderWith(<LocalFocusHarness runs={[run]} availability={offline} />, '/', api);
    const note = screen.getByLabelText('note');
    await user.type(note, 'kept draft');
    fireEvent.submit(screen.getByRole('form', { name: 'Submit input' }));
    expect(note).toHaveFocus();
    expect(note).toHaveValue('kept draft');
    expect(screen.getByText('Wait answer')).not.toHaveFocus();
    blocked.unmount();

    const strict = runRecord({
      status: 'waiting',
      lastEventSeq: 5,
      waiting: {
        waitId: '4',
        nodeId: 'ask',
        kind: 'input',
        inputSchema: { ...noteSchema, required: ['note'] },
        startedSeq: 4,
      },
    });
    const invalid = renderWith(<LocalFocusHarness runs={[strict]} />, '/', api);
    const field = screen.getByRole('textbox');
    await user.type(field, '{Enter}');
    expect(
      within(screen.getByRole('form', { name: 'Submit input' })).getByRole('alert'),
    ).toBeInTheDocument();
    expect(field).toHaveFocus();
    expect(screen.getByText('Wait answer')).not.toHaveFocus();
    invalid.unmount();

    const { waiting: _wait, ...rest } = run;
    renderWith(<LocalFocusHarness runs={[run, { ...rest, status: 'running' }]} />, '/', api);
    await user.click(screen.getByLabelText('note'));
    fireEvent.click(screen.getByRole('button', { name: 'Refetch' }));
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
    expect(screen.queryByText('Wait answer')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Run' })).not.toHaveFocus();
    expect(writes(api)).toBe(0);
  });

  it('leaves focus held outside the form alone during submission and its response', async () => {
    const api = new FakeApi();
    const run = waiting(3);
    api.runs.set(run.id, run);
    renderWith(<LocalFocusHarness runs={[run]} />, '/', api);
    const reader = screen.getByRole('button', { name: 'Read elsewhere' });
    const focus = vi.spyOn(screen.getByText('Wait answer'), 'focus');
    act(() => reader.focus());
    fireEvent.submit(screen.getByRole('form', { name: 'Submit input' }));
    expect(reader).toHaveFocus();
    await waitFor(() => expect(api.callsTo('POST', `/runs/${run.id}/input`)).toHaveLength(1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Submit input' })).toBeEnabled());
    expect(reader).toHaveFocus();
    expect(focus).not.toHaveBeenCalled();
  });
});
