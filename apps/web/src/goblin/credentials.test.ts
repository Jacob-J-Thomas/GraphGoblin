import { describe, expect, it, vi } from 'vitest';
import type { RandomSource } from '../lib/request-id.js';
import {
  beginPairing,
  completePairing,
  CredentialStorageError,
  DEVICE_CREDENTIAL_KEY,
  forgetDevice,
  GOBLIN_CHAT_STORAGE_KEY,
  readDeviceRecord,
} from './credentials.js';

/** An ordinary claim ID: a lowercase RFC 9562 version 4 UUID. */
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('peripheral credentials', () => {
  it('stores a 256-bit token and stable claim identity atomically before use, preserving opaque code case', () => {
    const get = vi.spyOn(Storage.prototype, 'getItem');
    const pending = beginPairing('  Ab_cD-Xy  ', '  Kitchen tablet  ');
    expect(pending).toMatchObject({ kind: 'pending', code: 'Ab_cD-Xy', label: 'Kitchen tablet' });
    expect(pending.deviceToken).toMatch(/^ggd_[\w-]{43}$/);
    expect(pending.claimId).toMatch(/^[\da-f-]{36}$/);
    expect(readDeviceRecord()).toEqual(pending);
    expect(beginPairing('Ab_cD-Xy', 'Changed name')).toEqual(pending);
    expect(get.mock.calls.every(([key]) => key === DEVICE_CREDENTIAL_KEY)).toBe(true);
    const different = beginPairing('ab_cD-Xy', 'Phone');
    expect(different.claimId).not.toBe(pending.claimId);
    expect(different.deviceToken).not.toBe(pending.deviceToken);
  });

  it('completes the saved connection and removes enrollment code and claim identity', () => {
    const pending = beginPairing('code', 'Phone');
    const device = completePairing(pending, {
      deviceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV',
      label: 'Phone',
    });
    expect(readDeviceRecord()).toEqual(device);
    expect(localStorage.getItem(DEVICE_CREDENTIAL_KEY)).not.toContain('claimId');
    expect(localStorage.getItem(DEVICE_CREDENTIAL_KEY)).not.toContain('"code"');
  });

  it.each([null, 'invalid-json', '{}', '{"kind":"device","deviceToken":"owner-key"}'])(
    'treats absent/corrupt data as unpaired (%s)',
    (raw) => {
      if (raw !== null) localStorage.setItem(DEVICE_CREDENTIAL_KEY, raw);
      expect(readDeviceRecord()).toBeUndefined();
    },
  );

  it('refuses pairing before network use if persistence fails and keeps pending identity after failed completion', () => {
    const pending = beginPairing('code', 'Phone');
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(() => beginPairing('new-code', 'Phone')).toThrow(CredentialStorageError);
    expect(() =>
      completePairing(pending, { deviceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', label: 'Phone' }),
    ).toThrow(CredentialStorageError);
    set.mockRestore();
    expect(readDeviceRecord()).toEqual(pending);
  });

  it('reports inaccessible browser storage without including credentials', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('secret');
    });
    expect(() => readDeviceRecord()).toThrow('Allow site storage');
    expect(() => beginPairing('secret-code', 'Phone')).toThrow(CredentialStorageError);
  });

  it('signs out locally and clears only its own draft and credential', () => {
    beginPairing('code', 'Phone');
    localStorage.setItem('owner-key', 'admin-secret');
    sessionStorage.setItem(GOBLIN_CHAT_STORAGE_KEY, 'draft');
    sessionStorage.setItem('owner-draft', 'keep');
    forgetDevice();
    expect(readDeviceRecord()).toBeUndefined();
    expect(sessionStorage.getItem(GOBLIN_CHAT_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem('owner-key')).toBe('admin-secret');
    expect(sessionStorage.getItem('owner-draft')).toBe('keep');
  });

  it('reports failed sign-out storage removal', () => {
    const storage = {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => {
        throw new Error('blocked');
      },
    };
    expect(() => forgetDevice(storage)).toThrow(CredentialStorageError);
  });

  it('handles browsers that deny access to the storage objects themselves', () => {
    const pending = beginPairing('code', 'Phone');
    const local = vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    expect(() => readDeviceRecord()).toThrow(CredentialStorageError);
    expect(() => beginPairing('new-code', 'Phone')).toThrow(CredentialStorageError);
    expect(() =>
      completePairing(pending, { deviceId: '01ARZ3NDEKTSV4RRFFQ69G5FAV', label: 'Phone' }),
    ).toThrow(CredentialStorageError);
    local.mockRestore();
    const drafts = vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
      throw new DOMException('Blocked', 'SecurityError');
    });
    expect(() => forgetDevice()).toThrow(CredentialStorageError);
    drafts.mockRestore();
  });

  it('pairs where a non-secure origin withholds randomUUID, drawing the token apart from the claim ID', () => {
    // As on a plain-HTTP LAN address, only getRandomValues is offered (#678).
    const getRandomValues = vi.fn((bytes: Uint8Array<ArrayBuffer>) =>
      crypto.getRandomValues(bytes),
    );
    const pending = beginPairing('lan-code', 'Phone', localStorage, { getRandomValues });
    expect(pending.claimId).toMatch(V4);
    expect(pending.deviceToken).toMatch(/^ggd_[A-Za-z0-9_-]{43}$/);
    // 32 bytes for the bearer token, then 16 for the ordinary claim ID. Neither reuses the other.
    expect(getRandomValues.mock.calls.map(([bytes]) => bytes.length)).toEqual([32, 16]);
    expect(readDeviceRecord()).toEqual(pending);
  });

  it('takes only the claim ID from native randomUUID where offered, never the token', () => {
    const native = '123e4567-e89b-42d3-a456-426614174000';
    const getRandomValues = vi.fn((bytes: Uint8Array<ArrayBuffer>) =>
      crypto.getRandomValues(bytes),
    );
    const randomUUID = vi.fn(() => native);
    const pending = beginPairing('native-code', 'Phone', localStorage, {
      getRandomValues,
      randomUUID,
    });
    expect(pending.claimId).toBe(native);
    expect(randomUUID).toHaveBeenCalledTimes(1);
    expect(getRandomValues.mock.calls.map(([bytes]) => bytes.length)).toEqual([32]);
    expect(pending.deviceToken).toMatch(/^ggd_[A-Za-z0-9_-]{43}$/);
  });

  it('refuses to pair without secure randomness and saves nothing', () => {
    expect(() => beginPairing('code', 'Phone', localStorage, {} as RandomSource)).toThrow();
    expect(readDeviceRecord()).toBeUndefined();
  });
});
