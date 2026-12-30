import type { RunEvent, RunRecord, WaitSpec } from '@graphgoblin/contracts';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { event, FakeApi, queuedFields } from '../__fixtures__/fake-api.js';
import { renderApp } from '../__fixtures__/render.js';
import { keys } from '../api/queries.js';
import { MAX_HISTORY_BYTES, useRunEventStore } from './event-store.js';

const actor = { kind: 'user' as const, id: 'local' };
const UPDATED = /Status from event #\d+; the run record is updating\./;

/** A running record at `run.started`, with that history recorded. */
function startedRun(api: FakeApi, overrides: Partial<RunRecord> = {}) {
  const run = api.addRun({ status: 'running', lastEventSeq: 2, ...overrides });
  api.pushEvent(run.id, event(run.id, 1, 'run.queued', queuedFields()));
  api.pushEvent(run.id, event(run.id, 2, 'run.started', { attempt: 1 }));
  return run;
}

/** Holds every run read once `state.blocking` is set, until `release`; records what each returned. */
function heldRunReads(api: FakeApi, runId: string) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = {
    blocking: false,
    held: 0,
    returned: [] as { status: string; lastEventSeq: number }[],
  };
  api.override('GET /runs/:id', async (call) => {
    if (state.blocking) {
      state.held += 1;
      await gate;
      const row = api.runs.get(runId)!;
      state.returned.push({ status: row.status, lastEventSeq: row.lastEventSeq });
    }
    return api.builtIn(call);
  });
  return { state, release: () => release() };
}

