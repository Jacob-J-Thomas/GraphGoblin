import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applyTheme,
  applyThemePreference,
  currentTheme,
  currentThemePreference,
  DEFAULT_THEME,
  DEFAULT_THEME_PREFERENCE,
  followSystemTheme,
  isTheme,
  isThemePreference,
  readStoredTheme,
  readStoredThemePreference,
  resolveTheme,
  setTheme,
  setThemePreference,
  showStoredTheme,
  subscribeTheme,
  syncThemeAcrossTabs,
  SYSTEM_LIGHT_QUERY,
  systemTheme,
  type Theme,
  THEME_PREFERENCES,
  THEME_STORAGE_KEY,
  themeBootScript,
  useTheme,
  useThemePreference,
  writeStoredTheme,
} from './theme.js';

/** The theme-color meta tag the build adds, with each theme's colour (any strings do). */
function addThemeColorMeta(): HTMLMetaElement {
  const meta = document.createElement('meta');
  meta.name = 'theme-color';
  meta.content = 'dark-chrome';
  meta.dataset['dark'] = 'dark-chrome';
  meta.dataset['light'] = 'light-chrome';
  document.head.append(meta);
  return meta;
}

/** Make every localStorage access throw, as blocked site data or a hostile accessor would. */
function blockStorage() {
  return vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError');
  });
}

/**
 * The operating system's scheme as matchMedia(SYSTEM_LIGHT_QUERY) reports it; `change` flips it and
 * tells the listeners, as the OS would. Any other query does not match.
 */
function fakeSystemTheme(scheme: Theme) {
  const listeners = new Set<() => void>();
  const system = {
    media: SYSTEM_LIGHT_QUERY,
    matches: scheme === 'light',
    addEventListener: (_type: string, listener: () => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: string, listener: () => void) => {
      listeners.delete(listener);
    },
  };
  const ignore = () => undefined;
  vi.stubGlobal('matchMedia', (media: string) =>
    media === SYSTEM_LIGHT_QUERY
      ? system
      : { media, matches: false, addEventListener: ignore, removeEventListener: ignore },
  );
  return {
    listeners,
    change(next: Theme) {
      system.matches = next === 'light';
      for (const listener of [...listeners]) listener();
    },
  };
}

beforeEach(() => {
  document.documentElement.dataset['theme'] = 'dark';
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.head.querySelectorAll('meta[name="theme-color"]').forEach((meta) => meta.remove());
  delete document.documentElement.dataset['theme'];
  delete document.documentElement.dataset['themePreference'];
});

describe('theme storage', () => {
  it('defaults to dark when nothing is stored, whatever the operating system prefers', () => {
    fakeSystemTheme('light');
    expect(DEFAULT_THEME).toBe('dark');
    expect(DEFAULT_THEME_PREFERENCE).toBe('dark');
    expect(readStoredThemePreference()).toBe('dark');
    expect(readStoredTheme()).toBe('dark');
  });

  it('reads a stored preference and ignores values it does not know, leaving them stored', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    expect(readStoredThemePreference()).toBe('light');
    expect(readStoredTheme()).toBe('light');
    for (const value of ['purple', '', 'LIGHT', 'System', 'auto']) {
      localStorage.setItem(THEME_STORAGE_KEY, value);
      expect(readStoredThemePreference()).toBe('dark');
      expect(readStoredTheme()).toBe('dark');
      expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe(value);
    }
    expect(THEME_PREFERENCES).toEqual(['system', 'dark', 'light']);
    expect(isTheme('dark')).toBe(true);
    expect(isTheme('system')).toBe(false);
    expect(isTheme(undefined)).toBe(false);
    expect(isThemePreference('system')).toBe(true);
    expect(isThemePreference('light')).toBe(true);
    expect(isThemePreference('sepia')).toBe(false);
  });

  it('reads a stored System preference and shows the palette the operating system prefers', () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'system');
    const os = fakeSystemTheme('light');
    expect(readStoredThemePreference()).toBe('system');
    expect(readStoredTheme()).toBe('light');
    os.change('dark');
    expect(readStoredTheme()).toBe('dark');
  });

  it('falls back to dark and keeps working when storage throws', () => {
    const blocked = blockStorage();
    expect(readStoredTheme()).toBe('dark');
    expect(writeStoredTheme('light')).toBe(false);
    expect(() => setTheme('light')).not.toThrow();
    expect(document.documentElement.dataset['theme']).toBe('light');
    blocked.mockRestore();
    const getItem = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(readStoredTheme()).toBe('dark');
    getItem.mockRestore();
  });

  it('writes the chosen preference, System included, under one key', () => {
    expect(writeStoredTheme('light')).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(writeStoredTheme('system')).toBe(true);
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
  });

  it('keeps a choice made on a page whose storage throws, System included, until reload', () => {
    const os = fakeSystemTheme('light');
    const stop = followSystemTheme();
    const blocked = blockStorage();
    setThemePreference('system');
    expect(currentThemePreference()).toBe('system');
    expect(currentTheme()).toBe('light');
    os.change('dark');
    expect(currentTheme()).toBe('dark');
    expect(readStoredThemePreference()).toBe('dark');
    stop();
    blocked.mockRestore();
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBeNull();
  });
});

