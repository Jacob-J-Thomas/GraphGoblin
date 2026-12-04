import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultScheduler, notifyManager } from '@tanstack/react-query';
import { CODEX_PLUGIN_OBSERVABILITY_NOTICE } from '@graphgoblin/domain';
import { FakeApi, problem, TS } from '../__fixtures__/fake-api.js';
import { renderApp, renderWith } from '../__fixtures__/render.js';
import { App } from '../app/App.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { useApiKeyStore } from '../api/api-key.js';
import {
  COMPOSITION_MODE_STORAGE_KEY,
  currentCompositionMode,
  DEFAULT_COMPOSITION_MODE,
  setCompositionMode,
} from '../lib/composition-mode.js';

/** Every element whose whole text is the shared Codex notice (its commands are inner code). */
const codexNotices = (scope: HTMLElement) =>
  within(scope).queryAllByText(
    (_, element) =>
      element?.textContent === CODEX_PLUGIN_OBSERVABILITY_NOTICE &&
      ![...element.children].some(
        (child) => child.textContent === CODEX_PLUGIN_OBSERVABILITY_NOTICE,
      ),
  );

/**
 * The failed attempt's shared error Notice (#626) inside the open confirmation, found from the
 * confirm button's name (`Confirm <action> <name>`): a group named `Could not <action> “<name>”.`
 * that is not itself a live region; its words reach readers through the shared announcer.
 */
async function confirmationFailure(confirmation: string): Promise<HTMLElement> {
  const [, action, name] = /^Confirm (\S+) (.+)$/.exec(confirmation) ?? [];
  if (!action || !name) throw new Error(`Not a confirmation: ${confirmation}`);
  const notice = await within(screen.getByRole('alertdialog')).findByRole('group', {
    name: `Could not ${action} “${name}”.`,
  });
  expect(notice).toHaveAttribute('data-notice', 'error');
  expect(notice.closest('[aria-live], [role="alert"], [role="status"]')).toBeNull();
  return notice;
}

function seeded(source: 'harness' | 'litellm' = 'harness'): FakeApi {
  const api = new FakeApi();
  api.catalog = [
    {
      harness: 'codex',
      source,
      model: 'gpt-6-luna',
      displayName: 'Luna',
      efforts: ['low', 'high'],
      defaultEffort: 'low',
      enabled: true,
    },
    {
      harness: 'codex',
      source,
      model: 'gpt-6-sol',
      displayName: 'Sol',
      efforts: ['medium'],
      defaultEffort: 'medium',
      enabled: false,
    },
  ];
  api.secretList = [{ name: 'jev-api-key', createdAt: TS, updatedAt: TS }];
  api.apiKeyList = [
    { id: 'k1', ownerId: 'local', label: 'mcp', scopes: ['*'], createdAt: TS, current: false },
    {
      id: 'k2',
      ownerId: 'local',
      label: 'old',
      scopes: ['runs:write'],
      createdAt: TS,
      revokedAt: TS,
      current: false,
    },
  ];
  api.preflight = [
    {
      harness: 'codex',
      state: 'ready',
      ok: true,
      version: '1.2',
      authenticated: true,
      problems: [],
    },
    {
      harness: 'other',
      state: 'unknown',
      ok: false,
      version: '',
      authenticated: false,
      problems: ['not logged in'],
    },
  ];
  return api;
}

