import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FakeApi, problem, TS } from '../../__fixtures__/fake-api.js';
import { renderApp, renderWith, type Rendered } from '../../__fixtures__/render.js';
import { API_KEY_STORAGE, useApiKeyStore } from '../../api/api-key.js';
import { keys } from '../../api/queries.js';
import { App } from '../../app/App.js';
import { NoticeAnnouncer, REPORT_NOTICE_MS } from '../../components/ui/index.js';

const warning =
  'Revoking this key will sign this browser out and show the API key panel. Enter another valid key to continue.';
const storedWarning =
  'This browser still sends a stored API key. If this is that key, revoking it signs this browser out and shows the API key panel; Forget key in Settings also clears it.';
function seeded() {
  const api = new FakeApi();
  api.apiKeyList = ['A', 'B'].map((label) => ({
    id: label,
    ownerId: 'local',
    label,
    scopes: ['*'],
    createdAt: TS,
    current: label === 'A',
  }));
  return api;
}
function row(label: string) {
  return screen.getByRole('button', { name: `Revoke ${label}` }).closest('li')!;
}
function json(items: FakeApi['apiKeyList']) {
  return new Response(JSON.stringify({ items }), {
    headers: { 'content-type': 'application/json' },
  });
}

/** The one-time token FakeApi's POST /api-keys answers: a fixture, never a real secret. */
const TOKEN = 'gg_secret_token_123';
const guidance = 'Copy this key now. It is shown only once.';
/** The token-free report of a successful creation: its title, name and announced words. */
const created = 'API key created.';
/** A notice, or a live, status, alert or log region, implicit (`<output>`) or explicit. */
const NOTICE_OR_LIVE =
  '[data-notice], [aria-live], [role="alert"], [role="status"], [role="log"], output';

/** Settings with the shared notice announcer surely mounted; another mount reuses its one host. */
function renderSettings(api: FakeApi) {
  return renderWith(
    <>
      <App />
      <NoticeAnnouncer />
    </>,
    '/settings',
    api,
  );
}

/** A channel of the shared notice announcer. */
function spoken(politeness: 'polite' | 'assertive'): HTMLElement {
  const region = document.querySelector<HTMLElement>(
    `[data-notice-announcer] [data-notice-channel="${politeness}"]`,
  );
  if (!region) throw new Error('No notice announcer is mounted.');
  return region;
}

/** The words each announcement in a channel of the shared notice announcer holds. */
function said(politeness: 'polite' | 'assertive'): string[] {
  return [...spoken(politeness).children].map((node) => node.textContent ?? '');
}

/** The polite channel's announcement of `words`, if it holds one. */
function politeNode(words: string): Element | undefined {
  return [...spoken('polite').children].find((node) => node.textContent === words);
}

/** Words either channel holds now that it did not hold when `before` was taken. */
function newWords(before: Record<'polite' | 'assertive', string[]>): string[] {
  return (['polite', 'assertive'] as const).flatMap((politeness) =>
    said(politeness).filter((words) => !before[politeness].includes(words)),
  );
}

/** What both channels hold now, for newWords. */
function heard(): Record<'polite' | 'assertive', string[]> {
  return { polite: said('polite'), assertive: said('assertive') };
}

/** Everything written to the console while a test runs, as text. */
function watchConsole() {
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
    vi.spyOn(console, method),
  );
  return {
    text: () =>
      spies.flatMap((spy) => spy.mock.calls.flat().map((value) => String(value))).join('\n'),
    restore: () => {
      for (const spy of spies) spy.mockRestore();
    },
  };
}

/** Each web storage entry as `key=value`. */
function stored(storage: Storage): string[] {
  return Array.from({ length: storage.length }, (_, index) => {
    const key = storage.key(index) ?? '';
    return `${key}=${storage.getItem(key) ?? ''}`;
  });
}

/**
 * The token is the output's own text and nowhere else: not another element's (the shared
 * announcer's channels included), not an attribute (a name, label, description, title or value),
 * not a query key and not web storage.
 */