describe('applying a theme', () => {
  it('sets data-theme and the theme-color meta from its per-theme colours', () => {
    const meta = addThemeColorMeta();
    applyTheme('light');
    expect(document.documentElement.dataset['theme']).toBe('light');
    expect(meta.content).toBe('light-chrome');
    applyTheme('dark');
    expect(meta.content).toBe('dark-chrome');
  });

  it('leaves a meta tag without per-theme colours alone, and works with none at all', () => {
    expect(() => applyTheme('light')).not.toThrow();
    const meta = document.createElement('meta');
    meta.name = 'theme-color';
    meta.content = 'fixed';
    document.head.append(meta);
    applyTheme('light');
    expect(meta.content).toBe('fixed');
  });

  it('reports the shown theme, and the default for anything else', () => {
    document.documentElement.dataset['theme'] = 'light';
    expect(currentTheme()).toBe('light');
    document.documentElement.dataset['theme'] = 'sepia';
    expect(currentTheme()).toBe('dark');
  });

  it('shows a preference: data-theme-preference, and the palette it resolves to', () => {
    const meta = addThemeColorMeta();
    const os = fakeSystemTheme('light');
    applyThemePreference('system');
    expect(document.documentElement.dataset['themePreference']).toBe('system');
    expect(currentThemePreference()).toBe('system');
    expect(currentTheme()).toBe('light');
    expect(meta.content).toBe('light-chrome');
    os.change('dark');
    applyThemePreference('system');
    expect(currentTheme()).toBe('dark');
    expect(meta.content).toBe('dark-chrome');
    applyThemePreference('light');
    expect(currentThemePreference()).toBe('light');
    expect(currentTheme()).toBe('light');
  });

  it('reports the shown palette as the preference when none, or an unknown one, is shown', () => {
    expect(currentThemePreference()).toBe('dark');
    document.documentElement.dataset['theme'] = 'light';
    expect(currentThemePreference()).toBe('light');
    document.documentElement.dataset['themePreference'] = 'sepia';
    expect(currentThemePreference()).toBe('light');
    document.documentElement.dataset['themePreference'] = 'system';
    expect(currentThemePreference()).toBe('system');
  });

  it('resolves System to Light only while the operating system prefers it', () => {
    expect(resolveTheme('dark')).toBe('dark');
    expect(resolveTheme('light')).toBe('light');
    const os = fakeSystemTheme('light');
    expect(systemTheme()).toBe('light');
    expect(resolveTheme('system')).toBe('light');
    expect(resolveTheme('dark')).toBe('dark');
    os.change('dark');
    expect(resolveTheme('system')).toBe('dark');
    expect(resolveTheme('light')).toBe('light');
  });

  it('resolves System to Dark, and follows nothing, when matchMedia is missing or throws', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(resolveTheme('system')).toBe('dark');
    expect(() => followSystemTheme()()).not.toThrow();
    vi.stubGlobal('matchMedia', () => {
      throw new Error('no media queries');
    });
    expect(systemTheme()).toBe('dark');
    applyThemePreference('system');
    expect(currentThemePreference()).toBe('system');
    expect(currentTheme()).toBe('dark');
    expect(() => followSystemTheme()()).not.toThrow();
  });

  it('setThemePreference shows, stores, and announces System; setTheme an explicit palette', () => {
    fakeSystemTheme('light');
    const listener = vi.fn();
    const unsubscribe = subscribeTheme(listener);
    setThemePreference('system');
    expect(currentThemePreference()).toBe('system');
    expect(currentTheme()).toBe('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
    expect(listener).toHaveBeenCalledTimes(1);
    setTheme('dark');
    expect(currentThemePreference()).toBe('dark');
    expect(currentTheme()).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
  });

  it('shows the stored preference at start-up only where the page does not already show it', () => {
    const os = fakeSystemTheme('light');
    const observer = new MutationObserver(() => undefined);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    showStoredTheme();
    expect(observer.takeRecords()).toHaveLength(0);
    localStorage.setItem(THEME_STORAGE_KEY, 'system');
    showStoredTheme();
    expect(currentThemePreference()).toBe('system');
    expect(currentTheme()).toBe('light');
    expect(observer.takeRecords()).toHaveLength(1);
    showStoredTheme();
    expect(observer.takeRecords()).toHaveLength(0);
    os.change('dark');
    showStoredTheme();
    expect(currentTheme()).toBe('dark');
    observer.disconnect();
  });

  it('setTheme shows, stores, and announces the choice', () => {
    const listener = vi.fn();
    const unsubscribe = subscribeTheme(listener);
    setTheme('light');
    expect(currentTheme()).toBe('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    setTheme('dark');
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

describe('other tabs', () => {
  it('follows a theme chosen elsewhere, and storage cleared elsewhere, but not other keys', () => {
    const meta = addThemeColorMeta();
    const listener = vi.fn();
    const unsubscribe = subscribeTheme(listener);
    const stop = syncThemeAcrossTabs();
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY }));
    expect(currentTheme()).toBe('light');
    expect(meta.content).toBe('light-chrome');
    expect(listener).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new StorageEvent('storage', { key: 'graphgoblin-api-key' }));
    expect(listener).toHaveBeenCalledTimes(1);
    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(currentTheme()).toBe('dark');
    expect(listener).toHaveBeenCalledTimes(2);
    stop();
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    window.dispatchEvent(new StorageEvent('storage', { key: THEME_STORAGE_KEY }));
    expect(currentTheme()).toBe('dark');
    unsubscribe();
  });
});

describe('System', () => {
  it('follows System chosen in another tab from the operating system, and storage cleared to Dark', () => {
    fakeSystemTheme('light');
    const listener = vi.fn();
    const unsubscribe = subscribeTheme(listener);
    const stop = syncThemeAcrossTabs();
    const otherTab = (key: string | null) =>
      window.dispatchEvent(new StorageEvent('storage', { key }));
    localStorage.setItem(THEME_STORAGE_KEY, 'system');
    otherTab(THEME_STORAGE_KEY);
    expect(currentThemePreference()).toBe('system');
    expect(currentTheme()).toBe('light');
    localStorage.removeItem(THEME_STORAGE_KEY);
    otherTab(THEME_STORAGE_KEY);
    expect(currentThemePreference()).toBe('dark');
    expect(currentTheme()).toBe('dark');
    localStorage.setItem(THEME_STORAGE_KEY, 'system');
    otherTab(THEME_STORAGE_KEY);
    localStorage.clear();
    otherTab(null);
    expect(currentThemePreference()).toBe('dark');
    expect(currentTheme()).toBe('dark');
    expect(listener).toHaveBeenCalledTimes(4);
    stop();
    unsubscribe();
  });

  it('moves the palette with the operating system only while System is chosen, until cleanup', () => {
    const meta = addThemeColorMeta();
    const os = fakeSystemTheme('dark');
    const listener = vi.fn();
    const unsubscribe = subscribeTheme(listener);
    const stop = followSystemTheme();
    expect(os.listeners.size).toBe(1);
    os.change('light');
    expect(currentTheme()).toBe('dark');
    expect(listener).not.toHaveBeenCalled();

    setThemePreference('system');
    expect(currentTheme()).toBe('light');
    expect(meta.content).toBe('light-chrome');
    listener.mockClear();
    os.change('dark');
    expect(currentThemePreference()).toBe('system');
    expect(currentTheme()).toBe('dark');
    expect(meta.content).toBe('dark-chrome');
    expect(listener).toHaveBeenCalledTimes(1);

    setTheme('light');
    os.change('light');
    os.change('dark');
    expect(currentTheme()).toBe('light');
    setTheme('dark');
    os.change('light');
    expect(currentTheme()).toBe('dark');

    stop();
    expect(os.listeners.size).toBe(0);
    setThemePreference('system');
    expect(currentTheme()).toBe('light');
    os.change('dark');
    expect(currentTheme()).toBe('light');
    unsubscribe();
  });

  it('catches an operating-system change made before it started listening', () => {
    const os = fakeSystemTheme('light');
    applyThemePreference('system');
    os.change('dark');
    expect(currentTheme()).toBe('light');
    const stop = followSystemTheme();
    expect(currentTheme()).toBe('dark');
    stop();
  });
});

describe('useTheme', () => {
  it('returns the shown theme and re-renders when it changes', () => {
    const { result } = renderHook(() => useTheme());
    expect(result.current[0]).toBe('dark');
    act(() => result.current[1]('light'));
    expect(result.current[0]).toBe('light');
    expect(document.documentElement.dataset['theme']).toBe('light');
  });
});

describe('useThemePreference', () => {
  it('returns the chosen preference apart from the palette, and re-renders when either changes', () => {
    const os = fakeSystemTheme('light');
    const stop = followSystemTheme();
    const { result } = renderHook(() => ({ preference: useThemePreference(), theme: useTheme() }));
    expect(result.current.preference[0]).toBe('dark');
    act(() => result.current.preference[1]('system'));
    expect(result.current.preference[0]).toBe('system');
    expect(result.current.theme[0]).toBe('light');
    act(() => os.change('dark'));
    expect(result.current.preference[0]).toBe('system');
    expect(result.current.theme[0]).toBe('dark');
    stop();
  });
});

describe('boot script', () => {
  // The boot script is generated text that index.html runs inline; running it is the test.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const boot = () => new Function(themeBootScript()) as () => void;

  it('shows the stored theme and its chrome colour before the app loads', () => {
    const meta = addThemeColorMeta();
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    boot()();
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    expect(meta.content).toBe('light-chrome');
  });

  it('keeps the static dark default for missing or unknown values and without a meta tag', () => {
    const root = document.documentElement;
    boot()();
    expect(root.getAttribute('data-theme')).toBe('dark');
    expect(root.hasAttribute('data-theme-preference')).toBe(false);
    localStorage.setItem(THEME_STORAGE_KEY, 'sepia');
    boot()();
    expect(root.getAttribute('data-theme')).toBe('dark');
    expect(root.hasAttribute('data-theme-preference')).toBe(false);
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    boot()();
    expect(root.getAttribute('data-theme')).toBe('light');
    expect(root.getAttribute('data-theme-preference')).toBe('light');
  });

  it('shows System as the operating system prefers, with its chrome colour, before the app loads', () => {
    const meta = addThemeColorMeta();
    const os = fakeSystemTheme('light');
    const root = document.documentElement;
    localStorage.setItem(THEME_STORAGE_KEY, 'system');
    boot()();
    expect(root.getAttribute('data-theme')).toBe('light');
    expect(root.getAttribute('data-theme-preference')).toBe('system');
    expect(meta.content).toBe('light-chrome');
    expect(currentThemePreference()).toBe('system');
    os.change('dark');
    boot()();
    expect(root.getAttribute('data-theme')).toBe('dark');
    expect(meta.content).toBe('dark-chrome');
  });

  it('shows System as Dark where matchMedia is missing or throws', () => {
    const root = document.documentElement;
    localStorage.setItem(THEME_STORAGE_KEY, 'system');
    const unavailable = [
      undefined,
      () => {
        throw new Error('no media queries');
      },
    ];
    for (const stub of unavailable) {
      vi.stubGlobal('matchMedia', stub);
      root.setAttribute('data-theme', 'light');
      boot()();
      expect(root.getAttribute('data-theme')).toBe('dark');
      expect(root.getAttribute('data-theme-preference')).toBe('system');
    }
  });

  it('tolerates storage that throws', () => {
    const blocked = blockStorage();
    expect(() => boot()()).not.toThrow();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    blocked.mockRestore();
    expect(themeBootScript()).toContain(JSON.stringify(THEME_STORAGE_KEY));
  });
});
