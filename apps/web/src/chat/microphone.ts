import { getChatUpdateLocked } from '../pwa/chat-update-lock.js';

export const MICROPHONE_DEVICE_KEY = 'graphgoblin.microphone.device.v1';
export const MICROPHONE_SETUP_TIMEOUT_MS = 30_000;
export const MICROPHONE_CHECK_LIMIT_MS = 30_000;

// A choice survives storage failure for this document. Nothing about permission, a successful
// check, listening or mute is persisted: those are not evidence of capture on a later launch.
let selectedDevice: string | undefined;
let selectionUnstored = false;
export function selectedMicrophoneDevice(): string {
  if (selectionUnstored) return selectedDevice ?? '';
  try {
    const stored = localStorage.getItem(MICROPHONE_DEVICE_KEY) ?? '';
    // A later storage failure must not turn a previously read exact choice into another input.
    // Successful future reads still observe a preference changed elsewhere on this origin.
    selectedDevice = stored === 'default' ? '' : stored;
    return selectedDevice;
  } catch {
    return selectedDevice ?? '';
  }
}

/** Empty string means the system default, never the first enumerated physical microphone. */
export function microphoneConstraints(deviceId: string): MediaTrackConstraints {
  return deviceId ? { deviceId: { exact: deviceId } } : {};
}

export interface MicrophoneCaptureLease {
  request(constraints: MediaStreamConstraints): Promise<MediaStream>;
  release(): void;
}
/** A known origin-wide lease conflict; permission/device errors retain their original type. */
export class MicrophoneCaptureBusyError extends Error {
  override readonly name = 'MicrophoneCaptureBusyError';
  constructor() {
    super('The microphone is in use in another tab.');
  }
}
let captureOwner: MicrophoneCaptureLease | undefined;
// Resolving a lock callback's hold does not synchronously release the browser's lock. A new
// local lease can be claimed immediately, but its request waits for that prior release to finish.
let captureLockCompletion: Promise<void> | undefined;
// Shared by the management app and Goblin on this origin; no audio or device identity is shared.
const MICROPHONE_CAPTURE_LOCK = 'graphgoblin.microphone.capture';

export function microphoneCaptureCrossTabAvailable(): boolean {
  return typeof navigator !== 'undefined' && typeof navigator.locks?.request === 'function';
}

/** A document reservation plus, when supported, an origin-wide lock; never steals a capture. */
export function claimMicrophoneCapture(
  options: { requireCrossTab?: boolean } = {},
): MicrophoneCaptureLease | undefined {
  const requireCrossTab = options.requireCrossTab === true;
  if (captureOwner || (requireCrossTab && !microphoneCaptureCrossTabAvailable())) return undefined;
  const previousLockCompletion = captureLockCompletion;
  let released = false;
  let pending = false;
  let requested = false;
  let releaseLock!: () => void;
  const untilReleased = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  const relinquish = () => {
    if (released && !pending && captureOwner === lease) captureOwner = undefined;
  };
  const lease: MicrophoneCaptureLease = {
    request: async (constraints) => {
      if (released || requested) throw new Error('Microphone capture is no longer available.');
      requested = true;
      pending = true;
      const accept = (stream: MediaStream) => {
        if (released) {
          stream.getTracks().forEach((track) => track.stop());
          throw new Error('Microphone request was cancelled.');
        }
        return stream;
      };
      try {
        // Callers still create/resume AudioContext synchronously in their initiating gesture.
        // Only permission acquisition waits, and only for this document's own previous lock.
        if (previousLockCompletion) await previousLockCompletion;
        if (released) throw new Error('Microphone request was cancelled.');
        if (!microphoneCaptureCrossTabAvailable()) {
          if (requireCrossTab)
            throw new Error('Cross-tab microphone ownership is unavailable in this browser.');
          return accept(await navigator.mediaDevices.getUserMedia(constraints));
        }
        return await new Promise<MediaStream>((resolve, reject) => {
          const locked = navigator.locks.request(
            MICROPHONE_CAPTURE_LOCK,
            { mode: 'exclusive', ifAvailable: true },
            async (lock) => {
              if (!lock) throw new MicrophoneCaptureBusyError();
              if (released) throw new Error('Microphone request was cancelled.');
              const stream = accept(await navigator.mediaDevices.getUserMedia(constraints));
              resolve(stream);
              // The lock callback stays pending for the entire capture. A release during
              // getUserMedia cannot reach here until its late stream has been stopped.
              await untilReleased;
            },
          );
          // Web Locks settles its request promise after releasing the lock. Normalize failure
          // for the next local handoff while preserving this request's original rejection.
          const completion = locked.then(
            () => undefined,
            () => undefined,
          );
          captureLockCompletion = completion;
          void completion.then(() => {
            if (captureLockCompletion === completion) captureLockCompletion = undefined;
          });
          void locked.catch(reject);
        });
      } finally {
        pending = false;
        relinquish();
      }
    },
    release: () => {
      released = true;
      releaseLock();
      // getUserMedia has no abort API. Keep both reservations until a late result is stopped
      // or rejected, rather than opening a competing request behind its permission UI.
      relinquish();
    },
  };
  captureOwner = lease;
  return lease;
}

