import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GraphGoblinApiError, type ResponseBody } from '@graphgoblin/api-client';
import { FakeApi, problem, runRecord } from '../__fixtures__/fake-api.js';
import { renderApp, renderWith, type Rendered } from '../__fixtures__/render.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { ShutdownNotice } from './ShutdownNotice.js';

type State = ResponseBody<'/system/shutdown', 'get'>;
function state(phase: State['phase'] = 'awaiting-choice'): State {
  return {
    phase,
    controlToken: `fake-${phase}`,
    graceMs: 300000,
    activeRunIds: ['active-run'],
    unconfirmedRunIds: [],
    choices:
      phase === 'force-failed'
        ? ['force']
        : phase === 'draining' || phase === 'awaiting-choice'
          ? ['wait', 'force']
          : [],
  };
}
function fixture(initial = state()) {
  const api = new FakeApi();
  let current = initial;
  api.override('GET /system/shutdown', () => Response.json(current));
  const run = runRecord();
  run.pinned.name = 'Named loop';
  api.override('GET /runs/:id', () => Response.json(run));
  api.override('POST /system/shutdown', (call) => {
    current = state((call.body as { action: string }).action === 'wait' ? 'draining' : 'forcing');
    return Response.json(current, { status: 202 });
  });
  return {
    api,
    change: (next: State) => {
      current = next;
    },
  };
}

