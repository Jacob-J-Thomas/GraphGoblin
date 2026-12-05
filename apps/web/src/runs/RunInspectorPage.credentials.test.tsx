import { DeletionConfirmationSchema, DeletionSelectionSchema } from '@graphgoblin/contracts';
import type { RunRecord, RunRecovery } from '@graphgoblin/contracts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { event, FakeApi, problem, queuedFields } from '../__fixtures__/fake-api.js';
import { renderApp, type Rendered } from '../__fixtures__/render.js';
import { API_KEY_STORAGE, useApiKeyStore } from '../api/api-key.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import {
  notSentByKey,
  refusedByKey,
  requestedBeforeKey,
  reviewClosedAfterSend,
  reviewClosedByKey,
} from './inspector/RunControls.js';

/**
 * #562: a choice made in the inspector under one accepted API-key credential is never sent under
 * another. A review open across the change closes and says so; a write queued before dispatch sends
 * nothing; a write already sent stays the one request and its outcome is not shown under the new
 * credential. The same key saved again while accepted keeps everything.
 */

const KEY_A = 'gg_first_key';
const KEY_B = 'gg_second_key';

function startedRun(api: FakeApi, overrides: Partial<RunRecord> = {}) {
  const run = api.addRun({
    status: 'running',
    lastEventSeq: 2,
    currentNodeId: 'work',
    ...overrides,
  });
  api.pushEvent(run.id, event(run.id, 1, 'run.queued', queuedFields()));
  api.pushEvent(run.id, event(run.id, 2, 'run.started', { attempt: 1 }));
  return run;
}

/** A finished run whose node `done` may be replayed (after explicit consent, with `consent`). */
function replayableRun(api: FakeApi, consent = false) {
  const run = startedRun(api, { status: 'succeeded', currentNodeId: 'done' });
  const recovery: RunRecovery = {
    observedSeq: 2,
    resume: { allowed: false, code: 'RUN_FINISHED', message: 'This run cannot be resumed.' },
    replayDefault: { allowed: true },
    replay: [
      {
        nodeId: 'done',
        label: 'Done',
        effects: [],
        action: consent
          ? {
              allowed: false,
              code: 'SCRIPT_CONSENT_REQUIRED',
              message: 'Allow the uncertain script to run again.',
            }
          : { allowed: true },
      },
    ],
  };
  api.recovery.set(run.id, recovery);
  return run;
}

/** Every Replay of `run` creates `fork`; with `hold`, the answer waits until the test settles it. */
function forks(api: FakeApi, hold = false) {
  const fork = api.addRun({ status: 'running' });
  const held: { answer: (response: Response) => void }[] = [];
  api.override('POST /runs/:id/replay', () =>
    hold
      ? new Promise<Response>((resolve) => held.push({ answer: resolve }))
      : Response.json({ run: fork }, { status: 202 }),
  );
  return { fork, held };
}

/** Holds every mutation before its API call until released, as a configured client may. */
function heldMutations(view: Rendered) {
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = { queued: false };
  view.queryClient.getMutationCache().config.onMutate = () => {
    state.queued = true;
    return held;
  };
  return { state, release };
}

/** Another tab of this browser stores `key` (or forgets it); this tab hears a real storage event. */
function otherTab(key: string | null) {
  if (key === null) localStorage.removeItem(API_KEY_STORAGE);
  else localStorage.setItem(API_KEY_STORAGE, key);
  act(() => {
    window.dispatchEvent(new StorageEvent('storage', { key: API_KEY_STORAGE }));
  });
}

const openRun = (runId: string) => screen.findByRole('heading', { name: 'Run ' + runId });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const header = (runId: string) =>
  screen.getByRole('heading', { name: 'Run ' + runId }).closest('header')!;
const posts = (api: FakeApi) => api.calls.filter((call) => call.method === 'POST');
/** Every request that is not a read (POST, PUT, PATCH or DELETE), in the order it was made. */
const writes = (api: FakeApi) => api.calls.filter((call) => call.method !== 'GET');
const sentAs = (api: FakeApi) =>
  posts(api).map((call) => call.headers.get('authorization')?.replace('Bearer ', ''));
const location = () => screen.getByTestId('location').textContent;
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)));

function noticeChannel(): HTMLElement {
  const channel = document.querySelector<HTMLElement>('[data-notice-channel="polite"]');
  if (!channel) throw new Error('The real shared NoticeAnnouncer must be mounted.');
  return channel;
}

async function openReplay(user: ReturnType<typeof userEvent.setup>) {
  await waitFor(() => expect(button('Replay...')).toBeEnabled());
  await user.click(button('Replay...'));
  return screen.findByRole('dialog', { name: 'Replay as a new run' });
}

