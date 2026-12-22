import type { ResponseBody } from '@graphgoblin/api-client';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FakeApi } from '../__fixtures__/fake-api.js';
import { renderApp } from '../__fixtures__/render.js';
import { formatDateTime } from '../lib/utils.js';

type Health = ResponseBody<'/system/health', 'get'>;
const base: Health = {
  state: 'Healthy',
  phase: 'running',
  worker: 'idle',
  store: 'ok',
  safeToDrain: true,
  work: { running: 0, queued: 0, waiting: 0, paused: 0, uncertain: 0 },
  integrations: { ollama: 'off', pendingWebhooks: 0, pendingEvents: 0 },
};
const incident = {
  attempts: 2,
  durationSeconds: 65,
  actionable: true,
  code: 'retry-limit',
  startedAt: '2026-11-07T00:00:00Z',
  updatedAt: '2026-11-07T00:01:05Z',
  resolvedAt: null,
  impact: 'Gateway work may be unavailable.',
  guidance: 'Check the launcher and gateway logs. Automatic recovery is rate limited.',
};
const supervisor: NonNullable<Health['supervisor']> = {
  state: 'Degraded',
  code: 'retry-limit',
  adapter: 'Waiting',
  watcherRecent: true,
  checkedAt: '2026-11-07T00:01:05Z',
  lastReadyAt: '2026-11-06T23:59:59Z',
  current: incident,
  external: {
    ...incident,
    code: 'adapter',
    impact: 'Integration admission is held.',
    guidance: 'Check the configured integration and its pending work.',
    actionable: false,
  },
  history: [{ ...incident, code: 'absent', resolvedAt: incident.updatedAt }],
};

function fixture(initial: Health) {
  const api = new FakeApi();
  let data = Response.json(initial);
  api.override('GET /system/health', () => data.clone());
  renderApp('/system/health', api);
  return {
    api,
    setResponse: (value: Response) => {
      data = value;
    },
    refresh: async () => userEvent.setup().click(screen.getByRole('button', { name: 'Refresh' })),
  };
}