/** Answers the run observation with `choose(the server's lifecycle)` as its lifecycle. */
function observedLifecycle(
  api: FakeApi,
  choose: (current: RunEvent | undefined) => RunEvent | undefined,
) {
  api.override('GET /runs/:id/observation', async (call) => {
    const body = (await (await api.builtIn(call)).json()) as { lifecycle?: RunEvent };
    return new Response(JSON.stringify({ ...body, lifecycle: choose(body.lifecycle) }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}

async function openInspector(runId: string) {
  const heading = await screen.findByRole('heading', { name: 'Run ' + runId });
  const header = heading.closest('header')!;
  const timeline = await screen.findByRole('list', { name: 'Timeline' });
  await within(timeline).findAllByRole('button', { name: /run\.started/ });
  return { header, timeline };
}

const badge = (header: HTMLElement) => header.querySelector('[data-status]');

const DEPLOY_GUIDANCE =
  'Waiting for a matching "deploy" signal. The run continues when it arrives.';
const INPUT_GUIDANCE =
  'Waiting for input. When the form below is available, submit your answer to continue.';
const MISSING_DETAILS = 'Wait details are unavailable. Check the timeline for updates.';
/** How every explanation of a wait in the header begins (#885). */
const GUIDANCE = /^(Waiting for |Wait details are unavailable\.)/;
const SIGNAL_FORM = 'Waiting for signal "deploy"';
const STALE = 'Last observed, may be out of date';

/**
 * A local date and time as the inspector shows it. Testing Library compares text with its
 * whitespace collapsed, so this is collapsed too: some ICU versions put a narrow no-break space
 * before AM or PM.
 */
const local = (iso: string) => new Date(iso).toLocaleString().replace(/\s+/g, ' ');

const DEPLOY_WAIT = {
  waitId: 'deploy-wait',
  nodeId: 'hold',
  kind: 'signal',
  signalName: 'deploy',
  startedSeq: 3,
} satisfies WaitSpec;

const INPUT_WAIT = {
  waitId: 'input-wait',
  nodeId: 'ask',
  kind: 'input',
  prompt: 'Why?',
  inputSchema: { type: 'object', properties: { note: { type: 'string' } } },
  startedSeq: 3,
} satisfies WaitSpec;

/**
 * A run parked in `wait` after `run.started`, as the engine records it: the wait's node starts at
 * #3, the `startedSeq` every fixture wait records, and parks with `run.waiting` at #4. Input,
 * signal and timer waits all park in a `wait` node.
 */
function parkedRun(
  api: FakeApi,
  wait: WaitSpec & { kind: 'input' | 'signal' | 'timer' },
  overrides: Partial<RunRecord> = {},
) {
  const run = startedRun(api, {
    status: 'waiting',
    lastEventSeq: 4,
    waiting: wait,
    ...overrides,
  });
  api.pushEvent(
    run.id,
    event(run.id, 3, 'node.started', {
      nodeId: wait.nodeId,
      kind: 'wait',
      attempt: 1,
      configHash: 'h',
    }),
  );
  api.pushEvent(run.id, event(run.id, 4, 'run.waiting', { nodeId: wait.nodeId, wait }));
  return run;
}

describe('run header status follows observed lifecycle events (#386)', () => {
  it.each([
    { name: 'the refresh after the terminal event is held', releaseStaleRow: false },
    {
      name: 'the refreshed record has the terminal sequence but the earlier status',
      releaseStaleRow: true,
    },
  ])('shows the terminal status when $name', async ({ releaseStaleRow }) => {
    const api = new FakeApi();
    const run = startedRun(api);
    const reads = heldRunReads(api, run.id);
    const view = renderApp('/runs/' + run.id, api);
    try {
      const { header, timeline } = await openInspector(run.id);
      expect(badge(header)).toHaveAttribute('data-status', 'running');
      expect(
        api
          .callsTo('GET', `/runs/${run.id}/events`)
          .some((call) => call.headers.get('accept') === 'text/event-stream'),
      ).toBe(true);

      const terminal = event(run.id, 3, 'run.finished', {
        status: 'succeeded',
        outcome: 'success',
      });
      reads.state.blocking = true;
      api.runs.set(run.id, {
        ...run,
        status: 'running',
        lastEventSeq: terminal.seq,
        currentNodeId: 'stale-position',
      });
      act(() => api.pushEvent(run.id, terminal));
      const terminalRow = await within(timeline).findByRole('button', {
        name: /run\.finished.*succeeded/,
      });
      expect(terminalRow).toHaveTextContent('#3');
      await waitFor(() => expect(reads.state.held).toBeGreaterThan(0), { timeout: 5000 });
      expect(reads.state.returned).toHaveLength(0);

      if (releaseStaleRow) {
        reads.release();
        // The stale record was read and is the one on screen.
        await waitFor(() =>
          expect(
            view.queryClient.getQueryData<{ currentNodeId?: string }>(keys.run(run.id))
              ?.currentNodeId,
          ).toBe('stale-position'),
        );
        expect(reads.state.returned[0]).toEqual({ status: 'running', lastEventSeq: terminal.seq });
      }

      await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', 'succeeded'));
      expect(
        within(header).getByText('Status from event #3; the run record is updating.'),
      ).toBeVisible();
      // The record's position is not claimed beside an outcome it has not caught up with.
      expect(within(header).queryByText(/^at .*stale-position/)).toBeNull();
    } finally {
      reads.release();
      view.unmount();
    }
  });

  it.each([
    {
      status: 'failed',
      outcome: (id: string) =>
        event(id, 3, 'run.failed', {
          failure: { code: 'INTERNAL_ERROR', message: 'boom', resumable: false },
        }),
    },
    { status: 'cancelled', outcome: (id: string) => event(id, 3, 'run.cancelled', {}) },
    {
      status: 'exhausted',
      outcome: (id: string) =>
        event(id, 3, 'run.finished', { status: 'exhausted', outcome: 'exhausted' }),
    },
  ])('shows the recorded $status outcome, not success', async ({ status, outcome }) => {
    const api = new FakeApi();
    const run = startedRun(api);
    const reads = heldRunReads(api, run.id);
    const view = renderApp('/runs/' + run.id, api);
    try {
      const { header, timeline } = await openInspector(run.id);
      reads.state.blocking = true;
      act(() => api.pushEvent(run.id, outcome(run.id)));
      await within(timeline).findByText('#3');
      await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', status));
      expect(within(header).getByText(UPDATED)).toBeVisible();
    } finally {
      reads.release();
      view.unmount();
    }
  });

  it('does not turn a finish with a non-terminal status, or the stream completing, into success', async () => {
    const api = new FakeApi();
    // The fake server completes the stream after this finish, as it does after any outcome.
    const run = startedRun(api, { currentNodeId: 'work' });
    const reads = heldRunReads(api, run.id);
    const view = renderApp('/runs/' + run.id, api);
    try {
      const { header, timeline } = await openInspector(run.id);
      reads.state.blocking = true;
      act(() =>
        api.pushEvent(
          run.id,
          event(run.id, 3, 'run.finished', { status: 'running', outcome: 'success' }),
        ),
      );
      await within(timeline).findByRole('button', { name: /run\.finished/ });
      // The completed stream's follower reads the record; that read is held.
      await waitFor(() => expect(reads.state.held).toBeGreaterThan(1), { timeout: 5000 });
      expect(badge(header)).toHaveAttribute('data-status', 'running');
      expect(header.querySelector('[data-status="succeeded"]')).toBeNull();
      expect(within(header).queryByText(UPDATED)).toBeNull();
      expect(within(header).getByText('at work')).toBeVisible();
    } finally {
      reads.release();
      view.unmount();
    }
  });

  it('keeps the outcome through later delivery events it has seen while the record lags', async () => {
    const api = new FakeApi();
    const run = startedRun(api);
    const reads = heldRunReads(api, run.id);
    const view = renderApp('/runs/' + run.id, api);
    try {
      const { header, timeline } = await openInspector(run.id);
      reads.state.blocking = true;
      api.runs.set(run.id, { ...run, status: 'running', lastEventSeq: 5 });
      act(() => {
        api.pushEvent(
          run.id,
          event(run.id, 3, 'run.finished', { status: 'succeeded', outcome: 'success' }),
        );
        api.pushEvent(run.id, event(run.id, 4, 'return.delivered', { channel: { kind: 'log' } }));
        api.pushEvent(run.id, event(run.id, 5, 'return.delivered', { channel: { kind: 'log' } }));
      });
      await within(timeline).findByText('#5');
      reads.release();
      await waitFor(() => expect(reads.state.returned.length).toBeGreaterThan(0));
      expect(reads.state.returned[0]).toEqual({ status: 'running', lastEventSeq: 5 });
      await waitFor(() =>
        expect(
          view.queryClient.getQueryData<{ lastEventSeq: number }>(keys.run(run.id))?.lastEventSeq,
        ).toBe(5),
      );
      expect(badge(header)).toHaveAttribute('data-status', 'succeeded');
      expect(
        within(header).getByText('Status from event #3; the run record is updating.'),
      ).toBeVisible();
    } finally {
      reads.release();
      view.unmount();
    }
  });

  it('says the status is updating, never the old outcome, when a newer record has unseen history', async () => {
    const api = new FakeApi();
    const run = startedRun(api);
    const failed = event(run.id, 3, 'run.failed', {
      failure: { code: 'INTERNAL_ERROR', message: 'boom', resumable: false },
    });
    let frozen = false;
    observedLifecycle(api, (current) => (frozen ? failed : current));
    let releaseHistory!: () => void;
    const history = new Promise<void>((resolve) => {
      releaseHistory = resolve;
    });
    api.override('GET /runs/:id/events', async (call) => {
      if (call.headers.get('accept') !== 'text/event-stream' && call.search.get('after') === '3')
        await history;
      return api.builtIn(call);
    });
    const reads = heldRunReads(api, run.id);
    const view = renderApp('/runs/' + run.id, api);
    try {
      const { header, timeline } = await openInspector(run.id);
      reads.state.blocking = true;
      act(() => api.pushEvent(run.id, failed));
      await within(timeline).findByRole('button', { name: /run\.failed/ });
      await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', 'failed'));
      // Resumed and started again elsewhere after this view's stream completed.
      frozen = true;
      api.events
        .get(run.id)!
        .push(
          event(run.id, 4, 'run.resumed', { actor }),
          event(run.id, 5, 'run.started', { attempt: 2 }),
        );
      api.runs.set(run.id, { ...run, status: 'running', lastEventSeq: 5 });
      reads.release();
      await within(header).findByText('Updating status…');
      expect(badge(header)).toBeNull();
      releaseHistory();
      await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', 'running'), {
        timeout: 5000,
      });
      expect(within(header).queryByText(UPDATED)).toBeNull();
    } finally {
      reads.release();
      releaseHistory();
      view.unmount();
    }
  });

  it.each([
    {
      name: 'a resume that parks in a wait again',
      supersede: (id: string) => event(id, 4, 'run.resumed', { actor }),
      next: (id: string) =>
        event(id, 5, 'run.waiting', {
          nodeId: 'w',
          wait: { waitId: 'fixture-wait', startedSeq: 5, nodeId: 'w', kind: 'input' },
        }),
      status: 'waiting',
    },
    {
      name: 'a new attempt',
      supersede: (id: string) => event(id, 4, 'run.started', { attempt: 2 }),
      next: undefined,
      status: 'running',
    },
  ])(
    'replaces an outcome superseded by $name until the record catches up',
    async ({ supersede, next, status }) => {
      const api = new FakeApi();
      const run = startedRun(api);
      const reads = heldRunReads(api, run.id);
      const view = renderApp('/runs/' + run.id, api);
      try {
        const { header, timeline } = await openInspector(run.id);
        reads.state.blocking = true;
        act(() => {
          api.pushEvent(
            run.id,
            event(run.id, 3, 'run.failed', {
              failure: { code: 'INTERNAL_ERROR', message: 'boom', resumable: true },
            }),
          );
          api.pushEvent(run.id, supersede(run.id));
        });
        await within(timeline).findByText('#4');
        await within(header).findByText('Updating status…');
        expect(badge(header)).toBeNull();
        expect(within(header).queryByText(UPDATED)).toBeNull();

        const following = next?.(run.id);
        api.runs.set(run.id, {
          ...run,
          status: status === 'waiting' ? 'waiting' : 'running',
          lastEventSeq: following?.seq ?? 4,
        });
        if (following) {
          act(() => api.pushEvent(run.id, following));
          await within(timeline).findByText('#5');
        }
        reads.release();
        await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', status), {
          timeout: 5000,
        });
        expect(header.querySelector('[data-status="failed"]')).toBeNull();
      } finally {
        reads.release();
        view.unmount();
      }
    },
  );

  it('keeps a newer streamed outcome when a later observation still reports the older start', async () => {
    const api = new FakeApi();
    const run = startedRun(api);
    const started = api.events.get(run.id)![1]!;
    observedLifecycle(api, () => started);
    const reads = heldRunReads(api, run.id);
    const view = renderApp('/runs/' + run.id, api);
    try {
      const { header, timeline } = await openInspector(run.id);
      const observations = () => api.callsTo('GET', `/runs/${run.id}/observation`).length;
      const before = observations();
      reads.state.blocking = true;
      act(() =>
        api.pushEvent(
          run.id,
          event(run.id, 3, 'run.finished', { status: 'succeeded', outcome: 'success' }),
        ),
      );
      await within(timeline).findByText('#3');
      await waitFor(() => expect(observations()).toBeGreaterThan(before), { timeout: 5000 });
      await waitFor(() =>
        expect(view.queryClient.isFetching({ queryKey: keys.observation(run.id) })).toBe(0),
      );
      expect(badge(header)).toHaveAttribute('data-status', 'succeeded');
    } finally {
      reads.release();
      view.unmount();
    }
  });

  it('takes the outcome from a batch the browsed history window does not keep, however large', async () => {
    const api = new FakeApi();
    const run = startedRun(api);
    const reads = heldRunReads(api, run.id);
    const view = renderApp('/runs/' + run.id, api);
    try {
      const { header, timeline } = await openInspector(run.id);
      // The reader browses history, as the Timeline's paging does.
      act(() => useRunEventStore.getState().pause(run.id));
      await screen.findByText(/Following paused\./);
      reads.state.blocking = true;
      act(() =>
        api.pushEvent(
          run.id,
          event(run.id, 3, 'run.finished', {
            status: 'succeeded',
            outcome: 'success',
            result: 'r'.repeat(MAX_HISTORY_BYTES),
          }),
        ),
      );
      await waitFor(() => expect(useRunEventStore.getState().runs[run.id]?.lastSeq).toBe(3));
      await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', 'succeeded'));
      expect(within(timeline).queryByRole('button', { name: /run\.finished/ })).toBeNull();
    } finally {
      reads.release();
      view.unmount();
    }
  });

  it('ignores a cached terminal from an earlier visit and a selected historical outcome', async () => {
    const api = new FakeApi();
    const run = startedRun(api, { lastEventSeq: 5 });
    const failed = event(run.id, 3, 'run.failed', {
      failure: { code: 'INTERNAL_ERROR', message: 'boom', resumable: true },
    });
    api.pushEvent(run.id, failed);
    api.pushEvent(run.id, event(run.id, 4, 'run.resumed', { actor }));
    api.pushEvent(run.id, event(run.id, 5, 'run.started', { attempt: 2 }));
    const [queued, started] = api.events.get(run.id)!;
    act(() => useRunEventStore.getState().append(run.id, queued!, started!, failed));
    const view = renderApp('/runs/' + run.id, api);
    try {
      const { header, timeline } = await openInspector(run.id);
      await within(timeline).findByText('#5');
      expect(badge(header)).toHaveAttribute('data-status', 'running');
      const failedRow = within(timeline).getByRole('button', { name: /run\.failed/ });
      await userEvent.setup().click(failedRow);
      await waitFor(() => expect(failedRow).toHaveAttribute('aria-current', 'true'));
      expect(badge(header)).toHaveAttribute('data-status', 'running');
      expect(within(header).queryByText(UPDATED)).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('starts over for another run, ignoring the previous run’s outcome', async () => {
    const api = new FakeApi();
    const other = startedRun(api, { currentNodeId: 'other-work' });
    const run = startedRun(api, { parentRunId: other.id });
    const view = renderApp('/runs/' + run.id, api);
    try {
      const { header, timeline } = await openInspector(run.id);
      act(() =>
        api.pushEvent(
          run.id,
          event(run.id, 3, 'run.finished', { status: 'succeeded', outcome: 'success' }),
        ),
      );
      await within(timeline).findByText('#3');
      await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', 'succeeded'));
      await userEvent.setup().click(within(header).getByRole('link', { name: 'parent run' }));
      const next = await openInspector(other.id);
      expect(badge(next.header)).toHaveAttribute('data-status', 'running');
      expect(within(next.header).getByText('at other-work')).toBeVisible();
      expect(within(next.header).queryByText(UPDATED)).toBeNull();
    } finally {
      view.unmount();
    }
  });
});

describe('focus when a focused run command disables or disappears (#269, #629)', () => {
  it.each([
    { name: 'Pause', path: 'pause', status: 'paused', moved: false },
    { name: 'Cancel run', path: 'cancel', status: 'cancelled', moved: false },
    { name: 'Cancel run', path: 'cancel', status: 'cancelled', moved: true },
  ] as const)(
    'hands focus $name held to the run heading before it disables and keeps it there through removal, unless the reader moved ($moved)',
    async ({ name, path, status, moved }) => {
      const api = new FakeApi();
      const run = startedRun(api);
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      api.override(`POST /runs/:id/${path}`, async () => {
        await held;
        const next = { ...run, status };
        api.runs.set(run.id, next);
        return Response.json(next);
      });
      const view = renderApp('/runs/' + run.id, api);
      try {
        const { header } = await openInspector(run.id);
        const heading = within(header).getByRole('heading', { name: 'Run ' + run.id });
        const command = within(header).getByRole('button', { name });
        const elsewhere = within(header).getByRole('link', { name: 'loop' });
        const user = userEvent.setup();
        command.focus();
        await user.keyboard('{Enter}');
        // Moved before the command disabled: never to the page body or another command.
        expect(heading).toHaveFocus();
        await waitFor(() => expect(command).toBeDisabled());
        // Enter again lands on the heading and chooses nothing more.
        await user.keyboard('{Enter}');
        if (moved) elsewhere.focus();
        release();
        // The updated run snapshot removes the command; focus stays where it was put or moved.
        await waitFor(() => expect(command).not.toBeInTheDocument());
        expect(moved ? elsewhere : heading).toHaveFocus();
        expect(api.callsTo('POST', `/runs/${run.id}/${path}`)).toHaveLength(1);
      } finally {
        release();
        view.unmount();
      }
    },
  );
});

// What a waiting run is waiting for, and what happens next, in the run header (#885).

it('the waiting run header names the deploy signal and explains that a matching signal lets the run continue', async () => {
  const api = new FakeApi();
  const run = parkedRun(api, DEPLOY_WAIT, { currentNodeId: 'hold' });
  const view = renderApp('/runs/' + run.id, api);
  try {
    const { header } = await openInspector(run.id);
    expect(await within(header).findByText(DEPLOY_GUIDANCE)).toBeVisible();
    expect(badge(header)).toHaveAttribute('data-status', 'waiting');
    expect(within(header).getByText('at hold')).toBeVisible();
    // The header alone gives the explanation; the form below still names the signal it sends.
    expect(screen.getAllByText(DEPLOY_GUIDANCE)).toHaveLength(1);
    const form = screen.getByRole('region', { name: SIGNAL_FORM });
    expect(within(form).getByRole('heading', { name: SIGNAL_FORM })).toBeVisible();
    expect(within(form).getByText('At hold')).toBeVisible();
    expect(within(form).getByRole('button', { name: 'Send signal' })).toBeEnabled();
  } finally {
    view.unmount();
  }
});

it('the run header removes wait guidance when a cancellation event supersedes a waiting record', async () => {
  const api = new FakeApi();
  const run = parkedRun(api, DEPLOY_WAIT, { currentNodeId: 'hold' });
  const reads = heldRunReads(api, run.id);
  const view = renderApp('/runs/' + run.id, api);
  try {
    const { header, timeline } = await openInspector(run.id);
    expect(await within(header).findByText(DEPLOY_GUIDANCE)).toBeVisible();
    expect(within(header).getByText('at hold')).toBeVisible();
    // The stream has delivered the run's history through its wait. A run read the API has already
    // answered returns the waiting record; every one that reaches it from now on is held.
    await within(timeline).findByText('#4');

    // Cancelled while this view's reads of the record are held: the event is newer evidence.
    reads.state.blocking = true;
    const { waiting: _wait, ...rest } = run;
    api.runs.set(run.id, { ...rest, status: 'cancelled', lastEventSeq: 5 });
    act(() => api.pushEvent(run.id, event(run.id, 5, 'run.cancelled', {})));
    await within(timeline).findByText('#5');
    await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', 'cancelled'));
    expect(
      within(header).getByText('Status from event #5; the run record is updating.'),
    ).toBeVisible();
    expect(within(header).queryByText(GUIDANCE)).toBeNull();
    expect(within(header).queryByText('at hold')).toBeNull();
    // The form read with the waiting record stays until the record catches up, still naming its
    // signal, and its action is as available as before.
    const form = screen.getByRole('region', { name: SIGNAL_FORM });
    expect(within(form).getByRole('heading', { name: SIGNAL_FORM })).toBeVisible();
    expect(within(form).getByRole('button', { name: 'Send signal' })).toBeEnabled();

    reads.release();
    await waitFor(() => expect(screen.queryByRole('region', { name: SIGNAL_FORM })).toBeNull());
    expect(badge(header)).toHaveAttribute('data-status', 'cancelled');
    expect(within(header).queryByText(GUIDANCE)).toBeNull();
  } finally {
    reads.release();
    view.unmount();
  }
});

it('a running run keeps its existing status and node position without a waiting description', async () => {
  const api = new FakeApi();
  const run = startedRun(api, { currentNodeId: 'work' });
  const view = renderApp('/runs/' + run.id, api);
  try {
    const { header } = await openInspector(run.id);
    await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', 'running'));
    expect(badge(header)).toHaveTextContent(/^running$/);
    expect(within(header).getByText('at work')).toBeVisible();
    expect(within(header).queryByText(GUIDANCE)).toBeNull();
    expect(screen.queryByText(MISSING_DETAILS)).toBeNull();
  } finally {
    view.unmount();
  }
});

it('a paused run with retained input wait details keeps its existing paused status and node position without wait guidance', async () => {
  const api = new FakeApi();
  const run = parkedRun(api, INPUT_WAIT, {
    status: 'paused',
    lastEventSeq: 5,
    currentNodeId: 'ask',
  });
  api.pushEvent(run.id, event(run.id, 5, 'run.paused', { actor }));
  const view = renderApp('/runs/' + run.id, api);
  try {
    const { header } = await openInspector(run.id);
    await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', 'paused'));
    expect(badge(header)).toHaveTextContent(/^paused$/);
    expect(within(header).getByText('at ask')).toBeVisible();
    expect(within(header).queryByText(GUIDANCE)).toBeNull();
    expect(screen.queryByText(INPUT_GUIDANCE)).toBeNull();
    expect(screen.queryByText(MISSING_DETAILS)).toBeNull();
  } finally {
    view.unmount();
  }
});

/**
 * The browser loses or regains its network, as its `offline` and `online` events report. While
 * it is lost, every request to the API fails as a dropped network would.
 */
function setBrowserOnline(api: FakeApi, online: boolean) {
  api.offline = !online;
  act(() => {
    window.dispatchEvent(new Event(online ? 'online' : 'offline'));
  });
}

it('a waiting run keeps its input guidance with the last-observed warning during an outage', async () => {
  const api = new FakeApi();
  const run = parkedRun(api, INPUT_WAIT, { currentNodeId: 'ask' });
  const view = renderApp('/runs/' + run.id, api);
  const user = userEvent.setup();
  const header = () => screen.getByRole('heading', { name: 'Run ' + run.id }).closest('header')!;
  try {
    await openInspector(run.id);
    expect(await within(header()).findByText(INPUT_GUIDANCE)).toBeVisible();

    // The browser loses its network: the inspector keeps the run it last read.
    setBrowserOnline(api, false);
    const warning = await screen.findByRole('group', { name: 'Run connection lost' });
    expect(screen.getByText(STALE)).toBeVisible();
    expect(badge(header())).toHaveAttribute('data-status', 'waiting');
    expect(within(header()).getByText(INPUT_GUIDANCE)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Submit input' })).toBeDisabled();

    // Closing the optional warning keeps the guidance and its lasting qualification.
    await user.click(within(warning).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: 'Run connection lost' })).toBeNull();
    expect(within(header()).getByText(INPUT_GUIDANCE)).toBeVisible();
    expect(screen.getByText(STALE)).toBeVisible();

    // The network returns and the run is read again: the qualification clears and the
    // confirmed wait keeps its guidance.
    setBrowserOnline(api, true);
    await waitFor(() => expect(screen.queryByText(STALE)).toBeNull());
    expect(within(header()).getByText(INPUT_GUIDANCE)).toBeVisible();

    // A fresh record that has moved on removes the guidance and the form.
    const { waiting: _wait, ...rest } = run;
    api.runs.set(run.id, { ...rest, status: 'running', lastEventSeq: 5 });
    const woken = event(run.id, 5, 'run.woken', { nodeId: 'ask', reason: 'input' });
    // The run is read again after the streamed wake, as after every batch.
    act(() => api.pushEvent(run.id, woken));
    await waitFor(() => expect(badge(header())).toHaveAttribute('data-status', 'running'), {
      timeout: 5000,
    });
    expect(within(header()).queryByText(GUIDANCE)).toBeNull();
    expect(screen.queryByRole('form', { name: 'Submit input' })).toBeNull();
  } finally {
    if (api.offline) setBrowserOnline(api, true);
    view.unmount();
  }
});

it('an updating header withholds wait guidance while the signal form still names its target', async () => {
  const api = new FakeApi();
  const run = parkedRun(api, DEPLOY_WAIT, { currentNodeId: 'hold' });
  const reads = heldRunReads(api, run.id);
  const view = renderApp('/runs/' + run.id, api);
  try {
    const { header, timeline } = await openInspector(run.id);
    expect(await within(header).findByText(DEPLOY_GUIDANCE)).toBeVisible();
    await within(timeline).findByText('#4');

    // Paused and resumed elsewhere while this view's reads of the record are held.
    reads.state.blocking = true;
    act(() => {
      api.pushEvent(run.id, event(run.id, 5, 'run.paused', { actor }));
      api.pushEvent(run.id, event(run.id, 6, 'run.resumed', { actor }));
    });
    await within(timeline).findByText('#6');
    await within(header).findByText('Updating status…');
    expect(badge(header)).toBeNull();
    expect(within(header).queryByText(GUIDANCE)).toBeNull();
    expect(within(header).queryByText('at hold')).toBeNull();
    const form = screen.getByRole('region', { name: SIGNAL_FORM });
    expect(within(form).getByRole('heading', { name: SIGNAL_FORM })).toBeVisible();
    expect(within(form).getByRole('button', { name: 'Send signal' })).toBeInTheDocument();

    // The resume went back to the same wait; once the record catches up, the guidance returns.
    api.runs.set(run.id, { ...run, lastEventSeq: 6 });
    reads.release();
    await waitFor(() => expect(within(header).getByText(DEPLOY_GUIDANCE)).toBeVisible());
    expect(badge(header)).toHaveAttribute('data-status', 'waiting');
  } finally {
    reads.release();
    view.unmount();
  }
});

/** The run pauses at #5, after its wait at #4. */
const PAUSE = (id: string) => [event(id, 5, 'run.paused', { actor })];

it.each([
  { name: 'a pause', browse: false, status: 'paused', observed: PAUSE },
  {
    name: 'an answer that wakes it',
    browse: false,
    status: 'running',
    observed: (id: string) => [
      event(id, 5, 'input.received', { nodeId: 'ask', payload: { note: 'ok' } }),
      event(id, 6, 'run.woken', { nodeId: 'ask', reason: 'input', payload: { note: 'ok' } }),
    ],
  },
  {
    name: 'a pause while history is browsed',
    browse: true,
    status: 'paused',
    observed: PAUSE,
  },
] as const)(
  'the run header withholds input guidance after $name the record has not caught up with',
  async ({ browse, status, observed }) => {
    const api = new FakeApi();
    const run = parkedRun(api, INPUT_WAIT, { currentNodeId: 'ask' });
    const reads = heldRunReads(api, run.id);
    const view = renderApp('/runs/' + run.id, api);
    try {
      const { header, timeline } = await openInspector(run.id);
      expect(await within(header).findByText(INPUT_GUIDANCE)).toBeVisible();
      await within(timeline).findByText('#4');
      if (browse) {
        // Moving to a Timeline row stops following, as browsing its history does.
        act(() =>
          within(timeline)
            .getByRole('button', { name: /run\.waiting/ })
            .focus(),
        );
        await screen.findByText(/Following paused\./);
      }

      // Seen while this view's reads of the record are held: the record still says waiting.
      reads.state.blocking = true;
      const events = observed(run.id);
      const last = events.at(-1)!.seq;
      const { waiting: _wait, ...rest } = run;
      // A paused run keeps its wait for resume; a woken one has moved on from it.
      api.runs.set(
        run.id,
        status === 'paused'
          ? { ...run, status, lastEventSeq: last }
          : { ...rest, status, lastEventSeq: last },
      );
      act(() => {
        for (const next of events) api.pushEvent(run.id, next);
      });
      // The Timeline counts every event this view has acknowledged, kept in its window or not.
      await screen.findByRole('heading', { name: new RegExp(`^Timeline \\(${last} events,`) });
      await waitFor(() => expect(within(header).queryByText(GUIDANCE)).toBeNull());
      // Neither event is a lifecycle marker: the badge, position and form still follow the record.
      expect(badge(header)).toHaveAttribute('data-status', 'waiting');
      expect(within(header).getByText('at ask')).toBeVisible();
      expect(screen.getByRole('button', { name: 'Submit input' })).toBeEnabled();

      reads.release();
      await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', status));
      expect(within(header).queryByText(GUIDANCE)).toBeNull();
    } finally {
      reads.release();
      view.unmount();
    }
  },
);

it('a queued run keeps its existing status without wait guidance', async () => {
  const api = new FakeApi();
  const run = api.addRun({ status: 'queued', lastEventSeq: 1 });
  api.pushEvent(run.id, event(run.id, 1, 'run.queued', queuedFields()));
  const view = renderApp('/runs/' + run.id, api);
  try {
    const heading = await screen.findByRole('heading', { name: 'Run ' + run.id });
    const header = heading.closest('header')!;
    await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', 'queued'));
    expect(badge(header)).toHaveTextContent(/^queued$/);
    expect(within(header).queryByText(GUIDANCE)).toBeNull();
  } finally {
    view.unmount();
  }
});

const FAILURE: NonNullable<RunRecord['failure']> = {
  code: 'INTERNAL_ERROR',
  message: 'boom',
  resumable: false,
};

it.each([
  {
    status: 'succeeded',
    outcome: (id: string) =>
      event(id, 3, 'run.finished', { status: 'succeeded', outcome: 'success' }),
  },
  {
    status: 'failed',
    outcome: (id: string) => event(id, 3, 'run.failed', { failure: FAILURE }),
  },
  {
    status: 'cancelled',
    outcome: (id: string) => event(id, 3, 'run.cancelled', {}),
  },
  {
    status: 'exhausted',
    outcome: (id: string) =>
      event(id, 3, 'run.finished', { status: 'exhausted', outcome: 'exhausted' }),
  },
] as const)(
  'a $status run keeps its recorded status and last node without wait guidance',
  async ({ status, outcome }) => {
    const api = new FakeApi();
    const run = startedRun(api, {
      status,
      lastEventSeq: 3,
      currentNodeId: 'done',
      ...(status === 'failed' ? { failure: FAILURE } : {}),
    });
    api.pushEvent(run.id, outcome(run.id));
    const view = renderApp('/runs/' + run.id, api);
    try {
      const { header } = await openInspector(run.id);
      expect(await within(header).findByText('Last node in run record: done')).toBeVisible();
      expect(badge(header)).toHaveAttribute('data-status', status);
      expect(badge(header)).toHaveTextContent(new RegExp(`^${status}$`));
      expect(within(header).queryByText(UPDATED)).toBeNull();
      expect(within(header).queryByText(GUIDANCE)).toBeNull();
    } finally {
      view.unmount();
    }
  },
);

it('a waiting record without its wait says the details are unavailable', async () => {
  const api = new FakeApi();
  const run = startedRun(api, { status: 'waiting' });
  const view = renderApp('/runs/' + run.id, api);
  try {
    const { header } = await openInspector(run.id);
    expect(await within(header).findByText(MISSING_DETAILS)).toBeVisible();
    expect(screen.getAllByText(MISSING_DETAILS)).toHaveLength(1);
    expect(badge(header)).toHaveAttribute('data-status', 'waiting');
    // No current node and no wait to place it: the header claims no position.
    expect(within(header).queryByText(/^at /)).toBeNull();
  } finally {
    view.unmount();
  }
});

it('a confirmed timer wait without a current node takes its header position from the wait', async () => {
  const until = '2026-12-03T12:00:00.000Z';
  const api = new FakeApi();
  const run = parkedRun(api, {
    waitId: 'nap-wait',
    nodeId: 'nap',
    kind: 'timer',
    until,
    startedSeq: 3,
  });
  const words = `Waiting for timer. It is set for ${local(until)}. The run continues automatically when it fires.`;
  const view = renderApp('/runs/' + run.id, api);
  try {
    const { header } = await openInspector(run.id);
    expect(await within(header).findByText(words)).toBeVisible();
    expect(within(header).getByText('at nap')).toBeVisible();
  } finally {
    view.unmount();
  }
});

it('the run header keeps a timer wait explained through a signal that wakes nothing while history is browsed and the connection is lost', async () => {
  const until = '2026-12-03T12:00:00.000Z';
  const api = new FakeApi();
  const run = parkedRun(
    api,
    { waitId: 'nap-wait', nodeId: 'nap', kind: 'timer', until, startedSeq: 3 },
    { currentNodeId: 'nap' },
  );
  const words = `Waiting for timer. It is set for ${local(until)}. The run continues automatically when it fires.`;
  const reads = heldRunReads(api, run.id);
  const view = renderApp('/runs/' + run.id, api);
  const header = () => screen.getByRole('heading', { name: 'Run ' + run.id }).closest('header')!;
  try {
    const { timeline } = await openInspector(run.id);
    expect(await within(header()).findByText(words)).toBeVisible();
    await within(timeline).findByText('#4');
    // Moving to a Timeline row stops following, as browsing its history does.
    act(() =>
      within(timeline)
        .getByRole('button', { name: /run\.waiting/ })
        .focus(),
    );
    await screen.findByText(/Following paused\./);

    // A signal no wait matches is recorded without waking the timer. This view's reads of the
    // record are held, so the waiting record stays the one on screen.
    reads.state.blocking = true;
    api.runs.set(run.id, { ...run, lastEventSeq: 5 });
    act(() => api.pushEvent(run.id, event(run.id, 5, 'signal.received', { name: 'other' })));
    await screen.findByRole('heading', { name: /^Timeline \(5 events,/ });
    expect(within(header()).getByText(words)).toBeVisible();

    // The connection is then lost: the unchanged wait keeps its explanation beside the warning.
    setBrowserOnline(api, false);
    expect(await screen.findByText(STALE)).toBeVisible();
    expect(badge(header())).toHaveAttribute('data-status', 'waiting');
    expect(within(header()).getByText(words)).toBeVisible();
  } finally {
    if (api.offline) setBrowserOnline(api, true);
    reads.release();
    view.unmount();
  }
});

it('the run header withholds input guidance once the waiting record shows a requested cancellation', async () => {
  const api = new FakeApi();
  // Claimed and recorded before the cancellation itself is: the record still says waiting.
  const run = parkedRun(api, INPUT_WAIT, {
    currentNodeId: 'ask',
    lastEventSeq: 5,
    cancelRequestedAt: '2026-12-03T12:00:00.000Z',
  });
  api.pushEvent(run.id, event(run.id, 5, 'run.cancel_requested', { actor }));
  const view = renderApp('/runs/' + run.id, api);
  try {
    const { header, timeline } = await openInspector(run.id);
    await within(timeline).findByText('#5');
    await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', 'waiting'));
    expect(within(header).getByText('at ask')).toBeVisible();
    expect(within(header).queryByText(GUIDANCE)).toBeNull();
    // Only the explanation is withheld: the form and its action are as they were.
    expect(screen.getByRole('button', { name: 'Submit input' })).toBeEnabled();
  } finally {
    view.unmount();
  }
});

it('the run header keeps input guidance withheld after later events displace the wake from the retained live window', async () => {
  const api = new FakeApi();
  const run = parkedRun(api, INPUT_WAIT, { currentNodeId: 'ask' });
  // Every event recording this answer takes more than half of the retained window's byte budget
  // (two bytes a character), so no two of them are kept together.
  const note = 'n'.repeat(MAX_HISTORY_BYTES / 4);
  const reads = heldRunReads(api, run.id);
  const view = renderApp('/runs/' + run.id, api);
  try {
    const { header, timeline } = await openInspector(run.id);
    expect(await within(header).findByText(INPUT_GUIDANCE)).toBeVisible();
    await within(timeline).findByText('#4');

    // Answered while this view's reads of the record are held: the record still says waiting.
    reads.state.blocking = true;
    const { waiting: _wait, ...rest } = run;
    api.runs.set(run.id, { ...rest, status: 'running', lastEventSeq: 7 });
    act(() => {
      api.pushEvent(
        run.id,
        event(run.id, 5, 'input.received', { nodeId: 'ask', payload: { note } }),
      );
      api.pushEvent(
        run.id,
        event(run.id, 6, 'run.woken', { nodeId: 'ask', reason: 'input', payload: { note } }),
      );
    });
    await within(timeline).findByRole('button', { name: /run\.woken/ });
    await waitFor(() => expect(within(header).queryByText(GUIDANCE)).toBeNull());

    // The node's completion records the answer again and displaces the wake from the window.
    act(() =>
      api.pushEvent(
        run.id,
        event(run.id, 7, 'node.finished', {
          nodeId: 'ask',
          durationMs: 1,
          patch: [{ op: 'add', path: '/vars/note', value: note }],
        }),
      ),
    );
    await screen.findByRole('heading', { name: /^Timeline \(7 events,/ });
    expect(within(timeline).queryByRole('button', { name: /run\.woken/ })).toBeNull();
    expect(badge(header)).toHaveAttribute('data-status', 'waiting');
    expect(within(header).queryByText(GUIDANCE)).toBeNull();
  } finally {
    reads.release();
    view.unmount();
  }
});

it('the run header keeps input guidance withheld on Timeline focus while the waiting record has the wake’s sequence', async () => {
  const api = new FakeApi();
  // The engine appends a wake before it projects the record's status, so a record read in between
  // still says waiting at the wake's own sequence.
  const run = parkedRun(api, INPUT_WAIT, { currentNodeId: 'ask', lastEventSeq: 6 });
  const answer = { note: 'ok' };
  api.pushEvent(run.id, event(run.id, 5, 'input.received', { nodeId: 'ask', payload: answer }));
  api.pushEvent(
    run.id,
    event(run.id, 6, 'run.woken', { nodeId: 'ask', reason: 'input', payload: answer }),
  );
  const view = renderApp('/runs/' + run.id, api);
  try {
    const { header, timeline } = await openInspector(run.id);
    const woken = await within(timeline).findByRole('button', { name: /run\.woken/ });
    await waitFor(() => expect(badge(header)).toHaveAttribute('data-status', 'waiting'));
    expect(within(header).queryByText(GUIDANCE)).toBeNull();

    // Moving to the wake's row stops following, as browsing its history does.
    act(() => woken.focus());
    await screen.findByText(/Following paused\./);
    expect(badge(header)).toHaveAttribute('data-status', 'waiting');
    expect(within(header).queryByText(GUIDANCE)).toBeNull();
  } finally {
    view.unmount();
  }
});
