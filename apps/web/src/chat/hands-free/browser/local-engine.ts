import { HANDS_FREE_MAX_REQUEST_MS } from '../capture-session.js';

/** Local-only numeric boundary; recognition text never crosses this adapter. */
export interface LocalWakeBoundary {
  phraseStartSample: number;
  phraseEndSample: number;
  requestSpeech?: { startSample: number; endSample: number };
}
export interface LocalEngineCallbacks {
  candidate(observedAtSample: number): void;
  boundary(boundary: LocalWakeBoundary): void;
  failure(): void;
}
export interface LocalSpeechEngine {
  speech(samples: Float32Array): boolean;
  push(samples: Float32Array, startSample: number): void;
  /** End of the input verification has finished with; the live position while in standby. */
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
}

function validWord(value: unknown): value is RecognizedWord {
  if (!value || typeof value !== 'object') return false;
  const word = value as Partial<RecognizedWord>;
  return (
    typeof word.word === 'string' &&
    typeof word.start === 'number' &&
    typeof word.end === 'number' &&
    Number.isFinite(word.start) &&
    Number.isFinite(word.end) &&
    word.start >= 0 &&
    word.end > word.start
  );
}

/**
 * Constrained finals alone can hallucinate near phrases. Full vocabulary must agree in time.
 * Select whole lexical words inside the same retained request bound as the capture core;
 * a word ending in an acknowledged tail cannot supply an invented clipped word endpoint.
 * Custom consumers must pass their actual configured cap; the browser uses the shared default.
 */
