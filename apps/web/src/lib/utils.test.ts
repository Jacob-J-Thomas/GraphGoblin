import { GraphGoblinApiError } from '@graphgoblin/api-client';
import { describe, expect, it } from 'vitest';
import {
  cn,
  errorMessage,
  fileSlug,
  formatDateTime,
  isOfflineError,
  parseJson,
  prettyJson,
  problemIssues,
} from './utils.js';

describe('utils', () => {
  it('joins classes and formats values', () => {
    expect(cn('a', false, 'b')).toBe('a b');
    expect(formatDateTime(undefined)).toBe('-');
    expect(formatDateTime('not a date')).toBe('not a date');
    expect(formatDateTime('2026-10-02T12:00:00.000Z')).toMatch(/2026/);
    expect(prettyJson(undefined)).toBe('');
    expect(prettyJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(fileSlug('My Loop!')).toBe('my-loop');
    expect(fileSlug('!!!')).toBe('loop');
  });

  it('describes errors', () => {
    const network = GraphGoblinApiError.network(new Error('down'));
    expect(isOfflineError(network)).toBe(true);
    expect(isOfflineError(new Error('x'))).toBe(false);
    expect(errorMessage(network)).toMatch(/cannot be reached/);
    expect(
      errorMessage(new GraphGoblinApiError({ status: 409, code: 'NO_DRAFT', detail: 'none' })),
    ).toBe('none (NO_DRAFT)');
    expect(errorMessage(new GraphGoblinApiError({ status: 409, code: 'NO_DRAFT' }))).toBe(
      'NO_DRAFT',
    );
    expect(
      errorMessage(
        new GraphGoblinApiError({
          status: 400,
          code: 'VALIDATION_FAILED',
          detail: 'the request did not match the schema',
          errors: [{ path: '/value', message: 'Too small' }],
        }),
      ),
    ).toBe('the request did not match the schema (VALIDATION_FAILED): /value: Too small');
    expect(errorMessage(new Error('plain'))).toBe('plain');
    expect(errorMessage('text')).toBe('text');
  });

  it('lists problem issues from 400 and 422 responses', () => {
    const error = new GraphGoblinApiError({
      status: 422,
      code: 'LOOP_INVALID',
      errors: [
        { message: 'a', nodeId: 'n1' },
        { message: 'b', path: '/x' },
        { message: 'c', path: '' },
        'raw',
      ],
    });
    expect(problemIssues(error)).toEqual(['n1: a', '/x: b', 'c', 'raw']);
    expect(problemIssues(new Error('x'))).toEqual([]);
    expect(problemIssues(new GraphGoblinApiError({ status: 400, code: 'X' }))).toEqual([]);
  });

  it('lists nested import error details without dropping their field paths', () => {
    const details = ['loop.settings.defaults.harness: Unrecognized key', 'loop.name: Too small'];
    expect(
      problemIssues(
        new GraphGoblinApiError({
          status: 400,
          code: 'LOOP_IMPORT_ERROR',
          errors: { errors: details },
        }),
      ),
    ).toEqual(details);
  });

  it('parses JSON safely', () => {
    expect(parseJson('{"a":1}')).toEqual({ ok: true, value: { a: 1 } });
    expect(parseJson('{').ok).toBe(false);
  });
});

it('parseJson returns the same object result with and without one leading U+FEFF', () => {
  const expected = { ok: true, value: { a: 1 } };
  expect(parseJson('\uFEFF{"a":1}')).toStrictEqual(expected);
  expect(parseJson('{"a":1}')).toStrictEqual(expected);
});

it('parseJson preserves the success result for unmarked JSON null', () => {
  expect(parseJson('null')).toStrictEqual({ ok: true, value: null });
});

it('parseJson returns zero for one leading U+FEFF followed by JSON zero', () => {
  expect(parseJson('\uFEFF0')).toStrictEqual({ ok: true, value: 0 });
});

it('parseJson accepts one leading U+FEFF followed by a space and a valid object', () => {
  expect(parseJson('\uFEFF {"a":1}')).toStrictEqual({ ok: true, value: { a: 1 } });
});

it('parseJson preserves U+FEFF and surrounding characters inside a quoted string with and without a document prefix', () => {
  const expected = { ok: true, value: 'a\uFEFFb' };
  expect(parseJson('"a\uFEFFb"')).toStrictEqual(expected);
  expect(parseJson('\uFEFF"a\uFEFFb"')).toStrictEqual(expected);
});

it('parseJson rejects U+FEFF after the closing quote of a JSON string', () => {
  expect(parseJson('"a"\uFEFF')).toStrictEqual({ ok: false, error: expect.any(String) });
});

it('parseJson rejects two leading U+FEFF marks before a valid object', () => {
  expect(parseJson('\uFEFF\uFEFF{"a":1}')).toStrictEqual({ ok: false, error: expect.any(String) });
});

it('parseJson rejects U+FEFF after a leading space before a valid object', () => {
  expect(parseJson(' \uFEFF{"a":1}')).toStrictEqual({ ok: false, error: expect.any(String) });
});

it('parseJson rejects malformed JSON with and without one leading U+FEFF', () => {
  expect(parseJson('\uFEFF{')).toStrictEqual({ ok: false, error: expect.any(String) });
  expect(parseJson('{')).toStrictEqual({ ok: false, error: expect.any(String) });
});

it('parseJson rejects a single U+FEFF with no JSON value', () => {
  expect(parseJson('\uFEFF')).toStrictEqual({ ok: false, error: expect.any(String) });
});
