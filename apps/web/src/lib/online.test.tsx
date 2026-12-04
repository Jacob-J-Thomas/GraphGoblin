import { GraphGoblinApiError } from '@graphgoblin/api-client';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { act, cleanup, render, renderHook, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { createAppClient } from '../api/context.js';
import { ConnectionNoticeProvider, OfflineBanner } from '../components/layout/index.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { useConnectionStatus } from './online.js';
import {
  getApiOutage,
  markApiUnreachable,
  startReachability,
  subscribeApiRecovery,
  useReachability,
} from './reachability.js';

const cleanups: (() => void)[] = [];
afterEach(() => {
  cleanup();
  for (const stop of cleanups.splice(0)) stop();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each([true, false])(
  'suppresses the browser reconnect flash until the refetch settles (recovered=%s)',
  async (recovered) => {
    vi.useFakeTimers();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const read = vi.fn((): Promise<string> =>
      Promise.reject(GraphGoblinApiError.network('refused')),
    );
    const observer = new QueryObserver(queryClient, { queryKey: ['loops'], queryFn: read });
    const unsubscribe = observer.subscribe(() => undefined);
    await observer.refetch();
    cleanups.push(
      startReachability(queryClient, createAppClient('http://api.test')),
      unsubscribe,
      () => queryClient.clear(),
    );
    const view = renderHook(useConnectionStatus);
    expect(view.result.current).toBe('offline');
    let finish!: () => void;
    read.mockImplementation(
      () =>
        new Promise((resolve, reject) => {
          finish = () =>
            recovered ? resolve('back') : reject(GraphGoblinApiError.network('refused'));
        }),
    );
    online.mockReturnValue(true);
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(view.result.current).toBe('online');
    expect(useReachability.getState().reconnecting).toBe(true);
    await act(async () => {
      finish();
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(view.result.current).toBe(recovered ? 'online' : 'api-unreachable');
    expect(useReachability.getState().reconnecting).toBe(false);
  },
);

it('names API recovery in the API-unreachable banner', () => {
  markApiUnreachable();
  const view = render(
    <ConnectionNoticeProvider>
      <OfflineBanner />
    </ConnectionNoticeProvider>,
  );
  expect(view.getByRole('group', { name: 'Cannot reach the GraphGoblin API' })).toHaveTextContent(
    'resume when the API is reachable again.',
  );
});

it.each(['no demand', 'manual cache'])(
  'keeps a dismissed API outage through %s and failed reconnect, and admits a new proven episode',
  async (hiddenBy) => {
    vi.useFakeTimers();
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const refused = () => GraphGoblinApiError.network('refused');
    const read = vi.fn((): Promise<string> => Promise.reject(refused()));
    const fetch = vi.fn(() => Promise.reject(refused()));
    const first = new QueryObserver(queryClient, { queryKey: ['loops'], queryFn: read });
    const unsubscribe = first.subscribe(() => undefined);
    await first.refetch();
    const recovered = vi.fn();
    cleanups.push(
      startReachability(queryClient, createAppClient('http://api.test', fetch)),
      unsubscribe,
      subscribeApiRecovery(recovered),
      () => queryClient.clear(),
    );
    const view = render(
      <ConnectionNoticeProvider>
        <OfflineBanner />
        <NoticeAnnouncer />
      </ConnectionNoticeProvider>,
    );
    const title = 'Cannot reach the GraphGoblin API';
    const notice = view.getByRole('group', { name: title });
    const episode = getApiOutage();
    const callsBeforeClose = read.mock.calls.length;
    const reachability = useReachability.getState();
    act(() => within(notice).getByRole('button', { name: 'Dismiss notice' }).click());
    expect(view.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(useReachability.getState()).toBe(reachability);
    expect(read).toHaveBeenCalledTimes(callsBeforeClose);
    expect(fetch).not.toHaveBeenCalled();
    expect(recovered).not.toHaveBeenCalled();
    expect(document.querySelector('[data-notice-channel="polite"]')).toBeEmptyDOMElement();

    let active = first;
    await act(async () => {
      if (hiddenBy === 'no demand') unsubscribe();
      else queryClient.setQueryData(['loops'], 'optimistic');
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(useReachability.getState().apiReachable).toBe(true);
    expect(getApiOutage()).toBe(episode);
    await act(async () => {
      if (hiddenBy === 'no demand') {
        active = new QueryObserver(queryClient, { queryKey: ['runs'], queryFn: read });
        cleanups.push(active.subscribe(() => undefined));
      }
      await active.refetch();
    });
    expect(useReachability.getState().apiReachable).toBe(false);
    expect(getApiOutage()).toBe(episode);
    expect(view.queryByRole('group', { name: title })).not.toBeInTheDocument();

    let fail!: () => void;
    read.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(refused());
        }),
    );
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(useReachability.getState().reconnecting).toBe(true);
    expect(view.queryByText('Connection details')).not.toBeInTheDocument();
    await act(async () => {
      fail();
      await vi.advanceTimersByTimeAsync(20);
    });
    expect(useReachability.getState().reconnecting).toBe(false);
    expect(getApiOutage()).toBe(episode);
    expect(view.queryByRole('group', { name: title })).not.toBeInTheDocument();
    expect(view.getByText('Connection details')).toBeInTheDocument();
    expect(recovered).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();

    read.mockResolvedValue('back');
    await act(async () => {
      await active.refetch();
    });
    expect(getApiOutage()).toBeNull();
    expect(recovered).toHaveBeenCalledTimes(1);
    read.mockRejectedValue(refused());
    await act(async () => {
      await active.refetch();
    });
    expect(getApiOutage()).not.toBe(episode);
    expect(view.getAllByRole('group', { name: title })).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(document.querySelectorAll('[data-notice-channel="polite"] > p')).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  },
);

it.each(['refetch cycle', 'five-second cap'])(
  'bounds reconnect grace by the %s even while an unrelated read is slow',
  async (limit) => {
    vi.useFakeTimers();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const refused = () => GraphGoblinApiError.network('refused');
    const read = vi.fn((): Promise<string> => Promise.reject(refused()));
    const loops = new QueryObserver(queryClient, { queryKey: ['loops'], queryFn: read });
    const unsubscribe = loops.subscribe(() => undefined);
    await loops.refetch();
    let finishHarness!: () => void;
    const harness = new QueryObserver(queryClient, {
      queryKey: ['harness'],
      queryFn: () =>
        new Promise<string>((resolve) => {
          finishHarness = () => resolve('ok');
        }),
    });
    cleanups.push(
      startReachability(
        queryClient,
        createAppClient('http://api.test', () => Promise.reject(refused())),
      ),
      unsubscribe,
      harness.subscribe(() => undefined),
      () => queryClient.clear(),
    );
    const view = renderHook(useConnectionStatus);
    let finishRead: () => void = () => undefined;
    if (limit === 'five-second cap') {
      read.mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            finishRead = () => reject(refused());
          }),
      );
    }
    act(() => {
      window.dispatchEvent(new Event('online'));
    });
    expect(view.result.current).toBe('online');
    if (limit === 'five-second cap') {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(4_999);
      });
      expect(view.result.current).toBe('online');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1);
      });
    } else {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
    }
    expect(harness.getCurrentResult().fetchStatus).toBe('fetching');
    expect(view.result.current).toBe('api-unreachable');
    expect(useReachability.getState().reconnecting).toBe(false);
    await act(async () => {
      finishRead();
      finishHarness();
      await vi.advanceTimersByTimeAsync(20);
    });
  },
);
