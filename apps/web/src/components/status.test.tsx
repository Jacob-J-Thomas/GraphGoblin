import { loops as loopsApi } from '@graphgoblin/api-client';
import { minimalLoop } from '@graphgoblin/contracts/testing';
import { onlineManager, type QueryClient } from '@tanstack/react-query';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
  type RenderResult,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeApi, problem } from '../__fixtures__/fake-api.js';
import { createAppClient } from '../api/context.js';
import { keys, useLoops } from '../api/queries.js';
import { createQueryClient, Providers } from '../app/bootstrap.js';
import { errorMessage, isOfflineError } from '../lib/utils.js';
import { ErrorState, QueryState } from './status.js';
import { NoticeAnnouncer, REPORT_NOTICE_MS } from './ui/index.js';

function LoopsState({
  keepDataOnError = false,
  probe = false,
}: {
  keepDataOnError?: boolean;
  probe?: boolean;
}) {
  const query = useLoops();
  return (
    <>
      <QueryState query={query} what="Loops" keepDataOnError={keepDataOnError}>
        {(loops) => <p>{loops.map((loop) => loop.name).join(', ')}</p>}
      </QueryState>
      {/* How many reads have failed, as this render saw them. */}
      {probe ? (
        <p hidden data-testid="failed-reads">
          {query.errorUpdateCount}
        </p>
      ) : null}
    </>
  );
}

function mountState(api: FakeApi, { keepDataOnError = false, probe = false } = {}) {
  const queryClient = createQueryClient();
  queryClient.setDefaultOptions({
    queries: { ...queryClient.getDefaultOptions().queries, retryDelay: 0 },
  });
  const client = createAppClient('http://graphgoblin.test', api.fetch);
  const tree = () => (
    <Providers client={client} queryClient={queryClient}>
      <LoopsState keepDataOnError={keepDataOnError} probe={probe} />
    </Providers>
  );
  const view = render(tree());
  // Render the same screen again, as anything unrelated to its query may.
  return { ...view, queryClient, renderAgain: () => view.rerender(tree()) };
}

/** The words the shared announcer holds at one politeness. */
function announced(announcer: RenderResult, politeness: 'polite' | 'assertive'): string {
  return announcer.container.querySelector(`[aria-live="${politeness}"]`)?.textContent ?? '';
}

function dismiss(notice: HTMLElement): HTMLElement {
  return within(notice).getByRole('button', { name: 'Dismiss notice' });
}

/**
 * GET /loops fails with a server error saying `detail()` while `failing()` holds, and is answered
 * otherwise. Every failed read raises a new error object, as each failed poll does.
 */
function failLoops(
  api: FakeApi,
  failing: () => boolean,
  detail: () => string = () => 'loops table locked',
): void {
  api.override('GET /loops', (call) =>
    failing() ? problem(500, 'INTERNAL', detail()) : api.builtIn(call),
  );
}

/** What the real API client raises when the API cannot be reached at all. */
function unreachableError(): Promise<unknown> {
  const api = new FakeApi();
  api.offline = true;
  return loopsApi.list(createAppClient('http://graphgoblin.test', api.fetch)).then(
    () => {
      throw new Error('an offline API answered');
    },
    (error: unknown) => error,
  );
}

/**
 * Read Loops again through its query and wait for the read to end. Each tick of the Loops page's
 * polling (useLoops(5000)) makes the same read.
 */
async function readAgain(queryClient: QueryClient): Promise<void> {
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: keys.loops });
  });
}

/** Wait until the screen has rendered the failed read that brought their count to `count`. */
async function failedReadsShown(count: number): Promise<void> {
  await waitFor(() => expect(screen.getByTestId('failed-reads').textContent).toBe(String(count)));
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  onlineManager.setOnline(true);
});