export interface MicrophoneDevice {
  deviceId: string;
  label: string;
}
export interface MicrophoneProblem {
  kind:
    | 'unsupported'
    | 'busy'
    | 'blocked'
    | 'missing'
    | 'unavailable'
    | 'audio-start'
    | 'interrupted'
    | 'timeout';
  message: string;
}
export interface MicrophoneState {
  supported: boolean;
  status: 'idle' | 'checking' | 'active' | 'stopped' | 'error' | 'unsupported';
  /** An observation from Permissions API only; unknown when that API cannot answer. */
  permission: PermissionState | 'unknown';
  devices: readonly MicrophoneDevice[];
  devicesKnown: boolean;
  selectedDeviceId: string;
  /** Undefined while browser privacy restrictions prevent a useful device inventory. */
  selectionAvailable: boolean | undefined;
  /** Linear RMS of the latest local analyser samples, clamped to [0, 1]. No audio is retained. */
  level: number;
  error: MicrophoneProblem | undefined;
  stoppedReason: 'user' | 'selection' | 'hidden' | 'pagehide' | 'limit' | 'disposed' | undefined;
}
interface Check {
  lease: MicrophoneCaptureLease;
  cancel: () => void;
  context?: AudioContext;
  stream?: MediaStream;
  source?: MediaStreamAudioSourceNode;
  analyser?: AnalyserNode;
  frame?: number;
  setupTimer?: ReturnType<typeof setTimeout>;
  limitTimer?: ReturnType<typeof setTimeout>;
  cleanup: (() => void)[];
}

export function microphoneCheckAvailable(): boolean {
  return (
    globalThis.isSecureContext !== false &&
    typeof navigator !== 'undefined' &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof AudioContext !== 'undefined' &&
    typeof requestAnimationFrame === 'function'
  );
}

function captureProblem(error: unknown): MicrophoneProblem {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return {
        kind: 'blocked',
        message:
          'Microphone access was blocked. Check microphone access in browser site settings and operating-system privacy settings, then retry.',
      };
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError')
      return {
        kind: 'missing',
        message:
          'The selected microphone is unavailable. Reconnect it or choose a microphone, then retry.',
      };
  }
  return {
    kind: 'unavailable',
    message:
      'The microphone could not be opened. Check the device and other apps using it, then retry.',
  };
}

/** Local setup only. Construct/refresh/select never capture; start must come from a user action. */
export class MicrophoneController {
  private state: MicrophoneState;
  private listeners = new Set<() => void>();
  private cleanup: (() => void)[] = [];
  private permissionCleanup: (() => void) | undefined;
  private permissionVersion = 0;
  private deviceVersion = 0;
  private devicesRevealed = false;
  private defaultInputAvailable = false;
  private disposed = false;
  private check: Check | undefined;

