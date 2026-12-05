import { act, configure, getConfig, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { FakeApi, problem } from '../__fixtures__/fake-api.js';
import { renderWith } from '../__fixtures__/render.js';
import { ApiProvider, createAppClient } from '../api/context.js';
import { keys } from '../api/queries.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { WebhookReceiver } from './WebhookReceiver.js';

const token = 'synthetic-endpoint-token';
const fullUrl = `http://graphgoblin.test/hooks/${token}`;
const maskedUrl = 'http://graphgoblin.test/hooks/••••••••';
const endpoint = { triggerNodeId: 'start', path: `/hooks/${token}`, enabled: true };
const listing = (webhooks = [endpoint]) => Response.json({ schedules: [], polls: [], webhooks });

function setup(api = new FakeApi()) {
  return renderWith(
    <>
      <WebhookReceiver loopId="L1" nodeId="start" />
      <NoticeAnnouncer />
    </>,
    '/',
    api,
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function spoken(politeness: 'polite' | 'assertive'): HTMLElement {
  const channel = document.querySelector<HTMLElement>(`[data-notice-channel="${politeness}"]`);
  if (!channel) throw new Error('The shared notice announcer is not mounted.');
  return channel;
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** RTL's default async wrapper waits on a timer that only its Jest bridge advances. */
function timedUser() {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const interact = async (action: () => Promise<void>) => {
    const config = getConfig();
    configure({
      ...config,
      asyncWrapper: async (callback: () => Promise<unknown>) => {
        let result: unknown;
        await act(async () => {
          result = await callback();
        });
        return result;
      },
    });
    try {
      await action();
    } finally {
      configure(config);
    }
  };
  return {
    click: (target: Element) => interact(() => user.click(target)),
    keyboard: (input: string) => interact(() => user.keyboard(input)),
  };
}

function published() {
  const api = new FakeApi();
  api.override('GET /loops/:id/triggers', () => listing());
  return api;
}

it('names the section and output, masks the token throughout the DOM, and explains the address', async () => {
  setup(published());
  expect(await screen.findByLabelText('Receiver URL')).toHaveTextContent(maskedUrl);
  expect(screen.getByRole('region', { name: 'Receiver' })).toBeVisible();
  expect(document.body.innerHTML).not.toContain(token);
  expect(screen.getByText(/Other programs send POST requests/)).toHaveTextContent(
    'The URL contains a secret token, so treat it like a password.',
  );
  expect(screen.getByText(/This is the published receiver/)).toHaveTextContent(
    'publish again to apply draft changes.',
  );
  expect(document.body.textContent).not.toMatch(/signing|curl|HMAC/i);
});

it('reveals and hides the full URL with keyboard controls', async () => {
  const user = userEvent.setup();
  setup(published());
  const url = await screen.findByLabelText('Receiver URL');
  await user.tab();
  expect(screen.getByRole('button', { name: 'Reveal' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(url).toHaveTextContent(fullUrl);
  expect(screen.getByRole('button', { name: 'Hide' })).toHaveFocus();
  await user.keyboard(' ');
  expect(url).toHaveTextContent(maskedUrl);
  expect(document.body.innerHTML).not.toContain(token);
});

it('copies the full address without revealing it and politely reports success', async () => {
  const user = userEvent.setup();
  setup(published());
  await screen.findByLabelText('Receiver URL');
  await user.tab();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Copy receiver URL' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(await navigator.clipboard.readText()).toBe(fullUrl);
  const notice = await screen.findByRole('group', { name: 'Receiver URL copy result' });
  expect(notice).toHaveTextContent('Receiver URL copied.');
  expect(notice).toHaveAttribute('data-notice', 'report');
  expect(notice).not.toHaveAttribute('aria-live');
  expect(spoken('polite')).toHaveAttribute('aria-live', 'polite');
  expect(spoken('polite').textContent).toBe('Receiver URL copied.');
  expect(spoken('polite').children).toHaveLength(1);
  expect(spoken('assertive')).toBeEmptyDOMElement();
  expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
  expect(screen.getByLabelText('Receiver URL')).toHaveTextContent(maskedUrl);
  expect(document.body.innerHTML).not.toContain(token);
});

it('reports clipboard refusal without exposing the error or token', async () => {
  const user = userEvent.setup();
  setup(published());
  await screen.findByLabelText('Receiver URL');
  vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error(`private ${token}`));
  await user.click(screen.getByRole('button', { name: 'Copy receiver URL' }));
  const notice = await screen.findByRole('group', { name: 'Receiver URL copy result' });
  expect(notice).toHaveTextContent('Copy failed. Check clipboard access and try again.');
  expect(notice).toHaveAttribute('data-notice', 'error');
  expect(notice).not.toHaveAttribute('aria-live');
  expect(spoken('assertive')).toHaveAttribute('aria-live', 'assertive');
  expect(spoken('assertive').textContent).toBe(
    'Copy failed. Check clipboard access and try again.',
  );
  expect(spoken('assertive').children).toHaveLength(1);
  expect(spoken('polite')).toBeEmptyDOMElement();
  expect(document.body.innerHTML).not.toContain(token);
  expect(document.body.textContent).not.toContain('private');
});

it.each([
  ['unpublished', []],
  ['disabled', [{ ...endpoint, enabled: false }]],
  ['another node', [{ ...endpoint, triggerNodeId: 'other' }]],
] as const)('explains why the %s receiver has no address', async (_state, webhooks) => {
  const api = new FakeApi();
  api.override('GET /loops/:id/triggers', () => listing([...webhooks]));
  setup(api);
  expect(
    await screen.findByText(
      'This node has no published receiver yet. The URL appears after you publish an enabled webhook trigger.',
    ),
  ).toBeVisible();
  expect(screen.queryByLabelText('Receiver URL')).toBeNull();
  expect(screen.queryByRole('button')).toBeNull();
});

it('shows loading until the listing arrives', async () => {
  let resolve!: (response: Response) => void;
  const api = new FakeApi();
  api.override(
    'GET /loops/:id/triggers',
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  setup(api);
  expect(screen.getByText('Loading receiver…')).toBeVisible();
  expect(screen.queryByLabelText('Receiver URL')).toBeNull();
  act(() => resolve(listing()));
  expect(await screen.findByLabelText('Receiver URL')).toHaveTextContent(maskedUrl);
});

it('offers Retry after a failed request and refetches without showing transport details', async () => {
  const user = userEvent.setup();
  const handler = vi
    .fn()
    .mockImplementationOnce(() => problem(500, 'UNAVAILABLE', `private ${token}`))
    .mockImplementation(() => listing());
  const api = new FakeApi();
  api.override('GET /loops/:id/triggers', handler);
  setup(api);
  expect(await screen.findByText('Receiver could not be loaded. Try again.')).toBeVisible();
  expect(handler).toHaveBeenCalledTimes(1);
  expect(document.body.innerHTML).not.toContain(token);
  expect(screen.queryByLabelText('Receiver URL')).toBeNull();
  await user.tab();
  expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus();
  await user.keyboard('{Enter}');
  expect(await screen.findByLabelText('Receiver URL')).toHaveTextContent(maskedUrl);
  expect(handler).toHaveBeenCalledTimes(2);
});

it('selects the enabled receiver for this node among several webhooks', async () => {
  const api = new FakeApi();
  api.override('GET /loops/:id/triggers', () =>
    listing([
      { ...endpoint, triggerNodeId: 'other', path: '/hooks/wrong-node' },
      { ...endpoint, enabled: false, path: '/hooks/disabled' },
      endpoint,
    ]),
  );
  const user = userEvent.setup();
  setup(api);
  await screen.findByLabelText('Receiver URL');
  await user.click(screen.getByRole('button', { name: 'Reveal' }));
  expect(screen.getByLabelText('Receiver URL')).toHaveTextContent(fullUrl);
  expect(document.body.innerHTML).not.toMatch(/\/hooks\/wrong-node|\/hooks\/disabled/);
});

it('masks a replacement endpoint even if the previous address was revealed', async () => {
  const user = userEvent.setup();
  const api = published();
  const { queryClient } = setup(api);
  await screen.findByLabelText('Receiver URL');
  await user.click(screen.getByRole('button', { name: 'Reveal' }));
  api.override('GET /loops/:id/triggers', () =>
    listing([{ ...endpoint, path: '/hooks/new-token' }]),
  );
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: keys.loop('L1') });
  });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Reveal' })).toBeVisible());
  expect(screen.getByLabelText('Receiver URL')).toHaveTextContent(maskedUrl);
  expect(document.body.innerHTML).not.toMatch(/synthetic-endpoint-token|new-token/);
});

it('expires and closes only copy feedback, and reports each later identical copy anew', async () => {
  const api = published();
  const { queryClient } = setup(api);
  await screen.findByLabelText('Receiver URL');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const user = timedUser();
  const write = vi.spyOn(navigator.clipboard, 'writeText');
  const data = queryClient.getQueryData(keys.triggers('L1'));
  const reads = api.callsTo('GET', '/loops/L1/triggers').length;
  await user.click(screen.getByRole('button', { name: 'Reveal' }));
  const copy = screen.getByRole('button', { name: 'Copy receiver URL' });
  await user.click(copy);
  const first = spoken('polite').firstElementChild;
  expect(first).toHaveTextContent('Receiver URL copied.');
  expect(first).not.toHaveTextContent(token);
  advance(5_999);
  expect(screen.getByRole('group', { name: 'Receiver URL copy result' })).toBeVisible();
  advance(1);
  expect(screen.queryByRole('group', { name: 'Receiver URL copy result' })).toBeNull();
  expect(spoken('polite')).toBeEmptyDOMElement();
  expect(copy).toHaveFocus();
  expect(screen.getByLabelText('Receiver URL')).toHaveTextContent(fullUrl);
  expect(screen.getByRole('button', { name: 'Hide' })).toBeVisible();
  expect(write).toHaveBeenCalledExactlyOnceWith(fullUrl);
  expect(queryClient.getQueryData(keys.triggers('L1'))).toBe(data);
  expect(api.callsTo('GET', '/loops/L1/triggers')).toHaveLength(reads);

  await user.click(copy);
  const second = spoken('polite').firstElementChild;
  expect(second).not.toBe(first);
  expect(spoken('polite').children).toHaveLength(1);
  const notice = screen.getByRole('group', { name: 'Receiver URL copy result' });
  const close = within(notice).getByRole('button', { name: 'Dismiss notice' });
  expect(notice.lastElementChild).toBe(close);
  close.focus();
  await user.keyboard('{Enter}');
  expect(screen.queryByRole('group', { name: 'Receiver URL copy result' })).toBeNull();
  expect(spoken('polite')).toBeEmptyDOMElement();
  expect(spoken('assertive')).toBeEmptyDOMElement();
  expect(copy).toHaveFocus();
  expect(screen.getByLabelText('Receiver URL')).toHaveTextContent(fullUrl);
  expect(screen.getByText(/This is the published receiver/)).toBeVisible();
  expect(write).toHaveBeenCalledTimes(2);
  expect(queryClient.getQueryData(keys.triggers('L1'))).toBe(data);
  expect(api.callsTo('GET', '/loops/L1/triggers')).toHaveLength(reads);
  expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
  expect(document.body.textContent).not.toMatch(/dismissed/i);

  // A reveal-state rerender is not another copy result.
  await user.click(screen.getByRole('button', { name: 'Hide' }));
  expect(screen.getByLabelText('Receiver URL')).toHaveTextContent(maskedUrl);
  expect(screen.queryByRole('group', { name: 'Receiver URL copy result' })).toBeNull();
  await user.click(copy);
  expect(screen.getByRole('group', { name: 'Receiver URL copy result' })).toBeVisible();
  expect(spoken('polite').firstElementChild).not.toBe(second);
  expect(spoken('polite').textContent).toBe('Receiver URL copied.');
  expect(write.mock.calls).toEqual([[fullUrl], [fullUrl], [fullUrl]]);
  expect(document.body.innerHTML).not.toContain(token);
});

it('keeps a copy failure until closed and treats another refusal as a new result', async () => {
  const api = published();
  setup(api);
  await screen.findByLabelText('Receiver URL');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const user = timedUser();
  const write = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockRejectedValue(new Error(`private ${token}`));
  const copy = screen.getByRole('button', { name: 'Copy receiver URL' });
  const reads = api.callsTo('GET', '/loops/L1/triggers').length;
  await user.click(copy);
  const first = spoken('assertive').firstElementChild;
  advance(60_000);
  const notice = screen.getByRole('group', { name: 'Receiver URL copy result' });
  expect(notice).toHaveAttribute('data-notice', 'error');
  await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
  expect(screen.queryByRole('group', { name: 'Receiver URL copy result' })).toBeNull();
  expect(spoken('assertive')).toBeEmptyDOMElement();
  expect(screen.getByLabelText('Receiver URL')).toHaveTextContent(maskedUrl);
  expect(screen.getByText(/secret token, so treat it like a password/)).toBeVisible();
  expect(copy).toHaveFocus();
  expect(write).toHaveBeenCalledExactlyOnceWith(fullUrl);
  expect(api.callsTo('GET', '/loops/L1/triggers')).toHaveLength(reads);
  await user.click(copy);
  expect(screen.getByRole('group', { name: 'Receiver URL copy result' })).toBeVisible();
  expect(spoken('assertive').firstElementChild).not.toBe(first);
  expect(spoken('assertive').children).toHaveLength(1);
  expect(spoken('polite')).toBeEmptyDOMElement();
  expect(write.mock.calls).toEqual([[fullUrl], [fullUrl]]);
  expect(document.body.innerHTML).not.toContain(token);
  expect(document.body.textContent).not.toContain('private');
});

it('leaves failed receiver loading and Retry available when copy feedback closes', async () => {
  const user = userEvent.setup();
  const api = published();
  const { queryClient } = setup(api);
  await screen.findByLabelText('Receiver URL');
  const write = vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
  await user.click(screen.getByRole('button', { name: 'Copy receiver URL' }));
  api.override('GET /loops/:id/triggers', () => problem(500, 'UNAVAILABLE'));
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: keys.triggers('L1') });
  });
  expect(await screen.findByText('Receiver could not be loaded. Try again.')).toBeVisible();
  const reads = api.callsTo('GET', '/loops/L1/triggers').length;
  await user.click(screen.getByRole('button', { name: 'Dismiss notice' }));
  expect(screen.queryByRole('group', { name: 'Receiver URL copy result' })).toBeNull();
  expect(screen.getByText('Receiver could not be loaded. Try again.')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Retry' })).toHaveFocus();
  expect(queryClient.getQueryState(keys.triggers('L1'))?.status).toBe('error');
  expect(api.callsTo('GET', '/loops/L1/triggers')).toHaveLength(reads);
  expect(write).toHaveBeenCalledExactlyOnceWith(fullUrl);
  expect(spoken('assertive')).toBeEmptyDOMElement();
  api.override('GET /loops/:id/triggers', () => listing());
  await user.click(screen.getByRole('button', { name: 'Retry' }));
  expect(await screen.findByLabelText('Receiver URL')).toHaveTextContent(maskedUrl);
  expect(api.callsTo('GET', '/loops/L1/triggers')).toHaveLength(reads + 1);
  expect(screen.queryByRole('group', { name: 'Receiver URL copy result' })).toBeNull();
});

it('copies a prefixed published URL exactly while keeping the prefix and token out of feedback', async () => {
  const user = userEvent.setup();
  const api = new FakeApi();
  api.override('GET /gateway/loops/:id/triggers', () => listing());
  renderWith(
    <ApiProvider client={createAppClient('http://graphgoblin.test/gateway/', api.fetch)}>
      <WebhookReceiver loopId="L1" nodeId="start" />
      <NoticeAnnouncer />
    </ApiProvider>,
    '/',
    api,
  );
  expect(await screen.findByLabelText('Receiver URL')).toHaveTextContent(maskedUrl);
  await user.click(screen.getByRole('button', { name: 'Copy receiver URL' }));
  expect(await navigator.clipboard.readText()).toBe(
    `http://graphgoblin.test/gateway/hooks/${token}`,
  );
  expect(screen.getByRole('group', { name: 'Receiver URL copy result' })).toHaveTextContent(
    'Receiver URL copied.',
  );
  expect(spoken('polite').textContent).toBe('Receiver URL copied.');
  expect(document.body.innerHTML).not.toContain(token);
  expect(api.callsTo('GET', '/gateway/loops/L1/triggers')).toHaveLength(1);
});
