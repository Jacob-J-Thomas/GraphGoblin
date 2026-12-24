import userEvent from '@testing-library/user-event';
import { screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FakeApi, TS } from '../__fixtures__/fake-api.js';
import { renderApp } from '../__fixtures__/render.js';

describe('EventsPage delivery dispositions', () => {
  it('appends an exactly full final event page and preserves expanded content and keyboard focus', async () => {
    const api = new FakeApi();
    const user = userEvent.setup();
    api.inbound = Array.from({ length: 200 }, (_, i) => ({
      id: `event-${i}`,
      ownerId: 'local',
      type: 'chosen',
      payload: { index: i },
      receivedAt: TS,
      source: 'api',
      runIds: [],
    }));
    api.inbound = api.inbound.map((event, i) => ({
      ...event,
      ...(i === 0
        ? {
            webhook: {
              configurationAvailable: false,
            },
          }
        : {}),
    }));
    renderApp('/events?type=chosen&before=2099-01-01T00%3A00%3A00.000Z', api);
    const disclosure = await screen.findByText('Webhook configuration');
    await user.click(disclosure);
    const expanded = disclosure.closest('details')!;
    expect(expanded).toHaveAttribute('open');
    const more = await screen.findByRole('button', { name: 'Load more' });
    more.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.getAllByRole('row')).toHaveLength(201));
    await waitFor(() => expect(screen.getByText('All events loaded.')).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    const call = api
      .callsTo('GET', '/events')
      .filter((call) => call.search.get('limit') !== '1' || call.search.has('anchor'))
      .at(-1)!;
    expect(call.search.get('type')).toBe('chosen');
    expect(call.search.get('before')).toBe('2099-01-01T00:00:00.000Z');
    expect(call.search.get('cursor')).toBe('event-99');
    expect(expanded).toBeInTheDocument();
    expect(expanded).toHaveAttribute('open');
    expect(screen.queryByText('other', { exact: true })).not.toBeInTheDocument();
  });

  it('shows the five receipt states, attempts, retry time, safe failure and admitted run link', async () => {
    const api = new FakeApi();
    api.inbound = [
      {
        id: 'filtered',
        ownerId: 'local',
        type: 'issues',
        payload: { action: 'ping' },
        receivedAt: TS,
        source: 'webhook:filtered',
        runIds: [],
        delivery: { state: 'filtered', attempts: 0 },
      },
      {
        id: 'deduplicated',
        ownerId: 'local',
        type: 'issues',
        payload: { action: 'labeled' },
        receivedAt: TS,
        source: 'webhook:deduplicated',
        runIds: [],
        delivery: { state: 'deduplicated', attempts: 1 },
      },
      {
        id: 'pending',
        ownerId: 'local',
        type: 'issues',
        payload: { action: 'labeled' },
        receivedAt: TS,
        source: 'webhook:pending',
        runIds: [],
        delivery: {
          state: 'pending',
          attempts: 3,
          nextAttemptAt: '2026-10-07T18:00:00.000Z',
        },
      },
      {
        id: 'admitted',
        ownerId: 'local',
        type: 'issues',
        payload: { action: 'labeled' },
        receivedAt: TS,
        source: 'webhook:admitted',
        runIds: ['01ARZ3NDEKTSV4RRFFQ69G5FAV'],
        delivery: { state: 'admitted', attempts: 1 },
      },
      {
        id: 'failed',
        ownerId: 'local',
        type: 'issues',
        payload: { action: 'labeled' },
        receivedAt: TS,
        source: 'webhook:failed',
        runIds: [],
        delivery: { state: 'failed', attempts: 4, failureCode: 'ADMISSION_UNAVAILABLE' },
      },
      {
        id: 'legacy',
        ownerId: 'local',
        type: 'issues',
        payload: { action: 'opened' },
        receivedAt: TS,
        source: 'api',
        runIds: [],
      },
    ];

    renderApp('/events', api);

    expect(await screen.findByText('Filtered')).toBeVisible();
    expect(
      screen.getByText(
        'No run was started. An authored key stays consumed; unkeyed redeliveries are separate deliveries.',
      ),
    ).toBeVisible();
    expect(screen.getByText('Deduplicated')).toBeVisible();
    expect(
      screen.getByText('A previously used key prevented a run; none was started.'),
    ).toBeVisible();

    const pending = screen.getByRole('row', { name: /Pending admission/ });
    expect(within(pending).getByText('Accepted but not yet admitted as a run.')).toBeVisible();
    expect(within(pending).getByText('Admission failures: 3')).toBeVisible();
    expect(within(pending).getByText(/Retry at/)).toBeVisible();
    expect(within(pending).getByText('none')).toBeVisible();

    const admitted = screen.getByRole('row', { name: /Admitted/ });
    expect(
      within(admitted).getByRole('link', { name: '01ARZ3NDEKTSV4RRFFQ69G5FAV' }),
    ).toBeVisible();

    const failed = screen.getByRole('row', { name: /Failed/ });
    expect(within(failed).getByText('Admission ended with a safe failure code.')).toBeVisible();
    expect(within(failed).getByText('ADMISSION_UNAVAILABLE')).toBeVisible();
    expect(within(failed).getByText('none')).toBeVisible();

    const legacy = screen.getByRole('row', { name: /opened/ });
    expect(within(legacy).getByText('not tracked')).toBeVisible();
  });

  it.each([
    {
      state: 'admitted' as const,
      runIds: ['01ARZ3NDEKTSV4RRFFQ69G5FAV'],
      terminalText: 'A run was admitted.',
    },
    {
      state: 'failed' as const,
      runIds: [],
      terminalText: 'Admission ended with a safe failure code.',
    },
  ])('refreshes a pending receipt when it becomes $state and stops polling', async (terminal) => {
    const api = new FakeApi();
    const pending = {
      id: 'receipt-1',
      ownerId: 'local',
      type: 'issues',
      payload: { action: 'labeled' },
      receivedAt: TS,
      source: 'webhook:test',
      runIds: [] as string[],
      delivery: { state: 'pending' as const, attempts: 1 },
    };
    api.inbound = [pending];
    const view = renderApp('/events', api);

    try {
      expect(
        await screen.findByText('Accepted but not yet admitted as a run.', undefined, {
          timeout: 5_000,
        }),
      ).toBeVisible();
      expect(
        api
          .callsTo('GET', '/events')
          .filter((call) => call.search.get('limit') !== '1' || call.search.has('anchor')),
      ).toHaveLength(1);

      api.inbound = [
        {
          ...pending,
          runIds: terminal.runIds,
          delivery:
            terminal.state === 'admitted'
              ? { state: 'admitted' as const, attempts: 1 }
              : { state: 'failed' as const, attempts: 2, failureCode: 'ADMISSION_UNAVAILABLE' },
        },
      ];

      expect(
        await screen.findByText(terminal.terminalText, undefined, { timeout: 5_000 }),
      ).toBeVisible();
      if (terminal.state === 'admitted') {
        expect(screen.getByRole('link', { name: '01ARZ3NDEKTSV4RRFFQ69G5FAV' })).toBeVisible();
      } else {
        expect(screen.getByText('ADMISSION_UNAVAILABLE')).toBeVisible();
      }
      expect(
        api
          .callsTo('GET', '/events')
          .filter((call) => call.search.get('limit') !== '1' || call.search.has('anchor')),
      ).toHaveLength(2);

      await new Promise((resolve) => setTimeout(resolve, 2_200));
      expect(
        api
          .callsTo('GET', '/events')
          .filter((call) => call.search.get('limit') !== '1' || call.search.has('anchor')),
      ).toHaveLength(2);
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });

  it('stops pending refreshes when the Events page unmounts', async () => {
    const api = new FakeApi();
    api.inbound = [
      {
        id: 'receipt-1',
        ownerId: 'local',
        type: 'issues',
        payload: { action: 'labeled' },
        receivedAt: TS,
        source: 'webhook:test',
        runIds: [],
        delivery: { state: 'pending', attempts: 1 },
      },
    ];
    const view = renderApp('/events', api);

    try {
      expect(
        await screen.findByText('Accepted but not yet admitted as a run.', undefined, {
          timeout: 5_000,
        }),
      ).toBeVisible();
      expect(
        api
          .callsTo('GET', '/events')
          .filter((call) => call.search.get('limit') !== '1' || call.search.has('anchor')),
      ).toHaveLength(1);

      view.unmount();
      await new Promise((resolve) => setTimeout(resolve, 2_200));
      expect(
        api
          .callsTo('GET', '/events')
          .filter((call) => call.search.get('limit') !== '1' || call.search.has('anchor')),
      ).toHaveLength(1);
    } finally {
      view.unmount();
      view.queryClient.clear();
    }
  });
});

