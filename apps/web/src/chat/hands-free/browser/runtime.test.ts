import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BrowserHandsFree } from './runtime.js';
import { MicrophoneCaptureBusyError } from '../../microphone.js';
import type * as MicrophoneModule from '../../microphone.js';
import {
  LocalEngineOverloadError,
  type LocalEngineCallbacks,
  type LocalSpeechEngine,
  type LocalWakeBoundary,
} from './local-engine.js';

const mocks = vi.hoisted(() => ({
  claim: vi.fn<(...args: unknown[]) => unknown>(),
  crossTab: true,
  device: '',
  locked: false,
}));
vi.mock('../../microphone.js', async (importOriginal) => ({
  ...(await importOriginal<typeof MicrophoneModule>()),
  claimMicrophoneCapture: (...args: unknown[]) => mocks.claim(...args),
  microphoneCaptureCrossTabAvailable: () => mocks.crossTab,
  selectedMicrophoneDevice: () => mocks.device,
  microphoneConstraints: (device: string) => (device ? { deviceId: { exact: device } } : {}),
}));
class Track extends EventTarget {
  stop = vi.fn();
}
class Node {
  connect = vi.fn();
  disconnect = vi.fn();
}
class Context extends EventTarget {
  static all: Context[] = [];
  sampleRate = 16000;
  state = 'running';
  destination = new Node();
  // Strict module-error propagation exercises portability and failure cleanup. Chromium159
  // reports duplicate registration inside the worklet but can still resolve addModule;
  // this fixture's rejection is not evidence of an observed Chromium capture failure.
  private readonly loadedModules = new Set<string>();
  private processorRegistered = false;
  audioWorklet = {
    addModule: vi.fn((url: string) => {
      if (this.loadedModules.has(url)) return Promise.resolve();
      if (this.processorRegistered)
        return Promise.reject(
          new DOMException('Processor name is already registered.', 'NotSupportedError'),
        );
      this.loadedModules.add(url);
      this.processorRegistered = true;
      return Promise.resolve();
    }),
  };
  resume = vi.fn(() => Promise.resolve(undefined));
  close = vi.fn(() => {
    this.state = 'closed';
    return Promise.resolve();
  });
  createMediaStreamSource = vi.fn(() => new Node());
  createGain = vi.fn(() => Object.assign(new Node(), { gain: { value: 1 } }));
  constructor(_options?: unknown) {
    super();
    Context.all.push(this);
  }
}
class Worklet extends Node {
  static all: Worklet[] = [];
  sequence = 0;
  frames = 0;
  hold = false;
  onprocessorerror: ((event: Event) => void) | null = null;
  markers: number[] = [];
  port = {
    onmessage: null as ((event: MessageEvent<unknown>) => void) | null,
    postMessage: vi.fn((data: { type: string; marker?: number }) => {
      if (data.type === 'flush') {
        this.markers.push(data.marker!);
        if (!this.hold) queueMicrotask(() => this.flush());
      }
    }),
  };
  constructor(_context: unknown, _name: unknown, _options: unknown) {
    super();
    Worklet.all.push(this);
  }
  emit(samples: Float32Array): void {
    this.sequence++;
    this.frames += samples.length;
    this.port.onmessage?.({
      data: { type: 'chunk', sequence: this.sequence, samples: samples.slice().buffer },
    } as MessageEvent<unknown>);
  }
  flush(): void {
    const marker = this.markers.shift();
    this.port.onmessage?.({
      data: { type: 'flushed', marker, sequence: this.sequence, frames: this.frames },
    } as MessageEvent<unknown>);
  }
}
const instances: BrowserHandsFree[] = [];
async function settle() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}
function fixture(
  options: { load?: Promise<LocalSpeechEngine>; send?: () => boolean | Promise<boolean> } = {},
) {
  const track = new Track();
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const lease = {
    request: vi.fn((_constraints: unknown) => Promise.resolve(stream)),
    release: vi.fn(),
  };
  mocks.claim.mockReturnValue(lease);
  let eligible = true;
  let callbacks!: LocalEngineCallbacks;
  let proof: LocalWakeBoundary | undefined = {
    phraseStartSample: 0,
    phraseEndSample: 320,
  };
  /** Like the real endpoint detector: loud frames after the verified phrase, then silence. */
  let phraseEnd = Infinity;
  let heardSamples = 0;
  let extent: { startSample: number; endSample: number } | undefined;
  let heldFinal: (() => void) | undefined;
  let holdFinal = false;
  const engine: LocalSpeechEngine = {
    speech: vi.fn((samples: Float32Array) => {
      const loud = samples.some((value) => Math.abs(value) > 0.01);
      const startSample = heardSamples;
      heardSamples += samples.length;
      if (loud && !extent && heardSamples > phraseEnd) extent = { startSample, endSample: 0 };
      if (loud && extent) extent.endSample = heardSamples;
      return loud;
    }),
    request: vi.fn(
      (silenceMs: number) =>
        extent && { ...extent, ended: heardSamples - extent.endSample >= silenceMs * 16 },
    ),
    push: vi.fn(),
    recognizedSample: vi.fn(() => Number.MAX_SAFE_INTEGER),
    flush: vi.fn(async () => {
      if (holdFinal)
        await new Promise<void>((resolve) => {
          heldFinal = resolve;
        });
      return proof;
    }),
    reset: vi.fn((startSample: number) => {
      heardSamples = startSample;
      phraseEnd = Infinity;
      extent = undefined;
    }),
    dispose: vi.fn(),
  };
  const onReady = vi.fn(
    (_pcm: ArrayBuffer, _identity: string, _reason: string) => options.send?.() ?? true,
  );
  const createEngine = vi.fn((value: LocalEngineCallbacks, _signal: AbortSignal) => {
    callbacks = value;
    return Promise.resolve(options.load ?? engine);
  });
  const runtime = new BrowserHandsFree({
    isEligible: (identity) => eligible && !mocks.locked && identity === 'fixed',
    onReady,
    createEngine,
  });
  instances.push(runtime);
  const start = () => runtime.start('fixed');
  const node = () => Worklet.all.at(-1)!;
  /** The engine starts judging the request where its verified phrase ended. */
  const verify = (boundary: LocalWakeBoundary) => {
    phraseEnd = boundary.phraseEndSample;
    callbacks.boundary(boundary);
  };
  const request = () => {
    node().emit(new Float32Array(320).fill(0.25));
    callbacks.candidate(320);
    verify(proof!);
    node().emit(new Float32Array(320).fill(0.5));
  };
  const silence = (samples = 40000) => {
    for (let i = 0; i < samples; i += 1600)
      node().emit(new Float32Array(Math.min(samples - i, 1600)));
  };
  return {
    runtime,
    onReady,
    createEngine,
    engine,
    track,
    lease,
    start,
    node,
    request,
    verify,
    silence,
    callbacks: () => callbacks,
    setProof: (value: LocalWakeBoundary | undefined) => {
      proof = value;
    },
    ineligible: () => {
      eligible = false;
    },
    holdFinal: () => {
      holdFinal = true;
    },
    finishFinal: () => heldFinal?.(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  mocks.crossTab = true;
  mocks.device = '';
  mocks.locked = false;
  mocks.claim.mockReset();
  Context.all = [];
  Worklet.all = [];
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
  let moduleUrl = 0;
  vi.stubGlobal(
    'URL',
    Object.assign(URL, {
      createObjectURL: vi.fn(() => `blob:synthetic-${++moduleUrl}`),
      revokeObjectURL: vi.fn(),
    }),
  );
});
afterEach(() => {
  instances.splice(0).forEach((runtime) => runtime.dispose());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('explicit browser hands-free lifecycle', () => {
  it('does not arm from construction or subscribing and resumes the context before loading', async () => {
    const f = fixture();
    const unsub = f.runtime.subscribe(vi.fn());
    expect(f.runtime.getSnapshot()).toMatchObject({ status: 'muted', dirty: false, active: false });
    expect(f.createEngine).not.toHaveBeenCalled();
    expect(mocks.claim).not.toHaveBeenCalled();
    const starting = f.start();
    expect(Context.all[0]?.resume).toHaveBeenCalledOnce();
    expect(f.createEngine).not.toHaveBeenCalled();
    await starting;
    expect(f.runtime.getSnapshot().status).toBe('standby');
    expect(mocks.claim).toHaveBeenCalledWith({ requireCrossTab: true });
    unsub();
  });

  it('hands off exactly one trimmed canonical clip after final frames, releasing the microphone first', async () => {
    const f = fixture({
      send: () => {
        expect(f.track.stop).toHaveBeenCalledOnce();
        expect(f.lease.release).toHaveBeenCalledOnce();
        return true;
      },
    });
    await f.start();
    f.request();
    f.silence();
    await settle();
    expect(f.onReady).toHaveBeenCalledOnce();
    const [pcm, identity, reason] = f.onReady.mock.calls[0]!;
    expect(pcm.byteLength).toBe(320 * 2);
    expect(identity).toBe('fixed');
    expect(reason).toBe('silence');
    expect(f.runtime.getSnapshot()).toMatchObject({ status: 'muted', active: false });
    expect(f.engine.dispose).not.toHaveBeenCalled();
    await f.start();
    expect(f.createEngine).toHaveBeenCalledOnce();
    expect(Context.all).toHaveLength(1);
  });

  it('initializes the retained context processor once across consecutive successful requests', async () => {
    const f = fixture();
    await f.start();
    f.request();
    f.silence();
    await settle();
    expect(f.onReady).toHaveBeenCalledOnce();
    const nextTrack = new Track();
    const nextLease = {
      request: vi.fn(() =>
        Promise.resolve({ getTracks: () => [nextTrack], getAudioTracks: () => [nextTrack] }),
      ),
      release: vi.fn(),
    };
    mocks.claim.mockReturnValue(nextLease);
    await f.start();
    expect(f.runtime.getSnapshot()).toMatchObject({
      status: 'standby',
      dirty: false,
      active: true,
    });
    f.request();
    f.silence();
    await settle();
    expect(f.onReady).toHaveBeenCalledTimes(2);
    expect(Context.all).toHaveLength(1);
    expect(Context.all[0]!.audioWorklet.addModule).toHaveBeenCalledOnce();
    expect(f.createEngine).toHaveBeenCalledOnce();
    expect(Worklet.all).toHaveLength(2);
    expect(f.lease.request).toHaveBeenCalledOnce();
    expect(nextLease.request).toHaveBeenCalledOnce();
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(nextTrack.stop).toHaveBeenCalledOnce();
    expect(f.lease.release).toHaveBeenCalledOnce();
    expect(nextLease.release).toHaveBeenCalledOnce();
  });

  it.each(['resolve', 'reject'] as const)(
    'cancels pending module initialization and ignores its late %s after a fresh capture starts',
    async (outcome) => {
      let resolve!: () => void;
      let reject!: (reason: unknown) => void;
      const pending = new Promise<void>((done, fail) => {
        resolve = done;
        reject = fail;
      });
      class PendingModuleContext extends Context {
        override audioWorklet = { addModule: vi.fn(() => pending) };
      }
      vi.stubGlobal('AudioContext', PendingModuleContext);
      const f = fixture();
      const starting = f.start();
      await settle();
      expect(Context.all[0]!.audioWorklet.addModule).toHaveBeenCalledOnce();
      const repeated = f.start();
      await repeated;
      expect(f.lease.request).toHaveBeenCalledOnce();
      expect(Context.all[0]!.audioWorklet.addModule).toHaveBeenCalledOnce();
      f.runtime.mute();
      await starting;
      expect(f.track.stop).toHaveBeenCalledOnce();
      expect(f.lease.release).toHaveBeenCalledOnce();
      expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(Worklet.all).toHaveLength(0);
      vi.stubGlobal('AudioContext', Context);
      await f.start();
      expect(f.runtime.getSnapshot().status).toBe('standby');
      if (outcome === 'resolve') resolve();
      else reject(new DOMException('late module failure', 'NotSupportedError'));
      await settle();
      expect(f.runtime.getSnapshot().status).toBe('standby');
      expect(Context.all).toHaveLength(2);
      expect(Context.all[0]!.close).toHaveBeenCalledOnce();
      expect(Context.all[1]!.close).not.toHaveBeenCalled();
      expect(Context.all[1]!.audioWorklet.addModule).toHaveBeenCalledOnce();
      expect(URL.createObjectURL).toHaveBeenCalledTimes(2);
      expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
      expect(Worklet.all).toHaveLength(1);
      expect(f.onReady).not.toHaveBeenCalled();
    },
  );

  it.each(['reject', 'throw'] as const)(
    'closes a context after module initialization %s and initializes its replacement once',
    async (outcome) => {
      class FailedModuleContext extends Context {
        override audioWorklet = {
          addModule: vi.fn(() => {
            if (outcome === 'throw') throw new DOMException('module failure', 'NotSupportedError');
            return Promise.reject(new DOMException('module failure', 'NotSupportedError'));
          }),
        };
      }
      vi.stubGlobal('AudioContext', FailedModuleContext);
      const f = fixture();
      await f.start();
      expect(f.runtime.getSnapshot()).toMatchObject({ status: 'unavailable', error: 'audio' });
      expect(f.track.stop).toHaveBeenCalledOnce();
      expect(f.lease.release).toHaveBeenCalledOnce();
      expect(Context.all[0]!.close).toHaveBeenCalledOnce();
      expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
      expect(Worklet.all).toHaveLength(0);
      vi.stubGlobal('AudioContext', Context);
      await f.runtime.retry('fixed');
      expect(f.runtime.getSnapshot().status).toBe('standby');
      expect(Context.all).toHaveLength(2);
      expect(Context.all[0]!.audioWorklet.addModule).toHaveBeenCalledOnce();
      expect(Context.all[1]!.audioWorklet.addModule).toHaveBeenCalledOnce();
      expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
      expect(f.createEngine).toHaveBeenCalledTimes(2);
      expect(f.onReady).not.toHaveBeenCalled();
    },
  );

  it('settles timed-out module initialization, revokes its URL and ignores late success', async () => {
    let resolve!: () => void;
    const pending = new Promise<void>((done) => {
      resolve = done;
    });
    class PendingModuleContext extends Context {
      override audioWorklet = { addModule: vi.fn(() => pending) };
    }
    vi.stubGlobal('AudioContext', PendingModuleContext);
    const f = fixture();
    const starting = f.start();
    await settle();
    await vi.advanceTimersByTimeAsync(120000);
    await starting;
    expect(f.runtime.getSnapshot()).toMatchObject({ status: 'unavailable', error: 'timeout' });
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(f.lease.release).toHaveBeenCalledOnce();
    expect(Context.all[0]!.close).toHaveBeenCalledOnce();
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
    resolve();
    await settle();
    expect(f.runtime.getSnapshot().status).toBe('unavailable');
    expect(Worklet.all).toHaveLength(0);
    expect(URL.revokeObjectURL).toHaveBeenCalledOnce();
    expect(f.onReady).not.toHaveBeenCalled();
  });

  it('continues the same clip when speech resumes during pending Send', async () => {
    const f = fixture();
    await f.start();
    f.request();
    f.silence(32_000);
    expect(f.runtime.getSnapshot().status).toBe('pending-send');
    f.node().emit(new Float32Array(160).fill(-0.5));
    expect(f.runtime.getSnapshot().status).toBe('recording');
    f.silence();
    await settle();
    expect(f.onReady).toHaveBeenCalledOnce();
    expect(f.onReady.mock.calls[0]![0].byteLength).toBe((320 + 32_000 + 160) * 2);
  });

  it('never adds speech that follows the ended request while it is being finalized', async () => {
    const f = fixture();
    await f.start();
    f.request();
    f.holdFinal();
    f.silence();
    await settle();
    f.node().emit(new Float32Array(160).fill(-0.5));
    f.finishFinal();
    await settle();
    expect(f.onReady).toHaveBeenCalledOnce();
    expect(f.onReady.mock.calls[0]![0].byteLength).toBe(640);
  });

  it('applies a changed silence setting at the next start, with the engine still loaded', async () => {
    const f = fixture();
    await f.start();
    f.runtime.setSilenceMs(1000);
    f.request();
    f.silence(16_000);
    await settle();
    expect(f.onReady).not.toHaveBeenCalled();
    f.silence(24_000);
    await settle();
    expect(f.onReady).toHaveBeenCalledOnce();
    await f.start();
    expect(f.createEngine).toHaveBeenCalledOnce();
    f.request();
    f.silence(16_000);
    await settle();
    expect(f.onReady).toHaveBeenCalledTimes(2);
  });

  it('flushes final partial speech frames after manual Send and wins a timer race only once', async () => {
    const f = fixture();
    await f.start();
    f.request();
    f.node().hold = true;
    f.runtime.manualSend();
    f.node().emit(new Float32Array(3).fill(0.75));
    f.runtime.manualSend();
    f.node().flush();
    await settle();
    expect(f.onReady).toHaveBeenCalledOnce();
    expect(f.onReady.mock.calls[0]![0].byteLength).toBe(323 * 2);
  });

  it('freezes manual Send at its final-frame barrier while local recognition is pending', async () => {
    const f = fixture();
    let delivered: Int16Array | undefined;
    f.onReady.mockImplementation((pcm: ArrayBuffer) => {
      delivered = new Int16Array(pcm).slice();
      return true;
    });
    await f.start();
    f.request();
    f.node().hold = true;
    f.runtime.manualSend();
    f.node().emit(new Float32Array(3).fill(0.75));
    f.holdFinal();
    f.node().flush();
    await settle();
    expect(f.engine.flush).toHaveBeenCalledOnce();
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(f.lease.release).toHaveBeenCalledOnce();
    const oldNode = f.node();
    oldNode.emit(new Float32Array(160).fill(-0.5));
    f.finishFinal();
    await settle();
    expect(f.onReady).toHaveBeenCalledOnce();
    expect(f.onReady.mock.calls[0]![0].byteLength).toBe(323 * 2);
    expect(delivered?.[0]).toBe(16_384);
    expect([...(delivered?.slice(-3) ?? [])]).toEqual([24_575, 24_575, 24_575]);
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(f.lease.release).toHaveBeenCalledOnce();
    expect(f.runtime.getSnapshot().status).toBe('muted');
  });

  it.each(['cancel', 'playback'] as const)(
    'ends an already released manual capture on %s and ignores its late recognition',
    async (interruption) => {
      const f = fixture();
      await f.start();
      f.request();
      f.holdFinal();
      f.runtime.manualSend();
      await settle();
      expect(f.runtime.getSnapshot().status).toBe('finalizing');
      expect(f.track.stop).toHaveBeenCalledOnce();
      if (interruption === 'cancel') f.runtime.cancel();
      else {
        f.runtime.setPlaybackActive(true);
        f.runtime.setPlaybackActive(false);
      }
      expect(f.runtime.getSnapshot()).toMatchObject({
        status: 'muted',
        active: false,
        dirty: false,
      });
      expect(Context.all[0]!.close).toHaveBeenCalledOnce();
      expect(f.engine.dispose).toHaveBeenCalledOnce();
      f.finishFinal();
      await settle();
      expect(f.onReady).not.toHaveBeenCalled();
      expect(f.runtime.getSnapshot().status).toBe('muted');
      await f.start();
      expect(f.runtime.getSnapshot().status).toBe('standby');
      expect(Context.all).toHaveLength(2);
      expect(Worklet.all).toHaveLength(2);
      expect(f.createEngine).toHaveBeenCalledTimes(2);
    },
  );

  it.each(['ready', 'timeout', 'cancel', 'playback'])(
    'ends a request that never pauses at the recording limit: %s',
    async (completion) => {
      const f = fixture();
      let edgeSamples: number[] = [];
      f.onReady.mockImplementation((pcm: ArrayBuffer) => {
        const view = new DataView(pcm);
        edgeSamples = [view.getInt16(0, true), view.getInt16(pcm.byteLength - 2, true)];
        return true;
      });
      await f.start();
      f.node().hold = true;
      f.request();
      while (f.node().frames < 1_920_640) f.node().emit(new Float32Array(1600).fill(0.5));
      f.holdFinal();
      f.node().flush();
      await settle();
      expect(f.engine.flush).toHaveBeenCalledOnce();
      expect(f.track.stop).toHaveBeenCalledOnce();
      expect(f.lease.release).toHaveBeenCalledOnce();
      expect(f.runtime.getSnapshot().status).toBe('finalizing');
      f.node().emit(new Float32Array(160).fill(-0.5));
      if (completion === 'timeout') {
        await vi.advanceTimersByTimeAsync(9999);
        expect(f.runtime.getSnapshot().status).toBe('finalizing');
        await vi.advanceTimersByTimeAsync(1);
        expect(f.runtime.getSnapshot().status).toBe('unavailable');
      } else if (completion === 'cancel') f.runtime.cancel();
      else if (completion === 'playback') {
        f.runtime.setPlaybackActive(true);
        f.runtime.setPlaybackActive(false);
      }
      f.finishFinal();
      await settle();
      if (completion === 'ready') {
        expect(f.onReady).toHaveBeenCalledOnce();
        expect(f.onReady.mock.calls[0]![0].byteLength).toBe(3_840_000);
        expect(f.onReady.mock.calls[0]![1]).toBe('fixed');
        expect(f.onReady.mock.calls[0]![2]).toBe('limit');
        expect(edgeSamples).toEqual([16_384, 16_384]);
      } else expect(f.onReady).not.toHaveBeenCalled();
      expect(f.runtime.getSnapshot()).toMatchObject({ active: false, dirty: false });
      f.runtime.manualSend();
      await settle();
      expect(f.onReady).toHaveBeenCalledTimes(completion === 'ready' ? 1 : 0);
      expect(f.track.stop).toHaveBeenCalledOnce();
      expect(f.lease.release).toHaveBeenCalledOnce();
    },
  );

  it('keeps the manual recognition deadline after releasing capture and fails closed if it never responds', async () => {
    const f = fixture();
    await f.start();
    f.request();
    f.holdFinal();
    f.runtime.manualSend();
    await settle();
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(f.lease.release).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(9999);
    expect(f.runtime.getSnapshot().status).toBe('finalizing');
    await vi.advanceTimersByTimeAsync(1);
    expect(f.runtime.getSnapshot()).toMatchObject({
      status: 'unavailable',
      error: 'overloaded',
      dirty: false,
      active: false,
    });
    f.finishFinal();
    await settle();
    expect(f.onReady).not.toHaveBeenCalled();
    expect(f.track.stop).toHaveBeenCalledOnce();
  });

  it('stops a manual wake-only completion instead of showing standby with a released microphone', async () => {
    const f = fixture();
    await f.start();
    f.node().emit(new Float32Array(320).fill(0.25));
    f.callbacks().candidate(320);
    f.setProof({ phraseStartSample: 0, phraseEndSample: 320 });
    f.runtime.manualSend();
    await settle();
    expect(f.runtime.getSnapshot()).toMatchObject({ status: 'muted', active: false, dirty: false });
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(f.onReady).not.toHaveBeenCalled();
  });

  it('waits through a 3-second wake pause and sends only after verified request speech ends', async () => {
    const f = fixture();
    f.runtime.setSilenceMs(1000);
    await f.start();
    f.node().emit(new Float32Array(320).fill(0.25));
    f.node().emit(new Float32Array(160));
    f.callbacks().candidate(480);
    f.verify({ phraseStartSample: 0, phraseEndSample: 320 });
    f.silence(48_000);
    await settle();
    expect(f.runtime.getSnapshot().status).toBe('waiting-speech');
    expect(f.engine.flush).not.toHaveBeenCalled();
    expect(f.onReady).not.toHaveBeenCalled();
    f.node().emit(new Float32Array(320).fill(0.5));
    f.silence(16_000);
    await settle();
    expect(f.onReady).toHaveBeenCalledOnce();
    expect(f.onReady.mock.calls[0]![0].byteLength).toBe((48_800 - 320) * 2);
  });

  it('resets standby recognition only before push after sustained nonspeech and an idle engine acknowledgement', async () => {
    const f = fixture();
    const idle = vi.fn(() => false);
    f.engine.resetWhenIdle = idle;
    await f.start();
    f.silence(320_000);
    expect(idle).toHaveBeenCalledWith(318_400);
    expect(f.engine.reset).toHaveBeenCalledTimes(1);
    idle.mockReturnValue(true);
    f.node().emit(new Float32Array(1600));
    expect(idle).toHaveBeenLastCalledWith(320_000);
    expect(idle.mock.invocationCallOrder.at(-1)!).toBeLessThan(
      vi.mocked(f.engine.push).mock.invocationCallOrder.at(-1)!,
    );
    f.node().emit(new Float32Array(1600));
    expect(idle).toHaveBeenCalledTimes(2);
  });

  it('does not reset standby recognition because only the end of a chunk is nonspeech', async () => {
    const f = fixture();
    const idle = vi.fn(() => true);
    f.engine.resetWhenIdle = idle;
    await f.start();
    f.silence(318_400);
    const mixed = new Float32Array(1600);
    mixed.fill(0.5, 0, 160);
    f.node().emit(mixed);
    expect(idle).not.toHaveBeenCalled();
    f.silence(38_400);
    expect(idle).not.toHaveBeenCalled();
    f.node().emit(new Float32Array(160));
    expect(idle).toHaveBeenCalledOnce();
  });

  it('extends the stall watchdog while real PCM keeps arriving and stops after the final gap', async () => {
    const f = fixture();
    await f.start();
    await vi.advanceTimersByTimeAsync(4000);
    f.node().emit(new Float32Array(1600));
    await vi.advanceTimersByTimeAsync(4999);
    expect(f.runtime.getSnapshot().status).toBe('standby');
    await vi.advanceTimersByTimeAsync(1);
    expect(f.runtime.getSnapshot().error).toBe('interrupted');
    expect(f.track.stop).toHaveBeenCalledOnce();
  });

  it.each(['no-first-chunk', 'stalled-after-chunk'] as const)(
    'releases a silently dead worklet: %s',
    async (mode) => {
      const f = fixture();
      await f.start();
      if (mode === 'stalled-after-chunk') f.node().emit(new Float32Array(1600));
      await vi.advanceTimersByTimeAsync(5000);
      expect(f.runtime.getSnapshot()).toMatchObject({
        status: 'unavailable',
        error: 'interrupted',
        active: false,
      });
      expect(f.track.stop).toHaveBeenCalledOnce();
      expect(f.lease.release).toHaveBeenCalledOnce();
      expect(f.onReady).not.toHaveBeenCalled();
    },
  );

  it('releases capture on processorerror and ignores a stale processorerror after mute', async () => {
    const f = fixture();
    await f.start();
    const error = f.node().onprocessorerror;
    expect(error).toBeTypeOf('function');
    error?.(new Event('processorerror'));
    expect(f.runtime.getSnapshot().error).toBe('interrupted');
    expect(f.track.stop).toHaveBeenCalledOnce();
    f.runtime.mute();
    error?.(new Event('processorerror'));
    expect(f.runtime.getSnapshot().status).toBe('muted');
  });

  it('keeps local standby through visibility changes and drops all app playback audio', async () => {
    const f = fixture();
    await f.start();
    document.dispatchEvent(new Event('visibilitychange'));
    expect(f.runtime.getSnapshot().status).toBe('standby');
    expect(f.track.stop).not.toHaveBeenCalled();
    f.runtime.setPlaybackActive(true);
    f.node().emit(new Float32Array(1600).fill(0.5));
    f.callbacks().candidate(1600);
    expect(f.runtime.getSnapshot().dirty).toBe(false);
    expect(f.engine.push).not.toHaveBeenCalled();
    f.runtime.setPlaybackActive(false);
    f.node().emit(new Float32Array(1600));
    expect(f.engine.push).toHaveBeenCalledOnce();
  });

  it('keeps wake-only, near-phrase and ordinary ambient samples entirely local', async () => {
    const f = fixture();
    await f.start();
    f.silence(16000);
    expect(f.onReady).not.toHaveBeenCalled();
    f.setProof({ phraseStartSample: 16000, phraseEndSample: 16320 });
    f.node().emit(new Float32Array(320).fill(0.25));
    f.callbacks().candidate(16320);
    f.verify({ phraseStartSample: 16000, phraseEndSample: 16320 });
    f.silence(80000);
    await settle();
    expect(f.onReady).not.toHaveBeenCalled();
    expect(f.runtime.getSnapshot().status).toBe('standby');
    f.node().emit(new Float32Array(320).fill(0.25));
    f.callbacks().candidate(f.node().frames);
    f.setProof(undefined);
    f.silence(80000);
    await settle();
    expect(f.onReady).not.toHaveBeenCalled();
    expect(f.runtime.getSnapshot().status).toBe('standby');
  });

  it('cancels before a pending flush and ignores its late callbacks', async () => {
    const f = fixture();
    await f.start();
    f.request();
    f.node().hold = true;
    f.silence();
    f.runtime.cancel();
    f.node().flush();
    await settle();
    expect(f.onReady).not.toHaveBeenCalled();
    expect(f.runtime.getSnapshot()).toMatchObject({ status: 'standby', dirty: false });
  });

  it.each([
    'mute',
    'pagehide',
    'track-ended',
    'track-mute',
    'context',
    'devicechange',
    'identity',
    'update',
    'selection',
  ] as const)('releases capture on %s without sending stale audio', async (reason) => {
    const f = fixture();
    await f.start();
    f.request();
    if (reason === 'mute') f.runtime.mute();
    if (reason === 'pagehide') window.dispatchEvent(new Event('pagehide'));
    if (reason === 'track-ended') f.track.dispatchEvent(new Event('ended'));
    if (reason === 'track-mute') f.track.dispatchEvent(new Event('mute'));
    if (reason === 'context') {
      Context.all[0]!.state = 'suspended';
      Context.all[0]!.dispatchEvent(new Event('statechange'));
    }
    if (reason === 'devicechange') navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    if (reason === 'identity') {
      f.ineligible();
      f.node().emit(new Float32Array(160));
    }
    if (reason === 'update') {
      mocks.locked = true;
      f.node().emit(new Float32Array(160));
    }
    if (reason === 'selection') {
      mocks.device = 'other';
      f.node().emit(new Float32Array(160));
    }
    await settle();
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(f.lease.release).toHaveBeenCalledOnce();
    expect(f.engine.dispose).toHaveBeenCalled();
    expect(f.onReady).not.toHaveBeenCalled();
  });

  it('fails closed without cross-tab ownership and reports a competing capture', async () => {
    const f = fixture();
    mocks.crossTab = false;
    await f.start();
    expect(f.runtime.getSnapshot().error).toBe('unsupported');
    expect(f.createEngine).not.toHaveBeenCalled();
    mocks.crossTab = true;
    mocks.claim.mockReturnValue(undefined);
    await f.start();
    expect(f.runtime.getSnapshot().error).toBe('busy');
  });

  it('reports typed cross-tab contention as busy and releases the failed lease without capture', async () => {
    const f = fixture();
    f.lease.request.mockRejectedValue(new MicrophoneCaptureBusyError());
    await f.start();
    expect(f.runtime.getSnapshot()).toMatchObject({
      status: 'unavailable',
      error: 'busy',
      active: false,
      dirty: false,
    });
    expect(f.lease.release).toHaveBeenCalledOnce();
    expect(f.track.stop).not.toHaveBeenCalled();
    expect(Worklet.all).toHaveLength(0);
    expect(f.engine.dispose).toHaveBeenCalledOnce();
    expect(f.onReady).not.toHaveBeenCalled();
  });

  it.each([
    new DOMException('The microphone is in use in another tab.', 'NotAllowedError'),
    new Error('The microphone is in use in another tab.'),
  ])(
    'keeps actual media refusal separate from contention without parsing its message',
    async (error) => {
      const f = fixture();
      f.lease.request.mockRejectedValue(error);
      await f.start();
      expect(f.runtime.getSnapshot()).toMatchObject({
        status: 'unavailable',
        error: 'microphone',
        active: false,
        dirty: false,
      });
      expect(f.lease.release).toHaveBeenCalledOnce();
      expect(Worklet.all).toHaveLength(0);
      expect(f.onReady).not.toHaveBeenCalled();
    },
  );

  it('stops a late microphone stream returned after mute', async () => {
    const f = fixture();
    let resolve!: (stream: { getTracks: () => Track[]; getAudioTracks: () => Track[] }) => void;
    f.lease.request.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const starting = f.start();
    await settle();
    f.runtime.mute();
    resolve({ getTracks: () => [f.track], getAudioTracks: () => [f.track] });
    await starting;
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(Worklet.all).toHaveLength(0);
    expect(f.runtime.getSnapshot().status).toBe('muted');
  });

  it('times out model loading without ever requesting microphone permission', async () => {
    const f = fixture({ load: new Promise(() => undefined) });
    const starting = f.start();
    await settle();
    await vi.advanceTimersByTimeAsync(120000);
    expect(f.runtime.getSnapshot().error).toBe('timeout');
    expect(mocks.claim).not.toHaveBeenCalled();
    void starting;
  });

  it('does not retry or rearm a refused or failed handoff', async () => {
    const f = fixture({ send: () => false });
    await f.start();
    f.request();
    f.silence();
    await settle();
    expect(f.onReady).toHaveBeenCalledOnce();
    expect(f.engine.dispose).toHaveBeenCalled();
    expect(f.runtime.getSnapshot().status).toBe('muted');
  });

  it('fails a missing final worker acknowledgement instead of uploading partial audio', async () => {
    const f = fixture();
    await f.start();
    f.request();
    f.node().hold = true;
    f.silence();
    await vi.advanceTimersByTimeAsync(10000);
    expect(f.runtime.getSnapshot().status).toBe('unavailable');
    expect(f.onReady).not.toHaveBeenCalled();
    expect(f.track.stop).toHaveBeenCalledOnce();
  });

  it('rejects malformed worklet chunks and source rate labels instead of relabelling audio', async () => {
    const f = fixture();
    await f.start();
    f.node().emit(new Float32Array([NaN]));
    expect(f.runtime.getSnapshot().error).toBe('audio');
    expect(f.onReady).not.toHaveBeenCalled();
    class UnsupportedRateContext extends Context {
      override sampleRate = 192000;
    }
    vi.stubGlobal('AudioContext', UnsupportedRateContext);
    const g = fixture();
    await g.start();
    expect(g.runtime.getSnapshot().error).toBe('audio');
    expect(g.track.stop).toHaveBeenCalledOnce();
  });
  it('applies a changed silence threshold only to the next capture', async () => {
    const f = fixture();
    await f.start();
    f.request();
    f.runtime.setSilenceMs(1000);
    expect(f.runtime.getSnapshot().dirty).toBe(true);
    expect(f.track.stop).not.toHaveBeenCalled();
    f.silence(16000);
    await settle();
    expect(f.onReady).not.toHaveBeenCalled();
    f.silence(24000);
    await settle();
    expect(f.onReady).toHaveBeenCalledOnce();
    await f.start();
    f.request();
    f.silence(16000);
    await settle();
    expect(f.onReady).toHaveBeenCalledTimes(2);
    expect(() => f.runtime.setSilenceMs(NaN)).toThrow(RangeError);
  });

  it('stops on a resumed stream after a sleep-sized discontinuity', async () => {
    const f = fixture();
    await f.start();
    f.node().emit(new Float32Array(160));
    await vi.advanceTimersByTimeAsync(5001);
    f.node().emit(new Float32Array(160));
    expect(f.runtime.getSnapshot().error).toBe('interrupted');
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(f.onReady).not.toHaveBeenCalled();
  });

  it('cancels an eligibility change while the local final result is pending', async () => {
    const f = fixture();
    await f.start();
    f.request();
    f.holdFinal();
    f.silence();
    await settle();
    f.ineligible();
    f.finishFinal();
    await settle();
    expect(f.runtime.getSnapshot().error).toBe('identity');
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(f.onReady).not.toHaveBeenCalled();
  });

  it('disposes a model which resolves after cancellation and never prompts the microphone', async () => {
    let resolve!: (engine: LocalSpeechEngine) => void;
    const f = fixture({
      load: new Promise((done) => {
        resolve = done;
      }),
    });
    const starting = f.start();
    await settle();
    f.runtime.mute();
    await starting;
    resolve(f.engine);
    await settle();
    expect(f.engine.dispose).toHaveBeenCalledOnce();
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(f.runtime.getSnapshot().status).toBe('muted');
  });

  it('refuses an identity changed during engine loading before opening a stream', async () => {
    let resolve!: (engine: LocalSpeechEngine) => void;
    const f = fixture({
      load: new Promise((done) => {
        resolve = done;
      }),
    });
    const starting = f.start();
    await settle();
    f.ineligible();
    resolve(f.engine);
    await starting;
    expect(f.runtime.getSnapshot().error).toBe('identity');
    expect(mocks.claim).not.toHaveBeenCalled();
    expect(f.engine.dispose).toHaveBeenCalled();
  });

  it('reports microphone refusal and local worker failure with bounded codes', async () => {
    const f = fixture();
    f.lease.request.mockRejectedValue(new DOMException('private detail', 'NotAllowedError'));
    await f.start();
    expect(f.runtime.getSnapshot().error).toBe('microphone');
    const g = fixture();
    await g.start();
    g.callbacks().failure();
    expect(g.runtime.getSnapshot().error).toBe('engine');
    expect(g.track.stop).toHaveBeenCalledOnce();
  });

  it.each([
    [new LocalEngineOverloadError(), 'overloaded'],
    [new Error('local-engine'), 'engine'],
  ] as const)('distinguishes a slow device from failed recognition: %s', async (thrown, error) => {
    const f = fixture();
    await f.start();
    vi.mocked(f.engine.push).mockImplementation(() => {
      throw thrown;
    });
    f.node().emit(new Float32Array(1600));
    expect(f.runtime.getSnapshot()).toMatchObject({ status: 'unavailable', error });
    expect(f.track.stop).toHaveBeenCalledOnce();
    expect(f.onReady).not.toHaveBeenCalled();
  });

  it('returns to standby at once when recognition disproves a candidate', async () => {
    const f = fixture();
    await f.start();
    expect(f.callbacks().rejected()).toBe(false);
    expect(f.runtime.getSnapshot().status).toBe('standby');
    f.node().emit(new Float32Array(640).fill(0.25));
    f.callbacks().candidate(640);
    expect(f.runtime.getSnapshot()).toMatchObject({ status: 'recording', dirty: true });
    vi.mocked(f.engine.reset).mockClear();
    expect(f.callbacks().rejected()).toBe(true);
    expect(f.runtime.getSnapshot()).toMatchObject({ status: 'standby', dirty: false });
    // The engine resumes itself from the disproved phrase.
    expect(f.engine.reset).not.toHaveBeenCalled();
    // The very next wake is heard; no quiet period is needed.
    f.node().emit(new Float32Array(640).fill(0.25));
    f.callbacks().candidate(1280);
    expect(f.runtime.getSnapshot().status).toBe('recording');
    expect(f.onReady).not.toHaveBeenCalled();
  });

  it('still holds a phrase whose wake is reported ten seconds late', async () => {
    const f = fixture();
    await f.start();
    f.node().emit(new Float32Array(640).fill(0.25));
    f.silence(160_000);
    f.callbacks().candidate(160_640);
    f.verify({ phraseStartSample: 0, phraseEndSample: 320 });
    expect(f.runtime.getSnapshot().status).toBe('waiting-speech');
  });

  it('keeps a wake while its verification is behind live audio', async () => {
    const f = fixture();
    await f.start();
    vi.mocked(f.engine.recognizedSample).mockReturnValue(640);
    f.node().emit(new Float32Array(640).fill(0.25));
    f.callbacks().candidate(640);
    f.silence(96_000);
    expect(f.runtime.getSnapshot().status).toBe('recording');
    vi.mocked(f.engine.recognizedSample).mockReturnValue(96_640);
    f.silence(1600);
    expect(f.runtime.getSnapshot().status).toBe('standby');
    expect(f.onReady).not.toHaveBeenCalled();
  });

  it('releases capture when observed microphone permission is revoked', async () => {
    const permission = Object.assign(new EventTarget(), { state: 'granted' });
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: () => Promise.resolve(permission) },
    });
    const f = fixture();
    await f.start();
    await settle();
    permission.state = 'denied';
    permission.dispatchEvent(new Event('change'));
    expect(f.runtime.getSnapshot().error).toBe('microphone');
    expect(f.track.stop).toHaveBeenCalledOnce();
  });

  it('does not replay a thrown or uncertain callback and clears warm state', async () => {
    const f = fixture({
      send: () => {
        throw new Error('uncertain private response');
      },
    });
    await f.start();
    f.request();
    f.silence();
    await settle();
    expect(f.onReady).toHaveBeenCalledOnce();
    expect(f.runtime.getSnapshot().error).toBe('handoff');
    expect(f.engine.dispose).toHaveBeenCalled();
  });
});
