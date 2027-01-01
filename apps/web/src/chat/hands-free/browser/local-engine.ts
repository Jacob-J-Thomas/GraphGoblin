import { RequestEndpoint, type HeardRequest } from './request-endpoint.js';
import { SpeechActivity } from './speech-activity.js';

/** Local-only numeric boundary; recognition text never crosses this adapter. */
export interface LocalWakeBoundary {
  phraseStartSample: number;
  phraseEndSample: number;
}
export interface LocalEngineCallbacks {
  candidate(observedAtSample: number): void;
  boundary(boundary: LocalWakeBoundary): void;
  /**
   * Final recognition disproved the current candidate. Return true to resume standby from just
   * after it, or false when the consumer still needs this capture's evidence.
   */
  rejected(): boolean;
  failure(): void;
}
export interface LocalSpeechEngine {
  speech(samples: Float32Array): boolean;
  push(samples: Float32Array, startSample: number): void;
  /** The request after the verified phrase, which ends after this much silence. */
  request(silenceMs: number): HeardRequest | undefined;
  /** End of the input recognition has finished with; the live position once a wake is verified. */
  recognizedSample(): number;
  flush(): Promise<LocalWakeBoundary | undefined>;
  reset(startSample: number): void;
  /** Standby maintenance must preserve every queued input and any detected wake. */
  resetWhenIdle?(startSample: number): boolean;
  dispose(): void;
}
export type LocalEngineFactory = (
  callbacks: LocalEngineCallbacks,
  signal: AbortSignal,
) => Promise<LocalSpeechEngine>;
export interface RecognizedWord {
  word: string;
  start: number;
  end: number;
  /** How sure the recognizer is that it was this word, up to 1. */
  conf: number;
}

function validWord(value: unknown): value is RecognizedWord {
  if (!value || typeof value !== 'object') return false;
  const word = value as Partial<RecognizedWord>;
  return (
    typeof word.word === 'string' &&
    typeof word.start === 'number' &&
    typeof word.end === 'number' &&
    typeof word.conf === 'number' &&
    Number.isFinite(word.start) &&
    Number.isFinite(word.end) &&
    Number.isFinite(word.conf) &&
    word.start >= 0 &&
    word.end > word.start
  );
}

/**
 * With only “hey goblin” to choose from, the recognizer sometimes fits it to other speech. It is then
 * unsure of “goblin”, squeezes it or leaves a gap before it. Real phrases showed none of these.
 */
const MIN_GOBLIN_CONFIDENCE = 0.9;
const MIN_GOBLIN_SECONDS = 0.3;
const MAX_WORD_GAP_SECONDS = 0.06;

/**
 * Only a clear, adjacent “hey goblin” in a constrained final is a wake; partials are never passed here.
 * The phrase must lie within the audio heard.
 */
export function verifiedWake(
  words: readonly RecognizedWord[],
  baseSample: number,
  throughSample: number,
): LocalWakeBoundary | undefined {
  for (let i = 0; i + 1 < words.length; i++) {
    const hey = words[i]!;
    const goblin = words[i + 1]!;
    if (
      !validWord(hey) ||
      !validWord(goblin) ||
      hey.word !== 'hey' ||
      goblin.word !== 'goblin' ||
      hey.end > goblin.start + 0.03 ||
      goblin.start > hey.end + MAX_WORD_GAP_SECONDS ||
      goblin.end - goblin.start < MIN_GOBLIN_SECONDS ||
      goblin.conf < MIN_GOBLIN_CONFIDENCE
    )
      continue;
    const phraseEndSample = baseSample + Math.round(goblin.end * 16_000);
    const phraseStartSample = Math.max(
      baseSample + Math.round(hey.start * 16_000),
      phraseEndSample - MAX_PHRASE_SAMPLES,
    );
    if (phraseStartSample < phraseEndSample && phraseEndSample <= throughSample)
      return { phraseStartSample, phraseEndSample };
  }
  return undefined;
}