describe('gateway shutdown notice', () => {
  it('is absent while running and observes without sending actions', async () => {
    const { api } = fixture(state('running'));
    const view = renderWith(<ShutdownNotice />, '/', api);
    await waitFor(() => expect(api.callsTo('GET', '/system/shutdown')).toHaveLength(1));
    expect(screen.queryByRole('region', { name: 'Gateway shutdown' })).not.toBeInTheDocument();
    view.unmount();
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it.each([
    ['draining', 'Gateway is draining'],
    ['awaiting-choice', 'Gateway is draining'],
    ['forcing', 'Gateway is force stopping'],
    ['drain-failed', 'Gateway drain failed'],
    ['force-failed', 'Force stop failed'],
    ['ready', 'Gateway is stopping'],
    ['stopped', 'Gateway stopped or disconnected'],
    ['exiting', 'Gateway is exiting after failed cleanup'],
  ] as const)('explains phase %s', async (phase, title) => {
    const current = state(phase);
    if (phase.endsWith('failed')) current.error = 'Cleanup failed; ownership retained.';
    const { api } = fixture(current);
    renderWith(<ShutdownNotice />, '/', api);
    expect(await screen.findByRole('heading', { name: title })).toBeInTheDocument();
    if (!['ready', 'stopped', 'exiting'].includes(phase)) {
      expect(await screen.findByRole('link', { name: 'Named loop — active-run' })).toHaveAttribute(
        'href',
        '/runs/active-run',
      );
      expect(screen.getByText(/Independent starts are refused/)).toBeInTheDocument();
    }
    if (phase === 'awaiting-choice')
      expect(screen.getByText(/grace period elapsed/)).toBeInTheDocument();
    if (phase === 'force-failed')
      expect(screen.getByText(/store lock stays for reclamation/)).toBeInTheDocument();
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it('keeps waiting once and shows the gateway phase without a local deadline', async () => {
    const user = userEvent.setup();
    const { api } = fixture();
    renderWith(<ShutdownNotice />, '/', api);
    await user.click(await screen.findByRole('button', { name: 'Keep waiting' }));
    expect(await screen.findByText(/Waiting never starts a browser countdown/)).toBeInTheDocument();
    expect(api.callsTo('POST', '/system/shutdown').map((call) => call.body)).toEqual([
      { action: 'wait' },
    ]);
  });

  it('requires confirmation naming interrupted work and uncertain effects; dismissal sends nothing', async () => {
    const user = userEvent.setup();
    const { api } = fixture();
    renderWith(<ShutdownNotice />, '/', api);
    await user.click(await screen.findByRole('button', { name: 'Force stop' }));
    const dialog = screen.getByRole('dialog');
    expect(
      await within(dialog).findByRole('link', { name: 'Named loop — active-run' }),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/External effects may be uncertain/)).toBeInTheDocument();
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'Go back' }));
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Force stop' }));
    await user.click(screen.getByRole('button', { name: 'Confirm force stop' }));
    expect(
      await screen.findByRole('heading', { name: 'Gateway is force stopping' }),
    ).toBeInTheDocument();
    expect(api.callsTo('POST', '/system/shutdown').map((call) => call.body)).toEqual([
      { action: 'force' },
    ]);
    expect(
      api.callsTo('POST', '/system/shutdown')[0]?.headers.get('x-graphgoblin-shutdown-token'),
    ).toBe('fake-awaiting-choice');
  });

  it('requires fresh confirmation when another tab reports failed cleanup', async () => {
    const user = userEvent.setup();
    const { api, change } = fixture();
    const view = renderWith(<ShutdownNotice />, '/', api);
    await user.click(await screen.findByRole('button', { name: 'Force stop' }));
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    change(state('force-failed'));
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    await screen.findByRole('button', { name: 'Force exit' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Force exit' }));
    await user.click(screen.getByRole('button', { name: 'Confirm force exit' }));
    expect(
      api.callsTo('POST', '/system/shutdown')[0]?.headers.get('x-graphgoblin-shutdown-token'),
    ).toBe('fake-force-failed');
  });

  it('requires fresh confirmation after a gateway incarnation change even in the same phase', async () => {
    const user = userEvent.setup();
    const { api, change } = fixture();
    const view = renderWith(<ShutdownNotice />, '/', api);
    await user.click(await screen.findByRole('button', { name: 'Force stop' }));
    change({ ...state(), controlToken: 'new-gateway-token' });
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it('keeps keyboard focus on the notice after a sent choice, and on the page when the notice leaves', async () => {
    const user = userEvent.setup();
    const { api, change } = fixture();
    const view = renderWith(
      <>
        <h1>Loops</h1>
        <ShutdownNotice />
      </>,
      '/',
      api,
    );
    await user.click(await screen.findByRole('button', { name: 'Force stop' }));
    await user.click(screen.getByRole('button', { name: 'Confirm force stop' }));
    const forcing = await screen.findByRole('heading', { name: 'Gateway is force stopping' });
    expect(document.activeElement).toBe(forcing);
    change(state('draining'));
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    await user.click(await screen.findByRole('button', { name: 'Keep waiting' }));
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: 'Gateway is draining' }),
    );
    // The gateway is running again: the notice leaves and focus goes to the page heading.
    change(state('running'));
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Gateway shutdown' })).not.toBeInTheDocument(),
    );
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Loops' }));
  });

  it('leaves focus alone when the notice leaves without having held it', async () => {
    const { api, change } = fixture();
    const view = renderWith(
      <>
        <h1>Loops</h1>
        <ShutdownNotice />
      </>,
      '/',
      api,
    );
    await screen.findByRole('button', { name: 'Force stop' });
    expect(document.activeElement).toBe(document.body);
    change(state('running'));
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Gateway shutdown' })).not.toBeInTheDocument(),
    );
    expect(document.activeElement).toBe(document.body);
  });

  it('keeps keyboard focus on the notice when a newer state replaces an open confirmation', async () => {
    const user = userEvent.setup();
    const { api, change } = fixture();
    const view = renderWith(<ShutdownNotice />, '/', api);
    await user.click(await screen.findByRole('button', { name: 'Force stop' }));
    change({ ...state('draining'), controlToken: 'after-another-wait' });
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: 'Gateway is draining' }),
    );
    // Ordinary dismissal still returns focus to the opener.
    await user.click(screen.getByRole('button', { name: 'Force stop' }));
    await user.click(screen.getByRole('button', { name: 'Go back' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Force stop' }));
  });

  it('refuses malformed shutdown snapshots rather than sending an unguarded choice', async () => {
    const { api } = fixture();
    const malformed: Partial<State> = state();
    delete malformed.controlToken;
    api.override('GET /system/shutdown', () => Response.json(malformed));
    renderWith(<ShutdownNotice />, '/', api);
    expect(
      await screen.findByRole('heading', { name: 'Cannot read gateway shutdown state' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Force stop' })).not.toBeInTheDocument();
  });

  it('offers a further confirmed force after failed cleanup and explains lock reclamation', async () => {
    const user = userEvent.setup();
    const { api } = fixture(state('force-failed'));
    api.override('POST /system/shutdown', () => Response.json(state('exiting'), { status: 202 }));
    renderWith(<ShutdownNotice />, '/', api);
    await user.click(await screen.findByRole('button', { name: 'Force exit' }));
    expect(
      within(screen.getByRole('dialog')).getByText(/lock stays for next-start reclamation/),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirm force exit' }));
    expect(
      await screen.findByRole('heading', { name: 'Gateway is exiting after failed cleanup' }),
    ).toBeInTheDocument();
  });

  it('shows 409 current state from a stale second tab without repeating the action', async () => {
    const user = userEvent.setup();
    const { api, change } = fixture();
    const a = renderWith(<ShutdownNotice />, '/', api);
    const b = renderWith(<ShutdownNotice />, '/', api);
    await within(a.container).findByRole('button', { name: 'Keep waiting' });
    await within(b.container).findByRole('button', { name: 'Keep waiting' });
    // Another control won the transition while this tab still displays its prior snapshot.
    change(state('forcing'));
    api.override('POST /system/shutdown', () => Response.json(state('forcing'), { status: 409 }));
    await user.click(within(b.container).getByRole('button', { name: 'Keep waiting' }));
    expect(
      await within(b.container).findByText(/Shutdown changed in another tab/),
    ).toBeInTheDocument();
    expect(
      within(b.container).getByRole('heading', { name: 'Gateway is force stopping' }),
    ).toBeInTheDocument();
    await act(() => a.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    expect(
      await within(a.container).findByRole('heading', { name: 'Gateway is force stopping' }),
    ).toBeInTheDocument();
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(1);
  });

  it('shows running truthfully when a stale choice meets a restarted gateway', async () => {
    const user = userEvent.setup();
    const { api, change } = fixture();
    renderWith(<ShutdownNotice />, '/', api);
    await screen.findByRole('button', { name: 'Keep waiting' });
    change(state('running'));
    api.override('POST /system/shutdown', () => Response.json(state('running'), { status: 409 }));
    await user.click(screen.getByRole('button', { name: 'Keep waiting' }));
    expect(await screen.findByRole('heading', { name: 'Gateway is running' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Force stop' })).not.toBeInTheDocument();
  });

  it('stops shutdown polling after connection closure and allows an explicit read to recover', async () => {
    const user = userEvent.setup();
    const { api } = fixture();
    const view = renderWith(<ShutdownNotice />, '/', api);
    await screen.findByRole('button', { name: 'Keep waiting' });
    api.override('GET /system/shutdown', () => {
      throw new TypeError('connection reset');
    });
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    expect(
      await screen.findByRole('heading', { name: 'Gateway stopped or disconnected' }),
    ).toBeInTheDocument();
    const count = api.callsTo('GET', '/system/shutdown').length;
    await new Promise((done) => setTimeout(done, 2100));
    expect(api.callsTo('GET', '/system/shutdown')).toHaveLength(count);
    api.override('GET /system/shutdown', () => Response.json(state('running')));
    await user.click(screen.getByRole('button', { name: 'Check gateway state' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Gateway shutdown' })).not.toBeInTheDocument(),
    );
  });

  it('reports a stopped or disconnected gateway when a quick drain finishes between status polls', async () => {
    const { api } = fixture(state('running'));
    const view = renderWith(<ShutdownNotice />, '/', api);
    await waitFor(() =>
      expect(view.queryClient.getQueryData<State>(['gateway-shutdown'])?.phase).toBe('running'),
    );
    api.override('GET /system/shutdown', () => {
      throw new TypeError('listener already closed');
    });
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    expect(
      await screen.findByRole('heading', { name: 'Gateway stopped or disconnected' }),
    ).toBeInTheDocument();
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it('observes connection closure after readiness rather than staying at stopping forever', async () => {
    const { api } = fixture(state('ready'));
    renderWith(<ShutdownNotice />, '/', api);
    await screen.findByRole('heading', { name: 'Gateway is stopping' });
    api.override('GET /system/shutdown', () => {
      throw new TypeError('listener closed');
    });
    expect(
      await screen.findByRole(
        'heading',
        { name: 'Gateway stopped or disconnected' },
        { timeout: 4000 },
      ),
    ).toBeInTheDocument();
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it('does not retry an action whose network outcome is unknown', async () => {
    const user = userEvent.setup();
    const { api } = fixture();
    api.override('POST /system/shutdown', () => {
      throw new TypeError('lost response');
    });
    renderWith(<ShutdownNotice />, '/', api);
    await user.click(await screen.findByRole('button', { name: 'Keep waiting' }));
    expect(await screen.findByText(/action outcome is unknown/)).toBeInTheDocument();
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(1);
  });

  it('explains refused actions without claiming an unknown outcome', async () => {
    const user = userEvent.setup();
    const { api } = fixture();
    api.override('POST /system/shutdown', () => problem(403, 'FORBIDDEN'));
    renderWith(<ShutdownNotice />, '/', api);
    await user.click(await screen.findByRole('button', { name: 'Keep waiting' }));
    expect(await screen.findByText(/Actions require system:write permission/)).toBeInTheDocument();
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(1);
  });

  it('stays absent for a key that cannot read shutdown state while the gateway runs', async () => {
    const { api } = fixture(state('running'));
    api.override('GET /system/shutdown', () => problem(403, 'FORBIDDEN'));
    renderWith(<ShutdownNotice />, '/', api);
    await waitFor(() => expect(api.callsTo('GET', '/system/shutdown')).toHaveLength(1));
    expect(screen.queryByRole('region', { name: 'Gateway shutdown' })).not.toBeInTheDocument();
  });

  it('shows read failures and retains identities when names cannot be read', async () => {
    const { api } = fixture(state('draining'));
    api.override('GET /runs/:id', () => problem(403, 'FORBIDDEN'));
    const view = renderWith(<ShutdownNotice />, '/', api);
    expect(await screen.findByRole('link', { name: 'active-run' })).toHaveAttribute(
      'href',
      '/runs/active-run',
    );
    api.override('GET /system/shutdown', () => problem(403, 'FORBIDDEN'));
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    expect(
      await screen.findByRole('heading', { name: 'Cannot read gateway shutdown state' }),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Force stop' })).not.toBeInTheDocument();
  });

  it('explains empty work and unconfirmed identities', async () => {
    const current = state('draining');
    current.activeRunIds = [];
    const { api } = fixture(current);
    const view = renderWith(<ShutdownNotice />, '/', api);
    expect(await screen.findByText(/No active run identities reported/)).toBeInTheDocument();
    current.unconfirmedRunIds = ['unconfirmed-run'];
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    expect(await screen.findByRole('link', { name: /unconfirmed-run/ })).toBeInTheDocument();
  });

  it('persists across app navigation and sends no action on navigation or unmount', async () => {
    const user = userEvent.setup();
    const { api } = fixture(state('draining'));
    const view = renderApp('/loops', api);
    await screen.findByRole('heading', { name: 'Gateway is draining' });
    await user.click(screen.getByRole('link', { name: 'Events' }));
    expect(screen.getByRole('heading', { name: 'Gateway is draining' })).toBeInTheDocument();
    view.unmount();
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });
});

describe('one closing-listener status observation', () => {
  const closingBody = {
    error: 'Service Unavailable',
    message: 'Service Unavailable',
    statusCode: 503,
  };
  const closing = () => Response.json(closingBody, { status: 503 });
  const advance = (milliseconds: number) => act(() => vi.advanceTimersByTimeAsync(milliseconds));
  const reads = (view: Rendered) => view.api.callsTo('GET', '/system/shutdown').length;
  async function observe(view: Rendered, handler: () => Response) {
    view.api.override('GET /system/shutdown', handler);
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    await advance(0);
  }
  async function mount(initial = state('draining')) {
    const { api } = fixture(initial);
    const view = renderWith(<ShutdownNotice />, '/', api);
    await advance(0);
    expect(view.queryClient.getQueryData(['gateway-shutdown'])).toEqual(initial);
    return view;
  }
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('keeps the closing 503 unavailable, observes transport closure once at two seconds, then stops', async () => {
    const view = await mount();
    let calls = 0;
    await observe(view, () => {
      if (++calls === 1) return closing();
      throw new TypeError('actual listener closed');
    });
    expect(
      screen.getByRole('heading', { name: 'Cannot read gateway shutdown state' }),
    ).toBeVisible();
    expect(screen.queryByText('Gateway stopped or disconnected')).not.toBeInTheDocument();
    expect(view.queryClient.getQueryState(['gateway-shutdown'])?.error).toMatchObject({
      status: 503,
      code: 'HTTP_503',
    });
    expect(view.queryClient.getQueryData(['gateway-shutdown'])).toEqual(state('draining'));
    expect(screen.queryByRole('button', { name: 'Keep waiting' })).not.toBeInTheDocument();
    expect(reads(view)).toBe(2);
    await advance(1999);
    expect(reads(view)).toBe(2);
    await advance(1);
    expect(reads(view)).toBe(3);
    // TanStack batches the resulting render on a zero-delay task after the read settles.
    await advance(1);
    expect(screen.getByRole('heading', { name: 'Gateway stopped or disconnected' })).toBeVisible();
    expect(reads(view)).toBe(3);
    await advance(6000);
    expect(reads(view)).toBe(3);
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it('does not replenish the allowance after repeated 503 or a component remount', async () => {
    let remount: () => void = () => {
      throw new Error('Observer is not mounted');
    };
    function Observer() {
      const [generation, setGeneration] = useState(0);
      remount = () => setGeneration((value) => value + 1);
      return <ShutdownNotice key={generation} />;
    }
    const { api } = fixture(state('draining'));
    const view = renderWith(<Observer />, '/', api);
    await advance(0);
    await observe(view, closing);
    await advance(2000);
    expect(reads(view)).toBe(3);
    await advance(6000);
    expect(reads(view)).toBe(3);
    act(() => remount());
    await advance(0);
    const afterMount = reads(view);
    expect(afterMount).toBeLessThanOrEqual(4);
    await advance(6000);
    expect(reads(view)).toBe(afterMount);
    expect(
      screen.getByRole('heading', { name: 'Cannot read gateway shutdown state' }),
    ).toBeVisible();
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it('does not rearm stale data after another observation error', async () => {
    const view = await mount();
    await observe(view, () => problem(500, 'OTHER_FAILURE'));
    await observe(view, closing);
    const count = reads(view);
    await advance(6000);
    expect(reads(view)).toBe(count);
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it.each([
    ['ordinary problem', { status: 503, code: 'UNAVAILABLE' }, 503],
    ['extra field', { ...closingBody, extra: true }, 503],
    ['different message', { ...closingBody, message: 'Try later' }, 503],
    ['array body', [closingBody], 503],
    ['null body', null, 503],
    ['text body', 'Service Unavailable', 503],
    ['different status', closingBody, 500],
  ] as const)('stops on %s instead of treating it as closing', async (_name, body, status) => {
    const view = await mount();
    await observe(view, () => Response.json(body, { status }));
    const count = reads(view);
    await advance(6000);
    expect(reads(view)).toBe(count);
    expect(
      screen.getByRole('heading', { name: 'Cannot read gateway shutdown state' }),
    ).toBeVisible();
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it('does not qualify a closing body while the last validated phase is running', async () => {
    const view = await mount(state('running'));
    await observe(view, closing);
    await advance(6000);
    expect(reads(view)).toBe(2);
    expect(
      screen.getByRole('heading', { name: 'Cannot read gateway shutdown state' }),
    ).toBeVisible();
  });

  it('never resumes polling after an observed stop for a later closing 503', async () => {
    const view = await mount(state('stopped'));
    await observe(view, closing);
    expect(reads(view)).toBe(2);
    await advance(6000);
    expect(reads(view)).toBe(2);
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it('does not qualify a closing body without a prior snapshot', async () => {
    const api = new FakeApi();
    api.override('GET /system/shutdown', closing);
    const view = renderWith(<ShutdownNotice />, '/', api);
    await advance(6000);
    expect(reads(view)).toBe(1);
    expect(
      screen.getByRole('heading', { name: 'Cannot read gateway shutdown state' }),
    ).toBeVisible();
  });

  it('refuses an unknown phase rather than retaining it as a qualifying snapshot', async () => {
    const api = new FakeApi();
    api.override('GET /system/shutdown', () => Response.json({ ...state(), phase: 'unknown' }));
    const view = renderWith(<ShutdownNotice />, '/', api);
    await advance(0);
    expect(view.queryClient.getQueryData(['gateway-shutdown'])).toBeUndefined();
    await observe(view, closing);
    const count = reads(view);
    await advance(6000);
    expect(reads(view)).toBe(count);
  });

  it.each([401, 403, 500, 'malformed'] as const)(
    'stops when the single follow-up returns %s',
    async (outcome) => {
      const view = await mount();
      let count = 0;
      await observe(view, () => {
        if (++count === 1) return closing();
        return outcome === 'malformed'
          ? Response.json({ ...state('draining'), controlToken: '' })
          : problem(outcome, 'REFUSED');
      });
      await advance(2000);
      expect(reads(view)).toBe(3);
      const error = view.queryClient.getQueryState(['gateway-shutdown'])?.error;
      if (outcome !== 'malformed') {
        expect(error).toBeInstanceOf(GraphGoblinApiError);
        expect(error).toMatchObject({ status: outcome });
      }
      await advance(6000);
      expect(reads(view)).toBe(3);
      expect(
        screen.getByRole('heading', { name: 'Cannot read gateway shutdown state' }),
      ).toBeVisible();
      expect(screen.queryByRole('button', { name: 'Force stop' })).not.toBeInTheDocument();
      expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
    },
  );

  it.each(['running', 'forcing'] as const)(
    'adopts a validated %s follow-up with its new control token',
    async (phase) => {
      const view = await mount(state('ready'));
      const next = { ...state(phase), controlToken: 'new-incarnation-token' };
      let count = 0;
      await observe(view, () => (++count === 1 ? closing() : Response.json(next)));
      await advance(2000);
      expect(view.queryClient.getQueryData(['gateway-shutdown'])).toEqual(next);
      await advance(1);
      if (phase === 'running')
        expect(screen.queryByRole('region', { name: 'Gateway shutdown' })).not.toBeInTheDocument();
      else {
        expect(screen.getByRole('heading', { name: 'Gateway is force stopping' })).toBeVisible();
        // A genuinely new valid observation can qualify a later closing response.
        await observe(view, closing);
        const before = reads(view);
        await advance(2000);
        expect(reads(view)).toBe(before + 1);
        await advance(6000);
        expect(reads(view)).toBe(before + 1);
      }
      expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
    },
  );

  it('accepts the validated current state of a guarded 409 without replaying the action', async () => {
    const view = await mount(state('awaiting-choice'));
    const current = { ...state('forcing'), controlToken: 'after-another-control' };
    view.api.override('POST /system/shutdown', () => Response.json(current, { status: 409 }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep waiting' }));
    await advance(0);
    expect(view.queryClient.getQueryData(['gateway-shutdown'])).toEqual(current);
    await observe(view, closing);
    const count = reads(view);
    await advance(2000);
    expect(reads(view)).toBe(count + 1);
    await advance(6000);
    expect(reads(view)).toBe(count + 1);
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(1);
    expect(
      view.api.callsTo('POST', '/system/shutdown')[0]!.headers.get('x-graphgoblin-shutdown-token'),
    ).toBe('fake-awaiting-choice');
  });
});

describe('shared shutdown presentation and durable context', () => {
  const advance = (milliseconds: number) => act(() => vi.advanceTimersByTimeAsync(milliseconds));
  const region = () => screen.getByRole('region', { name: 'Gateway shutdown' });
  const notice = (name: string) => within(region()).getByRole('group', { name });
  const announcement = (prefix: string) =>
    [...document.querySelectorAll('[data-notice-channel] p')].find((node) =>
      node.textContent?.startsWith(prefix),
    );
  async function mount(initial = state('draining')) {
    const { api, change } = fixture(initial);
    const view = renderWith(
      <>
        <h1>Loops</h1>
        <ShutdownNotice />
        <NoticeAnnouncer />
      </>,
      '/',
      api,
    );
    await advance(1);
    return { ...view, change };
  }
  async function refresh(view: Rendered) {
    await act(() => view.queryClient.invalidateQueries({ queryKey: ['gateway-shutdown'] }));
    await advance(1);
  }
  async function close(name: string) {
    const button = within(notice(name)).getByRole('button', { name: 'Dismiss notice' });
    act(() => button.focus());
    fireEvent.click(button);
    await advance(0);
  }
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it.each(['draining', 'awaiting-choice', 'force-failed'] as const)(
    'keeps the real %s choice untimed and without a close control',
    async (phase) => {
      const view = await mount(state(phase));
      expect(notice('Shutdown choice')).toHaveAttribute('data-notice', 'decision');
      expect(
        within(notice('Shutdown choice')).queryByRole('button', { name: 'Dismiss notice' }),
      ).not.toBeInTheDocument();
      const words = announcement('Shutdown choice.');
      expect(words).toBeDefined();
      await advance(12_000);
      expect(notice('Shutdown choice')).toBeVisible();
      expect(announcement('Shutdown choice.')).toBe(words);
      expect(
        screen.getByRole('button', {
          name: phase === 'force-failed' ? 'Force exit' : 'Force stop',
        }),
      ).toBeEnabled();
      expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
      expect(region().querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
      expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
    },
  );

  it('closes failed-cleanup prose silently without clearing the observation, work or recovery help', async () => {
    const initial = {
      ...state('drain-failed'),
      unconfirmedRunIds: ['unconfirmed-run'],
      error: 'Cleanup failed; ownership retained.',
    };
    const view = await mount(initial);
    await advance(6001);
    expect(notice('Shutdown cleanup needs inspection')).toHaveAttribute('data-notice', 'error');
    const reads = view.api.callsTo('GET', '/system/shutdown').length;
    const snapshot = view.queryClient.getQueryData(['gateway-shutdown']);
    const words = announcement('Shutdown cleanup needs inspection');
    await close('Shutdown cleanup needs inspection');
    expect(within(region()).queryByRole('group')).not.toBeInTheDocument();
    expect(words?.isConnected).toBe(false);
    expect(document.querySelector('[data-notice-announcer]')?.textContent).toBe('');
    expect(screen.getByRole('heading', { name: 'Gateway drain failed' })).toBeVisible();
    expect(within(region()).getByText(/listener, store and lock remain held/)).toBeVisible();
    expect(within(region()).getByText('Cleanup failed; ownership retained.')).toBeVisible();
    expect(
      within(region()).getByText(/No shutdown action will be retried automatically/),
    ).toBeVisible();
    expect(within(region()).getByRole('link', { name: /active-run/ })).toHaveAttribute(
      'href',
      '/runs/active-run',
    );
    expect(within(region()).getByRole('link', { name: /unconfirmed-run/ })).toHaveAttribute(
      'href',
      '/runs/unconfirmed-run',
    );
    expect(region()).toContainElement(document.activeElement as HTMLElement);
    expect(view.queryClient.getQueryData(['gateway-shutdown'])).toBe(snapshot);
    expect(view.api.callsTo('GET', '/system/shutdown')).toHaveLength(reads);
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it('keeps dismissal through same-entry polls and starts a new occurrence for a new phase token', async () => {
    const view = await mount(state('forcing'));
    const words = announcement('Shutdown in progress');
    await close('Shutdown in progress');
    view.change({ ...state('forcing'), activeRunIds: ['later-child'] });
    await refresh(view);
    expect(within(region()).queryByRole('group')).not.toBeInTheDocument();
    expect(within(region()).getByRole('link', { name: /later-child/ })).toBeInTheDocument();
    expect(announcement('Shutdown in progress')).toBeUndefined();
    view.change({ ...state('forcing'), controlToken: 'next-incarnation-forcing' });
    await refresh(view);
    expect(notice('Shutdown in progress')).toBeVisible();
    expect(announcement('Shutdown in progress')).toBeDefined();
    expect(announcement('Shutdown in progress')).not.toBe(words);
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it('keeps disconnected work and Check reachable after close, and reports a fresh explicit failed check', async () => {
    const view = await mount({ ...state('draining'), unconfirmedRunIds: ['unconfirmed-run'] });
    view.api.override('GET /system/shutdown', () => {
      throw new TypeError('connection reset');
    });
    await refresh(view);
    const before = view.api.callsTo('GET', '/system/shutdown').length;
    const snapshot = view.queryClient.getQueryData(['gateway-shutdown']);
    const words = announcement('Shutdown connection closed');
    await close('Shutdown connection closed');
    expect(screen.getByRole('heading', { name: 'Gateway stopped or disconnected' })).toBeVisible();
    expect(within(region()).getByText(/Last observed state: Gateway is draining/)).toBeVisible();
    expect(within(region()).getByText(/may have stopped/)).toBeVisible();
    expect(within(region()).getByRole('link', { name: /active-run/ })).toBeInTheDocument();
    expect(within(region()).getByRole('link', { name: /unconfirmed-run/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check gateway state' })).toBeEnabled();
    await advance(6001);
    expect(view.api.callsTo('GET', '/system/shutdown')).toHaveLength(before);
    expect(view.queryClient.getQueryData(['gateway-shutdown'])).toBe(snapshot);
    fireEvent.click(screen.getByRole('button', { name: 'Check gateway state' }));
    await advance(1);
    expect(view.api.callsTo('GET', '/system/shutdown')).toHaveLength(before + 1);
    expect(notice('Shutdown connection closed')).toBeVisible();
    expect(announcement('Shutdown connection closed')).not.toBe(words);
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it.each([401, 403])(
    'keeps system:read recovery after closing a %s observation error',
    async (status) => {
      const view = await mount();
      view.api.override('GET /system/shutdown', () => problem(status, 'REFUSED'));
      await refresh(view);
      const before = view.api.callsTo('GET', '/system/shutdown').length;
      await close('Shutdown status unavailable');
      expect(
        within(region()).getByText(/Check the connection and system:read permission/),
      ).toBeVisible();
      expect(screen.getByRole('button', { name: 'Check gateway state' })).toBeEnabled();
      expect(screen.queryByRole('button', { name: 'Force stop' })).not.toBeInTheDocument();
      expect(view.api.callsTo('GET', '/system/shutdown')).toHaveLength(before);
      expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
    },
  );

  it.each(['unknown', 401, 403] as const)(
    'keeps the durable %s action outcome when its error notice closes',
    async (outcome) => {
      const view = await mount();
      view.api.override('POST /system/shutdown', () => {
        if (outcome === 'unknown') throw new TypeError('lost response');
        return problem(outcome, 'REFUSED');
      });
      fireEvent.click(screen.getByRole('button', { name: 'Keep waiting' }));
      await advance(1);
      const reads = view.api.callsTo('GET', '/system/shutdown').length;
      const snapshot = view.queryClient.getQueryData(['gateway-shutdown']);
      await close(outcome === 'unknown' ? 'Shutdown outcome unknown' : 'Shutdown action refused');
      expect(
        within(region()).getByText(
          outcome === 'unknown'
            ? /Last shutdown action: outcome unknown/
            : /Acting on shutdown requires system:write permission/,
        ),
      ).toBeVisible();
      expect(
        within(region()).getByText(/No shutdown action will be retried automatically/),
      ).toBeVisible();
      expect(view.queryClient.getQueryData(['gateway-shutdown'])).toBe(snapshot);
      expect(view.api.callsTo('GET', '/system/shutdown')).toHaveLength(reads);
      expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(1);
      expect(
        view.api
          .callsTo('POST', '/system/shutdown')[0]
          ?.headers.get('x-graphgoblin-shutdown-token'),
      ).toBe('fake-draining');
    },
  );

  it('expires only confirmed-stopped prose while preserving terminal truth and stopped polling', async () => {
    const view = await mount(state('stopped'));
    expect(notice('Gateway confirmed stopped')).toHaveAttribute('data-notice', 'report');
    const reads = view.api.callsTo('GET', '/system/shutdown').length;
    await advance(6001);
    expect(within(region()).queryByRole('group')).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Gateway stopped or disconnected' })).toBeVisible();
    expect(within(region()).getByText(/gateway confirmed that it stopped/)).toBeVisible();
    expect(
      within(region()).getByText(/No shutdown action will be retried automatically/),
    ).toBeVisible();
    expect(view.queryClient.getQueryData<State>(['gateway-shutdown'])?.phase).toBe('stopped');
    expect(view.api.callsTo('GET', '/system/shutdown')).toHaveLength(reads);
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });

  it('retains report time and speech identity through a real confirmation presentation handoff', async () => {
    // jsdom has no native top layer. Supply modal membership only, not native focus/speech proof.
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector) {
      if (selector === ':modal')
        return (
          this instanceof HTMLDialogElement &&
          this.open &&
          this.getAttribute('aria-modal') === 'true'
        );
      return matches.call(this, selector);
    });
    const view = await mount();
    const next = { ...state('draining'), controlToken: 'after-another-control' };
    view.change(next);
    view.api.override('POST /system/shutdown', () => Response.json(next, { status: 409 }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep waiting' }));
    await advance(1);
    const words = announcement('Shutdown state changed');
    expect(words).toBeDefined();
    await advance(2000);
    fireEvent.click(screen.getByRole('button', { name: 'Force stop' }));
    await advance(1);
    const dialog = screen.getByRole('dialog', { name: 'Force stop active work?' });
    expect(within(dialog).getByRole('button', { name: 'Confirm force stop' })).toBeEnabled();
    expect(
      within(region()).queryByRole('group', { name: 'Shutdown choice' }),
    ).not.toBeInTheDocument();
    expect(
      within(region()).queryByRole('group', { name: 'Shutdown state changed' }),
    ).not.toBeInTheDocument();
    await advance(10_000);
    expect(dialog).toBeInTheDocument();
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Go back' }));
    await advance(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Force stop' })).toHaveFocus();
    expect(notice('Shutdown state changed')).toBeVisible();
    expect(announcement('Shutdown state changed')).toBe(words);
    await advance(3000);
    expect(notice('Shutdown state changed')).toBeVisible();
    await advance(1001);
    expect(
      within(region()).queryByRole('group', { name: 'Shutdown state changed' }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Gateway is draining' })).toBeVisible();
    expect(view.queryClient.getQueryData(['gateway-shutdown'])).toEqual(next);
    expect(within(region()).queryByText(/Shutdown changed in another tab/)).not.toBeInTheDocument();
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(1);
  });

  it.each([
    ['confirmed stop', 'expires'],
    ['confirmed stop', 'closes'],
    ['lost connection', 'closes'],
  ] as const)(
    'keeps one final heading after a %s notice %s, with distinct durable detail',
    async (outcome, ending) => {
      const stopped = outcome === 'confirmed stop';
      const name = stopped ? 'Gateway confirmed stopped' : 'Shutdown connection closed';
      const heading = { name: 'Gateway stopped or disconnected' };
      const view = await mount(state('ready'));
      // Whichever read ends observation, a stop or a closed listener, gives the same heading.
      if (stopped) view.change(state('stopped'));
      else
        view.api.override('GET /system/shutdown', () => {
          throw new TypeError('listener closed');
        });
      await refresh(view);
      expect(screen.getByRole('heading', heading)).toBeVisible();
      expect(notice(name)).toHaveAttribute('data-notice', stopped ? 'report' : 'warning');
      const reads = view.api.callsTo('GET', '/system/shutdown').length;
      if (!stopped) {
        await advance(6001);
        expect(notice(name)).toBeVisible();
      }
      if (ending === 'closes') await close(name);
      await advance(6001);
      expect(within(region()).queryByRole('group')).not.toBeInTheDocument();
      expect(screen.getByRole('heading', heading)).toBeVisible();
      expect(
        within(region()).getByText(
          stopped
            ? /gateway confirmed that it stopped/
            : /connection closed; the gateway may have stopped/,
        ),
      ).toBeVisible();
      expect(
        within(region()).queryByText(stopped ? /may have stopped/ : /confirmed that it stopped/),
      ).not.toBeInTheDocument();
      expect(view.queryClient.getQueryData<State>(['gateway-shutdown'])?.phase).toBe(
        stopped ? 'stopped' : 'ready',
      );
      expect(view.api.callsTo('GET', '/system/shutdown')).toHaveLength(reads);
      expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
    },
  );

  it('pauses a report while hovered or focused without changing its durable result', async () => {
    const view = await mount(state('stopped'));
    const report = notice('Gateway confirmed stopped');
    const snapshot = view.queryClient.getQueryData(['gateway-shutdown']);
    fireEvent.mouseEnter(report);
    await advance(10_000);
    expect(report).toBeVisible();
    act(() => within(report).getByRole('button', { name: 'Dismiss notice' }).focus());
    fireEvent.mouseLeave(report);
    await advance(10_000);
    expect(report).toBeVisible();
    act(() => screen.getByRole('heading', { name: 'Gateway stopped or disconnected' }).focus());
    await advance(6001);
    expect(within(region()).queryByRole('group')).not.toBeInTheDocument();
    expect(view.queryClient.getQueryData(['gateway-shutdown'])).toBe(snapshot);
    expect(screen.getByRole('heading', { name: 'Gateway stopped or disconnected' })).toHaveFocus();
  });

  it('shows a new same-text failure only after another explicit shutdown action', async () => {
    const view = await mount();
    view.api.override('POST /system/shutdown', () => {
      throw new TypeError('lost response');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Keep waiting' }));
    await advance(1);
    const words = announcement('Shutdown outcome unknown');
    expect(words).toBeDefined();
    await close('Shutdown outcome unknown');
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Keep waiting' }));
    await advance(1);
    expect(notice('Shutdown outcome unknown')).toBeVisible();
    expect(announcement('Shutdown outcome unknown')).not.toBe(words);
    expect(view.api.callsTo('POST', '/system/shutdown')).toHaveLength(2);
    expect(view.api.callsTo('POST', '/system/shutdown').map((call) => call.body)).toEqual([
      { action: 'wait' },
      { action: 'wait' },
    ]);
  });
});

describe('shutdown notice route ownership', () => {
  it('keeps optional prose dismissed while the stable observer survives app navigation', async () => {
    const user = userEvent.setup();
    const { api } = fixture(state('forcing'));
    const view = renderApp('/loops', api);
    const report = await screen.findByRole('group', { name: 'Shutdown in progress' });
    await user.click(within(report).getByRole('button', { name: 'Dismiss notice' }));
    await user.click(screen.getByRole('link', { name: 'Events' }));
    expect(screen.getByTestId('location')).toHaveTextContent('/events');
    expect(screen.queryByRole('group', { name: 'Shutdown in progress' })).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Gateway is force stopping' })).toBeInTheDocument();
    expect(view.queryClient.getQueryData<State>(['gateway-shutdown'])?.controlToken).toBe(
      'fake-forcing',
    );
    expect(api.callsTo('POST', '/system/shutdown')).toHaveLength(0);
  });
});
