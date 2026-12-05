/**
 * Ordinary local identifiers (#678): a document's update-lock owner tag, an update attempt, a Chat
 * request ID and a Goblin pairing claim ID. Each only names one operation so that it can be matched
 * or retried idempotently. None is a secret, none grants anything, and none may stand in for one.
 * Bearer secrets such as the Goblin device token keep their own generation and format and are never
 * drawn through here.
 *
 * Browsers withhold crypto.randomUUID outside a secure context (plain HTTP on a LAN address, for
 * example) but still offer crypto.getRandomValues. The native generator is used when present;
 * otherwise an RFC 9562 version 4 UUID is built from 16 bytes of getRandomValues. Without secure
 * randomness this throws: there is no weaker fallback.
 */

/** The part of Web Crypto needed here. The browser's own `crypto` satisfies it. */
export interface RandomSource {
  getRandomValues: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>;
  randomUUID?: () => string;
}

export class SecureRandomUnavailableError extends Error {
  constructor() {
    super(
      'This browser can’t generate secure random numbers, so this can’t continue here. Try an up-to-date browser.',
    );
    this.name = 'SecureRandomUnavailableError';
  }
}

/** A lowercase RFC 9562 version 4 UUID naming one local operation. Never use it as a secret. */
export function randomRequestId(
  random: Partial<RandomSource> | undefined = globalThis.crypto,
): string {
  if (!random) throw new SecureRandomUnavailableError();
  if (typeof random.randomUUID === 'function') return random.randomUUID();
  if (typeof random.getRandomValues !== 'function') throw new SecureRandomUnavailableError();
  const bytes = new Uint8Array(16);
  random.getRandomValues(bytes);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40; // version 4
  bytes[8] = (bytes[8]! & 0x3f) | 0x80; // RFC 9562 variant, 10xx
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return hex.replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
}