function expectTokenOnlyIn(code: HTMLElement, queryClient: Rendered['queryClient']) {
  const elements = [...document.querySelectorAll('*')];
  const showing = elements.filter((element) =>
    [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.nodeValue?.includes(TOKEN) === true,
    ),
  );
  expect(showing).toHaveLength(1);
  expect(showing[0]).toBe(code);
  expect(
    elements.filter((element) =>
      [...element.attributes].some((attribute) => attribute.value.includes(TOKEN)),
    ),
  ).toHaveLength(0);
  expect(spoken('polite')).not.toHaveTextContent(TOKEN);
  expect(spoken('assertive')).not.toHaveTextContent(TOKEN);
  expect(
    JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ),
  ).not.toContain(TOKEN);
  expect([...stored(localStorage), ...stored(sessionStorage)].join('\n')).not.toContain(TOKEN);
}

describe('the API key just created (#626: required data, not a notice)', () => {
  it('keeps the key and its guidance readable past a report’s time, outside every notice and live region', async () => {
    const logs = watchConsole();
    try {
      useApiKeyStore.getState().save('gg_A');
      const api = seeded();
      const view = renderSettings(api);
      const user = userEvent.setup();
      await screen.findByRole('button', { name: 'Revoke A' });
      const label = screen.getByLabelText('Label');
      await user.type(label, 'ci');
      await user.click(screen.getByRole('button', { name: 'Create key' }));
      const section = screen.getByRole('region', { name: 'API keys' });
      const report = await within(section).findByRole('group', { name: created });
      // Hold the report's clock, as a hovering pointer does, while the page is read.
      fireEvent.mouseEnter(report);
      const token = await screen.findByTestId('new-api-key');
      const output = screen.getByRole('group', { name: guidance });
      expect(output).toContainElement(token);
      expect(token.textContent).toBe(TOKEN);
      expect(output).not.toHaveAttribute('data-notice');
      expect(token.closest(NOTICE_OR_LIVE)).toBeNull();
      // Success is said apart from the key, by a report notice: the one × in this section is its.
      expect(report).toHaveAttribute('data-notice', 'report');
      expect(report).not.toContainElement(token);
      expect(output).not.toContainElement(report);
      expect(within(output).queryByRole('button')).toBeNull();
      const closes = within(section).getAllByRole('button', { name: 'Dismiss notice' });
      expect(closes).toHaveLength(1);
      expect(report).toContainElement(closes[0] ?? null);
      await waitFor(() =>
        expect(said('polite').filter((words) => words === created)).toHaveLength(1),
      );
      // The same request as before; only its success resets the label and refreshes the list.
      expect(api.callsTo('POST', '/api-keys').map((call) => call.body)).toEqual([
        { label: 'ci', scopes: ['*'] },
      ]);
      expect(label).toHaveValue('');
      expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled();
      await screen.findByRole('button', { name: 'Revoke ci' });
      expectTokenOnlyIn(token, view.queryClient);

      const gets = api.callsTo('GET', '/api-keys').length;
      const before = heard();
      // A report's clock runs on setTimeout. With that clock faked the pointer leaves the report,
      // and the page is held at twice its six seconds: the report goes by itself, saying nothing.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      try {
        fireEvent.mouseLeave(report);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(2 * REPORT_NOTICE_MS);
        });
      } finally {
        vi.useRealTimers();
      }
      expect(report).not.toBeInTheDocument();
      expect(within(section).queryByRole('button', { name: 'Dismiss notice' })).toBeNull();
      expect(said('polite')).not.toContain(created);
      expect(newWords(before)).toEqual([]);
      expect(screen.getByTestId('new-api-key')).toBe(token);
      expect(token.textContent).toBe(TOKEN);
      expect(screen.getByRole('group', { name: guidance })).toBe(output);
      expectTokenOnlyIn(token, view.queryClient);
      expect(api.callsTo('POST', '/api-keys')).toHaveLength(1);
      expect(api.callsTo('GET', '/api-keys')).toHaveLength(gets);
      expect(api.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0);
      // This browser keeps sending its stored key, never shown; the new key is not stored.
      expect(useApiKeyStore.getState().key).toBe('gg_A');
      expect(localStorage.getItem(API_KEY_STORAGE)).toBe('gg_A');
      expect(screen.getByRole('region', { name: "This browser's API key" })).toHaveTextContent(
        'A key is stored in this browser and sent with every request.',
      );
      expect(document.body).not.toHaveTextContent('gg_A');
      expect(logs.text()).not.toContain(TOKEN);
    } finally {
      logs.restore();
    }
  });

  it.each(['list refresh', 'revocation'] as const)(
    'keeps the key, the failure and safe controls when the %s error notice is closed, sending nothing',
    async (failure) => {
      const api = seeded();
      let listFails = false;
      api.override('GET /api-keys', () =>
        listFails ? problem(500, 'INTERNAL', 'The list is unavailable.') : json(api.apiKeyList),
      );
      if (failure === 'revocation') {
        api.override('DELETE /api-keys/:id', () =>
          problem(500, 'INTERNAL', 'Revocation is unavailable.'),
        );
      }
      const keyRequests = () => api.calls.filter((call) => call.path.startsWith('/api-keys'));
      const view = renderSettings(api);
      const user = userEvent.setup();
      await screen.findByRole('button', { name: 'Revoke B' });
      listFails = failure === 'list refresh';
      await user.type(screen.getByLabelText('Label'), 'ci');
      await user.click(screen.getByRole('button', { name: 'Create key' }));
      const token = await screen.findByTestId('new-api-key');
      const section = screen.getByRole('region', { name: 'API keys' });
      const report = await within(section).findByRole('group', { name: created });
      // Hold the success report, as a hovering pointer does, to show the error's × leaves it.
      fireEvent.mouseEnter(report);
      await waitFor(() => expect(politeNode(created)).toBeDefined());
      const reported = politeNode(created);
      let notice: HTMLElement;
      let words: string;
      if (failure === 'list refresh') {
        notice = await within(section).findByRole('group', { name: 'Could not load api keys' });
        words = 'The list is unavailable. (INTERNAL)';
      } else {
        await screen.findByRole('button', { name: 'Revoke ci' });
        await user.click(screen.getByRole('button', { name: 'Revoke B' }));
        await user.click(screen.getByRole('button', { name: 'Confirm revoke B' }));
        notice = await within(screen.getByRole('alertdialog')).findByRole('group', {
          name: 'Could not revoke “B”.',
        });
        words = 'Revocation is unavailable. (INTERNAL)';
      }
      expect(notice).toHaveTextContent(words);
      await waitFor(() => expect(spoken('assertive')).toHaveTextContent(words));
      expectTokenOnlyIn(token, view.queryClient);
      const sent = keyRequests().length;

      await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
      expect(notice).not.toBeInTheDocument();
      expect(spoken('assertive')).not.toHaveTextContent(words);
      if (failure === 'list refresh') {
        // The refresh still failed: closing hid its notice only and read nothing again.
        expect(view.queryClient.getQueryState(keys.apiKeys)?.status).toBe('error');
      } else {
        // Keep, the safe choice, takes focus; the failed revocation is not retried.
        expect(screen.getByRole('alertdialog')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
        expect(screen.getByRole('button', { name: 'Confirm revoke B' })).toBeEnabled();
        await user.click(screen.getByRole('button', { name: 'Keep' }));
        await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
        expect(screen.getByRole('button', { name: 'Revoke B' })).toBeInTheDocument();
      }
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      expect(screen.getByTestId('new-api-key')).toBe(token);
      expect(token.textContent).toBe(TOKEN);
      expect(screen.getByRole('group', { name: guidance })).toContainElement(token);
      expect(keyRequests()).toHaveLength(sent);
      expect(api.callsTo('POST', '/api-keys')).toHaveLength(1);
      expect(api.calls.filter((call) => call.method === 'DELETE')).toHaveLength(
        failure === 'revocation' ? 1 : 0,
      );
      // Closing the error notice neither closed nor replayed the success report.
      expect(within(section).getByRole('group', { name: created })).toBeInTheDocument();
      expect(politeNode(created)).toBe(reported);
      expect(said('polite').filter((words) => words === created)).toHaveLength(1);
      expectTokenOnlyIn(token, view.queryClient);
    },
  );

  it('keeps the label and the field when creation fails, showing the error with no key and no list refresh', async () => {
    const api = seeded();
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    api.override('POST /api-keys', async () => {
      await held;
      return problem(403, 'FORBIDDEN', 'No permission to create API keys.');
    });
    renderApp('/settings', api);
    const user = userEvent.setup();
    await screen.findByRole('button', { name: 'Revoke A' });
    const label = screen.getByLabelText('Label');
    const create = screen.getByRole('button', { name: 'Create key' });
    expect(label).toHaveAttribute('aria-required', 'true');
    expect(create).toBeDisabled();
    await user.type(label, 'ci');
    expect(create).toBeEnabled();
    const gets = api.callsTo('GET', '/api-keys').length;
    try {
      await user.click(create);
      // While the request is pending the button is disabled and the label is kept.
      await waitFor(() => expect(create).toBeDisabled());
      await waitFor(() => expect(api.callsTo('POST', '/api-keys')).toHaveLength(1));
      expect(label).toHaveValue('ci');
      expect(label).toBeEnabled();
      await act(() => Promise.resolve(finish()));
      expect(
        await screen.findByText('No permission to create API keys. (FORBIDDEN)'),
      ).toBeInTheDocument();
    } finally {
      await act(() => Promise.resolve(finish()));
    }
    expect(label).toHaveValue('ci');
    expect(create).toBeEnabled();
    expect(screen.queryByTestId('new-api-key')).not.toBeInTheDocument();
    expect(screen.queryByText(guidance)).not.toBeInTheDocument();
    // A failure reports no success: there is no creation report to show or announce.
    expect(screen.queryByRole('group', { name: created })).not.toBeInTheDocument();
    expect(api.callsTo('POST', '/api-keys').map((call) => call.body)).toEqual([
      { label: 'ci', scopes: ['*'] },
    ]);
    expect(api.callsTo('GET', '/api-keys')).toHaveLength(gets);
  });

  it('reports each successful creation once, without the key; its ×, a rerender, a refresh and a later failure repeat nothing', async () => {
    const logs = watchConsole();
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    try {
      const api = seeded();
      let listFails = false;
      api.override('GET /api-keys', () =>
        listFails ? problem(500, 'INTERNAL', 'The list is unavailable.') : json(api.apiKeyList),
      );
      // The second creation is held, to read the page while it is pending.
      api.override('POST /api-keys', async (call) => {
        if (api.callsTo('POST', '/api-keys').length === 2) await held;
        return api.builtIn(call);
      });
      const keyRequests = () => api.calls.filter((call) => call.path.startsWith('/api-keys'));
      const view = renderSettings(api);
      const user = userEvent.setup();
      await screen.findByRole('button', { name: 'Revoke B' });
      const section = screen.getByRole('region', { name: 'API keys' });
      const label = screen.getByLabelText('Label');
      const create = screen.getByRole('button', { name: 'Create key' });

      await user.type(label, 'ci');
      await user.click(create);
      const first = await within(section).findByRole('group', { name: created });
      // Hold its clock, as a hovering pointer does, so a slow run cannot expire it between steps.
      fireEvent.mouseEnter(first);
      const token = await screen.findByTestId('new-api-key');
      await screen.findByRole('button', { name: 'Revoke ci' });
      expect(first).toHaveAttribute('data-notice', 'report');
      expect(first).not.toContainElement(token);
      expect(within(first).getByRole('button', { name: 'Dismiss notice' })).toBeVisible();
      await waitFor(() =>
        expect(said('polite').filter((words) => words === created)).toHaveLength(1),
      );
      const firstSaid = politeNode(created);
      expectTokenOnlyIn(token, view.queryClient);

      // A rerender (typing the next label) and a list refresh repeat nothing.
      await user.type(label, 'ci');
      const gets = api.callsTo('GET', '/api-keys').length;
      await act(() => view.queryClient.invalidateQueries({ queryKey: keys.apiKeys }));
      expect(api.callsTo('GET', '/api-keys')).toHaveLength(gets + 1);
      expect(within(section).getByRole('group', { name: created })).toBe(first);
      expect(politeNode(created)).toBe(firstSaid);
      expect(said('polite').filter((words) => words === created)).toHaveLength(1);

      // Another creation, with the same label, the same words and the fixture's same token, is a
      // new event. While it is pending the earlier result and its report are withdrawn, silently.
      await user.click(create);
      await waitFor(() => expect(api.callsTo('POST', '/api-keys')).toHaveLength(2));
      await waitFor(() => expect(first).not.toBeInTheDocument());
      await waitFor(() => expect(screen.queryByTestId('new-api-key')).not.toBeInTheDocument());
      expect(said('polite')).not.toContain(created);
      expect(label).toHaveValue('ci');
      expect(create).toBeDisabled();
      await act(async () => {
        finish();
        await held;
      });
      const second = await within(section).findByRole('group', { name: created });
      fireEvent.mouseEnter(second);
      const fresh = await screen.findByTestId('new-api-key');
      expect(fresh.textContent).toBe(TOKEN);
      await waitFor(() =>
        expect(said('polite').filter((words) => words === created)).toHaveLength(1),
      );
      expect(politeNode(created)).not.toBe(firstSaid);
      expect(api.callsTo('POST', '/api-keys').map((call) => call.body)).toEqual([
        { label: 'ci', scopes: ['*'] },
        { label: 'ci', scopes: ['*'] },
      ]);
      await waitFor(() =>
        expect(screen.getAllByRole('button', { name: 'Revoke ci' })).toHaveLength(2),
      );
      expect(label).toHaveValue('');
      expectTokenOnlyIn(fresh, view.queryClient);

      // Its × closes it at once and says nothing; the key, its guidance and the list stay.
      const sent = keyRequests().length;
      const before = heard();
      await user.click(within(second).getByRole('button', { name: 'Dismiss notice' }));
      expect(second).not.toBeInTheDocument();
      expect(within(section).queryByRole('group', { name: created })).toBeNull();
      expect(said('polite')).not.toContain(created);
      expect(newWords(before)).toEqual([]);
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      expect(screen.getByTestId('new-api-key')).toBe(fresh);
      expect(screen.getByRole('group', { name: guidance })).toContainElement(fresh);
      expect(keyRequests()).toHaveLength(sent);
      expectTokenOnlyIn(fresh, view.queryClient);

      // A later, unrelated failure shows its own error; the closed report stays closed.
      listFails = true;
      await act(() => view.queryClient.invalidateQueries({ queryKey: keys.apiKeys }));
      const failure = await within(section).findByRole('group', {
        name: 'Could not load api keys',
      });
      expect(failure).toHaveTextContent('The list is unavailable. (INTERNAL)');
      await waitFor(() =>
        expect(spoken('assertive')).toHaveTextContent('The list is unavailable. (INTERNAL)'),
      );
      expect(within(section).queryByRole('group', { name: created })).toBeNull();
      expect(said('polite')).not.toContain(created);
      expect(screen.getByTestId('new-api-key')).toBe(fresh);
      expect(api.callsTo('POST', '/api-keys')).toHaveLength(2);
      expect(api.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0);
      expectTokenOnlyIn(fresh, view.queryClient);
      expect(logs.text()).not.toContain(TOKEN);
    } finally {
      finish();
      logs.restore();
    }
  });
});

