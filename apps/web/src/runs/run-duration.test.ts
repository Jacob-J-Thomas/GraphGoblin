import {
  RunRecordSchema,
  RunStatusSchema,
  TERMINAL_RUN_STATUSES,
  type RunRecord,
} from '@graphgoblin/contracts';
import { FIXTURE_IDS, samplePin } from '@graphgoblin/contracts/testing';
import { describe, expect, it } from 'vitest';
import { formatDuration, runDuration } from './run-duration.js';

type Run = Parameters<typeof runDuration>[0];

const CREATED = '2026-01-01T09:00:00.000Z';
const START = '2026-01-01T10:00:00.000Z';
const FINISH = '2026-01-01T10:01:00.000Z';
const FINALIZED = '2026-01-01T10:30:00.000Z';
const BEFORE_START = '2026-01-01T09:59:00.000Z';
const at = (iso: string): number => Date.parse(iso);
/** The list's latest refresh: two minutes after the start, one after the finish. */
const NOW = at('2026-01-01T10:02:00.000Z');

const STATUSES = RunStatusSchema.options;
const FINISHED = STATUSES.filter((status) => TERMINAL_RUN_STATUSES.includes(status));
const UNFINISHED = STATUSES.filter((status) => !TERMINAL_RUN_STATUSES.includes(status));
const UNUSABLE = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];

/** A run created at CREATED and started at START that, once finished, finished at FINISH. */
function run(status: Run['status'], fields: Partial<Run> = {}): Run {
  return {
    status,
    createdAt: CREATED,
    startedAt: START,
    ...(TERMINAL_RUN_STATUSES.includes(status) ? { finishedAt: FINISH } : {}),
    ...fields,
  };
}

describe('formatDuration', () => {
  it.each([
    [0, '0s'],
    [999, '0s'],
    [45_000, '45s'],
    [59_999, '59s'],
    [60_000, '1m 00s'],
    [185_000, '3m 05s'],
    [3_599_999, '59m 59s'],
    [3_600_000, '1h 00m'],
    [7_440_000, '2h 04m'],
    [86_399_999, '23h 59m'],
    [86_400_000, '1d 0h'],
    [93_600_000, '1d 2h'],
    [180_000_000, '2d 2h'],
  ])('shows %d ms as %s', (ms, text) => {
    expect(formatDuration(ms)).toBe(text);
  });

  it('shows a negative interval as 0s', () => {
    expect(formatDuration(-1)).toBe('0s');
    expect(formatDuration(-5 * 60_000)).toBe('0s');
  });

  it.each(UNUSABLE)('shows the dash, never NaN, for %s', (ms) => {
    expect(formatDuration(ms)).toBe('-');
  });
});

describe('runDuration', () => {
  it('splits the eight run statuses into four finished and four unfinished', () => {
    expect(FINISHED).toEqual(['succeeded', 'failed', 'cancelled', 'exhausted']);
    expect(UNFINISHED).toEqual(['queued', 'running', 'waiting', 'paused']);
  });

  it.each(STATUSES)('shows a formatted duration, not the dash, for a %s run', (status) => {
    expect(runDuration(run(status), NOW)).toBe(FINISHED.includes(status) ? '1m 00s' : '2m 00s');
  });

  it.each(FINISHED)('ends a %s run at its recorded finish, at any refresh time', (status) => {
    const later = [at('2026-01-03T12:00:00.000Z'), at(BEFORE_START), Number.NaN];
    for (const now of [NOW, ...later]) expect(runDuration(run(status), now)).toBe('1m 00s');
  });

  it.each(UNFINISHED)('counts a %s run to the latest refresh, ignoring any finish', (status) => {
    const unfinished = run(status, { finishedAt: FINISH });
    expect(runDuration(unfinished, at('2026-01-01T10:00:45.000Z'))).toBe('45s');
    expect(runDuration(unfinished, NOW)).toBe('2m 00s');
    expect(runDuration(unfinished, at('2026-01-01T12:04:00.000Z'))).toBe('2h 04m');
    expect(runDuration(unfinished, at('2026-01-03T12:00:00.000Z'))).toBe('2d 2h');
  });

  it('counts from creation for a run with no recorded start, as its Started cell does', () => {
    expect(runDuration({ status: 'queued', createdAt: START }, NOW)).toBe('2m 00s');
    // Cancelled before it started: a finished run that still has its recorded finish.
    const cancelled: Run = { status: 'cancelled', createdAt: START, finishedAt: FINISH };
    expect(runDuration(cancelled, NOW)).toBe('1m 00s');
  });

  it('ends a finished run at finishedAt and ignores a later finalizedAt', () => {
    const finished = run('succeeded', { finishedAt: '2026-01-01T10:03:05.000Z' });
    const finalized = { ...finished, finalizedAt: FINALIZED };
    expect(runDuration(finalized, at('2026-01-01T10:05:00.000Z'))).toBe('3m 05s');
    expect(runDuration(finalized, at('2026-01-01T12:00:00.000Z'))).toBe('3m 05s');
  });

  it.each(FINISHED)('shows the dash for a %s run without a readable finish', (status) => {
    const missing: Run = { status, createdAt: CREATED, startedAt: START };
    // A later finalization time is not a finish either.
    const finalizedOnly = { ...missing, finalizedAt: FINALIZED };
    expect(runDuration(missing, NOW)).toBe('-');
    expect(runDuration(finalizedOnly, NOW)).toBe('-');
    expect(runDuration(run(status, { finishedAt: 'not-a-time' }), NOW)).toBe('-');
  });

  it('shows the dash when the start cannot be read', () => {
    expect(runDuration(run('running', { startedAt: 'not-a-time' }), NOW)).toBe('-');
    expect(runDuration(run('succeeded', { startedAt: 'not-a-time' }), NOW)).toBe('-');
    expect(runDuration({ status: 'queued', createdAt: 'not-a-time' }, NOW)).toBe('-');
  });

  it('shows 0s, never a negative value, when the refresh or finish precedes the start', () => {
    expect(runDuration(run('paused'), at(BEFORE_START))).toBe('0s');
    expect(runDuration(run('failed', { finishedAt: BEFORE_START }), NOW)).toBe('0s');
  });

  it('shows the dash, never NaN, for an unusable refresh time', () => {
    expect(runDuration(run('waiting'), Number.NaN)).toBe('-');
  });

  it('reads a record the run contract accepts', () => {
    const record: RunRecord = RunRecordSchema.parse({
      id: FIXTURE_IDS.run,
      ownerId: 'owner',
      loopId: FIXTURE_IDS.loop,
      versionId: FIXTURE_IDS.version,
      pinned: samplePin(),
      invocationId: FIXTURE_IDS.invocation,
      status: 'succeeded',
      iteration: 1,
      createdAt: CREATED,
      startedAt: START,
      finishedAt: '2026-01-01T10:03:05.000Z',
      finalizedAt: FINALIZED,
      lastEventSeq: 3,
    });
    expect(runDuration(record, NOW)).toBe('3m 05s');
    expect(runDuration(record, at('2026-01-02T10:00:00.000Z'))).toBe('3m 05s');
  });
});
