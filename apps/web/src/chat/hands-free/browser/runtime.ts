import {
  claimMicrophoneCapture,
  microphoneCaptureCrossTabAvailable,
  microphoneConstraints,
  MicrophoneCaptureBusyError,
  selectedMicrophoneDevice,
  type MicrophoneCaptureLease,
} from '../../microphone.js';
import {
  HandsFreeCaptureSession,
  type CaptureEvent,
  type FinalizeEvent,
  type FinalizeReason,
} from '../capture-session.js';
import {
  createLocalSpeechEngine,
  LocalEngineOverloadError,
  type LocalEngineFactory,
  type LocalSpeechEngine,
  type LocalWakeBoundary,
} from './local-engine.js';
import { HANDS_FREE_WORKLET_SOURCE } from './pcm-worklet.js';

export type HandsFreeStatus =
  | 'paused'
  | 'muted'
  | 'loading'
  | 'standby'
  | 'waiting-speech'
  | 'recording'
  | 'pending-send'
  | 'finalizing'
  | 'sending'
  | 'unavailable';
export type HandsFreeError =
  | 'unsupported'
  | 'busy'
  | 'microphone'
  | 'engine'
  | 'overloaded'
  | 'interrupted'
  | 'identity'
  | 'timeout'
  | 'audio'
  | 'handoff';
export interface BrowserHandsFreeSnapshot {
  status: HandsFreeStatus;
  identity: string | undefined;
  error: HandsFreeError | undefined;
  dirty: boolean;
  active: boolean;
}
export interface BrowserHandsFreeOptions {
  /** Must check current fixed identity, update lock, composer and upload/admission readiness. */
  isEligible(identity: string): boolean;
  /** True only for a proven admitted request. False/throw must never trigger replay or re-arm. */
  onReady(pcm: ArrayBuffer, identity: string, reason: FinalizeReason): boolean | Promise<boolean>;
  silenceMs?: number;
  /** Qualification/test seam; production uses the local pinned recognizer and WebRTC VAD. */
  createEngine?: LocalEngineFactory;
}
interface WarmResources {
  context: AudioContext;
  abort: AbortController;
  engine?: LocalSpeechEngine;
  workletReady?: Promise<void>;
}
interface Capture {
  version: number;
  identity: string;
  deviceId: string;
  processing?: boolean;
  resetPending?: boolean;
  core: HandsFreeCaptureSession;
  generation: number;
  /** Fixed for this capture, like the identity. */
  silenceMs: number;
  warm: WarmResources;
  lease: MicrophoneCaptureLease;
  stream?: MediaStream;
  source?: MediaStreamAudioSourceNode;
  node?: AudioWorkletNode;
  gain?: GainNode;
  sequence: number;
  nextSample: number;
  lastFrameAt: number;
  lastSpeechAtSample: number;
  microphoneReleased: boolean;
  watchdog: ReturnType<typeof setTimeout> | undefined;
  engineStart: number;
  marker: number;
  activeToken: number | undefined;
  flushing: Map<number, { resolve(sample: number): void; reject(): void }>;
  cleanup: (() => void)[];
}

/**
 * A wake can be reported ten seconds late before the engine declares an overload, and its phrase
 * must still be in volatile memory then.
 */
const PRE_ROLL_MS = 12_000;

class FinalizationDeadlineError extends Error {}

/** Constructing/subscribing never captures. Only explicit start may ask for local microphone use. */
export class BrowserHandsFree {
  private state: BrowserHandsFreeSnapshot = {
    status: 'muted',
    identity: undefined,
    error: undefined,
    dirty: false,
    active: false,
  };
  private listeners = new Set<() => void>();
  private warm: WarmResources | undefined;
  private capture: Capture | undefined;
  private version = 0;
  private disposed = false;
  private playback = false;
  private silenceMs: number;
  private setupTimer: ReturnType<typeof setTimeout> | undefined;
  private cleanup: (() => void)[] = [];

