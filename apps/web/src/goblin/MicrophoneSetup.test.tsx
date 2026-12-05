import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MICROPHONE_CHECK_LIMIT_MS,
  MICROPHONE_DEVICE_KEY,
  MicrophoneController,
} from '../chat/microphone.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { MicrophoneSetup } from './MicrophoneSetup.js';

class Track extends EventTarget {
  readyState = 'live';
  enabled = true;
  muted = false;
  stop = vi.fn(() => {
    this.readyState = 'ended';
  });
}
class Permission extends EventTarget {
  state: PermissionState = 'granted';
}
class Context extends EventTarget {
  static instances: Context[] = [];
  state = 'running';
  samples = 0.5;
  source = { connect: vi.fn(), disconnect: vi.fn() };
  analyser = {
    fftSize: 256,
    disconnect: vi.fn(),
    getFloatTimeDomainData: (target: Float32Array) => target.fill(this.samples),
  };
  createMediaStreamSource = vi.fn(() => this.source);
  createAnalyser = vi.fn(() => this.analyser);
  resume = vi.fn(() => Promise.resolve());
  close = vi.fn(() => {
    this.state = 'closed';
    return Promise.resolve();
  });
  constructor() {
    super();
    Context.instances.push(this);
  }
}
function stream(track: Track): MediaStream {
  return { getTracks: () => [track], getAudioTracks: () => [track] } as unknown as MediaStream;
}
function input(deviceId: string, label: string): MediaDeviceInfo {
  return { kind: 'audioinput', deviceId, label, groupId: '' } as MediaDeviceInfo;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let track: Track;
let permission: Permission;
let devices: EventTarget;
let getUserMedia: ReturnType<
  typeof vi.fn<(constraints: MediaStreamConstraints) => Promise<MediaStream>>
>;
let enumerateDevices: ReturnType<typeof vi.fn<() => Promise<MediaDeviceInfo[]>>>;
let query: ReturnType<typeof vi.fn<() => Promise<PermissionStatus>>>;
let frames: Map<number, FrameRequestCallback>;
let nextFrame: number;
async function settle() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}
function frame() {
  act(() => {
    const callbacks = [...frames.values()];
    frames.clear();
    callbacks.forEach((callback) => callback(0));
  });
}
function mount() {
  return render(
    <StrictMode>
      <NoticeAnnouncer />
      <MicrophoneSetup />
    </StrictMode>,
  );
}
async function start() {
  fireEvent.click(screen.getByRole('button', { name: /^(Check|Retry) microphone$/ }));
  await settle();
}

beforeEach(() => {
  localStorage.clear();
  track = new Track();
  permission = new Permission();
  devices = new EventTarget();
  getUserMedia = vi
    .fn<(constraints: MediaStreamConstraints) => Promise<MediaStream>>()
    .mockResolvedValue(stream(track));
  enumerateDevices = vi
    .fn<() => Promise<MediaDeviceInfo[]>>()
    .mockResolvedValue([input('default', 'System input'), input('desk', 'Desk microphone')]);
  query = vi
    .fn<() => Promise<PermissionStatus>>()
    .mockResolvedValue(permission as PermissionStatus);
  Object.assign(devices, { getUserMedia, enumerateDevices });
  vi.stubGlobal('navigator', { mediaDevices: devices, permissions: { query } });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('fetch', vi.fn());
  Context.instances = [];
  frames = new Map();
  nextFrame = 0;
  vi.stubGlobal(
    'requestAnimationFrame',
    vi.fn((callback: FrameRequestCallback) => {
      frames.set(++nextFrame, callback);
      return nextFrame;
    }),
  );
  vi.stubGlobal(
    'cancelAnimationFrame',
    vi.fn((handle: number) => frames.delete(handle)),
  );
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  const reset = new MicrophoneController();
  reset.selectDevice('');
  reset.dispose();
});