it('shows safe pinned webhook configuration and explains unavailable history', async () => {
  const api = new FakeApi();
  const endpoint = {
    id: 'endpoint',
    ownerId: 'local',
    loopId: 'loop',
    versionId: 'version',
    triggerNodeId: 'hook',
    path: '/hooks/token',
    enabled: false,
    createdAt: TS,
    authentication: {
      type: 'hmac-sha256' as const,
      message: 'body' as const,
      header: 'x-hub-signature-256',
      secretRef: 'secret-name',
    },
  };
  api.inbound = [true, false].map((configurationAvailable, index) => ({
    id: String(index),
    ownerId: 'local',
    type: 'webhook',
    payload: null,
    receivedAt: TS,
    source: 'webhook:endpoint',
    runIds: [],
    webhook: {
      ...endpoint,
      configurationAvailable,
      ...(configurationAvailable
        ? {
            body: { type: 'json' as const },
            eventType: { source: 'header' as const, name: 'x-event', fallback: 'webhook' },
            dedupeKey: 'id',
          }
        : {}),
    },
  }));
  renderApp('/events', api);
  const headings = await screen.findAllByText('Webhook configuration');
  const available = headings[0]!.closest('details')!;
  available.open = true;
  const region = within(available).getByRole('region', { name: 'Webhook configuration' });
  expect(region).toHaveTextContent('secret-name');
  expect(region).toHaveTextContent('x-event');
  expect(region).toHaveTextContent('dedupeKey');
  expect(region).toHaveAttribute('tabindex', '0');
  const unavailable = headings[1]!.closest('details')!;
  unavailable.open = true;
  expect(
    within(unavailable).getByText('Configuration unavailable for this delivery.'),
  ).toBeVisible();
});