describe('System Health', () => {
  it('observes only, leaves unobserved supervision unknown and links to runs', async () => {
    const { api } = fixture(base);
    const gateway = within(await screen.findByRole('region', { name: 'Gateway' }));
    expect(
      screen.getByRole('link', { name: 'System Health', current: 'page' }),
    ).toBeInTheDocument();
    expect(gateway.getByText('Healthy')).toBeInTheDocument();
    expect(gateway.getByText('Readable')).toBeInTheDocument();
    expect(gateway.getByText('idle')).toBeInTheDocument();
    expect(screen.getByText('No supervisor report is available.')).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Integrations' })).getByText('Unknown'),
    ).toBeInTheDocument();
    expect(screen.queryByText(/No open incidents/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View runs' })).toHaveAttribute('href', '/runs');
    expect(api.callsTo('GET', '/system/health')).toHaveLength(1);
    expect(api.calls.every((c) => c.method === 'GET')).toBe(true);
  });
  it('separates a working gateway, integration delay and actionable recovery with bounded history', async () => {
    const { api } = fixture({ ...base, supervisor });
    const area = within(await screen.findByRole('region', { name: 'Incidents' }));
    expect(screen.getByText('Healthy')).toBeInTheDocument();
    expect(screen.getByText('Degraded')).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Supervisor' })).getByText(
        formatDateTime(supervisor.checkedAt),
      ),
    ).toBeInTheDocument();
    expect(area.getByText('Action needed')).toBeInTheDocument();
    expect(area.getByText('Open')).toBeInTheDocument();
    expect(area.getByText(incident.guidance)).toBeInTheDocument();
    expect(area.getByText('Integration admission is held.')).toBeInTheDocument();
    expect(area.getAllByText(/1m 5s · 2 recovery attempts/).length).toBeGreaterThan(0);
    const history = area.getByRole('button', { name: /Resolved incidents/ });
    expect(history).toHaveAttribute('aria-expanded', 'false');
    await userEvent.setup().click(history);
    expect(area.getByRole('heading', { name: 'Gateway absent' })).toBeVisible();
    expect(api.calls.every((c) => c.method === 'GET')).toBe(true);
  });
  it('bounds history and never prints unknown reason codes or diagnostics', async () => {
    const history = Array.from({ length: 36 }, (_, index) => ({
      ...incident,
      code: 'secret value',
      diagnostic: 'secret value',
      startedAt: new Date(Date.parse(incident.startedAt) - index * 1000).toISOString(),
      resolvedAt: incident.updatedAt,
    }));
    fixture({ ...base, supervisor: { ...supervisor, code: 'secret value', history } });
    const area = within(await screen.findByRole('region', { name: 'Incidents' }));
    await userEvent.setup().click(area.getByRole('button', { name: /Resolved incidents/ }));
    expect(area.getAllByRole('heading', { name: 'Unknown incident' })).toHaveLength(32);
    expect(screen.queryByText(/secret value/)).not.toBeInTheDocument();
  });
  it.each([
    ['web-stale', 'Web app out of date'],
    ['launch-failed', 'Gateway launch failed'],
    ['control-missing', 'Supervision folder missing'],
  ])('names the %s reason', async (code, label) => {
    fixture({
      ...base,
      supervisor: { ...supervisor, code, current: { ...incident, code }, external: null },
    });
    const card = within(await screen.findByRole('region', { name: 'Supervisor' }));
    expect(card.getByText(label)).toBeInTheDocument();
    expect(
      within(screen.getByRole('region', { name: 'Incidents' })).getByRole('heading', {
        name: label,
      }),
    ).toBeInTheDocument();
  });
  it('never presents a stale watcher or old guidance as current', async () => {
    fixture({ ...base, supervisor: { ...supervisor, watcherRecent: false } });
    expect(await screen.findByText('The last supervisor check is stale.')).toBeInTheDocument();
    expect(screen.queryByText('Degraded')).not.toBeInTheDocument();
    expect(screen.queryByText('Action needed')).not.toBeInTheDocument();
    expect(screen.queryByText(incident.guidance)).not.toBeInTheDocument();
    expect(screen.getAllByText('Last reported')).toHaveLength(2);
    expect(
      within(screen.getByRole('region', { name: 'Integrations' })).getByText('Unknown'),
    ).toBeInTheDocument();
  });
  it('does not render zero placeholders when the store cannot be read', async () => {
    fixture({ ...base, state: 'Blocked', store: 'error', safeToDrain: false });
    expect(await screen.findByText('Unavailable')).toBeInTheDocument();
    const work = within(screen.getByRole('region', { name: 'Work' }));
    expect(work.getAllByText('Unknown')).toHaveLength(5);
    expect(screen.queryByText('0')).not.toBeInTheDocument();
  });
  it('withdraws a previous reading on failed refresh, hides raw responses and recovers without writes', async () => {
    const { api, refresh, setResponse } = fixture(base);
    await screen.findByText('Healthy');
    const error = (status: number) =>
      Response.json({ status, code: 'ERROR', detail: 'secret value' }, { status });
    setResponse(error(503));
    await refresh();
    expect(await screen.findByText(/Check the gateway connection/)).toBeInTheDocument();
    expect(screen.queryByText('Healthy')).not.toBeInTheDocument();
    expect(screen.queryByText(/secret value/)).not.toBeInTheDocument();
    setResponse(error(403));
    await refresh();
    expect(await screen.findByText(/system:read/)).toBeInTheDocument();
    expect(screen.queryByText(/secret value/)).not.toBeInTheDocument();
    setResponse(
      Response.json({
        ...base,
        supervisor: {
          ...supervisor,
          state: 'Healthy',
          code: 'ready',
          current: null,
          external: null,
        },
      }),
    );
    await refresh();
    expect(await screen.findByText('No open incidents reported.')).toBeInTheDocument();
    expect(api.callsTo('GET', '/system/health')).toHaveLength(4);
    expect(api.calls.every((c) => c.method === 'GET')).toBe(true);
  });
  it('offers the PowerShell check only for a Windows gateway', async () => {
    const unavailable = Response.json({ status: 503, code: 'ERROR' }, { status: 503 });
    const other = fixture(base);
    await screen.findByText('Healthy');
    other.setResponse(unavailable.clone());
    await other.refresh();
    expect(await screen.findByText(/Check the gateway connection/)).toBeInTheDocument();
    expect(screen.queryByText(/gateway.ps1/)).not.toBeInTheDocument();
    cleanup();

    const supervised = fixture({ ...base, supervisor });
    await screen.findByRole('region', { name: 'Supervisor' });
    supervised.setResponse(unavailable.clone());
    await supervised.refresh();
    expect(await screen.findByText(/gateway.ps1/)).toBeInTheDocument();
    cleanup();

    const platform = vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
    try {
      const local = fixture(base);
      await screen.findByText('Healthy');
      local.setResponse(unavailable.clone());
      await local.refresh();
      expect(await screen.findByText(/gateway.ps1/)).toBeInTheDocument();
    } finally {
      platform.mockRestore();
    }
  });
  it('keeps Refresh available during a read and joins it', async () => {
    const { api, refresh } = fixture(base);
    await screen.findByText('Healthy');
    const pending: (() => void)[] = [];
    api.override(
      'GET /system/health',
      () => new Promise<Response>((resolve) => pending.push(() => resolve(Response.json(base)))),
    );
    await refresh();
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    await refresh();
    for (const release of pending) release();
    await waitFor(() => expect(screen.getByText('Healthy')).toBeInTheDocument());
    expect(pending).toHaveLength(1);
    expect(api.callsTo('GET', '/system/health')).toHaveLength(2);
  });
  it('names uncertain work among the reasons for a degraded gateway', async () => {
    fixture({
      ...base,
      state: 'Blocked',
      work: { ...base.work, uncertain: 1 },
      supervisor: { ...supervisor, state: 'Degraded', code: 'dependency', current: null },
    });
    const card = within(await screen.findByRole('region', { name: 'Supervisor' }));
    expect(card.getByText('Waiting on a dependency or uncertain work')).toBeInTheDocument();
  });
});