describe('focus when Create key disables while pending (#629, #269)', () => {
  /** Settings whose POST /api-keys waits for `finish`, then answers the fixture's fake token. */
  function holdCreation() {
    const api = seeded();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    api.override('POST /api-keys', async (call) => {
      await gate;
      return api.builtIn(call);
    });
    return { api, finish, gate };
  }

  it('keeps focus on Label when Enter on a focused Create key disables it, through success', async () => {
    const { api, finish, gate } = holdCreation();
    renderSettings(api);
    const user = userEvent.setup();
    await screen.findByRole('button', { name: 'Revoke B' });
    const section = screen.getByRole('region', { name: 'API keys' });
    const label = screen.getByLabelText('Label');
    const create = screen.getByRole('button', { name: 'Create key' });
    try {
      await user.type(label, 'ci');
      await user.tab();
      expect(create).toHaveFocus();
      await user.keyboard('{Enter}');
      // The button disables while pending; the Label field, not the page, holds focus.
      await waitFor(() => expect(create).toBeDisabled());
      expect(label).toHaveFocus();
      expect(label).toHaveValue('ci');
      // Its own words say the work is under way, outside every notice and live region.
      expect(create).toHaveAccessibleName('Creating…');
      expect(create.closest(NOTICE_OR_LIVE)).toBeNull();
      expect(spoken('polite')).not.toHaveTextContent('Creating…');
      expect(spoken('assertive')).not.toHaveTextContent('Creating…');
      await waitFor(() => expect(api.callsTo('POST', '/api-keys')).toHaveLength(1));
      // Enter again, now from the field, sends nothing more while pending.
      await user.keyboard('{Enter}');
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      expect(api.callsTo('POST', '/api-keys')).toHaveLength(1);
      expect(label).toHaveFocus();
      await act(async () => {
        finish();
        await gate;
      });
      const report = await within(section).findByRole('group', { name: created });
      fireEvent.mouseEnter(report);
      await screen.findByTestId('new-api-key');
      // Success leaves focus in the emptied field; the report is said once, as before.
      expect(label).toHaveFocus();
      expect(label).toHaveValue('');
      expect(create).toHaveAccessibleName('Create key');
      expect(create).toBeDisabled();
      await waitFor(() =>
        expect(said('polite').filter((words) => words === created)).toHaveLength(1),
      );
      expect(api.callsTo('POST', '/api-keys').map((call) => call.body)).toEqual([
        { label: 'ci', scopes: ['*'] },
      ]);
    } finally {
      finish();
    }
  });

  it('leaves a deliberate move made while Create key is pending where the user put it', async () => {
    const { api, finish, gate } = holdCreation();
    renderSettings(api);
    const user = userEvent.setup();
    await screen.findByRole('button', { name: 'Revoke B' });
    const form = screen.getByRole('form', { name: 'Create API key' });
    const label = screen.getByLabelText('Label');
    const create = screen.getByRole('button', { name: 'Create key' });
    try {
      await user.type(label, 'ci');
      await user.tab();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(create).toBeDisabled());
      expect(label).toHaveFocus();
      // Tab passes the disabled button and leaves the form; settling keeps that move.
      await user.tab();
      const moved = document.activeElement;
      expect(moved).not.toBe(document.body);
      expect(form.contains(moved)).toBe(false);
      await act(async () => {
        finish();
        await gate;
      });
      await screen.findByTestId('new-api-key');
      await screen.findByRole('button', { name: 'Revoke ci' });
      expect(moved).toHaveFocus();
      expect(api.callsTo('POST', '/api-keys')).toHaveLength(1);
    } finally {
      finish();
    }
  });

  it('keeps the Label gate, leaves focus the button did not hold, and sends a repeat activation nowhere', async () => {
    const { api, finish, gate } = holdCreation();
    renderSettings(api);
    const user = userEvent.setup();
    const revokeA = await screen.findByRole('button', { name: 'Revoke A' });
    const label = screen.getByLabelText('Label');
    const create = screen.getByRole('button', { name: 'Create key' });
    try {
      // The required label still gates creation: Enter in the empty field sends nothing.
      await user.click(label);
      await user.keyboard('{Enter}');
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      expect(label).toHaveFocus();
      expect(create).toBeDisabled();
      expect(api.callsTo('POST', '/api-keys')).toHaveLength(0);
      // A pointer activation that left focus elsewhere moves nothing, and a second one before
      // the pending state renders sends nothing more.
      await user.type(label, 'ci');
      revokeA.focus();
      fireEvent.click(create);
      fireEvent.click(create);
      expect(revokeA).toHaveFocus();
      await waitFor(() => expect(create).toHaveAccessibleName('Creating…'));
      expect(create).toBeDisabled();
      expect(revokeA).toHaveFocus();
      await act(async () => {
        finish();
        await gate;
      });
      await screen.findByTestId('new-api-key');
      expect(revokeA).toHaveFocus();
      expect(api.callsTo('POST', '/api-keys').map((call) => call.body)).toEqual([
        { label: 'ci', scopes: ['*'] },
      ]);
    } finally {
      finish();
    }
  });
});