describe('inspector writes belong to the accepted API key they were chosen under (#562)', () => {
  it('closes a Replay review when another tab stores another key, sends nothing, and sends a fresh choice once as that key', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = replayableRun(api);
    const { fork } = forks(api);
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    const closed = reviewClosedByKey('Replay...');
    render(<NoticeAnnouncer />);
    try {
      await openRun(run.id);
      await openReplay(user);

      otherTab(KEY_B);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // Shared notice plus durable guidance under the Resume reason; focus returns to the trigger.
      const status = within(header(run.id)).getByText(closed);
      expect(status.closest('[data-notice]')).toHaveAttribute('data-notice', 'warning');
      expect(
        header(run.id).querySelector('[data-run-command-feedback]')?.previousElementSibling,
      ).toHaveAttribute('id', `resume-reason-${run.id}`);
      await waitFor(() => expect(button('Replay...')).toHaveFocus());
      expect(
        within(header(run.id)).queryByRole('group', { name: 'Run command failure' }),
      ).toBeNull();
      expect(within(header(run.id)).queryByRole('alert')).toBeNull();
      // The run is read again under the new key; nothing was written.
      await waitFor(() =>
        expect(api.callsTo('GET', `/runs/${run.id}`).at(-1)?.headers.get('authorization')).toBe(
          `Bearer ${KEY_B}`,
        ),
      );
      expect(posts(api)).toHaveLength(0);

      await waitFor(() => expect(noticeChannel()).toHaveTextContent(closed));
      expect(noticeChannel().children).toHaveLength(1);
      await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
      // replayableRun's succeeded record has no finalizedAt, so useRun reads it again every
      // second; an idle query client is only a snapshot, and reads may land during the click.
      // Dismissal is judged by what only a choice makes: a write request or a mutation.
      const writesBeforeClose = writes(api);
      const mutationsBeforeClose = view.queryClient.getMutationCache().getAll().length;
      await user.click(
        within(screen.getByRole('group', { name: 'Run command notice' })).getByRole('button', {
          name: 'Dismiss notice',
        }),
      );
      expect(writes(api)).toEqual(writesBeforeClose);
      expect(posts(api)).toHaveLength(0);
      expect(view.queryClient.getMutationCache().getAll().length).toBe(mutationsBeforeClose);
      expect(view.queryClient.isMutating()).toBe(0);
      expect(screen.queryByRole('group', { name: 'Run command notice' })).toBeNull();
      expect(noticeChannel()).not.toHaveTextContent(closed);
      expect(header(run.id).querySelector('[data-run-command-feedback]')).toHaveTextContent(
        'The Replay review closed because the API key changed. Nothing was sent. Open Replay... again with the current key.',
      );
      expect(button('Replay...')).toHaveFocus();

      // Opening it again is a new review under the current key, and the report goes.
      const again = await openReplay(user);
      expect(screen.queryByText(closed)).toBeNull();
      await user.click(within(again).getByRole('button', { name: 'Create replay run' }));
      await waitFor(() => expect(location()).toBe('/runs/' + fork.id));
      expect(sentAs(api)).toEqual([KEY_B]);
    } finally {
      view.unmount();
    }
  });

  it('keeps a review, its node and its consent when the accepted key is saved again, and sends one click once', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = replayableRun(api, true);
    const { fork } = forks(api);
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    try {
      await openRun(run.id);
      const dialog = await openReplay(user);
      await user.click(within(dialog).getByRole('checkbox'));
      const generation = useApiKeyStore.getState().generation;

      act(() => useApiKeyStore.getState().save(KEY_A));
      otherTab(KEY_A);
      expect(useApiKeyStore.getState().generation).toBe(generation);
      await settle();
      expect(dialog).toBeVisible();
      expect(within(dialog).getByRole('checkbox')).toBeChecked();
      expect(screen.queryByText(reviewClosedByKey('Replay...'))).toBeNull();

      await user.click(within(dialog).getByRole('button', { name: 'Create replay run' }));
      await waitFor(() => expect(location()).toBe('/runs/' + fork.id));
      expect(sentAs(api)).toEqual([KEY_A]);
      expect(posts(api)[0]!.body).toEqual({
        nodeId: 'done',
        observedSeq: 2,
        retryUncertainScript: true,
      });
    } finally {
      view.unmount();
    }
  });

  it.each([
    [
      'A→B→A',
      () => {
        useApiKeyStore.getState().save(KEY_B);
        useApiKeyStore.getState().save(KEY_A);
      },
    ],
    [
      'forgetting and entering A again',
      () => {
        useApiKeyStore.getState().forget();
        useApiKeyStore.getState().save(KEY_A);
      },
    ],
    [
      'a rejection and A accepted again',
      () => {
        useApiKeyStore.getState().markRejected();
        useApiKeyStore.getState().save(KEY_A);
      },
    ],
  ])('expires a review across %s', async (_name, change) => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = replayableRun(api, true);
    forks(api);
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    try {
      await openRun(run.id);
      const dialog = await openReplay(user);
      await user.click(within(dialog).getByRole('checkbox'));
      act(change);
      expect(useApiKeyStore.getState().key).toBe(KEY_A);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(await screen.findByText(reviewClosedByKey('Replay...'))).toBeVisible();
      expect(posts(api)).toHaveLength(0);
      // Reopened, its node and consent start again.
      const again = await openReplay(user);
      expect(within(again).getByRole('checkbox')).not.toBeChecked();
      expect(within(again).getByRole('button', { name: 'Create replay run' })).toBeDisabled();
    } finally {
      view.unmount();
    }
  });

  it('sends nothing for a click on the old review after the key changes and before React re-renders', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = replayableRun(api);
    forks(api);
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    try {
      await openRun(run.id);
      const dialog = await openReplay(user);
      const create = within(dialog).getByRole('button', { name: 'Create replay run' });
      let stillShown: boolean | undefined;
      // Runs synchronously inside the store update, after React has only scheduled its render.
      const stop = useApiKeyStore.subscribe(() => {
        stillShown =
          dialog.hasAttribute('open') &&
          create instanceof HTMLButtonElement &&
          create.isConnected &&
          !create.disabled;
        fireEvent.click(create);
      });
      try {
        useApiKeyStore.getState().save(KEY_B);
      } finally {
        stop();
      }
      expect(stillShown).toBe(true);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await settle();
      expect(posts(api)).toHaveLength(0);
      expect(
        within(header(run.id)).queryByRole('group', { name: 'Run command failure' }),
      ).toBeNull();
      expect(within(header(run.id)).queryByRole('alert')).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it.each(['replacement', 'same key as a new generation'] as const)(
    'sends nothing for a Replay queued before dispatch across a %s, and says so outside the closed review',
    async (variant) => {
      useApiKeyStore.getState().save(KEY_A);
      const api = new FakeApi();
      const run = replayableRun(api);
      forks(api);
      const view = renderApp('/runs/' + run.id, api);
      const user = userEvent.setup();
      render(<NoticeAnnouncer />);
      const mutations = heldMutations(view);
      try {
        await openRun(run.id);
        const dialog = await openReplay(user);
        await user.click(within(dialog).getByRole('button', { name: 'Create replay run' }));
        await waitFor(() => expect(mutations.state.queued).toBe(true));
        expect(posts(api)).toHaveLength(0);

        act(() => {
          if (variant === 'replacement') useApiKeyStore.getState().save(KEY_B);
          else {
            useApiKeyStore.getState().markRejected();
            useApiKeyStore.getState().save(KEY_A);
          }
        });
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        // Its write is unsettled, so the review does not claim nothing was sent; the trigger
        // waits for it, and focus goes to the visible run heading while feedback has no guidance.
        expect(screen.queryByText(reviewClosedByKey('Replay...'))).toBeNull();
        expect(button('Replay...')).toBeDisabled();
        expect(screen.getByRole('heading', { name: 'Run ' + run.id })).toHaveFocus();

        mutations.release();
        const alert = await within(header(run.id)).findByRole('group', {
          name: 'Run command failure',
        });
        expect(alert).toHaveTextContent(notSentByKey('Replay'));
        await waitFor(() => expect(noticeChannel()).toHaveTextContent(notSentByKey('Replay')));
        await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
        // replayableRun's succeeded record has no finalizedAt, so it is still read every second.
        // The Replay refused before dispatch is the latest mutation, settled as an error.
        // Dismissal starts no write or mutation and leaves that outcome as it is.
        const writesBeforeClose = writes(api);
        const mutationsBeforeClose = view.queryClient.getMutationCache().getAll().length;
        const outcome = view.queryClient.getMutationCache().getAll().at(-1)?.state;
        expect(outcome?.status).toBe('error');
        await user.click(within(alert).getByRole('button', { name: 'Dismiss notice' }));
        expect(writes(api)).toEqual(writesBeforeClose);
        expect(posts(api)).toHaveLength(0);
        expect(view.queryClient.getMutationCache().getAll().length).toBe(mutationsBeforeClose);
        expect(view.queryClient.getMutationCache().getAll().at(-1)?.state).toBe(outcome);
        expect(view.queryClient.isMutating()).toBe(0);
        expect(screen.queryByRole('group', { name: 'Run command failure' })).toBeNull();
        expect(noticeChannel()).not.toHaveTextContent(notSentByKey('Replay'));
        expect(header(run.id).querySelector('[data-run-command-feedback]')).toHaveTextContent(
          'Nothing was sent. Choose Replay again with the current API key.',
        );
        await settle();
        // Nothing is sent, retried or reopened.
        expect(posts(api)).toHaveLength(0);
        expect(screen.queryByRole('dialog')).toBeNull();
        await waitFor(() => expect(button('Replay...')).toBeEnabled());
      } finally {
        mutations.release();
        view.unmount();
      }
    },
  );

  it.each(['Pause', 'Cancel run'] as const)(
    'sends nothing for %s queued before another tab stores another key',
    async (name) => {
      useApiKeyStore.getState().save(KEY_A);
      const api = new FakeApi();
      const run = startedRun(api);
      const view = renderApp('/runs/' + run.id, api);
      const user = userEvent.setup();
      const mutations = heldMutations(view);
      try {
        await openRun(run.id);
        await waitFor(() => expect(button(new RegExp(name))).toBeEnabled());
        await user.click(button(new RegExp(name)));
        await waitFor(() => expect(mutations.state.queued).toBe(true));
        otherTab(KEY_B);
        mutations.release();
        expect(
          await within(header(run.id)).findByRole('group', { name: 'Run command failure' }),
        ).toHaveTextContent(notSentByKey(name));
        await settle();
        expect(posts(api)).toHaveLength(0);
        // A new choice under the current key is sent once, as that key.
        await waitFor(() => expect(button(new RegExp(name))).toBeEnabled());
        await user.click(button(new RegExp(name)));
        await waitFor(() => expect(sentAs(api)).toEqual([KEY_B]));
        await waitFor(() =>
          expect(
            within(header(run.id)).queryByRole('group', { name: 'Run command failure' }),
          ).toBeNull(),
        );
        await waitFor(() => expect(within(header(run.id)).queryByRole('alert')).toBeNull());
      } finally {
        mutations.release();
        view.unmount();
      }
    },
  );

  it.each(['is accepted', 'is refused'] as const)(
    'keeps a Replay sent under the first key one pending request through a switch, and shows neither its run nor its answer when it %s',
    async (settled) => {
      useApiKeyStore.getState().save(KEY_A);
      const api = new FakeApi();
      const run = replayableRun(api);
      const { fork, held } = forks(api, true);
      const other = api.addRun({ status: 'running' });
      const detail = `A replay from this node already exists: run ${other.id}.`;
      const view = renderApp('/runs/' + run.id, api);
      const user = userEvent.setup();
      render(<NoticeAnnouncer />);
      try {
        await openRun(run.id);
        const dialog = await openReplay(user);
        await user.click(within(dialog).getByRole('button', { name: 'Create replay run' }));
        await waitFor(() => expect(held).toHaveLength(1));
        expect(sentAs(api)).toEqual([KEY_A]);

        otherTab(KEY_B);
        await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
        // Still the one pending request: nothing else can be chosen, and nothing is resent.
        expect(button('Replay...')).toBeDisabled();
        expect(screen.queryByText(reviewClosedByKey('Replay...'))).toBeNull();
        expect(screen.getByRole('heading', { name: 'Run ' + run.id })).toHaveFocus();

        await act(async () => {
          held[0]!.answer(
            settled === 'is accepted'
              ? Response.json({ run: fork }, { status: 202 })
              : problem(409, 'REPLAY_EXISTS', detail),
          );
          await Promise.resolve();
        });
        const requested = await within(header(run.id)).findByText(requestedBeforeKey('Replay'));
        expect(requested.closest('[data-notice]')).toHaveAttribute('data-notice', 'warning');
        await waitFor(() =>
          expect(noticeChannel()).toHaveTextContent(requestedBeforeKey('Replay')),
        );
        expect(noticeChannel().children).toHaveLength(1);
        expect(noticeChannel()).not.toHaveTextContent(fork.id);
        expect(noticeChannel()).not.toHaveTextContent(detail);
        expect(noticeChannel()).not.toHaveTextContent(other.id);
        await waitFor(() => expect(button('Replay...')).toBeEnabled());
        expect(location()).toBe('/runs/' + run.id);
        expect(
          within(header(run.id)).queryByRole('group', { name: 'Run command failure' }),
        ).toBeNull();
        expect(within(header(run.id)).queryByRole('alert')).toBeNull();
        expect(document.body.textContent).not.toContain(fork.id);
        expect(document.body.textContent).not.toContain(detail);
        expect(document.body.textContent).not.toContain(other.id);
        await settle();
        expect(sentAs(api)).toEqual([KEY_A]);
        // The run is still read again after the answer, as after any write.
        expect(api.callsTo('GET', `/runs/${run.id}`).at(-1)?.headers.get('authorization')).toBe(
          `Bearer ${KEY_B}`,
        );
        await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
        // replayableRun's succeeded record has no finalizedAt, so it is still read every second.
        // The Replay sent as KEY_A is the latest mutation, settled with its answer. Dismissal
        // adds no write or mutation, resends nothing and leaves that outcome as it is.
        const writesBeforeClose = writes(api);
        const mutationsBeforeClose = view.queryClient.getMutationCache().getAll().length;
        const outcome = view.queryClient.getMutationCache().getAll().at(-1)?.state;
        expect(outcome?.status).toBe(settled === 'is accepted' ? 'success' : 'error');
        await user.click(
          within(screen.getByRole('group', { name: 'Run command notice' })).getByRole('button', {
            name: 'Dismiss notice',
          }),
        );
        expect(writes(api)).toEqual(writesBeforeClose);
        expect(view.queryClient.getMutationCache().getAll().length).toBe(mutationsBeforeClose);
        expect(view.queryClient.getMutationCache().getAll().at(-1)?.state).toBe(outcome);
        expect(view.queryClient.isMutating()).toBe(0);
        expect(sentAs(api)).toEqual([KEY_A]);
        expect(location()).toBe('/runs/' + run.id);
        expect(noticeChannel()).not.toHaveTextContent(requestedBeforeKey('Replay'));
        expect(header(run.id).querySelector('[data-run-command-feedback]')).toHaveTextContent(
          'Replay was requested under the earlier API key. Its outcome is not shown under the current key. Check Runs before trying again.',
        );
        expect(button('Replay...')).toHaveFocus();
      } finally {
        held.forEach(({ answer }) => answer(Response.json({ run: fork }, { status: 202 })));
        view.unmount();
      }
    },
  );

  it('hides an earlier key’s refusal once another key is accepted', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = startedRun(api);
    api.override('POST /runs/:id/pause', () => problem(409, 'RUN_BUSY', 'Busy with run-x.'));
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    try {
      await openRun(run.id);
      await waitFor(() => expect(button(/Pause/)).toBeEnabled());
      await user.click(button(/Pause/));
      expect(
        await within(header(run.id)).findByRole('group', { name: 'Run command failure' }),
      ).toHaveTextContent('Busy with run-x. (RUN_BUSY)');
      otherTab(KEY_B);
      await waitFor(() =>
        expect(
          within(header(run.id)).queryByRole('group', { name: 'Run command failure' }),
        ).toBeNull(),
      );
      await waitFor(() => expect(within(header(run.id)).queryByRole('alert')).toBeNull());
      expect(document.body.textContent).not.toContain('run-x');
      expect(screen.queryByText(requestedBeforeKey('Pause'))).toBeNull();
    } finally {
      view.unmount();
    }
  });

  it('says a Replay review closed by a key change already sent a choice when one from it was sent and refused, never that nothing was sent (#649)', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = replayableRun(api);
    const other = api.addRun({ status: 'running' });
    const detail = `A replay from this node already exists: run ${other.id}.`;
    api.override('POST /runs/:id/replay', () => problem(409, 'REPLAY_EXISTS', detail));
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    const closed = reviewClosedAfterSend('Replay...');
    render(<NoticeAnnouncer />);
    try {
      await openRun(run.id);
      const dialog = await openReplay(user);
      await user.click(within(dialog).getByRole('button', { name: 'Create replay run' }));
      // Refused under the first key, in the review it was chosen in, which stays open.
      expect(
        await within(dialog).findByRole('group', { name: 'Run command failure' }),
      ).toHaveTextContent(detail);
      expect(sentAs(api)).toEqual([KEY_A]);

      otherTab(KEY_B);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const status = await within(header(run.id)).findByText(closed);
      expect(status.closest('[data-notice]')).toHaveAttribute('data-notice', 'warning');
      expect(screen.queryByText(reviewClosedByKey('Replay...'))).toBeNull();
      expect(document.body.textContent).not.toContain('Nothing was sent');
      // Only that a choice was sent: never the earlier key's answer or the run it names.
      expect(document.body.textContent).not.toContain(detail);
      expect(document.body.textContent).not.toContain(other.id);
      await waitFor(() => expect(noticeChannel()).toHaveTextContent(closed));
      expect(noticeChannel().children).toHaveLength(1);
      await waitFor(() => expect(button('Replay...')).toHaveFocus());

      const writesBeforeClose = writes(api);
      await user.click(
        within(screen.getByRole('group', { name: 'Run command notice' })).getByRole('button', {
          name: 'Dismiss notice',
        }),
      );
      expect(writes(api)).toEqual(writesBeforeClose);
      expect(screen.queryByRole('group', { name: 'Run command notice' })).toBeNull();
      expect(header(run.id).querySelector('[data-run-command-feedback]')).toHaveTextContent(
        'The Replay review closed because the API key changed. A choice from it was already sent; its outcome is not shown under the current key. Check Runs before opening Replay... again.',
      );
      expect(document.body.textContent).not.toContain('Nothing was sent');
      expect(button('Replay...')).toHaveFocus();
      expect(sentAs(api)).toEqual([KEY_A]);
    } finally {
      view.unmount();
    }
  });

  it('reports a retry from a Replay review that already sent a choice, queued across a key change, as not sent without saying nothing was sent (#649)', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = replayableRun(api);
    const other = api.addRun({ status: 'running' });
    const detail = `A replay from this node already exists: run ${other.id}.`;
    api.override('POST /runs/:id/replay', () => problem(409, 'REPLAY_EXISTS', detail));
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    render(<NoticeAnnouncer />);
    const held = { release: () => {} };
    try {
      await openRun(run.id);
      const dialog = await openReplay(user);
      const create = within(dialog).getByRole('button', { name: 'Create replay run' });
      await user.click(create);
      expect(
        await within(dialog).findByRole('group', { name: 'Run command failure' }),
      ).toHaveTextContent(detail);

      // A retry from the same review waits before dispatch while another tab stores key B.
      const mutations = heldMutations(view);
      held.release = mutations.release;
      await waitFor(() => expect(create).toBeEnabled());
      await user.click(create);
      await waitFor(() => expect(mutations.state.queued).toBe(true));
      otherTab(KEY_B);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      // The retry is unsettled: it reports itself, and the review adds no notice of its own.
      expect(screen.queryByText(reviewClosedByKey('Replay...'))).toBeNull();
      expect(screen.queryByText(reviewClosedAfterSend('Replay...'))).toBeNull();
      expect(button('Replay...')).toBeDisabled();

      mutations.release();
      const failure = await within(header(run.id)).findByRole('group', {
        name: 'Run command failure',
      });
      expect(failure).toHaveTextContent(notSentByKey('Replay'));
      expect(header(run.id).querySelector('[data-run-command-feedback]')).toHaveTextContent(
        'This Replay was not sent, but an earlier choice from the same review was. Check Runs before choosing Replay again with the current API key.',
      );
      expect(document.body.textContent).not.toContain('Nothing was sent');
      expect(document.body.textContent).not.toContain(detail);
      await settle();
      expect(sentAs(api)).toEqual([KEY_A]);
    } finally {
      held.release();
      view.unmount();
    }
  });

  it('reports a Replay whose own answer refused its API key as refused, never as requested or as a review that sent nothing (#649)', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = replayableRun(api);
    api.override('POST /runs/:id/replay', () =>
      problem(401, 'UNAUTHENTICATED', 'Key key-secret is not accepted.'),
    );
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    try {
      await openRun(run.id);
      const dialog = await openReplay(user);
      await user.click(within(dialog).getByRole('button', { name: 'Create replay run' }));
      // The write's own 401 rejects the key, which closes the review and asks for another key.
      await screen.findByRole('heading', { name: 'API key required' });
      const refused = await screen.findByText(refusedByKey('Replay'));
      expect(refused.closest('[data-notice]')).toHaveAttribute('data-notice', 'warning');
      await settle();
      expect(screen.queryByText(requestedBeforeKey('Replay'))).toBeNull();
      expect(screen.queryByText(reviewClosedByKey('Replay...'))).toBeNull();
      expect(screen.queryByText(reviewClosedAfterSend('Replay...'))).toBeNull();
      const feedback = document.querySelector('[data-run-command-feedback]');
      expect(feedback).toHaveTextContent(
        'Replay was refused because the API did not accept its API key. Choose Replay again with an accepted API key.',
      );
      // Only that status: never the API's answer.
      expect(feedback?.parentElement?.textContent).not.toContain('key-secret');
      expect(sentAs(api)).toEqual([KEY_A]);
    } finally {
      view.unmount();
    }
  });

  it('sends one Replay for a double click under the second key, as that key', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = replayableRun(api);
    const { fork } = forks(api);
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    try {
      await openRun(run.id);
      otherTab(KEY_B);
      const dialog = await openReplay(user);
      await user.dblClick(within(dialog).getByRole('button', { name: 'Create replay run' }));
      await waitFor(() => expect(location()).toBe('/runs/' + fork.id));
      expect(sentAs(api)).toEqual([KEY_B]);
    } finally {
      view.unmount();
    }
  });

  it('leaves focus with the API key prompt when a rejection closes a review', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = replayableRun(api);
    forks(api);
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    try {
      await openRun(run.id);
      await openReplay(user);
      act(() => useApiKeyStore.getState().markRejected());
      await waitFor(() => expect(screen.queryByRole('dialog', { name: /Replay/ })).toBeNull());
      await screen.findByRole('heading', { name: 'API key required' });
      const input = document.getElementById('api-key-input')!;
      await waitFor(() => expect(input).toHaveFocus());
      await settle();
      expect(input).toHaveFocus();
      expect(screen.getByText(reviewClosedByKey('Replay...'))).toBeInTheDocument();
      expect(posts(api)).toHaveLength(0);
    } finally {
      view.unmount();
    }
  });

  it('keeps an open review and the event-qualified header through a pending run read under the same key', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = replayableRun(api);
    api.runs.set(run.id, { ...api.runs.get(run.id)!, status: 'running', currentNodeId: 'work' });
    const { fork } = forks(api);
    let releaseReads!: () => void;
    const reads = new Promise<void>((resolve) => {
      releaseReads = resolve;
    });
    const state = { blocking: false, held: 0 };
    api.override('GET /runs/:id', async (call) => {
      if (state.blocking) {
        state.held += 1;
        await reads;
      }
      return api.builtIn(call);
    });
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    try {
      await openRun(run.id);
      await screen.findByRole('list', { name: 'Timeline' });
      const dialog = await openReplay(user);
      state.blocking = true;
      api.runs.set(run.id, { ...api.runs.get(run.id)!, status: 'succeeded', lastEventSeq: 3 });
      act(() =>
        api.pushEvent(
          run.id,
          event(run.id, 3, 'run.finished', { status: 'succeeded', outcome: 'success' }),
        ),
      );
      await waitFor(() => expect(state.held).toBeGreaterThan(0), { timeout: 5000 });
      expect(
        await within(header(run.id)).findByText(
          'Status from event #3; the run record is updating.',
        ),
      ).toBeVisible();
      act(() => useApiKeyStore.getState().save(KEY_A));
      await settle();
      expect(dialog).toBeVisible();
      await user.click(within(dialog).getByRole('button', { name: 'Create replay run' }));
      await waitFor(() => expect(location()).toBe('/runs/' + fork.id));
      expect(sentAs(api)).toEqual([KEY_A]);
    } finally {
      releaseReads();
      view.unmount();
    }
  });
});

