import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RunRecord } from '@graphgoblin/contracts';
import { FIXTURE_IDS, FIXTURE_TS, samplePin } from '@graphgoblin/contracts/testing';
import { RunFailureError } from './errors.js';
import { isDeadlineAbort, runDeadline, watchRunDeadline } from './run-deadline.js';

const STARTED_AT = '2026-01-01T00:00:00.000Z';

type RecordTiming = { startedAt?: string; runDeadlineSeconds: number | null };

/** A fixture run record that varies only in its start time and its pinned run deadline. */
function runRecord({ startedAt, runDeadlineSeconds }: RecordTiming): RunRecord {
  const pin = samplePin();
  return {
    id: FIXTURE_IDS.run,
    ownerId: 'local',
    loopId: FIXTURE_IDS.loop,
    versionId: FIXTURE_IDS.version,
    pinned: { ...pin, limits: { ...pin.limits, runDeadlineSeconds } },
    invocationId: FIXTURE_IDS.invocation,
    status: startedAt === undefined ? 'queued' : 'running',
    iteration: 1,
    createdAt: FIXTURE_TS,
    ...(startedAt === undefined ? {} : { startedAt }),
    lastEventSeq: 0,
  };
}

const queued = runRecord({ runDeadlineSeconds: 30 });
const unlimited = runRecord({ startedAt: STARTED_AT, runDeadlineSeconds: null });
const started = runRecord({ startedAt: STARTED_AT, runDeadlineSeconds: 30 });
const oneMinute = runRecord({ startedAt: STARTED_AT, runDeadlineSeconds: 60 });

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(STARTED_AT));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('run deadline watcher', () => {
  it('re-arms a 30-day deadline past the Node timer limit and aborts once it passes', () => {
    const controller = new AbortController();
    const now = () => new Date();
    const thirtyDays = runRecord({ startedAt: STARTED_AT, runDeadlineSeconds: 2_592_000 });
    const stop = watchRunDeadline(thirtyDays, controller, now);
    expect(stop).toBeTypeOf('function');

    vi.advanceTimersByTime(2_147_483_647);
    expect(controller.signal.aborted, 'after the first 2,147,483,647 ms timer').toBe(false);
    expect(vi.getTimerCount()).toBe(1);

    vi.advanceTimersByTime(444_516_352);
    expect(controller.signal.aborted, 'one millisecond before the deadline').toBe(false);

    vi.advanceTimersByTime(1);
    expect(isDeadlineAbort(controller.signal)).toBe(true);
    expect((controller.signal.reason as RunFailureError).toFailure()).toMatchObject({
      code: 'RUN_DEADLINE_EXCEEDED',
      resumable: false,
    });
    stop!();
  });

  it('aborts an overdue run as soon as it is watched, without arming a timer', () => {
    vi.setSystemTime(new Date('2026-01-01T00:01:01.000Z'));
    const controller = new AbortController();
    const now = () => new Date();
    const stop = watchRunDeadline(oneMinute, controller, now);
    expect(isDeadlineAbort(controller.signal)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    stop!();
  });

  it('arms no watcher for a queued run or a run without a deadline', () => {
    const controller = new AbortController();
    const now = () => new Date();
    expect(watchRunDeadline(queued, controller, now)).toBeUndefined();
    expect(watchRunDeadline(unlimited, controller, now)).toBeUndefined();
    expect(runDeadline(queued)).toBeUndefined();
    expect(runDeadline(unlimited)).toBeUndefined();
    expect(runDeadline(started)).toEqual(new Date('2026-01-01T00:00:30.000Z'));
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(31_000);
    expect(controller.signal.aborted).toBe(false);
  });

  it('never aborts a run whose watcher was stopped before the deadline', () => {
    const controller = new AbortController();
    const now = () => new Date();
    const stop = watchRunDeadline(oneMinute, controller, now);
    expect(vi.getTimerCount()).toBe(1);
    stop!(); // before the deadline
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(61_000);
    expect(isDeadlineAbort(controller.signal)).toBe(false);
    expect(controller.signal.aborted).toBe(false);
  });
});

describe('isDeadlineAbort', () => {
  it('is false for an unaborted signal and for any other abort reason', () => {
    expect(isDeadlineAbort(new AbortController().signal)).toBe(false);
    const other = new AbortController();
    other.abort(new RunFailureError('RUN_INTERRUPTED_BY_STOP', 'Stopped by the owner'));
    expect(isDeadlineAbort(other.signal)).toBe(false);
    const lookalike = new AbortController();
    lookalike.abort(Object.assign(new Error('lookalike'), { code: 'RUN_DEADLINE_EXCEEDED' }));
    expect(isDeadlineAbort(lookalike.signal)).toBe(false);
  });
});
