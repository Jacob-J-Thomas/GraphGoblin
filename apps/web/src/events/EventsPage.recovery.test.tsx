import userEvent from '@testing-library/user-event';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useIsMutating } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../app/App.js';
import { FakeApi, TS } from '../__fixtures__/fake-api.js';
import { renderApp, renderWith, type Rendered } from '../__fixtures__/render.js';
import { NoticeAnnouncer, REPORT_NOTICE_MS } from '../components/ui/index.js';

function event(id: string, type = 'chosen') {
  return {
    id,
    ownerId: 'local',
    type,
    payload: id,
    receivedAt: id === 'new-arrival' ? '2098-01-01T00:00:00.000Z' : TS,
    source: 'api',
    runIds: [],
  };
}

async function poll() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
}

async function refresh(user: ReturnType<typeof userEvent.setup>) {
  const button = screen.getByRole('button', { name: 'Refresh' });
  await waitFor(() => {
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('aria-disabled', 'true');
  });
  await user.click(button);
}

/** A browser Back control supplied through the router's public navigation interface. */
function Back() {
  const navigate = useNavigate();
  const pending = useIsMutating();
  return (
    <>
      <button onClick={() => void navigate(-1)}>Back</button>
      <output data-testid="pending-refreshes">{pending}</output>
    </>
  );
}

/**
 * renderApp mounts no NoticeAnnouncer, which the app's entry provides: mount the one shared
 * announcer after the app, as that entry does, beside a Back control.
 */
function renderAnnounced(path: string, api: FakeApi): Rendered {
  return renderWith(
    <>
      <App />
      <Back />
      <NoticeAnnouncer />
    </>,
    path,
    api,
  );
}

/** The words in one of the shared announcer's channels that begin with `start`. */
function said(channel: 'polite' | 'assertive', start: string): Element[] {
  const region = document.querySelector(
    `[data-notice-announcer] [data-notice-channel="${channel}"]`,
  );
  if (!region) throw new Error('No notice announcer is mounted.');
  return Array.from(region.children).filter((node) => (node.textContent ?? '').startsWith(start));
}