  constructor() {
    const supported = microphoneCheckAvailable();
    this.state = {
      supported,
      status: supported ? 'idle' : 'unsupported',
      permission: 'unknown',
      devices: [{ deviceId: '', label: 'System default' }],
      devicesKnown: false,
      selectedDeviceId: selectedMicrophoneDevice(),
      selectionAvailable: undefined,
      level: 0,
      error: supported ? undefined : this.unsupportedProblem(),
      stoppedReason: undefined,
    };
    const hidden = () => {
      if (document.visibilityState === 'hidden' && this.check) this.stopWith('hidden');
    };
    const pagehide = () => {
      if (this.check) this.stopWith('pagehide');
    };
    const devicesChanged = () => {
      // A default alias can change physical input while its id stays the same. Require another
      // explicit check for any device change, without claiming which hardware disappeared.
      if (this.check)
        this.fail({
          kind: 'interrupted',
          message: 'Audio devices changed. Check your selection and retry.',
        });
      void this.refreshDevices();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', hidden);
      this.cleanup.push(() => document.removeEventListener('visibilitychange', hidden));
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('pagehide', pagehide);
      this.cleanup.push(() => window.removeEventListener('pagehide', pagehide));
    }
    if (typeof navigator !== 'undefined') {
      const devices = navigator.mediaDevices;
      devices?.addEventListener?.('devicechange', devicesChanged);
      this.cleanup.push(() => devices?.removeEventListener?.('devicechange', devicesChanged));
    }
  }

  getSnapshot = (): MicrophoneState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    if (this.disposed) return () => undefined;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private set(patch: Partial<MicrophoneState>): void {
    this.state = { ...this.state, ...patch };
    if (this.state.status !== 'active') this.state.level = 0;
    for (const listener of this.listeners) listener();
  }
  private unsupportedProblem(): MicrophoneProblem {
    return {
      kind: 'unsupported',
      message:
        globalThis.isSecureContext === false
          ? 'Microphone access requires HTTPS. Open the secure gateway address; text still works.'
          : 'Microphone checking is unavailable in this browser; text still works.',
    };
  }
  private release(): void {
    const check = this.check;
    this.check = undefined;
    if (!check) return;
    check.cancel();
    clearTimeout(check.setupTimer);
    clearTimeout(check.limitTimer);
    if (check.frame !== undefined) cancelAnimationFrame(check.frame);
    for (const cleanup of check.cleanup) cleanup();
    check.stream?.getTracks().forEach((track) => track.stop());
    check.source?.disconnect();
    check.analyser?.disconnect();
    if (check.context) void check.context.close().catch(() => undefined);
    check.lease.release();
  }
  private fail(error: MicrophoneProblem): void {
    this.release();
    this.set({ status: 'error', error, stoppedReason: undefined });
  }
  private stopWith(stoppedReason: MicrophoneState['stoppedReason']): void {
    this.release();
    this.set({ status: 'stopped', error: undefined, stoppedReason });
  }
  stop = (): void => {
    if (!this.disposed) this.stopWith('user');
  };
  selectDevice = (deviceId: string): void => {
    if (this.disposed) return;
    // The choice changes the next explicit start only. No recorder or unsent draft is touched.
    this.release();
    selectedDevice = deviceId === 'default' ? '' : deviceId;
    selectionUnstored = true;
    try {
      localStorage.setItem(MICROPHONE_DEVICE_KEY, selectedDevice);
      selectionUnstored = false;
    } catch {
      /* The same document can still use the choice when site storage is unavailable. */
    }
    this.set({
      status: 'stopped',
      error: undefined,
      stoppedReason: 'selection',
      selectedDeviceId: selectedDevice,
    });
    this.updateSelection();
  };
  private updateSelection(): void {
    this.set({
      selectionAvailable: this.state.devicesKnown
        ? this.state.selectedDeviceId
          ? this.state.devices.some((device) => device.deviceId === this.state.selectedDeviceId)
          : this.defaultInputAvailable
        : undefined,
    });
  }
  private async refreshDevices(): Promise<void> {
    const version = ++this.deviceVersion;
    try {
      const inputs = await navigator.mediaDevices.enumerateDevices();
      if (this.disposed || version !== this.deviceVersion) return;
      const devices = inputs.filter((device) => device.kind === 'audioinput');
      this.defaultInputAvailable = devices.length > 0;
      const known =
        this.devicesRevealed ||
        this.state.permission === 'granted' ||
        devices.some((device) => Boolean(device.label));
      this.set({
        devices: [
          { deviceId: '', label: 'System default' },
          ...devices
            .filter((device) => device.deviceId && device.deviceId !== 'default')
            .map((device, index) => ({
              deviceId: device.deviceId,
              label: device.label || `Microphone ${index + 1}`,
            })),
        ],
        devicesKnown: known,
      });
    } catch {
      if (this.disposed || version !== this.deviceVersion) return;
      this.set({ devices: [{ deviceId: '', label: 'System default' }], devicesKnown: false });
    }
    this.updateSelection();
  }
  private async refreshPermission(): Promise<void> {
    const version = ++this.permissionVersion;
    try {
      const permission = await navigator.permissions.query({
        name: 'microphone',
      });
      if (this.disposed || version !== this.permissionVersion) return;
      this.permissionCleanup?.();
      const changed = () => {
        if (this.disposed) return;
        const previous = this.state.permission;
        this.set({ permission: permission.state });
        if (permission.state !== 'granted') {
          this.devicesRevealed = false;
          this.set({ devicesKnown: false });
          this.updateSelection();
        }
        if (
          this.check &&
          (permission.state === 'denied' ||
            (previous === 'granted' && permission.state !== 'granted'))
        )
          this.fail({
            kind: 'blocked',
            message:
              'Microphone permission changed. Check browser and operating-system access, then retry.',
          });
      };
      permission.addEventListener('change', changed);
      this.permissionCleanup = () => permission.removeEventListener('change', changed);
      changed();
    } catch {
      if (this.disposed || version !== this.permissionVersion) return;
      this.permissionCleanup?.();
      this.permissionCleanup = undefined;
      this.set({ permission: 'unknown' });
    }
  }
  /** Safe on view mount: observe permission and input choices without requesting capture. */
  refresh = async (): Promise<void> => {
    if (this.disposed) return;
    await Promise.all([this.refreshPermission(), this.refreshDevices()]);
  };

