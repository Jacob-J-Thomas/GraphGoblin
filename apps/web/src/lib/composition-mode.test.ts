import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  COMPOSITION_MODE_STORAGE_KEY,
  COMPOSITION_MODES,
  currentCompositionMode,
  DEFAULT_COMPOSITION_MODE,
  isCompositionMode,
  setCompositionMode,
  subscribeCompositionMode,
  useCompositionMode,
} from './composition-mode.js';

const KEY = COMPOSITION_MODE_STORAGE_KEY;

/** A storage event from another tab of this origin; a null key means its storage was cleared. */
function otherTab(key: string | null = KEY): void {
  window.dispatchEvent(new StorageEvent('storage', { key }));
}

/** Storage that refuses writes, as a full quota does; reads still work. */
function refuseWrites() {
  return vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError');
  });
}

/** Storage that cannot be reached at all, as with blocked site data. */
function blockStorage() {
  return vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
    throw new DOMException('blocked', 'SecurityError');
  });
}

afterEach(() => {
  // A choice storage refused outlives its test otherwise: remember the default, then forget it.
  act(() => {
    setCompositionMode(DEFAULT_COMPOSITION_MODE);
  });
  localStorage.removeItem(KEY);
});

describe('composition mode', () => {
  it('offers Voice message, the default, and Dictation', () => {
    expect(COMPOSITION_MODES).toEqual(['voice-message', 'dictation']);
    expect(DEFAULT_COMPOSITION_MODE).toBe('voice-message');
    expect(KEY).toBe('graphgoblin-composition-mode');
    for (const mode of COMPOSITION_MODES) expect(isCompositionMode(mode)).toBe(true);
    for (const value of ['Dictation', 'voice', 'speech-recognition', '', null, undefined, 0]) {
      expect(isCompositionMode(value)).toBe(false);
    }
  });

  it('reads Voice message for an empty store, an unknown value (left in place) or unreadable storage', () => {
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(currentCompositionMode()).toBe('voice-message');
    localStorage.setItem(KEY, 'browser-speech');
    expect(currentCompositionMode()).toBe('voice-message');
    expect(localStorage.getItem(KEY)).toBe('browser-speech');

    localStorage.setItem(KEY, 'dictation');
    const throwingRead = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    try {
      expect(currentCompositionMode()).toBe('voice-message');
    } finally {
      throwingRead.mockRestore();
    }
    const blocked = blockStorage();
    try {
      expect(currentCompositionMode()).toBe('voice-message');
    } finally {
      blocked.mockRestore();
    }
    expect(currentCompositionMode()).toBe('dictation');
  });

  it('applies a choice at once, remembers it in this browser, and tells subscribers', () => {
    const listener = vi.fn();
    const stop = subscribeCompositionMode(listener);
    expect(setCompositionMode('dictation')).toBe(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(KEY)).toBe('dictation');
    expect(currentCompositionMode()).toBe('dictation');
    expect(setCompositionMode('voice-message')).toBe(true);
    expect(listener).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(KEY)).toBe('voice-message');
    expect(currentCompositionMode()).toBe('voice-message');
    stop();
    setCompositionMode('dictation');
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('keeps a choice storage refuses for this page, until storage remembers another', () => {
    const refused = refuseWrites();
    try {
      expect(setCompositionMode('dictation')).toBe(false);
      expect(currentCompositionMode()).toBe('dictation');
    } finally {
      refused.mockRestore();
    }
    expect(localStorage.getItem(KEY)).toBeNull();
    expect(currentCompositionMode()).toBe('dictation');

    // Blocked site data: reads and writes both throw, and each choice still applies.
    const blocked = blockStorage();
    try {
      expect(setCompositionMode('voice-message')).toBe(false);
      expect(currentCompositionMode()).toBe('voice-message');
      expect(setCompositionMode('dictation')).toBe(false);
      expect(currentCompositionMode()).toBe('dictation');
    } finally {
      blocked.mockRestore();
    }

    // Once storage remembers a choice, the stored value is the truth again.
    expect(setCompositionMode('voice-message')).toBe(true);
    expect(localStorage.getItem(KEY)).toBe('voice-message');
    localStorage.setItem(KEY, 'dictation');
    expect(currentCompositionMode()).toBe('dictation');
  });

  it('follows other tabs while subscribed, through exactly one storage listener', () => {
    const first = vi.fn();
    const second = vi.fn();
    const stopFirst = subscribeCompositionMode(first);
    const stopSecond = subscribeCompositionMode(second);
    localStorage.setItem(KEY, 'dictation');
    otherTab();
    // One event, one call each: a second window listener would notify twice.
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(currentCompositionMode()).toBe('dictation');
    otherTab('graphgoblin-theme');
    expect(first).toHaveBeenCalledTimes(1);
    localStorage.removeItem(KEY);
    otherTab(null);
    expect(first).toHaveBeenCalledTimes(2);
    expect(currentCompositionMode()).toBe('voice-message');

    stopFirst();
    otherTab();
    expect(first).toHaveBeenCalledTimes(2);
    expect(second).toHaveBeenCalledTimes(3);
    stopSecond();
    otherTab();
    expect(second).toHaveBeenCalledTimes(3);
    const third = vi.fn();
    const stopThird = subscribeCompositionMode(third);
    otherTab();
    expect(third).toHaveBeenCalledTimes(1);
    stopThird();
  });

  it('follows another tab over a choice this page could not remember', () => {
    const refused = refuseWrites();
    try {
      setCompositionMode('dictation');
    } finally {
      refused.mockRestore();
    }
    const stop = subscribeCompositionMode(() => undefined);
    localStorage.setItem(KEY, 'voice-message');
    expect(currentCompositionMode()).toBe('dictation');
    otherTab();
    expect(currentCompositionMode()).toBe('voice-message');
    stop();
  });
});

describe('useCompositionMode', () => {
  it('gives the mode and its setter without any API provider, and re-renders on a choice', () => {
    const { result } = renderHook(() => useCompositionMode());
    expect(result.current[0]).toBe('voice-message');
    act(() => {
      expect(result.current[1]('dictation')).toBe(true);
    });
    expect(result.current[0]).toBe('dictation');
    expect(localStorage.getItem(KEY)).toBe('dictation');
  });

  it('keeps the live choice when storage refuses it, for every consumer on the page', () => {
    const { result } = renderHook(() => useCompositionMode());
    const refused = refuseWrites();
    try {
      act(() => {
        expect(result.current[1]('dictation')).toBe(false);
      });
    } finally {
      refused.mockRestore();
    }
    expect(result.current[0]).toBe('dictation');
    expect(localStorage.getItem(KEY)).toBeNull();
    // A consumer mounted later, such as the Chat composer, reads the same live choice.
    expect(renderHook(() => useCompositionMode()).result.current[0]).toBe('dictation');
  });

  it('follows a mode chosen in another tab while mounted', () => {
    const { result } = renderHook(() => useCompositionMode());
    act(() => {
      localStorage.setItem(KEY, 'dictation');
      otherTab();
    });
    expect(result.current[0]).toBe('dictation');
    act(() => {
      localStorage.removeItem(KEY);
      otherTab();
    });
    expect(result.current[0]).toBe('voice-message');
  });
});