/** Wait on real time until every query and mutation has settled, as the cache itself reports. */
async function settled(view: Rendered) {
  do {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
  } while (view.queryClient.isFetching() > 0 || view.queryClient.isMutating() > 0);
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Events refresh recovery and orientation (#240)', () => {
  it('keeps a late Refresh response scoped to the filters it started with', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = [event('chosen-row'), event('other-row', 'other')];
    const view = renderApp('/events?type=chosen', api);
    let complete: (() => void) | undefined;
    try {
      await screen.findByTestId('payload-chosen-row');
      api.override('GET /events', (call) => {
        if (call.search.get('type') !== 'chosen' || call.search.get('limit') === '1')
          return api.builtIn(call);
        return new Promise<Response>((resolve) => {
          complete = () => resolve(api.builtIn(call));
        });
      });
      await refresh(user);
      expect(await screen.findByText('Refreshing events…')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Clear type filter' }));
      expect(await screen.findByTestId('payload-other-row')).toBeInTheDocument();
      await act(() => Promise.resolve(complete?.()));
      expect(screen.getByTestId('payload-other-row')).toBeInTheDocument();
      expect(screen.getByTestId('location')).toHaveTextContent('/events');
      expect(screen.queryByText('Showing the newest events.')).not.toBeInTheDocument();
    } finally {
      complete?.();
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('keeps both loaded pages during a Refresh and after failure, then commits a successful newest page', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = Array.from({ length: 201 }, (_, i) => event(`event-${200 - i}`));
    api.inbound[0] = { ...api.inbound[0]!, delivery: { state: 'pending', attempts: 0 } };
    const path = '/events?type=chosen&before=2099-01-01T00%3A00%3A00.000Z';
    const view = renderApp(path, api);
    let resolveRead: ((response: Response) => void) | undefined;
    let rejectRead: ((reason: Error) => void) | undefined;
    const held = new Promise<Response>((resolve, reject) => {
      resolveRead = resolve;
      rejectRead = reject;
    });
    try {
      await user.click(await screen.findByRole('button', { name: 'Load more' }));
      const oldRow = await screen.findByTestId('payload-event-60', undefined, { timeout: 5_000 });
      expect(screen.getAllByRole('row')).toHaveLength(201);
      let hold = true;
      let fail = true;
      api.override('GET /events', (call) => {
        if (call.search.get('limit') === '1') return api.builtIn(call);
        if (hold) {
          hold = false;
          return held;
        }
        if (fail) throw new TypeError('Failed to fetch');
        return api.builtIn(call);
      });
      await refresh(user);
      await waitFor(() => expect(hold).toBe(false));
      expect(oldRow).toBeInTheDocument();
      expect(screen.getAllByRole('row')).toHaveLength(201);
      expect(screen.getByTestId('location')).toHaveTextContent(path);
      rejectRead?.(new TypeError('Failed to fetch'));
      expect(await screen.findByText(/Refresh failed/)).toBeVisible();
      expect(oldRow).toBeInTheDocument();
      // Pending-receipt polling may also fail; it must retain the same reading snapshot.
      await poll();
      expect(oldRow).toBeInTheDocument();
      expect(screen.getAllByRole('row')).toHaveLength(201);
      fail = false;
      api.inbound.unshift(event('new-arrival'));
      await refresh(user);
      expect(await screen.findByTestId('payload-new-arrival')).toBeInTheDocument();
      expect(screen.getAllByRole('row')).toHaveLength(101);
      expect(screen.queryByTestId('payload-event-60')).not.toBeInTheDocument();
      expect(screen.queryByText(/Refresh failed/)).not.toBeInTheDocument();
      expect(screen.getByTestId('location')).toHaveTextContent(path);
      await user.click(screen.getByRole('button', { name: 'Load more' }));
      expect(await screen.findByTestId('payload-event-60')).toBeInTheDocument();
      expect(screen.getAllByRole('row')).toHaveLength(201);
    } finally {
      resolveRead?.(Response.json({ items: [], nextCursor: null }));
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('clears each filter with the keyboard, preserves other parameters and returns focus to Refresh', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = [event('chosen-row'), event('other-row', 'other')];
    const before = '2099-01-01T00%3A00%3A00.000Z';
    const view = renderApp(`/events?type=chosen&before=${before}&keep=reader`, api);
    try {
      await screen.findByTestId('payload-chosen-row');
      const button = screen.getByRole('button', { name: 'Refresh' });
      const typeClear = screen.getByRole('button', { name: 'Clear type filter' });
      button.focus();
      await user.tab();
      expect(typeClear).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(await screen.findByTestId('payload-other-row')).toBeInTheDocument();
      expect(screen.getByTestId('location')).toHaveTextContent(
        `/events?before=${before}&keep=reader`,
      );
      expect(button).toHaveFocus();
      expect(screen.queryByRole('button', { name: 'Clear type filter' })).not.toBeInTheDocument();
      await user.tab();
      expect(screen.getByRole('button', { name: 'Clear before filter' })).toHaveFocus();
      await user.keyboard('{Enter}');
      await waitFor(() =>
        expect(screen.getByTestId('location')).toHaveTextContent('/events?keep=reader'),
      );
      expect(button).toHaveFocus();
      expect(screen.queryByRole('button', { name: 'Clear before filter' })).not.toBeInTheDocument();
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('announces that a successful Refresh is showing the newest events through the shared notice', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = [event('loaded')];
    const view = renderAnnounced('/events', api);
    try {
      await screen.findByTestId('payload-loaded');
      await refresh(user);
      const message = await screen.findByRole('group', { name: 'Showing the newest events.' });
      expect(message).toHaveAttribute('data-notice', 'report');
      // The one shared announcer says its words once, politely.
      await waitFor(() => expect(said('polite', 'Showing the newest events.')).toHaveLength(1));
      expect(said('polite', 'Showing the newest events.')[0]).toHaveTextContent(
        /^Showing the newest events\.$/,
      );
      expect(said('assertive', 'Showing the newest events.')).toHaveLength(0);
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('reports a failed check alongside an existing arrival notice and clears only the failure on recovery', async () => {
    const api = new FakeApi();
    api.inbound = [event('loaded')];
    let fail = false;
    api.override('GET /events', (call) => {
      if (fail && call.search.get('limit') === '1') throw new TypeError('Failed to fetch');
      return api.builtIn(call);
    });
    const view = renderApp('/events', api);
    try {
      await screen.findByTestId('payload-loaded');
      api.inbound.unshift(event('new-arrival'));
      await poll();
      const notice = await screen.findByText('New events available', undefined, { timeout: 5_000 });
      const region = notice.closest('[role="status"]');
      fail = true;
      await poll();
      await waitFor(() => expect(region).toHaveTextContent('Could not check for new events'), {
        timeout: 5_000,
      });
      expect(region).toHaveTextContent('New events available');
      expect(screen.getByTestId('payload-loaded')).toBeInTheDocument();
      expect(screen.queryByTestId('payload-new-arrival')).not.toBeInTheDocument();
      fail = false;
      await poll();
      await waitFor(() => expect(region).not.toHaveTextContent('Could not check for new events'));
      expect(region).toHaveTextContent('New events available');
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('keeps a failed Refresh as an error until its ×, which removes only it and gives focus back to Refresh', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = [event('loaded')];
    let fail = false;
    // Only the explicit Refresh's own read fails; checks and receipt re-reads are answered.
    api.override('GET /events', (call) => {
      const explicit = !['limit', 'anchor', 'cursor'].some((name) => call.search.has(name));
      if (fail && explicit) throw new TypeError('Failed to fetch');
      return api.builtIn(call);
    });
    const view = renderAnnounced('/events', api);
    try {
      await screen.findByTestId('payload-loaded');
      api.inbound.unshift(event('new-arrival'));
      await poll();
      const arrival = await screen.findByText('New events available', undefined, {
        timeout: 5_000,
      });
      const region = arrival.closest('[role="status"]');
      fail = true;
      await refresh(user);
      const error = await screen.findByRole('group', { name: 'Refresh failed' });
      expect(error).toHaveAttribute('data-notice', 'error');
      expect(error).toHaveTextContent('Your current events are still shown. Refresh to try again.');
      await waitFor(() => expect(said('assertive', 'Refresh failed')).toHaveLength(1));
      expect(said('assertive', 'Refresh failed')[0]).toHaveTextContent(
        'Refresh failed. Your current events are still shown. Refresh to try again.',
      );
      // The page's own context stays apart from the outcome: new events wait for Refresh.
      expect(region).toHaveTextContent('New events available');
      expect(region).not.toHaveTextContent('Refresh failed');
      expect(screen.getByTestId('payload-loaded')).toBeInTheDocument();
      expect(screen.queryByTestId('payload-new-arrival')).not.toBeInTheDocument();
      await settled(view);
      const reads = api.callsTo('GET', '/events').length;
      const button = screen.getByRole('button', { name: 'Refresh' });
      const close = within(error).getByRole('button', { name: 'Dismiss notice' });
      act(() => close.focus());
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      act(() => {
        vi.advanceTimersByTime(10 * REPORT_NOTICE_MS);
      });
      // An error is never timed away.
      expect(error).toBeInTheDocument();
      fireEvent.click(close);
      // Its × removes only it: no words replace it, and the keyboard is given back to Refresh.
      expect(error).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Refresh failed' })).toBeNull();
      expect(screen.queryByText(/dismissed/i)).toBeNull();
      expect(said('assertive', 'Refresh failed')).toHaveLength(0);
      expect(button).toHaveFocus();
      // Closing changes nothing else: the guidance, the snapshot and an idle Refresh remain.
      await act(() => Promise.resolve());
      expect(region).toHaveTextContent('New events available');
      expect(screen.getByTestId('payload-loaded')).toBeInTheDocument();
      expect(screen.queryByTestId('payload-new-arrival')).not.toBeInTheDocument();
      expect(button).toHaveAttribute('aria-busy', 'false');
      expect(api.callsTo('GET', '/events')).toHaveLength(reads);
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('gives no outcome for a late Refresh from another filter scope, nor for its cached result later', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = [event('chosen-row'), event('other-row', 'other')];
    const view = renderAnnounced('/events?type=chosen', api);
    let complete: (() => void) | undefined;
    try {
      await screen.findByTestId('payload-chosen-row');
      let hold = true;
      api.override('GET /events', (call) => {
        if (!hold || call.search.get('type') !== 'chosen' || call.search.has('limit'))
          return api.builtIn(call);
        hold = false;
        return new Promise<Response>((resolve) => {
          complete = () => resolve(api.builtIn(call));
        });
      });
      await refresh(user);
      expect(await screen.findByText('Refreshing events…')).toBeInTheDocument();
      await user.click(screen.getByRole('button', { name: 'Clear type filter' }));
      expect(await screen.findByTestId('payload-other-row')).toBeInTheDocument();
      // The held read answers after the filter changed, with a row that arrived meanwhile.
      api.inbound.unshift(event('late-row'));
      await waitFor(() => expect(screen.getByTestId('pending-refreshes')).toHaveTextContent(/^1$/));
      await act(() => Promise.resolve(complete?.()));
      await waitFor(() => expect(screen.getByTestId('pending-refreshes')).toHaveTextContent(/^0$/));
      expect(screen.queryByTestId('payload-late-row')).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Showing the newest events.' })).toBeNull();
      expect(screen.queryByRole('group', { name: 'Refresh failed' })).toBeNull();
      expect(said('polite', 'Showing the newest events.')).toHaveLength(0);
      // Its answer was kept for the filter it began with. Back there, it is the snapshot read,
      // but no outcome of anything done on this page: it is neither shown nor said.
      await user.click(screen.getByRole('button', { name: 'Back' }));
      await waitFor(() =>
        expect(screen.getByTestId('location')).toHaveTextContent('/events?type=chosen'),
      );
      expect(await screen.findByTestId('payload-late-row')).toBeInTheDocument();
      await settled(view);
      expect(screen.queryByRole('group', { name: 'Showing the newest events.' })).toBeNull();
      expect(said('polite', 'Showing the newest events.')).toHaveLength(0);
      // A Refresh made here reports as usual.
      await refresh(user);
      expect(
        await screen.findByRole('group', { name: 'Showing the newest events.' }),
      ).toBeVisible();
      await waitFor(() => expect(said('polite', 'Showing the newest events.')).toHaveLength(1));
    } finally {
      complete?.();
      view.unmount();
      view.queryClient.clear();
    }
  });
});