interface Recognizer {
  on(
    type: 'result' | 'partialresult' | 'error',
    callback: (event: RecognitionMessage) => void,
  ): void;
  setWords(value: boolean): void;
  acceptWaveformFloat(samples: Float32Array, sampleRate: number): void;
  retrieveFinalResult(): void;
  remove(): void;
}
interface RecognitionMessage {
  result?: { partial?: string; result?: RecognizedWord[] };
}
interface VoskModel {
  ready: boolean;
  worker: Worker;
  KaldiRecognizer: new (rate: number, grammar?: string) => Recognizer;
  on(type: string, callback: (message: { result?: boolean }) => void): void;
  terminate(): void;
}
interface FvadModule {
  HEAP16: Int16Array;
  _malloc(bytes: number): number;
  _free(pointer: number): void;
  _fvad_new(): number;
  _fvad_set_sample_rate(pointer: number, rate: number): number;
  _fvad_set_mode(pointer: number, mode: number): number;
  _fvad_process(pointer: number, frame: number, count: number): number;
  _fvad_reset(pointer: number): void;
  _fvad_free(pointer: number): void;
}

export const LOCAL_VOICE_ASSET_BASE = '/goblin/hands-free/v1/';

/** Right context the recognizer hears after a wake before its final is requested. */
const WAKE_TAIL_SAMPLES = 8_000;
const CHUNK_SAMPLES = 1600;
/** Ten seconds of audio may wait for recognition, never an unbounded backlog. */
const MAX_LAG_SAMPLES = 100 * CHUNK_SAMPLES;
/** A disproved phrase older than this is skipped so standby restarts well inside the lag bound. */
const MAX_RESUME_SAMPLES = 8 * 16_000;
/**
 * The recognizer can place “hey” seconds early, at the start of steady noise. The end of “goblin”
 * is at most a pause late, so a phrase reaches back at most this far from it.
 */
const MAX_PHRASE_SAMPLES = 24_000;
const MAX_WORDS = 1024;

/** Thrown by push when recognition falls too far behind live audio on this device. */
export class LocalEngineOverloadError extends Error {
  constructor() {
    super('local-overload');
    this.name = 'LocalEngineOverloadError';
  }
}

interface Operation {
  final: boolean;
  endSample: number;
  resolve?: () => void;
  reject?: () => void;
}

/**
 * One recognizer, limited to the wake phrase, hears standby audio in a worker. Each queued input
 * has an ordered acknowledgement. It rests from a verified wake until the next reset.
 *
 * A full-vocabulary recognizer is deliberately absent. Asked to confirm a wake it rejected every
 * one of a real person's, and on a Raspberry Pi 4 it ran seconds behind live speech.
 */