it('lays out a large payload within the cell bound and offers the exact value (#259)', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  const payload = { items: Array.from({ length: 300 }, (_, i) => ({ i, text: 'p'.repeat(64) })) };
  api.inbound = [
    {
      id: 'big',
      ownerId: 'local',
      type: 'issues',
      payload,
      receivedAt: TS,
      source: 'api',
      runIds: [],
    },
  ];
  renderApp('/events', api);
  const cell = await screen.findByTestId('payload-big');
  expect(cell.textContent?.length).toBe(1_025);
  expect(
    screen.getByText('Showing the first 1,024 characters of a larger value.'),
  ).toBeInTheDocument();
  expect(
    screen.getByRole('button', { name: 'Download Payload of event big as JSON' }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Show all of Payload of event big' }));
  const region = screen.getByRole('region', { name: 'Payload of event big' });
  expect(JSON.parse(region.textContent ?? '')).toEqual(payload);
});

it.each(['pending', 'failed'] as const)(
  'shows the target and admission identity for a %s Event without a run',
  async (state) => {
    const api = new FakeApi();
    const loopId = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    const admissionId = '01ARZ3NDEKTSV4RRFFQ69G5FAW';
    api.inbound = [
      {
        id: 'targeted',
        ownerId: 'local',
        type: 'ready',
        payload: null,
        receivedAt: TS,
        source: 'api',
        runIds: [],
        target: { loopId, versionId: '01ARZ3NDEKTSV4RRFFQ69G5FAX', triggerNodeId: 'issue-entry' },
        admissionId,
        delivery: {
          state,
          attempts: 1,
          ...(state === 'failed' ? { failureCode: 'EVENT_INTENT_CONFLICT' } : {}),
        },
      },
    ];
    renderApp('/events', api);
    const row = await screen.findByRole('row', { name: /ready/ });
    expect(within(row).getByRole('link', { name: loopId })).toHaveAttribute(
      'href',
      `/loops/${loopId}/edit`,
    );
    expect(within(row).getByText('issue-entry')).toBeVisible();
    expect(within(row).getByText(admissionId)).toBeVisible();
    expect(within(row).getByText('none')).toBeVisible();
  },
);

describe('EventsPage row type link (#856)', () => {
  const BEFORE = '2099-01-01T00:00:00.000Z';
  const BEFORE_QUERY = `before=${encodeURIComponent(BEFORE)}`;
  const EXACT = 'a b&c#d%e é';

  function inbound(id: string, type: string, source = 'api'): FakeApi['inbound'][number] {
    return { id, ownerId: 'local', type, payload: { id }, receivedAt: TS, source, runIds: [] };
  }

  /** The ids of the listed rows, in order, read from each row's payload cell. */
  function listedIds(): string[] {
    return Array.from(document.querySelectorAll('tbody tr'), (row) => {
      const payload = row.querySelector('[data-testid^="payload-"]');
      return payload?.getAttribute('data-testid')?.slice('payload-'.length) ?? '';
    });
  }

  /** The query of the address the app shows, decoded. */
  function shownSearch(): URLSearchParams {
    const shown = screen.getByTestId('location').textContent ?? '';
    const at = shown.indexOf('?');
    return new URLSearchParams(at < 0 ? '' : shown.slice(at));
  }

  /** The list reads, without the one-row checks for newer events. */
  function listReads(api: FakeApi) {
    return api
      .callsTo('GET', '/events')
      .filter((call) => call.search.get('limit') !== '1' || call.search.has('anchor'));
  }

  /**
   * What the notice convention guards. The type filter's own Clear is left out of the buttons,
   * since it is shown whenever a type filter is active.
   */
  function conventionCounts() {
    const clear = screen.queryByRole('button', { name: 'Clear type filter' });
    return {
      buttons: screen.getAllByRole('button').length - (clear ? 1 : 0),
      live: document.querySelectorAll('[aria-live]').length,
      status: screen.queryAllByRole('status').length,
      alert: screen.queryAllByRole('alert').length,
      notices: document.querySelectorAll('[data-notice]').length,
    };
  }

  it('filters to the type of a row from its link, showing the type filter and its Clear (#856)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const runId = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
    api.inbound = [
      inbound('ready-run', 'issue-ready', `run:${runId}`),
      inbound('closed', 'issue-closed'),
      inbound('ready-api', 'issue-ready'),
    ];
    renderApp('/events', api);
    const runLink = await screen.findByRole('link', { name: `run ${runId.slice(-6)}` });
    const links = screen.getAllByRole('link', { name: 'Show only issue-ready events' });
    expect(links).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Show only issue-closed events' })).toBeVisible();
    expect(links[0]!.className).toBe(runLink.className);
    expect(screen.queryByRole('button', { name: 'Clear type filter' })).not.toBeInTheDocument();
    const counts = conventionCounts();

    await user.click(links[1]!);

    await waitFor(() => expect(listedIds()).toEqual(['ready-run', 'ready-api']));
    expect(screen.queryByText('issue-closed')).not.toBeInTheDocument();
    expect(screen.getByTestId('location').textContent).toBe('/events?type=issue-ready');
    expect(screen.getByText('Type: issue-ready')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Clear type filter' })).toBeVisible();
    expect(listReads(api).at(-1)!.search.get('type')).toBe('issue-ready');
    await waitFor(() => expect(conventionCounts()).toEqual(counts));
  });

  it('keeps an active before filter when a row type link applies (#856)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.inbound = [inbound('closed', 'issue-closed'), inbound('ready', 'issue-ready')];
    renderApp(`/events?${BEFORE_QUERY}`, api);
    const link = await screen.findByRole('link', { name: 'Show only issue-ready events' });
    expect(link).toHaveAttribute('href', `?type=issue-ready&${BEFORE_QUERY}`);

    await user.click(link);

    await waitFor(() => expect(listedIds()).toEqual(['ready']));
    const shown = shownSearch();
    expect(Array.from(shown.keys())).toEqual(['type', 'before']);
    expect(shown.get('type')).toBe('issue-ready');
    expect(shown.get('before')).toBe(BEFORE);
    const read = listReads(api).at(-1)!.search;
    expect(read.get('type')).toBe('issue-ready');
    expect(read.get('before')).toBe(BEFORE);
    expect(screen.getByText('Type: issue-ready')).toBeVisible();
    expect(screen.getByText(`Before: ${BEFORE}`)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Clear type filter' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Clear before filter' })).toBeVisible();
  });

  it('restarts from the newest page when a row type link applies after Load more (#856)', async () => {
    const user = userEvent.setup();
    const events = Array.from({ length: 110 }, (_, i) =>
      inbound(`event-${i}`, i % 3 === 0 ? 'chosen' : 'other'),
    );
    const chosen = events.filter((event) => event.type === 'chosen').map((event) => event.id);
    // A fresh mount at the filtered address shows the newest page for that type.
    const fresh = new FakeApi();
    fresh.inbound = events;
    const freshView = renderApp('/events?type=chosen', fresh);
    await waitFor(() => expect(listedIds()).toHaveLength(chosen.length));
    const newest = listedIds();
    expect(newest).toEqual(chosen);
    freshView.unmount();
    freshView.queryClient.clear();

    const api = new FakeApi();
    api.inbound = events;
    renderApp('/events', api);
    await user.click(await screen.findByRole('button', { name: 'Load more' }));
    await waitFor(() => expect(listedIds()).toHaveLength(110));
    const later = screen.getByTestId('payload-event-105').closest('tr')!;
    await user.click(within(later).getByRole('link', { name: 'Show only chosen events' }));

    await waitFor(() => expect(listedIds()).toEqual(newest));
    expect(screen.getByTestId('location').textContent).toBe('/events?type=chosen');
    const read = listReads(api).at(-1)!.search;
    expect(read.get('type')).toBe('chosen');
    expect(read.has('cursor')).toBe(false);
    expect(read.has('anchor')).toBe(false);
  });

  it('shows the active type as plain text and links again after Clear (#856)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.inbound = [inbound('one', 'chosen'), inbound('two', 'other'), inbound('three', 'chosen')];
    renderApp('/events?type=chosen', api);
    await waitFor(() => expect(listedIds()).toEqual(['one', 'three']));
    const plain = screen.getAllByText('chosen', { selector: 'code' });
    expect(plain).toHaveLength(2);
    for (const code of plain) {
      expect(code.closest('a')).toBeNull();
    }
    expect(screen.queryAllByRole('link', { name: /^Show only / })).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Clear type filter' }));

    await waitFor(() => expect(listedIds()).toEqual(['one', 'two', 'three']));
    expect(screen.getByTestId('location').textContent).toBe('/events');
    expect(screen.getAllByRole('link', { name: 'Show only chosen events' })).toHaveLength(2);
    expect(screen.getAllByRole('link', { name: 'Show only other events' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Refresh' })).toHaveFocus();
  });

  it('moves focus to Clear type filter after the link applies, and not on a direct visit (#856)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.inbound = [inbound('one', 'chosen'), inbound('two', 'other')];
    const view = renderApp('/events', api);
    const link = await screen.findByRole('link', { name: 'Show only chosen events' });
    link.focus();
    await user.keyboard('{Enter}');

    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Clear type filter' })).toHaveFocus(),
    );
    expect(screen.getByTestId('location').textContent).toBe('/events?type=chosen');
    await waitFor(() => expect(listedIds()).toEqual(['one']));
    expect(screen.getByRole('button', { name: 'Clear type filter' })).toHaveFocus();
    view.unmount();
    view.queryClient.clear();

    // A direct visit to the same filtered address moves no focus.
    const visit = new FakeApi();
    visit.inbound = [inbound('one', 'chosen'), inbound('two', 'other')];
    renderApp('/events?type=chosen', visit);
    await waitFor(() => expect(listedIds()).toEqual(['one']));
    expect(screen.getByRole('button', { name: 'Clear type filter' })).not.toHaveFocus();
  });

  it('passes a type with spaces, &, #, % and non-ASCII characters through exactly (#856)', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    api.inbound = [inbound('decoy', 'a b'), inbound('wanted', EXACT), inbound('other', 'other')];
    renderApp('/events', api);
    await user.click(await screen.findByRole('link', { name: `Show only ${EXACT} events` }));

    await waitFor(() => expect(listedIds()).toEqual(['wanted']));
    expect(screen.getByText(`Type: ${EXACT}`)).toBeVisible();
    expect(screen.getByText(EXACT, { selector: 'code' }).closest('a')).toBeNull();
    expect(shownSearch().get('type')).toBe(EXACT);
    expect(listReads(api).at(-1)!.search.get('type')).toBe(EXACT);
  });
});