describe('script, session, input and history writes follow the same credential (#562)', () => {
  function uncertainScriptRun(api: FakeApi) {
    const run = startedRun(api, {
      status: 'failed',
      lastEventSeq: 3,
      currentNodeId: 'script',
      failure: {
        code: 'SCRIPT_OUTCOME_UNCERTAIN',
        message: 'uncertain',
        nodeId: 'script',
        resumable: true,
      },
    });
    api.pushEvent(run.id, event(run.id, 3, 'run.failed', { failure: run.failure! }));
    return run;
  }

  function missingSessionRun(api: FakeApi) {
    const run = startedRun(api, { status: 'failed', lastEventSeq: 3, currentNodeId: 'worker' });
    const failure: NonNullable<RunRecord['failure']> = {
      code: 'HARNESS_SESSION_MISSING',
      message: 'The provider session old-handle is missing.',
      nodeId: 'worker',
      resumable: false,
      missingSession: {
        visitId: run.id + ':2',
        harness: 'codex',
        sessionId: 'old-handle',
        origin: 'resume-own',
        model: 'gpt-6-luna',
        effort: 'low',
      },
    };
    api.runs.set(run.id, { ...api.runs.get(run.id)!, failure });
    api.pushEvent(run.id, event(run.id, 3, 'run.failed', { failure }));
    return run;
  }

  function waitingRun(api: FakeApi) {
    const waiting = {
      waitId: 'wait-1',
      nodeId: 'ask',
      kind: 'input' as const,
      prompt: 'Why?',
      inputSchema: { type: 'object', properties: { note: { type: 'string' } } },
      startedSeq: 3,
    };
    const run = startedRun(api, {
      status: 'waiting',
      lastEventSeq: 3,
      currentNodeId: 'ask',
      waiting,
    });
    api.pushEvent(run.id, event(run.id, 3, 'run.waiting', { nodeId: 'ask', wait: waiting }));
    return run;
  }

  it('closes a script recovery review across a key change and does not send a Resume queued before it', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = uncertainScriptRun(api);
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    render(<NoticeAnnouncer />);
    try {
      await openRun(run.id);
      await user.click(button('Recover script'));
      await screen.findByRole('dialog', { name: 'Recover script' });
      otherTab(KEY_B);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const closed = within(header(run.id)).getByText(reviewClosedByKey('Recover script'));
      expect(closed.closest('[data-notice]')).toHaveAttribute('data-notice', 'warning');
      await waitFor(() =>
        expect(noticeChannel()).toHaveTextContent(reviewClosedByKey('Recover script')),
      );
      const reviewNotice = screen.getByRole('group', { name: 'Script recovery notice' });
      await waitFor(() => expect(view.queryClient.isFetching()).toBe(0));
      const feedback = () =>
        header(run.id).querySelector<HTMLElement>('[data-script-recovery-feedback]');
      const reviewGuidance =
        'The Recover script review closed because the API key changed. Nothing was sent. Open Recover script again with the current key.';
      // What the user needs in order to act stays outside the closable notice.
      expect(feedback()).toHaveTextContent(reviewGuidance);
      expect(reviewNotice).not.toContainElement(feedback());
      expect(reviewNotice).not.toContainElement(button('Recover script'));
      // useRun keeps reading a failed record that has no finalizedAt every second; an idle query
      // client is only a snapshot, so reads may still land during the click. Dismissal is judged
      // by what only a choice makes: a write request or a mutation.
      const writesBeforeClose = writes(api);
      const mutationsBeforeClose = view.queryClient.getMutationCache().getAll().length;
      await user.click(within(reviewNotice).getByRole('button', { name: 'Dismiss notice' }));
      expect(writes(api)).toEqual(writesBeforeClose);
      expect(posts(api)).toHaveLength(0);
      expect(view.queryClient.getMutationCache().getAll().length).toBe(mutationsBeforeClose);
      expect(view.queryClient.isMutating()).toBe(0);
      expect(screen.queryByRole('group', { name: 'Script recovery notice' })).toBeNull();
      expect(noticeChannel()).not.toHaveTextContent(reviewClosedByKey('Recover script'));
      expect(feedback()).toHaveTextContent(reviewGuidance);
      await waitFor(() => expect(button('Recover script')).toHaveFocus());

      const mutations = heldMutations(view);
      try {
        await user.click(button('Recover script'));
        expect(screen.queryByText(reviewClosedByKey('Recover script'))).toBeNull();
        const dialog = await screen.findByRole('dialog', { name: 'Recover script' });
        await user.click(within(dialog).getByRole('button', { name: 'Resume' }));
        await waitFor(() => expect(mutations.state.queued).toBe(true));
        otherTab(KEY_A);
        mutations.release();
        const failure = await within(header(run.id)).findByRole('group', {
          name: 'Script recovery failure',
        });
        expect(failure).toHaveTextContent(notSentByKey('Resume'));
        expect(within(header(run.id)).queryByRole('alert')).toBeNull();
        await waitFor(() => expect(noticeChannel()).toHaveTextContent(notSentByKey('Resume')));
        const outcome = view.queryClient.getMutationCache().getAll().at(-1)?.state;
        await user.click(within(failure).getByRole('button', { name: 'Dismiss notice' }));
        expect(header(run.id).querySelector('[data-script-recovery-feedback]')).toHaveTextContent(
          'Nothing was sent. Open Recover script again with the current API key to choose Resume.',
        );
        expect(noticeChannel()).not.toHaveTextContent(notSentByKey('Resume'));
        expect(view.queryClient.getMutationCache().getAll().at(-1)?.state).toBe(outcome);
        await settle();
        expect(posts(api)).toHaveLength(0);
      } finally {
        mutations.release();
      }
    } finally {
      view.unmount();
    }
  });

  it('reports only that a script retry was requested when it settles under another key', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = uncertainScriptRun(api);
    let answer!: (response: Response) => void;
    api.override(
      'POST /runs/:id/replay',
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const fork = api.addRun({ status: 'running' });
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    render(<NoticeAnnouncer />);
    try {
      await openRun(run.id);
      await user.click(button('Recover script'));
      const dialog = await screen.findByRole('dialog', { name: 'Recover script' });
      await user.click(within(dialog).getByRole('button', { name: 'Replay' }));
      await waitFor(() => expect(sentAs(api)).toEqual([KEY_A]));
      otherTab(KEY_B);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      await act(async () => {
        answer(Response.json({ run: fork }, { status: 202 }));
        await Promise.resolve();
      });
      const notice = await within(header(run.id)).findByRole('group', {
        name: 'Script recovery notice',
      });
      expect(within(notice).getByText(requestedBeforeKey('Replay'))).toBeVisible();
      await waitFor(() => expect(noticeChannel()).toHaveTextContent(requestedBeforeKey('Replay')));
      expect(noticeChannel()).not.toHaveTextContent(fork.id);
      expect(noticeChannel().children).toHaveLength(1);
      await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
      expect(header(run.id).querySelector('[data-script-recovery-feedback]')).toHaveTextContent(
        'Replay was requested under the earlier API key. Its outcome is not shown under the current key. Check Runs before trying again.',
      );
      expect(noticeChannel()).not.toHaveTextContent(requestedBeforeKey('Replay'));
      expect(screen.queryByRole('group', { name: 'Script recovery failure' })).toBeNull();
      expect(location()).toBe('/runs/' + run.id);
      expect(document.body.textContent).not.toContain(fork.id);
      expect(sentAs(api)).toEqual([KEY_A]);
      const current = { ...api.runs.get(run.id)!, status: 'running' as const };
      delete current.failure;
      api.runs.set(run.id, current);
      await act(() =>
        view.queryClient.refetchQueries({ queryKey: ['runs', 'one', run.id], exact: true }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Recover script' })).toBeNull(),
      );
      expect(header(run.id).querySelector('[data-script-recovery-feedback]')).toHaveTextContent(
        'Check Runs before trying again.',
      );
      expect(screen.queryByRole('group', { name: 'Script recovery notice' })).toBeNull();
      expect(document.body.textContent).not.toContain(fork.id);
      expect(sentAs(api)).toEqual([KEY_A]);
    } finally {
      view.unmount();
    }
  });

  it('does not send a fresh-session choice queued under another key, and reports one sent before a key change only as requested', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = missingSessionRun(api);
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    render(<NoticeAnnouncer />);
    const start = () => button('Start fresh session for worker');
    const mutations = heldMutations(view);
    try {
      await openRun(run.id);
      await waitFor(() => expect(start()).toBeEnabled());
      await user.click(start());
      await waitFor(() => expect(mutations.state.queued).toBe(true));
      otherTab(KEY_B);
      mutations.release();
      const notSent = await screen.findByRole('group', { name: 'Session recovery failure' });
      expect(within(notSent).getByText(notSentByKey('Start fresh session'))).toBeVisible();
      await waitFor(() =>
        expect(noticeChannel()).toHaveTextContent(notSentByKey('Start fresh session')),
      );
      await user.click(within(notSent).getByRole('button', { name: 'Dismiss notice' }));
      expect(document.querySelector('[data-session-recovery-feedback]')).toHaveTextContent(
        'Nothing was sent. Choose Start fresh session again with the current API key.',
      );
      expect(noticeChannel()).not.toHaveTextContent(notSentByKey('Start fresh session'));
      await settle();
      expect(posts(api)).toHaveLength(0);

      delete view.queryClient.getMutationCache().config.onMutate;
      let answer!: (response: Response) => void;
      api.override(
        'POST /runs/:id/recover-session',
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      );
      await waitFor(() => expect(start()).toBeEnabled());
      await user.click(start());
      await waitFor(() => expect(sentAs(api)).toEqual([KEY_B]));
      expect(screen.queryByText(notSentByKey('Start fresh session'))).toBeNull();
      otherTab(KEY_A);
      await act(async () => {
        answer(problem(409, 'RECOVERY_REFUSED', 'Refused for run-secret.'));
        await Promise.resolve();
      });
      const requested = await screen.findByRole('group', { name: 'Session recovery notice' });
      expect(within(requested).getByText(requestedBeforeKey('Start fresh session'))).toBeVisible();
      await waitFor(() =>
        expect(noticeChannel()).toHaveTextContent(requestedBeforeKey('Start fresh session')),
      );
      expect(noticeChannel()).not.toHaveTextContent('run-secret');
      await user.click(within(requested).getByRole('button', { name: 'Dismiss notice' }));
      expect(document.querySelector('[data-session-recovery-feedback]')).toHaveTextContent(
        'Start fresh session was requested under the earlier API key. Its outcome is not shown under the current key. Check Runs before trying again.',
      );
      expect(noticeChannel()).not.toHaveTextContent(requestedBeforeKey('Start fresh session'));
      expect(noticeChannel()).not.toHaveTextContent('run-secret');
      expect(screen.queryByRole('group', { name: 'Session recovery failure' })).toBeNull();
      expect(document.body.textContent).not.toContain('run-secret');
      expect(sentAs(api)).toEqual([KEY_B]);
      api.runs.set(run.id, { ...api.runs.get(run.id)!, status: 'succeeded' });
      await act(() =>
        view.queryClient.refetchQueries({ queryKey: ['runs', 'one', run.id], exact: true }),
      );
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Start fresh session for worker' })).toBeNull(),
      );
      expect(document.querySelector('[data-session-recovery-feedback]')).toHaveTextContent(
        'Check Runs before trying again.',
      );
      expect(screen.queryByRole('group', { name: 'Session recovery notice' })).toBeNull();
      expect(document.body.textContent).not.toContain('run-secret');
      expect(sentAs(api)).toEqual([KEY_B]);
    } finally {
      mutations.release();
      view.unmount();
    }
  });

  it('says a script recovery review closed by a key change already sent a choice when one from it was sent and refused (#649)', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = uncertainScriptRun(api);
    api.override('POST /runs/:id/resume', () => problem(409, 'RUN_BUSY', 'Busy with run-secret.'));
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    render(<NoticeAnnouncer />);
    const closed = reviewClosedAfterSend('Recover script');
    const guidance =
      'The Recover script review closed because the API key changed. A choice from it was already sent; its outcome is not shown under the current key. Check Runs before opening Recover script again.';
    const feedback = () =>
      header(run.id).querySelector<HTMLElement>('[data-script-recovery-feedback]');
    try {
      await openRun(run.id);
      await user.click(button('Recover script'));
      const dialog = await screen.findByRole('dialog', { name: 'Recover script' });
      await user.click(within(dialog).getByRole('button', { name: 'Resume' }));
      expect(
        await within(dialog).findByRole('group', { name: 'Script recovery failure' }),
      ).toHaveTextContent('run-secret');
      expect(sentAs(api)).toEqual([KEY_A]);

      otherTab(KEY_B);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const notice = await within(header(run.id)).findByRole('group', {
        name: 'Script recovery notice',
      });
      expect(notice).toHaveTextContent(closed);
      expect(screen.queryByText(reviewClosedByKey('Recover script'))).toBeNull();
      await waitFor(() => expect(noticeChannel()).toHaveTextContent(closed));
      expect(feedback()).toHaveTextContent(guidance);
      await waitFor(() => expect(button('Recover script')).toHaveFocus());

      await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
      expect(screen.queryByRole('group', { name: 'Script recovery notice' })).toBeNull();
      expect(feedback()).toHaveTextContent(guidance);
      expect(document.body.textContent).not.toContain('Nothing was sent');
      expect(document.body.textContent).not.toContain('run-secret');
      expect(sentAs(api)).toEqual([KEY_A]);
    } finally {
      view.unmount();
    }
  });

  it('reports a fresh-session choice whose own answer refused its API key as refused, never as requested (#649)', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = missingSessionRun(api);
    api.override('POST /runs/:id/recover-session', () =>
      problem(401, 'UNAUTHENTICATED', 'Key key-secret is not accepted.'),
    );
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    const start = () => button('Start fresh session for worker');
    try {
      await openRun(run.id);
      await waitFor(() => expect(start()).toBeEnabled());
      await user.click(start());
      await screen.findByRole('heading', { name: 'API key required' });
      const refused = await screen.findByText(refusedByKey('Start fresh session'));
      expect(refused.closest('[data-notice]')).toHaveAttribute('data-notice', 'warning');
      await settle();
      expect(screen.queryByText(requestedBeforeKey('Start fresh session'))).toBeNull();
      const feedback = document.querySelector('[data-session-recovery-feedback]');
      expect(feedback).toHaveTextContent(
        'Start fresh session was refused because the API did not accept its API key. Choose Start fresh session again with an accepted API key.',
      );
      expect(feedback?.parentElement?.textContent).not.toContain('key-secret');
      expect(sentAs(api)).toEqual([KEY_A]);
    } finally {
      view.unmount();
    }
  });

  it('keeps a typed input draft when its queued answer is not sent under another key, and reports a sent one only as requested', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = waitingRun(api);
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    const inputs = () => api.callsTo('POST', `/runs/${run.id}/input`);
    const mutations = heldMutations(view);
    try {
      await openRun(run.id);
      const note = await screen.findByRole('textbox', { name: /note/i });
      await user.type(note, 'keep me');
      await waitFor(() => expect(button('Submit input')).toBeEnabled());
      await user.click(button('Submit input'));
      await waitFor(() => expect(mutations.state.queued).toBe(true));
      otherTab(KEY_B);
      mutations.release();
      expect(await screen.findByText(notSentByKey('Submit input'))).toBeVisible();
      await settle();
      expect(inputs()).toHaveLength(0);
      expect(screen.getByRole('textbox', { name: /note/i })).toHaveValue('keep me');

      delete view.queryClient.getMutationCache().config.onMutate;
      let answer!: (response: Response) => void;
      api.override(
        'POST /runs/:id/input',
        () =>
          new Promise<Response>((resolve) => {
            answer = resolve;
          }),
      );
      await waitFor(() => expect(button('Submit input')).toBeEnabled());
      await user.click(button('Submit input'));
      await waitFor(() => expect(inputs()).toHaveLength(1));
      expect(inputs()[0]!.headers.get('authorization')).toBe(`Bearer ${KEY_B}`);
      otherTab(KEY_A);
      await act(async () => {
        answer(problem(409, 'WAIT_CHANGED', 'Wait wait-secret has moved on.'));
        await Promise.resolve();
      });
      expect(await screen.findByText(requestedBeforeKey('Submit input'))).toBeVisible();
      expect(document.body.textContent).not.toContain('wait-secret');
      expect(inputs()).toHaveLength(1);
    } finally {
      mutations.release();
      view.unmount();
    }
  });

  it('closes a delete-ready review and drops its preview across a key change, and reports a confirmation sent before one only as requested', async () => {
    useApiKeyStore.getState().save(KEY_A);
    const api = new FakeApi();
    const run = startedRun(api, { status: 'succeeded', currentNodeId: 'done' });
    const previewsHeld: (() => void)[] = [];
    let holdPreview = true;
    api.override('POST /runs/deletion-eligibility/preview', ({ body }) => {
      const { runIds } = DeletionSelectionSchema.parse(body);
      const answer = Response.json({
        token: 'a'.repeat(64),
        items: runIds.map((runId) => ({ runId, reasons: [] })),
      });
      return holdPreview
        ? new Promise<Response>((resolve) => previewsHeld.push(() => resolve(answer)))
        : answer;
    });
    let confirm!: (response: Response) => void;
    api.override('POST /runs/deletion-eligibility', ({ body }) => {
      DeletionConfirmationSchema.parse(body);
      return new Promise<Response>((resolve) => {
        confirm = resolve;
      });
    });
    render(<NoticeAnnouncer />);
    const view = renderApp('/runs/' + run.id, api);
    const user = userEvent.setup();
    const previews = () => api.callsTo('POST', '/runs/deletion-eligibility/preview');
    const confirms = () => api.callsTo('POST', '/runs/deletion-eligibility');
    try {
      await openRun(run.id);
      await waitFor(() => expect(button('Review delete-ready history')).toBeEnabled());
      await user.click(button('Review delete-ready history'));
      await screen.findByRole('dialog', { name: 'Mark selected history delete-ready?' });
      await waitFor(() => expect(previews()).toHaveLength(1));

      // The preview read under the first key answers only after the second is stored.
      otherTab(KEY_B);
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      const historyNotice = screen.getByRole('group', { name: 'History result' });
      const closed = within(historyNotice).getByText(
        reviewClosedByKey('Review delete-ready history'),
      );
      expect(closed).toBeVisible();
      expect(historyNotice).not.toHaveAttribute('aria-live');
      await waitFor(() => {
        expect(noticeChannel()).toHaveAttribute('aria-live', 'polite');
        expect(noticeChannel()).toHaveTextContent(reviewClosedByKey('Review delete-ready history'));
      });
      expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
      await waitFor(() => expect(button('Review delete-ready history')).toHaveFocus());
      await act(async () => {
        previewsHeld[0]!();
        await Promise.resolve();
      });
      await settle();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(confirms()).toHaveLength(0);

      // A new review under the second key reads its own preview; its confirmation is sent as B.
      holdPreview = false;
      await user.click(button('Review delete-ready history'));
      expect(screen.queryByText(reviewClosedByKey('Review delete-ready history'))).toBeNull();
      const confirmButton = await screen.findByRole('button', {
        name: 'Confirm delete-ready selection',
      });
      await waitFor(() => expect(confirmButton).toBeEnabled());
      await user.click(confirmButton);
      await waitFor(() => expect(confirms()).toHaveLength(1));
      expect(confirms()[0]!.headers.get('authorization')).toBe(`Bearer ${KEY_B}`);
      expect(previews().map((call) => call.headers.get('authorization'))).toEqual([
        `Bearer ${KEY_A}`,
        `Bearer ${KEY_B}`,
      ]);

      otherTab(KEY_A);
      await act(async () => {
        confirm(Response.json({ token: 'a'.repeat(64), items: [{ runId: run.id, reasons: [] }] }));
        await Promise.resolve();
      });
      expect(
        await within(await screen.findByRole('group', { name: 'History result' })).findByText(
          requestedBeforeKey('Confirm delete-ready selection'),
        ),
      ).toBeVisible();
      expect(screen.queryByText('1 run marked delete-ready.')).toBeNull();
      expect(confirms()).toHaveLength(1);
    } finally {
      previewsHeld.forEach((release) => release());
      view.unmount();
    }
  });
});
