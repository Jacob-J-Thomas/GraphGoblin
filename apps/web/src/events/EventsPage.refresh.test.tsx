import userEvent from '@testing-library/user-event';
import { act, screen, waitFor, within } from '@testing-library/react';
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

async function refreshEvents(user: ReturnType<typeof userEvent.setup>) {
  const button = screen.getByRole('button', { name: 'Refresh' });
  await waitFor(() => {
    expect(button).toBeEnabled();
    expect(button).not.toHaveAttribute('aria-disabled', 'true');
  });
  await user.click(button);
}

async function checkForNewEvents() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
}

/**
 * renderApp mounts no NoticeAnnouncer, which the app's entry provides: mount the one shared
 * announcer after the app, as that entry does.
 */
function renderAnnounced(path: string, api: FakeApi): Rendered {
  return renderWith(
    <>
      <App />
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

function rowIds() {
  return screen.getAllByTestId(/^payload-/).map((node) => node.getAttribute('data-testid'));
}

/** Wait on real time until every query and mutation has settled, as the cache itself reports. */
async function settled(view: Rendered) {
  do {
    await act(() => new Promise<void>((resolve) => setTimeout(resolve, 10)));
  } while (view.queryClient.isFetching() > 0 || view.queryClient.isMutating() > 0);
}

/** Let time pass on the faked clock that a report's time reads. */
function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

// Drive the polling cadence explicitly; user input and async rendering keep real timers.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Events manual refresh (#240)', () => {
  it('announces arrivals on an older page without replacing rows, then refreshes and pages with filters intact', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = Array.from({ length: 101 }, (_, i) => event(`event-${100 - i}`));
    api.inbound[0] = { ...api.inbound[0]!, delivery: { state: 'pending', attempts: 0 } };
    const path = '/events?type=chosen&before=2099-01-01T00%3A00%3A00.000Z';
    const view = renderApp(path, api);
    await user.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('All events loaded.')).toBeInTheDocument();
    const oldRow = screen.getByTestId('payload-event-0');
    oldRow.focus();
    api.inbound.unshift(event('new-arrival'), event('excluded', 'other'));
    await checkForNewEvents();
    expect(
      await screen.findByText('New events available', undefined, { timeout: 5_000 }),
    ).toBeVisible();
    expect(oldRow).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(102);
    expect(screen.queryByTestId('payload-new-arrival')).not.toBeInTheDocument();
    // Focus/reconnect cannot replace the reading snapshot either.
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(oldRow).toBeInTheDocument();
    await refreshEvents(user);
    expect(await screen.findByTestId('payload-new-arrival')).toBeVisible();
    expect(screen.queryByTestId('payload-event-0')).not.toBeInTheDocument();
    expect(screen.queryByTestId('payload-excluded')).not.toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent(path);
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByTestId('payload-event-0')).toBeInTheDocument();
    expect(screen.getAllByRole('row')).toHaveLength(103);
    expect(await screen.findByText('All events loaded.')).toBeInTheDocument();
    const calls = api.callsTo('GET', '/events');
    expect(calls.every((call) => call.search.get('type') === 'chosen')).toBe(true);
    expect(calls.every((call) => call.search.get('before') === '2099-01-01T00:00:00.000Z')).toBe(
      true,
    );
    // A pending-receipt refresh or a newest-event probe may be the last request overall.
    const continuations = calls.filter((call) => call.search.has('cursor'));
    expect(continuations.at(-1)!.search.get('cursor')).toBe('event-2');
    view.unmount();
    view.queryClient.clear();
  });

  it('keeps the first page stable until Refresh and retains existing pending-receipt updates', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = [{ ...event('receipt'), delivery: { state: 'pending', attempts: 0 } }];
    const view = renderApp('/events', api);
    expect(await screen.findByText('Pending admission')).toBeVisible();
    api.inbound = [
      event('new-arrival'),
      { ...event('receipt'), delivery: { state: 'admitted', attempts: 0 } },
    ];
    await checkForNewEvents();
    expect(await screen.findByText('Admitted', undefined, { timeout: 5_000 })).toBeVisible();
    expect(screen.queryByTestId('payload-new-arrival')).not.toBeInTheDocument();
    expect(
      await screen.findByText('New events available', undefined, { timeout: 5_000 }),
    ).toBeVisible();
    await refreshEvents(user);
    expect(await screen.findByTestId('payload-new-arrival')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('New events available')).not.toBeInTheDocument());
    view.unmount();
    view.queryClient.clear();
  });

  it('shows an empty filtered result and refreshes it without losing the filter', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = [event('excluded', 'other')];
    const view = renderApp('/events?type=chosen', api);
    expect(await screen.findByText('No inbound events match these filters.')).toBeVisible();
    api.inbound.unshift(event('new-arrival'));
    await checkForNewEvents();
    expect(
      await screen.findByText('New events available', undefined, { timeout: 5_000 }),
    ).toBeVisible();
    expect(screen.queryByTestId('payload-new-arrival')).not.toBeInTheDocument();
    await refreshEvents(user);
    expect(await screen.findByTestId('payload-new-arrival')).toBeInTheDocument();
    expect(screen.getByTestId('location')).toHaveTextContent('/events?type=chosen');
    view.unmount();
    view.queryClient.clear();
  });

  it('retains history when an availability check fails and lets the reader refresh', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = [event('loaded')];
    api.override('GET /events', (call) =>
      call.search.get('limit') === '1'
        ? new Response(JSON.stringify({ code: 'INTERNAL_ERROR', detail: 'Unavailable' }), {
            status: 500,
            headers: { 'content-type': 'application/json' },
          })
        : api.builtIn(call),
    );
    const view = renderApp('/events', api);
    expect(await screen.findByTestId('payload-loaded')).toBeInTheDocument();
    expect(
      await screen.findByText('Could not check for new events. Refresh to try again.'),
    ).toBeVisible();
    expect(screen.getByTestId('payload-loaded')).toBeInTheDocument();
    api.inbound.unshift(event('new-arrival'));
    await refreshEvents(user);
    expect(await screen.findByTestId('payload-new-arrival')).toBeInTheDocument();
    view.unmount();
    view.queryClient.clear();
  });

  it('clears a successful Refresh report after six active seconds held by focus, changing nothing else', async () => {
    // A report counts its time by Date: frozen from here, its clock keeps all six seconds.
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = [event('loaded')];
    const view = renderAnnounced('/events', api);
    try {
      await screen.findByTestId('payload-loaded');
      const refresh = screen.getByRole('button', { name: 'Refresh' });
      await refreshEvents(user);
      const report = await screen.findByRole('group', { name: 'Showing the newest events.' });
      expect(report).toHaveAttribute('data-notice', 'report');
      await waitFor(() => expect(said('polite', 'Showing the newest events.')).toHaveLength(1));
      await settled(view);
      const rows = rowIds();
      const reads = api.callsTo('GET', '/events').length;
      // Focus on its × holds the report's time while its clock moves onto faked timers.
      const close = within(report).getByRole('button', { name: 'Dismiss notice' });
      act(() => close.focus());
      vi.useRealTimers();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      advance(10 * REPORT_NOTICE_MS);
      expect(report).toBeInTheDocument();
      // Focus placed deliberately outside releases it, and stays where it was placed.
      const elsewhere = screen.getByRole('link', { name: 'Runs' });
      act(() => elsewhere.focus());
      advance(REPORT_NOTICE_MS - 1);
      expect(report).toBeInTheDocument();
      advance(1);
      expect(report).not.toBeInTheDocument();
      expect(screen.queryByRole('group', { name: 'Showing the newest events.' })).toBeNull();
      expect(said('polite', 'Showing the newest events.')).toHaveLength(0);
      expect(screen.queryByText(/dismissed/i)).toBeNull();
      expect(elsewhere).toHaveFocus();
      // Expiry is presentation only: no request, and the same snapshot, location and Refresh.
      await act(() => Promise.resolve());
      expect(api.callsTo('GET', '/events')).toHaveLength(reads);
      expect(rowIds()).toEqual(rows);
      expect(screen.getByTestId('location')).toHaveTextContent('/events');
      expect(refresh).toHaveAttribute('aria-busy', 'false');
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('gives each explicit Refresh its own report, said again with the same words after its × closed one', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = [event('loaded')];
    const view = renderAnnounced('/events', api);
    try {
      await screen.findByTestId('payload-loaded');
      const refresh = screen.getByRole('button', { name: 'Refresh' });
      await refreshEvents(user);
      const first = await screen.findByRole('group', { name: 'Showing the newest events.' });
      await waitFor(() => expect(said('polite', 'Showing the newest events.')).toHaveLength(1));
      const firstWords = said('polite', 'Showing the newest events.')[0];
      expect(said('assertive', 'Showing the newest events.')).toHaveLength(0);
      await settled(view);
      const rows = rowIds();
      const reads = api.callsTo('GET', '/events').length;
      // Its × removes only it: nothing replaces its words, nothing more is said or read, and
      // the keyboard is given back to Refresh rather than moved on past the notice.
      await user.click(within(first).getByRole('button', { name: 'Dismiss notice' }));
      expect(first).not.toBeInTheDocument();
      expect(screen.queryByText(/dismissed/i)).toBeNull();
      expect(said('polite', 'Showing the newest events.')).toHaveLength(0);
      expect(refresh).toHaveFocus();
      await settled(view);
      expect(api.callsTo('GET', '/events')).toHaveLength(reads);
      expect(rowIds()).toEqual(rows);
      // The same words from a later explicit Refresh are a new notice, shown and said again.
      await refreshEvents(user);
      const second = await screen.findByRole('group', { name: 'Showing the newest events.' });
      expect(second).not.toBe(first);
      expect(second).toBeVisible();
      await waitFor(() => expect(said('polite', 'Showing the newest events.')).toHaveLength(1));
      expect(said('polite', 'Showing the newest events.')[0]).not.toBe(firstWords);
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });
});
