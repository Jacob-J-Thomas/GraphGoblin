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

  it('folds accented letters to their base letter in download names (#853)', () => {
    expect(fileSlug('Café orders')).toBe('cafe-orders');
    expect(fileSlug('Résumé review')).toBe('resume-review');
    expect(fileSlug('Überprüfung')).toBe('uberprufung');
    // ASCII names and loop IDs, which device-copy downloads use, keep their slugs.
    expect(fileSlug('  --Nightly  triage--  ')).toBe('nightly-triage');
    expect(fileSlug('01ARZ3NDEKTSV4RRFFQ69G5FAZ')).toBe('01arz3ndektsv4rrffq69g5faz');
    expect(fileSlug('v2.1 release')).toBe('v2-1-release');
    expect(fileSlug('')).toBe('loop');
    // Characters that do not decompose still become a separator, or `loop` when only they remain.
    expect(fileSlug('Straße')).toBe('stra-e');
    expect(fileSlug('Smørrebrød')).toBe('sm-rrebr-d');
    expect(fileSlug('a 日本 b')).toBe('a-b');
    expect(fileSlug('日本語')).toBe('loop');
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