  start = async (): Promise<void> => {
    if (this.disposed || this.check) return;
    const supported = microphoneCheckAvailable();
    this.set({ supported });
    if (this.disposed) return;
    if (!supported) {
      this.set({
        status: 'unsupported',
        error: this.unsupportedProblem(),
        stoppedReason: undefined,
      });
      return;
    }
    if (document.visibilityState === 'hidden') {
      this.stopWith('hidden');
      return;
    }
    if (getChatUpdateLocked()) {
      this.fail({
        kind: 'busy',
        message: 'The app is updating. Try the microphone check again in a moment.',
      });
      return;
    }
    const lease = claimMicrophoneCapture();
    if (!lease) {
      this.fail({
        kind: 'busy',
        message:
          'Finish the other recording or microphone check first. An unanswered microphone request may still be pending.',
      });
      return;
    }
    let cancel!: () => void;
    const cancelled = new Promise<void>((resolve) => {
      cancel = resolve;
    });
    const check: Check = { lease, cancel, cleanup: [] };
    this.check = check;
    this.set({
      status: 'checking',
      selectedDeviceId: selectedMicrophoneDevice(),
      error: undefined,
      stoppedReason: undefined,
    });
    this.updateSelection();
    if (this.check !== check) return;
    try {
      // Both activation and permission request occur synchronously in the initiating gesture.
      const context = new AudioContext();
      check.context = context;
      let ran = context.state === 'running';
      const contextChanged = () => {
        if (context.state === 'running') ran = true;
        else if (ran && this.check === check)
          this.fail({
            kind: 'interrupted',
            message: 'Microphone checking was interrupted. Start another check when ready.',
          });
      };
      context.addEventListener('statechange', contextChanged);
      check.cleanup.push(() => context.removeEventListener('statechange', contextChanged));
      let activation: Promise<void>;
      try {
        activation = context.resume();
      } catch {
        throw new Error('audio-start');
      }
      const resumed = activation.catch(() => {
        throw new Error('audio-start');
      });
      const requested = lease
        .request({ audio: microphoneConstraints(this.state.selectedDeviceId), video: false })
        .then((stream) => {
          if (this.check !== check) {
            stream.getTracks().forEach((track) => track.stop());
            return;
          }
          check.stream = stream;
          const lost = () => {
            if (this.check === check)
              this.fail({
                kind: 'interrupted',
                message:
                  'Microphone input stopped. Check the device and access settings, then retry.',
              });
          };
          for (const track of stream.getAudioTracks()) {
            track.addEventListener('ended', lost);
            track.addEventListener('mute', lost);
            check.cleanup.push(() => {
              track.removeEventListener('ended', lost);
              track.removeEventListener('mute', lost);
            });
          }
          const tracks = stream.getAudioTracks();
          if (
            !tracks.length ||
            tracks.some((track) => track.readyState !== 'live' || track.muted || !track.enabled)
          ) {
            lost();
            return;
          }
          this.devicesRevealed = true;
          void this.refresh();
          return stream;
        });
      check.setupTimer = setTimeout(() => {
        if (this.check === check)
          this.fail({
            kind: 'timeout',
            message:
              'The microphone took too long to start. Check access and retry after the pending request finishes.',
          });
      }, MICROPHONE_SETUP_TIMEOUT_MS);
      const result = await Promise.race([Promise.all([requested, resumed]), cancelled]);
      if (this.check !== check || !result) return;
      const [stream] = result;
      if (!stream) return;
      if (context.state !== 'running') throw new Error('audio-start');
      clearTimeout(check.setupTimer);
      check.source = context.createMediaStreamSource(stream);
      check.analyser = context.createAnalyser();
      check.analyser.fftSize = 256;
      check.source.connect(check.analyser);
      // No connection to the output destination: the local check never plays microphone audio.
      const samples = new Float32Array(check.analyser.fftSize);
      const sample = () => {
        if (this.check !== check) return;
        try {
          if (
            context.state !== 'running' ||
            stream
              .getAudioTracks()
              .some((track) => track.readyState !== 'live' || track.muted || !track.enabled)
          )
            throw new Error('Microphone input stopped');
          check.analyser!.getFloatTimeDomainData(samples);
          let squares = 0;
          for (const value of samples) {
            if (!Number.isFinite(value)) throw new Error('Invalid microphone samples');
            squares += value * value;
          }
          this.set({ level: Math.min(1, Math.sqrt(squares / samples.length)) });
          if (this.check === check) check.frame = requestAnimationFrame(sample);
        } catch {
          if (this.check === check)
            this.fail({
              kind: 'interrupted',
              message: 'The input level could not be read. Start another microphone check.',
            });
        }
      };
      this.set({ status: 'active', level: 0 });
      if (this.check !== check) return;
      check.limitTimer = setTimeout(() => {
        if (this.check === check) this.stopWith('limit');
      }, MICROPHONE_CHECK_LIMIT_MS);
      sample();
    } catch (error) {
      if (this.check !== check) return;
      this.fail(
        error instanceof Error && error.message === 'audio-start'
          ? {
              kind: 'audio-start',
              message: 'Audio checking could not start. Select Check microphone again.',
            }
          : captureProblem(error),
      );
    }
  };

  dispose = (): void => {
    if (this.disposed) return;
    this.disposed = true;
    ++this.permissionVersion;
    ++this.deviceVersion;
    this.permissionCleanup?.();
    this.permissionCleanup = undefined;
    for (const cleanup of this.cleanup) cleanup();
    this.cleanup = [];
    this.stopWith('disposed');
    this.listeners.clear();
  };
}
