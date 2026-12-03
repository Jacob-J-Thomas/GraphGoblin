/**
 * The colour theme (#11; System, #211). The user chooses a preference, System, Dark or Light, and
 * the page shows one of two palettes, Dark or Light. Dark is the default: with nothing chosen the
 * page is Dark whatever the operating system prefers. System shows Light while the operating system
 * prefers it (SYSTEM_LIGHT_QUERY) and Dark otherwise, including where matchMedia is missing or
 * throws.
 *
 * The preference is kept in this browser's localStorage under THEME_STORAGE_KEY as its name
 * (system, dark or light). Any value this build does not know, an empty store, or storage that
 * cannot be read (private mode, blocked site data, a throwing accessor) means Dark; when storage
 * refuses a write, the choice still applies to this page until it is reloaded.
 *
 * Two attributes on <html> are the source of truth on the page: data-theme, the palette the styles
 * use, and data-theme-preference, the choice Settings shows (absent, it reads as the palette). The
 * boot script in index.html sets both from storage before first paint (see themeBootScript),
 * setThemePreference changes them, the storage event keeps other tabs in step, and while System is
 * chosen a change of the operating system's scheme changes the palette. The theme-color meta tag
 * follows the palette, using the per-theme colours the build reads from tokens.css (data-dark and
 * data-light).
 */
import { useEffect, useSyncExternalStore } from 'react';

/** A palette: what the page shows (the token tiers in tokens.css). */
export type Theme = 'dark' | 'light';

export const THEMES: readonly Theme[] = ['dark', 'light'];

export const DEFAULT_THEME: Theme = 'dark';

/** A choice in Settings: a palette, or System to follow the operating system. */
export type ThemePreference = 'system' | Theme;

/** The choices, in the order Settings offers them. */
export const THEME_PREFERENCES: readonly ThemePreference[] = ['system', 'dark', 'light'];

/** Nothing chosen means Dark, whatever the operating system prefers. */
export const DEFAULT_THEME_PREFERENCE: ThemePreference = DEFAULT_THEME;

export const THEME_STORAGE_KEY = 'graphgoblin-theme';

/** What System follows: Light while this matches, Dark otherwise. */
export const SYSTEM_LIGHT_QUERY = '(prefers-color-scheme: light)';

export function isTheme(value: unknown): value is Theme {
  return THEMES.includes(value as Theme);
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return THEME_PREFERENCES.includes(value as ThemePreference);
}

/** The operating system's scheme query, or null where matchMedia is missing or throws. */
function systemQuery(target: Window): MediaQueryList | null {
  try {
    return target.matchMedia(SYSTEM_LIGHT_QUERY);
  } catch {
    return null;
  }
}

/** The palette the operating system prefers: Light only when it says so. */
export function systemTheme(target: Window = window): Theme {
  return systemQuery(target)?.matches ? 'light' : 'dark';
}

/** The palette a preference shows: Dark or Light as chosen, or for System the operating system's. */
export function resolveTheme(preference: ThemePreference, target: Window = window): Theme {
  return preference === 'system' ? systemTheme(target) : preference;
}

/** The stored preference, or Dark when there is none, it is unknown, or storage throws. */
export function readStoredThemePreference(): ThemePreference {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemePreference(stored) ? stored : DEFAULT_THEME_PREFERENCE;
  } catch {
    return DEFAULT_THEME_PREFERENCE;
  }
}

/** The palette the stored preference shows now. */
export function readStoredTheme(): Theme {
  return resolveTheme(readStoredThemePreference());
}

/** Remember the preference in this browser. Returns false when storage refuses (it still applies). */
export function writeStoredTheme(preference: ThemePreference): boolean {
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, preference);
    return true;
  } catch {
    return false;
  }
}

/** Show a theme: the data-theme attribute, and the browser chrome colour for it. */
export function applyTheme(theme: Theme, doc: Document = window.document): void {
  doc.documentElement.dataset['theme'] = theme;
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  const colour = meta?.dataset[theme];
  if (meta && colour) meta.content = colour;
}

/** The palette the page shows now. */
export function currentTheme(doc: Document = window.document): Theme {
  const shown = doc.documentElement.dataset['theme'];
  return isTheme(shown) ? shown : DEFAULT_THEME;
}

/** The preference the page shows now: data-theme-preference, or else the shown palette. */
export function currentThemePreference(doc: Document = window.document): ThemePreference {
  const chosen = doc.documentElement.dataset['themePreference'];
  return isThemePreference(chosen) ? chosen : currentTheme(doc);
}

/** Show a preference: data-theme-preference, and the palette it resolves to (applyTheme). */
export function applyThemePreference(
  preference: ThemePreference,
  doc: Document = window.document,
): void {
  doc.documentElement.dataset['themePreference'] = preference;
  applyTheme(resolveTheme(preference, doc.defaultView ?? window), doc);
}

