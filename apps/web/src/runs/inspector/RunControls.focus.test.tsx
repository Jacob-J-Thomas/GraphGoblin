import { runs, type RunSnapshot } from '@graphgoblin/api-client';
import { QueryClient } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { event, FakeApi, problem, queuedFields } from '../../__fixtures__/fake-api.js';
import { createAppClient } from '../../api/context.js';
import { Providers } from '../../app/bootstrap.js';
import { RunControls, type WriteGate } from './RunControls.js';

/** A running run as the API reads it, with a client and cache of its own. */
async function setup() {
  const api = new FakeApi();
  const record = api.addRun({ status: 'running', lastEventSeq: 2, currentNodeId: 'work' });
  api.pushEvent(record.id, event(record.id, 1, 'run.queued', queuedFields()));
  api.pushEvent(record.id, event(record.id, 2, 'run.started', { attempt: 1 }));
  const client = createAppClient('http://graphgoblin.test', api.fetch);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return { api, client, queryClient, run: await runs.get(client, record.id) };
}

type Fixture = Awaited<ReturnType<typeof setup>>;

interface ViewProps {
  readonly run: RunSnapshot;
  readonly availability: WriteGate;
  /** Whether the view hands the controls its heading as their focus anchor, as the inspector does. */
  readonly anchored?: boolean;
}

/** The run controls under a focusable run heading, beside a field of the page's own. */
function View({ run, availability, anchored = true }: ViewProps) {
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <>
      <h1 ref={heading} tabIndex={-1}>
        Run {run.id}
      </h1>
      <label>
        Note <input />
      </label>
      {anchored ? (
        <RunControls run={run} availability={availability} focusAnchor={heading} />
      ) : (
        <RunControls run={run} availability={availability} />
      )}
    </>
  );
}

function renderControls(fixture: Fixture, props: ViewProps) {
  const tree = (next: ViewProps) => (
    <Providers client={fixture.client} queryClient={fixture.queryClient}>
      <MemoryRouter>
        <View {...next} />
      </MemoryRouter>
    </Providers>
  );
  const view = render(tree(props));
  return {
    update: (next: ViewProps) => view.rerender(tree(next)),
    unmount: () => {
      view.unmount();
      fixture.queryClient.clear();
    },
  };
}

/** The gate a view issues while its run is current; each call is a new one, as after a reconnect. */
const currentGate = (): WriteGate => ({ blocked: undefined, open: () => true, shown: () => true });

/** The gate a view issues while its run is last observed. */
const lostGate = (): WriteGate => ({
  blocked: 'This browser is offline.',
  open: () => false,
  shown: () => true,
});

const pause = () => screen.getByRole('button', { name: /Pause/ });
const heading = (run: RunSnapshot) => screen.getByRole('heading', { name: 'Run ' + run.id });
const feedback = () => document.querySelector<HTMLElement>('[data-run-command-feedback]');

