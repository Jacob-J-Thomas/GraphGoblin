import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { randomRequestId, SecureRandomUnavailableError } from './request-id.js';

/** A lowercase RFC 9562 version 4 UUID. */
const V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** getRandomValues alone, as a plain-HTTP LAN page offers it, filling each draw with given bytes. */
function scripted(...draws: number[][]) {
  return {
    getRandomValues: vi.fn((bytes: Uint8Array<ArrayBuffer>) => {
      bytes.set(draws.shift() ?? []);
      return bytes;
    }),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ordinary local identifiers', () => {
  it('uses native randomUUID when the browser offers it', () => {
    const native = '123e4567-e89b-42d3-a456-426614174000';
    const source = { ...scripted(), randomUUID: vi.fn(() => native) };
    expect(randomRequestId(source)).toBe(native);
    expect(source.randomUUID).toHaveBeenCalledTimes(1);
    expect(source.getRandomValues).not.toHaveBeenCalled();
    expect(randomRequestId()).toMatch(V4);
  });

  it('sets only the version and variant bits over 16 drawn bytes where randomUUID is withheld', () => {
    const source = scripted(
      Array.from({ length: 16 }, (_, index) => index),
      new Array<number>(16).fill(0xff),
      new Array<number>(16).fill(0),
    );
    expect(randomRequestId(source)).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f');
    expect(randomRequestId(source)).toBe('ffffffff-ffff-4fff-bfff-ffffffffffff');
    expect(randomRequestId(source)).toBe('00000000-0000-4000-8000-000000000000');
    expect(source.getRandomValues.mock.calls.map(([bytes]) => bytes.length)).toEqual([16, 16, 16]);
  });

  it('draws distinct IDs from real random bytes that the pairing and Chat contracts accept', () => {
    const source = {
      getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => crypto.getRandomValues(bytes),
    };
    const ids = Array.from({ length: 64 }, () => randomRequestId(source));
    for (const id of ids) {
      expect(id).toMatch(V4);
      expect(z.uuid().safeParse(id).success).toBe(true);
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('throws rather than falling back to weak randomness when secure randomness is unavailable', () => {
    const weak = vi.spyOn(Math, 'random');
    expect(() => randomRequestId({})).toThrow(SecureRandomUnavailableError);
    const failing = {
      getRandomValues: (): Uint8Array<ArrayBuffer> => {
        throw new Error('Randomness unavailable');
      },
    };
    expect(() => randomRequestId(failing)).toThrow('Randomness unavailable');
    vi.stubGlobal('crypto', undefined);
    expect(() => randomRequestId()).toThrow(SecureRandomUnavailableError);
    expect(weak).not.toHaveBeenCalled();
  });
});
