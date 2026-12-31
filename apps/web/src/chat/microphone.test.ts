import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MicrophoneController,
  claimMicrophoneCapture,
  microphoneCaptureCrossTabAvailable,
  type MicrophoneCaptureLease,
  MICROPHONE_CHECK_LIMIT_MS,
  MICROPHONE_DEVICE_KEY,
  MICROPHONE_SETUP_TIMEOUT_MS,
  selectedMicrophoneDevice,
} from './microphone.js';
import { addChatUpdateLock, removeChatUpdateLock } from '../pwa/chat-update-lock.js';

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
  static initialState = 'running';
  static resumeAudio = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
  state = Context.initialState;
  source = { connect: vi.fn(), disconnect: vi.fn() };
  samples = [0];
  analyser = {
    fftSize: 256,
    disconnect: vi.fn(),
    getFloatTimeDomainData: vi.fn((target: Float32Array) => {
      for (let i = 0; i < target.length; i++) target[i] = this.samples[i % this.samples.length]!;
    }),
  };
  createMediaStreamSource = vi.fn(() => this.source);
  createAnalyser = vi.fn(() => this.analyser);
  resume = Context.resumeAudio;
  close = vi.fn(() => {
    this.state = 'closed';
    return Promise.resolve();
  });
  constructor() {
    super();
    Context.instances.push(this);
  }
}
function stream(input: Track): MediaStream {
  return { getTracks: () => [input], getAudioTracks: () => [input] } as unknown as MediaStream;
}
function input(deviceId: string, label = deviceId): MediaDeviceInfo {
  return { kind: 'audioinput', deviceId, label, groupId: '' } as MediaDeviceInfo;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
async function settle() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}
const controllers: MicrophoneController[] = [];
function controller() {
  const value = new MicrophoneController();
  controllers.push(value);
  return value;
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
function frame() {
  const callbacks = [...frames.values()];
  frames.clear();
  callbacks.forEach((callback) => callback(0));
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
    .mockResolvedValue([input('default'), input('desk', 'Desk microphone')]);
  query = vi
    .fn<() => Promise<PermissionStatus>>()
    .mockResolvedValue(permission as PermissionStatus);
  Object.assign(devices, { getUserMedia, enumerateDevices });
  vi.stubGlobal('navigator', { mediaDevices: devices, permissions: { query } });
  vi.stubGlobal('isSecureContext', true);
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('fetch', vi.fn());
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
  Context.instances = [];
  Context.initialState = 'running';
  Context.resumeAudio = vi.fn<() => Promise<void>>().mockResolvedValue(undefined);
});
afterEach(() => {
  controllers.forEach((value) => value.dispose());
  controllers.length = 0;
  removeChatUpdateLock('microphone-test');
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  // Clear any intentionally unpersisted selection left by a storage-failure scenario.
  const reset = new MicrophoneController();
  reset.selectDevice('');
  reset.dispose();
  localStorage.clear();
});

