import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatSurfaceProps } from '../chat/ChatSurface.js';
const surfaces = vi.hoisted(() => vi.fn());
vi.mock('../chat/ChatSurface.js', () => ({
  ChatSurface: (props: ChatSurfaceProps) => {
    surfaces(props);
    return (
      <div>
        Shared chat
        <ButtonForAuth onClick={props.onAuthenticationError} />
      </div>
    );
  },
}));
function ButtonForAuth({ onClick }: { onClick?: (() => void) | undefined }) {
  return <button onClick={onClick}>Simulate lost access</button>;
}
import { GoblinApp } from './GoblinApp.js';
import {
  beginPairing,
  completePairing,
  DEVICE_CREDENTIAL_KEY,
  GOBLIN_CHAT_STORAGE_KEY,
  readDeviceRecord,
} from './credentials.js';

const deviceId = '01ARZ3NDEKTSV4RRFFQ69G5FAV';
function pair() {
  return completePairing(beginPairing('CaseCode', 'Phone'), { deviceId, label: 'Phone' });
}
function session(kind: 'device' | 'gateway' = 'device') {
  return new Response(
    JSON.stringify({
      audience: kind === 'device' ? { kind, deviceId } : { kind },
      label: 'Kitchen tablet',
      readiness: { text: { ready: true }, audio: { ready: false } },
      limits: { maxTextCharacters: 16000, maxAudioBytes: 10485760 },
    }),
  );
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  window.history.replaceState({}, '', '/');
});

