import { act, fireEvent, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as RuntimeModule from '../chat/hands-free/browser/runtime.js';
import type * as MicrophoneModule from '../chat/microphone.js';
import type {
  LocalEngineFactory,
  LocalSpeechEngine,
} from '../chat/hands-free/browser/local-engine.js';
import { useHandsFree } from './useHandsFree.js';
import { handsFreePreferenceKey } from './hands-free-preferences.js';

const rig = vi.hoisted(() => ({
  instances: [] as RuntimeModule.BrowserHandsFree[],
  createEngine: vi.fn<LocalEngineFactory>(),
  claim: vi.fn<typeof MicrophoneModule.claimMicrophoneCapture>(),
}));
vi.mock('../chat/hands-free/browser/runtime.js', async (importOriginal) => {
  const actual = await importOriginal<typeof RuntimeModule>();
  return {
    ...actual,
    BrowserHandsFree: class extends actual.BrowserHandsFree {
      constructor(options: RuntimeModule.BrowserHandsFreeOptions) {
        super({ ...options, createEngine: rig.createEngine });
        rig.instances.push(this);
      }
    },
  };
});
vi.mock('../chat/microphone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof MicrophoneModule>()),
  claimMicrophoneCapture: (...args: Parameters<typeof MicrophoneModule.claimMicrophoneCapture>) =>
    rig.claim(...args),
  microphoneCaptureCrossTabAvailable: () => true,
  selectedMicrophoneDevice: () => '',
}));

