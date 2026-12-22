import { GraphGoblinApiError, unwrap, type ResponseBody } from '@graphgoblin/api-client';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { useApi } from '../api/context.js';
import { Page, PageHeader } from '../components/layout/index.js';
import { Badge, Button, Card, Disclosure, type Tone } from '../components/ui/index.js';
import { formatDateTime } from '../lib/utils.js';

type Health = ResponseBody<'/system/health', 'get'>;
type Supervisor = NonNullable<Health['supervisor']>;
type Incident = Supervisor['history'][number];

const tones: Record<Health['state'], Tone> = {
  Healthy: 'good',
  Recovering: 'info',
  Waiting: 'warn',
  Degraded: 'warn',
  Blocked: 'bad',
  Stopped: 'neutral',
};
const phases: Record<Health['phase'], string> = {
  running: 'Running',
  draining: 'Draining',
  'awaiting-choice': 'Awaiting shutdown choice',
  forcing: 'Stopping',
  'drain-failed': 'Drain failed',
  'force-failed': 'Stop failed',
  exiting: 'Exiting',
  ready: 'Ready to stop',
  stopped: 'Stopped',
};

const reasons = new Map([
  ['foreign-listener', 'Another service is using the port'],
  ['upgrade-required', 'Launcher update required'],
  ['store-held', 'Store in use'],
  ['owner-uncertain', 'Gateway ownership uncertain'],
  ['store-error', 'Store unavailable'],
  ['worker-error', 'Worker unavailable'],
  ['retry-limit', 'Recovery limit reached'],
  ['drain-failed', 'Drain failed'],
  ['hung', 'Gateway unresponsive'],
  ['control-invalid', 'Invalid supervision settings'],
  ['adapter', 'Workflow integration delayed'],
  ['web-unavailable', 'Web app unavailable'],
  ['web-stale', 'Web app out of date'],
  ['launch-failed', 'Gateway launch failed'],
  ['control-missing', 'Supervision folder missing'],
  ['absent', 'Gateway absent'],
  ['maintenance', 'Under maintenance'],
  ['starting', 'Starting gateway'],
  ['stopped', 'Gateway stopped'],
  ['disabled', 'Automatic startup disabled'],
  ['dependency', 'Waiting on a dependency or uncertain work'],
  ['busy', 'Gateway busy'],
  ['ready', 'Gateway ready'],
  ['auth-required', 'Authentication required'],
  ['draining', 'Gateway draining'],
]);

/** Whether the browser runs on Windows. `userAgentData` is not in every browser or the DOM types. */
function onWindows(
  info: { platform: string; userAgentData?: { platform?: string } } = navigator,
): boolean {
  return /^win/i.test(info.userAgentData?.platform || info.platform);
}

function observed(iso?: string | null) {
  return iso && Number.isFinite(Date.parse(iso)) ? (
    <time dateTime={iso}>{formatDateTime(iso)}</time>
  ) : (
    'Unknown'
  );
}

function Reading({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
      <dt className="text-muted">{label}</dt>
      <dd className="font-medium tabular-nums">{children}</dd>
    </div>
  );
}

function Status({ state }: { state: Health['state'] | undefined }) {
  return state && Object.hasOwn(tones, state) ? (
    <Badge tone={tones[state]}>{state}</Badge>
  ) : (
    <Badge>Unknown</Badge>
  );
}

function Overview({ health }: { health: Health }) {
  const { supervisor, work, integrations } = health;
  const recent = supervisor?.watcherRecent ? supervisor : undefined;
  const readable = health.store === 'ok';
  const adapter = recent?.adapter;
  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-3">
      <Card title="Gateway" actions={<Status state={health.state} />}>
        <dl className="grid gap-2 text-sm">
          <Reading label="Phase">{phases[health.phase]}</Reading>
          <Reading label="Store">
            {readable ? 'Readable' : <Badge tone="bad">Unavailable</Badge>}
          </Reading>
          <Reading label="Worker">
            <span className="capitalize">{health.worker}</span>
          </Reading>
        </dl>
      </Card>
      <Card title="Supervisor" actions={<Status state={recent?.state} />}>
        <dl className="grid gap-2 text-sm">
          <Reading label="Last check">{observed(supervisor?.checkedAt)}</Reading>
          <Reading label="Last ready">{observed(supervisor?.lastReadyAt)}</Reading>
        </dl>
        {!recent ? (
          <p className="mt-2 text-sm text-muted">
            {supervisor
              ? 'The last supervisor check is stale.'
              : 'No supervisor report is available.'}
          </p>
        ) : (
          <p className="mt-2 text-sm text-muted">{reasons.get(recent.code) ?? 'Unknown reason'}</p>
        )}
      </Card>
      <Card title="Integrations">
        <dl className="grid gap-2 text-sm">
          <Reading label="Workflow adapter">
            {adapter === 'not-configured' ? (
              'Not configured'
            ) : (
              <Status state={adapter === 'unknown' ? undefined : adapter} />
            )}
          </Reading>
          <Reading label="Ollama discovery (cached)">
            <span className="capitalize">{integrations.ollama}</span>
          </Reading>
          <Reading label="Pending webhooks">
            {readable ? integrations.pendingWebhooks : 'Unknown'}
          </Reading>
          <Reading label="Pending events">
            {readable ? integrations.pendingEvents : 'Unknown'}
          </Reading>
        </dl>
      </Card>
      <Card
        title="Work"
        className="lg:col-span-3"
        actions={
          <Link to="/runs" className="text-sm text-link underline">
            View runs
          </Link>
        }
      >
        <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-5">
          {(['running', 'queued', 'waiting', 'paused', 'uncertain'] as const).map((key) => (
            <div key={key} className="grid gap-1">
              <dt className="text-muted capitalize">{key}</dt>
              <dd className="text-lg font-semibold tabular-nums">
                {readable ? work[key] : 'Unknown'}
              </dd>
            </div>
          ))}
        </dl>
      </Card>
    </div>
  );
}