describe('explicit local microphone checks', () => {
  it('constructs and observes permission/devices without capture, audio activation, storage writes or network', async () => {
    const save = vi.spyOn(Storage.prototype, 'setItem');
    const value = controller();
    expect(query).not.toHaveBeenCalled();
    await value.refresh();
    expect(value.getSnapshot()).toMatchObject({ status: 'idle', permission: 'granted', level: 0 });
    expect(value.getSnapshot().devices).toEqual([
      { deviceId: '', label: 'System default' },
      { deviceId: 'desk', label: 'Desk microphone' },
    ]);
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(Context.instances).toHaveLength(0);
    expect(save).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('uses system default constraints and reads a real RMS level from the same silent-output stream', async () => {
    const value = controller();
    const changed = vi.fn();
    const unsubscribe = value.subscribe(changed);
    await value.start();
    const context = Context.instances[0]!;
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: {}, video: false });
    expect(context.createMediaStreamSource).toHaveBeenCalledWith(
      await getUserMedia.mock.results[0]!.value,
    );
    expect(context.source.connect).toHaveBeenCalledExactlyOnceWith(context.analyser);
    expect(value.getSnapshot()).toMatchObject({ status: 'active', level: 0 });
    context.samples = [0.5, -0.5];
    frame();
    expect(value.getSnapshot().level).toBe(0.5);
    context.samples = [2, -2];
    frame();
    expect(value.getSnapshot().level).toBe(1);
    context.samples = [0];
    frame();
    expect(value.getSnapshot().level).toBe(0);
    value.stop();
    expect(value.getSnapshot()).toMatchObject({ status: 'stopped', level: 0 });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
    expect(context.source.disconnect).toHaveBeenCalledOnce();
    expect(context.analyser.disconnect).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
    unsubscribe();
    const count = changed.mock.calls.length;
    value.stop();
    expect(changed).toHaveBeenCalledTimes(count);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('reuses a saved exact device without inventing setup completion and changes selection without capturing', async () => {
    localStorage.setItem(MICROPHONE_DEVICE_KEY, 'desk');
    localStorage.setItem('unrelated-mute', 'true');
    const value = controller();
    expect(value.getSnapshot().selectedDeviceId).toBe('desk');
    await value.refresh();
    expect(value.getSnapshot().selectionAvailable).toBe(true);
    await value.start();
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({
      audio: { deviceId: { exact: 'desk' } },
      video: false,
    });
    value.selectDevice('default');
    expect(track.stop).toHaveBeenCalledOnce();
    expect(value.getSnapshot()).toMatchObject({
      status: 'stopped',
      selectedDeviceId: '',
      level: 0,
    });
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(localStorage.getItem('unrelated-mute')).toBe('true');
    expect(localStorage.length).toBe(2);
  });

  it('keeps an explicit selection usable when storage writes or the storage accessor throw', async () => {
    const value = controller();
    const save = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    value.selectDevice('desk');
    expect(selectedMicrophoneDevice()).toBe('desk');
    save.mockRestore();
    vi.stubGlobal('localStorage', undefined);
    expect(controller().getSnapshot().selectedDeviceId).toBe('desk');
    await value.start();
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: { deviceId: { exact: 'desk' } },
      video: false,
    });
  });

  it('keeps permission unknown when passive permission observation is unsupported, including after successful capture', async () => {
    query.mockRejectedValue(new TypeError('microphone permission query unsupported'));
    const value = controller();
    await value.refresh();
    await value.start();
    await settle();
    expect(value.getSnapshot()).toMatchObject({
      permission: 'unknown',
      status: 'active',
      level: 0,
    });
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it.each([
    'NotAllowedError',
    'SecurityError',
    'NotReadableError',
    'NotFoundError',
    'OverconstrainedError',
  ])(
    'reports %s without guessing OS denial versus browser permission and permits an explicit retry',
    async (name) => {
      const value = controller();
      getUserMedia.mockRejectedValueOnce(new DOMException('no', name));
      await value.start();
      expect(value.getSnapshot()).toMatchObject({
        status: 'error',
        level: 0,
        permission: 'unknown',
      });
      const error = value.getSnapshot().error!;
      expect(error.kind).toBe(
        ['NotAllowedError', 'SecurityError'].includes(name)
          ? 'blocked'
          : ['NotFoundError', 'OverconstrainedError'].includes(name)
            ? 'missing'
            : 'unavailable',
      );
      expect(Context.instances[0]!.close).toHaveBeenCalledOnce();
      await value.start();
      expect(value.getSnapshot().status).toBe('active');
    },
  );

  it.each(['insecure', 'capture', 'audio', 'animation'])(
    'does not request permission when %s support is absent',
    async (missing) => {
      if (missing === 'insecure') vi.stubGlobal('isSecureContext', false);
      if (missing === 'capture') vi.stubGlobal('navigator', {});
      if (missing === 'audio') vi.stubGlobal('AudioContext', undefined);
      if (missing === 'animation') vi.stubGlobal('requestAnimationFrame', undefined);
      const value = controller();
      await value.start();
      expect(value.getSnapshot()).toMatchObject({
        supported: false,
        status: 'unsupported',
        level: 0,
      });
      expect(value.getSnapshot().error!.message).toMatch(/text still works/);
      expect(getUserMedia).not.toHaveBeenCalled();
    },
  );

  it('cancels promptly, stops a late stream and keeps pending permission exclusive until it settles', async () => {
    const pending = deferred<MediaStream>();
    getUserMedia.mockReturnValueOnce(pending.promise);
    const value = controller();
    const other = controller();
    const starting = value.start();
    value.stop();
    await starting;
    await other.start();
    expect(other.getSnapshot().error!.kind).toBe('busy');
    expect(getUserMedia).toHaveBeenCalledOnce();
    pending.resolve(stream(track));
    await settle();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(value.getSnapshot()).toMatchObject({ status: 'stopped', level: 0 });
    expect(frames.size).toBe(0);
    track = new Track();
    getUserMedia.mockResolvedValue(stream(track));
    await other.start();
    expect(other.getSnapshot().status).toBe('active');
  });

  it('ignores a late rejection and late permission/device observations after disposal', async () => {
    const pending = deferred<MediaStream>();
    const observed = deferred<PermissionStatus>();
    const enumerated = deferred<MediaDeviceInfo[]>();
    getUserMedia.mockReturnValueOnce(pending.promise);
    query.mockReturnValueOnce(observed.promise);
    enumerateDevices.mockReturnValueOnce(enumerated.promise);
    const value = controller();
    const refreshing = value.refresh();
    const starting = value.start();
    value.dispose();
    const stopped = value.getSnapshot();
    pending.reject(new DOMException('late', 'NotAllowedError'));
    observed.resolve(permission as PermissionStatus);
    enumerated.resolve([input('late')]);
    await Promise.all([starting, refreshing]);
    await settle();
    permission.dispatchEvent(new Event('change'));
    expect(value.getSnapshot()).toBe(stopped);
    expect(frames.size).toBe(0);
    expect(Context.instances[0]!.close).toHaveBeenCalledOnce();
  });

  it.each([
    'hidden',
    'pagehide',
    'ended',
    'mute',
    'suspended',
    'permission',
    'devicechange',
    'dispose',
  ])('clears active level and resources on %s without automatic recovery', async (cause) => {
    const value = controller();
    await value.refresh();
    await value.start();
    const context = Context.instances[0]!;
    context.samples = [0.5];
    frame();
    expect(value.getSnapshot().level).toBe(0.5);
    if (cause === 'hidden') {
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    } else if (cause === 'pagehide') window.dispatchEvent(new Event('pagehide'));
    else if (cause === 'suspended') {
      context.state = 'suspended';
      context.dispatchEvent(new Event('statechange'));
    } else if (cause === 'permission') {
      permission.state = 'denied';
      permission.dispatchEvent(new Event('change'));
    } else if (cause === 'devicechange') devices.dispatchEvent(new Event('devicechange'));
    else if (cause === 'dispose') value.dispose();
    else track.dispatchEvent(new Event(cause));
    await settle();
    expect(value.getSnapshot().status).not.toBe('active');
    expect(value.getSnapshot().level).toBe(0);
    expect(track.stop).toHaveBeenCalledOnce();
    expect(context.close).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
    permission.state = 'granted';
    permission.dispatchEvent(new Event('change'));
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it('keeps a missing exact selection until the user chooses recovery, with no silent default fallback', async () => {
    const value = controller();
    value.selectDevice('desk');
    await value.start();
    enumerateDevices.mockResolvedValue([]);
    devices.dispatchEvent(new Event('devicechange'));
    await settle();
    expect(value.getSnapshot()).toMatchObject({
      status: 'error',
      selectedDeviceId: 'desk',
      selectionAvailable: false,
      level: 0,
    });
    getUserMedia.mockRejectedValueOnce(new DOMException('deviceId', 'OverconstrainedError'));
    await value.start();
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio: { deviceId: { exact: 'desk' } },
      video: false,
    });
    expect(value.getSnapshot().error!.kind).toBe('missing');
    value.selectDevice('');
    track = new Track();
    getUserMedia.mockResolvedValue(stream(track));
    await value.start();
    expect(getUserMedia).toHaveBeenLastCalledWith({ audio: {}, video: false });
    expect(value.getSnapshot().status).toBe('active');
  });

  it('does not interpret redacted or failed enumeration as a missing exact input', async () => {
    const value = controller();
    value.selectDevice('desk');
    permission.state = 'prompt';
    enumerateDevices.mockResolvedValue([input('', '')]);
    await value.refresh();
    expect(value.getSnapshot()).toMatchObject({
      devicesKnown: false,
      selectionAvailable: undefined,
    });
    enumerateDevices.mockRejectedValue(new Error('unavailable'));
    await value.refresh();
    expect(value.getSnapshot()).toMatchObject({
      devicesKnown: false,
      selectionAvailable: undefined,
    });
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it.each(['permission', 'activation'])(
    'bounds hung %s setup, releases resources and ignores late completion',
    async (stage) => {
      vi.useFakeTimers();
      const pending = deferred<MediaStream>();
      const activation = deferred<void>();
      if (stage === 'permission') getUserMedia.mockReturnValueOnce(pending.promise);
      else Context.resumeAudio.mockReturnValueOnce(activation.promise);
      const value = controller();
      const starting = value.start();
      await settle();
      await vi.advanceTimersByTimeAsync(MICROPHONE_SETUP_TIMEOUT_MS);
      await starting;
      expect(value.getSnapshot()).toMatchObject({
        status: 'error',
        error: { kind: 'timeout' },
        level: 0,
      });
      pending.resolve(stream(track));
      activation.resolve();
      await settle();
      expect(track.stop).toHaveBeenCalledOnce();
      expect(Context.instances[0]!.close).toHaveBeenCalledOnce();
      expect(frames.size).toBe(0);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it('bounds an active check and refuses capture during updates or while already hidden', async () => {
    vi.useFakeTimers();
    const value = controller();
    addChatUpdateLock('microphone-test');
    await value.start();
    expect(value.getSnapshot().error!.kind).toBe('busy');
    expect(getUserMedia).not.toHaveBeenCalled();
    removeChatUpdateLock('microphone-test');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await value.start();
    expect(getUserMedia).not.toHaveBeenCalled();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    await value.start();
    await vi.advanceTimersByTimeAsync(MICROPHONE_CHECK_LIMIT_MS);
    expect(value.getSnapshot()).toMatchObject({
      status: 'stopped',
      stoppedReason: 'limit',
      level: 0,
    });
    expect(track.stop).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not misclassify activation refusal as microphone permission denial', async () => {
    const pending = deferred<MediaStream>();
    getUserMedia.mockReturnValueOnce(pending.promise);
    Context.resumeAudio.mockRejectedValueOnce(new DOMException('gesture', 'NotAllowedError'));
    const value = controller();
    await value.start();
    expect(value.getSnapshot()).toMatchObject({
      status: 'error',
      permission: 'unknown',
      error: { kind: 'audio-start' },
    });
    pending.resolve(stream(track));
    await settle();
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('rejects ended input and invalid samples instead of presenting live levels', async () => {
    const value = controller();
    track.readyState = 'ended';
    await value.start();
    expect(value.getSnapshot()).toMatchObject({ status: 'error', level: 0 });
    track = new Track();
    getUserMedia.mockResolvedValue(stream(track));
    await value.start();
    Context.instances.at(-1)!.samples = [NaN];
    frame();
    expect(value.getSnapshot()).toMatchObject({ status: 'error', level: 0 });
    expect(frames.size).toBe(0);
  });

  it('retains a previously read exact preference if storage becomes unreadable, then observes a later saved choice on a new Start', async () => {
    localStorage.setItem(MICROPHONE_DEVICE_KEY, 'desk');
    const value = controller();
    expect(value.getSnapshot().selectedDeviceId).toBe('desk');
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    const read = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('storage unavailable', 'SecurityError');
    });
    expect(controller().getSnapshot().selectedDeviceId).toBe('desk');
    await value.start();
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio: { deviceId: { exact: 'desk' } },
      video: false,
    });
    expect(value.getSnapshot()).toMatchObject({ status: 'active', selectedDeviceId: 'desk' });
    expect(writes).not.toHaveBeenCalled();
    read.mockRestore();
    localStorage.setItem(MICROPHONE_DEVICE_KEY, 'headset');
    expect(value.getSnapshot().selectedDeviceId).toBe('desk');
    expect(getUserMedia).toHaveBeenCalledOnce();
    value.stop();
    track = new Track();
    getUserMedia.mockResolvedValue(stream(track));
    await value.start();
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio: { deviceId: { exact: 'headset' } },
      video: false,
    });
    expect(value.getSnapshot()).toMatchObject({ status: 'active', selectedDeviceId: 'headset' });
  });

  it('treats a saved default alias as the system default without rewriting storage or capturing on read', async () => {
    localStorage.setItem(MICROPHONE_DEVICE_KEY, 'default');
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    const value = controller();
    expect(value.getSnapshot().selectedDeviceId).toBe('');
    expect(getUserMedia).not.toHaveBeenCalled();
    await value.start();
    expect(getUserMedia).toHaveBeenCalledExactlyOnceWith({ audio: {}, video: false });
    expect(localStorage.getItem(MICROPHONE_DEVICE_KEY)).toBe('default');
    expect(writes).not.toHaveBeenCalled();
  });

  it('updates idle input choices after hotplug without capture and does not call an absent system default available', async () => {
    enumerateDevices.mockResolvedValue([
      input('default'),
      input('desk', ''),
      { ...input('speaker', 'Speakers'), kind: 'audiooutput' },
    ]);
    const value = controller();
    await value.refresh();
    expect(value.getSnapshot().devices).toEqual([
      { deviceId: '', label: 'System default' },
      { deviceId: 'desk', label: 'Microphone 1' },
    ]);
    expect(value.getSnapshot()).toMatchObject({ status: 'idle', selectionAvailable: true });
    enumerateDevices.mockResolvedValue([]);
    devices.dispatchEvent(new Event('devicechange'));
    window.dispatchEvent(new Event('pagehide'));
    await settle();
    expect(value.getSnapshot()).toMatchObject({
      status: 'idle',
      devicesKnown: true,
      selectedDeviceId: '',
      selectionAvailable: false,
      error: undefined,
      level: 0,
    });
    enumerateDevices.mockResolvedValue([input('desk', 'Reconnected microphone')]);
    devices.dispatchEvent(new Event('devicechange'));
    await settle();
    expect(value.getSnapshot().selectionAvailable).toBe(true);
    expect(value.getSnapshot().devices[1]!.label).toBe('Reconnected microphone');
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(Context.instances).toHaveLength(0);
  });

  it.each(['resolve', 'reject'])(
    'keeps the latest permission and device observations when an older refresh later %ss',
    async (outcome) => {
      const observed = deferred<PermissionStatus>();
      const enumerated = deferred<MediaDeviceInfo[]>();
      const olderPermission = new Permission();
      olderPermission.state = 'denied';
      query.mockReturnValueOnce(observed.promise);
      enumerateDevices.mockReturnValueOnce(enumerated.promise);
      const value = controller();
      const older = value.refresh();
      await value.refresh();
      const current = value.getSnapshot();
      if (outcome === 'resolve') {
        observed.resolve(olderPermission as PermissionStatus);
        enumerated.resolve([input('old', 'Old input')]);
      } else {
        observed.reject(new Error('old permission query failed'));
        enumerated.reject(new Error('old enumeration failed'));
      }
      await older;
      expect(value.getSnapshot()).toBe(current);
      olderPermission.dispatchEvent(new Event('change'));
      expect(value.getSnapshot()).toBe(current);
      permission.state = 'prompt';
      permission.dispatchEvent(new Event('change'));
      expect(value.getSnapshot()).toMatchObject({ permission: 'prompt', status: 'idle', level: 0 });
      expect(getUserMedia).not.toHaveBeenCalled();
    },
  );

  it('leaves a disposed view terminal even when late UI callbacks try to observe, select or start', async () => {
    const value = controller();
    await value.refresh();
    value.dispose();
    const disposed = value.getSnapshot();
    const writes = vi.spyOn(Storage.prototype, 'setItem');
    const listener = vi.fn();
    const unsubscribe = value.subscribe(listener);
    value.selectDevice('late-choice');
    value.stop();
    await value.start();
    await value.refresh();
    permission.state = 'denied';
    permission.dispatchEvent(new Event('change'));
    devices.dispatchEvent(new Event('devicechange'));
    window.dispatchEvent(new Event('pagehide'));
    document.dispatchEvent(new Event('visibilitychange'));
    unsubscribe();
    expect(value.getSnapshot()).toBe(disposed);
    expect(listener).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
    expect(query).toHaveBeenCalledOnce();
    expect(enumerateDevices).toHaveBeenCalledOnce();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(Context.instances).toHaveLength(0);
  });

  it.each(['hidden', 'pagehide', 'devicechange', 'dispose'])(
    'cancels a pending permission request on %s and cleans its late stream without restarting',
    async (cause) => {
      const pending = deferred<MediaStream>();
      getUserMedia.mockReturnValueOnce(pending.promise);
      const value = controller();
      const starting = value.start();
      if (cause === 'hidden') {
        vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        document.dispatchEvent(new Event('visibilitychange'));
      } else if (cause === 'pagehide') window.dispatchEvent(new Event('pagehide'));
      else if (cause === 'devicechange') devices.dispatchEvent(new Event('devicechange'));
      else value.dispose();
      await starting;
      pending.resolve(stream(track));
      await settle();
      expect(track.stop).toHaveBeenCalledOnce();
      expect(Context.instances[0]!.close).toHaveBeenCalledOnce();
      expect(value.getSnapshot().status).toBe(cause === 'devicechange' ? 'error' : 'stopped');
      expect(value.getSnapshot().level).toBe(0);
      expect(frames.size).toBe(0);
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      expect(getUserMedia).toHaveBeenCalledOnce();
    },
  );

  it('does not issue a second permission request on repeated Start or switch to a newly selected device until the old request settles', async () => {
    const pending = deferred<MediaStream>();
    getUserMedia.mockReturnValueOnce(pending.promise);
    const value = controller();
    value.selectDevice('desk');
    const starting = value.start();
    await value.start();
    expect(getUserMedia).toHaveBeenCalledOnce();
    value.selectDevice('headset');
    await starting;
    await value.start();
    expect(value.getSnapshot()).toMatchObject({
      status: 'error',
      selectedDeviceId: 'headset',
      error: { kind: 'busy' },
    });
    expect(getUserMedia).toHaveBeenCalledOnce();
    pending.resolve(stream(track));
    await settle();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(value.getSnapshot().selectedDeviceId).toBe('headset');
    track = new Track();
    getUserMedia.mockResolvedValue(stream(track));
    await value.start();
    await value.start();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(getUserMedia).toHaveBeenLastCalledWith({
      audio: { deviceId: { exact: 'headset' } },
      video: false,
    });
    expect(value.getSnapshot().status).toBe('active');
  });

  it('lets a closing view cancel the announced check before opening capture', async () => {
    const value = controller();
    value.subscribe(() => {
      if (value.getSnapshot().status === 'checking') value.dispose();
    });
    await value.start();
    expect(value.getSnapshot()).toMatchObject({
      status: 'stopped',
      stoppedReason: 'disposed',
      level: 0,
    });
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(Context.instances).toHaveLength(0);
    await controller().start();
    expect(getUserMedia).toHaveBeenCalledOnce();
  });

  it('waits for an initially suspended context to run and stops on a later interruption', async () => {
    Context.initialState = 'suspended';
    const activation = deferred<void>();
    Context.resumeAudio.mockReturnValueOnce(activation.promise);
    const value = controller();
    const starting = value.start();
    const context = Context.instances[0]!;
    context.dispatchEvent(new Event('statechange'));
    await settle();
    expect(value.getSnapshot()).toMatchObject({ status: 'checking', level: 0, error: undefined });
    context.state = 'running';
    context.dispatchEvent(new Event('statechange'));
    activation.resolve();
    await starting;
    expect(value.getSnapshot().status).toBe('active');
    context.state = 'interrupted';
    context.dispatchEvent(new Event('statechange'));
    expect(value.getSnapshot()).toMatchObject({
      status: 'error',
      error: { kind: 'interrupted' },
      level: 0,
    });
    context.state = 'running';
    context.dispatchEvent(new Event('statechange'));
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
  });

  it('does not present active capture when resume resolves with the context still suspended', async () => {
    Context.initialState = 'suspended';
    const value = controller();
    await value.start();
    expect(value.getSnapshot()).toMatchObject({
      status: 'error',
      error: { kind: 'audio-start' },
      level: 0,
    });
    expect(value.getSnapshot().permission).not.toBe('denied');
    expect(track.stop).toHaveBeenCalledOnce();
    expect(Context.instances[0]!.close).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
  });

  it('reports synchronous activation failure without requesting permission and releases ownership for retry', async () => {
    Context.resumeAudio.mockImplementationOnce(() => {
      throw new DOMException('activation unavailable', 'NotAllowedError');
    });
    const value = controller();
    await value.start();
    expect(value.getSnapshot()).toMatchObject({
      status: 'error',
      permission: 'unknown',
      error: { kind: 'audio-start' },
    });
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(Context.instances[0]!.close).toHaveBeenCalledOnce();
    await value.start();
    expect(value.getSnapshot().status).toBe('active');
  });

  it('reports an unclassified acquisition failure without inventing permission denial', async () => {
    getUserMedia.mockRejectedValueOnce(new Error('device stack unavailable'));
    const value = controller();
    await value.start();
    expect(value.getSnapshot()).toMatchObject({
      status: 'error',
      permission: 'unknown',
      error: { kind: 'unavailable' },
    });
    expect(Context.instances[0]!.close).toHaveBeenCalledOnce();
    await value.start();
    expect(value.getSnapshot().status).toBe('active');
  });

  it('ignores an activation rejection after Stop and allows only an explicit new check', async () => {
    const activation = deferred<void>();
    Context.resumeAudio.mockReturnValueOnce(activation.promise);
    const value = controller();
    const starting = value.start();
    await settle();
    value.stop();
    const stopped = value.getSnapshot();
    activation.reject(new DOMException('late activation refusal', 'NotAllowedError'));
    await starting;
    await settle();
    expect(value.getSnapshot()).toBe(stopped);
    expect(value.getSnapshot().error).toBeUndefined();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(frames.size).toBe(0);
    expect(getUserMedia).toHaveBeenCalledOnce();
    track = new Track();
    getUserMedia.mockResolvedValue(stream(track));
    await value.start();
    expect(value.getSnapshot().status).toBe('active');
  });

  it.each(['context', 'disabled', 'muted', 'ended'])(
    'clears the level when %s capture loss is visible before its event arrives',
    async (cause) => {
      const value = controller();
      await value.start();
      const context = Context.instances[0]!;
      context.samples = [0.5];
      frame();
      expect(value.getSnapshot().level).toBe(0.5);
      const lateFrame = [...frames.values()][0]!;
      if (cause === 'context') context.state = 'interrupted';
      else if (cause === 'disabled') track.enabled = false;
      else if (cause === 'muted') track.muted = true;
      else track.readyState = 'ended';
      frame();
      expect(value.getSnapshot()).toMatchObject({ status: 'error', level: 0 });
      expect(track.stop).toHaveBeenCalledOnce();
      expect(context.close).toHaveBeenCalledOnce();
      expect(frames.size).toBe(0);
      const stopped = value.getSnapshot();
      lateFrame(16);
      expect(value.getSnapshot()).toBe(stopped);
      expect(frames.size).toBe(0);
    },
  );

  it('stops when a previously granted permission returns to prompt and never resumes on a later grant', async () => {
    const value = controller();
    await value.refresh();
    await value.start();
    permission.state = 'prompt';
    permission.dispatchEvent(new Event('change'));
    expect(value.getSnapshot()).toMatchObject({
      permission: 'prompt',
      status: 'error',
      devicesKnown: false,
      selectionAvailable: undefined,
      level: 0,
      error: { kind: 'blocked' },
    });
    expect(track.stop).toHaveBeenCalledOnce();
    permission.state = 'granted';
    permission.dispatchEvent(new Event('change'));
    expect(value.getSnapshot().status).toBe('error');
    expect(getUserMedia).toHaveBeenCalledOnce();
  });
});

class OriginLocks {
  readonly held = new Set<string>();
  request = vi.fn(
    async (name: string, options: LockOptions, callback: (lock: Lock | null) => Promise<void>) => {
      expect(options).toEqual({ mode: 'exclusive', ifAvailable: true });
      const lock = this.held.has(name) ? null : ({ name, mode: 'exclusive' } as Lock);
      if (lock) this.held.add(name);
      try {
        await callback(lock);
      } finally {
        if (lock) this.held.delete(name);
      }
    },
  );
}
const leases: MicrophoneCaptureLease[] = [];
function keepLease(lease: MicrophoneCaptureLease | undefined): MicrophoneCaptureLease {
  expect(lease).toBeDefined();
  leases.push(lease!);
  return lease!;
}
afterEach(() => {
  for (const lease of leases) lease.release();
  leases.length = 0;
});
async function isolatedMicrophones() {
  vi.resetModules();
  const first = await import('./microphone.js');
  vi.resetModules();
  const second = await import('./microphone.js');
  return [first, second] as const;
}

describe('origin-wide microphone arbitration', () => {
  it('requires explicit cross-tab capability for hands-free and preserves unsupported manual capture', async () => {
    expect(microphoneCaptureCrossTabAvailable()).toBe(false);
    expect(claimMicrophoneCapture({ requireCrossTab: true })).toBeUndefined();
    expect(getUserMedia).not.toHaveBeenCalled();
    const lease = keepLease(claimMicrophoneCapture());
    expect(claimMicrophoneCapture()).toBeUndefined();
    await expect(lease.request({ audio: true })).resolves.toBeDefined();
    lease.release();
    expect(keepLease(claimMicrophoneCapture())).toBeDefined();
  });

  it('fails closed if required cross-tab support disappears before media is requested', async () => {
    Object.assign(navigator, { locks: new OriginLocks() });
    const options = { requireCrossTab: true };
    const lease = keepLease(claimMicrophoneCapture(options));
    // The lease keeps its original safety requirement even if a caller reuses its options.
    options.requireCrossTab = false;
    Object.assign(navigator, { locks: undefined });
    await expect(lease.request({ audio: true })).rejects.toThrow(/cross-tab/i);
    expect(getUserMedia).not.toHaveBeenCalled();
    lease.release();
  });

  it('excludes a second document until capture releases its same-origin lock', async () => {
    const locks = new OriginLocks();
    Object.assign(navigator, { locks });
    const [first, second] = await isolatedMicrophones();
    expect(first.microphoneCaptureCrossTabAvailable()).toBe(true);
    const owner = keepLease(first.claimMicrophoneCapture({ requireCrossTab: true }));
    const contender = keepLease(second.claimMicrophoneCapture({ requireCrossTab: true }));
    await owner.request({ audio: true });
    await expect(contender.request({ audio: true })).rejects.toBeInstanceOf(
      second.MicrophoneCaptureBusyError,
    );
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(locks.request.mock.calls[0]![0]).toBe(locks.request.mock.calls[1]![0]);
    contender.release();
    owner.release();
    await settle();
    const next = keepLease(second.claimMicrophoneCapture({ requireCrossTab: true }));
    await next.request({ audio: true });
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('waits for its own Web Lock callback to finish before a same-turn capture handoff', async () => {
    const locks = new OriginLocks();
    Object.assign(navigator, { locks });
    const owner = keepLease(claimMicrophoneCapture({ requireCrossTab: true }));
    await owner.request({ audio: true });
    owner.release();
    // Resolving the callback's hold does not synchronously release the actual Web Lock.
    expect(locks.held.size).toBe(1);
    const next = keepLease(claimMicrophoneCapture());
    const opening = next.request({ audio: true });
    void opening.catch(() => undefined);
    expect(locks.request).toHaveBeenCalledOnce();
    expect(getUserMedia).toHaveBeenCalledOnce();
    await expect(opening).resolves.toBeDefined();
    expect(getUserMedia).toHaveBeenCalledTimes(2);
    expect(locks.held.size).toBe(1);
    owner.release();
    expect(claimMicrophoneCapture()).toBeUndefined();
  });

  it('never requests media after cancelling a handoff waiting for its prior local lock release', async () => {
    const locks = new OriginLocks();
    const releaseFinished = deferred<void>();
    locks.request.mockImplementationOnce(async (name, _options, callback) => {
      const lock = { name, mode: 'exclusive' } as Lock;
      locks.held.add(name);
      try {
        await callback(lock);
        await releaseFinished.promise;
      } finally {
        locks.held.delete(name);
      }
    });
    Object.assign(navigator, { locks });
    const owner = keepLease(claimMicrophoneCapture());
    await owner.request({ audio: true });
    owner.release();
    const cancelled = keepLease(claimMicrophoneCapture());
    const opening = cancelled.request({ audio: true });
    const rejected = expect(opening).rejects.toThrow(/cancelled/i);
    cancelled.release();
    expect(claimMicrophoneCapture()).toBeUndefined();
    releaseFinished.resolve();
    await rejected;
    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(locks.request).toHaveBeenCalledOnce();
    const next = keepLease(claimMicrophoneCapture());
    await next.request({ audio: true });
    expect(getUserMedia).toHaveBeenCalledTimes(2);
  });

  it('preserves permission refusal as the original media error rather than lock contention', async () => {
    const locks = new OriginLocks();
    Object.assign(navigator, { locks });
    const refused = new DOMException('The microphone is in use in another tab.', 'NotAllowedError');
    getUserMedia.mockRejectedValueOnce(refused);
    const lease = keepLease(claimMicrophoneCapture());
    await expect(lease.request({ audio: true })).rejects.toBe(refused);
    expect(getUserMedia).toHaveBeenCalledOnce();
    lease.release();
    await settle();
    expect(locks.held.size).toBe(0);
  });

  it('retains both reservations after release until a late permission result has been stopped', async () => {
    const locks = new OriginLocks();
    Object.assign(navigator, { locks });
    const [first, second] = await isolatedMicrophones();
    const pending = deferred<MediaStream>();
    getUserMedia.mockReturnValueOnce(pending.promise);
    const owner = keepLease(first.claimMicrophoneCapture());
    const requesting = owner.request({ audio: true });
    const rejected = expect(requesting).rejects.toThrow(/cancelled/i);
    owner.release();
    expect(first.claimMicrophoneCapture()).toBeUndefined();
    const contender = keepLease(second.claimMicrophoneCapture());
    await expect(contender.request({ audio: true })).rejects.toThrow(/another tab/i);
    contender.release();
    expect(getUserMedia).toHaveBeenCalledOnce();
    pending.resolve(stream(track));
    await rejected;
    await settle();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(locks.held.size).toBe(0);
    const next = keepLease(first.claimMicrophoneCapture());
    await next.request({ audio: true });
    // Releasing the old lease again cannot release or steal the new owner's reservation.
    owner.release();
    expect(first.claimMicrophoneCapture()).toBeUndefined();
  });

  it('cancels release-before-grant without opening media or resurrecting ownership', async () => {
    let grant: ((lock: Lock | null) => Promise<void>) | undefined;
    const requested = deferred<void>();
    const request = vi.fn((_name: string, _options: LockOptions, callback: typeof grant) => {
      grant = callback;
      return requested.promise;
    });
    Object.assign(navigator, { locks: { request } });
    const lease = keepLease(claimMicrophoneCapture());
    const opening = lease.request({ audio: true });
    const rejected = expect(opening).rejects.toThrow(/cancelled/i);
    lease.release();
    expect(claimMicrophoneCapture()).toBeUndefined();
    await grant!({ name: request.mock.calls[0]![0], mode: 'exclusive' }).then(
      requested.resolve,
      requested.reject,
    );
    await rejected;
    expect(getUserMedia).not.toHaveBeenCalled();
    const next = keepLease(claimMicrophoneCapture());
    lease.release();
    expect(claimMicrophoneCapture()).toBeUndefined();
    next.release();
  });

  it.each(['lock', 'media'])(
    'releases after %s rejection without a second request from the old lease',
    async (failure) => {
      const locks = new OriginLocks();
      if (failure === 'lock') locks.request.mockRejectedValueOnce(new Error('lock refused'));
      else getUserMedia.mockRejectedValueOnce(new Error('media refused'));
      Object.assign(navigator, { locks });
      const lease = keepLease(claimMicrophoneCapture());
      await expect(lease.request({ audio: true })).rejects.toThrow(/refused/);
      lease.release();
      await settle();
      expect(locks.held.size).toBe(0);
      await expect(lease.request({ audio: true })).rejects.toThrow(/no longer available/);
      const next = keepLease(claimMicrophoneCapture());
      await next.request({ audio: true });
    },
  );
});