/**
 * Show the stored preference when the app starts, unless the page already shows it. The boot
 * script normally has, so nothing changes; if it could not run (a future Content-Security-Policy,
 * say), this shows the stored one, late but right.
 */
export function showStoredTheme(doc: Document = window.document): void {
  const preference = readStoredThemePreference();
  const shown =
    preference === currentThemePreference(doc) &&
    resolveTheme(preference, doc.defaultView ?? window) === currentTheme(doc);
  if (!shown) applyThemePreference(preference, doc);
}

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

export function subscribeTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Choose a preference: shown at once, remembered when storage allows (otherwise it holds for this
 * page until it is reloaded), and announced to subscribers.
 */
export function setThemePreference(preference: ThemePreference): void {
  writeStoredTheme(preference);
  applyThemePreference(preference);
  notify();
}

/** Choose a palette explicitly: Dark or Light, which the operating system no longer changes. */
export function setTheme(theme: Theme): void {
  setThemePreference(theme);
}

/**
 * Follow a preference chosen in another tab (or storage cleared there, which means Dark): the
 * storage event fires in every other tab of this origin. Returns the cleanup.
 */
export function syncThemeAcrossTabs(target: Window = window): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== THEME_STORAGE_KEY && event.key !== null) return;
    applyThemePreference(readStoredThemePreference());
    notify();
  };
  target.addEventListener('storage', onStorage);
  return () => target.removeEventListener('storage', onStorage);
}

/**
 * While System is chosen, show the palette the operating system prefers whenever it changes; Dark
 * and Light stay as they are. It first catches up with a change made since the page was shown, and
 * does nothing where matchMedia is missing or throws. Returns the cleanup.
 */
export function followSystemTheme(target: Window = window): () => void {
  const ignore = () => undefined;
  const query = systemQuery(target);
  if (!query) return ignore;
  const doc = target.document;
  const follow = () => {
    if (currentThemePreference(doc) !== 'system') return;
    const theme: Theme = query.matches ? 'light' : 'dark';
    if (theme === currentTheme(doc)) return;
    applyTheme(theme, doc);
    notify();
  };
  try {
    query.addEventListener('change', follow);
  } catch {
    return ignore;
  }
  follow();
  return () => query.removeEventListener('change', follow);
}

/**
 * Follow other tabs, and the operating system while System is chosen, for as long as the calling
 * component is mounted (the app and Goblin roots do this), so mounting again never leaves a
 * listener behind.
 */
export function useThemeAcrossTabs(): void {
  useEffect(() => {
    const stopTabs = syncThemeAcrossTabs();
    const stopSystem = followSystemTheme();
    return () => {
      stopTabs();
      stopSystem();
    };
  }, []);
}

/** The palette the page shows, and the setter for an explicit Dark or Light, for components. */
export function useTheme(): readonly [Theme, (theme: Theme) => void] {
  const theme = useSyncExternalStore(subscribeTheme, currentTheme, () => DEFAULT_THEME);
  return [theme, setTheme] as const;
}

/** The chosen preference (System, Dark or Light) and its setter, for Settings. */
export function useThemePreference(): readonly [
  ThemePreference,
  (preference: ThemePreference) => void,
] {
  const preference = useSyncExternalStore(
    subscribeTheme,
    currentThemePreference,
    () => DEFAULT_THEME_PREFERENCE,
  );
  return [preference, setThemePreference] as const;
}

/**
 * The classic script index.html runs in <head>, before the stylesheet and the bundle, in the app
 * and in Goblin (vite.config.ts and vite.goblin.config.ts inline it), so the stored preference is
 * shown from the first paint: data-theme with its palette (System resolved through
 * SYSTEM_LIGHT_QUERY, Dark where matchMedia is missing or throws), data-theme-preference, and the
 * theme-color meta colour. It is inline because the API sends no Content-Security-Policy, and
 * inline avoids a blocking request. It tolerates storage that throws and leaves the static
 * data-theme="dark" for anything it does not recognise. It runs after the theme-color meta tag,
 * which carries both themes' colours.
 */
export function themeBootScript(): string {
  const key = JSON.stringify(THEME_STORAGE_KEY);
  const preferences = JSON.stringify(THEME_PREFERENCES);
  const query = JSON.stringify(SYSTEM_LIGHT_QUERY);
  return (
    `(function(){try{var p=window.localStorage.getItem(${key}),t=p;` +
    `if(${preferences}.indexOf(p)<0)return;` +
    `if(p==='system'){t='dark';try{if(window.matchMedia(${query}).matches)t='light';}catch(e){}}` +
    `var d=document.documentElement;` +
    `d.setAttribute('data-theme',t);d.setAttribute('data-theme-preference',p);` +
    `var m=document.querySelector('meta[name="theme-color"]');` +
    `var c=m&&m.getAttribute('data-'+t);if(c)m.setAttribute('content',c);` +
    `}catch(e){}})();`
  );
}