describe('local microphone setup with the real controller', () => {
  it('observes granted permission without capture, writes, network or a readiness claim in Strict Mode', async () => {
    const write = vi.spyOn(Storage.prototype, 'setItem');
    mount();
    await settle();
    expect(screen.getByTestId('microphone-permission')).toHaveTextContent(
      'Browser permission is granted',
    );
    expect(screen.getByTestId('microphone-capture')).toHaveTextContent('not being checked');
    expect(screen.getByRole('combobox', { name: 'Microphone' })).toHaveValue('');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(Context.instances).toHaveLength(0);
    expect(write).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    fireEvent(window, new Event('focus'));
    await act(() => permission.dispatchEvent(new Event('change')));
    expect(getUserMedia).not.toHaveBeenCalled();
    await start();
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: {}, video: false });
    expect(screen.getByTestId('microphone-capture')).toHaveTextContent('Local check is active');
  });

  it('requests permission only from the explicit action, even when observation is unavailable', async () => {
    query.mockRejectedValue(new Error('Not supported'));
    mount();
    await settle();
    expect(screen.getByTestId('microphone-permission')).toHaveTextContent('Permission is unknown');
    expect(screen.queryByText(/Review microphone permission for/)).not.toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
    await start();
    expect(screen.getByTestId('microphone-permission')).toHaveTextContent('Permission is unknown');
    expect(screen.getByTestId('microphone-capture')).toHaveTextContent('Local check is active');
  });

  it('shows prompt as consent needed, not denied', async () => {
    permission.state = 'prompt';
    mount();
    await settle();
    expect(screen.getByTestId('microphone-permission')).toHaveTextContent('has not been granted');
    expect(screen.queryByText(/Review microphone permission for/)).not.toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('uses actual local samples without announcing each meter update or playing them', async () => {
    mount();
    await start();
    const meter = screen.getByRole('meter', { name: 'Local input level' });
    expect(meter).toHaveAttribute('value', '0.5');
    const notice = screen.getByRole('group', { name: 'Microphone notice' });
    const context = Context.instances[0]!;
    context.samples = 0;
    frame();
    expect(meter).toHaveAttribute('value', '0');
    expect(screen.getByRole('group', { name: 'Microphone notice' })).toBe(notice);
    expect(screen.getByText(/Zero can mean silence/)).toBeVisible();
    context.samples = 2;
    frame();
    expect(meter).toHaveAttribute('value', '1');
    expect(meter).not.toHaveAttribute('aria-live');
    expect(context.source.connect).toHaveBeenCalledExactlyOnceWith(context.analyser);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the original report clock through samples and passive permission observations', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    mount();
    await start();
    const notice = screen.getByRole('group', { name: 'Microphone notice' });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    Context.instances[0]!.samples = 0.25;
    frame();
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await act(() => permission.dispatchEvent(new Event('change')));
    await act(() => vi.advanceTimersByTimeAsync(1_999));
    expect(screen.getByRole('group', { name: 'Microphone notice' })).toBe(notice);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(screen.queryByRole('group', { name: 'Microphone notice' })).not.toBeInTheDocument();
    expect(screen.getByTestId('microphone-capture')).toHaveTextContent('Local check is active');
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it('keeps a closed active report closed until a new capture outcome', async () => {
    mount();
    await start();
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Microphone notice' })).getByRole('button', {
        name: 'Dismiss notice',
      }),
    );
    Context.instances[0]!.samples = 0.25;
    frame();
    await act(() => permission.dispatchEvent(new Event('change')));
    expect(screen.queryByRole('group', { name: 'Microphone notice' })).not.toBeInTheDocument();
    expect(screen.getByRole('meter')).toHaveAttribute('value', '0.25');
    expect(getUserMedia).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole('button', { name: 'Stop check' }));
    expect(screen.getByRole('group', { name: 'Microphone notice' })).toHaveTextContent(
      'Local check stopped.',
    );
    getUserMedia.mockResolvedValue(stream(new Track()));
    await start();
    expect(screen.getByRole('group', { name: 'Microphone notice' })).toHaveTextContent(
      'Local check is active',
    );
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('persists only the selected device and changes exact/default choices without capture or mute writes', async () => {
    localStorage.setItem('deliberate-mute', 'true');
    sessionStorage.setItem('unsent-draft', 'keep this');
    const write = vi.spyOn(Storage.prototype, 'setItem');
    mount();
    await settle();
    fireEvent.change(screen.getByRole('combobox', { name: 'Microphone' }), {
      target: { value: 'desk' },
    });
    expect(getUserMedia).not.toHaveBeenCalled();
    await start();
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({
      audio: { deviceId: { exact: 'desk' } },
      video: false,
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'Microphone' }), {
      target: { value: '' },
    });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(screen.getByRole('meter')).toHaveAttribute('value', '0');
    expect(write.mock.calls.every(([key]) => key === MICROPHONE_DEVICE_KEY)).toBe(true);
    expect(localStorage.getItem('deliberate-mute')).toBe('true');
    expect(sessionStorage.getItem('unsent-draft')).toBe('keep this');
  });

  it('retains an unavailable choice, observes reconnection and requires another explicit check', async () => {
    localStorage.setItem(MICROPHONE_DEVICE_KEY, 'missing');
    mount();
    await settle();
    expect(screen.getByRole('combobox')).toHaveValue('missing');
    expect(
      screen.getByRole('option', { name: 'Saved microphone (unavailable)' }),
    ).toBeInTheDocument();
    expect(screen.getByText(/Your choice is retained/)).toBeVisible();
    enumerateDevices.mockResolvedValue([input('missing', 'Reconnected microphone')]);
    await act(() => devices.dispatchEvent(new Event('devicechange')));
    await settle();
    expect(screen.getByRole('option', { name: 'Reconnected microphone' })).toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
    await start();
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({
      audio: { deviceId: { exact: 'missing' } },
      video: false,
    });
  });

  it('retains an unidentified saved choice without asserting device loss when inventory is redacted', async () => {
    permission.state = 'prompt';
    localStorage.setItem(MICROPHONE_DEVICE_KEY, 'desk');
    enumerateDevices.mockResolvedValue([]);
    mount();
    await settle();
    expect(
      screen.getByRole('option', { name: 'Saved microphone (not yet identified)' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Your choice is retained/)).not.toBeInTheDocument();
  });

  it.each([
    ['NotAllowedError', 'access was blocked', true],
    ['SecurityError', 'access was blocked', true],
    ['NotFoundError', 'selected microphone is unavailable', false],
    ['NotReadableError', 'could not be opened', false],
  ])(
    'keeps %s recovery outside a dismissed notice and retries only on a new gesture',
    async (name, message, settings) => {
      getUserMedia.mockRejectedValueOnce(new DOMException('private detail', name));
      mount();
      await start();
      expect(screen.getByTestId('microphone-capture')).toHaveTextContent(message);
      const notice = screen.getByRole('group', { name: 'Microphone notice' });
      const close = within(notice).getByRole('button', { name: 'Dismiss notice' });
      close.focus();
      fireEvent.click(close);
      expect(screen.queryByRole('group', { name: 'Microphone notice' })).not.toBeInTheDocument();
      expect(screen.getByTestId('microphone-capture')).toHaveTextContent(message);
      expect(screen.getByRole('heading', { name: 'Microphone on this device' })).toHaveFocus();
      expect(Boolean(screen.queryByText(/Review microphone permission for/))).toBe(settings);
      if (settings) expect(screen.getByText(window.location.origin)).toBeVisible();
      expect(document.body).not.toHaveTextContent('private detail');
      expect(getUserMedia).toHaveBeenCalledOnce();
      await start();
      expect(getUserMedia).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('microphone-capture')).toHaveTextContent('Local check is active');
    },
  );

  it('keeps permission loss and later restoration distinct from capture or listening', async () => {
    mount();
    await start();
    act(() => {
      permission.state = 'denied';
      permission.dispatchEvent(new Event('change'));
    });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(screen.getByTestId('microphone-permission')).toHaveTextContent('reports denied');
    act(() => {
      permission.state = 'granted';
      permission.dispatchEvent(new Event('change'));
    });
    expect(screen.getByTestId('microphone-capture')).toHaveTextContent('permission changed');
    expect(screen.getByRole('meter')).toHaveAttribute('value', '0');
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it.each(['ended', 'mute', 'devicechange', 'context'])(
    'cleans an interrupted %s check without automatic recovery',
    async (event) => {
      mount();
      await start();
      act(() => {
        if (event === 'context') {
          Context.instances[0]!.state = 'suspended';
          Context.instances[0]!.dispatchEvent(new Event('statechange'));
        } else (event === 'devicechange' ? devices : track).dispatchEvent(new Event(event));
      });
      expect(screen.getByRole('button', { name: 'Retry microphone' })).toBeVisible();
      expect(track.stop).toHaveBeenCalledOnce();
      expect(Context.instances[0]!.close).toHaveBeenCalledOnce();
      expect(frames.size).toBe(0);
      await settle();
      expect(getUserMedia).toHaveBeenCalledOnce();
    },
  );

  it.each(['visibilitychange', 'pagehide'])(
    'stops on %s and stays stopped after return',
    async (event) => {
      mount();
      await start();
      if (event === 'visibilitychange')
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      fireEvent(event === 'pagehide' ? window : document, new Event(event));
      expect(screen.getByTestId('microphone-capture')).toHaveTextContent('view was hidden');
      expect(track.stop).toHaveBeenCalledOnce();
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      fireEvent(document, new Event('visibilitychange'));
      fireEvent(window, new Event('focus'));
      expect(getUserMedia).toHaveBeenCalledOnce();
    },
  );

  it('stops immediately on unmount and closes all local audio resources', async () => {
    const view = mount();
    await start();
    view.unmount();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(Context.instances[0]!.source.disconnect).toHaveBeenCalledOnce();
    expect(Context.instances[0]!.analyser.disconnect).toHaveBeenCalledOnce();
    expect(Context.instances[0]!.close).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
  });

  it('stops from the explicit Stop check action and starts a new check only when asked', async () => {
    mount();
    await start();
    fireEvent.click(screen.getByRole('button', { name: 'Stop check' }));
    expect(screen.getByTestId('microphone-capture')).toHaveTextContent('Local check stopped.');
    expect(screen.getByRole('meter')).toHaveAttribute('value', '0');
    expect(track.stop).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
    expect(getUserMedia).toHaveBeenCalledOnce();
    const nextTrack = new Track();
    getUserMedia.mockResolvedValue(stream(nextTrack));
    await start();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('microphone-capture')).toHaveTextContent('Local check is active');
    expect(nextTrack.stop).not.toHaveBeenCalled();
  });

  it('disposes a pending request and stops its late stream without resurrecting the closed view', async () => {
    const pending = deferred<MediaStream>();
    getUserMedia.mockReturnValueOnce(pending.promise);
    const view = mount();
    await start();
    expect(screen.getByTestId('microphone-capture')).toHaveTextContent('Opening the microphone');
    view.unmount();
    await act(async () => {
      pending.resolve(stream(track));
      await pending.promise;
    });
    await settle();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(Context.instances[0]!.close).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('bounds the active check and leaves an explicit next action', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    mount();
    await start();
    await act(() => vi.advanceTimersByTimeAsync(MICROPHONE_CHECK_LIMIT_MS));
    expect(screen.getByTestId('microphone-capture')).toHaveTextContent(
      '30-second local check has ended',
    );
    expect(screen.getByRole('button', { name: 'Check microphone' })).toBeVisible();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it('shows unsupported access truthfully and leaves text guidance without an ineffective check button', async () => {
    vi.stubGlobal('isSecureContext', false);
    mount();
    await settle();
    expect(screen.getByTestId('microphone-capture')).toHaveTextContent('requires HTTPS');
    expect(screen.queryByRole('button', { name: 'Check microphone' })).not.toBeInTheDocument();
    expect(screen.getByText(/Text chat works without it/)).toBeVisible();
    expect(getUserMedia).not.toHaveBeenCalled();
  });
});