describe('QueryState', () => {
  it('keeps Offline visible when a reconnect flap pauses a no-data retry', async () => {
    const api = new FakeApi();
    api.offline = true;
    const view = mountState(api);
    try {
      expect(await screen.findByText('Offline')).toBeInTheDocument();
      act(() => {
        window.dispatchEvent(new Event('online'));
        window.dispatchEvent(new Event('offline'));
      });
      await waitFor(() =>
        expect(view.queryClient.getQueryState(keys.loops)).toMatchObject({
          status: 'pending',
          fetchStatus: 'paused',
          data: undefined,
        }),
      );
      expect(screen.getByText('Offline')).toBeInTheDocument();
      expect(screen.getByText(/Loops needs the GraphGoblin API/)).toBeInTheDocument();
      expect(screen.queryByText(/Loading loops/)).not.toBeInTheDocument();
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('shows Offline for a first fetch paused before it can start', () => {
    onlineManager.setOnline(false);
    const api = new FakeApi();
    const fetch = vi.spyOn(api, 'fetch');
    const view = mountState(api);
    try {
      expect(screen.getByText('Offline')).toBeInTheDocument();
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('keeps loaded data visible when a background refetch pauses', async () => {
    const api = new FakeApi();
    const loop = api.addLoop({ ...minimalLoop(), name: 'cached loop' });
    const view = mountState(api);
    try {
      expect(await screen.findByText(loop.name)).toBeInTheDocument();
      act(() => {
        window.dispatchEvent(new Event('offline'));
        void view.queryClient.refetchQueries({ queryKey: keys.loops });
      });
      await waitFor(() =>
        expect(view.queryClient.getQueryState(keys.loops)?.fetchStatus).toBe('paused'),
      );
      expect(screen.getByText(loop.name)).toBeInTheDocument();
      expect(screen.queryByText('Offline')).not.toBeInTheDocument();
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('closes the Offline warning without fetching, loading or showing data', () => {
    onlineManager.setOnline(false);
    const api = new FakeApi();
    const fetch = vi.spyOn(api, 'fetch');
    const announcer = render(<NoticeAnnouncer />);
    const view = mountState(api);
    try {
      const notice = screen.getByRole('group', { name: 'Offline' });
      expect(announced(announcer, 'polite')).toMatch(/^Offline\. Loops needs/);
      // Synchronously: nothing else runs between the close and the checks after it.
      fireEvent.click(dismiss(notice));
      expect(notice).not.toBeInTheDocument();
      expect(view.container).toBeEmptyDOMElement();
      expect(announced(announcer, 'polite')).toBe('');
      expect(document.body).not.toHaveTextContent(/dismissed/i);
      expect(fetch).not.toHaveBeenCalled();
      expect(view.queryClient.getQueryState(keys.loops)).toMatchObject({
        status: 'pending',
        fetchStatus: 'paused',
        data: undefined,
      });
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('shows a failed load as a lasting error, and closing it changes nothing else', async () => {
    const api = new FakeApi();
    failLoops(api, () => true);
    const announcer = render(<NoticeAnnouncer />);
    const view = mountState(api);
    try {
      const notice = await screen.findByRole('group', { name: 'Could not load loops' });
      expect(within(notice).getByText(/loops table locked/)).toBeInTheDocument();
      expect(announced(announcer, 'assertive')).toMatch(/^Could not load loops\. loops table/);
      const requests = api.callsTo('GET', '/loops').length;
      await userEvent.click(dismiss(notice));
      expect(notice).not.toBeInTheDocument();
      expect(view.container).toBeEmptyDOMElement();
      expect(announced(announcer, 'assertive')).toBe('');
      expect(document.body).not.toHaveTextContent(/dismissed/i);
      expect(view.queryClient.getQueryState(keys.loops)).toMatchObject({
        status: 'error',
        data: undefined,
      });
      expect(api.callsTo('GET', '/loops')).toHaveLength(requests);
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('stays closed while the same failure is read again, until the data loads', async () => {
    const api = new FakeApi();
    const loop = api.addLoop({ ...minimalLoop(), name: 'cached loop' });
    let failing = false;
    failLoops(api, () => failing);
    const announcer = render(<NoticeAnnouncer />);
    const assertive = () => announced(announcer, 'assertive');
    const view = mountState(api, { probe: true });
    const requests = () => api.callsTo('GET', '/loops').length;
    const state = () => view.queryClient.getQueryState(keys.loops);
    try {
      expect(await screen.findByText(loop.name)).toBeInTheDocument();
      const loaded = requests();
      failing = true;
      await readAgain(view.queryClient);
      // Without keepDataOnError the failure takes the place of the data, as before.
      const notice = await screen.findByRole('group', { name: 'Could not load loops' });
      expect(screen.queryByText(loop.name)).not.toBeInTheDocument();
      await waitFor(() => expect(assertive()).toMatch(/^Could not load loops\. loops table/));
      const perRead = requests() - loaded;
      expect(perRead).toBeGreaterThan(0);
      const first = state()?.error;
      expect(first).toBeInstanceOf(Error);
      await userEvent.click(dismiss(notice));
      // Closing removes the notice only: the cached data stays hidden, and nothing is read.
      expect(notice).not.toBeInTheDocument();
      expect(screen.queryByText(loop.name)).not.toBeInTheDocument();
      expect(assertive()).toBe('');
      expect(requests()).toBe(loaded + perRead);

      // The failure goes on: each read fails again in the same words but with a new error object,
      // as each failed poll does. The closed notice stays closed and silent, and the cached data
      // stays hidden.
      let previous: unknown = first;
      for (const count of [2, 3]) {
        await readAgain(view.queryClient);
        await failedReadsShown(count);
        const error = state()?.error;
        expect(error).toBeInstanceOf(Error);
        expect(error).not.toBe(previous);
        expect(errorMessage(error)).toBe(errorMessage(first));
        previous = error;
        expect(requests()).toBe(loaded + perRead * count);
        expect(screen.queryByRole('group')).not.toBeInTheDocument();
        expect(screen.queryByText(loop.name)).not.toBeInTheDocument();
        expect(assertive()).toBe('');
      }

      // Rendering the screen again for anything else brings nothing back either.
      view.renderAgain();
      expect(screen.queryByRole('group')).not.toBeInTheDocument();
      expect(screen.queryByText(loop.name)).not.toBeInTheDocument();
      expect(assertive()).toBe('');
      expect(requests()).toBe(loaded + perRead * 3);

      failing = false;
      await readAgain(view.queryClient);
      expect(await screen.findByText(loop.name)).toBeInTheDocument();
      expect(screen.queryByRole('group')).not.toBeInTheDocument();

      // A failure after the data has loaded again is a new one, though its words are the same.
      failing = true;
      await readAgain(view.queryClient);
      const later = await screen.findByRole('group', { name: 'Could not load loops' });
      expect(within(later).getByText(/loops table locked/)).toBeInTheDocument();
      await waitFor(() => expect(assertive()).toMatch(/^Could not load loops\. loops table/));
      expect(screen.queryByText(loop.name)).not.toBeInTheDocument();
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('shows a failure in other words as a new notice, though the last was closed', async () => {
    const api = new FakeApi();
    const loop = api.addLoop({ ...minimalLoop(), name: 'cached loop' });
    let failing = false;
    let detail = 'loops table locked';
    failLoops(
      api,
      () => failing,
      () => detail,
    );
    const announcer = render(<NoticeAnnouncer />);
    const assertive = () => announced(announcer, 'assertive');
    const view = mountState(api, { probe: true });
    try {
      expect(await screen.findByText(loop.name)).toBeInTheDocument();
      failing = true;
      await readAgain(view.queryClient);
      const closed = await screen.findByRole('group', { name: 'Could not load loops' });
      await userEvent.click(dismiss(closed));
      await readAgain(view.queryClient);
      await failedReadsShown(2);
      expect(screen.queryByRole('group')).not.toBeInTheDocument();
      expect(assertive()).toBe('');

      // The reads fail in other words now: another failure, shown and said afresh.
      detail = 'loops table missing';
      await readAgain(view.queryClient);
      const changed = await screen.findByRole('group', { name: 'Could not load loops' });
      expect(within(changed).getByText(/loops table missing/)).toBeInTheDocument();
      await waitFor(() =>
        expect(assertive()).toMatch(/^Could not load loops\. loops table missing/),
      );
      expect(screen.queryByText(loop.name)).not.toBeInTheDocument();
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('keeps data through a failed refetch with keepDataOnError, without a notice', async () => {
    const api = new FakeApi();
    const loop = api.addLoop({ ...minimalLoop(), name: 'cached loop' });
    let failing = false;
    failLoops(api, () => failing);
    const view = mountState(api, { keepDataOnError: true });
    try {
      expect(await screen.findByText(loop.name)).toBeInTheDocument();
      failing = true;
      await act(async () => {
        await view.queryClient.refetchQueries({ queryKey: keys.loops });
      });
      expect(view.queryClient.getQueryState(keys.loops)?.status).toBe('error');
      expect(screen.getByText(loop.name)).toBeInTheDocument();
      expect(screen.queryByRole('group')).not.toBeInTheDocument();
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });
});

describe('ErrorState', () => {
  it('shows an unreachable API as the Offline warning, other failures as errors', async () => {
    const offline = await unreachableError();
    expect(isOfflineError(offline)).toBe(true);
    vi.useFakeTimers();
    const announcer = render(<NoticeAnnouncer />);
    render(
      <>
        <ErrorState error={offline} what="Loops" />
        <ErrorState error={new Error('disk full')} what="Runs" />
      </>,
    );
    const warning = screen.getByRole('group', { name: 'Offline' });
    expect(within(warning).getByText(/^Loops needs the GraphGoblin API/)).toBeInTheDocument();
    const failed = screen.getByRole('group', { name: 'Could not load runs' });
    expect(within(failed).getByText('disk full')).toBeInTheDocument();
    // A warning is said politely, an error assertively.
    expect(announced(announcer, 'polite')).toMatch(/^Offline\. Loops needs/);
    expect(announced(announcer, 'assertive')).toBe('Could not load runs. disk full');
    // Neither is a report: no time removes them, only their ×.
    act(() => {
      vi.advanceTimersByTime(REPORT_NOTICE_MS * 3);
    });
    expect(warning).toBeInTheDocument();
    expect(failed).toBeInTheDocument();
  });

  it('closes silently, moves focus on, and stays closed while the failure lasts', async () => {
    const announcer = render(<NoticeAnnouncer />);
    const page = (error: unknown) => (
      <>
        <ErrorState error={error} what="Runs" />
        <a href="#next">Next</a>
      </>
    );
    const first = new Error('disk full');
    const view = render(page(first));
    const notice = screen.getByRole('group', { name: 'Could not load runs' });
    await userEvent.click(dismiss(notice));
    expect(notice).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Next' })).toHaveFocus();
    expect(announced(announcer, 'assertive')).toBe('');
    expect(document.body).not.toHaveTextContent(/dismissed/i);

    // The same failure again stays closed and says nothing more: rendered again unchanged, or
    // with a new error object in the same words, as each failed read of a polled query gives.
    for (const again of [first, new Error('disk full'), new Error('disk full')]) {
      view.rerender(page(again));
      expect(screen.queryByRole('group')).not.toBeInTheDocument();
      expect(announced(announcer, 'assertive')).toBe('');
    }
    expect(screen.getByRole('link', { name: 'Next' })).toHaveFocus();
  });

  it('shows other words, another scope or another kind as a new notice', async () => {
    const announcer = render(<NoticeAnnouncer />);
    const page = (error: unknown, what = 'Runs') => (
      <>
        <ErrorState error={error} what={what} />
        <a href="#next">Next</a>
      </>
    );
    const closeNotice = (name: string) =>
      userEvent.click(dismiss(screen.getByRole('group', { name })));
    const view = render(page(new Error('disk full')));
    await closeNotice('Could not load runs');

    // Other words are another failure.
    view.rerender(page(new Error('disk quota exceeded')));
    const changed = screen.getByRole('group', { name: 'Could not load runs' });
    expect(within(changed).getByText('disk quota exceeded')).toBeInTheDocument();
    expect(announced(announcer, 'assertive')).toBe('Could not load runs. disk quota exceeded');
    await closeNotice('Could not load runs');

    // So are the same words for another scope.
    view.rerender(page(new Error('disk quota exceeded'), 'Loops'));
    const scoped = screen.getByRole('group', { name: 'Could not load loops' });
    expect(within(scoped).getByText('disk quota exceeded')).toBeInTheDocument();
    expect(announced(announcer, 'assertive')).toBe('Could not load loops. disk quota exceeded');
    await closeNotice('Could not load loops');

    // An unreachable API is the Offline warning in place of the error, and it too stays closed
    // while it lasts, though each failed read brings a new error.
    view.rerender(page(await unreachableError(), 'Loops'));
    expect(screen.getByRole('group', { name: 'Offline' })).toBeInTheDocument();
    expect(announced(announcer, 'polite')).toMatch(/^Offline\. Loops needs/);
    expect(announced(announcer, 'assertive')).toBe('');
    await closeNotice('Offline');
    view.rerender(page(await unreachableError(), 'Loops'));
    expect(screen.queryByRole('group')).not.toBeInTheDocument();
    expect(announced(announcer, 'polite')).toBe('');
  });
});
