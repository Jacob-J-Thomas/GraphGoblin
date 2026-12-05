import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useApi } from '../api/context.js';
import { mockChatClient, turn } from '../chat/__fixtures__/chat.js';
import { FONT_STORAGE_KEY } from '../lib/font.js';
import { subscribeTheme, SYSTEM_LIGHT_QUERY, THEME_STORAGE_KEY } from '../lib/theme.js';
import { setNavigator } from '../pwa/__fixtures__/update.js';
import { getChatUpdateLocked, setChatUpdateGuardExpected } from '../pwa/chat-update-lock.js';
import { bootstrap, createQueryClient } from './bootstrap.js';

const registerPwa = vi.hoisted(() => vi.fn());
vi.mock('../pwa/register.js', () => ({ registerPwa }));
const chat = vi.hoisted(() => ({
  client: undefined as ReturnType<typeof mockChatClient> | undefined,
}));
vi.mock('./useOwnerChatClient.js', () => ({ useOwnerChatClient: () => chat.client }));

const nativeRestorers: (() => void)[] = [];
afterEach(() => {
  for (const restore of nativeRestorers.splice(0)) restore();
  setChatUpdateGuardExpected(true);
  chat.client = undefined;
});

function supportedBrowser(controller: object | null = null) {
  nativeRestorers.push(setNavigator('locks', {}));
  nativeRestorers.push(setNavigator('serviceWorker', { controller }));
}