export function verifiedWake(
  wake: readonly RecognizedWord[],
  full: readonly RecognizedWord[],
  baseSample: number,
  throughSample: number,
  maxRequestSamples = HANDS_FREE_MAX_REQUEST_MS * 16,
): LocalWakeBoundary | undefined {
  if (
    !Number.isSafeInteger(maxRequestSamples) ||
    maxRequestSamples <= 0 ||
    maxRequestSamples > HANDS_FREE_MAX_REQUEST_MS * 16
  )
    return undefined;
  for (let i = 0; i + 1 < wake.length; i++) {
    const hey = wake[i]!;
    const constrained = wake[i + 1]!;
    if (
      !validWord(hey) ||
      !validWord(constrained) ||
      hey.word !== 'hey' ||
      constrained.word !== 'goblin' ||
      hey.end > constrained.start + 0.03
    )
      continue;
    const matches = full.filter(
      (word) =>
        validWord(word) &&
        word.word === 'goblin' &&
        Math.abs(word.start - constrained.start) <= 0.18 &&
        Math.abs(word.end - constrained.end) <= 0.18,
    );
    if (matches.length !== 1) continue;
    const goblin = matches[0]!;
    const phraseStartSample = baseSample + Math.round(hey.start * 16_000);
    const phraseEndSample = baseSample + Math.round(goblin.end * 16_000);
    if (phraseStartSample >= phraseEndSample || phraseEndSample > throughSample) continue;
    const requestEndSample = Math.min(throughSample, phraseEndSample + maxRequestSamples);
    const later = full.filter(
      (word) =>
        validWord(word) &&
        word.start >= goblin.end &&
        baseSample + Math.round(word.end * 16_000) <= requestEndSample,
    );
    return {
      phraseStartSample,
      phraseEndSample,
      ...(later.length
        ? {
            requestSpeech: {
              startSample: baseSample + Math.round(later[0]!.start * 16_000),
              endSample: baseSample + Math.round(later.at(-1)!.end * 16_000),
            },
          }
        : {}),
    };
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

/** Audio replayed to the full recognizer from before the observed wake. */
const VERIFY_PRE_ROLL_SAMPLES = 2 * 16_000;
/** Right context the constrained recognizer hears after a wake before its final is requested. */
const WAKE_TAIL_SAMPLES = 8_000;
/** Ten seconds of 100 ms chunks: enough to absorb verification, never an unbounded backlog. */
const MAX_QUEUED_OPERATIONS = 100;
const CHUNK_SAMPLES = 1600;

/** Thrown by push when recognition falls too far behind live audio on this device. */
export class LocalEngineOverloadError extends Error {
  constructor() {
    super('local-overload');
    this.name = 'LocalEngineOverloadError';
  }
}

interface Operation {
  final: boolean;
  epoch: number;
  endSample: number;
  resolve?: () => void;
  reject?: () => void;
}

/**
 * Both recognizers share a single model worker. Each queued input has an ordered acknowledgement.
 *
 * Only the constrained recognizer hears standby audio. The full vocabulary costs more than real
 * time on a Raspberry Pi 4 while its lazily composed search graph is cold, so one instance is kept
 * for the engine's lifetime and hears audio only from shortly before a candidate until its reset.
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
  let candidate = false;
  /** Stream position at which the constrained recognizer is finalized after a candidate. */
  let wakeStopSample = Infinity;
  let wakeListening = true;
  let wake: Recognizer | undefined;
  let full: Recognizer | undefined;
  let wakeWords: RecognizedWord[] = [];
  let fullWords: RecognizedWord[] = [];
  let wakeQueue: Operation[] = [];
  /** Survives resets: work already posted for an earlier capture still acknowledges in order. */
  let fullQueue: Operation[] = [];
  /** Every sample the persistent recognizer has accepted; its word times count from zero here. */
  let fullAccepted = 0;
  /** Add to a full-recognizer sample time to get a time relative to baseSample. */
  let fullShift: number | undefined;
  let fullRecognized = 0;
  const recent = new Float32Array(VERIFY_PRE_ROLL_SAMPLES + MAX_QUEUED_OPERATIONS * CHUNK_SAMPLES);
  let rejectLoading: (() => void) | undefined;
  const destroy = () => {
    if (disposed) return;
    disposed = true;
    epoch++;
    rejectLoading?.();
    rejectLoading = undefined;
    for (const operation of [...wakeQueue, ...fullQueue]) operation.reject?.();
    wake?.remove();
    full?.remove();
    wake = full = undefined;
    wakeWords = [];
    fullWords = [];
    wakeQueue = [];
    fullQueue = [];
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
    const verified = () => verifiedWake(wakeWords, fullWords, baseSample, throughSample);
    const notify = () => {
      const boundary = verified();
      if (boundary) callbacks.boundary(boundary);
    };
    const feedFull = (samples: Float32Array, operationEpoch: number, endSample = 0) => {
      fullQueue.push({ final: false, epoch: operationEpoch, endSample });
      fullAccepted += samples.length;
      full!.acceptWaveformFloat(samples, 16000);
    };
    const finalizeFull = (operation: Partial<Operation> = {}) => {
      fullQueue.push({ final: true, epoch, endSample: throughSample, ...operation });
      full!.retrieveFinalResult();
    };
    /** Drop decoded audio now: a final ends the utterance, the next input frees its state. */
    const clearFull = () => {
      finalizeFull({ epoch: -1 });
      feedFull(new Float32Array(CHUNK_SAMPLES), -1);
    };
    const observeCandidate = (acknowledgedSample: number) => {
      candidate = true;
      wakeStopSample = acknowledgedSample + WAKE_TAIL_SAMPLES;
      const start = Math.max(
        baseSample,
        throughSample - recent.length,
        acknowledgedSample - VERIFY_PRE_ROLL_SAMPLES,
      );
      fullShift = start - baseSample - fullAccepted;
      fullRecognized = start;
      for (let from = start; from < throughSample; from += CHUNK_SAMPLES) {
        const samples = new Float32Array(Math.min(CHUNK_SAMPLES, throughSample - from));
        for (let i = 0; i < samples.length; i++) samples[i] = recent[(from + i) % recent.length]!;
        feedFull(samples, epoch, from + samples.length);
      }
      callbacks.candidate(throughSample);
    };
    const finalWords = (message: RecognitionMessage, words: RecognizedWord[]) => {
      const result = message.result?.result;
      if (!Array.isArray(result)) return [];
      if (result.length + words.length > 1024) {
        fail();
        return undefined;
      }
      return result.filter(validWord);
    };
    /** Take the acknowledged operation, or undefined when it is stale or a protocol failure. */
    const acknowledge = (queue: Operation[], final: boolean) => {
      const operation = queue.shift();
      if (!operation || (operation.final && !final)) {
        operation?.reject?.();
        fail();
        return undefined;
      }
      return operation;
    };
    const settle = (operation: Operation) => {
      if (disposed || operation.epoch !== epoch) operation.reject?.();
      else operation.resolve?.();
    };
    const createWake = () => {
      const recognizer = new model.KaldiRecognizer(16000, JSON.stringify(['hey goblin', '[unk]']));
      recognizer.setWords(true);
      const current = epoch;
      const receive = (message: RecognitionMessage, final: boolean) => {
        if (disposed || current !== epoch) return;
        const operation = acknowledge(wakeQueue, final);
        if (!operation) return;
        if (final) {
          const words = finalWords(message, wakeWords);
          if (!words) {
            operation.reject?.();
            return;
          }
          wakeWords.push(...words);
          if (
            !candidate &&
            words.some((word, i) => word.word === 'hey' && words[i + 1]?.word === 'goblin')
          )
            observeCandidate(operation.endSample);
          if (!disposed && current === epoch) notify();
        } else if (!candidate && /(?:^|\s)hey goblin\s*$/.test(message.result?.partial ?? ''))
          observeCandidate(operation.endSample);
        settle(operation);
      };
      recognizer.on('partialresult', (message) => receive(message, false));
      recognizer.on('result', (message) => receive(message, true));
      // Worker failures are routed to their recognizer, rather than the model's error event.
      recognizer.on('error', () => {
        if (current === epoch) fail();
      });
      return recognizer;
    };
    full = new model.KaldiRecognizer(16000);
    full.setWords(true);
    const receiveFull = (message: RecognitionMessage, final: boolean) => {
      if (disposed) return;
      const operation = acknowledge(fullQueue, final);
      if (!operation) return;
      if (operation.epoch === epoch) fullRecognized = operation.endSample;
      if (final && operation.epoch === epoch && fullShift !== undefined) {
        const words = finalWords(message, fullWords);
        if (!words) {
          operation.reject?.();
          return;
        }
        const shift = fullShift / 16_000;
        fullWords.push(
          ...words.map(({ word, start, end }) => ({
            word,
            start: start + shift,
            end: end + shift,
          })),
        );
        notify();
      }
      settle(operation);
    };
    full.on('partialresult', (message) => receiveFull(message, false));
    full.on('result', (message) => receiveFull(message, true));
    full.on('error', fail);
    const reset = (startSample: number) => {
      if (disposed) return;
      epoch++;
      for (const operation of [...wakeQueue, ...fullQueue]) {
        operation.reject?.();
        delete operation.resolve;
        delete operation.reject;
      }
      wake?.remove();
      wakeQueue = [];
      wakeWords = [];
      fullWords = [];
      if (candidate) clearFull();
      fullShift = undefined;
      candidate = false;
      wakeListening = true;
      wakeStopSample = Infinity;
      recent.fill(0);
      baseSample = throughSample = startSample;
      vad!._fvad_reset(vadPointer);
      vad!._fvad_set_sample_rate(vadPointer, 16000);
      vad!._fvad_set_mode(vadPointer, 2);
      wake = createWake();
    };
    // Expand the silence and word-start part of the search graph before the first wake needs it.
    for (let i = 0; i < 10; i++) feedFull(new Float32Array(CHUNK_SAMPLES), -1);
    reset(0);
    return {
      speech: (samples) => {
        if (disposed || !samples.length || samples.length > 160) throw new Error('local-vad');
        const heap = vad!.HEAP16;
        heap.fill(0, framePointer / 2, framePointer / 2 + 160);
        try {
          for (let i = 0; i < samples.length; i++) {
            if (!Number.isFinite(samples[i])) throw new Error('local-audio');
            const value = Math.max(-1, Math.min(1, samples[i]!));
            heap[framePointer / 2 + i] = Math.round(value * (value < 0 ? 32768 : 32767));
          }
          const result = vad!._fvad_process(vadPointer, framePointer, 160);
          if (result < 0) throw new Error('local-vad');
          return result === 1;
        } finally {
          heap.fill(0, framePointer / 2, framePointer / 2 + 160);
        }
      },
      push: (samples, startSample) => {
        if (disposed || startSample !== throughSample || samples.length > CHUNK_SAMPLES)
          throw new Error('local-engine');
        if (Math.max(wakeQueue.length, fullQueue.length) >= MAX_QUEUED_OPERATIONS)
          throw new LocalEngineOverloadError();
        for (let i = 0; i < samples.length; i++)
          recent[(startSample + i) % recent.length] = samples[i]!;
        throughSample += samples.length;
        if (candidate) feedFull(samples, epoch, throughSample);
        if (!wakeListening) return;
        wakeQueue.push({ final: false, epoch, endSample: throughSample });
        wake!.acceptWaveformFloat(samples, 16000);
        if (throughSample < wakeStopSample) return;
        wakeListening = false;
        wakeQueue.push({ final: true, epoch, endSample: throughSample });
        wake!.retrieveFinalResult();
      },
      recognizedSample: () => (candidate ? fullRecognized : throughSample),
      flush: async () => {
        if (disposed) throw new Error('local-engine');
        const current = epoch;
        const settled = (
          queue: (operation: Required<Pick<Operation, 'resolve' | 'reject'>>) => void,
        ) =>
          new Promise<void>((resolve, reject) =>
            queue({ resolve, reject: () => reject(new Error('local-engine')) }),
          );
        // The constrained final comes first: it can still reveal the candidate to verify.
        await settled((operation) => {
          const pending = wakeQueue.at(-1);
          if (wakeListening) {
            wakeQueue.push({ final: true, epoch, endSample: throughSample, ...operation });
            wake!.retrieveFinalResult();
          } else if (pending) {
            // Its last final is already queued; an earlier flush may be waiting on it too.
            const { resolve, reject } = pending;
            pending.resolve = () => {
              resolve?.();
              operation.resolve();
            };
            pending.reject = () => {
              reject?.();
              operation.reject();
            };
          } else operation.resolve();
        });
        if (disposed || epoch !== current) throw new Error('local-engine');
        if (candidate) await settled(finalizeFull);
        if (disposed || epoch !== current) throw new Error('local-engine');
        return verified();
      },
      reset,
      resetWhenIdle: (startSample) => {
        if (disposed || candidate || startSample !== throughSample || wakeQueue.length > 0)
          return false;
        reset(startSample);
        return true;
      },
      dispose: destroy,
    };
  } catch {
    destroy();
    throw new Error('local-engine');
  }
};
