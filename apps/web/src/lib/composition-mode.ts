/**
 * How the Chat microphone composes a message in this browser (#623). Voice message is the default
 * and today's behaviour: the recording is sent, and the Chat loop's audio settings transcribe it.
 * Dictation transcribes the speech with GraphGoblin's configured transcription, never the
 * browser's speech recognition, into the message box for the user to edit before sending.
 *
 * It is a client preference, not voice setup: it never goes to the gateway and reads no API, and
 * the gateway owner's voice setup and provider routing (settings/sections/VoiceSection.tsx) stay
 * apart from it. Like the theme and the font (lib/theme.ts, lib/font.ts), it is kept in this
 * browser's localStorage under COMPOSITION_MODE_STORAGE_KEY, never synced through the gateway or
 * across devices. Any value this build does not know (left in place), an empty store, or storage
 * that cannot be read (private mode, blocked site data, a throwing accessor) reads as Voice
 * message. A choice that storage refuses still applies on this page until storage remembers
 * another or another tab chooses.
 *
 * It changes nothing at first paint, so unlike the theme and the font it has no data attribute or
 * boot script: the stored value, or a choice storage refused, is the source of truth, read afresh
 * by currentCompositionMode. Other tabs of this origin are followed through the storage event
 * while anything subscribes (useCompositionMode does), so no listener outlives its last
 * subscriber.
 */
import { useSyncExternalStore } from 'react';

export type CompositionMode = 'voice-message' | 'dictation';

/** The modes in the order Settings offers them. */
export const COMPOSITION_MODES: readonly CompositionMode[] = ['voice-message', 'dictation'];

export const DEFAULT_COMPOSITION_MODE: CompositionMode = 'voice-message';

export const COMPOSITION_MODE_STORAGE_KEY = 'graphgoblin-composition-mode';

export function isCompositionMode(value: unknown): value is CompositionMode {
  return COMPOSITION_MODES.includes(value as CompositionMode);
}

/** The stored mode, or Voice message when there is none, it is unknown, or storage throws. */
function readStoredMode(): CompositionMode {
  try {
    const stored = window.localStorage.getItem(COMPOSITION_MODE_STORAGE_KEY);
    return isCompositionMode(stored) ? stored : DEFAULT_COMPOSITION_MODE;
  } catch {
    return DEFAULT_COMPOSITION_MODE;
  }
}

/** Remember the mode in this browser. Returns false when storage refuses. */
function writeStoredMode(mode: CompositionMode): boolean {
  try {
    window.localStorage.setItem(COMPOSITION_MODE_STORAGE_KEY, mode);
    return true;
  } catch {
    return false;
  }
}

/** A choice this page made that storage refused; it stands over storage until cleared. */
let unsaved: CompositionMode | null = null;

/**
 * The mode in force on this page now. Read it where the choice matters (as the microphone
 * starts), or use useCompositionMode in a component.
 */
export function currentCompositionMode(): CompositionMode {
  return unsaved ?? readStoredMode();
}

const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** Another tab chose a mode or cleared storage: follow it over any choice this page kept. */
function onStorage(event: StorageEvent): void {
  if (event.key !== COMPOSITION_MODE_STORAGE_KEY && event.key !== null) return;
  unsaved = null;
  notify();
}

/**
 * Be told when the mode changes, on this page or in another tab. The storage listener is added
 * with the first subscriber and removed with the last. Returns the cleanup.
 */
export function subscribeCompositionMode(listener: () => void): () => void {
  const entry = () => listener();
  if (listeners.size === 0) window.addEventListener('storage', onStorage);
  listeners.add(entry);
  return () => {
    listeners.delete(entry);
    if (listeners.size === 0) window.removeEventListener('storage', onStorage);
  };
}

/**
 * Choose a mode: in force at once, remembered in this browser when storage allows, and announced
 * to subscribers. Returns whether it was remembered; a refused choice still applies on this page.
 */
export function setCompositionMode(mode: CompositionMode): boolean {
  const saved = writeStoredMode(mode);
  unsaved = saved ? null : mode;
  notify();
  return saved;
}

/** The mode in force and its setter, for components; follows other tabs while mounted. */
export function useCompositionMode(): readonly [CompositionMode, typeof setCompositionMode] {
  const mode = useSyncExternalStore(
    subscribeCompositionMode,
    currentCompositionMode,
    () => DEFAULT_COMPOSITION_MODE,
  );
  return [mode, setCompositionMode] as const;
}