describe('current browser key in Settings', () => {
  it('marks A and revokes B without the browser warning or losing access', async () => {
    useApiKeyStore.getState().save('gg_A');
    const api = seeded();
    renderApp('/settings', api);
    const user = userEvent.setup();
    await screen.findByRole('button', { name: 'Revoke A' });
    expect(within(row('A')).getByText('This browser')).toBeInTheDocument();
    expect(within(row('B')).queryByText('This browser')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Revoke B' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Clients using this API key will get 401 immediately.',
    );
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent(warning);
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent(storedWarning);
    await user.click(screen.getByRole('button', { name: 'Confirm revoke B' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Revoke B' })).not.toBeInTheDocument(),
    );
    expect(within(row('A')).getByText('This browser')).toBeInTheDocument();
    expect(screen.queryByLabelText('API key', { selector: 'input' })).not.toBeInTheDocument();
    expect(useApiKeyStore.getState().rejected).toBe(false);
  });

  it('warns on A, closes after DELETE, and focuses the key panel on the rejected refresh', async () => {
    useApiKeyStore.getState().save('gg_A');
    const api = seeded();
    api.requiredKey = 'gg_A';
    api.override('DELETE /api-keys/:id', () => {
      api.requiredKey = 'gg_replacement';
      return new Response(null, { status: 204 });
    });
    renderApp('/settings', api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Revoke A' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(warning);
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent(storedWarning);
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    await user.tab();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByLabelText('API key')).toHaveFocus());
    expect(api.callsTo('DELETE', '/api-keys/A')).toHaveLength(1);
  });

  it.each([undefined, 'gg_stored'])(
    'shows the softer trusted-mode warning only when a key is stored, key=%s',
    async (key) => {
      useApiKeyStore.setState({ key });
      const api = seeded();
      api.apiKeyList = api.apiKeyList.map((item) => ({ ...item, current: false }));
      renderApp('/settings', api);
      const user = userEvent.setup();
      await screen.findByRole('button', { name: 'Revoke A' });
      for (const label of ['A', 'B']) {
        await user.click(screen.getByRole('button', { name: `Revoke ${label}` }));
        if (key) expect(screen.getByRole('alertdialog')).toHaveTextContent(storedWarning);
        else expect(screen.getByRole('alertdialog')).not.toHaveTextContent(storedWarning);
        await user.click(screen.getByRole('button', { name: 'Keep' }));
      }
      await user.click(screen.getByRole('button', { name: 'Revoke A' }));
      expect(screen.queryByText('This browser')).not.toBeInTheDocument();
      expect(screen.getByRole('alertdialog')).not.toHaveTextContent(warning);
      expect(screen.getByRole('alertdialog')).toHaveTextContent('401 immediately');
    },
  );

  it('recovers with Forget key after revoking the stored key in trusted mode', async () => {
    useApiKeyStore.getState().save('gg_A');
    const api = seeded();
    api.apiKeyList = api.apiKeyList.map((item) => ({ ...item, current: false }));
    let revoked = false;
    api.override('GET /api-keys', (call) =>
      revoked && call.headers.get('authorization') === 'Bearer gg_A'
        ? problem(401, 'UNAUTHORIZED', 'The presented key is revoked.')
        : json(api.apiKeyList),
    );
    api.override('DELETE /api-keys/:id', () => {
      revoked = true;
      api.apiKeyList[0]!.revokedAt = TS;
      return new Response(null, { status: 204 });
    });
    renderApp('/settings', api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Revoke A' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(storedWarning);
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent(warning);
    await user.click(screen.getByRole('button', { name: 'Confirm revoke A' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByLabelText('API key')).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Forget key' }));
    await screen.findByRole('button', { name: 'Revoke B' });
    expect(screen.queryByRole('heading', { name: 'API key required' })).not.toBeInTheDocument();
    expect(useApiKeyStore.getState().key).toBeUndefined();
  });

  it.each(['save', 'storage'] as const)(
    'refreshes the marker after %s without a token in a query key',
    async (change) => {
      useApiKeyStore.getState().save('gg_A');
      const api = seeded();
      api.override('GET /api-keys', (call) =>
        json(
          api.apiKeyList.map((item) => ({
            ...item,
            current: call.headers.get('authorization') === `Bearer gg_${item.id}`,
          })),
        ),
      );
      const view = renderApp('/settings', api);
      await screen.findByRole('button', { name: 'Revoke A' });
      expect(within(row('A')).getByText('This browser')).toBeInTheDocument();
      act(() => {
        if (change === 'save') useApiKeyStore.getState().save('gg_B');
        else {
          localStorage.setItem(API_KEY_STORAGE, 'gg_B');
          window.dispatchEvent(new StorageEvent('storage', { key: API_KEY_STORAGE }));
        }
      });
      await waitFor(() => expect(within(row('B')).getByText('This browser')).toBeInTheDocument());
      expect(within(row('A')).queryByText('This browser')).not.toBeInTheDocument();
      expect(view.queryClient.getQueryCache().find({ queryKey: keys.apiKeys })?.queryKey).toEqual([
        'api-keys',
      ]);
      expect(
        JSON.stringify(
          view.queryClient
            .getQueryCache()
            .getAll()
            .map((query) => query.queryKey),
        ),
      ).not.toMatch(/gg_A|gg_B/);
    },
  );

  it('describes the current key on its Revoke button for keyboard and screen-reader users', async () => {
    renderApp('/settings', seeded());
    const button = await screen.findByRole('button', { name: 'Revoke A' });
    expect(button).toHaveAccessibleDescription('This browser');
    expect(screen.getByRole('button', { name: 'Revoke B' })).not.toHaveAttribute(
      'aria-describedby',
    );
    button.focus();
    expect(button).toHaveFocus();
  });

  it('separates current and revoked badges on an already accepted list response', async () => {
    const api = seeded();
    api.apiKeyList[0]!.revokedAt = TS;
    renderApp('/settings', api);
    const badge = await screen.findByText('This browser');
    expect(badge.closest('li')).toHaveTextContent('revoked This browser');
    expect(screen.queryByRole('button', { name: 'Revoke A' })).not.toBeInTheDocument();
  });

  it('closes an open Revoke dialog when another tab changes the key and the list reloads', async () => {
    useApiKeyStore.getState().save('gg_A');
    const api = seeded();
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    api.override('GET /api-keys', async (call) => {
      if (call.headers.get('authorization') === 'Bearer gg_B') await held;
      return json(
        api.apiKeyList.map((item) => ({
          ...item,
          current: call.headers.get('authorization') === `Bearer gg_${item.id}`,
        })),
      );
    });
    renderApp('/settings', api);
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Revoke A' }));
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    act(() => {
      localStorage.setItem(API_KEY_STORAGE, 'gg_B');
      window.dispatchEvent(new StorageEvent('storage', { key: API_KEY_STORAGE }));
    });
    try {
      await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
      expect(api.calls.filter((call) => call.method === 'DELETE')).toHaveLength(0);
      await act(async () => {
        finish();
        await held;
      });
      await waitFor(() => expect(within(row('B')).getByText('This browser')).toBeInTheDocument());
    } finally {
      await act(async () => {
        finish();
        await held;
      });
    }
  });

  it('ignores a late 401 from A after a storage event saves B, and aborts the old list query', async () => {
    useApiKeyStore.getState().save('gg_A');
    const api = seeded();
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    // Deliberately answer even after cancellation to cover a transport that delivers a late 401.
    api.override('GET /api-keys', async (call) => {
      if (call.headers.get('authorization') === 'Bearer gg_A') {
        await held;
        return new Response(null, { status: 401 });
      }
      return json(api.apiKeyList.map((item) => ({ ...item, current: item.id === 'B' })));
    });
    const fetch = api.fetch;
    const requests: Request[] = [];
    api.fetch = vi.fn((request: Request) => {
      requests.push(request);
      return fetch(request);
    });
    renderApp('/settings', api);
    try {
      await waitFor(() => expect(api.callsTo('GET', '/api-keys')).toHaveLength(1));
      const oldRequest = requests.find((request) => new URL(request.url).pathname === '/api-keys')!;
      act(() => {
        localStorage.setItem(API_KEY_STORAGE, 'gg_B');
        window.dispatchEvent(new StorageEvent('storage', { key: API_KEY_STORAGE }));
      });
      await waitFor(() => expect(within(row('B')).getByText('This browser')).toBeInTheDocument());
      await act(async () => {
        finish();
        await held;
      });
      expect(useApiKeyStore.getState().rejected).toBe(false);
      expect(screen.queryByRole('heading', { name: 'API key required' })).not.toBeInTheDocument();
      expect(within(row('B')).getByText('This browser')).toBeInTheDocument();
      expect(oldRequest.signal.aborted).toBe(true);
    } finally {
      await act(async () => {
        finish();
        await held;
      });
    }
  });

  it('discards an old in-flight list when the stored key changes during initial loading', async () => {
    useApiKeyStore.getState().save('gg_A');
    const api = seeded();
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    api.override('GET /api-keys', async (call) => {
      const items = api.apiKeyList.map((item) => ({
        ...item,
        current: call.headers.get('authorization') === `Bearer gg_${item.id}`,
      }));
      if (call.headers.get('authorization') === 'Bearer gg_A') await held;
      return json(items);
    });
    renderApp('/settings', api);
    try {
      await waitFor(() => expect(api.callsTo('GET', '/api-keys')).toHaveLength(1));
      act(() => useApiKeyStore.getState().save('gg_B'));
      await waitFor(() => expect(within(row('B')).getByText('This browser')).toBeInTheDocument());
      await act(() => Promise.resolve(finish()));
      expect(within(row('A')).queryByText('This browser')).not.toBeInTheDocument();
      expect(within(row('B')).getByText('This browser')).toBeInTheDocument();
    } finally {
      await act(() => Promise.resolve(finish()));
    }
  });
});