export const createLocalSpeechEngine: LocalEngineFactory = async (callbacks, signal) => {
  const { Model } = await import('vosk-browser');
  if (signal.aborted) throw new Error('cancelled');
  const model = new Model(`${LOCAL_VOICE_ASSET_BASE}model.tar.gz`, -2) as unknown as VoskModel;
  let disposed = false;
  let vad: FvadModule | undefined;
  let vadPointer = 0;
  let framePointer = 0;
  let epoch = 0;
  let baseSample = 0;
  let throughSample = 0;
  /** The recognizer reported a wake that its final has not yet confirmed. */
  let candidate = false;
  let verified: LocalWakeBoundary | undefined;
  /** Stream position at which the recognizer is finalized after a candidate. */
  let wakeStopSample = Infinity;
  let wakeListening = true;
  let wake: Recognizer | undefined;
  let wakeWords: RecognizedWord[] = [];
  let wakeQueue: Operation[] = [];
  let wakeRecognized = 0;
  const activity = new SpeechActivity();
  const endpoint = new RequestEndpoint();
  /** Recent audio, so a real wake spoken while a false one was being disproved is still heard. */
  const recent = new Float32Array(MAX_RESUME_SAMPLES);
  let rejectLoading: (() => void) | undefined;
  const destroy = () => {
    if (disposed) return;
    disposed = true;
    epoch++;
    rejectLoading?.();
    rejectLoading = undefined;
    for (const operation of wakeQueue) operation.reject?.();
    wake?.remove();
    wake = undefined;
    wakeWords = [];
    wakeQueue = [];
    recent.fill(0);
    if (vadPointer) vad?._fvad_free(vadPointer);
    if (framePointer) {
      vad?.HEAP16.fill(0, framePointer / 2, framePointer / 2 + 160);
      vad?._free(framePointer);
    }
    model.terminate();
    model.worker.terminate();
    signal.removeEventListener('abort', destroy);
  };
  signal.addEventListener('abort', destroy, { once: true });
  const fail = () => {
    if (!disposed) {
      destroy();
      callbacks.failure();
    }
  };
  model.worker.addEventListener('error', fail);
  model.worker.addEventListener('messageerror', fail);
  model.on('error', fail);
  try {
    await new Promise<void>((resolve, reject) => {
      rejectLoading = () => reject(new Error('local-engine'));
      model.on('load', (message) => {
        rejectLoading = undefined;
        if (message.result && !disposed) resolve();
        else reject(new Error('local-engine'));
      });
    });
    const url = `${LOCAL_VOICE_ASSET_BASE}fvad.js`;
    const module = (await import(/* @vite-ignore */ url)) as {
      default: (options: {
        locateFile: (file: string) => string;
        print: () => void;
        printErr: () => void;
      }) => Promise<FvadModule>;
    };
    vad = await module.default({
      locateFile: () => `${LOCAL_VOICE_ASSET_BASE}fvad.wasm`,
      print: () => undefined,
      printErr: () => undefined,
    });
    if (disposed || signal.aborted) throw new Error('cancelled');
    vadPointer = vad._fvad_new();
    framePointer = vad._malloc(160 * 2);
    if (
      !vadPointer ||
      !framePointer ||
      vad._fvad_set_sample_rate(vadPointer, 16000) !== 0 ||
      vad._fvad_set_mode(vadPointer, 2) !== 0
    )
      throw new Error('local-vad');
    const feed = (samples: Float32Array, endSample: number) => {
      wakeQueue.push({ final: false, endSample });
      // A copy: callers erase theirs on return, and the worker takes this one.
      wake!.acceptWaveformFloat(samples.slice(), 16000);
    };
    const requestFinal = (settlement: Pick<Operation, 'resolve' | 'reject'> = {}) => {
      wakeQueue.push({ final: true, endSample: throughSample, ...settlement });
      wake!.retrieveFinalResult();
    };
    const observeCandidate = (acknowledgedSample: number) => {
      candidate = true;
      wakeStopSample = acknowledgedSample + WAKE_TAIL_SAMPLES;
      callbacks.candidate(throughSample);
    };
    const receive = (
      operation: Operation,
      partial: string | undefined,
      words?: RecognizedWord[],
    ) => {
      wakeRecognized = operation.endSample;
      if (!words) {
        if (!candidate && /(?:^|\s)hey goblin\s*$/.test(partial ?? ''))
          observeCandidate(operation.endSample);
        return;
      }
      if (verified) return;
      if (wakeWords.length + words.length > MAX_WORDS) {
        fail();
        return;
      }
      wakeWords.push(...words);
      const current = epoch;
      const boundary = verifiedWake(wakeWords, baseSample, throughSample);
      if (boundary) {
        // A request without a pause can reveal its wake only here, long after the phrase.
        if (!candidate) observeCandidate(operation.endSample);
        if (disposed || current !== epoch) return;
        verified = boundary;
        endpoint.follow(boundary.phraseEndSample);
        callbacks.boundary(boundary);
      } else if (!candidate) {
        // Unrelated standby speech is neither kept nor counted toward the word limit.
        wakeWords = [];
      } else if (callbacks.rejected() && !disposed && current === epoch) {
        // Resume where the false partial was heard: always past the previous start, and early
        // enough that a wake straddling this final is not split.
        listen(wakeStopSample - WAKE_TAIL_SAMPLES);
      }
    };
    /** Replies from a replaced recognizer are ignored. */
    const createWake = () => {
      const queue: Operation[] = (wakeQueue = []);
      const recognizer = new model.KaldiRecognizer(16000, JSON.stringify(['hey goblin', '[unk]']));
      wake = recognizer;
      recognizer.setWords(true);
      const live = () => !disposed && wake === recognizer;
      const reply = (message: RecognitionMessage, final: boolean) => {
        if (!live()) return;
        const operation = queue.shift();
        const result = final ? (message.result?.result ?? []) : undefined;
        if (!operation || (operation.final && !final) || (result && result.length > MAX_WORDS)) {
          operation?.reject?.();
          fail();
          return;
        }
        receive(operation, message.result?.partial, result?.filter(validWord));
        if (live()) operation.resolve?.();
        else operation.reject?.();
      };
      recognizer.on('partialresult', (message) => reply(message, false));
      recognizer.on('result', (message) => reply(message, true));
      // Worker failures are routed to their recognizer, rather than the model's error event.
      recognizer.on('error', () => {
        if (live()) fail();
      });
    };
    /** Return to standby at a retained position, replaying what was heard since. */
    const listen = (startSample: number) => {
      epoch++;
      for (const operation of wakeQueue) operation.reject?.();
      wake?.remove();
      wakeWords = [];
      candidate = false;
      verified = undefined;
      endpoint.unfollow();
      wakeListening = true;
      wakeStopSample = Infinity;
      baseSample = Math.max(startSample, baseSample, throughSample - MAX_RESUME_SAMPLES);
      wakeRecognized = baseSample;
      createWake();
      for (let from = baseSample; from < throughSample; from += CHUNK_SAMPLES) {
        const samples = new Float32Array(Math.min(CHUNK_SAMPLES, throughSample - from));
        for (let i = 0; i < samples.length; i++) samples[i] = recent[(from + i) % recent.length]!;
        feed(samples, from + samples.length);
      }
    };
    const reset = (startSample: number, sameRoom = false) => {
      if (disposed) return;
      recent.fill(0);
      baseSample = throughSample = startSample;
      activity.reset(sameRoom);
      // Maintenance runs after this chunk's levels were observed, so they and the room stay.
      if (!sameRoom) endpoint.reset(startSample);
      vad!._fvad_reset(vadPointer);
      vad!._fvad_set_sample_rate(vadPointer, 16000);
      vad!._fvad_set_mode(vadPointer, 2);
      listen(startSample);
    };
    reset(0);
    return {
      speech: (samples) => {
        if (disposed || !samples.length || samples.length > 160) throw new Error('local-vad');
        const heap = vad!.HEAP16;
        heap.fill(0, framePointer / 2, framePointer / 2 + 160);
        try {
          let energy = 0;
          for (let i = 0; i < samples.length; i++) {
            if (!Number.isFinite(samples[i])) throw new Error('local-audio');
            const value = Math.max(-1, Math.min(1, samples[i]!));
            heap[framePointer / 2 + i] = Math.round(value * (value < 0 ? 32768 : 32767));
            energy += value * value;
          }
          const result = vad!._fvad_process(vadPointer, framePointer, 160);
          if (result < 0) throw new Error('local-vad');
          endpoint.observe(result === 1, energy / samples.length);
          return activity.observe(result === 1, energy / samples.length);
        } finally {
          heap.fill(0, framePointer / 2, framePointer / 2 + 160);
        }
      },
      push: (samples, startSample) => {
        if (disposed || startSample !== throughSample || samples.length > CHUNK_SAMPLES)
          throw new Error('local-engine');
        if (wakeListening && throughSample - wakeRecognized >= MAX_LAG_SAMPLES)
          throw new LocalEngineOverloadError();
        for (let i = 0; i < samples.length; i++)
          recent[(startSample + i) % recent.length] = samples[i]!;
        throughSample += samples.length;
        if (!wakeListening) return;
        feed(samples, throughSample);
        if (throughSample < wakeStopSample) return;
        wakeListening = false;
        requestFinal();
      },
      request: (silenceMs) => endpoint.request(Math.round(silenceMs / 10)),
      recognizedSample: () => (verified ? throughSample : wakeRecognized),
      flush: async () => {
        if (disposed) throw new Error('local-engine');
        const current = epoch;
        await new Promise<void>((resolve, reject) => {
          const settlement = { resolve, reject: () => reject(new Error('local-engine')) };
          const pending = wakeQueue.at(-1);
          if (wakeListening) requestFinal(settlement);
          else if (pending) {
            // Its last final is already queued; an earlier flush may be waiting on it too.
            const earlier = { ...pending };
            pending.resolve = () => {
              earlier.resolve?.();
              settlement.resolve();
            };
            pending.reject = () => {
              earlier.reject?.();
              settlement.reject();
            };
          } else resolve();
        });
        if (disposed || epoch !== current) throw new Error('local-engine');
        return verified;
      },
      reset: (startSample) => reset(startSample),
      resetWhenIdle: (startSample) => {
        if (disposed || candidate || startSample !== throughSample || wakeQueue.length > 0)
          return false;
        reset(startSample, true);
        return true;
      },
      dispose: destroy,
    };
  } catch {
    destroy();
    throw new Error('local-engine');
  }
};
