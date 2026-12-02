import { act, fireEvent, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FakeApi, problem } from '../__fixtures__/fake-api.js';
import { renderApp, renderWith } from '../__fixtures__/render.js';
import { runs } from '@graphgoblin/api-client';
import { createAppClient } from '../api/context.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { RunControls } from './inspector/RunControls.js';
import type { RunRecord, RunRecovery } from '@graphgoblin/contracts';
import { RecoveryCommandSchema } from '@graphgoblin/contracts';
function fixture() {
  const api = new FakeApi();
  const run = api.addRun({ status: 'failed' });
  const recovery: RunRecovery = {
    observedSeq: 7,
    resume: { allowed: true },
    replayDefault: {
      allowed: false,
      code: 'REPLAY_NODE_NOT_REACHED',
      message: 'Server says this node was not reached.',
    },
    replay: [
      { nodeId: 'done', label: 'Done', action: { allowed: true }, effects: [] },
      {
        nodeId: 'missing',
        label: 'Missing',
        effects: [],
        action: {
          allowed: false,
          code: 'REPLAY_NODE_NOT_REACHED',
          message: 'Server says this node was not reached.',
        },
      },
    ],
  };
  api.recovery.set(run.id, recovery);
  return { api, run, recovery };
}
describe('server-owned recovery controls (#256)', () => {
  it('names repeated work and requires explicit consent for a path into the current uncertain script', async () => {
    const { api, run, recovery } = fixture();
    const user = userEvent.setup();
    recovery.scriptConsent = { failureSeq: 7, nodeId: 'script' };
    recovery.replay.push({
      nodeId: 'begin',
      label: 'Beginning',
      action: {
        allowed: false,
        code: 'SCRIPT_CONSENT_REQUIRED',
        message: 'This path runs the current uncertain script again.',
      },
      effects: [
        { nodeId: 'script', label: 'Write marker', kind: 'script' },
        { nodeId: 'infer', label: 'Think', kind: 'inference' },
        { nodeId: 'sub', label: 'Child', kind: 'subloop' },
        { nodeId: 'exit', label: 'Return', kind: 'delivery' },
      ],
    });
    renderApp(`/runs/${run.id}`, api);
    await user.click(await screen.findByRole('button', { name: 'Replay...' }));
    const dialog = screen.getByRole('dialog', { name: 'Replay as a new run' });
    await user.selectOptions(within(dialog).getByLabelText('Replay from node'), 'begin');
    expect(within(dialog).getByRole('list', { name: 'Work that can run again' })).toHaveTextContent(
      'Think (infer): provider turn',
    );
    expect(dialog).toHaveTextContent('Write marker (script): script');
    expect(dialog).toHaveTextContent('Child (sub): child run');
    expect(dialog).toHaveTextContent('Return (exit): delivery');
    expect(within(dialog).getByRole('button', { name: 'Create replay run' })).toBeDisabled();
    expect(api.callsTo('POST', `/runs/${run.id}/replay`)).toHaveLength(0);
    await user.click(within(dialog).getByRole('checkbox', { name: /I explicitly allow/ }));
    await user.click(within(dialog).getByRole('button', { name: 'Create replay run' }));
    await waitFor(() => expect(api.callsTo('POST', `/runs/${run.id}/replay`)).toHaveLength(1));
    expect(api.callsTo('POST', `/runs/${run.id}/replay`)[0]!.body).toEqual({
      nodeId: 'begin',
      observedSeq: 7,
      retryUncertainScript: true,
    });
  });
  it('renders the server refusal and links its exact owning parent accessibly', async () => {
    const { api, run, recovery } = fixture();
    const parent = api.addRun({ status: 'failed' });
    recovery.resume = {
      allowed: false,
      code: 'PARENT_RECOVERY_REQUIRED',
      message: `Recover the exact parent ${parent.id}.`,
      parentRunId: parent.id,
    };
    renderApp(`/runs/${run.id}`, api);
    const resume = await screen.findByRole('button', { name: 'Resume' });
    expect(resume).toBeDisabled();
    expect(resume).toHaveAccessibleDescription(expect.stringContaining(parent.id));
    expect(screen.getByRole('link', { name: `Open parent ${parent.id}` })).toHaveAttribute(
      'href',
      `/runs/${parent.id}`,
    );
    expect(api.callsTo('POST', `/runs/${run.id}/resume`)).toHaveLength(0);
  });
  it('Resume sends the reviewed sequence and stays on the existing run', async () => {
    const { api, run } = fixture();
    const user = userEvent.setup();
    renderApp(`/runs/${run.id}`, api);
    await user.click(await screen.findByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(api.callsTo('POST', `/runs/${run.id}/resume`)).toHaveLength(1));
    expect(api.callsTo('POST', `/runs/${run.id}/resume`)[0]!.body).toEqual({ observedSeq: 7 });
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(run.id);
  });
  it('keeps the second click in one intent even when a new eligible failure has already rendered', async () => {
    const { api, run, recovery } = fixture();
    const user = userEvent.setup();
    let currentSeq = recovery.observedSeq;
    let accepted = 0;
    api.override('POST /runs/:id/resume', (call) => {
      const command = RecoveryCommandSchema.parse(call.body);
      if (command.observedSeq !== currentSeq)
        return problem(409, 'RECOVERY_STALE', 'The run changed since it was shown.');
      accepted++;
      currentSeq++;
      const failedAgain: RunRecord = {
        ...run,
        status: 'failed',
        lastEventSeq: currentSeq,
        failure: {
          code: 'HARNESS_QUOTA_EXHAUSTED',
          message: 'Failure after first continuation',
          resumable: true,
        },
      };
      api.runs.set(run.id, failedAgain);
      api.recovery.set(run.id, { ...recovery, observedSeq: currentSeq });
      return new Response(JSON.stringify(failedAgain), {
        headers: { 'content-type': 'application/json' },
      });
    });
    renderApp(`/runs/${run.id}`, api);
    await user.click(await screen.findByRole('button', { name: 'Resume' }));
    expect(
      await screen.findByRole('region', { name: 'Failed: HARNESS_QUOTA_EXHAUSTED' }),
    ).toHaveTextContent(/Failure after first continuation/);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled());
    // DOM click count 2 is still the original pointer intent, rather than a new review of this failure.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Resume' }), { detail: 2 });
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resume' })).toBeEnabled());
    expect(accepted).toBe(1);
    expect(currentSeq).toBe(8);
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(run.id);
    screen.getByRole('button', { name: 'Resume' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(accepted).toBe(2));
  });
  it('Replay explains unavailable selections, cancels without work and freezes its reviewed sequence', async () => {
    const { api, run, recovery } = fixture();
    const user = userEvent.setup();
    api.override('POST /runs/:id/replay', () =>
      problem(409, 'RECOVERY_STALE', 'The run changed since it was shown.'),
    );
    renderApp(`/runs/${run.id}`, api);
    await user.click(await screen.findByRole('button', { name: 'Replay...' }));
    let dialog = screen.getByRole('dialog', { name: 'Replay as a new run' });
    await user.selectOptions(within(dialog).getByLabelText('Replay from node'), 'missing');
    expect(within(dialog).getByRole('button', { name: 'Create replay run' })).toBeDisabled();
    expect(within(dialog).getByText('Server says this node was not reached.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(api.callsTo('POST', `/runs/${run.id}/replay`)).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Replay...' }));
    dialog = screen.getByRole('dialog', { name: 'Replay as a new run' });
    api.recovery.set(run.id, { ...recovery, observedSeq: 8 });
    await user.click(within(dialog).getByRole('button', { name: 'Create replay run' }));
    await waitFor(() => expect(api.callsTo('POST', `/runs/${run.id}/replay`)).toHaveLength(1));
    expect(api.callsTo('POST', `/runs/${run.id}/replay`)[0]!.body).toEqual({
      nodeId: 'done',
      observedSeq: 7,
    });
    expect(
      await within(dialog).findByRole('group', { name: 'Run command failure' }),
    ).toHaveTextContent('changed since it was shown');
    expect(screen.getAllByRole('group', { name: 'Run command failure' })).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

/** Controlled jsdom modal membership, matching the shared core's fixture; not native AT proof. */
function modelModalMembership() {
  const matches = Element.prototype.matches;
  return vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
    this: Element,
    selector: string,
  ) {
    if (selector === ':modal') {
      return (
        this instanceof HTMLDialogElement && this.open && this.getAttribute('aria-modal') === 'true'
      );
    }
    return matches.call(this, selector);
  });
}

function commandChannel(kind: 'polite' | 'assertive'): HTMLElement {
  const channel = document.querySelector<HTMLElement>('[data-notice-channel="' + kind + '"]');
  if (!channel) throw new Error('The real shared NoticeAnnouncer must be mounted.');
  return channel;
}

describe('RunControls notice ownership (#626)', () => {
  it('dismisses only the modal failure, preserving consent, selection, mutation and requests across its move to the page, then shows a new identical attempt', async () => {
    const { api, run, recovery } = fixture();
    recovery.scriptConsent = { failureSeq: 7, nodeId: 'script' };
    recovery.replay.push({
      nodeId: 'begin',
      label: 'Beginning',
      action: {
        allowed: false,
        code: 'SCRIPT_CONSENT_REQUIRED',
        message: 'This path runs the current uncertain script again.',
      },
      effects: [{ nodeId: 'script', label: 'Write marker', kind: 'script' }],
    });
    api.override('POST /runs/:id/replay', () =>
      problem(409, 'RECOVERY_STALE', 'The run changed since it was shown.'),
    );
    const snapshot = await runs.get(createAppClient('http://graphgoblin.test', api.fetch), run.id);
    const modalMembership = modelModalMembership();
    const view = renderWith(
      <>
        <RunControls run={snapshot} />
        <NoticeAnnouncer />
      </>,
      '/runs/' + run.id,
      api,
    );
    const user = userEvent.setup();
    const invalidations = vi.spyOn(view.queryClient, 'invalidateQueries');
    const added: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        if (record.type === 'characterData') added.push(record.target.textContent ?? '');
        for (const node of record.addedNodes) added.push(node.textContent ?? '');
      }
    });
    try {
      await user.click(screen.getByRole('button', { name: 'Replay...' }));
      const dialog = screen.getByRole('dialog', { name: 'Replay as a new run' });
      const select = within(dialog).getByLabelText('Replay from node');
      await user.selectOptions(select, 'begin');
      const consent = within(dialog).getByRole('checkbox', { name: /I explicitly allow/ });
      await user.click(consent);
      await user.click(within(dialog).getByRole('button', { name: 'Create replay run' }));
      const failure = await within(dialog).findByRole('group', { name: 'Run command failure' });
      expect(failure).toHaveAttribute('data-notice', 'error');
      expect(failure).toHaveTextContent('The run changed since it was shown. (RECOVERY_STALE)');
      await waitFor(() =>
        expect(commandChannel('assertive')).toHaveTextContent(
          'The run changed since it was shown. (RECOVERY_STALE)',
        ),
      );
      const said = commandChannel('assertive').firstElementChild;
      expect(commandChannel('assertive').children).toHaveLength(1);
      expect(dialog).toContainElement(
        document.querySelector<HTMLElement>('[data-notice-announcer]'),
      );
      expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
      expect(screen.getAllByRole('group', { name: 'Run command failure' })).toHaveLength(1);
      const outcome = view.queryClient.getMutationCache().getAll().at(-1)?.state;
      expect(outcome?.status).toBe('error');
      const calls = api.calls.length;
      const refreshes = invalidations.mock.calls.length;
      observer.observe(commandChannel('assertive'), {
        subtree: true,
        childList: true,
        characterData: true,
      });
      within(failure).getByRole('button', { name: 'Dismiss notice' }).focus();
      await user.keyboard('{Enter}');
      await act(() => Promise.resolve());
      expect(added).toEqual([]);
      observer.disconnect();
      expect(commandChannel('assertive')).toBeEmptyDOMElement();
      expect(screen.queryByRole('group', { name: 'Run command failure' })).toBeNull();
      expect(dialog).toBeVisible();
      expect(select).toHaveValue('begin');
      expect(select).toHaveAccessibleDescription(
        'This path runs the current uncertain script again.',
      );
      expect(consent).toBeChecked();
      expect(within(dialog).getByRole('button', { name: 'Create replay run' })).toBeEnabled();
      expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
      expect(view.queryClient.getMutationCache().getAll().at(-1)?.state).toBe(outcome);
      expect(api.calls).toHaveLength(calls);
      expect(invalidations).toHaveBeenCalledTimes(refreshes);
      expect(api.callsTo('POST', '/runs/' + run.id + '/replay')).toHaveLength(1);
      expect(api.callsTo('POST', '/runs/' + run.id + '/replay')[0]!.body).toEqual({
        nodeId: 'begin',
        observedSeq: 7,
        retryUncertainScript: true,
      });
      expect(screen.getByTestId('location')).toHaveTextContent('/runs/' + run.id);

      // Closing the real review moves the same outcome to the page; dismissal survives.
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByRole('group', { name: 'Run command failure' })).toBeNull();
      expect(commandChannel('assertive')).toBeEmptyDOMElement();
      expect(view.queryClient.getMutationCache().getAll().at(-1)?.state).toBe(outcome);
      expect(screen.getByRole('button', { name: 'Replay...' })).toHaveFocus();

      // Only another deliberate review and command can replace that dismissed occurrence.
      await user.click(screen.getByRole('button', { name: 'Replay...' }));
      const again = screen.getByRole('dialog', { name: 'Replay as a new run' });
      await user.selectOptions(within(again).getByLabelText('Replay from node'), 'begin');
      expect(within(again).getByRole('checkbox')).not.toBeChecked();
      await user.click(within(again).getByRole('checkbox'));
      await user.click(within(again).getByRole('button', { name: 'Create replay run' }));
      expect(
        await within(again).findByRole('group', { name: 'Run command failure' }),
      ).toHaveTextContent('The run changed since it was shown. (RECOVERY_STALE)');
      await waitFor(() =>
        expect(commandChannel('assertive')).toHaveTextContent(
          'The run changed since it was shown. (RECOVERY_STALE)',
        ),
      );
      expect(commandChannel('assertive').firstElementChild).not.toBe(said);
      expect(commandChannel('assertive').children).toHaveLength(1);
      expect(api.callsTo('POST', '/runs/' + run.id + '/replay')).toHaveLength(2);
      expect(api.callsTo('POST', '/runs/' + run.id + '/replay')[1]!.body).toEqual({
        nodeId: 'begin',
        observedSeq: 7,
        retryUncertainScript: true,
      });
    } finally {
      observer.disconnect();
      view.unmount();
      invalidations.mockRestore();
      modalMembership.mockRestore();
    }
  });

  it('hands a visible failure from Replay to the page with one unchanged announcement and returns notice-close focus to the real trigger', async () => {
    const { api, run } = fixture();
    api.override('POST /runs/:id/replay', () =>
      problem(409, 'RECOVERY_STALE', 'The run changed since it was shown.'),
    );
    const snapshot = await runs.get(createAppClient('http://graphgoblin.test', api.fetch), run.id);
    const modalMembership = modelModalMembership();
    const view = renderWith(
      <>
        <RunControls run={snapshot} />
        <NoticeAnnouncer />
      </>,
      '/runs/' + run.id,
      api,
    );
    const user = userEvent.setup();
    try {
      await user.click(screen.getByRole('button', { name: 'Replay...' }));
      const dialog = screen.getByRole('dialog', { name: 'Replay as a new run' });
      await user.click(within(dialog).getByRole('button', { name: 'Create replay run' }));
      await within(dialog).findByRole('group', { name: 'Run command failure' });
      await waitFor(() => expect(commandChannel('assertive')).toHaveTextContent('RECOVERY_STALE'));
      const said = commandChannel('assertive').firstElementChild;
      const host = document.querySelector<HTMLElement>('[data-notice-announcer]');
      expect(dialog).toContainElement(host);
      const calls = api.calls.length;
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      const failure = await screen.findByRole('group', { name: 'Run command failure' });
      expect(failure).toHaveTextContent('The run changed since it was shown. (RECOVERY_STALE)');
      await waitFor(() => expect(commandChannel('assertive').firstElementChild).toBe(said));
      await waitFor(() =>
        expect(commandChannel('assertive')).toHaveAttribute('aria-live', 'assertive'),
      );
      expect(dialog).not.toContainElement(host);
      expect(document.querySelector<HTMLElement>('[data-notice-announcer]')).toBe(host);
      expect(screen.getAllByRole('group', { name: 'Run command failure' })).toHaveLength(1);
      expect(commandChannel('assertive').children).toHaveLength(1);
      expect(api.calls).toHaveLength(calls);
      const state = view.queryClient.getMutationCache().getAll().at(-1)?.state;
      await user.click(within(failure).getByRole('button', { name: 'Dismiss notice' }));
      expect(screen.getByRole('button', { name: 'Replay...' })).toHaveFocus();
      expect(screen.queryByRole('group', { name: 'Run command failure' })).toBeNull();
      expect(commandChannel('assertive')).toBeEmptyDOMElement();
      expect(view.queryClient.getMutationCache().getAll().at(-1)?.state).toBe(state);
      expect(api.calls).toHaveLength(calls);
      expect(api.callsTo('POST', '/runs/' + run.id + '/replay')).toHaveLength(1);
      expect(api.callsTo('POST', '/runs/' + run.id + '/replay')[0]!.body).toEqual({
        nodeId: 'done',
        observedSeq: 7,
      });
    } finally {
      view.unmount();
      modalMembership.mockRestore();
    }
  });

  it('retains an unconfirmed command outcome after its transport warning is dismissed without implying success or sending again', async () => {
    const { api, run } = fixture();
    api.override('POST /runs/:id/resume', () => {
      throw new TypeError('Failed to fetch');
    });
    const snapshot = await runs.get(createAppClient('http://graphgoblin.test', api.fetch), run.id);
    const view = renderWith(
      <>
        <RunControls run={snapshot} />
        <NoticeAnnouncer />
      </>,
      '/runs/' + run.id,
      api,
    );
    const user = userEvent.setup();
    try {
      await user.click(screen.getByRole('button', { name: 'Resume' }));
      const failure = await screen.findByRole('group', { name: 'Run command failure' });
      expect(failure).toHaveAttribute('data-notice', 'warning');
      expect(failure).toHaveTextContent('The GraphGoblin API cannot be reached.');
      await waitFor(() =>
        expect(commandChannel('polite')).toHaveTextContent(
          'The GraphGoblin API cannot be reached.',
        ),
      );
      const outcome = view.queryClient.getMutationCache().getAll().at(-1)?.state;
      const calls = api.calls.length;
      // A programmatic close while focus is elsewhere must preserve that deliberate focus.
      const resume = screen.getByRole('button', { name: 'Resume' });
      resume.focus();
      fireEvent.click(within(failure).getByRole('button', { name: 'Dismiss notice' }));
      expect(document.querySelector('[data-run-command-feedback]')).toHaveTextContent(
        "The command's outcome could not be confirmed. Check Runs before trying again.",
      );
      expect(document.querySelector('[data-run-command-feedback]')).not.toHaveAttribute(
        'aria-live',
      );
      expect(commandChannel('polite')).toBeEmptyDOMElement();
      expect(screen.queryByRole('group', { name: 'Run command failure' })).toBeNull();
      expect(resume).toHaveFocus();
      expect(view.queryClient.getMutationCache().getAll().at(-1)?.state).toBe(outcome);
      expect(api.calls).toHaveLength(calls);
      expect(api.callsTo('POST', '/runs/' + run.id + '/resume')).toHaveLength(1);
      expect(api.callsTo('POST', '/runs/' + run.id + '/resume')[0]!.body).toEqual({
        observedSeq: 7,
      });
      expect(screen.getByTestId('location')).toHaveTextContent('/runs/' + run.id);
    } finally {
      view.unmount();
    }
  });
});
