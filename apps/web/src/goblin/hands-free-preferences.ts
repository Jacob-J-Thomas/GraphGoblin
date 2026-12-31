export type HandsFreePreferenceChange = 'local' | 'storage';

export interface HandsFreePreferences {
  enabled: boolean;
  muted: boolean;
  silenceMs: number;
  storageAvailable: boolean;
}
const defaults = (storageAvailable = true): HandsFreePreferences => ({
  enabled: false,
  muted: true,
  silenceMs: 2500,
  storageAvailable,
});
export const handsFreePreferenceKey = (deviceId: string) =>
  `graphgoblin.goblin.hands-free.v1/${encodeURIComponent(deviceId)}`;

/** Device consent contains no credential, conversation, microphone samples or transcript. */
export function createHandsFreePreferences(deviceId: string) {
  if (!deviceId) throw new Error('Hands-free requires a paired device.');
  const key = handsFreePreferenceKey(deviceId);
  const read = (): HandsFreePreferences => {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) return defaults();
      const value: unknown = JSON.parse(raw);
      if (
        typeof value !== 'object' ||
        value === null ||
        !('enabled' in value) ||
        typeof value.enabled !== 'boolean' ||
        !('muted' in value) ||
        typeof value.muted !== 'boolean' ||
        !('silenceMs' in value) ||
        typeof value.silenceMs !== 'number' ||
        !Number.isInteger(value.silenceMs) ||
        value.silenceMs < 250 ||
        value.silenceMs > 10000
      )
        return defaults();
      return {
        enabled: value.enabled,
        muted: value.muted,
        silenceMs: value.silenceMs,
        storageAvailable: true,
      };
    } catch {
      return defaults(false);
    }
  };
  let state = read();
  const listeners = new Set<(source: HandsFreePreferenceChange) => void>();
  const publish = (source: HandsFreePreferenceChange) => {
    for (const listener of listeners) listener(source);
  };
  const storage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== key) return;
    state = read();
    publish('storage');
  };
  return {
    getSnapshot: () => state,
    subscribe: (listener: (source: HandsFreePreferenceChange) => void) => {
      if (!listeners.size) window.addEventListener('storage', storage);
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (!listeners.size) window.removeEventListener('storage', storage);
      };
    },
    update: (patch: Partial<Pick<HandsFreePreferences, 'enabled' | 'muted' | 'silenceMs'>>) => {
      const next = { ...state, ...patch };
      if (!Number.isInteger(next.silenceMs) || next.silenceMs < 250 || next.silenceMs > 10000)
        throw new Error('Choose a silence interval from 0.25 to 10 seconds.');
      try {
        localStorage.setItem(
          key,
          JSON.stringify({ enabled: next.enabled, muted: next.muted, silenceMs: next.silenceMs }),
        );
        state = { ...next, storageAvailable: true };
      } catch {
        state = defaults(false);
        // Best effort removes earlier unmuted consent; failure never keeps this tab listening.
        try {
          localStorage.removeItem(key);
        } catch {
          /* The unavailable state remains explicit. */
        }
      }
      publish('local');
      return state.storageAvailable;
    },
  };
}
