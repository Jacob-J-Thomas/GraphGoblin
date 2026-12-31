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

/** The recognizers share a single model worker. Each queued input has an ordered acknowledgement. */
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
  let recognizers: Recognizer[] = [];
  let words: RecognizedWord[][] = [[], []];
  type Operation = { final: boolean; resolve?: () => void; reject?: () => void };
  let operations: Operation[][] = [[], []];
  let rejectLoading: (() => void) | undefined;
  const destroy = () => {
    if (disposed) return;
    disposed = true;
    epoch++;
    rejectLoading?.();
    rejectLoading = undefined;
    for (const queue of operations) for (const operation of queue) operation.reject?.();
    recognizers.forEach((recognizer) => recognizer.remove());
    recognizers = [];
    words = [[], []];
    operations = [[], []];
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
    const notify = () => {
      const boundary = verifiedWake(words[0]!, words[1]!, baseSample, throughSample);
      if (boundary) callbacks.boundary(boundary);
    };
    const reset = (startSample: number) => {
      if (disposed) return;
      epoch++;
      const current = epoch;
      recognizers.forEach((recognizer) => recognizer.remove());
      for (const queue of operations) for (const operation of queue) operation.reject?.();
      words = [[], []];
      operations = [[], []];
      candidate = false;
      baseSample = throughSample = startSample;
      vad!._fvad_reset(vadPointer);
      vad!._fvad_set_sample_rate(vadPointer, 16000);
      vad!._fvad_set_mode(vadPointer, 2);
      recognizers = [
        new model.KaldiRecognizer(16000, JSON.stringify(['hey goblin', '[unk]'])),
        new model.KaldiRecognizer(16000),
      ];
      recognizers.forEach((recognizer, index) => {
        recognizer.setWords(true);
        const receive = (message: RecognitionMessage, final: boolean) => {
          if (disposed || current !== epoch) return;
          const operation = operations[index]!.shift();
          if (!operation || (operation.final && !final)) {
            operation?.reject?.();
            fail();
            return;
          }
          const partial = message.result?.partial;
          if (index === 0 && /(?:^|\s)hey goblin\s*$/.test(partial ?? '') && !candidate) {
            candidate = true;
            callbacks.candidate(throughSample);
          }
          if (disposed || current !== epoch) {
            operation.reject?.();
            return;
          }
          if (final) {
            const result = message.result?.result;
            if (Array.isArray(result)) {
              if (result.length + words[index]!.length > 1024) {
                operation.reject?.();
                fail();
                return;
              }
              words[index]!.push(...result.filter(validWord));
              if (
                index === 0 &&
                !candidate &&
                result.some((word, i) => word.word === 'hey' && result[i + 1]?.word === 'goblin')
              ) {
                candidate = true;
                callbacks.candidate(throughSample);
              }
              if (disposed || current !== epoch) {
                operation.reject?.();
                return;
              }
              notify();
            }
          }
          operation.resolve?.();
        };
        recognizer.on('partialresult', (message) => receive(message, false));
        recognizer.on('result', (message) => receive(message, true));
        // Worker failures are routed to their recognizer, rather than the model's error event.
        recognizer.on('error', () => {
          if (current === epoch) fail();
        });
      });
    };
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
        if (
          disposed ||
          startSample !== throughSample ||
          samples.length > 1600 ||
          operations.some((queue) => queue.length >= 32)
        )
          throw new Error('local-engine');
        throughSample += samples.length;
        recognizers.forEach((recognizer, index) => {
          operations[index]!.push({ final: false });
          recognizer.acceptWaveformFloat(samples, 16000);
        });
      },
      flush: async () => {
        if (disposed) throw new Error('local-engine');
        const current = epoch;
        await Promise.all(
          recognizers.map(
            (recognizer, index) =>
              new Promise<void>((resolve, reject) => {
                operations[index]!.push({
                  final: true,
                  resolve,
                  reject: () => reject(new Error('local-engine')),
                });
                recognizer.retrieveFinalResult();
              }),
          ),
        );
        if (disposed || epoch !== current) throw new Error('local-engine');
        return verifiedWake(words[0]!, words[1]!, baseSample, throughSample);
      },
      reset,
      resetWhenIdle: (startSample) => {
        if (
          disposed ||
          candidate ||
          startSample !== throughSample ||
          operations.some((queue) => queue.length > 0)
        )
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