describe('Chat input composition mode (#623)', () => {
  afterEach(() => {
    // A choice storage refused outlives its test otherwise: remember the default, then forget it.
    act(() => {
      setCompositionMode(DEFAULT_COMPOSITION_MODE);
    });
    localStorage.removeItem(COMPOSITION_MODE_STORAGE_KEY);
  });

  it('offers Voice message and Dictation in a card of its own, Voice message by default', async () => {
    renderApp('/settings', seeded());
    const section = await screen.findByRole('region', { name: 'Chat input' });
    const group = within(section).getByRole('radiogroup', { name: 'Microphone' });
    expect(group).toHaveAccessibleDescription(
      /Voice message is the default.*Voice setup below.*remembered in this browser/,
    );
    const radios = within(group).getAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(radios[0]).toHaveAccessibleName('Voice message');
    expect(radios[1]).toHaveAccessibleName('Dictation');
    expect(radios[0]).toBeChecked();
    expect(radios[1]).not.toBeChecked();
    for (const radio of radios) expect(radio).toHaveAttribute('name', 'composition-mode');
    // A browser preference, apart from the gateway owner's voice setup and provider routing.
    expect(section).not.toContainElement(
      screen.getByRole('button', { name: /^(Set up|Manage) voice$/ }),
    );
    expect(localStorage.getItem(COMPOSITION_MODE_STORAGE_KEY)).toBeNull();
  });

  it('switches at once from a click or the arrow keys, and remembers it only in this browser', async () => {
    const api = seeded();
    const { queryClient } = renderApp('/settings', api);
    const user = userEvent.setup();
    const voice = await screen.findByRole('radio', { name: 'Voice message' });
    const dictation = screen.getByRole('radio', { name: 'Dictation' });
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const before = api.calls.length;

    await user.click(dictation);
    expect(dictation).toBeChecked();
    expect(voice).not.toBeChecked();
    expect(localStorage.getItem(COMPOSITION_MODE_STORAGE_KEY)).toBe('dictation');
    expect(currentCompositionMode()).toBe('dictation');

    dictation.focus();
    await user.keyboard('{ArrowLeft}');
    expect(voice).toBeChecked();
    expect(voice).toHaveFocus();
    expect(localStorage.getItem(COMPOSITION_MODE_STORAGE_KEY)).toBe('voice-message');
    expect(currentCompositionMode()).toBe('voice-message');

    // Nothing is written to the gateway: no settings or voice setup change.
    expect(api.calls.slice(before).filter((call) => call.method !== 'GET')).toEqual([]);
    expect(api.callsTo('PUT', '/settings')).toHaveLength(0);
  });

  it('shows the mode remembered in this browser, and Voice message for a value it does not know', async () => {
    localStorage.setItem(COMPOSITION_MODE_STORAGE_KEY, 'dictation');
    const first = renderApp('/settings', seeded());
    expect(await screen.findByRole('radio', { name: 'Dictation' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Voice message' })).not.toBeChecked();
    first.unmount();

    localStorage.setItem(COMPOSITION_MODE_STORAGE_KEY, 'browser-speech');
    renderApp('/settings', seeded());
    expect(await screen.findByRole('radio', { name: 'Voice message' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Dictation' })).not.toBeChecked();
    expect(localStorage.getItem(COMPOSITION_MODE_STORAGE_KEY)).toBe('browser-speech');
  });

  it('keeps the chosen mode for this page when storage refuses to remember it', async () => {
    const first = renderApp('/settings', seeded());
    const user = userEvent.setup();
    const dictation = await screen.findByRole('radio', { name: 'Dictation' });
    await waitFor(() => expect(first.queryClient.isFetching()).toBe(0));
    const refused = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('full', 'QuotaExceededError');
    });
    try {
      await user.click(dictation);
      expect(dictation).toBeChecked();
      expect(screen.getByRole('radio', { name: 'Voice message' })).not.toBeChecked();
      expect(currentCompositionMode()).toBe('dictation');
    } finally {
      refused.mockRestore();
    }
    expect(localStorage.getItem(COMPOSITION_MODE_STORAGE_KEY)).toBeNull();

    // The live choice outlives this render; once storage works again, the next one is remembered.
    first.unmount();
    renderApp('/settings', seeded());
    const voice = await screen.findByRole('radio', { name: 'Voice message' });
    expect(screen.getByRole('radio', { name: 'Dictation' })).toBeChecked();
    await user.click(voice);
    expect(voice).toBeChecked();
    expect(localStorage.getItem(COMPOSITION_MODE_STORAGE_KEY)).toBe('voice-message');
  });

  it('follows a mode chosen in another tab of this browser', async () => {
    renderApp('/settings', seeded());
    const voice = await screen.findByRole('radio', { name: 'Voice message' });
    const dictation = screen.getByRole('radio', { name: 'Dictation' });
    act(() => {
      localStorage.setItem(COMPOSITION_MODE_STORAGE_KEY, 'dictation');
      window.dispatchEvent(new StorageEvent('storage', { key: COMPOSITION_MODE_STORAGE_KEY }));
    });
    expect(dictation).toBeChecked();
    act(() => {
      localStorage.removeItem(COMPOSITION_MODE_STORAGE_KEY);
      window.dispatchEvent(new StorageEvent('storage', { key: COMPOSITION_MODE_STORAGE_KEY }));
    });
    expect(voice).toBeChecked();
  });
});

describe('SettingsPage', () => {
  it.each([
    ['Delete gpt-6-luna', 'Confirm delete gpt-6-luna', 'Model catalog'],
    ['Delete secret jev-api-key', 'Confirm delete jev-api-key', 'Secrets'],
    ['Revoke mcp', 'Confirm revoke mcp', 'API keys'],
  ] as const)(
    'recovers heading focus when %s refreshes before React commits its row removal',
    async (label, confirmation, heading) => {
      const api = seeded('litellm');
      const { queryClient } = renderApp('/settings', api);
      const trigger = await screen.findByRole('button', { name: label });
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      await userEvent.setup().click(trigger);
      // The removal watch expires 500 ms after refresh settles. Hold its clock as well as
      // rendering: real-time user-event/waitFor delays can otherwise expire it under load.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const notifications: (() => void)[] = [];
      const frames: FrameRequestCallback[] = [];
      const frame = vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });
      notifyManager.setScheduler((callback) => notifications.push(callback));
      try {
        // Drain promise continuations and zero-delay tasks (including dialog close) without
        // advancing to the watch's expiry. act commits the close before notification release.
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: confirmation }));
          await vi.advanceTimersByTimeAsync(0);
        });
        expect(queryClient.isFetching()).toBe(0);
        expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
        act(() => frames.splice(0).forEach((callback) => callback(0)));
        // The request settled and the old frame ran; the query's render notification is held.
        expect(trigger).toHaveFocus();
        expect(trigger).toBeInTheDocument();
        expect(notifications.length).toBeGreaterThan(0);
        await act(() => Promise.resolve(notifications.splice(0).forEach((callback) => callback())));
        expect(trigger).not.toBeInTheDocument();
        expect(screen.getByRole('heading', { name: heading })).toHaveFocus();
      } finally {
        notifyManager.setScheduler(defaultScheduler);
        try {
          await act(() =>
            Promise.resolve(notifications.splice(0).forEach((callback) => callback())),
          );
        } finally {
          frame.mockRestore();
          vi.useRealTimers();
        }
      }
    },
  );

  it.each(['success', '401'] as const)(
    'finishes revocation before a held list refresh, then restores focus after %s',
    async (outcome) => {
      const api = seeded();
      if (outcome === '401') useApiKeyStore.getState().save('gg_fixture');
      renderApp('/settings', api);
      const user = userEvent.setup();
      const trigger = await screen.findByRole('button', { name: 'Revoke mcp' });
      let finish!: () => void;
      const held = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let arrived!: () => void;
      const started = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      api.override('GET /api-keys', async () => {
        arrived();
        await held;
        return outcome === '401'
          ? problem(401, 'UNAUTHORIZED')
          : new Response(JSON.stringify({ items: api.apiKeyList }), {
              headers: { 'content-type': 'application/json' },
            });
      });
      try {
        await user.click(trigger);
        await user.click(screen.getByRole('button', { name: 'Confirm revoke mcp' }));
        await started;
        await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
        await waitFor(() => expect(trigger).toHaveFocus());
        await act(() => Promise.resolve(finish()));
        if (outcome === '401') {
          await waitFor(() => expect(screen.getByLabelText('API key')).toHaveFocus());
        } else {
          await waitFor(() =>
            expect(screen.queryByRole('button', { name: 'Revoke mcp' })).not.toBeInTheDocument(),
          );
          await waitFor(() =>
            expect(screen.getByRole('heading', { name: 'API keys' })).toHaveFocus(),
          );
        }
      } finally {
        await act(() => Promise.resolve(finish()));
      }
    },
  );

  it.each([
    [
      'Delete gpt-6-luna',
      'Confirm delete gpt-6-luna',
      'DELETE /model-catalog/:harness/:model',
      'catalog',
      '/model-catalog',
      'Model catalog',
    ],
    [
      'Delete secret jev-api-key',
      'Confirm delete jev-api-key',
      'DELETE /secrets/:name',
      'secretList',
      '/secrets',
      'Secrets',
    ],
    [
      'Revoke mcp',
      'Confirm revoke mcp',
      'DELETE /api-keys/:id',
      'apiKeyList',
      '/api-keys',
      'API keys',
    ],
  ] as const)(
    'review: refreshes the vanished %s after a 404 is dismissed',
    async (label, confirmation, route, list, listRoute, heading) => {
      const api = seeded(list === 'catalog' ? 'litellm' : 'harness');
      let finish!: () => void;
      const refreshed = new Promise<void>((resolve) => {
        finish = resolve;
      });
      api.override(route, () => {
        api[list] = [];
        api.override(`GET ${listRoute}`, async () => {
          await refreshed;
          return new Response(JSON.stringify({ items: api[list] }), {
            headers: { 'content-type': 'application/json' },
          });
        });
        return problem(404, 'NOT_FOUND', 'Already removed.');
      });
      renderApp('/settings', api);
      const user = userEvent.setup();
      await user.click(await screen.findByRole('button', { name: label }));
      await user.click(screen.getByRole('button', { name: confirmation }));
      expect(await confirmationFailure(confirmation)).toHaveTextContent('Already removed.');
      await user.click(screen.getByRole('button', { name: 'Keep' }));
      await waitFor(() => expect(screen.getByRole('button', { name: label })).toHaveFocus());
      await act(() => Promise.resolve(finish()));
      await waitFor(() =>
        expect(screen.queryByRole('button', { name: label })).not.toBeInTheDocument(),
      );
      await waitFor(() => expect(screen.getByRole('heading', { name: heading })).toHaveFocus());
    },
  );

  it('review: shows no browser-key warning when no key is stored', async () => {
    useApiKeyStore.getState().forget();
    renderApp('/settings', seeded());
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Revoke mcp' }));
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent(
      'This browser still sends a stored API key. If this is that key, revoking it signs this browser out and shows the API key panel; Forget key in Settings also clears it.',
    );
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('show the API key panel');
  });

  it('review: describes startup re-seeding in the Jev deletion confirmation', async () => {
    renderApp('/settings', seeded());
    await userEvent
      .setup()
      .click(await screen.findByRole('button', { name: 'Delete secret jev-api-key' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent('GG_JEV_API_KEY');
    expect(screen.getByRole('alertdialog')).toHaveTextContent('next server start');
  });
  it('edits and deletes LiteLLM rows and toggles through PATCH', async () => {
    const user = userEvent.setup();
    const api = seeded('litellm');
    renderApp('/settings', api);
    expect(await screen.findByText('Luna', { selector: 'span' })).toBeInTheDocument();

    await user.click(screen.getByRole('switch', { name: 'Enable Sol' }));
    await waitFor(() =>
      expect(api.callsTo('PATCH', '/model-catalog/codex/gpt-6-sol')[0]!.body).toMatchObject({
        enabled: true,
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Edit gpt-6-luna' }));
    const form = screen.getByRole('form', { name: 'Edit gpt-6-luna' });
    expect(within(form).getByLabelText('Model id')).toBeDisabled();
    await user.clear(within(form).getByLabelText('Display name'));
    await user.type(within(form).getByLabelText('Display name'), 'Luna 2');
    await user.click(within(form).getByRole('checkbox', { name: 'xhigh' }));
    await user.click(within(form).getByRole('checkbox', { name: 'low' }));
    await user.selectOptions(within(form).getByLabelText('Default effort'), 'high');
    await user.click(within(form).getByRole('button', { name: 'Save model' }));
    expect(await screen.findByText('Luna 2', { selector: 'span' })).toBeInTheDocument();
    expect(api.callsTo('PUT', '/model-catalog/codex/gpt-6-luna')[0]!.body).toEqual({
      displayName: 'Luna 2',
      efforts: ['high', 'xhigh'],
      defaultEffort: 'high',
    });

    await user.click(screen.getByRole('button', { name: 'Add model' }));
    const add = screen.getByRole('form', { name: 'Add model' });
    await user.type(within(add).getByLabelText('Model id'), 'gpt-7');
    await user.click(within(add).getByRole('button', { name: 'Save model' }));
    expect(
      await within(add).findByRole('group', { name: 'Settings operation failed' }),
    ).toHaveTextContent('LiteLLM is not configured. Adding local models is not available yet.');
    expect(api.callsTo('PUT', '/model-catalog/codex/gpt-7')[0]?.body).toMatchObject({
      source: 'litellm',
    });
    await user.click(within(add).getByRole('button', { name: 'Cancel' }));
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    await user.click(
      within(screen.getByRole('form', { name: 'Add model' })).getByRole('button', {
        name: 'Cancel',
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Delete gpt-6-sol' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Removing a LiteLLM model leaves its loops referencing it.',
    );
    await user.click(screen.getByRole('button', { name: 'Confirm delete gpt-6-sol' }));
    await waitFor(() =>
      expect(screen.queryByText('Sol', { selector: 'span' })).not.toBeInTheDocument(),
    );
  });

  it('explains catalog removal without promising harness models will return', async () => {
    const user = userEvent.setup();
    renderApp('/settings', seeded('litellm'));
    await user.click(await screen.findByRole('button', { name: 'Delete gpt-6-sol' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Removing a LiteLLM model leaves its loops referencing it.',
    );
  });

  it('shows catalog save errors', async () => {
    const user = userEvent.setup();
    const api = seeded('litellm');
    api.override('PUT /model-catalog/:harness/:model', () =>
      problem(400, 'INVALID_INPUT', 'defaultEffort must be one of efforts'),
    );
    api.override('PATCH /model-catalog/:harness/:model', () =>
      problem(403, 'FORBIDDEN', 'No permission to change this model.'),
    );
    renderApp('/settings', api);
    await user.click(await screen.findByRole('button', { name: 'Edit gpt-6-luna' }));
    await user.click(screen.getByRole('button', { name: 'Save model' }));
    expect(
      await screen.findByRole('group', { name: 'Settings operation failed' }),
    ).toHaveTextContent('defaultEffort must be one of efforts');
    await user.click(screen.getByRole('switch', { name: 'Enable Luna' }));
    expect(
      await screen.findByRole('group', { name: 'Settings operation result' }),
    ).toHaveTextContent('No permission to change this model.');
  });

  it('shows only enable switches for harness models and keeps Defaults in sync', async () => {
    const user = userEvent.setup();
    const api = seeded();
    const before = { ...api.catalog[0]! };
    renderApp('/settings', api);
    const enabled = await screen.findByRole('switch', { name: 'Enable Luna' });
    const catalog = screen.getByRole('region', { name: 'Model catalog' });
    expect(
      within(catalog).queryByRole('button', { name: /^(Edit |Delete |Add model$)/ }),
    ).not.toBeInTheDocument();
    expect(
      within(catalog).queryByRole('columnheader', { name: 'Actions' }),
    ).not.toBeInTheDocument();
    expect(within(catalog).getAllByRole('switch')).toHaveLength(2);
    expect(
      within(catalog).getByText(
        'Codex and Claude models are built in. The Ollama section below lists the models installed on your Ollama server. While Ollama is on, that list is re-checked every 5 minutes; Refresh Ollama models checks now. Choose a model and effort.',
      ),
    ).toBeInTheDocument();
    expect(catalog).not.toHaveTextContent('LiteLLM');
    expect(catalog).not.toHaveTextContent('Settings guide');
    expect(
      within(catalog).getByRole('link', { name: 'Choose the default Ollama model' }),
    ).toHaveAttribute('href', '#model-defaults');
    const defaults = screen.getByLabelText('Default model');
    expect(within(defaults).getByRole('option', { name: 'Luna' })).toBeInTheDocument();
    enabled.focus();
    await user.keyboard(' ');
    await waitFor(() => expect(enabled).not.toBeChecked());
    expect(api.callsTo('PATCH', '/model-catalog/codex/gpt-6-luna')[0]?.body).toEqual({
      enabled: false,
    });
    expect(api.catalog[0]).toEqual({ ...before, enabled: false });
    await waitFor(() =>
      expect(within(defaults).queryByRole('option', { name: 'Luna' })).not.toBeInTheDocument(),
    );
    expect(within(enabled.closest('tr')!).getByRole('status')).toHaveTextContent('Luna: Disabled');
    await waitFor(() => expect(enabled).toBeEnabled());
    enabled.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(enabled).toBeChecked());
    expect(api.catalog[0]).toEqual(before);
    await waitFor(() =>
      expect(within(defaults).getByRole('option', { name: 'Luna' })).toBeInTheDocument(),
    );
    expect(within(enabled.closest('tr')!).getByRole('status')).toHaveTextContent('Luna: Enabled');
    expect(api.callsTo('PUT', '/model-catalog/codex/gpt-6-luna')).toHaveLength(0);
    expect(api.callsTo('DELETE', '/model-catalog/codex/gpt-6-luna')).toHaveLength(0);
  });

  it('offers Add, Edit and Delete only for LiteLLM rows in a mixed catalog', async () => {
    const api = seeded();
    api.catalog[1]!.source = 'litellm';
    renderApp('/settings', api);
    const user = userEvent.setup();
    const harness = (await screen.findByRole('switch', { name: 'Enable Luna' })).closest('tr')!;
    const local = screen.getByRole('switch', { name: 'Enable Sol' }).closest('tr')!;
    expect(within(harness).queryByRole('button')).not.toBeInTheDocument();
    expect(within(local).getByRole('button', { name: 'Edit gpt-6-sol' })).toBeInTheDocument();
    expect(within(local).getByRole('button', { name: 'Delete gpt-6-sol' })).toBeInTheDocument();
    expect(screen.queryByText(/Codex and Claude models are built in/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add model' }));
    const add = screen.getByRole('form', { name: 'Add model' });
    await user.type(within(add).getByLabelText('Model id'), 'local');
    await user.click(within(add).getByRole('button', { name: 'Save model' }));
    expect(
      await within(add).findByRole('group', { name: 'Settings operation failed' }),
    ).toHaveTextContent('LiteLLM is not configured. Adding local models is not available yet.');
    await user.click(within(add).getByRole('button', { name: 'Cancel' }));
    await user.click(within(local).getByRole('button', { name: 'Delete gpt-6-sol' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete gpt-6-sol' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Add model' })).not.toBeInTheDocument(),
    );
    expect(screen.getByText(/Codex and Claude models are built in/)).toBeInTheDocument();
  });

  it.each(['vanished switch', 'another control'] as const)(
    'refreshes a vanished toggle and preserves focus on %s',
    async (focus) => {
      const api = seeded();
      let finish!: () => void;
      const held = new Promise<void>((resolve) => {
        finish = resolve;
      });
      api.override('PATCH /model-catalog/:harness/:model', async () => {
        await held;
        api.catalog = api.catalog.filter((entry) => entry.model !== 'gpt-6-luna');
        return problem(404, 'MODEL_NOT_FOUND');
      });
      renderApp('/settings', api);
      const user = userEvent.setup();
      const enabled = await screen.findByRole('switch', { name: 'Enable Luna' });
      await user.click(enabled);
      const defaults = screen.getByLabelText('Default model');
      if (focus === 'another control') defaults.focus();
      await act(() => Promise.resolve(finish()));
      await waitFor(() => expect(enabled).not.toBeInTheDocument());
      const catalog = screen.getByRole('region', { name: 'Model catalog' });
      expect(
        within(catalog).getByRole('group', { name: 'Settings operation result' }),
      ).toHaveTextContent('Luna: This model is no longer in the catalog.');
      expect(catalog).not.toHaveTextContent('Refresh Settings');
      expect(api.callsTo('GET', '/model-catalog')).toHaveLength(2);
      await waitFor(() =>
        expect(
          focus === 'another control'
            ? defaults
            : screen.getByRole('heading', { name: 'Model catalog' }),
        ).toHaveFocus(),
      );
    },
  );

  it('review: focuses the heading when a row vanishes while its toggle is pending, and clears the notice on the next toggle', async () => {
    const api = seeded();
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrive!: () => void;
    const arrived = new Promise<void>((resolve) => {
      arrive = resolve;
    });
    api.override('PATCH /model-catalog/:harness/:model', async (call, [, model]) => {
      if (model !== 'gpt-6-luna') return api.builtIn(call);
      arrive();
      await held;
      return problem(404, 'MODEL_NOT_FOUND');
    });
    const { queryClient } = renderApp('/settings', api);
    const user = userEvent.setup();
    const enabled = await screen.findByRole('switch', { name: 'Enable Luna' });
    await user.click(enabled);
    await arrived;
    // Another refresh removes the row while its PATCH is held: focus falls to the page body.
    api.catalog = api.catalog.filter((entry) => entry.model !== 'gpt-6-luna');
    await act(() => queryClient.invalidateQueries({ queryKey: ['model-catalog'] }));
    await waitFor(() => expect(enabled).not.toBeInTheDocument());
    expect(document.activeElement).toBe(document.body);
    await act(() => Promise.resolve(release()));
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Model catalog' })).toHaveFocus(),
    );
    const catalog = screen.getByRole('region', { name: 'Model catalog' });
    const notice = within(catalog).getByRole('group', { name: 'Settings operation result' });
    expect(notice).toHaveTextContent('Luna: This model is no longer in the catalog.');
    await user.click(screen.getByRole('switch', { name: 'Enable Sol' }));
    await waitFor(() => expect(notice).not.toBeInTheDocument());
  });

  it('keeps the model catalog description hidden until the catalog is loaded', async () => {
    const api = seeded();
    let finish!: () => void;
    const held = new Promise<void>((resolve) => {
      finish = resolve;
    });
    api.override('GET /model-catalog', async (call) => {
      await held;
      return api.builtIn(call);
    });
    renderApp('/settings', api);
    expect(screen.queryByText(/Codex and Claude models are built in/)).not.toBeInTheDocument();
    await act(() => Promise.resolve(finish()));
    expect(await screen.findByText(/Codex and Claude models are built in/)).toBeInTheDocument();
  });

  it.each(['disabled', 'missing'] as const)(
    'shows the saved %s default truthfully until another model is chosen',
    async (state) => {
      const api = seeded();
      api.settingsValues = { defaults: { byHarness: { codex: { model: 'gpt-6-luna' } } } };
      renderApp('/settings', api);
      const user = userEvent.setup();
      const enabled = await screen.findByRole('switch', { name: 'Enable Luna' });
      const model = screen.getByLabelText('Default model');
      if (state === 'missing') {
        api.override('PATCH /model-catalog/:harness/:model', () => {
          api.catalog = api.catalog.filter((entry) => entry.model !== 'gpt-6-luna');
          return problem(404, 'MODEL_NOT_FOUND');
        });
      }
      await user.click(enabled);
      const name = state === 'disabled' ? 'Luna (disabled)' : 'gpt-6-luna (not in catalog)';
      await waitFor(() => expect(within(model).getByRole('option', { name })).toBeInTheDocument());
      expect(model).toHaveValue('gpt-6-luna');
      expect(api.settingsValues['defaults']).toEqual({
        byHarness: { codex: { model: 'gpt-6-luna' } },
      });
      expect(model).toHaveAccessibleDescription(
        state === 'disabled'
          ? 'Disabled in the model catalog. Enable it or choose another default.'
          : 'Not in the model catalog. Choose another default before publishing or running.',
      );
      if (state === 'disabled') {
        await user.click(enabled);
        await waitFor(() =>
          expect(within(model).getByRole('option', { name: 'Luna' })).toBeInTheDocument(),
        );
        expect(screen.queryByText(/in the model catalog/)).not.toBeInTheDocument();
      }
      await user.selectOptions(model, '');
      await waitFor(() => expect(api.settingsValues).not.toHaveProperty('defaults'));
      await waitFor(() => expect(model).toHaveValue(''));
      expect(screen.queryByText(/in the model catalog/)).not.toBeInTheDocument();
    },
  );

  it('saves default model and effort', async () => {
    const user = userEvent.setup();
    const api = seeded();
    api.settingsValues = { defaults: { byHarness: { codex: { model: 'gpt-6-luna' } } } };
    renderApp('/settings', api);
    const model = await screen.findByLabelText('Default model');
    await waitFor(() => expect(model).toHaveValue('gpt-6-luna'));
    expect(within(model).queryByText('Sol')).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Default effort'), 'high');
    await waitFor(() =>
      expect(api.settingsValues).toMatchObject({
        defaults: { byHarness: { codex: { model: 'gpt-6-luna', effort: 'high' } } },
      }),
    );
    await waitFor(() => expect(screen.getByLabelText('Default effort')).toHaveValue('high'));
    // Choosing the server default for model keeps the independently selected effort.
    await user.selectOptions(model, '');
    await waitFor(() =>
      expect(api.settingsValues).toMatchObject({
        defaults: { byHarness: { codex: { effort: 'high' } } },
      }),
    );
    await waitFor(() => expect(model).toHaveValue(''));
    await user.selectOptions(screen.getByLabelText('Default effort'), '');
    await waitFor(() => expect(api.settingsValues).not.toHaveProperty('defaults'));
  });

  it.each([undefined, 'none'])(
    'bounds inherited Claude default efforts without materializing a model, preserving saved %s',
    async (savedEffort) => {
      const api = seeded();
      api.catalog.push(
        {
          harness: 'claude',
          source: 'harness',
          model: 'opus',
          displayName: 'Opus',
          efforts: ['none', 'low', 'high', 'xhigh'],
          defaultEffort: 'high',
          enabled: true,
        },
        {
          harness: 'claude',
          source: 'harness',
          model: 'sonnet',
          displayName: 'Sonnet',
          efforts: ['low', 'high', 'max'],
          defaultEffort: 'high',
          enabled: true,
        },
        {
          harness: 'claude',
          source: 'harness',
          model: 'disabled',
          displayName: 'Disabled',
          efforts: ['none'],
          defaultEffort: 'none',
          enabled: false,
        },
        {
          harness: 'claude',
          source: 'harness',
          model: 'unverified',
          displayName: 'Unverified',
          efforts: ['none'],
          defaultEffort: 'none',
          enabled: true,
        },
      );
      api.preflight.push({
        harness: 'claude',
        state: 'ready',
        ok: true,
        authenticated: true,
        problems: [],
        models: [
          {
            model: 'opus',
            efforts: ['low', 'high', 'xhigh'],
          },
          {
            model: 'sonnet',
            efforts: ['low', 'high', 'max'],
          },
          {
            model: 'disabled',
            efforts: ['none'],
          },
          {
            model: 'unreported',
            efforts: ['none'],
          },
        ],
      });
      api.settingsValues = {
        defaults: {
          byHarness: {
            codex: { model: 'gpt-6-luna', effort: 'low' },
            ...(savedEffort === undefined ? {} : { claude: { effort: savedEffort } }),
          },
        },
      };
      renderApp('/settings', api);
      const model = await screen.findByLabelText('Default model (claude)');
      await waitFor(() =>
        expect(within(model).getByRole('option', { name: 'Opus' })).toBeInTheDocument(),
      );
      const effort = screen.getByLabelText('Default effort (claude)');
      expect(model).toHaveValue('');
      expect(effort).toHaveValue(savedEffort ?? '');
      const options = within(effort).getAllByRole<HTMLOptionElement>('option');
      expect(options.filter((option) => !option.disabled).map((option) => option.value)).toEqual([
        '',
        'low',
        'high',
      ]);
      if (savedEffort) expect(within(effort).getByRole('option', { name: /none/ })).toBeDisabled();
      else expect(within(effort).queryByRole('option', { name: /^none/ })).toBeNull();
      expect(
        api.calls.filter((call) => call.method === 'PUT' && call.path === '/settings'),
      ).toEqual([]);
      await userEvent.setup().selectOptions(effort, 'high');
      await waitFor(() =>
        expect(api.settingsValues).toEqual({
          defaults: {
            byHarness: {
              codex: { model: 'gpt-6-luna', effort: 'low' },
              claude: { effort: 'high' },
            },
          },
        }),
      );
      expect(model).toHaveValue('');
    },
  );

  it('keeps Claude defaults per harness and enables Fable through the catalog', async () => {
    const user = userEvent.setup();
    const api = seeded();
    api.catalog.push(
      {
        harness: 'claude',
        source: 'harness',
        model: 'claude-opus-5-5',
        displayName: 'Claude Opus 5.5',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'high',
        enabled: true,
      },
      {
        harness: 'claude',
        source: 'harness',
        model: 'claude-fable-5-1',
        displayName: 'Fable 5.1',
        efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        defaultEffort: 'high',
        enabled: false,
      },
    );
    api.preflight = [
      { harness: 'codex', state: 'ready', ok: true, authenticated: true, problems: [] },
      {
        harness: 'claude',
        state: 'ready',
        ok: true,
        version: '2.1.285',
        authenticated: true,
        authMethod: 'claude.ai',
        problems: [],
        supportedPolicies: [],
        models: [
          {
            model: 'claude-opus-5-5',
            efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
          {
            model: 'claude-fable-5-1',
            efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
          },
        ],
      },
    ];
    api.settingsValues = {
      defaults: { byHarness: { codex: { model: 'gpt-6-luna', effort: 'low' } } },
    };
    renderApp('/settings', api);

    const fableSwitch = await screen.findByRole('switch', { name: 'Enable Fable 5.1' });
    expect(fableSwitch).not.toBeChecked();
    await user.click(fableSwitch);
    await waitFor(() => expect(fableSwitch).toBeChecked());

    const model = await screen.findByLabelText('Default model (claude)');
    await user.selectOptions(model, 'claude-fable-5-1');
    await waitFor(() =>
      expect(api.settingsValues).toMatchObject({
        defaults: {
          byHarness: {
            codex: { model: 'gpt-6-luna', effort: 'low' },
            claude: { model: 'claude-fable-5-1' },
          },
        },
      }),
    );
    await user.selectOptions(screen.getByLabelText('Default effort (claude)'), 'xhigh');
    await waitFor(() =>
      expect(api.settingsValues).toMatchObject({
        defaults: {
          byHarness: {
            codex: { model: 'gpt-6-luna', effort: 'low' },
            claude: { model: 'claude-fable-5-1', effort: 'xhigh' },
          },
        },
      }),
    );
    expect(screen.getByLabelText('Default effort (claude)')).toHaveAccessibleDescription(
      /requested effort.*does not report the effective effort/i,
    );
  });

  it('keeps every harness default while a settings refresh is held between saves', async () => {
    const user = userEvent.setup();
    const api = seeded();
    api.catalog.push({
      harness: 'claude',
      source: 'harness',
      model: 'claude-opus-5-5',
      displayName: 'Claude Opus 5.5',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
      enabled: true,
    });
    api.preflight.push({
      harness: 'claude',
      state: 'ready',
      ok: true,
      version: '2.1.285',
      authenticated: true,
      authMethod: 'claude.ai',
      problems: [],
      supportedPolicies: [],
      models: [
        {
          model: 'claude-opus-5-5',
          efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
      ],
    });
    api.settingsValues = {
      defaults: { byHarness: { codex: { model: 'gpt-6-luna', effort: 'low' } } },
    };
    let reads = 0;
    let releaseRefresh!: () => void;
    let refreshStarted!: () => void;
    const held = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });
    const refreshed = new Promise<void>((resolve) => {
      refreshStarted = resolve;
    });
    api.override('GET /settings', async (call) => {
      reads += 1;
      if (reads === 2) {
        refreshStarted();
        await held;
      }
      return api.builtIn(call);
    });
    renderApp('/settings', api);

    const claudeModel = await screen.findByLabelText('Default model (claude)');
    const codexEffort = await screen.findByLabelText('Default effort');
    try {
      await user.selectOptions(claudeModel, 'claude-opus-5-5');
      await refreshed;
      await waitFor(() => expect(codexEffort).toBeDisabled());
      expect(api.callsTo('PUT', '/settings')).toHaveLength(1);
      expect(api.callsTo('PUT', '/settings')[0]!.body).toMatchObject({
        defaults: {
          byHarness: {
            codex: { model: 'gpt-6-luna', effort: 'low' },
            claude: { model: 'claude-opus-5-5' },
          },
        },
      });
    } finally {
      releaseRefresh();
    }

    await waitFor(() => expect(codexEffort).toBeEnabled());
    await user.selectOptions(codexEffort, 'high');
    await waitFor(() => expect(api.callsTo('PUT', '/settings')).toHaveLength(2));
    expect(api.callsTo('PUT', '/settings')[1]!.body).toMatchObject({
      defaults: {
        byHarness: {
          codex: { model: 'gpt-6-luna', effort: 'high' },
          claude: { model: 'claude-opus-5-5' },
        },
      },
    });
    expect(api.settingsValues['defaults']).toMatchObject({
      byHarness: {
        codex: { model: 'gpt-6-luna', effort: 'high' },
        claude: { model: 'claude-opus-5-5' },
      },
    });
  });

  it('shows adapter support separately from a failed Claude CLI preflight', async () => {
    const api = seeded();
    api.catalog.push({
      harness: 'claude',
      source: 'harness',
      model: 'claude-opus-5-5',
      displayName: 'Claude Opus 5.5',
      efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
      defaultEffort: 'high',
      enabled: true,
    });
    api.preflight.push({
      harness: 'claude',
      state: 'auth',
      ok: false,
      version: '2.1.285',
      authenticated: false,
      problems: ['Claude is not signed in. Run claude auth login, then retry preflight.'],
      models: [
        {
          model: 'claude-opus-5-5',
          efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
        },
      ],
    });
    renderApp('/settings', api);

    const preflight = await screen.findByRole('region', { name: 'Harness preflight' });
    expect(
      await within(preflight).findByText(
        'Claude is not signed in. Run claude auth login, then retry preflight.',
      ),
    ).toBeInTheDocument();
    const claudePreflight = within(preflight).getByText('claude').closest('li')!;
    expect(await within(claudePreflight).findByText('Sign-in needed')).toBeInTheDocument();
    const support = within(preflight).getByRole('list', { name: 'Claude model support' });
    expect(within(support).getByText('listed by adapter')).toBeInTheDocument();
    expect(within(support).queryByText('available')).toBeNull();

    const model = await screen.findByLabelText('Default model (claude)');
    expect(model).toHaveValue('');
    expect(within(model).queryByRole('option', { name: /claude-opus-5-5/ })).toBeNull();
    // Defaults gives one short line, not the full server problem.
    expect(model).toHaveAccessibleDescription(
      'Claude readiness: Sign-in needed. See Harness preflight below.',
    );
    expect(
      within(screen.getByRole('region', { name: 'Defaults' })).queryByText(/claude auth login/),
    ).toBeNull();
  });

  it('sets and deletes secrets without ever showing values', async () => {
    const user = userEvent.setup();
    const api = seeded();
    renderApp('/settings', api);
    // The Secrets list, not the classifier section, which shows Jev's secret reference too.
    const list = screen.getByRole('region', { name: 'Secrets' });
    expect(await within(list).findByText('jev-api-key')).toBeInTheDocument();
    // A name the API would refuse is flagged before sending.
    await user.type(screen.getByLabelText('Name'), 'bad name');
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    await user.type(screen.getByLabelText('Value'), 'x');
    expect(screen.getByRole('button', { name: 'Set secret' })).toBeDisabled();
    await user.clear(screen.getByLabelText('Value'));
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'github-token');
    const value = screen.getByLabelText('Value');
    expect(value).toHaveAttribute('type', 'password');
    await user.type(value, 's3cret');
    await user.click(screen.getByRole('button', { name: 'Set secret' }));
    expect(await screen.findByText('github-token')).toBeInTheDocument();
    expect(screen.queryByText('s3cret')).not.toBeInTheDocument();
    expect(api.callsTo('PUT', '/secrets/github-token')[0]!.body).toEqual({ value: 's3cret' });
    await user.click(screen.getByRole('button', { name: 'Delete secret jev-api-key' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete jev-api-key' }));
    await waitFor(() => expect(within(list).queryByText('jev-api-key')).not.toBeInTheDocument());
  });

  it('creates an API key, shows the token once, and revokes keys', async () => {
    const user = userEvent.setup();
    const api = seeded();
    renderApp('/settings', api);
    expect(await screen.findByText('revoked')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Label'), 'ci');
    await user.click(screen.getByRole('button', { name: 'Create key' }));
    expect(await screen.findByTestId('new-api-key')).toHaveTextContent('gg_secret_token_123');
    await user.click(screen.getByRole('button', { name: 'Revoke mcp' }));
    await user.click(screen.getByRole('button', { name: 'Confirm revoke mcp' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Revoke mcp' })).not.toBeInTheDocument(),
    );
  });

  it('shows harness preflight status and the install hint', async () => {
    renderApp('/settings', seeded());
    expect(await screen.findByText('Ready')).toBeInTheDocument();
    expect(screen.getByText('Unknown')).toBeInTheDocument();
    expect(screen.getByText('not logged in')).toBeInTheDocument();
    expect(screen.getByText(/Install app/)).toBeInTheDocument();
  });

  it('shows the Codex plugin notice beside Ready on the Codex preflight row only', async () => {
    renderApp('/settings', seeded());
    const preflight = await screen.findByRole('region', { name: 'Harness preflight' });
    const codexRow = (await within(preflight).findByText('codex', { selector: 'code' })).closest(
      'li',
    )!;
    expect(await within(codexRow).findByText('Ready')).toBeVisible();
    const [notice, ...extra] = codexNotices(document.body);
    expect(extra).toHaveLength(0);
    expect(notice).toBeVisible();
    expect(codexRow).toContainElement(notice!);
    // The other harness keeps its own badge and problem, without the Codex notice.
    const otherRow = within(preflight).getByText('other', { selector: 'code' }).closest('li')!;
    expect(within(otherRow).getByText('Unknown')).toBeVisible();
    expect(within(otherRow).getByText('not logged in')).toBeVisible();
    expect(codexNotices(otherRow)).toHaveLength(0);
  });

  it.each([
    [
      'Delete gpt-6-luna',
      'Confirm delete gpt-6-luna',
      '/model-catalog/codex/gpt-6-luna',
      'DELETE /model-catalog/:harness/:model',
      'Removing a LiteLLM model leaves its loops referencing it',
    ],
    [
      'Delete secret jev-api-key',
      'Confirm delete jev-api-key',
      '/secrets/jev-api-key',
      'DELETE /secrets/:name',
      'turns Jev decisions off',
    ],
    ['Revoke mcp', 'Confirm revoke mcp', '/api-keys/k1', 'DELETE /api-keys/:id', '401 immediately'],
  ])(
    'confirms %s, cancels without a request, and surfaces a second-delete error',
    async (label, confirmLabel, path, route, consequence) => {
      const api = seeded(route === 'DELETE /model-catalog/:harness/:model' ? 'litellm' : 'harness');
      api.override(route, () => problem(404, 'NOT_FOUND', 'The item was already removed.'));
      renderApp('/settings', api);
      const user = userEvent.setup();
      const trigger = await screen.findByRole('button', { name: label });
      await user.click(trigger);
      const dialog = screen.getByRole('alertdialog');
      expect(dialog).toHaveTextContent(consequence);
      expect(dialog).toHaveTextContent('cannot be undone');
      if (label.includes('secret')) {
        expect(dialog).toHaveTextContent('503 HOOK_NOT_READY');
        expect(dialog).toHaveTextContent('unsigned deliveries');
        expect(dialog).toHaveTextContent('secret:jev-api-key');
        expect(dialog).toHaveTextContent('SECRET_MISSING');
      }
      await user.click(screen.getByRole('button', { name: 'Keep' }));
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(api.callsTo('DELETE', path)).toHaveLength(0);
      await user.click(trigger);
      await user.click(screen.getByRole('button', { name: confirmLabel }));
      expect(await confirmationFailure(confirmLabel)).toHaveTextContent(
        'The item was already removed. (NOT_FOUND)',
      );
      expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    },
  );

  it('locks a secret deletion until the API finishes and returns focus to Secrets', async () => {
    const api = seeded();
    let finish!: () => void;
    api.override(
      'DELETE /secrets/:name',
      () =>
        new Promise<Response>((resolve) => {
          finish = () => {
            api.secretList = [];
            resolve(new Response(null, { status: 204 }));
          };
        }),
    );
    renderApp('/settings', api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete secret jev-api-key' }));
    const confirm = screen.getByRole('button', { name: 'Confirm delete jev-api-key' });
    await user.click(confirm);
    expect(confirm).toHaveTextContent('Deleting…');
    expect(confirm).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Keep' })).toBeDisabled();
    fireEvent.click(confirm);
    expect(api.callsTo('DELETE', '/secrets/jev-api-key')).toHaveLength(1);
    await act(() => Promise.resolve(finish()));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Secrets' })).toHaveFocus());
  });

  it('warns about browser access only when revoking the current key', async () => {
    useApiKeyStore.getState().save('gg_browser_key');
    const api = seeded();
    api.apiKeyList[0]!.current = true;
    renderApp('/settings', api);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Revoke mcp' }));
    expect(screen.getByText('This browser')).toBeInTheDocument();
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Revoking this key will sign this browser out and show the API key panel. Enter another valid key to continue.',
    );
    await user.click(screen.getByRole('button', { name: 'Keep' }));
  });
});

describe('Claude catalog enablement and readiness', () => {
  it.each([true, false])(
    'keeps owner enable switches usable with failed readiness and login %s',
    async (authenticated) => {
      const api = seeded();
      api.catalog.push({
        harness: 'claude',
        source: 'harness',
        model: 'claude-fable-5-1',
        displayName: 'Fable 5.1',
        efforts: ['high'],
        defaultEffort: 'high',
        enabled: true,
      });
      api.preflight.push({
        harness: 'claude',
        state: 'cli-incompatible',
        ok: false,
        version: '2.1.287',
        authenticated,
        authMethod: authenticated ? 'claude.ai' : null,
        problems: [
          'Claude CLI 2.1.287 does not list required options: --restricted. Update the Claude CLI, then retry preflight.',
        ],
        models: [{ model: 'claude-fable-5-1', efforts: ['high'] }],
      });
      renderApp('/settings', api);
      expect(
        await screen.findByText('Enabled in catalog. Claude readiness: CLI update needed.'),
      ).toBeInTheDocument();
      const toggle = await screen.findByRole('switch', { name: 'Enable Fable 5.1' });
      expect(toggle).toBeChecked();
      expect(toggle).not.toHaveAttribute('aria-disabled', 'true');
      if (authenticated) expect(screen.getByText('Signed in with Claude.ai.')).toBeInTheDocument();
      else expect(screen.queryByText('Signed in with Claude.ai.')).not.toBeInTheDocument();
      await userEvent.setup().click(toggle);
      await waitFor(() => expect(toggle).not.toBeChecked());
      expect(
        screen.getByText('Disabled in catalog. Claude readiness: CLI update needed.'),
      ).toBeInTheDocument();
    },
  );
});

describe('Codex catalog rows and readiness', () => {
  it('notes a known Codex failure on Codex rows as for Claude, but not during the first check', async () => {
    const pending = seeded();
    pending.override('GET /harness/preflight', () => new Promise<Response>(() => undefined));
    const first = renderApp('/settings', pending);
    expect(await screen.findByRole('switch', { name: 'Enable Luna' })).toBeInTheDocument();
    expect(screen.queryByText(/readiness:/)).not.toBeInTheDocument();
    first.unmount();

    const api = seeded();
    api.preflight = [
      {
        harness: 'codex',
        state: 'transport',
        ok: false,
        problems: [
          "Codex reported a connection or provider service error. Check the network connection and the provider's service status, then retry preflight.",
        ],
      },
    ];
    renderApp('/settings', api);
    const catalog = await screen.findByRole('region', { name: 'Model catalog' });
    expect(
      await within(catalog).findByText('Enabled in catalog. Codex readiness: Connection failed.'),
    ).toBeInTheDocument();
    expect(
      within(catalog).getByText('Disabled in catalog. Codex readiness: Connection failed.'),
    ).toBeInTheDocument();
  });

  it('keeps a Codex sign-in failure visible everywhere, with the plugin notice only in preflight', async () => {
    const api = seeded();
    const signIn = 'Codex sign-in is missing or invalid. Run codex login, then retry preflight.';
    api.preflight = [
      { harness: 'codex', state: 'auth', ok: false, authenticated: false, problems: [signIn] },
    ];
    renderApp('/settings', api);
    const preflight = await screen.findByRole('region', { name: 'Harness preflight' });
    const problemLine = await within(preflight).findByText(signIn);
    const codexRow = problemLine.closest('ul')!.closest('li')!;
    expect(within(codexRow).getByText('Sign-in needed')).toBeVisible();
    expect(problemLine.closest('ul')).toHaveClass('text-status-bad-fg');
    const [notice, ...extra] = codexNotices(document.body);
    expect(extra).toHaveLength(0);
    expect(codexRow).toContainElement(notice!);
    expect(problemLine.closest('ul')).not.toContainElement(notice!);
    // The short readiness lines elsewhere are unchanged and do not repeat the notice.
    const catalog = screen.getByRole('region', { name: 'Model catalog' });
    expect(
      await within(catalog).findByText('Enabled in catalog. Codex readiness: Sign-in needed.'),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Defaults' })).getByText(
        'Codex readiness: Sign-in needed. See Harness preflight below.',
      ),
    ).toBeInTheDocument();
    expect(codexNotices(catalog)).toHaveLength(0);
    expect(codexNotices(screen.getByRole('region', { name: 'Defaults' }))).toHaveLength(0);
  });
});

function renderSettingsWithNotices(api: FakeApi) {
  return renderWith(
    <>
      <NoticeAnnouncer />
      <App />
    </>,
    '/settings',
    api,
  );
}

describe('focus when Set secret disables while pending (#629, #269)', () => {
  /** A disposable fixture value, never a real credential. */
  const VALUE = 'fake-value-for-test';
  /** Settings whose PUT /secrets/:name waits for `finish`, then stores it or is refused. */
  function holdWrite(refused = false) {
    const api = seeded();
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    api.override('PUT /secrets/:name', async (call) => {
      await gate;
      return refused ? problem(403, 'FORBIDDEN', 'The write was refused.') : api.builtIn(call);
    });
    return { api, finish, gate };
  }

  it('keeps focus on Name, never the value, when Enter on a focused Set secret disables it', async () => {
    const { api, finish, gate } = holdWrite();
    renderSettingsWithNotices(api);
    const user = userEvent.setup();
    const section = await screen.findByRole('region', { name: 'Secrets' });
    await within(section).findByText('jev-api-key');
    const name = within(section).getByLabelText('Name');
    const value = within(section).getByLabelText('Value');
    const set = within(section).getByRole('button', { name: 'Set secret' });
    const announcer = () => document.querySelector('[data-notice-announcer]');
    try {
      await user.type(name, 'ci-hook');
      await user.type(value, VALUE);
      await user.tab();
      expect(set).toHaveFocus();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(set).toBeDisabled());
      expect(name).toHaveFocus();
      expect(name).toHaveValue('ci-hook');
      expect(value).toHaveValue(VALUE);
      // The pending words name neither the secret nor its value, and nothing announces them.
      expect(set).toHaveAccessibleName('Saving…');
      expect(announcer()).not.toHaveTextContent('Saving…');
      expect(announcer()).not.toHaveTextContent(VALUE);
      await waitFor(() => expect(api.callsTo('PUT', '/secrets/ci-hook')).toHaveLength(1));
      // Enter again, now from the field, sends nothing more while pending.
      await user.keyboard('{Enter}');
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      expect(api.callsTo('PUT', '/secrets/ci-hook')).toHaveLength(1);
      await act(async () => {
        finish();
        await gate;
      });
      expect(await within(section).findByText('ci-hook')).toBeInTheDocument();
      await waitFor(() => expect(name).toHaveValue(''));
      expect(name).toHaveFocus();
      expect(value).toHaveValue('');
      expect(set).toHaveAccessibleName('Set secret');
      expect(set).toBeDisabled();
      expect(api.callsTo('PUT', '/secrets/ci-hook')[0]?.body).toEqual({ value: VALUE });
    } finally {
      finish();
    }
  });

  it('leaves a move made while Set secret is pending, and shows the failure as before', async () => {
    const { api, finish, gate } = holdWrite(true);
    renderSettingsWithNotices(api);
    const user = userEvent.setup();
    const section = await screen.findByRole('region', { name: 'Secrets' });
    await within(section).findByRole('button', { name: 'Delete secret jev-api-key' });
    const form = within(section).getByRole('form', { name: 'Set secret' });
    const name = within(section).getByLabelText('Name');
    const value = within(section).getByLabelText('Value');
    const set = within(section).getByRole('button', { name: 'Set secret' });
    try {
      await user.type(name, 'ci-hook');
      await user.type(value, VALUE);
      await user.tab();
      await user.keyboard('{Enter}');
      await waitFor(() => expect(set).toBeDisabled());
      expect(name).toHaveFocus();
      // Out of the form, past the value and the disabled button: settling keeps that move.
      await user.tab();
      await user.tab();
      const moved = document.activeElement;
      expect(moved).not.toBe(document.body);
      expect(form.contains(moved)).toBe(false);
      await act(async () => {
        finish();
        await gate;
      });
      const notice = await within(section).findByRole('group', {
        name: 'Settings operation failed',
      });
      expect(notice).toHaveTextContent('The write was refused. (FORBIDDEN)');
      expect(notice).not.toHaveTextContent(VALUE);
      expect(moved).toHaveFocus();
      expect(name).toHaveValue('ci-hook');
      expect(value).toHaveValue(VALUE);
      expect(set).toBeEnabled();
      expect(set).toHaveAccessibleName('Set secret');
      expect(api.callsTo('PUT', '/secrets/ci-hook')).toHaveLength(1);
    } finally {
      finish();
    }
  });

  it('keeps the name rule, and focus in the field that pressed Enter, sending one write', async () => {
    const { api, finish, gate } = holdWrite();
    renderSettingsWithNotices(api);
    const user = userEvent.setup();
    const section = await screen.findByRole('region', { name: 'Secrets' });
    const name = within(section).getByLabelText('Name');
    const value = within(section).getByLabelText('Value');
    const set = within(section).getByRole('button', { name: 'Set secret' });
    const writes = () => api.calls.filter((call) => call.method === 'PUT');
    try {
      // A name the API would refuse still blocks Enter from the value field, its rule shown.
      await user.type(name, 'bad name');
      await user.type(value, `${VALUE}{Enter}`);
      await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      expect(name).toHaveAttribute('aria-invalid', 'true');
      expect(set).toBeDisabled();
      expect(value).toHaveFocus();
      expect(writes()).toHaveLength(0);
      // Enter from the value field submits; focus the button never held stays in that field.
      await user.clear(name);
      await user.type(name, 'ci-hook');
      await user.click(value);
      await user.keyboard('{Enter}');
      await waitFor(() => expect(set).toHaveAccessibleName('Saving…'));
      expect(set).toBeDisabled();
      expect(value).toHaveFocus();
      await act(async () => {
        finish();
        await gate;
      });
      await waitFor(() => expect(value).toHaveValue(''));
      expect(value).toHaveFocus();
      expect(writes()).toHaveLength(1);
    } finally {
      finish();
    }
  });
});

describe('Settings optional operation feedback', () => {
  it('closes an API-key creation failure without clearing its label or changing the accepted browser key', async () => {
    const api = seeded();
    useApiKeyStore.getState().save('gg_private_browser_key');
    const generation = useApiKeyStore.getState().generation;
    api.override('POST /api-keys', () => problem(403, 'FORBIDDEN', 'Cannot create keys.'));
    renderSettingsWithNotices(api);
    const user = userEvent.setup();
    const section = screen.getByRole('region', { name: 'API keys' });
    const label = within(section).getByLabelText('Label');
    await user.type(label, 'ci');
    await user.click(within(section).getByRole('button', { name: 'Create key' }));
    const notice = await within(section).findByRole('group', { name: 'Settings operation failed' });
    expect(notice).toHaveTextContent('Cannot create keys. (FORBIDDEN)');
    expect(document.querySelector('[data-notice-announcer]')).not.toHaveTextContent(
      'gg_private_browser_key',
    );
    await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
    expect(label).toHaveValue('ci');
    expect(useApiKeyStore.getState().key).toBe('gg_private_browser_key');
    expect(useApiKeyStore.getState().generation).toBe(generation);
    expect(api.callsTo('POST', '/api-keys')).toHaveLength(1);
    expect(api.callsTo('POST', '/api-keys')[0]?.body).toEqual({ label: 'ci', scopes: ['*'] });
    expect(screen.queryByTestId('new-api-key')).not.toBeInTheDocument();
    expect(document.querySelector('[data-notice-announcer]')).not.toHaveTextContent(
      'Cannot create keys.',
    );
  });

  it('keeps secret input and invalid-name recovery when a failed write is closed, and reports a new explicit attempt', async () => {
    const api = seeded();
    api.override('PUT /secrets/:name', () => problem(403, 'FORBIDDEN', 'The write was refused.'));
    const { queryClient } = renderSettingsWithNotices(api);
    const user = userEvent.setup();
    const section = await screen.findByRole('region', { name: 'Secrets' });
    const name = within(section).getByLabelText('Name');
    const value = within(section).getByLabelText('Value');
    await user.type(name, 'private-key');
    await user.type(value, 'secret-value-never-announced');
    await user.click(within(section).getByRole('button', { name: 'Set secret' }));
    const notice = await within(section).findByRole('group', { name: 'Settings operation failed' });
    expect(notice).toHaveTextContent('The write was refused. (FORBIDDEN)');
    expect(notice).not.toHaveTextContent('secret-value-never-announced');
    expect(document.querySelector('[data-notice-announcer]')).not.toHaveTextContent(
      'secret-value-never-announced',
    );
    await user.type(name, ' ');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
    expect(value).toHaveValue('secret-value-never-announced');
    expect(name).toHaveValue('private-key ');
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription(
      'A letter, then letters, digits, _ . or - (up to 128).',
    );
    expect(within(section).getByRole('button', { name: 'Set secret' })).toBeDisabled();
    expect(api.callsTo('PUT', '/secrets/private-key')).toHaveLength(1);
    expect(api.callsTo('PUT', '/secrets/private-key')[0]?.body).toEqual({
      value: 'secret-value-never-announced',
    });
    expect(api.callsTo('DELETE', '/secrets/private-key')).toHaveLength(0);
    await act(() => queryClient.invalidateQueries({ queryKey: ['secrets'] }));
    expect(
      within(section).queryByRole('group', { name: 'Settings operation failed' }),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-notice-announcer]')).not.toHaveTextContent(
      'The write was refused.',
    );
    await user.clear(name);
    await user.type(name, 'private-key');
    await user.click(within(section).getByRole('button', { name: 'Set secret' }));
    expect(
      await within(section).findByRole('group', { name: 'Settings operation failed' }),
    ).toHaveTextContent('The write was refused. (FORBIDDEN)');
    expect(api.callsTo('PUT', '/secrets/private-key')).toHaveLength(2);
    expect(value).toHaveValue('secret-value-never-announced');
  });

  it('closes a defaults failure without accepting the attempted effort or changing other defaults', async () => {
    const api = seeded();
    const saved = {
      byHarness: { codex: { model: 'gpt-6-luna', effort: 'low' }, claude: { effort: 'high' } },
    };
    api.settingsValues = { defaults: saved };
    api.override('PUT /settings', () => problem(403, 'FORBIDDEN', 'Cannot change defaults.'));
    renderSettingsWithNotices(api);
    const user = userEvent.setup();
    const effort = await screen.findByLabelText('Default effort');
    await waitFor(() => expect(effort).toHaveValue('low'));
    await user.selectOptions(effort, 'high');
    const section = screen.getByRole('region', { name: 'Defaults' });
    const notice = await within(section).findByRole('group', { name: 'Settings operation failed' });
    expect(notice).toHaveTextContent('Cannot change defaults. (FORBIDDEN)');
    await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
    expect(effort).toHaveValue('low');
    expect(api.settingsValues['defaults']).toEqual(saved);
    expect(api.callsTo('PUT', '/settings')).toHaveLength(1);
    expect(api.callsTo('PUT', '/settings')[0]?.body).toEqual({
      defaults: {
        byHarness: { codex: { model: 'gpt-6-luna', effort: 'high' }, claude: { effort: 'high' } },
      },
    });
    expect(api.callsTo('DELETE', '/settings/defaults')).toHaveLength(0);
  });

  it('keeps a vanished-row event closed through list removal and remount, with one shared announcement per attempt', async () => {
    const api = seeded();
    const originalRows = [...api.catalog];
    api.override('PATCH /model-catalog/:harness/:model', () => problem(404, 'MODEL_NOT_FOUND'));
    const { queryClient } = renderSettingsWithNotices(api);
    const user = userEvent.setup();
    const toggle = await screen.findByRole('switch', { name: 'Enable Luna' });
    await user.click(toggle);
    const section = screen.getByRole('region', { name: 'Model catalog' });
    const notice = await within(section).findByRole('group', { name: 'Settings operation result' });
    const words = 'Luna: This model is no longer in the catalog.';
    expect(notice).toHaveTextContent(words);
    await waitFor(() => expect(toggle).toHaveAttribute('aria-busy', 'false'));
    const announcements = () =>
      [...document.querySelectorAll('[data-notice-channel] p')].filter(
        (node) => node.textContent === words,
      );
    await waitFor(() => expect(announcements()).toHaveLength(1));
    const spoken = announcements()[0];
    await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
    const reads = api.callsTo('GET', '/model-catalog').length;
    expect(announcements()).toHaveLength(0);
    expect(api.callsTo('PATCH', '/model-catalog/codex/gpt-6-luna')).toHaveLength(1);
    // The section owns the attempt while the table loses and later regains the same row.
    api.catalog = [];
    await act(() => queryClient.invalidateQueries({ queryKey: ['model-catalog'] }));
    await waitFor(() =>
      expect(screen.queryByRole('switch', { name: 'Enable Luna' })).not.toBeInTheDocument(),
    );
    api.catalog = originalRows;
    await act(() => queryClient.invalidateQueries({ queryKey: ['model-catalog'] }));
    const remounted = await screen.findByRole('switch', { name: 'Enable Luna' });
    expect(
      within(section).queryByRole('group', { name: 'Settings operation result' }),
    ).not.toBeInTheDocument();
    expect(announcements()).toHaveLength(0);
    expect(api.callsTo('GET', '/model-catalog')).toHaveLength(reads + 2);
    await user.click(remounted);
    expect(
      await within(section).findByRole('group', { name: 'Settings operation result' }),
    ).toHaveTextContent(words);
    await waitFor(() => expect(announcements()).toHaveLength(1));
    expect(announcements()[0]).not.toBe(spoken);
    expect(api.callsTo('PATCH', '/model-catalog/codex/gpt-6-luna')).toHaveLength(2);
  });

  it('closes an Ollama refresh report without losing configured connection or discovery facts', async () => {
    const api = seeded();
    api.ollamaConnection = {
      connection: { enabled: true, baseUrl: 'http://127.0.0.1:11434', revision: 1 },
      discovery: { state: 'ready', lastSuccessAt: TS },
    };
    api.override('POST /model-catalog/refresh', () =>
      Response.json(api.ollamaConnection.discovery),
    );
    const { queryClient } = renderSettingsWithNotices(api);
    const user = userEvent.setup();
    const refresh = await screen.findByRole('button', { name: 'Refresh Ollama models' });
    await waitFor(() => expect(refresh).toHaveAttribute('aria-disabled', 'false'));
    await user.click(refresh);
    const section = screen.getByRole('region', { name: 'Ollama' });
    const notice = await within(section).findByRole('group', { name: 'Settings operation result' });
    expect(notice).toHaveAttribute('data-notice', 'report');
    expect(notice).toHaveTextContent('Ollama models refreshed.');
    await waitFor(() => expect(refresh).toHaveAttribute('aria-busy', 'false'));
    const writes = api.calls.filter((call) => call.method !== 'GET').length;
    await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
    expect(document.getElementById('ollama-status')).toHaveTextContent(
      'On · http://127.0.0.1:11434 · Models refreshed',
    );
    expect(api.ollamaConnection.connection).toEqual({
      enabled: true,
      baseUrl: 'http://127.0.0.1:11434',
      revision: 1,
    });
    expect(api.calls.filter((call) => call.method !== 'GET')).toHaveLength(writes);
    await act(() => queryClient.invalidateQueries({ queryKey: ['ollama-connection'] }));
    expect(
      within(section).queryByRole('group', { name: 'Settings operation result' }),
    ).not.toBeInTheDocument();
    expect(document.querySelector('[data-notice-announcer]')).not.toHaveTextContent(
      'Ollama models refreshed.',
    );
    expect(api.callsTo('POST', '/model-catalog/refresh')).toHaveLength(1);
  });
});