describe('run controls keep keyboard focus on a visible place (#620)', () => {
  it('hands focus from a command an outage hides to the run heading, and keeps it there through reconnection', async () => {
    const fixture = await setup();
    const { run } = fixture;
    const view = renderControls(fixture, { run, availability: currentGate() });
    try {
      act(() => pause().focus());
      expect(pause()).toHaveFocus();

      view.update({ run, availability: lostGate() });
      expect(screen.queryByRole('button', { name: /Pause/ })).toBeNull();
      expect(heading(run)).toHaveFocus();
      // The feedback line has no guidance to show, so it stays hidden and takes no focus.
      expect(feedback()).toHaveClass('sr-only');
      expect(feedback()).not.toHaveFocus();

      // Read again under a new gate, the commands return and take no focus back.
      view.update({ run, availability: currentGate() });
      expect(pause()).toBeEnabled();
      expect(heading(run)).toHaveFocus();
    } finally {
      view.unmount();
    }
  });

  it('hands focus to the run heading when a newer run status stops offering the focused command', async () => {
    const fixture = await setup();
    const { run } = fixture;
    const gate = currentGate();
    const view = renderControls(fixture, { run, availability: gate });
    try {
      act(() => pause().focus());
      view.update({ run: { ...run, status: 'paused' }, availability: gate });
      expect(screen.queryByRole('button', { name: /Pause/ })).toBeNull();
      expect(heading(run)).toHaveFocus();

      const cancel = screen.getByRole('button', { name: /Cancel run/ });
      act(() => cancel.focus());
      view.update({ run: { ...run, status: 'cancelled' }, availability: gate });
      expect(screen.queryByRole('button', { name: /Cancel run/ })).toBeNull();
      expect(heading(run)).toHaveFocus();
      expect(feedback()).not.toHaveFocus();
    } finally {
      view.unmount();
    }
  });

  it('leaves focus held by another field or an open review where it is', async () => {
    const fixture = await setup();
    const { run } = fixture;
    const user = userEvent.setup();
    const view = renderControls(fixture, { run, availability: currentGate() });
    try {
      const note = screen.getByLabelText('Note');
      act(() => note.focus());
      view.update({ run, availability: lostGate() });
      expect(screen.queryByRole('button', { name: /Pause/ })).toBeNull();
      expect(note).toHaveFocus();
      const gate = currentGate();
      view.update({ run, availability: gate });
      expect(note).toHaveFocus();

      // Focus inside the open Replay review stays there while the run's status removes Pause.
      await user.click(screen.getByRole('button', { name: 'Replay...' }));
      const review = await screen.findByRole('dialog', { name: 'Replay as a new run' });
      const node = within(review).getByLabelText('Replay from node');
      act(() => node.focus());
      view.update({ run: { ...run, status: 'paused' }, availability: gate });
      expect(screen.queryByRole('button', { name: /Pause/ })).toBeNull();
      expect(node).toHaveFocus();
    } finally {
      view.unmount();
    }
  });

  it('returns focus to the run heading when an outage closes the Replay review', async () => {
    const fixture = await setup();
    const { run } = fixture;
    const user = userEvent.setup();
    const view = renderControls(fixture, { run, availability: currentGate() });
    try {
      await user.click(screen.getByRole('button', { name: 'Replay...' }));
      await screen.findByRole('dialog', { name: 'Replay as a new run' });

      view.update({ run, availability: lostGate() });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(screen.queryByRole('button', { name: 'Replay...' })).toBeNull();
      await waitFor(() => expect(heading(run)).toHaveFocus());
      expect(feedback()).not.toHaveFocus();

      // Read again, Replay... returns and takes no focus back.
      view.update({ run, availability: currentGate() });
      expect(screen.getByRole('button', { name: 'Replay...' })).toBeEnabled();
      expect(heading(run)).toHaveFocus();
    } finally {
      view.unmount();
    }
  });

  it('returns focus from a closed command failure to the run heading while the commands are hidden and the feedback line is empty', async () => {
    const fixture = await setup();
    const { run } = fixture;
    fixture.api.override('POST /runs/:id/pause', () =>
      problem(409, 'RUN_NOT_PAUSABLE', 'This run cannot be paused now.'),
    );
    const user = userEvent.setup();
    const view = renderControls(fixture, { run, availability: currentGate() });
    try {
      await user.click(pause());
      const failure = await screen.findByRole('group', { name: 'Run command failure' });

      view.update({ run, availability: lostGate() });
      expect(screen.queryByRole('button', { name: 'Replay...' })).toBeNull();
      expect(failure).toBeInTheDocument();
      // A refusal gives the feedback line no guidance: it stays hidden.
      expect(feedback()).toHaveClass('sr-only');

      await user.click(within(failure).getByRole('button', { name: 'Dismiss notice' }));
      expect(screen.queryByRole('group', { name: 'Run command failure' })).toBeNull();
      expect(heading(run)).toHaveFocus();
      expect(feedback()).not.toHaveFocus();
    } finally {
      view.unmount();
    }
  });

  it('without a focus anchor, gives focus to the feedback line, which shows itself while it holds focus', async () => {
    const fixture = await setup();
    const { run } = fixture;
    const user = userEvent.setup();
    const view = renderControls(fixture, { run, availability: currentGate(), anchored: false });
    try {
      act(() => pause().focus());
      view.update({ run, availability: lostGate(), anchored: false });
      expect(screen.queryByRole('button', { name: /Pause/ })).toBeNull();
      expect(feedback()).toHaveFocus();
      expect(heading(run)).not.toHaveFocus();
      // Hidden only while unfocused, it draws the shared focus ring while it holds focus.
      expect(feedback()).toHaveClass(
        'sr-only',
        'focus:not-sr-only',
        'focus-visible:outline-2',
        'focus-visible:outline-focus',
      );

      // A Replay review an outage closes returns focus to it too.
      view.update({ run, availability: currentGate(), anchored: false });
      await user.click(screen.getByRole('button', { name: 'Replay...' }));
      await screen.findByRole('dialog', { name: 'Replay as a new run' });
      view.update({ run, availability: lostGate(), anchored: false });
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await waitFor(() => expect(feedback()).toHaveFocus());
    } finally {
      view.unmount();
    }
  });
});
