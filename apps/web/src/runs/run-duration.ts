import { TERMINAL_RUN_STATUSES, type RunRecord } from '@graphgoblin/contracts';

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** What the Runs table shows for a value it cannot give. */
const DASH = '-';

/** The times a run's duration is read from. */
type RunDurationFields = Pick<RunRecord, 'status' | 'createdAt' | 'startedAt' | 'finishedAt'>;

const twoDigits = (value: number): string => String(value).padStart(2, '0');

/**
 * A duration as at most two short units, so it stays on one line in a stacked phone cell: `45s`,
 * `3m 05s`, `2h 04m` or `1d 2h`. Each unit is truncated, never rounded up. A negative value counts
 * as zero (`0s`), and a value that is not a finite number is the table's dash.
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return DASH;
  const total = Math.max(0, ms);
  if (total < MINUTE) return `${Math.floor(total / SECOND)}s`;
  if (total < HOUR)
    return `${Math.floor(total / MINUTE)}m ${twoDigits(Math.floor((total % MINUTE) / SECOND))}s`;
  if (total < DAY)
    return `${Math.floor(total / HOUR)}h ${twoDigits(Math.floor((total % HOUR) / MINUTE))}m`;
  return `${Math.floor(total / DAY)}d ${Math.floor((total % DAY) / HOUR)}h`;
}

/** A recorded time in epoch milliseconds, or undefined when it is absent or cannot be read. */
function timeOf(iso: string | undefined): number | undefined {
  if (iso === undefined) return undefined;
  const time = Date.parse(iso);
  return Number.isNaN(time) ? undefined : time;
}

/**
 * How long a run has taken, from the time its Started cell shows (`startedAt`, or `createdAt`
 * for a run that has not started) to:
 * - its recorded `finishedAt` when its status is finished (`TERMINAL_RUN_STATUSES`), so the value
 *   never changes afterwards (`finalizedAt` marks later delivery and cleanup and is not read);
 * - `now` otherwise: the time of the list's latest successful refresh, so the value grows each
 *   time the list refreshes itself.
 * A finished run without a readable finish, or a run whose start cannot be read, shows the dash.
 */
export function runDuration(run: RunDurationFields, now: number): string {
  const start = timeOf(run.startedAt ?? run.createdAt);
  if (start === undefined) return DASH;
  if (!TERMINAL_RUN_STATUSES.includes(run.status)) return formatDuration(now - start);
  const end = timeOf(run.finishedAt);
  return end === undefined ? DASH : formatDuration(end - start);
}
