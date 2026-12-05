import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useMemo, useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { DeletionConfirmationSchema, DeletionSelectionSchema } from '@graphgoblin/contracts';
import { FakeApi, problem } from '../__fixtures__/fake-api.js';
import {
  renderApp as renderApplication,
  renderWith as renderInsideApp,
} from '../__fixtures__/render.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import {
  HistoryEligibility,
  HistoryEligibilityControls,
  useHistoryConfirmation,
} from './HistoryEligibility.js';
import { currentCredential, isCurrentCredential, useApiKeyStore } from '../api/api-key.js';
import {
  notSentByKey,
  OPEN_GATE,
  requestedBeforeKey,
  reviewClosedAfterSend,
  reviewClosedByKey,
  type WriteGate,
} from './inspector/RunControls.js';

/** Match bootstrap's shared announcer, which lives outside the app's providers. */
function renderApp(...args: Parameters<typeof renderApplication>) {
  const result = renderApplication(...args);
  render(<NoticeAnnouncer />);
  return result;
}
function renderWith(...args: Parameters<typeof renderInsideApp>) {
  const result = renderInsideApp(...args);
  render(<NoticeAnnouncer />);
  return result;
}
function historyResult() {
  return screen.getByRole('group', { name: 'History result' });
}
function findHistoryResult() {
  return screen.findByRole('group', { name: 'History result' });
}
function sharedChannel(politeness: 'polite' | 'assertive') {
  return document.querySelector<HTMLElement>(
    '[data-notice-announcer] [aria-live="' + politeness + '"]',
  );
}
function closeNotice(notice: HTMLElement) {
  const close = within(notice).getByRole('button', { name: 'Dismiss notice' });
  close.focus();
  fireEvent.click(close);
}
/** Only selector membership is modeled; this is not native inertness, focus or speech evidence. */
function standInForModalMembership() {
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
afterEach(() => {
  vi.useRealTimers();
});

const UNCERTAIN_RECOVERY =
  'The change may or may not have been saved. Review the history again once connected before trying again.';
const CROSSED_RECOVERY =
  "The earlier request's outcome is not shown under the current API key. Check Runs before trying again.";
const NOT_SENT_RECOVERY = 'Nothing was sent. Choose the action again with the current API key.';
const CLOSED_REVIEW_RECOVERY = 'Open a new review with the current API key.';

/** Recovery is ordinary persistent content, not part of the closable box or an announcement. */
function expectDurableRecovery(element: HTMLElement) {
  expect(element).toBeVisible();
  expect(element.closest('[data-notice], [aria-live], [role="alert"], [role="status"]')).toBeNull();
  expect(element).not.toHaveAttribute('aria-atomic');
  expect(element).not.toHaveAttribute('aria-relevant');
}

function fakeConsent() {
  const api = new FakeApi();
  api.override('POST /runs/deletion-eligibility/preview', ({ body }) => {
    const { runIds } = DeletionSelectionSchema.parse(body);
    return Response.json({
      token: 'a'.repeat(64),
      items: runIds.map((runId) => ({ runId, reasons: [] })),
    });
  });
  api.override('POST /runs/deletion-eligibility', ({ body }) => {
    const { runIds, action } = DeletionConfirmationSchema.parse(body);
    for (const id of runIds) {
      const run = api.runs.get(id)!;
      if (action === 'mark')
        run.deletionApproval = {
          confirmedAt: run.createdAt,
          confirmedBy: { ownerId: 'local', kind: 'user', id: 'local' },
        };
      else delete run.deletionApproval;
    }
    return Response.json({
      token: 'b'.repeat(64),
      items: runIds.map((runId) => ({ runId, reasons: [] })),
    });
  });
  return api;
}

it.each(['mark', 'withdraw'] as const)(
  'returns focus to the selection status and announces a successful %s',
  async (action) => {
    const api = fakeConsent(),
      user = userEvent.setup();
    const run = api.addRun({ status: 'succeeded' });
    renderApp('/runs', api);
    await user.click(await screen.findByRole('checkbox', { name: `Select history ${run.id}` }));
    await user.click(
      screen.getByRole('button', {
        name: action === 'mark' ? 'Review delete-ready history' : 'Withdraw delete-ready mark',
      }),
    );
    const dialog = await screen.findByRole('dialog');
    await user.click(
      await within(dialog).findByRole('button', {
        name: action === 'mark' ? 'Confirm delete-ready selection' : 'Confirm withdrawal',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const selection = screen.getByText(/0 selected/);
    expect(selection).toHaveFocus();
    expect(selection).toHaveAttribute('aria-live', 'polite');
    const words =
      action === 'mark' ? '1 run marked delete-ready.' : 'Deletion approval withdrawn for 1 run.';
    const outcome = historyResult();
    expect(outcome).toHaveTextContent(words);
    expect(outcome).not.toHaveAttribute('aria-live');
    expect(outcome.querySelector('[aria-live]')).toBeNull();
    await waitFor(() => expect(sharedChannel('polite')).toHaveTextContent(words));
    expect(sharedChannel('polite')?.children).toHaveLength(1);
  },
);

it('cancels without confirmation, freezes an explicit bulk selection while new history arrives, and shows persisted marks', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const first = api.addRun({ status: 'succeeded' }),
    second = api.addRun({ status: 'failed' });
  const rendered = renderApp('/runs', api);
  expect(screen.getByRole('button', { name: 'Review delete-ready history' })).toBeDisabled();
  for (const run of [first, second])
    await user.click(await screen.findByRole('checkbox', { name: `Select history ${run.id}` }));
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  let dialog = await screen.findByRole('dialog');
  await within(dialog).findByRole('button', { name: 'Confirm delete-ready selection' });
  expect(dialog).toHaveTextContent(
    'permanently remove this history and its owned, unshared workspaces and artifacts',
  );
  await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  expect(api.calls.filter((call) => call.path === '/runs/deletion-eligibility')).toHaveLength(0);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  dialog = await screen.findByRole('dialog');
  const fresh = api.addRun({ status: 'succeeded' });
  await act(() => rendered.queryClient.invalidateQueries({ queryKey: ['runs'] }));
  expect(dialog).not.toHaveTextContent(fresh.id);
  await user.click(within(dialog).getByRole('button', { name: 'Confirm delete-ready selection' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(
    DeletionConfirmationSchema.parse(
      api.calls.find((call) => call.path === '/runs/deletion-eligibility')!.body,
    ).runIds,
  ).toEqual([first.id, second.id]);
  expect(await screen.findAllByText('Delete-ready')).toHaveLength(2);
  expect(screen.getByText('0 selected')).toHaveAttribute('aria-live', 'polite');
  for (const name of ['Review delete-ready history', 'Withdraw delete-ready mark']) {
    expect(screen.getByRole('button', { name })).toHaveAccessibleDescription(
      'Select runs to review or withdraw their delete-ready marks.',
    );
  }
  expect(api.runs.get(fresh.id)?.deletionApproval).toBeUndefined();
  await user.selectOptions(screen.getByLabelText('Status'), 'failed');
  expect(screen.getByText('0 selected')).toBeInTheDocument();
});

it('removes vanished rows from selection before the next review', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const gone = api.addRun(),
    kept = api.addRun();
  const rendered = renderApp('/runs', api);
  await user.click(await screen.findByRole('checkbox', { name: `Select history ${gone.id}` }));
  api.runs.delete(gone.id);
  await act(() => rendered.queryClient.invalidateQueries({ queryKey: ['runs'] }));
  await waitFor(() =>
    expect(
      screen.queryByRole('checkbox', { name: `Select history ${gone.id}` }),
    ).not.toBeInTheDocument(),
  );
  await user.click(screen.getByRole('checkbox', { name: `Select history ${kept.id}` }));
  expect(screen.getByText('1 selected')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  expect(await screen.findByRole('dialog')).not.toHaveTextContent(gone.id);
});

it('formats deletion confirmation time using the inspector local date convention', async () => {
  const api = fakeConsent();
  const ts = '2026-10-26T07:15:09.424Z';
  const run = api.addRun({
    status: 'succeeded',
    deletionApproval: {
      confirmedAt: ts,
      confirmedBy: { ownerId: 'local', kind: 'user', id: 'local' },
    },
  });
  renderApp(`/runs/${run.id}`, api);
  const label = await screen.findByText(/Delete-ready: confirmed by/);
  expect(label).toHaveTextContent(new Date(ts).toLocaleString());
  expect(label).not.toHaveTextContent(ts);
});

it('shows every protection reason and permits explicit withdrawal', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'paused' });
  api.override('POST /runs/deletion-eligibility/preview', () =>
    Response.json({
      token: 'a'.repeat(64),
      items: [{ runId: run.id, reasons: ['Run is paused; protected.'] }],
    }),
  );
  renderWith(<HistoryEligibility runIds={[run.id]} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  let dialog = await screen.findByRole('dialog');
  expect(await within(dialog).findByText('Run is paused; protected.')).toBeVisible();
  expect(
    within(dialog).getByRole('button', { name: 'Confirm delete-ready selection' }),
  ).toBeDisabled();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Withdraw delete-ready mark' }));
  dialog = await screen.findByRole('dialog');
  await user.click(within(dialog).getByRole('button', { name: 'Confirm withdrawal' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(DeletionConfirmationSchema.parse(api.calls.at(-1)!.body).action).toBe('withdraw');
});

it('reports a preview error or a stale save, leaves history untouched, and requires a new review', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  api.override('POST /runs/deletion-eligibility/preview', () => problem(503, 'UNAVAILABLE'));
  renderWith(<HistoryEligibility runIds={[run.id]} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  expect(await screen.findByRole('group', { name: 'History review error' })).toHaveTextContent(
    'UNAVAILABLE',
  );
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  api.override('POST /runs/deletion-eligibility/preview', () =>
    Response.json({ token: 'a'.repeat(64), items: [{ runId: run.id, reasons: [] }] }),
  );
  api.override('POST /runs/deletion-eligibility', () =>
    problem(409, 'DELETION_SELECTION_STALE', 'Review the selection again.'),
  );
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  await user.click(await screen.findByRole('button', { name: 'Confirm delete-ready selection' }));
  expect(await screen.findByRole('group', { name: 'History review error' })).toHaveTextContent(
    'DELETION_SELECTION_STALE',
  );
  expect(screen.getByRole('button', { name: 'Confirm delete-ready selection' })).toBeDisabled();
  expect(run.deletionApproval).toBeUndefined();
});

it('does not reopen a cancelled dialog when its pending preview arrives', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun();
  let finish!: (response: Response) => void;
  api.override(
    'POST /runs/deletion-eligibility/preview',
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  renderWith(<HistoryEligibility runIds={[run.id]} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  expect(await within(screen.getByRole('dialog')).findByRole('status')).toHaveTextContent(
    'Checking selected history',
  );
  await user.click(screen.getByRole('button', { name: 'Cancel' }));
  await act(async () => {
    finish(Response.json({ token: 'a'.repeat(64), items: [{ runId: run.id, reasons: [] }] }));
    await Promise.resolve();
  });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});

it.each([200, 409])(
  'keeps a newer review intact when a dismissed pending save returns HTTP %i',
  async (status) => {
    const api = fakeConsent(),
      user = userEvent.setup();
    const run = api.addRun({ status: 'succeeded' });
    let finish!: (response: Response) => void;
    api.override(
      'POST /runs/deletion-eligibility',
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    renderWith(<HistoryEligibility runIds={[run.id]} />, '/', api);
    await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
    await user.click(await screen.findByRole('button', { name: 'Confirm delete-ready selection' }));
    expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled();
    const modal = screen.getByRole('dialog');
    if (!(modal instanceof HTMLDialogElement)) throw new Error('Expected a native dialog.');
    // The native dialog can already be closed (for example by repeated Escape).
    act(() => modal.close());
    await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
    await screen.findByRole('dialog');
    await act(async () => {
      finish(
        status === 200
          ? Response.json({ token: 'b'.repeat(64), items: [] })
          : problem(409, 'DELETION_SELECTION_STALE'),
      );
      await Promise.resolve();
    });
    expect(screen.getByRole('dialog')).toBeVisible();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(
      within(screen.getByRole('dialog')).queryByRole('group', { name: 'History review error' }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole('button', { name: 'Confirm delete-ready selection' }),
    ).toBeEnabled();
  },
);

/**
 * The inspector's arrangement for one visit of one run (#416): the view owns the confirmation, an
 * outage replaces its gate, and the run section presenting the controls can be withheld.
 */
function InspectorGate({ runId }: { runId: string }) {
  const [state, setState] = useState(() => gateFor(undefined));
  const [presented, setPresented] = useState(true);
  const [visit] = useState(() => ({}));
  const confirmation = useHistoryConfirmation({ owner: visit, availability: state.gate });
  return (
    <>
      <button type="button" onClick={() => setState(gateFor('This browser is offline.'))}>
        Lose connection
      </button>
      <button type="button" onClick={() => setState(gateFor(undefined))}>
        Read again
      </button>
      <button type="button" onClick={() => setPresented((value) => !value)}>
        Withhold or show the run
      </button>
      <p data-testid="confirmation-state">
        {confirmation.pending
          ? 'pending'
          : confirmation.settled?.result.saved
            ? 'saved'
            : confirmation.settled
              ? 'failed'
              : 'idle'}
      </p>
      {presented ? (
        <HistoryEligibilityControls runIds={[runId]} confirmation={confirmation} />
      ) : null}
    </>
  );
}
let currentGate: WriteGate | undefined;
function gateFor(blocked: string | undefined) {
  const gate: WriteGate = {
    blocked,
    open: () => blocked === undefined && currentGate === gate,
    shown: () => true,
  };
  currentGate = gate;
  return { gate };
}

const posts = (api: FakeApi, path: string) => api.callsTo('POST', path);

it('expires an open review and its late preview when the inspector loses the run (#416)', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  let finish!: (response: Response) => void;
  api.override(
    'POST /runs/deletion-eligibility/preview',
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  renderWith(<InspectorGate runId={run.id} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  expect(await within(screen.getByRole('dialog')).findByRole('status')).toHaveTextContent(
    'Checking selected history',
  );
  await user.click(screen.getByRole('button', { name: 'Lose connection' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Review delete-ready history' })).toBeDisabled();
  await act(async () => {
    finish(Response.json({ token: 'a'.repeat(64), items: [{ runId: run.id, reasons: [] }] }));
    await Promise.resolve();
  });
  // Reconnecting does not revive the earlier review or its preview.
  await user.click(screen.getByRole('button', { name: 'Read again' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(0);
  // A new review under the current gate works as before.
  api.override('POST /runs/deletion-eligibility/preview', () =>
    Response.json({ token: 'a'.repeat(64), items: [{ runId: run.id, reasons: [] }] }),
  );
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  await user.click(await screen.findByRole('button', { name: 'Confirm delete-ready selection' }));
  await waitFor(() => expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1));
});

it('sends no preview while the inspector gate is blocked (#416)', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  renderWith(<InspectorGate runId={run.id} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Lose connection' }));
  for (const name of ['Review delete-ready history', 'Withdraw delete-ready mark']) {
    expect(screen.getByRole('button', { name })).toBeDisabled();
    await user.click(screen.getByRole('button', { name }));
  }
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(0);
});

it('reports the uncertain outcome of a confirmation already sent when its review expires (#416)', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  let fail!: (error: Error) => void;
  api.override(
    'POST /runs/deletion-eligibility',
    () =>
      new Promise<Response>((_resolve, reject) => {
        fail = reject;
      }),
  );
  renderWith(<InspectorGate runId={run.id} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  await user.click(await screen.findByRole('button', { name: 'Confirm delete-ready selection' }));
  expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'Lose connection' }));
  await act(async () => {
    fail(new TypeError('Failed to fetch'));
    await Promise.resolve();
  });
  expect(await findHistoryResult()).toHaveTextContent(/The change may or may not have been saved/);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1);
});

it.each(['fails in transport', 'succeeds'] as const)(
  'opens no second review after reconnecting while a confirmation sent before the outage is unresolved, and reports it when it %s (#416)',
  async (settle) => {
    const api = fakeConsent(),
      user = userEvent.setup();
    const run = api.addRun({ status: 'succeeded' });
    let finish!: (response: Response) => void;
    let fail!: (error: Error) => void;
    api.override(
      'POST /runs/deletion-eligibility',
      () =>
        new Promise<Response>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    renderWith(<InspectorGate runId={run.id} />, '/', api);
    const review = () => screen.getByRole('button', { name: 'Review delete-ready history' });
    const withdraw = () => screen.getByRole('button', { name: 'Withdraw delete-ready mark' });
    await user.click(review());
    await user.click(await screen.findByRole('button', { name: 'Confirm delete-ready selection' }));
    expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Lose connection' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    // The view reads the run again under a new gate; the confirmation sent earlier is unresolved.
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    expect(review()).toBeDisabled();
    expect(withdraw()).toBeDisabled();
    // An attempt to open a replacement review opens nothing and sends no preview.
    await user.click(review());
    await user.click(withdraw());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
    await act(async () => {
      if (settle === 'succeeds')
        finish(Response.json({ token: 'b'.repeat(64), items: [{ runId: run.id, reasons: [] }] }));
      else fail(new TypeError('Failed to fetch'));
      await Promise.resolve();
    });
    const outcome =
      settle === 'succeeds'
        ? '1 run marked delete-ready.'
        : /The change may or may not have been saved/;
    expect(await findHistoryResult()).toHaveTextContent(outcome);
    await waitFor(() => expect(review()).toBeEnabled());
    expect(withdraw()).toBeEnabled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1);
    expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
  },
);

it('reports the outcome of a pending confirmation the browser dismissed (#416)', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  let fail!: (error: Error) => void;
  api.override(
    'POST /runs/deletion-eligibility',
    () =>
      new Promise<Response>((_resolve, reject) => {
        fail = reject;
      }),
  );
  renderWith(<HistoryEligibility runIds={[run.id]} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  await user.click(await screen.findByRole('button', { name: 'Confirm delete-ready selection' }));
  expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled();
  const modal = screen.getByRole('dialog');
  if (!(modal instanceof HTMLDialogElement)) throw new Error('Expected a native dialog.');
  // The browser has already closed the native dialog (for example by repeated Escape). Once that
  // dismissal is handled, the dismissed review no longer holds the controls.
  act(() => modal.close());
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Review delete-ready history' })).toBeEnabled(),
  );
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await act(async () => {
    fail(new TypeError('Failed to fetch'));
    await Promise.resolve();
  });
  expect(await findHistoryResult()).toHaveTextContent(/The change may or may not have been saved/);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1);
});

/** Confirms the open review once its preview has been read. */
async function confirmReview(user: ReturnType<typeof userEvent.setup>) {
  const confirm = await screen.findByRole('button', { name: 'Confirm delete-ready selection' });
  await waitFor(() => expect(confirm).toBeEnabled());
  await user.click(confirm);
}

it.each(['fails in transport', 'succeeds'] as const)(
  'keeps a confirmation sent before its controls were withheld the only one in the controls shown again, and reports there when it %s (#416)',
  async (settle) => {
    const api = fakeConsent(),
      user = userEvent.setup();
    const run = api.addRun({ status: 'succeeded' });
    let finish!: (response: Response) => void;
    let fail!: (error: Error) => void;
    api.override(
      'POST /runs/deletion-eligibility',
      () =>
        new Promise<Response>((resolve, reject) => {
          finish = resolve;
          fail = reject;
        }),
    );
    renderWith(<InspectorGate runId={run.id} />, '/', api);
    const review = () => screen.getByRole('button', { name: 'Review delete-ready history' });
    const withdraw = () => screen.getByRole('button', { name: 'Withdraw delete-ready mark' });
    const toggle = () => screen.getByRole('button', { name: 'Withhold or show the run' });
    await user.click(review());
    await confirmReview(user);
    expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled();
    const original = review();
    // An outage expires the review, and the run section presenting the controls is withheld.
    await user.click(screen.getByRole('button', { name: 'Lose connection' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(toggle());
    expect(original).not.toBeInTheDocument();
    // The run is read again under a new gate and shown again with new controls, which the
    // confirmation sent before, still unresolved, alone holds.
    await user.click(screen.getByRole('button', { name: 'Read again' }));
    await user.click(toggle());
    expect(review()).not.toBe(original);
    expect(review()).toBeDisabled();
    expect(withdraw()).toBeDisabled();
    await user.click(review());
    await user.click(withdraw());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
    await act(async () => {
      if (settle === 'succeeds')
        finish(Response.json({ token: 'b'.repeat(64), items: [{ runId: run.id, reasons: [] }] }));
      else fail(new TypeError('Failed to fetch'));
      await Promise.resolve();
    });
    // The controls shown now report its outcome, and a new review may open only now.
    const outcome =
      settle === 'succeeds'
        ? '1 run marked delete-ready.'
        : /The change may or may not have been saved/;
    expect(await findHistoryResult()).toHaveTextContent(outcome);
    await waitFor(() => expect(review()).toBeEnabled());
    expect(withdraw()).toBeEnabled();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1);
    api.override('POST /runs/deletion-eligibility', () =>
      Response.json({ token: 'b'.repeat(64), items: [{ runId: run.id, reasons: [] }] }),
    );
    await user.click(review());
    await confirmReview(user);
    await waitFor(() => expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(2));
    expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(2);
  },
);

it('keeps a browser dismissal of a pending confirmation through withheld controls: a newer review is not confirmed before the first settles, which reports beside it (#416)', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  let finish!: (response: Response) => void;
  api.override(
    'POST /runs/deletion-eligibility',
    () =>
      new Promise<Response>((resolve) => {
        finish = resolve;
      }),
  );
  renderWith(<InspectorGate runId={run.id} />, '/', api);
  const review = () => screen.getByRole('button', { name: 'Review delete-ready history' });
  const toggle = () => screen.getByRole('button', { name: 'Withhold or show the run' });
  await user.click(review());
  await confirmReview(user);
  expect(await screen.findByRole('button', { name: 'Saving…' })).toBeDisabled();
  const modal = screen.getByRole('dialog');
  if (!(modal instanceof HTMLDialogElement)) throw new Error('Expected a native dialog.');
  // The browser has already closed the native dialog (for example by repeated Escape).
  act(() => modal.close());
  await waitFor(() => expect(review()).toBeEnabled());
  // Withheld and shown again, the controls keep that dismissal.
  await user.click(toggle());
  await user.click(toggle());
  expect(review()).toBeEnabled();
  // A newer review reads its own preview but cannot be confirmed while the first is pending.
  await user.click(review());
  const dialog = await screen.findByRole('dialog');
  await waitFor(() => expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(2));
  await waitFor(() => expect(within(dialog).queryByRole('status')).not.toBeInTheDocument());
  expect(within(dialog).getByRole('button', { name: 'Saving…' })).toBeDisabled();
  await act(async () => {
    finish(problem(409, 'DELETION_SELECTION_STALE'));
    await Promise.resolve();
  });
  // The first confirmation reports beside the controls, never in the newer review.
  expect(await findHistoryResult()).toHaveTextContent(/^Not saved: .*DELETION_SELECTION_STALE/);
  expect(screen.getByRole('dialog')).toBeVisible();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(
    within(screen.getByRole('dialog')).queryByRole('group', { name: 'History review error' }),
  ).not.toBeInTheDocument();
  expect(
    await screen.findByRole('button', { name: 'Confirm delete-ready selection' }),
  ).toBeEnabled();
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1);
});

it('clears the Runs selection after a successful withdrawal', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({
    status: 'succeeded',
    deletionApproval: {
      confirmedAt: '2026-10-26T07:15:09.424Z',
      confirmedBy: { ownerId: 'local', kind: 'user', id: 'local' },
    },
  });
  renderApp('/runs', api);
  await user.click(await screen.findByRole('checkbox', { name: `Select history ${run.id}` }));
  await user.click(screen.getByRole('button', { name: 'Withdraw delete-ready mark' }));
  await user.click(await screen.findByRole('button', { name: 'Confirm withdrawal' }));
  await waitFor(() => expect(screen.getByText('0 selected')).toBeInTheDocument());
  expect(api.runs.get(run.id)?.deletionApproval).toBeUndefined();
});

it('keeps a retained run selected when polling moves its protected status outside the filter', async () => {
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'failed' });
  const rendered = renderApp('/runs?status=failed', api);
  await user.click(await screen.findByRole('checkbox', { name: `Select history ${run.id}` }));
  run.status = 'running';
  api.override('POST /runs/deletion-eligibility/preview', () =>
    Response.json({
      token: 'a'.repeat(64),
      items: [{ runId: run.id, reasons: ['Run is running; protected.'] }],
    }),
  );
  await act(() => rendered.queryClient.invalidateQueries({ queryKey: ['runs'] }));
  await waitFor(() =>
    expect(
      screen.queryByRole('checkbox', { name: `Select history ${run.id}` }),
    ).not.toBeInTheDocument(),
  );
  expect(screen.getByText('1 selected')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  expect(await screen.findByText('Run is running; protected.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Confirm delete-ready selection' })).toBeDisabled();
});

/**
 * The inspector's arrangement under accepted API-key credentials (#562): its gate is issued under
 * the credential accepted at render and replaced when another is accepted.
 */
function KeyedInspector({ runId }: { runId: string }) {
  const generation = useApiKeyStore((state) => state.generation);
  const rejected = useApiKeyStore((state) => state.rejected);
  const [visit] = useState(() => ({}));
  const [presented, setPresented] = useState(true);
  const gate = useMemo<WriteGate>(() => {
    const credential = { generation, rejected };
    return {
      blocked: undefined,
      credential,
      open: () => isCurrentCredential(credential),
      shown: () => true,
    };
  }, [generation, rejected]);
  const confirmation = useHistoryConfirmation({ owner: visit, availability: gate });
  return (
    <>
      <button type="button" onClick={() => setPresented((value) => !value)}>
        Withhold or show the run
      </button>
      <p data-testid="confirmation-state">
        {confirmation.pending
          ? 'pending'
          : confirmation.settled?.result.saved
            ? 'saved'
            : confirmation.settled
              ? 'failed'
              : 'idle'}
      </p>
      {presented ? (
        <HistoryEligibilityControls runIds={[runId]} confirmation={confirmation} />
      ) : null}
    </>
  );
}

it('does not say nothing was sent when a delete-ready review whose confirmation was already sent and refused closes across a key change (#649)', async () => {
  useApiKeyStore.getState().save('gg_A');
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  api.override('POST /runs/deletion-eligibility', () =>
    problem(409, 'DELETION_CONFLICT', 'Run run-secret changed.'),
  );
  renderWith(<KeyedInspector runId={run.id} />, '/', api);
  const mark = screen.getByRole('button', { name: 'Review delete-ready history' });
  await user.click(mark);
  const confirm = await screen.findByRole('button', { name: 'Confirm delete-ready selection' });
  await waitFor(() => expect(confirm).toBeEnabled());
  await user.click(confirm);
  expect(await screen.findByRole('group', { name: 'History review error' })).toHaveTextContent(
    'run-secret',
  );
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1);

  act(() => useApiKeyStore.getState().save('gg_B'));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  const closed = reviewClosedAfterSend('Review delete-ready history');
  expect(historyResult()).toHaveTextContent(closed);
  expect(historyResult()).toHaveAttribute('data-notice', 'warning');
  await waitFor(() => expect(sharedChannel('polite')).toHaveTextContent(closed));
  await waitFor(() => expect(mark).toHaveFocus());
  const recovery = screen.getByText(
    'A confirmation from the closed review was already sent; its outcome is not shown under the current API key. Check Runs before opening a new review.',
  );
  expectDurableRecovery(recovery);
  expect(document.body).not.toHaveTextContent('Nothing was sent');
  expect(document.body.textContent).not.toContain('run-secret');
  closeNotice(historyResult());
  expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
  expectDurableRecovery(recovery);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1);
});

it('closes a withdrawal review when another key is accepted, names its trigger and returns focus to it (#562)', async () => {
  useApiKeyStore.getState().save('gg_A');
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  renderWith(<KeyedInspector runId={run.id} />, '/', api);
  const withdraw = screen.getByRole('button', { name: 'Withdraw delete-ready mark' });
  await user.click(withdraw);
  await screen.findByRole('button', { name: 'Confirm withdrawal' });
  act(() => useApiKeyStore.getState().save('gg_B'));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(historyResult()).toHaveTextContent(reviewClosedByKey('Withdraw delete-ready mark'));
  expect(historyResult()).not.toHaveAttribute('aria-live');
  await waitFor(() =>
    expect(sharedChannel('polite')).toHaveTextContent(
      reviewClosedByKey('Withdraw delete-ready mark'),
    ),
  );
  await waitFor(() => expect(withdraw).toHaveFocus());
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(0);
});

it('hides a confirmation saved under one key once another is accepted, and reports one settled after the change only as requested (#562)', async () => {
  useApiKeyStore.getState().save('gg_A');
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  renderWith(<KeyedInspector runId={run.id} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  await user.click(await screen.findByRole('button', { name: 'Confirm delete-ready selection' }));
  expect(await findHistoryResult()).toHaveTextContent('1 run marked delete-ready.');
  act(() => useApiKeyStore.getState().save('gg_B'));
  await waitFor(() => expect(screen.queryByRole('group', { name: 'History result' })).toBeNull());
  await waitFor(() => expect(document.body).not.toHaveTextContent('1 run marked delete-ready.'));

  let answer!: (response: Response) => void;
  api.override(
    'POST /runs/deletion-eligibility',
    () =>
      new Promise<Response>((resolve) => {
        answer = resolve;
      }),
  );
  await user.click(screen.getByRole('button', { name: 'Withdraw delete-ready mark' }));
  await user.click(await screen.findByRole('button', { name: 'Confirm withdrawal' }));
  await waitFor(() => expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(2));
  act(() => useApiKeyStore.getState().save('gg_A'));
  await act(async () => {
    answer(problem(409, 'DELETION_CONFLICT', 'Run run-secret changed.'));
    await Promise.resolve();
  });
  expect(await findHistoryResult()).toHaveTextContent(requestedBeforeKey('Confirm withdrawal'));
  expect(document.body.textContent).not.toContain('run-secret');
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(2);
  expect(screen.queryByRole('dialog')).toBeNull();
  const recovery = screen.getByText(CROSSED_RECOVERY);
  expectDurableRecovery(recovery);
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
  closeNotice(historyResult());
  expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
  expect(screen.getByText(CROSSED_RECOVERY)).toBe(recovery);
  expectDurableRecovery(recovery);
  await waitFor(() => expect(sharedChannel('polite')).toBeEmptyDOMElement());
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(2);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(2);
  expect(run.deletionApproval).toBeDefined();
  const toggle = screen.getByRole('button', { name: 'Withhold or show the run' });
  await user.click(toggle);
  expect(screen.queryByText(CROSSED_RECOVERY)).toBeNull();
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
  await user.click(toggle);
  expectDurableRecovery(screen.getByText(CROSSED_RECOVERY));
  expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
  expect(sharedChannel('polite')).toBeEmptyDOMElement();
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
  expect(document.body.textContent).not.toContain('run-secret');
  expect(document.body.textContent).not.toContain('DELETION_CONFLICT');
  expect(document.body.textContent).not.toContain(run.id);
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(2);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(2);
});

it("withholds an earlier key's settled uncertainty and its durable recovery after a credential change", async () => {
  useApiKeyStore.getState().save('gg_A');
  const api = fakeConsent();
  const user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  api.override('POST /runs/deletion-eligibility', () => {
    throw new TypeError('Failed to fetch');
  });
  renderWith(<KeyedInspector runId={run.id} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  await confirmReview(user);
  const notice = await screen.findByRole('group', { name: 'History review error' });
  const recovery = screen.getByText(UNCERTAIN_RECOVERY);
  expectDurableRecovery(recovery);
  closeNotice(notice);
  expect(screen.getByText(UNCERTAIN_RECOVERY)).toBe(recovery);
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
  expect(screen.getByRole('button', { name: 'Confirm delete-ready selection' })).toBeDisabled();
  act(() => useApiKeyStore.getState().save('gg_B'));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.queryByText(UNCERTAIN_RECOVERY)).toBeNull();
  expect(document.body).not.toHaveTextContent('The GraphGoblin API cannot be reached.');
  expect(document.body.textContent).not.toContain(run.id);
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
  const toggle = screen.getByRole('button', { name: 'Withhold or show the run' });
  await user.click(toggle);
  await user.click(toggle);
  expect(screen.queryByText(UNCERTAIN_RECOVERY)).toBeNull();
  expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
  expect(sharedChannel('polite')).toBeEmptyDOMElement();
  expect(sharedChannel('assertive')).toBeEmptyDOMElement();
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1);
  expect(run.deletionApproval).toBeUndefined();
});

it('does not send a confirmation whose key changed before dispatch under a gate that stayed open (#562)', async () => {
  useApiKeyStore.getState().save('gg_A');
  const api = fakeConsent(),
    user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  // A gate whose own check ignores credentials: only the write's dispatch check can refuse it.
  const gate: WriteGate = {
    blocked: undefined,
    credential: currentCredential(),
    open: () => true,
    shown: () => true,
  };
  function Static() {
    const [visit] = useState(() => ({}));
    const confirmation = useHistoryConfirmation({ owner: visit, availability: gate });
    return <HistoryEligibilityControls runIds={[run.id]} confirmation={confirmation} />;
  }
  renderWith(<Static />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  const confirm = await screen.findByRole('button', { name: 'Confirm delete-ready selection' });
  await waitFor(() => expect(confirm).toBeEnabled());
  useApiKeyStore.getState().save('gg_B');
  await user.click(confirm);
  expect(await findHistoryResult()).toHaveTextContent(
    notSentByKey('Confirm delete-ready selection'),
  );
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(0);
  const recovery = screen.getByText(NOT_SENT_RECOVERY);
  expectDurableRecovery(recovery);
  closeNotice(historyResult());
  expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
  expect(screen.getByText(NOT_SENT_RECOVERY)).toBe(recovery);
  expectDurableRecovery(recovery);
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(0);
  expect(run.deletionApproval).toBeUndefined();
});

it('keeps protected selection and recovery available after a silent warning close, then shows a new review', async () => {
  const api = fakeConsent();
  const user = userEvent.setup();
  const run = api.addRun({ status: 'paused' });
  const confirmed = vi.fn();
  api.override('POST /runs/deletion-eligibility/preview', () =>
    Response.json({
      token: 'a'.repeat(64),
      items: [{ runId: run.id, reasons: ['Run is paused; protected.'] }],
    }),
  );
  renderWith(<HistoryEligibility runIds={[run.id]} onConfirmed={confirmed} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  const modal = screen.getByRole('dialog');
  const warning = await within(modal).findByRole('group', { name: 'Protected history' });
  expect(warning).toHaveAttribute('data-notice', 'warning');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  act(() => {
    vi.advanceTimersByTime(70_000);
  });
  expect(warning).toBeVisible();
  closeNotice(warning);
  vi.useRealTimers();
  expect(within(modal).queryByRole('group', { name: 'Protected history' })).toBeNull();
  expect(modal).toBeVisible();
  expect(within(modal).getByRole('button', { name: 'Cancel' })).toHaveFocus();
  expect(within(modal).getByText(run.id)).toBeVisible();
  expect(within(modal).getByText('Run is paused; protected.')).toBeVisible();
  expect(
    within(modal).getByText('Resolve every protected record and review the selection again.'),
  ).toBeVisible();
  const confirm = within(modal).getByRole('button', { name: 'Confirm delete-ready selection' });
  expect(confirm).toBeDisabled();
  fireEvent.click(confirm);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(0);
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
  expect(screen.getByText('1 selected')).toHaveAttribute('aria-live', 'polite');
  expect(run.deletionApproval).toBeUndefined();
  expect(confirmed).not.toHaveBeenCalled();
  await user.click(within(modal).getByRole('button', { name: 'Cancel' }));
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  expect(await screen.findByRole('group', { name: 'Protected history' })).toHaveTextContent(
    'No history will be marked.',
  );
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(2);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(0);
});

it.each(['preview', 'confirmation'] as const)(
  'keeps a closed %s error blocking confirmation and announces a fresh same-text attempt',
  async (stage) => {
    const membership = standInForModalMembership();
    try {
      const api = fakeConsent();
      const user = userEvent.setup();
      const run = api.addRun({ status: 'succeeded' });
      const confirmed = vi.fn();
      const path =
        stage === 'preview' ? '/runs/deletion-eligibility/preview' : '/runs/deletion-eligibility';
      api.override('POST ' + path, () => problem(409, 'DELETION_SELECTION_STALE'));
      renderWith(<HistoryEligibility runIds={[run.id]} onConfirmed={confirmed} />, '/', api);
      await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
      if (stage === 'confirmation') await confirmReview(user);
      const modal = screen.getByRole('dialog');
      const notice = await within(modal).findByRole('group', { name: 'History review error' });
      expect(notice).toHaveTextContent('DELETION_SELECTION_STALE');
      expect(notice).not.toHaveAttribute('aria-live');
      expect(notice.querySelector('[aria-live]')).toBeNull();
      await waitFor(() => {
        const channels = document.querySelectorAll('[aria-live="assertive"]');
        expect(channels).toHaveLength(1);
        expect(modal.querySelector('[aria-live="assertive"]')).toBe(channels[0]);
        expect(channels[0]?.childElementCount).toBe(1);
        expect(channels[0]).toHaveTextContent('DELETION_SELECTION_STALE');
      });
      closeNotice(notice);
      expect(within(modal).queryByRole('group', { name: 'History review error' })).toBeNull();
      expect(sharedChannel('assertive')).toBeEmptyDOMElement();
      expect(modal).toBeVisible();
      expect(within(modal).getByRole('button', { name: 'Cancel' })).toHaveFocus();
      expect(within(modal).getByText('Cancel and review again.')).toBeVisible();
      expect(within(modal).getByText(run.id)).toBeVisible();
      const confirm = within(modal).getByRole('button', { name: 'Confirm delete-ready selection' });
      expect(confirm).toBeDisabled();
      fireEvent.click(confirm);
      expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
      expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(stage === 'preview' ? 0 : 1);
      expect(run.deletionApproval).toBeUndefined();
      expect(confirmed).not.toHaveBeenCalled();
      await user.click(within(modal).getByRole('button', { name: 'Cancel' }));
      await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
      if (stage === 'confirmation') await confirmReview(user);
      expect(await screen.findByRole('group', { name: 'History review error' })).toHaveTextContent(
        'DELETION_SELECTION_STALE',
      );
      await waitFor(() => {
        expect(sharedChannel('assertive')).toHaveTextContent('DELETION_SELECTION_STALE');
        expect(sharedChannel('assertive')?.children).toHaveLength(1);
      });
      expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(2);
      expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(stage === 'preview' ? 0 : 2);
      if (stage === 'confirmation') {
        for (const call of posts(api, '/runs/deletion-eligibility')) {
          expect(DeletionConfirmationSchema.parse(call.body)).toEqual({
            runIds: [run.id],
            action: 'mark',
            token: 'a'.repeat(64),
            confirmed: true,
          });
        }
      }
    } finally {
      membership.mockRestore();
    }
  },
);

it.each([
  [false, false],
  [true, false],
  [false, true],
  [true, true],
] as const)(
  'retains one failure across modal-to-controls handoff and withheld controls (dismiss: %s, offline: %s)',
  async (dismissInModal, offline) => {
    const membership = standInForModalMembership();
    try {
      const api = fakeConsent();
      const user = userEvent.setup();
      const run = api.addRun({ status: 'succeeded' });
      api.override('POST /runs/deletion-eligibility', () => {
        if (offline) throw new TypeError('Failed to fetch');
        return problem(409, 'DELETION_SELECTION_STALE');
      });
      const channel = offline ? 'polite' : 'assertive';
      const modalWords = offline ? /GraphGoblin API cannot be reached/ : /DELETION_SELECTION_STALE/;
      const controlWords = offline
        ? /The change may or may not have been saved/
        : /^Not saved: .*DELETION_SELECTION_STALE/;
      renderWith(<InspectorGate runId={run.id} />, '/', api);
      await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
      await confirmReview(user);
      const error = await screen.findByRole('group', { name: 'History review error' });
      expect(error).toHaveAttribute('data-notice', offline ? 'warning' : 'error');
      await waitFor(() => expect(sharedChannel(channel)).toHaveTextContent(modalWords));
      const modal = screen.getByRole('dialog');
      const modalRecovery = offline ? within(modal).getByText(UNCERTAIN_RECOVERY) : undefined;
      if (modalRecovery) expectDurableRecovery(modalRecovery);
      expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
      if (dismissInModal) {
        closeNotice(error);
        expect(within(modal).queryByRole('group', { name: 'History review error' })).toBeNull();
        if (modalRecovery) {
          expect(within(modal).getByText(UNCERTAIN_RECOVERY)).toBe(modalRecovery);
          expectDurableRecovery(modalRecovery);
        }
        expect(within(modal).getByText('Cancel and review again.')).toBeVisible();
        expect(
          within(modal).getByRole('button', { name: 'Confirm delete-ready selection' }),
        ).toBeDisabled();
        expect(within(modal).getByRole('button', { name: 'Cancel' })).toHaveFocus();
        expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
        expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
        expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1);
      }
      await user.click(screen.getByRole('button', { name: 'Lose connection' }));
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      const controlsRecovery = offline ? screen.getByText(UNCERTAIN_RECOVERY) : undefined;
      if (controlsRecovery) expectDurableRecovery(controlsRecovery);
      if (dismissInModal) {
        expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
        await waitFor(() => expect(sharedChannel(channel)).toBeEmptyDOMElement());
      } else {
        expect(await findHistoryResult()).toHaveTextContent(controlWords);
        expect(screen.getAllByRole('group', { name: 'History result' })).toHaveLength(1);
        await waitFor(() => {
          expect(sharedChannel(channel)).toHaveTextContent(controlWords);
          expect(sharedChannel(channel)?.children).toHaveLength(1);
        });
        closeNotice(historyResult());
        expect(screen.getByText('1 selected')).toHaveFocus();
        expect(sharedChannel(channel)).toBeEmptyDOMElement();
      }
      if (controlsRecovery) {
        expect(screen.getByText(UNCERTAIN_RECOVERY)).toBe(controlsRecovery);
        expectDurableRecovery(controlsRecovery);
      }
      expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
      expect(screen.getByRole('button', { name: 'Review delete-ready history' })).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Withdraw delete-ready mark' })).toBeDisabled();
      const toggle = screen.getByRole('button', { name: 'Withhold or show the run' });
      await user.click(toggle);
      expect(screen.queryByText(UNCERTAIN_RECOVERY)).toBeNull();
      expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
      await user.click(screen.getByRole('button', { name: 'Read again' }));
      await user.click(toggle);
      expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
      expect(screen.queryByRole('group', { name: 'History review error' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Review delete-ready history' })).toBeEnabled();
      if (offline) expectDurableRecovery(screen.getByText(UNCERTAIN_RECOVERY));
      expect(sharedChannel(channel)).toBeEmptyDOMElement();
      expect(screen.getByTestId('confirmation-state')).toHaveTextContent('failed');
      expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
      expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1);
      expect(run.deletionApproval).toBeUndefined();
      await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
      await confirmReview(user);
      expect(await screen.findByRole('group', { name: 'History review error' })).toHaveTextContent(
        modalWords,
      );
      expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(2);
      expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(2);
    } finally {
      membership.mockRestore();
    }
  },
);

/** The public confirmation owner survives presentation changes, as in the inspector. */
function RetainedNoticeVisit({
  runId,
  onConfirmed,
}: {
  runId: string;
  onConfirmed: (ids: string[]) => void;
}) {
  const [owner] = useState(() => ({}));
  const [shown, setShown] = useState(true);
  const confirmation = useHistoryConfirmation({ owner, availability: OPEN_GATE, onConfirmed });
  return (
    <>
      <button type="button" onClick={() => setShown((value) => !value)}>
        Toggle controls
      </button>
      <p data-testid="confirmation-state">
        {confirmation.pending
          ? 'pending'
          : confirmation.settled?.result.saved
            ? 'saved'
            : confirmation.settled
              ? 'failed'
              : 'idle'}
      </p>
      {shown ? <HistoryEligibilityControls runIds={[runId]} confirmation={confirmation} /> : null}
    </>
  );
}

it('retains a successful confirmation while its report pauses, expires or is withheld, then reports a new same-text confirmation', async () => {
  const user = userEvent.setup();
  const api = fakeConsent();
  const run = api.addRun({ status: 'succeeded' });
  const confirmed = vi.fn();
  // Keep the real fixture's schema checks, approval update and recorded requests; delay only
  // delivery of the confirmation response so the controls can be withheld before it settles.
  const deliver = api.fetch;
  let releaseConfirmation!: () => void;
  const confirmationDelivery = new Promise<void>((resolve) => {
    releaseConfirmation = () => resolve();
  });
  api.fetch = async (request) => {
    const response = await deliver(request);
    if (
      request.method === 'POST' &&
      new URL(request.url).pathname === '/runs/deletion-eligibility'
    ) {
      await confirmationDelivery;
    }
    return response;
  };
  renderWith(<RetainedNoticeVisit runId={run.id} onConfirmed={confirmed} />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  await confirmReview(user);
  await waitFor(() => expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1));
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('pending');
  const toggle = screen.getByRole('button', { name: 'Toggle controls' });
  await user.click(toggle);
  await act(async () => {
    releaseConfirmation();
    await Promise.resolve();
  });
  await waitFor(() => expect(screen.getByTestId('confirmation-state')).toHaveTextContent('saved'));
  expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
  expect(confirmed).toHaveBeenCalledOnce();
  // Requests and React's asynchronous delivery have finished. The first presentation now
  // starts under the controlled clock with all six active seconds still available.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  act(() => toggle.focus());
  fireEvent.click(toggle);
  const notice = historyResult();
  expect(notice).toHaveAttribute('data-notice', 'report');
  expect(notice).toHaveTextContent('1 run marked delete-ready.');
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('saved');
  const advance = (ms: number) => {
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  };
  advance(2_000);
  act(() => within(notice).getByRole('button', { name: 'Dismiss notice' }).focus());
  advance(20_000);
  expect(notice).toBeVisible();
  act(() => toggle.focus());
  fireEvent.mouseEnter(notice);
  advance(20_000);
  expect(notice).toBeVisible();
  fireEvent.mouseLeave(notice);
  fireEvent.click(toggle);
  expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
  advance(70_000);
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('saved');
  fireEvent.click(toggle);
  expect(historyResult()).toHaveTextContent('1 run marked delete-ready.');
  advance(3_000);
  expect(historyResult()).toBeVisible();
  advance(1_000);
  expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
  expect(toggle).toHaveFocus();
  expect(document.body).not.toHaveTextContent('1 run marked delete-ready.');
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('saved');
  const fallback = screen.getByText('History selection feedback');
  expect(fallback).toHaveAttribute('tabindex', '-1');
  expect(fallback).not.toHaveAttribute('aria-live');
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(1);
  expect(run.deletionApproval).toBeDefined();
  expect(confirmed).toHaveBeenCalledOnce();
  expect(confirmed).toHaveBeenCalledWith([run.id]);
  // The controlled phase contains no request or asynchronous Testing Library wait. Restore
  // ordinary delivery before the next genuine preview and confirmation with identical words.
  vi.useRealTimers();
  await user.click(screen.getByRole('button', { name: 'Review delete-ready history' }));
  await confirmReview(user);
  expect(await findHistoryResult()).toHaveTextContent('1 run marked delete-ready.');
  closeNotice(historyResult());
  expect(document.body).not.toHaveTextContent('1 run marked delete-ready.');
  expect(screen.getByText('1 selected')).toHaveFocus();
  expect(screen.getByTestId('confirmation-state')).toHaveTextContent('saved');
  await user.click(toggle);
  await user.click(toggle);
  expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(2);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(2);
  expect(confirmed).toHaveBeenCalledTimes(2);
});

it('keeps a non-live credential-expiry focus fallback after its warning closes without sending or revealing the old selection', async () => {
  useApiKeyStore.getState().save('gg_A');
  const api = fakeConsent();
  const user = userEvent.setup();
  const run = api.addRun({ status: 'succeeded' });
  function CredentialGate() {
    const generation = useApiKeyStore((state) => state.generation);
    const rejected = useApiKeyStore((state) => state.rejected);
    const [owner] = useState(() => ({}));
    const gate = useMemo<WriteGate>(() => {
      const credential = { generation, rejected };
      return {
        credential,
        blocked: rejected ? 'Choose an accepted API key.' : undefined,
        open: () => !rejected && isCurrentCredential(credential),
        shown: () => true,
      };
    }, [generation, rejected]);
    const confirmation = useHistoryConfirmation({ owner, availability: gate });
    return <HistoryEligibilityControls runIds={[run.id]} confirmation={confirmation} />;
  }
  renderWith(<CredentialGate />, '/', api);
  await user.click(screen.getByRole('button', { name: 'Withdraw delete-ready mark' }));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Confirm withdrawal' })).toBeEnabled(),
  );
  act(() => useApiKeyStore.getState().markRejected());
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  const warning = await findHistoryResult();
  expect(warning).toHaveAttribute('data-notice', 'warning');
  expect(warning).toHaveTextContent(reviewClosedByKey('Withdraw delete-ready mark'));
  expect(warning).not.toHaveTextContent(run.id);
  const fallback = screen.getByText('History selection feedback');
  await waitFor(() => expect(fallback).toHaveFocus());
  expect(fallback).not.toHaveAttribute('aria-live');
  const recovery = screen.getByText(CLOSED_REVIEW_RECOVERY);
  expectDurableRecovery(recovery);
  closeNotice(warning);
  expect(screen.queryByRole('group', { name: 'History result' })).toBeNull();
  expect(screen.getByText('1 selected')).toHaveFocus();
  expect(fallback).toBeInTheDocument();
  expect(screen.getByText(CLOSED_REVIEW_RECOVERY)).toBe(recovery);
  expectDurableRecovery(recovery);
  expect(screen.getByRole('button', { name: 'Withdraw delete-ready mark' })).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Review delete-ready history' })).toBeDisabled();
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1);
  expect(posts(api, '/runs/deletion-eligibility')).toHaveLength(0);
  expect(run.deletionApproval).toBeUndefined();
});

const SELECTION_GUIDANCE =
  'Deselect runs until 500 or fewer remain to review or withdraw delete-ready marks.';

it('keeps both actions disabled above 500 selected runs with visible guidance to deselect, and reviews exactly 500 by keyboard (#629)', async () => {
  const api = fakeConsent();
  const user = userEvent.setup();
  const ids = Array.from({ length: 501 }, () => api.addRun({ status: 'succeeded' }).id);
  function Batch() {
    const [selected, setSelected] = useState(ids);
    return (
      <>
        <button type="button" onClick={() => setSelected((current) => current.slice(1))}>
          Deselect one
        </button>
        <HistoryEligibility runIds={selected} />
      </>
    );
  }
  renderWith(<Batch />, '/', api);
  // Durable, actionable guidance that describes the retained disabled actions.
  expectDurableRecovery(screen.getByText(SELECTION_GUIDANCE));
  for (const name of ['Review delete-ready history', 'Withdraw delete-ready mark']) {
    const action = screen.getByRole('button', { name });
    expect(action).toBeDisabled();
    expect(action).toHaveAccessibleDescription(SELECTION_GUIDANCE);
    await user.dblClick(action);
  }
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(0);
  expect(screen.getByText('501 selected')).toHaveAttribute('aria-live', 'polite');
  await user.click(screen.getByRole('button', { name: 'Deselect one' }));
  expect(screen.queryByText(SELECTION_GUIDANCE)).toBeNull();
  expect(screen.getByText('500 selected')).toHaveAttribute('aria-live', 'polite');
  const review = screen.getByRole('button', { name: 'Review delete-ready history' });
  expect(review).toBeEnabled();
  expect(review).not.toHaveAttribute('aria-describedby');
  act(() => review.focus());
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('dialog')).toBeVisible();
  await waitFor(() => expect(posts(api, '/runs/deletion-eligibility/preview')).toHaveLength(1));
  const [request] = posts(api, '/runs/deletion-eligibility/preview');
  expect(DeletionSelectionSchema.parse(request!.body).runIds).toEqual(ids.slice(1));
});