describe('bootstrap', () => {
  it('mounts the app and registers the service worker unless disabled', async () => {
    window.history.pushState({}, '', '/app/nowhere');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    const container = document.createElement('div');
    document.body.appendChild(container);
    const dispose = vi.fn();
    registerPwa.mockReturnValueOnce({ dispose });
    let root!: Root;
    act(() => {
      root = bootstrap(container, { baseUrl: 'http://graphgoblin.test' });
    });
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    expect(registerPwa).toHaveBeenCalledTimes(1);
    act(() => root.unmount());
    expect(dispose).toHaveBeenCalledTimes(1);

    const second = bootstrap(container, { registerServiceWorker: false, basename: '/app' });
    expect(registerPwa).toHaveBeenCalledTimes(1);
    act(() => second.unmount());
    container.remove();
    fetchSpy.mockRestore();
    window.history.pushState({}, '', '/');
  });

  it('mounts the one shared notice announcer beside the app (#626)', async () => {
    window.history.pushState({}, '', '/app/nowhere');
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    const container = document.createElement('div');
    document.body.appendChild(container);
    let root!: Root;
    act(() => {
      root = bootstrap(container, { registerServiceWorker: false });
    });
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument();
    const announcers = container.querySelectorAll('[data-notice-announcer]');
    expect(announcers).toHaveLength(1);
    expect(announcers[0]?.querySelectorAll('[aria-live="polite"]')).toHaveLength(1);
    expect(announcers[0]?.querySelectorAll('[aria-live="assertive"]')).toHaveLength(1);
    act(() => root.unmount());
    expect(container.querySelector('[data-notice-announcer]')).toBeNull();
    container.remove();
    fetchSpy.mockRestore();
    window.history.pushState({}, '', '/');
  });

  it('applies the stored theme if the boot script did not, and follows other tabs', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    document.documentElement.dataset['theme'] = 'dark';
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    const container = document.createElement('div');
    document.body.appendChild(container);
    let root!: Root;
    act(() => {
      root = bootstrap(container, { registerServiceWorker: false });
    });
    expect(document.documentElement.dataset['theme']).toBe('light');
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY }));
    expect(document.documentElement.dataset['theme']).toBe('dark');
    act(() => root.unmount());
    container.remove();
    fetchSpy.mockRestore();
  });

  it('shows a stored System preference and follows the operating system only while mounted', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    const listeners = new Set<() => void>();
    const ignore = () => undefined;
    const os = {
      media: SYSTEM_LIGHT_QUERY,
      matches: true,
      addEventListener: (_type: string, listener: () => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_type: string, listener: () => void) => {
        listeners.delete(listener);
      },
    };
    vi.stubGlobal('matchMedia', (media: string) =>
      media === SYSTEM_LIGHT_QUERY
        ? os
        : {
            media,
            matches: false,
            addEventListener: ignore,
            removeEventListener: ignore,
            addListener: ignore,
            removeListener: ignore,
          },
    );
    const root = document.documentElement;
    root.dataset['theme'] = 'dark';
    localStorage.setItem(THEME_STORAGE_KEY, 'system');
    const container = document.createElement('div');
    document.body.appendChild(container);
    let app!: Root;
    act(() => {
      app = bootstrap(container, { registerServiceWorker: false });
    });
    expect(root.dataset['theme']).toBe('light');
    expect(root.dataset['themePreference']).toBe('system');
    os.matches = false;
    act(() => listeners.forEach((listener) => listener()));
    expect(root.dataset['theme']).toBe('dark');
    act(() => app.unmount());
    expect(listeners.size).toBe(0);
    vi.unstubAllGlobals();
    delete root.dataset['themePreference'];
    container.remove();
    fetchSpy.mockRestore();
  });

  it('follows other tabs only while mounted: mounting again leaves exactly one listener', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    const notified = vi.fn();
    const unsubscribe = subscribeTheme(notified);
    const otherTab = () =>
      window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY }));
    const container = document.createElement('div');
    document.body.appendChild(container);

    let first!: Root;
    act(() => {
      first = bootstrap(container, { registerServiceWorker: false });
    });
    otherTab();
    expect(notified).toHaveBeenCalledTimes(1);
    act(() => first.unmount());
    otherTab();
    expect(notified).toHaveBeenCalledTimes(1);

    let second!: Root;
    act(() => {
      second = bootstrap(container, { registerServiceWorker: false });
    });
    notified.mockClear();
    otherTab();
    expect(notified).toHaveBeenCalledTimes(1);
    act(() => second.unmount());

    unsubscribe();
    container.remove();
    fetchSpy.mockRestore();
  });

  it('applies the stored font if the boot script did not, leaves a shown one, and follows other tabs', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    localStorage.setItem(FONT_STORAGE_KEY, 'opendyslexic');
    const container = document.createElement('div');
    document.body.appendChild(container);
    let root!: Root;
    act(() => {
      root = bootstrap(container, { registerServiceWorker: false });
    });
    expect(document.documentElement.dataset['font']).toBe('opendyslexic');
    localStorage.setItem(FONT_STORAGE_KEY, 'inter');
    window.dispatchEvent(new StorageEvent('storage', { key: FONT_STORAGE_KEY }));
    expect(document.documentElement.dataset['font']).toBe('inter');
    act(() => root.unmount());

    // Nothing stored and nothing shown: Geist, with no attribute added.
    localStorage.clear();
    delete document.documentElement.dataset['font'];
    act(() => {
      root = bootstrap(container, { registerServiceWorker: false });
    });
    expect(document.documentElement.hasAttribute('data-font')).toBe(false);
    act(() => root.unmount());
    container.remove();
    fetchSpy.mockRestore();
  });

  it('configures queries with one retry', () => {
    expect(createQueryClient().getDefaultOptions().queries?.retry).toBe(1);
  });

  it('requires an ApiProvider for useApi', () => {
    function Probe() {
      useApi();
      return null;
    }
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => render(<Probe />)).toThrow('useApi must be used inside <ApiProvider>');
    error.mockRestore();
  });

  it.each([false, true])(
    'sends in development only when no worker controls the page (controlled=%s)',
    async (controlled) => {
      supportedBrowser(controlled ? {} : null);
      chat.client = mockChatClient();
      window.history.pushState({}, '', '/app/chat');
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
      const container = document.createElement('div');
      document.body.appendChild(container);
      let root!: Root;
      act(() => {
        root = bootstrap(container, { registerServiceWorker: false });
        // This is checked before React renders or runs a registration effect.
        expect(getChatUpdateLocked()).toBe(controlled);
      });
      try {
        await waitFor(() => expect(chat.client?.session).toHaveBeenCalled());
        fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
          target: { value: 'Hello from development' },
        });
        fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
        if (controlled) {
          const updating = 'The app is updating. Try sending again in a moment.';
          // The send is refused in the composer's own named error notice, in exactly these words.
          // The shared announcer holds the same words for assistive technology (below), so the
          // notice is found by its name rather than by its text alone (#626).
          const notice = await screen.findByRole('group', { name: 'Voice needs attention' });
          expect(notice).toHaveAttribute('data-notice', 'error');
          expect(notice).toBeVisible();
          expect(within(notice).getByText(updating)).toBeVisible();
          expect(chat.client.send).not.toHaveBeenCalled();
          // Its words reach assistive technology once, through the one announcer bootstrap
          // mounts, on the assertive channel that carries an error notice's words.
          const announcers = container.querySelectorAll<HTMLElement>('[data-notice-announcer]');
          expect(announcers).toHaveLength(1);
          const channel = (politeness: 'polite' | 'assertive') =>
            announcers[0]?.querySelector<HTMLElement>(`[data-notice-channel="${politeness}"]`);
          const assertive = channel('assertive');
          const polite = channel('polite');
          if (!assertive || !polite) throw new Error('The shared announcer has no channels.');
          await waitFor(() => {
            expect(assertive).toHaveAttribute('aria-live', 'assertive');
            expect(within(assertive).getByText(updating)).toBeInTheDocument();
          });
          expect(within(polite).queryByText(updating)).toBeNull();
        } else {
          expect(await screen.findByText(turn.response!.reply)).toBeVisible();
          expect(chat.client.send).toHaveBeenCalledExactlyOnceWith(
            expect.any(String),
            expect.objectContaining({ input: { kind: 'text', text: 'Hello from development' } }),
          );
        }
        expect(registerPwa).not.toHaveBeenCalled();
      } finally {
        act(() => root.unmount());
        container.remove();
        window.history.pushState({}, '', '/');
      }
    },
  );

  it.each([undefined, true])(
    'restores the production startup gate before a later render (registration=%s)',
    (registerServiceWorker) => {
      supportedBrowser();
      window.history.pushState({}, '', '/app/nowhere');
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
      const container = document.createElement('div');
      document.body.appendChild(container);
      let root!: Root;
      act(() => {
        root = bootstrap(container, { registerServiceWorker: false });
        expect(getChatUpdateLocked()).toBe(false);
      });
      act(() => root.unmount());
      registerPwa.mockReturnValueOnce({ dispose: vi.fn() });
      act(() => {
        root = bootstrap(
          container,
          registerServiceWorker === undefined ? {} : { registerServiceWorker },
        );
        expect(getChatUpdateLocked()).toBe(true);
      });
      expect(registerPwa).toHaveBeenCalledOnce();
      act(() => root.unmount());
      expect(getChatUpdateLocked()).toBe(true);
      container.remove();
      window.history.pushState({}, '', '/');
    },
  );
});
