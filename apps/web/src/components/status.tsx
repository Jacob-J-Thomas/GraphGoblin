import type { RunStatus } from '@graphgoblin/contracts';
import type { UseQueryResult } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { cn, errorMessage, isOfflineError } from '../lib/utils.js';
import { StatusIcon } from './icons/index.js';
import { Badge, Notice, type Tone } from './ui/index.js';

/** Colour-blind-safe tones (blue for success, orange for failure), always with an icon. */
const RUN_STATUS_TONE: Record<RunStatus, Tone> = {
  queued: 'neutral',
  running: 'info',
  waiting: 'warn',
  paused: 'warn',
  succeeded: 'good',
  failed: 'bad',
  cancelled: 'neutral',
  exhausted: 'bad',
};

export function RunStatusBadge({ status }: { status: RunStatus }) {
  const running = status === 'running';
  return (
    <Badge
      tone={RUN_STATUS_TONE[status]}
      data-status={status}
      className={cn(running && 'glow-running')}
    >
      <StatusIcon status={status} className={cn(running && 'animate-pulse-soft')} />
      {status}
    </Badge>
  );
}

/**
 * The backend could not be reached: say so plainly instead of showing an empty screen. It is a
 * warning (#626), as the condition lasts: it stays until the user closes it with its ×, and
 * closing removes only the notice.
 */
export function OfflineState({ what }: { what: string }) {
  return (
    <Notice kind="warning" title="Offline">
      {what} needs the GraphGoblin API, which cannot be reached right now. The app shell keeps
      working and unsaved editor drafts are kept on this device.
    </Notice>
  );
}

/**
 * A failed load, said as what it is: the Offline warning when the API could not be reached, and
 * otherwise an error saying what went wrong. Either stays until its × closes it (#626).
 *
 * The notice stands for the failure as it shows it: its kind, its scope and its words. While they
 * stay the same, the failure is the same one however often it is read again, though each failed
 * read (a polled query's, say) brings a new error object: a notice the user closed stays closed,
 * and nothing is said again. A failure shown otherwise (in other words, for another scope, or
 * Offline in place of an error or the reverse) is a new notice, shown and announced afresh. A
 * caller renders it only while the load has failed, so a load that succeeds removes it, and a
 * failure after that is a new notice too.
 */
export function ErrorState({ error, what }: { error: unknown; what: string }) {
  if (isOfflineError(error))
    return <OfflineState key={JSON.stringify(['offline', what])} what={what} />;
  const title = `Could not load ${what.toLowerCase()}`;
  const message = errorMessage(error);
  return (
    <Notice key={JSON.stringify(['error', title, message])} kind="error" title={title}>
      {message}
    </Notice>
  );
}

/** Loading, error, and offline handling for one query; renders `children` with the data. */
export function QueryState<T>({
  query,
  what,
  children,
  keepDataOnError = false,
}: {
  query: UseQueryResult<T>;
  what: string;
  children: (data: T) => ReactNode;
  keepDataOnError?: boolean;
}) {
  if (query.isPending && query.fetchStatus === 'paused') return <OfflineState what={what} />;
  if (query.isPending) return <p className="text-sm text-muted">Loading {what.toLowerCase()}…</p>;
  if (query.isError)
    return keepDataOnError && query.data !== undefined ? (
      <>{children(query.data)}</>
    ) : (
      <ErrorState error={query.error} what={what} />
    );
  return <>{children(query.data)}</>;
}