describe('standalone Goblin shell', () => {
  it('offers microphone setup only after fresh pairing, keeps Not now usable, and provides later Settings access', async () => {
    const capture = vi.fn();
    const permission = Object.assign(new EventTarget(), { state: 'granted' });
    vi.stubGlobal('navigator', {
      onLine: true,
      userAgent: '',
      mediaDevices: Object.assign(new EventTarget(), {
        getUserMedia: capture,
        enumerateDevices: vi.fn().mockResolvedValue([]),
      }),
      permissions: { query: vi.fn().mockResolvedValue(permission) },
    });
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((url) =>
        Promise.resolve(
          url === '/chat/pairings/claim'
            ? new Response(JSON.stringify({ deviceId, label: 'Microphone phone' }))
            : session(),
        ),
      );
    const view = render(<GoblinApp initialCode={'A'.repeat(43)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser instead' }));
    fireEvent.change(screen.getByLabelText('Device name'), {
      target: { value: 'Microphone phone' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    const offer = await screen.findByRole('dialog', { name: 'Set up your microphone' });
    await waitFor(() =>
      expect(within(offer).getByTestId('microphone-permission')).toHaveTextContent('granted'),
    );
    expect(within(offer).queryByRole('region', { name: 'This device' })).not.toBeInTheDocument();
    expect(capture).not.toHaveBeenCalled();
    const credential = readDeviceRecord();
    sessionStorage.setItem(GOBLIN_CHAT_STORAGE_KEY, 'unsent text');
    localStorage.setItem('deliberate-mute', 'true');
    fireEvent.click(within(offer).getByRole('button', { name: 'Not now' }));
    expect(screen.getByText('Shared chat')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Settings' })).toHaveFocus();
    expect(
      screen.queryByRole('heading', { name: 'Microphone on this device' }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const settings = screen.getByRole('dialog', { name: 'Settings' });
    expect(within(settings).getByRole('heading', { name: 'Gateway' })).toBeVisible();
    const loopEntry = within(settings).getByRole('link', {
      name: 'Find this device’s chat loop on the gateway',
    });
    expect(loopEntry).toHaveAttribute(
      'href',
      `/app/chat/devices#device-${encodeURIComponent(deviceId)}`,
    );
    expect(
      loopEntry.compareDocumentPosition(
        within(settings).getByRole('heading', { name: 'Microphone on this device' }),
      ) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      within(settings).getByRole('heading', { name: 'Microphone on this device' }),
    ).toBeVisible();
    fireEvent.keyDown(settings, { key: 'Escape' });
    expect(screen.getByText('Shared chat')).toBeVisible();
    expect(readDeviceRecord()).toEqual(credential);
    expect(sessionStorage.getItem(GOBLIN_CHAT_STORAGE_KEY)).toBe('unsent text');
    expect(localStorage.getItem('deliberate-mute')).toBe('true');
    expect(capture).not.toHaveBeenCalled();
    expect(
      fetcher.mock.calls.every(
        ([url]) => url === '/chat/pairings/claim' || url === '/chat/session',
      ),
    ).toBe(true);
    view.unmount();
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    expect(
      screen.queryByRole('dialog', { name: 'Set up your microphone' }),
    ).not.toBeInTheDocument();
    expect(capture).not.toHaveBeenCalled();
    expect(fetcher.mock.calls.filter(([url]) => url === '/chat/pairings/claim')).toHaveLength(1);
  });

  it('lets empty paired chat fill the remaining column under the actual header without a notice', async () => {
    pair();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    const header = screen.getByRole('banner');
    const shell = header.parentElement!;
    expect(shell).toHaveClass('flex', 'min-h-dvh', 'flex-col');
    expect(screen.getByText('Shared chat').parentElement).toBe(shell);
    expect(screen.queryByText(/^Paired as/)).not.toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Goblin' })).toHaveFocus();
  });

  it('keeps the fresh pairing notice in the same remaining-space column before chat', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((url) =>
        Promise.resolve(
          url === '/chat/pairings/claim'
            ? new Response(JSON.stringify({ deviceId, label: 'Layout phone' }))
            : session(),
        ),
      );
    render(<GoblinApp initialCode={'A'.repeat(43)} />);
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser instead' }));
    fireEvent.change(await screen.findByLabelText('Device name'), {
      target: { value: 'Layout phone' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    const offer = await screen.findByRole('dialog', { name: 'Set up your microphone' });
    expect(within(offer).getByRole('heading', { name: 'Set up your microphone' })).toHaveFocus();
    fireEvent.click(within(offer).getByRole('button', { name: 'Not now' }));
    const notice = await screen.findByText('Paired as Layout phone.');
    const shell = screen.getByRole('banner').parentElement!;
    expect(shell).toHaveClass('flex', 'min-h-dvh', 'flex-col');
    const notices = screen.getByRole('group', { name: 'Goblin notices' });
    expect(notices).toContainElement(notice);
    expect(notices.parentElement).toBe(shell);
    expect(notices.previousElementSibling).toBe(screen.getByRole('banner'));
    expect(notices.nextElementSibling).toBe(screen.getByText('Shared chat'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Settings' })).toHaveFocus());
    expect(fetcher.mock.calls.filter(([url]) => url === '/chat/pairings/claim')).toHaveLength(1);
  });

  it('captures and immediately scrubs same-tab pairing links without replacing an existing identity', async () => {
    const existing = pair();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    window.history.replaceState({}, '', `/goblin/#pair=${'B'.repeat(43)}`);
    fireEvent(window, new HashChangeEvent('hashchange'));
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('heading', { name: 'This device is already paired' })).toBeVisible();
    expect(readDeviceRecord()).toEqual(existing);
    expect(fetcher.mock.calls.every(([url]) => url === '/chat/session')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Keep current pairing' }));
    await screen.findByText('Shared chat');
  });
  it('captures a same-tab code on the unpaired screen and claims only after a user tap', () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(<GoblinApp initialCode="" />);
    window.history.replaceState({}, '', `/goblin/#pair=${'A'.repeat(43)}`);
    fireEvent(window, new HashChangeEvent('hashchange'));
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('button', { name: 'Pair this browser instead' })).toBeVisible();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('accepts and scrubs a new same-tab link after access was revoked without claiming it', async () => {
    pair();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('{}', { status: 401 }));
    render(<GoblinApp initialCode="" />);
    await screen.findByRole('heading', { name: 'This device no longer has access' });
    window.history.replaceState({}, '', `/goblin/#pair=${'A'.repeat(43)}`);
    fireEvent(window, new HashChangeEvent('hashchange'));
    expect(window.location.hash).toBe('');
    expect(screen.getByRole('button', { name: 'Pair this browser instead' })).toBeVisible();
    expect(readDeviceRecord()).toBeUndefined();
    expect(fetcher.mock.calls.every(([url]) => url === '/chat/session')).toBe(true);
  });
  it('shows pairing without making an unauthenticated session request', () => {
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(<GoblinApp initialCode="" />);
    expect(screen.getByRole('heading')).toHaveTextContent('Pair this device');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('embeds the shared surface using only the separate device token and exact draft key', async () => {
    const device = pair();
    localStorage.setItem('graphgoblin-api-key', 'owner-secret');
    const get = vi.spyOn(Storage.prototype, 'getItem');
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    expect(screen.getByText('Shared chat')).toBeVisible();
    expect(surfaces).toHaveBeenCalledWith(
      expect.objectContaining({ storageKey: GOBLIN_CHAT_STORAGE_KEY }),
    );
    expect(surfaces.mock.lastCall?.[0]).not.toHaveProperty('owner');
    expect(fetcher).toHaveBeenCalledWith(
      '/chat/session',
      expect.objectContaining({ method: 'GET', cache: 'no-store' }),
    );
    expect(new Headers(fetcher.mock.calls[0]?.[1]?.headers).get('authorization')).toBe(
      `Bearer ${device.deviceToken}`,
    );
    expect(get.mock.calls.every(([key]) => key === DEVICE_CREDENTIAL_KEY)).toBe(true);
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Settings' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    expect(screen.getByText('Kitchen tablet')).toBeVisible();
    expect(screen.getByText(window.location.origin)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(surfaces.mock.lastCall?.[0]).toMatchObject({ sessionRefreshKey: 1 });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('dialog', { hidden: true })).not.toHaveAttribute('open');
  });

  it('keeps the header to status and Settings and hands off to this device’s owner Devices row', async () => {
    const device = pair();
    sessionStorage.setItem(GOBLIN_CHAT_STORAGE_KEY, 'kept draft');
    localStorage.setItem('graphgoblin-api-key', 'owner-secret');
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    const prompt = vi.fn(() => Promise.resolve());
    fireEvent(
      window,
      Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt }),
    );
    const header = screen.getByRole('banner');
    const trigger = within(header).getByRole('button', { name: 'Settings' });
    expect(within(header).getAllByRole('button')).toHaveLength(1);
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(trigger).toHaveClass('size-11');
    expect(within(header).getByTestId('goblin-status')).toHaveTextContent('Connected');
    expect(window.location.host).not.toBe('');
    expect(header.textContent).not.toContain(window.location.host);
    expect(document.querySelector('a[href^="/app/"]')).toBeNull();
    fireEvent.click(trigger);
    const settings = screen.getByRole('dialog', { name: 'Settings' });
    const entryName = 'Find this device’s chat loop on the gateway';
    const region = within(settings).getByRole('region', { name: 'This device' });
    expect(within(region).getByText('Kitchen tablet')).toBeVisible();
    const entry = within(region).getByRole('link', { name: entryName });
    const href = `/app/chat/devices#device-${encodeURIComponent(device.deviceId)}`;
    expect(entry).toHaveAttribute('href', href);
    expect(entry).toHaveAttribute('target', '_blank');
    expect(entry).toHaveAttribute('rel', 'noopener noreferrer');
    expect(entry).toHaveAccessibleDescription(/in a new tab, so this chat stays open/);
    expect(href).not.toContain(device.deviceToken);
    expect(href).not.toContain('owner-secret');
    expect(new URL(href, window.location.origin).search).toBe('');
    const gatewayHeading = within(settings).getByRole('heading', { name: 'Gateway' });
    expect(
      entry.compareDocumentPosition(gatewayHeading) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(within(settings).getAllByRole('button', { name: /Install/ })).toHaveLength(1);
    expect(within(settings).getByRole('button', { name: 'Sign out on this device' })).toBeVisible();
    entry.focus();
    expect(entry).toHaveFocus();
    fireEvent.click(within(settings).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(document.querySelector('a[href^="/app/"]')).toBeNull();
    fireEvent.click(trigger);
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    fireEvent(window, new Event('offline'));
    expect(within(settings).queryByRole('link', { name: entryName })).not.toBeInTheDocument();
    expect(
      within(settings).getByText('Reconnect to open the gateway’s Devices page.'),
    ).toBeVisible();
    online.mockReturnValue(true);
    fireEvent(window, new Event('online'));
    expect(within(settings).getByRole('link', { name: entryName })).toBeVisible();
    await waitFor(() => expect(fetcher.mock.calls.length).toBeGreaterThan(1));
    online.mockRestore();
    expect(readDeviceRecord()).toEqual(device);
    expect(sessionStorage.getItem(GOBLIN_CHAT_STORAGE_KEY)).toBe('kept draft');
    expect(localStorage.getItem('graphgoblin-api-key')).toBe('owner-secret');
    expect(prompt).not.toHaveBeenCalled();
    expect(
      fetcher.mock.calls.every(([url, init]) => url === '/chat/session' && init?.method === 'GET'),
    ).toBe(true);
  });

  it('signs out locally after confirmation, clears its own unsent state, and makes no revoke request', async () => {
    pair();
    sessionStorage.setItem(GOBLIN_CHAT_STORAGE_KEY, 'draft');
    localStorage.setItem('owner-key', 'owner-secret');
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out on this device' }));
    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(readDeviceRecord()?.kind).toBe('device');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out on this device' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading')).toHaveTextContent('Pair this device');
    expect(screen.getByText(/Signed out on this device/)).toBeVisible();
    expect(readDeviceRecord()).toBeUndefined();
    expect(sessionStorage.getItem(GOBLIN_CHAT_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem('owner-key')).toBe('owner-secret');
    expect(
      fetcher.mock.calls.every(([url, init]) => url === '/chat/session' && init?.method === 'GET'),
    ).toBe(true);
  });

  it('clears local access and recovery state after a generic 401', async () => {
    pair();
    sessionStorage.setItem(GOBLIN_CHAT_STORAGE_KEY, 'uncertain');
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status: 401 }));
    render(<GoblinApp initialCode="" />);
    expect(
      await screen.findByRole('heading', { name: 'This device no longer has access' }),
    ).toBeVisible();
    expect(readDeviceRecord()).toBeUndefined();
    expect(sessionStorage.getItem(GOBLIN_CHAT_STORAGE_KEY)).toBeNull();
    expect(screen.queryByText('Shared chat')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pair again' }));
    expect(screen.getByRole('heading')).toHaveTextContent('Pair this device');
  });

  it('rejects a gateway audience and receives shared surface authentication errors', async () => {
    pair();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(session('gateway')));
    render(<GoblinApp initialCode="" />);
    expect(
      await screen.findByRole('heading', { name: 'This device no longer has access' }),
    ).toBeVisible();
  });

  it('handles shared surface authentication failure independently of shell status', async () => {
    pair();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    fireEvent.click(screen.getByRole('button', { name: 'Simulate lost access' }));
    expect(screen.getByRole('heading')).toHaveTextContent('This device no longer has access');
  });

  it('preserves credentials through network failure and rechecks only GET on visibility recovery', async () => {
    pair();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('network'))
      .mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await waitFor(() =>
      expect(screen.getByTestId('goblin-status')).toHaveTextContent('Can’t reach gateway'),
    );
    expect(readDeviceRecord()?.kind).toBe('device');
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText('Connected');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });

  it('does not probe while offline and resumes reads after reconnect', async () => {
    pair();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    expect(screen.getAllByText('Offline')[0]).toBeVisible();
    expect(fetcher).not.toHaveBeenCalled();
    online.mockReturnValue(true);
    fireEvent(window, new Event('online'));
    await screen.findByText('Connected');
    online.mockReturnValue(false);
    fireEvent(window, new Event('offline'));
    expect(screen.getAllByText('Offline')[0]).toBeVisible();
  });

  it('follows device credential changes and clears this tab’s draft on another tab’s sign-out', async () => {
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    fireEvent(window, new StorageEvent('storage', { key: 'unrelated' }));
    expect(fetcher).not.toHaveBeenCalled();
    pair();
    fireEvent(window, new StorageEvent('storage', { key: DEVICE_CREDENTIAL_KEY }));
    await screen.findByText('Connected');
    sessionStorage.setItem(GOBLIN_CHAT_STORAGE_KEY, 'draft');
    localStorage.removeItem(DEVICE_CREDENTIAL_KEY);
    fireEvent(window, new StorageEvent('storage', { key: null }));
    expect(screen.getByRole('heading')).toHaveTextContent('Pair this device');
    expect(sessionStorage.getItem(GOBLIN_CHAT_STORAGE_KEY)).toBeNull();
  });

  it('stops using a credential removed in another tab even if this tab cannot clear its draft', async () => {
    pair();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    localStorage.removeItem(DEVICE_CREDENTIAL_KEY);
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('Blocked');
    });
    fireEvent(window, new StorageEvent('storage', { key: DEVICE_CREDENTIAL_KEY }));
    expect(screen.getByRole('heading')).toHaveTextContent('Pair this device');
    expect(screen.getByText(/Allow site storage/)).toBeVisible();
    remove.mockRestore();
  });

  it('permits a new pairing link to replace an existing connection only after a tap', async () => {
    const existing = pair();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((url) =>
        Promise.resolve(
          url === '/chat/pairings/claim'
            ? new Response(JSON.stringify({ deviceId, label: 'New phone' }))
            : session(),
        ),
      );
    render(<GoblinApp initialCode={'B'.repeat(42) + 'A'} />);
    expect(screen.getByRole('heading')).toHaveTextContent('This device is already paired');
    expect(readDeviceRecord()).toEqual(existing);
    fireEvent.click(screen.getByRole('button', { name: 'Sign out and pair' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Pair this browser instead' }));
    await screen.findByLabelText('Device name');
    fireEvent.change(screen.getByLabelText('Device name'), { target: { value: 'New phone' } });
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    await screen.findByText('Shared chat');
    expect(readDeviceRecord()).toMatchObject({ kind: 'device', label: 'New phone' });
    expect(fetcher.mock.calls.some(([url]) => url === '/chat/pairings/claim')).toBe(true);
  });

  it('restores an uncertain enrollment without automatically claiming it', () => {
    beginPairing('CaseCode', 'Phone');
    const fetcher = vi.spyOn(globalThis, 'fetch');
    render(<GoblinApp initialCode="" />);
    expect(screen.getByRole('button', { name: 'Retry pairing' })).toBeVisible();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('offers only real browser installation prompts and explains a failed prompt', async () => {
    pair();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    const prompt = vi.fn(() => Promise.reject(new Error('browser refused')));
    fireEvent(
      window,
      Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt }),
    );
    expect(
      within(screen.getByRole('banner')).queryByRole('button', { name: /Install/ }),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Install Goblin' }));
    expect(
      await screen.findByText('Use your browser’s install option to install Goblin.'),
    ).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    fireEvent(
      window,
      Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt }),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Install Goblin' }));
    await waitFor(() => expect(prompt).toHaveBeenCalledTimes(2));
  });

  it('shows an actionable storage error without using owner credentials', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    render(<GoblinApp initialCode="" />);
    expect(screen.getByText(/Allow site storage/)).toBeVisible();
  });

  it('retains the connection if sign-out cannot remove browser storage', async () => {
    pair();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out on this device' }));
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(screen.getByText(/Allow site storage/)).toBeInTheDocument();
    expect(readDeviceRecord()?.kind).toBe('device');
    remove.mockRestore();
  });

  it('removes the surface on lost access even if local credential removal fails', async () => {
    pair();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Simulate lost access' }));
    expect(screen.getByRole('heading')).toHaveTextContent('This device no longer has access');
    expect(screen.getByText(/Allow site storage/)).toBeVisible();
    remove.mockRestore();
  });

  it('stops pending session updates when unmounted and schedules bounded read retries', async () => {
    vi.useFakeTimers();
    pair();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    const { unmount } = render(<GoblinApp initialCode="" />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(fetcher).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('copies the gateway address with an accessible result and a manual fallback', async () => {
    pair();
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode="" />);
    await screen.findByText('Connected');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
    expect(
      screen.getByText('Couldn’t copy the address. Select it and copy it yourself.'),
    ).toBeVisible();
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
    expect(await screen.findByText('Address copied.')).toBeVisible();
    expect(writeText).toHaveBeenCalledWith(window.location.origin);
    writeText.mockRejectedValue(new Error('denied'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy address' }));
    expect(
      await screen.findByText('Couldn’t copy the address. Select it and copy it yourself.'),
    ).toBeVisible();
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('keeps the current pairing when a new link is declined', async () => {
    const existing = pair();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode={'A'.repeat(43)} />);
    expect(screen.getByRole('heading')).toHaveTextContent('This device is already paired');
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep current pairing' }));
    await screen.findByText('Shared chat');
    expect(readDeviceRecord()).toEqual(existing);
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });

  it('an already paired installed app requires an explicit choice for a new pairing fragment', async () => {
    const existing = pair();
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({ matches: true })),
    );
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    render(<GoblinApp initialCode={'A'.repeat(43)} />);
    expect(screen.getByRole('heading', { name: 'This device is already paired' })).toBeVisible();
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Keep current pairing' }));
    await screen.findByText('Shared chat');
    expect(readDeviceRecord()).toEqual(existing);
    expect(fetcher.mock.calls.every(([, init]) => init?.method === 'GET')).toBe(true);
  });

  it('ignores a session acknowledgement after the shell is unmounted', async () => {
    pair();
    let acknowledge!: (value: Response) => void;
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      () =>
        new Promise((resolve) => {
          acknowledge = resolve;
        }),
    );
    const { unmount } = render(<GoblinApp initialCode="" />);
    unmount();
    await act(async () => {
      acknowledge(session());
      await Promise.resolve();
    });
    expect(screen.queryByText('Shared chat')).not.toBeInTheDocument();
  });
});

/** Real GoblinApp + PairScreen + shared notices; ChatSurface remains the controlled mock above. */
function GoblinNoticeTestShell({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <NoticeAnnouncer />
    </>
  );
}

function renderWithNotices(initialCode = '') {
  // jsdom has no native modal top layer. Model only membership for the shared routing input;
  // this is not native focus containment, inertness or screen-reader evidence.
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
    this: Element,
    selector: string,
  ) {
    if (selector === ':modal') {
      return (
        this instanceof HTMLDialogElement && this.open && this.getAttribute('aria-modal') === 'true'
      );
    }
    return matches.call(this, selector);
  });
  return render(
    <StrictMode>
      <GoblinApp initialCode={initialCode} />
    </StrictMode>,
    { wrapper: GoblinNoticeTestShell },
  );
}

function noticeChannel(kind: 'polite' | 'assertive') {
  const channel = document.querySelector<HTMLElement>(`[data-notice-channel="${kind}"]`);
  if (!channel) throw new Error('The shared notice announcer is missing.');
  return channel;
}

function dismissGoblinNotice(name: string) {
  const close = within(screen.getByRole('group', { name })).getByRole('button', {
    name: 'Dismiss notice',
  });
  close.focus();
  fireEvent.click(close);
}

function captureLink(code: string) {
  window.history.replaceState({}, '', `/goblin/#pair=${code}`);
  fireEvent(window, new HashChangeEvent('hashchange'));
  expect(window.location.hash).toBe('');
}

function noticeClock() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
}

async function advanceNotices(ms: number) {
  await act(() => vi.advanceTimersByTimeAsync(ms));
}

function offerInstall(prompt: () => Promise<void>) {
  fireEvent(
    window,
    Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt }),
  );
}

describe('Goblin caller-owned notice events', () => {
  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('keeps a dismissed sign-out result closed through real keyed pairing-link and form transitions', async () => {
    pair();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    const remove = vi.spyOn(Storage.prototype, 'removeItem');
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderWithNotices();
    await screen.findByText('Connected');
    const prompt = vi.fn(() => Promise.resolve());
    offerInstall(prompt);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out on this device' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    const result = await screen.findByRole('group', { name: 'Device notice' });
    expect(result).toHaveTextContent('Signed out on this device.');
    await waitFor(() =>
      expect(noticeChannel('polite')).toHaveTextContent('Signed out on this device.'),
    );
    const calls = fetcher.mock.calls.length;
    const removals = remove.mock.calls.length;
    dismissGoblinNotice('Device notice');
    expect(screen.getByRole('heading', { name: 'Pair this device' })).toHaveFocus();
    expect(noticeChannel('polite')).toBeEmptyDOMElement();
    for (const code of ['A'.repeat(43), 'B'.repeat(42) + 'A']) {
      captureLink(code);
      expect(
        screen.getByRole('heading', { name: 'Install Goblin, then pair in the app' }),
      ).toBeVisible();
      expect(screen.queryByRole('group', { name: 'Device notice' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Pair this browser instead' }));
      expect(screen.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
      expect(screen.queryByRole('group', { name: 'Device notice' })).not.toBeInTheDocument();
    }
    expect(noticeChannel('polite')).toBeEmptyDOMElement();
    expect(fetcher).toHaveBeenCalledTimes(calls);
    expect(remove).toHaveBeenCalledTimes(removals);
    expect(writeText).not.toHaveBeenCalled();
    expect(prompt).not.toHaveBeenCalled();
    expect(readDeviceRecord()).toBeUndefined();
  });

  it('retains report time and speech identity through Gateway and the existing-pairing screen', async () => {
    noticeClock();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation((url) =>
        Promise.resolve(
          url === '/chat/pairings/claim'
            ? new Response(JSON.stringify({ deviceId, label: 'Layout phone' }))
            : session(),
        ),
      );
    renderWithNotices('A'.repeat(43));
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser instead' }));
    fireEvent.change(screen.getByLabelText('Device name'), {
      target: { value: 'Layout phone' },
    });
    const reportStartedAt = Date.now();
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    await advanceNotices(0);
    expect(screen.getByRole('group', { name: 'Device notice' })).toHaveTextContent(
      'Paired as Layout phone.',
    );
    const offer = screen.getByRole('dialog', { name: 'Set up your microphone' });
    fireEvent.click(within(offer).getByRole('button', { name: /^Not now$/ }));
    // Closing moves the shared live host. Let its channel-restoration task finish, then its
    // separate publication task, before observing speech. Never expose a background notice
    // through the optional modal, and count this elapsed application time below.
    await advanceNotices(0);
    await act(() => vi.advanceTimersToNextTimerAsync());
    expect(Date.now() - reportStartedAt).toBeLessThan(2_000);
    const said = noticeChannel('polite').firstElementChild;
    expect(said).toHaveTextContent('Paired as Layout phone.');
    await advanceNotices(0);
    expect(noticeChannel('polite').firstElementChild).toBe(said);
    const record = readDeviceRecord();
    const calls = fetcher.mock.calls.length;
    await advanceNotices(2_000 - (Date.now() - reportStartedAt));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await advanceNotices(0);
    const modal = screen.getByRole('dialog', { name: 'Settings' });
    expect(within(modal).getByRole('group', { name: 'Device notice' })).toBeVisible();
    expect(noticeChannel('polite').firstElementChild).toBe(said);
    await advanceNotices(2_000);
    fireEvent.click(within(modal).getByRole('button', { name: 'Close' }));
    captureLink('B'.repeat(42) + 'A');
    await advanceNotices(0);
    expect(screen.getByRole('heading', { name: 'This device is already paired' })).toBeVisible();
    expect(noticeChannel('polite').firstElementChild).toBe(said);
    const keep = screen.getByRole('button', { name: 'Keep current pairing' });
    keep.focus();
    await advanceNotices(1_999);
    expect(screen.getByRole('group', { name: 'Device notice' })).toBeVisible();
    await advanceNotices(1);
    expect(screen.queryByRole('group', { name: 'Device notice' })).not.toBeInTheDocument();
    expect(keep).toHaveFocus();
    expect(readDeviceRecord()).toEqual(record);
    expect(fetcher).toHaveBeenCalledTimes(calls);
    expect(fetcher.mock.calls.filter(([url]) => url === '/chat/pairings/claim')).toHaveLength(1);
    expect(noticeChannel('polite')).toBeEmptyDOMElement();
  });

  it('retains storage recovery help after close and treats an explicit later same-text failure as new', async () => {
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('private raw storage detail');
    });
    const fetcher = vi.spyOn(globalThis, 'fetch');
    renderWithNotices();
    const first = screen.getByRole('group', { name: 'Device notice' });
    expect(first).toHaveAttribute('data-notice', 'error');
    await waitFor(() => expect(noticeChannel('assertive')).toHaveTextContent('Allow site storage'));
    const said = noticeChannel('assertive').firstElementChild;
    dismissGoblinNotice('Device notice');
    expect(
      screen.getByText(
        'Pairing needs site storage. Enable it for this site or leave private browsing to continue.',
      ),
    ).toBeVisible();
    captureLink('A'.repeat(43));
    expect(screen.queryByRole('group', { name: 'Device notice' })).not.toBeInTheDocument();
    expect(noticeChannel('assertive')).toBeEmptyDOMElement();
    fireEvent(window, new StorageEvent('storage', { key: DEVICE_CREDENTIAL_KEY }));
    expect(screen.getByRole('group', { name: 'Device notice' })).toHaveTextContent(
      'Allow site storage',
    );
    await waitFor(() => expect(noticeChannel('assertive').childElementCount).toBe(1));
    expect(noticeChannel('assertive').firstElementChild).not.toBe(said);
    expect(document.body).not.toHaveTextContent('private raw storage detail');
    expect(fetcher).not.toHaveBeenCalled();
    expect(get.mock.calls.every(([key]) => key === DEVICE_CREDENTIAL_KEY)).toBe(true);
  });

  it('keeps one outage dismissed across chat, Gateway, replacement and keyed PairScreen until recovery', async () => {
    pair();
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const fetcher = vi.spyOn(globalThis, 'fetch');
    renderWithNotices();
    await waitFor(() => expect(noticeChannel('polite')).toHaveTextContent('You’re offline.'));
    const said = noticeChannel('polite').firstElementChild;
    dismissGoblinNotice('Device connection');
    expect(screen.getByTestId('goblin-status')).toHaveTextContent('Offline');
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('button', { name: 'Check connection' })).toBeDisabled();
    expect(screen.queryByRole('group', { name: 'Device connection' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    captureLink('A'.repeat(43));
    expect(screen.getByRole('heading', { name: 'This device is already paired' })).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Device connection' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Sign out and pair' }));
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    await screen.findByRole('button', { name: 'Pair this browser instead' });
    dismissGoblinNotice('Device notice');
    captureLink('B'.repeat(42) + 'A');
    expect(screen.queryByRole('group', { name: 'Pairing connection' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser instead' }));
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeDisabled();
    expect(screen.getByText('Reconnect to pair.')).toBeVisible();
    expect(noticeChannel('polite')).toBeEmptyDOMElement();
    online.mockReturnValue(true);
    fireEvent(window, new Event('online'));
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeEnabled();
    online.mockReturnValue(false);
    fireEvent(window, new Event('offline'));
    expect(screen.getByRole('group', { name: 'Pairing connection' })).toHaveTextContent(
      'You’re offline.',
    );
    await waitFor(() => expect(noticeChannel('polite').childElementCount).toBe(1));
    expect(noticeChannel('polite').firstElementChild).not.toBe(said);
    expect(screen.getByRole('button', { name: 'Pair this browser' })).toBeDisabled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(readDeviceRecord()).toBeUndefined();
  });

  it('moves one install failure into and out of Gateway, preserves dismissal, and reports a new explicit failure', async () => {
    const record = pair();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderWithNotices();
    await screen.findByText('Connected');
    const prompt = vi.fn(() => Promise.reject(new Error('private installer detail')));
    offerInstall(prompt);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    const modal = screen.getByRole('dialog', { name: 'Settings' });
    fireEvent.click(within(modal).getByRole('button', { name: 'Install Goblin' }));
    const result = await within(modal).findByRole('group', { name: 'Device notice' });
    expect(result).toHaveAttribute('data-notice', 'warning');
    expect(result).toHaveTextContent('Use your browser’s install option to install Goblin.');
    expect(screen.getAllByRole('group', { name: 'Device notice' })).toHaveLength(1);
    expect(
      within(screen.getByRole('group', { name: 'Goblin notices' })).queryByRole('group'),
    ).not.toBeInTheDocument();
    await waitFor(() => expect(noticeChannel('polite').childElementCount).toBe(1));
    const said = noticeChannel('polite').firstElementChild;
    const host = document.querySelector('[data-notice-announcer]');
    expect(modal).toContainElement(host as HTMLElement);
    fireEvent.click(within(modal).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByRole('group', { name: 'Device notice' })).toBeVisible());
    expect(noticeChannel('polite').firstElementChild).toBe(said);
    expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() =>
      expect(within(modal).getByRole('group', { name: 'Device notice' })).toBeVisible(),
    );
    expect(noticeChannel('polite').firstElementChild).toBe(said);
    dismissGoblinNotice('Device notice');
    expect(within(modal).getByRole('heading', { name: 'Settings' })).toHaveFocus();
    expect(within(modal).getByText(window.location.origin)).toBeVisible();
    expect(within(modal).getByText('Kitchen tablet')).toBeVisible();
    expect(within(modal).getByText(/Use your browser’s install option if available/)).toBeVisible();
    fireEvent.click(within(modal).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('group', { name: 'Device notice' })).not.toBeInTheDocument();
    offerInstall(prompt);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(within(modal).getByRole('button', { name: 'Install Goblin' }));
    await within(modal).findByRole('group', { name: 'Device notice' });
    await waitFor(() => expect(noticeChannel('polite').childElementCount).toBe(1));
    expect(noticeChannel('polite').firstElementChild).not.toBe(said);
    const copy = within(modal).getByRole('button', { name: 'Copy address' });
    copy.focus();
    const calls = fetcher.mock.calls.length;
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Device notice' })).getByRole('button', {
        name: 'Dismiss notice',
      }),
    );
    expect(copy).toHaveFocus();
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(writeText).not.toHaveBeenCalled();
    expect(fetcher).toHaveBeenCalledTimes(calls);
    expect(readDeviceRecord()).toEqual(record);
    expect(document.body).not.toHaveTextContent('private installer detail');
    expect(noticeChannel('polite')).toBeEmptyDOMElement();
  });

  it('gives each explicit copy a fresh report and expires only its presentation after six active seconds', async () => {
    noticeClock();
    const record = pair();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    renderWithNotices();
    await advanceNotices(0);
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await advanceNotices(0);
    const modal = screen.getByRole('dialog', { name: 'Settings' });
    const copy = within(modal).getByRole('button', { name: 'Copy address' });
    fireEvent.click(copy);
    await advanceNotices(0);
    const said = noticeChannel('polite').firstElementChild;
    expect(said).toHaveTextContent('Address copied.');
    const calls = fetcher.mock.calls.length;
    dismissGoblinNotice('Gateway notice');
    expect(within(modal).getByRole('heading', { name: 'Settings' })).toHaveFocus();
    expect(writeText).toHaveBeenCalledOnce();
    fireEvent.click(copy);
    await advanceNotices(0);
    const report = screen.getByRole('group', { name: 'Gateway notice' });
    expect(report).toHaveAttribute('data-notice', 'report');
    expect(noticeChannel('polite').firstElementChild).not.toBe(said);
    const second = noticeChannel('polite').firstElementChild;
    await advanceNotices(2_000);
    fireEvent.mouseEnter(report);
    await advanceNotices(20_000);
    expect(report).toBeVisible();
    fireEvent.mouseLeave(report);
    copy.focus();
    await advanceNotices(3_999);
    expect(report).toBeVisible();
    await advanceNotices(1);
    expect(screen.queryByRole('group', { name: 'Gateway notice' })).not.toBeInTheDocument();
    expect(copy).toHaveFocus();
    expect(noticeChannel('polite')).toBeEmptyDOMElement();
    expect(within(modal).getByText(window.location.origin)).toBeVisible();
    expect(
      within(modal).getByText('Select the address to copy it manually if needed.'),
    ).toBeVisible();
    expect(within(modal).getByText('Kitchen tablet')).toBeVisible();
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(fetcher).toHaveBeenCalledTimes(calls);
    expect(readDeviceRecord()).toEqual(record);
    fireEvent.click(copy);
    await advanceNotices(0);
    expect(noticeChannel('polite').firstElementChild).not.toBe(second);
    expect(screen.getByRole('group', { name: 'Gateway notice' })).toHaveTextContent(
      'Address copied.',
    );
    expect(writeText).toHaveBeenCalledTimes(3);
    expect(writeText).toHaveBeenLastCalledWith(window.location.origin);
  });

  it('announces explicit checks, keeps failed guidance dismissible, and does not revive it on GET polling', async () => {
    noticeClock();
    const record = pair();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValue(new Error('private network detail'));
    renderWithNotices();
    await advanceNotices(0);
    expect(screen.getByTestId('goblin-status')).toHaveTextContent('Can’t reach gateway');
    expect(noticeChannel('polite')).toBeEmptyDOMElement();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    await advanceNotices(0);
    expect(screen.getByRole('group', { name: 'Gateway notice' })).toHaveAttribute(
      'data-notice',
      'warning',
    );
    expect(screen.getByRole('group', { name: 'Gateway notice' })).toHaveTextContent(
      'Can’t reach the gateway.',
    );
    const said = noticeChannel('polite').firstElementChild;
    dismissGoblinNotice('Gateway notice');
    const calls = fetcher.mock.calls.length;
    await advanceNotices(4_000);
    expect(fetcher).toHaveBeenCalledTimes(calls + 1);
    expect(screen.queryByRole('group', { name: 'Gateway notice' })).not.toBeInTheDocument();
    expect(noticeChannel('polite')).toBeEmptyDOMElement();
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    await advanceNotices(0);
    expect(screen.getByRole('group', { name: 'Gateway notice' })).toHaveTextContent(
      'Can’t reach the gateway.',
    );
    expect(noticeChannel('polite').firstElementChild).not.toBe(said);
    fetcher.mockImplementation(() => Promise.resolve(session()));
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    await advanceNotices(0);
    expect(screen.getByRole('group', { name: 'Gateway notice' })).toHaveAttribute(
      'data-notice',
      'report',
    );
    expect(screen.getByRole('group', { name: 'Gateway notice' })).toHaveTextContent('Connected.');
    await advanceNotices(6_000);
    expect(screen.queryByRole('group', { name: 'Gateway notice' })).not.toBeInTheDocument();
    expect(screen.getByTestId('goblin-status')).toHaveTextContent('Connected');
    expect(screen.getByRole('button', { name: 'Check connection' })).toBeEnabled();
    expect(readDeviceRecord()).toEqual(record);
    expect(document.body).not.toHaveTextContent('private network detail');
    expect(
      fetcher.mock.calls.every(
        ([url, init]) =>
          url === '/chat/session' &&
          init?.method === 'GET' &&
          init.credentials === 'omit' &&
          init.referrerPolicy === 'no-referrer',
      ),
    ).toBe(true);
  });

  it('withdraws inaccessible credential results on lost access even when storage removal fails', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation((url) =>
      Promise.resolve(
        url === '/chat/pairings/claim'
          ? new Response(JSON.stringify({ deviceId, label: 'Private device' }))
          : session(),
      ),
    );
    renderWithNotices('A'.repeat(43));
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser instead' }));
    fireEvent.change(screen.getByLabelText('Device name'), {
      target: { value: 'Private device' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Pair this browser' }));
    await screen.findByRole('group', { name: 'Device notice' });
    await waitFor(() =>
      expect(noticeChannel('polite')).toHaveTextContent('Paired as Private device.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    const stored = readDeviceRecord();
    if (stored?.kind !== 'device') throw new Error('Missing paired credential');
    const remove = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('private storage detail');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Simulate lost access' }));
    expect(screen.getByRole('heading', { name: 'This device no longer has access' })).toBeVisible();
    expect(screen.queryByText('Shared chat')).not.toBeInTheDocument();
    expect(noticeChannel('polite')).toBeEmptyDOMElement();
    await waitFor(() => expect(noticeChannel('assertive')).toHaveTextContent('Allow site storage'));
    expect(document.body).not.toHaveTextContent(stored.deviceToken);
    expect(document.body).not.toHaveTextContent('Private device');
    expect(document.body).not.toHaveTextContent('private storage detail');
    dismissGoblinNotice('Device notice');
    expect(screen.getByRole('heading', { name: 'This device no longer has access' })).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Pair again' })).toBeEnabled();
    expect(screen.getByText(/pair it again with a new link/)).toBeVisible();
    expect(
      screen.getByText(
        'Pairing needs site storage. Enable it for this site or leave private browsing to continue.',
      ),
    ).toBeVisible();
    expect(readDeviceRecord()).toEqual(stored);
    remove.mockRestore();
  });

  it('stops using a credential if the relevant storage refresh cannot be read', async () => {
    const stored = pair();
    const fetcher = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => Promise.resolve(session()));
    renderWithNotices();
    await screen.findByText('Connected');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });
    fireEvent(window, new StorageEvent('storage', { key: DEVICE_CREDENTIAL_KEY }));
    expect(screen.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
    expect(screen.queryByText('Shared chat')).not.toBeInTheDocument();
    expect(screen.getByRole('group', { name: 'Device notice' })).toHaveAttribute(
      'data-notice',
      'error',
    );
    const calls = fetcher.mock.calls.length;
    fireEvent(document, new Event('visibilitychange'));
    expect(fetcher).toHaveBeenCalledTimes(calls);
    expect(document.body).not.toHaveTextContent(stored.deviceToken);
    expect(noticeChannel('polite')).toBeEmptyDOMElement();
  });

  it('ignores an explicit-check acknowledgement after unmount and releases its announcement host', async () => {
    const record = pair();
    let deferred = false;
    let acknowledge!: (value: Response) => void;
    let signal: AbortSignal | null | undefined;
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => {
      if (!deferred) return Promise.resolve(session());
      signal = init?.signal;
      return new Promise<Response>((resolve) => {
        acknowledge = resolve;
      });
    });
    const view = renderWithNotices();
    await screen.findByText('Connected');
    deferred = true;
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    expect(signal?.aborted).toBe(false);
    const calls = fetcher.mock.calls.length;
    view.unmount();
    expect(signal?.aborted).toBe(true);
    await act(() => {
      acknowledge(session());
      return Promise.resolve();
    });
    expect(document.querySelector('[data-notice-announcer]')).toBeNull();
    expect(document.querySelector('[data-notice]')).toBeNull();
    expect(fetcher).toHaveBeenCalledTimes(calls);
    expect(readDeviceRecord()).toEqual(record);
  });
});
