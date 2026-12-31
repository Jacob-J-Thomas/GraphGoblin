import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHandsFreePreferences, handsFreePreferenceKey } from './hands-free-preferences.js';

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('per-device hands-free consent', () => {
  it('defaults off and muted without creating stored consent', () => {
    const store = createHandsFreePreferences('kitchen-device');
    expect(store.getSnapshot()).toEqual({
      enabled: false,
      muted: true,
      silenceMs: 2500,
      storageAvailable: true,
    });
    expect(localStorage.length).toBe(0);
  });
  it('keeps deliberate mute and silence across restart without enabling another device', () => {
    const store = createHandsFreePreferences('kitchen-device');
    store.update({ enabled: true, muted: false, silenceMs: 3500 });
    store.update({ muted: true });
    expect(createHandsFreePreferences('kitchen-device').getSnapshot()).toMatchObject({
      enabled: true,
      muted: true,
      silenceMs: 3500,
    });
    expect(createHandsFreePreferences('bedroom-device').getSnapshot().enabled).toBe(false);
  });
  it('adopts another tab mute and treats removed or malformed consent as off', () => {
    const store = createHandsFreePreferences('device');
    const changed = vi.fn();
    const stop = store.subscribe(changed);
    store.update({ enabled: true, muted: false });
    localStorage.setItem(
      handsFreePreferenceKey('device'),
      JSON.stringify({ enabled: true, muted: true, silenceMs: 2500 }),
    );
    window.dispatchEvent(new StorageEvent('storage', { key: handsFreePreferenceKey('device') }));
    expect(store.getSnapshot().muted).toBe(true);
    localStorage.setItem(handsFreePreferenceKey('device'), '{}');
    window.dispatchEvent(new StorageEvent('storage', { key: handsFreePreferenceKey('device') }));
    expect(store.getSnapshot()).toMatchObject({ enabled: false, muted: true });
    expect(changed).toHaveBeenCalled();
    stop();
  });
  it('fails closed when persistence fails and rejects invalid silence values', () => {
    const store = createHandsFreePreferences('device');
    expect(() => store.update({ silenceMs: Number.NaN })).toThrow();
    expect(() => store.update({ silenceMs: 249 })).toThrow();
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    expect(store.update({ enabled: true, muted: false })).toBe(false);
    expect(store.getSnapshot()).toMatchObject({
      enabled: false,
      muted: true,
      storageAvailable: false,
    });
  });
  it('distinguishes deliberate local changes from another tab’s preference notifications', () => {
    const store = createHandsFreePreferences('device');
    const changed = vi.fn();
    const stop = store.subscribe(changed);
    store.update({ enabled: true, muted: false });
    expect(changed).toHaveBeenLastCalledWith('local');
    window.dispatchEvent(new StorageEvent('storage', { key: handsFreePreferenceKey('device') }));
    expect(changed).toHaveBeenLastCalledWith('storage');
    stop();
  });
});