class AudioNode {
  connect = vi.fn();
  disconnect = vi.fn();
}
class Context extends EventTarget {
  static all: Context[] = [];
  constructor() {
    super();
    Context.all.push(this);
  }
  sampleRate = 16000;
  state = 'running';
  destination = new AudioNode();
  audioWorklet = { addModule: vi.fn(() => Promise.resolve()) };
  resume = vi.fn(() => Promise.resolve());
  close = vi.fn(() => {
    this.state = 'closed';
    return Promise.resolve();
  });
  createMediaStreamSource = vi.fn(() => new AudioNode());
  createGain = vi.fn(() => Object.assign(new AudioNode(), { gain: { value: 1 } }));
}
class Worklet extends AudioNode {
  port = { onmessage: null, postMessage: vi.fn() };
}
beforeEach(() => {
  rig.instances.length = 0;
  Context.all = [];
  rig.createEngine.mockReset();
  rig.claim.mockReset();
  vi.stubGlobal('AudioContext', Context);
  vi.stubGlobal('AudioWorkletNode', Worklet);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: Object.assign(new EventTarget(), { getUserMedia: vi.fn() }),
  });
  Object.defineProperty(navigator, 'permissions', {
    configurable: true,
    value: {
      query: vi.fn(() => Promise.resolve(Object.assign(new EventTarget(), { state: 'granted' }))),
    },
  });
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:synthetic'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
});
afterEach(() => {
  for (const runtime of rig.instances) runtime.dispose();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('hands-free playback lifecycle with the real browser runtime', () => {
  it('does not begin a potentially gesture-blocked audio resume after an unmuted relaunch', async () => {
    class GestureBlockedContext extends Context {
      override resume = vi.fn(() => new Promise<void>(() => {}));
    }
    vi.stubGlobal('AudioContext', GestureBlockedContext);
    localStorage.setItem(
      handsFreePreferenceKey('local-device'),
      JSON.stringify({ enabled: true, muted: false, silenceMs: 2500 }),
    );
    const { result } = renderHook(() =>
      useHandsFree({
        deviceId: 'local-device',
        storageKey: 'local-chat',
        identity: 'fixed',
        eligible: true,
        isEligible: () => true,
        onReady: () => Promise.resolve(false),
        onStop: vi.fn(),
      }),
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current.paused).toBe(true);
    expect(result.current.preferences).toMatchObject({ enabled: true, muted: false });
    expect(result.current.snapshot).toMatchObject({
      status: 'muted',
      active: false,
      error: undefined,
    });
    expect(Context.all).toHaveLength(0);
    expect(rig.createEngine).not.toHaveBeenCalled();
    expect(rig.claim).not.toHaveBeenCalled();
  });

  it('returns an unmuted runtime to standby when the playing preview’s subtree is removed', async () => {
    const engine: LocalSpeechEngine = {
      speech: vi.fn(() => false),
      recognizedSample: vi.fn(() => Number.MAX_SAFE_INTEGER),
      request: vi.fn(() => undefined),
      push: vi.fn(),
      flush: vi.fn(() => Promise.resolve(undefined)),
      reset: vi.fn(),
      dispose: vi.fn(),
    };
    rig.createEngine.mockResolvedValue(engine);
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    const stream = {
      getTracks: () => [track],
      getAudioTracks: () => [track],
    } as unknown as MediaStream;
    const lease = { request: vi.fn(() => Promise.resolve(stream)), release: vi.fn() };
    rig.claim.mockReturnValue(lease);
    const onReady = vi.fn(() => Promise.resolve(false));
    const { result, unmount } = renderHook(() =>
      useHandsFree({
        deviceId: 'local-device',
        storageKey: 'local-chat',
        identity: 'fixed',
        eligible: true,
        isEligible: () => true,
        onReady,
        onStop: vi.fn(),
      }),
    );
    act(() => result.current.activate());
    const runtime = rig.instances.at(-1)!;
    await waitFor(() => expect(runtime.getSnapshot().status).toBe('standby'));
    const preview = document.createElement('div');
    const audio = document.createElement('audio');
    Object.defineProperty(audio, 'paused', { configurable: true, value: false });
    preview.append(audio);
    document.body.append(preview);
    fireEvent.play(audio);
    expect(result.current.playbackActive).toBe(true);
    expect(runtime.getSnapshot().status).toBe('paused');
    // Unrelated chat mutations must not repeatedly cancel/re-arm the decoder.
    const resets = vi.mocked(engine.reset).mock.calls.length;
    const ordinary = document.createElement('div');
    await act(async () => {
      document.body.append(ordinary);
      await Promise.resolve();
      ordinary.remove();
    });
    expect(engine.reset).toHaveBeenCalledTimes(resets);
    // No pause/ended event reaches document after a preview unmounts.
    await act(async () => {
      preview.remove();
      await Promise.resolve();
    });
    await waitFor(() => expect(result.current.playbackActive).toBe(false));
    expect(runtime.getSnapshot()).toMatchObject({ status: 'standby', active: true });
    expect(result.current.paused).toBe(false);
    expect(result.current.preferences).toMatchObject({ enabled: true, muted: false });
    expect(rig.createEngine).toHaveBeenCalledTimes(1);
    expect(lease.request).toHaveBeenCalledTimes(1);
    expect(onReady).not.toHaveBeenCalled();
    unmount();
    expect(track.stop).toHaveBeenCalledTimes(1);
  });

  it('requires a new local Resume when the paired device is replaced without unmounting', async () => {
    const engine: LocalSpeechEngine = {
      speech: vi.fn(() => false),
      recognizedSample: vi.fn(() => Number.MAX_SAFE_INTEGER),
      request: vi.fn(() => undefined),
      push: vi.fn(),
      flush: vi.fn(() => Promise.resolve(undefined)),
      reset: vi.fn(),
      dispose: vi.fn(),
    };
    rig.createEngine.mockResolvedValue(engine);
    const track = Object.assign(new EventTarget(), { stop: vi.fn() });
    const stream = {
      getTracks: () => [track],
      getAudioTracks: () => [track],
    } as unknown as MediaStream;
    const lease = { request: vi.fn(() => Promise.resolve(stream)), release: vi.fn() };
    rig.claim.mockReturnValue(lease);
    for (const deviceId of ['first-device', 'replacement-device']) {
      localStorage.setItem(
        handsFreePreferenceKey(deviceId),
        JSON.stringify({ enabled: true, muted: false, silenceMs: 2500 }),
      );
    }
    const { result, rerender } = renderHook(
      ({ deviceId }) =>
        useHandsFree({
          deviceId,
          storageKey: 'local-chat',
          identity: `${deviceId}/conversation`,
          eligible: true,
          isEligible: () => true,
          onReady: () => Promise.resolve(false),
          onStop: vi.fn(),
        }),
      { initialProps: { deviceId: 'first-device' } },
    );
    act(() => result.current.activate());
    await waitFor(() => expect(rig.instances[0]!.getSnapshot().status).toBe('standby'));
    rerender({ deviceId: 'replacement-device' });
    await act(async () => {
      await Promise.resolve();
    });
    const replacement = rig.instances.at(-1)!;
    expect(replacement).not.toBe(rig.instances[0]);
    expect(result.current.paused).toBe(true);
    expect(result.current.preferences).toMatchObject({ enabled: true, muted: false });
    expect(replacement.getSnapshot()).toMatchObject({ status: 'muted', active: false });
    expect(Context.all).toHaveLength(1);
    expect(Context.all[0]!.close).toHaveBeenCalledTimes(1);
    expect(rig.createEngine).toHaveBeenCalledTimes(1);
    expect(lease.request).toHaveBeenCalledTimes(1);
    act(() => result.current.activate());
    await waitFor(() => expect(replacement.getSnapshot().status).toBe('standby'));
    expect(Context.all).toHaveLength(2);
    expect(rig.createEngine).toHaveBeenCalledTimes(2);
    expect(lease.request).toHaveBeenCalledTimes(2);
  });
});