  constructor(private readonly options: BrowserHandsFreeOptions) {
    this.silenceMs = options.silenceMs ?? 2500;
    this.validateSilence(this.silenceMs);
    const interrupt = () => {
      if (this.capture || this.state.status === 'loading') this.fail('interrupted');
    };
    const pagehide = () => this.stop();
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', pagehide);
      this.cleanup.push(() => window.removeEventListener('pagehide', pagehide));
    }
    if (typeof navigator !== 'undefined') {
      navigator.mediaDevices?.addEventListener?.('devicechange', interrupt);
      this.cleanup.push(() =>
        navigator.mediaDevices?.removeEventListener?.('devicechange', interrupt),
      );
    }
    // Visibility alone is deliberately not an interruption: an armed recipe remains locally live.
  }
  getSnapshot = (): BrowserHandsFreeSnapshot => this.state;
  subscribe = (listener: () => void): (() => void) => {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private publish(patch: Partial<BrowserHandsFreeSnapshot>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  private eligible(identity: string): boolean {
    return !this.disposed && this.options.isEligible(identity);
  }
  private current(capture: Capture): boolean {
    return (
      this.capture === capture &&
      capture.version === this.version &&
      selectedMicrophoneDevice() === capture.deviceId &&
      this.eligible(capture.identity)
    );
  }
  private valid(capture: Capture): boolean {
    if (this.current(capture)) return true;
    if (this.capture === capture) this.fail('identity');
    return false;
  }

  private validateSilence(milliseconds: number): void {
    if (
      !Number.isFinite(milliseconds) ||
      milliseconds <= 0 ||
      milliseconds > 60_000 ||
      Math.round(milliseconds * 16) < 1
    )
      throw new RangeError('Invalid hands-free silence threshold.');
  }

  setSilenceMs = (milliseconds: number): void => {
    this.validateSilence(milliseconds);
    if (milliseconds === this.silenceMs) return;
    this.silenceMs = milliseconds;
    // The existing session keeps its own threshold; this value applies at the next arm.
  };

  private initializeWorklet(warm: WarmResources): Promise<void> {
    if (warm.workletReady) return warm.workletReady;
    const url = URL.createObjectURL(
      new Blob([HANDS_FREE_WORKLET_SOURCE], { type: 'text/javascript' }),
    );
    // Processor names belong to the AudioContext, which survives successful handoffs.
    // Share its one initialization; a fresh context gets its own registration after mute/failure.
    warm.workletReady = new Promise<void>((resolve, reject) => {
      const signal = warm.abort.signal;
      let settled = false;
      const finish = (ready: boolean) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', abort);
        URL.revokeObjectURL(url);
        if (ready) resolve();
        else reject(new Error('audio'));
      };
      const abort = () => finish(false);
      signal.addEventListener('abort', abort, { once: true });
      if (signal.aborted) {
        abort();
        return;
      }
      try {
        void warm.context.audioWorklet.addModule(url).then(
          () => finish(true),
          () => finish(false),
        );
      } catch {
        finish(false);
      }
    });
    return warm.workletReady;
  }

  start = async (identity: string): Promise<void> => {
    if (this.disposed || (this.capture?.identity === identity && this.current(this.capture)))
      return;
    if (this.capture || this.state.status === 'loading') this.stop();
    if (!identity || !this.eligible(identity) || this.playback || this.state.status === 'sending')
      return;
    if (
      globalThis.isSecureContext === false ||
      typeof AudioContext === 'undefined' ||
      typeof AudioWorkletNode === 'undefined' ||
      typeof navigator.mediaDevices?.getUserMedia !== 'function' ||
      !microphoneCaptureCrossTabAvailable()
    ) {
      this.fail('unsupported');
      return;
    }
    const version = ++this.version;
    this.publish({ status: 'loading', identity, error: undefined, active: true, dirty: false });
    this.setupTimer = setTimeout(() => {
      if (version === this.version) this.fail('timeout');
    }, 120_000);
    let problem: HandsFreeError = 'engine';
    try {
      let warm = this.warm;
      if (!warm) {
        const context = new AudioContext({ sampleRate: 16000 });
        warm = { context, abort: new AbortController() };
        this.warm = warm;
        // Called synchronously before the first await, preserving the explicit user gesture.
        const resumed = context.resume();
        await resumed;
        if (version !== this.version || !this.eligible(identity)) {
          if (version === this.version) this.fail('identity');
          return;
        }
        const signal = warm.abort.signal;
        const loading = (this.options.createEngine ?? createLocalSpeechEngine)(
          {
            candidate: this.candidate,
            boundary: this.boundary,
            rejected: this.rejected,
            failure: () => this.fail('engine'),
          },
          signal,
        );
        void loading.then(
          (engine) => {
            if (signal.aborted) engine.dispose();
          },
          () => undefined,
        );
        let cancelLoad!: () => void;
        const cancelled = new Promise<never>((_resolve, reject) => {
          cancelLoad = () => reject(new Error('cancelled'));
          signal.addEventListener('abort', cancelLoad, { once: true });
          if (signal.aborted) cancelLoad();
        });
        try {
          warm.engine = await Promise.race([loading, cancelled]);
        } finally {
          signal.removeEventListener('abort', cancelLoad);
        }
      } else await warm.context.resume();
      if (version !== this.version || !this.eligible(identity)) {
        if (version === this.version) this.fail('identity');
        return;
      }
      if (!warm.engine || warm.context.state !== 'running') throw new Error('engine');
      warm.engine.reset(0);
      problem = 'busy';
      const lease = claimMicrophoneCapture({ requireCrossTab: true });
      if (!lease) throw new Error('busy');
      const core = new HandsFreeCaptureSession({
        preRollMs: PRE_ROLL_MS,
      });
      const capture: Capture = {
        version,
        identity,
        deviceId: selectedMicrophoneDevice(),
        core,
        generation: core.arm(identity),
        silenceMs: this.silenceMs,
        warm,
        lease,
        sequence: 0,
        nextSample: 0,
        lastFrameAt: performance.now(),
        lastSpeechAtSample: 0,
        microphoneReleased: false,
        watchdog: undefined,
        engineStart: 0,
        marker: 0,
        activeToken: undefined,
        flushing: new Map(),
        cleanup: [],
      };
      this.capture = capture;
      problem = 'microphone';
      const stream = await lease.request({
        audio: {
          ...microphoneConstraints(capture.deviceId),
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (!this.current(capture)) {
        stream.getTracks().forEach((track) => track.stop());
        lease.release();
        if (this.capture === capture) this.fail('identity');
        return;
      }
      capture.stream = stream;
      if (
        !stream.getAudioTracks().length ||
        stream.getAudioTracks().some((track) => track.readyState === 'ended' || track.muted)
      )
        throw new Error('microphone');
      problem = 'audio';
      await this.initializeWorklet(warm);
      if (!this.valid(capture)) return;
      if (
        !Number.isFinite(warm.context.sampleRate) ||
        warm.context.sampleRate < 8000 ||
        warm.context.sampleRate > 96000
      )
        throw new Error('audio');
      capture.source = warm.context.createMediaStreamSource(stream);
      capture.node = new AudioWorkletNode(warm.context, 'goblin-hands-free-pcm', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      capture.gain = warm.context.createGain();
      capture.gain.gain.value = 0;
      capture.node.port.onmessage = ({ data }: MessageEvent<unknown>) =>
        this.receive(capture, data);
      capture.source.connect(capture.node);
      capture.node.connect(capture.gain);
      capture.gain.connect(warm.context.destination);
      const interrupt = () => {
        if (this.capture === capture && !capture.microphoneReleased) this.fail('interrupted');
      };
      capture.node.onprocessorerror = interrupt;
      capture.lastFrameAt = performance.now();
      this.watchCapture(capture);
      capture.cleanup.push(() => clearTimeout(capture.watchdog));
      const contextChanged = () => {
        if (warm.context.state !== 'running') interrupt();
      };
      warm.context.addEventListener('statechange', contextChanged);
      capture.cleanup.push(() => warm.context.removeEventListener('statechange', contextChanged));
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('ended', interrupt);
        track.addEventListener('mute', interrupt);
        capture.cleanup.push(() => {
          track.removeEventListener('ended', interrupt);
          track.removeEventListener('mute', interrupt);
        });
      }
      void this.watchPermission(capture);
      clearTimeout(this.setupTimer);
      this.setupTimer = undefined;
      this.sync(capture);
    } catch (error) {
      if (version === this.version)
        this.fail(error instanceof MicrophoneCaptureBusyError ? 'busy' : problem);
    }
  };
  retry = (identity: string): Promise<void> => this.start(identity);

  private watchCapture(capture: Capture): void {
    capture.watchdog = setTimeout(
      () => {
        if (this.capture !== capture || capture.microphoneReleased) return;
        if (!this.valid(capture)) return;
        const remaining = 5000 - (performance.now() - capture.lastFrameAt);
        if (remaining <= 0) this.fail('interrupted');
        else this.watchCapture(capture);
      },
      Math.max(1, 5000 - (performance.now() - capture.lastFrameAt)),
    );
  }

  private async watchPermission(capture: Capture): Promise<void> {
    try {
      const permission = await navigator.permissions.query({ name: 'microphone' });
      if (!this.current(capture) || capture.microphoneReleased) return;
      const changed = () => {
        if (permission.state !== 'granted' && this.capture === capture) this.fail('microphone');
      };
      permission.addEventListener('change', changed);
      capture.cleanup.push(() => permission.removeEventListener('change', changed));
      changed();
    } catch {
      /* Chromium may omit this observation; track/context failures still stop capture. */
    }
  }
  private candidate = (observedAtSample: number): void => {
    const capture = this.capture;
    if (!capture || this.playback || !this.valid(capture)) return;
    capture.core.candidateWake({ generation: capture.generation, observedAtSample });
    this.sync(capture);
  };
  private boundary = (boundary: LocalWakeBoundary): void => {
    const capture = this.capture;
    if (!capture || this.playback || !this.valid(capture)) return;
    const candidateId = capture.core.snapshot().candidateId;
    if (candidateId === undefined) return;
    this.events(
      capture,
      capture.core.verifyWakeBoundary({ ...boundary, generation: capture.generation, candidateId }),
    );
    this.sync(capture);
  };
  private rejected = (): boolean => {
    const capture = this.capture;
    if (!capture || this.playback || !this.valid(capture)) return false;
    const candidateId = capture.core.snapshot().candidateId;
    // A pending finalization reads the same evidence from its own flush.
    if (candidateId === undefined || capture.activeToken !== undefined) return false;
    capture.core.releaseWake(capture.generation, candidateId);
    this.sync(capture);
    return true;
  };

  private receive(capture: Capture, data: unknown): void {
    if (!this.valid(capture)) return;
    if (!data || typeof data !== 'object') {
      this.fail('audio');
      return;
    }
    const message = data as {
      type?: unknown;
      sequence?: unknown;
      samples?: unknown;
      marker?: unknown;
      frames?: unknown;
    };
    if (message.type === 'flushed') {
      if (
        message.sequence !== capture.sequence ||
        message.frames !== capture.nextSample ||
        !Number.isSafeInteger(message.marker)
      ) {
        this.fail('audio');
        return;
      }
      const marker = message.marker as number;
      capture.flushing.get(marker)?.resolve(capture.nextSample);
      capture.flushing.delete(marker);
      return;
    }
    if (
      message.type !== 'chunk' ||
      message.sequence !== capture.sequence + 1 ||
      !(message.samples instanceof ArrayBuffer) ||
      !message.samples.byteLength ||
      message.samples.byteLength > 1600 * 4 ||
      message.samples.byteLength % 4
    ) {
      this.fail('audio');
      return;
    }
    const samples = new Float32Array(message.samples);
    if (samples.some((value) => !Number.isFinite(value))) {
      this.fail('audio');
      return;
    }
    if (capture.sequence > 0 && performance.now() - capture.lastFrameAt > 5000) {
      this.fail('interrupted');
      return;
    }
    capture.lastFrameAt = performance.now();
    capture.sequence++;
    const startSample = capture.nextSample;
    capture.nextSample += samples.length;
    try {
      if (!this.playback) {
        capture.processing = true;
        let lastSpeech = false;
        for (let offset = 0; offset < samples.length; offset += 160) {
          const frame = samples.subarray(offset, Math.min(samples.length, offset + 160));
          const speech = capture.warm.engine!.speech(frame);
          lastSpeech = speech;
          if (speech) capture.lastSpeechAtSample = startSample + offset + frame.length;
          this.events(
            capture,
            capture.core.append({
              generation: capture.generation,
              startSample: startSample + offset,
              samples: frame,
              speech,
              request: capture.warm.engine!.request(capture.silenceMs),
              recognizedThroughSample: capture.warm.engine!.recognizedSample(),
            }),
          );
          if (this.capture !== capture) return;
        }
        capture.processing = false;
        if (capture.resetPending) {
          capture.resetPending = false;
          capture.warm.engine!.reset(capture.nextSample);
          capture.engineStart = capture.nextSample;
        } else {
          // Reset only before queuing this chunk, after sustained acoustic silence and
          // an atomic decoder check that no earlier wake result is still pending.
          if (
            capture.core.snapshot().state === 'standby' &&
            capture.nextSample - capture.engineStart >= 20 * 16000 &&
            capture.nextSample - capture.lastSpeechAtSample >= 2500 * 16 &&
            !lastSpeech &&
            capture.warm.engine!.resetWhenIdle?.(startSample)
          )
            capture.engineStart = startSample;
          capture.warm.engine!.push(samples, startSample);
        }
      }
      capture.node!.port.postMessage({ type: 'ack', sequence: capture.sequence });
      this.sync(capture);
    } catch (error) {
      this.fail(error instanceof LocalEngineOverloadError ? 'overloaded' : 'engine');
    } finally {
      samples.fill(0);
    }
  }

  private events(capture: Capture, events: CaptureEvent[]): void {
    for (const event of events) {
      if (this.capture !== capture) return;
      if (event.type === 'finalize') {
        capture.activeToken = event.token;
        void this.finalize(capture, event);
      }
      if (event.type === 'discarded') {
        if (event.reason === 'invalid-audio' || event.reason === 'invalid-flush') {
          this.fail('audio');
          return;
        }
        capture.activeToken = undefined;
        if (capture.microphoneReleased) {
          this.stop();
          return;
        }
        if (capture.processing) capture.resetPending = true;
        else {
          capture.warm.engine!.reset(capture.nextSample);
          capture.engineStart = capture.nextSample;
        }
      }
      if (event.type === 'ready') {
        void this.handoff(capture, event.pcm, event.reason);
      }
    }
  }
  private flush(capture: Capture): Promise<number> {
    return new Promise((resolve, reject) => {
      const marker = ++capture.marker;
      capture.flushing.set(marker, { resolve, reject: () => reject(new Error('audio')) });
      capture.node!.port.postMessage({ type: 'flush', marker });
    });
  }
  private async finalize(capture: Capture, event: FinalizeEvent): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const deadline = new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new FinalizationDeadlineError()), 10_000);
      });
      const result = await Promise.race([
        (async () => {
          const flushedThroughSample = await this.flush(capture);
          if (!this.valid(capture) || capture.activeToken !== event.token) return;
          // Manual Send fixes its endpoint at the acknowledged final frames. Stop
          // capture before waiting for recognition, so later speech cannot strand it.
          if (event.reason !== 'silence') this.releaseMicrophone(capture);
          const boundary = await capture.warm.engine!.flush();
          if (!this.valid(capture) || capture.activeToken !== event.token) return;
          if (!boundary) {
            this.events(capture, capture.core.rejectWake(capture.generation, event.candidateId));
            return;
          }
          this.events(
            capture,
            capture.core.verifyWakeBoundary({
              ...boundary,
              generation: capture.generation,
              candidateId: event.candidateId,
            }),
          );
          if (this.current(capture) && capture.activeToken === event.token)
            this.events(
              capture,
              capture.core.completeFinalization({
                generation: capture.generation,
                token: event.token,
                flushedThroughSample,
              }),
            );
          if (this.capture === capture && capture.activeToken === event.token)
            throw new Error('Incomplete audio finalization.');
        })(),
        deadline,
      ]);
      void result;
      if (this.capture === capture) this.sync(capture);
    } catch (error) {
      if (this.capture === capture && capture.activeToken === event.token)
        this.fail(error instanceof FinalizationDeadlineError ? 'overloaded' : 'engine');
    } finally {
      clearTimeout(timer);
    }
  }
  private async handoff(capture: Capture, pcm: ArrayBuffer, reason: FinalizeReason): Promise<void> {
    if (!this.valid(capture)) {
      new Uint8Array(pcm).fill(0);
      return;
    }
    const identity = capture.identity;
    this.releaseCapture();
    const version = ++this.version;
    this.publish({ status: 'sending', identity, error: undefined, dirty: false, active: true });
    try {
      if (!this.eligible(identity)) {
        this.stop();
        return;
      }
      const accepted = await this.options.onReady(pcm, identity, reason);
      if (version !== this.version || this.disposed) return;
      if (!accepted) this.releaseWarm();
      this.publish({
        status: 'muted',
        identity: undefined,
        error: undefined,
        active: false,
        dirty: false,
      });
    } catch {
      if (version === this.version) this.fail('handoff');
    } finally {
      new Uint8Array(pcm).fill(0);
    }
  }
  private sync(capture: Capture): void {
    if (this.capture !== capture) return;
    const snapshot = capture.core.snapshot();
    const status: HandsFreeStatus = this.playback
      ? 'paused'
      : snapshot.state === 'verifying-wake'
        ? 'recording'
        : snapshot.state === 'inactive' || snapshot.state === 'ready'
          ? 'standby'
          : snapshot.state;
    this.publish({
      status,
      identity: capture.identity,
      error: undefined,
      dirty: snapshot.candidateId !== undefined,
      active: true,
    });
  }
  manualSend = (): void => {
    const capture = this.capture;
    if (capture && this.valid(capture)) {
      this.events(capture, capture.core.send(capture.generation));
      this.sync(capture);
    }
  };
  cancel = (): void => {
    const capture = this.capture;
    if (!capture || !this.valid(capture)) return;
    // A manual/limit endpoint has already closed its stream. Cancellation must
    // stay terminal; re-arming only the core would claim standby without a microphone.
    if (capture.microphoneReleased) {
      this.stop();
      return;
    }
    capture.core.cancel(capture.generation);
    capture.generation = capture.core.arm(capture.identity, capture.nextSample);
    capture.activeToken = undefined;
    capture.warm.engine!.reset(capture.nextSample);
    capture.engineStart = capture.nextSample;
    this.sync(capture);
  };
  setPlaybackActive = (active: boolean): void => {
    if (this.playback === active) return;
    this.playback = active;
    this.cancel();
    const capture = this.capture;
    if (capture && !active) {
      capture.generation = capture.core.arm(capture.identity, capture.nextSample);
      capture.warm.engine!.reset(capture.nextSample);
      capture.engineStart = capture.nextSample;
    }
  };
  private releaseCapture(): void {
    const capture = this.capture;
    this.capture = undefined;
    if (!capture) return;
    capture.core.cancel(capture.generation);
    // Release all decoder words/audio now, retaining only reusable static model weights.
    capture.warm.engine?.reset(capture.nextSample);
    for (const pending of capture.flushing.values()) pending.reject();
    capture.flushing.clear();
    this.releaseMicrophone(capture);
  }
  private releaseMicrophone(capture: Capture): void {
    if (capture.microphoneReleased) return;
    capture.microphoneReleased = true;
    capture.node?.port.postMessage({ type: 'stop' });
    if (capture.node) {
      capture.node.port.onmessage = null;
      capture.node.onprocessorerror = null;
    }
    capture.cleanup.forEach((cleanup) => cleanup());
    capture.cleanup = [];
    capture.stream?.getTracks().forEach((track) => track.stop());
    capture.source?.disconnect();
    capture.node?.disconnect();
    capture.gain?.disconnect();
    capture.lease.release();
  }
  private releaseWarm(): void {
    const warm = this.warm;
    this.warm = undefined;
    if (!warm) return;
    warm.abort.abort();
    warm.engine?.dispose();
    void warm.context.close().catch(() => undefined);
  }
  private fail(error: HandsFreeError): void {
    this.version++;
    clearTimeout(this.setupTimer);
    this.setupTimer = undefined;
    this.releaseCapture();
    this.releaseWarm();
    this.publish({
      status: 'unavailable',
      identity: undefined,
      error,
      dirty: false,
      active: false,
    });
  }
  stop = (): void => {
    this.version++;
    clearTimeout(this.setupTimer);
    this.setupTimer = undefined;
    this.releaseCapture();
    this.releaseWarm();
    this.publish({
      status: 'muted',
      identity: undefined,
      error: undefined,
      dirty: false,
      active: false,
    });
  };
  mute = (): void => this.stop();
  dispose = (): void => {
    if (this.disposed) return;
    this.stop();
    this.disposed = true;
    this.cleanup.forEach((cleanup) => cleanup());
    this.cleanup = [];
    this.listeners.clear();
  };
}