function elapsed(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return [hours && hours + 'h', (hours || minutes) && minutes + 'm', (seconds % 60) + 's']
    .filter(Boolean)
    .join(' ');
}

/** Only the server's bounded, redacted incident projection is shown. Never render arbitrary
 * error details, serialized diagnostics or inactive guidance as a current request. */
function Incidents({ report }: { report: Supervisor }) {
  const current = [report.current, report.external].filter(
    (item): item is Incident => item !== null,
  );
  const history = report.history.slice(0, 32);
  function list(items: Incident[]) {
    return (
      <ul className="divide-y divide-default">
        {items.map((item) => (
          <li
            key={item.code + item.startedAt}
            className="grid gap-1 py-3 text-sm wrap-anywhere first:pt-0 last:pb-0"
          >
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-md font-semibold text-heading">
                {reasons.get(item.code) ?? 'Unknown incident'}
              </h3>
              {item.resolvedAt ? (
                <Badge>Resolved</Badge>
              ) : !report.watcherRecent ? (
                <Badge>Last reported</Badge>
              ) : item.actionable ? (
                <Badge tone="bad">Action needed</Badge>
              ) : (
                <Badge tone="warn">Open</Badge>
              )}
            </div>
            <p>{item.impact}</p>
            {!item.resolvedAt && report.watcherRecent && <p>{item.guidance}</p>}
            <p className="text-muted tabular-nums">
              Started {observed(item.startedAt)} · {item.resolvedAt ? 'Resolved' : 'Updated'}{' '}
              {observed(item.resolvedAt ?? item.updatedAt)} · {elapsed(item.durationSeconds)} ·{' '}
              {item.attempts} recovery {item.attempts === 1 ? 'attempt' : 'attempts'}
            </p>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <Card title="Incidents" bodyClassName="grid gap-4">
      {current.length ? (
        list(current)
      ) : (
        <p className="text-sm text-muted">
          {report.watcherRecent ? 'No open incidents reported.' : 'Current incidents are unknown.'}
        </p>
      )}
      {history.length > 0 && (
        <Disclosure label="Resolved incidents" summary={<Badge>{history.length}</Badge>}>
          {list(history)}
        </Disclosure>
      )}
    </Card>
  );
}

export function SystemHealthPage() {
  const client = useApi();
  const query = useQuery({
    queryKey: ['system', 'health'],
    queryFn: async ({ signal }) =>
      unwrap(
        await client.GET('/system/health', {
          signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
          cache: 'no-store',
        }),
      ),
    retry: false,
    refetchInterval: 15_000,
    staleTime: 30_000,
    gcTime: 0,
  });
  const denied =
    query.error instanceof GraphGoblinApiError && [401, 403].includes(query.error.status);
  const unavailable = query.isError || query.isPaused || (query.data && query.isStale);
  // The supervisor command runs on a Windows gateway: one that reported supervision, or this one.
  const windows = !!query.data?.supervisor || onWindows();
  return (
    <Page>
      <PageHeader
        title="System Health"
        actions={
          // A click during a read joins it rather than starting another.
          <Button variant="outline" onClick={() => void query.refetch({ cancelRefetch: false })}>
            Refresh
          </Button>
        }
      >
        <p className="text-sm text-muted">
          {query.dataUpdatedAt && !denied ? (
            <>Last read {observed(new Date(query.dataUpdatedAt).toISOString())} · </>
          ) : null}
          Checks every 15 seconds
        </p>
      </PageHeader>
      {unavailable ? (
        <Card title="Current health is unknown">
          {denied ? (
            <p>Check your API key and system:read permission.</p>
          ) : (
            <div className="grid gap-2 text-sm">
              <p>Check the gateway connection. This page will retry automatically.</p>
              {windows && (
                <>
                  <p>
                    On the gateway's Windows computer, check the supervisor from the GraphGoblin
                    folder in PowerShell.
                  </p>
                  <code className="wrap-anywhere">
                    ./scripts/gateway.ps1 -Action Status | ConvertTo-Json -Depth 8
                  </code>
                </>
              )}
            </div>
          )}
        </Card>
      ) : query.data ? (
        <>
          <Overview health={query.data} />
          {query.data.supervisor && <Incidents report={query.data.supervisor} />}
        </>
      ) : (
        <p className="text-muted">Checking the gateway…</p>
      )}
    </Page>
  );
}
