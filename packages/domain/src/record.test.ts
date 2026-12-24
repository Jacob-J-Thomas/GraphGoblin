import { describe, expect, it } from 'vitest';
import * as domain from './index.js';
import { isPlainRecord } from './record.js';

describe('isPlainRecord', () => {
  it('accepts any non-array object, including a null-prototype object and a Date', () => {
    expect(isPlainRecord({ a: 1 })).toBe(true);
    expect(isPlainRecord(Object.create(null))).toBe(true);
    expect(isPlainRecord(new Date(0))).toBe(true);
  });

  it('rejects arrays, null, undefined, other primitives and functions', () => {
    for (const value of [[], null, undefined, 'x', 1, () => 1])
      expect(isPlainRecord(value)).toBe(false);
  });

  it('stays internal: the package entry point does not export it', () => {
    expect(domain).not.toHaveProperty('isPlainRecord');
  });
});
