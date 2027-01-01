import { SILENCE_DB, SpeechActivity } from './speech-activity.js';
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

/** How closely both recognizers must place the same “goblin”. */
const WAKE_ALIGNMENT_SECONDS = 0.18;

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
        Math.abs(word.start - constrained.start) <= WAKE_ALIGNMENT_SECONDS &&
        Math.abs(word.end - constrained.end) <= WAKE_ALIGNMENT_SECONDS,
    );
    if (matches.length !== 1) continue;
    const goblin = matches[0]!;
    const phraseEndSample = baseSample + Math.round(goblin.end * 16_000);
    const phraseStartSample = Math.max(
      baseSample + Math.round(hey.start * 16_000),
      phraseEndSample - MAX_PHRASE_SAMPLES,
    );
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
/** Ten seconds of live 100 ms chunks: absorbs verification, never an unbounded backlog. */
const MAX_QUEUED_OPERATIONS = 100;
/** Speech heard after a phrase before a full-vocabulary partial may dismiss it. */
const DISMISSAL_CONTEXT_SAMPLES = 16_000;
const CHUNK_SAMPLES = 1600;
/** Work posted ahead to the worker. The rest waits here so an abandoned capture can drop it. */
const MAX_POSTED_OPERATIONS = 2;
const MAX_LAG_SAMPLES = MAX_QUEUED_OPERATIONS * CHUNK_SAMPLES;
/** A disproved phrase older than this is skipped so standby restarts well inside the lag bound. */
const MAX_RESUME_SAMPLES = 8 * 16_000;
/** Loudness is compared over this span, long enough to cover the quiet sounds within words. */
const LOUDNESS_SAMPLES = 4_000;
const FRAME_SAMPLES = 160;
/** The wake phrase lies within this span before the constrained recognizer reports it. */
const PHRASE_SAMPLES = 16_000;
/**
 * The constrained recognizer can place “hey” seconds early, at the start of steady noise. The end
 * of “goblin” is at most a pause late, so a phrase reaches back at most this far from it.
 */
const MAX_PHRASE_SAMPLES = 24_000;
/** Its level is measured where “goblin” is, so sound before the phrase cannot set it. */
const LEVEL_SAMPLES = 9_600;
/** Frames that reach the phrase's level, so a short crash within it cannot set it either. */
const LEVEL_FRAMES = 18;
/** Silence the full recognizer decodes while loading. */
const PREPARATION_SAMPLES = 16_000;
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
  /**
   * Only live input is lag: replay is bounded by its buffer. Idle work is silence or belongs to an
   * abandoned capture, so its reply is counted and its words are discarded.
   */
  kind: 'idle' | 'replay' | 'live';
  endSample: number;
  /** The queue's own copy: callers erase theirs on return, possibly before this is posted. */
  audio?: Float32Array;
  /** Unset once posted to the worker, after which it can no longer be withdrawn. */
  post?: (() => void) | undefined;
  resolve?: () => void;
  reject?: () => void;
}

/**
 * Both recognizers share a single model worker. Each queued input has an ordered acknowledgement.
 *
 * Only the constrained recognizer hears standby audio: running both costs a Raspberry Pi 4 about
 * twice real time. The full vocabulary hears audio only from shortly before a candidate. One
 * instance serves every capture: its search graph is composed lazily, and a new one decodes speech
 * about three times slower. A final result ends its utterance and rebuilds its acoustic state.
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
  let fullQueue: Operation[] = [];
  /** All samples the full recognizer has accepted; its word times count from the first one. */
  let fullAccepted = 0;
  /** Stream position of the full recognizer's time zero for the current capture. */
  let fullOrigin = 0;
  let wakeRecognized = 0;
  let fullRecognized = 0;
  /** Input covered by full-vocabulary finals; words before it can no longer change. */
  let fullFinalized = 0;
  /** Sound below this level in dBFS is background to the wake phrase heard over this span. */
  let backgroundLimit: number | undefined;
  let phraseSpan = 0;
  /** How loudly the current phrase was said, and where that was measured. */
  let phrase: { level: number; endSample: number } | undefined;
  const activity = new SpeechActivity();
  const recent = new Float32Array(VERIFY_PRE_ROLL_SAMPLES + MAX_QUEUED_OPERATIONS * CHUNK_SAMPLES);
  let rejectLoading: (() => void) | undefined;
  const destroy = () => {
    if (disposed) return;
    disposed = true;
    epoch++;
    rejectLoading?.();
    rejectLoading = undefined;
    for (const operation of [...wakeQueue, ...fullQueue]) {
      operation.audio?.fill(0);
      operation.reject?.();
    }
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
    /** Mean power around a position, from retained audio on both sides of it. */
    const powerAround = (sample: number) => {
      const from = Math.max(
        0,
        throughSample - recent.length,
        Math.min(sample, throughSample - LOUDNESS_SAMPLES / 2) - LOUDNESS_SAMPLES / 2,
      );
      const to = Math.min(throughSample, from + LOUDNESS_SAMPLES);
      let energy = 0;
      for (let i = from; i < to; i++) energy += recent[i % recent.length]! ** 2;
      return to > from ? energy / (to - from) : 0;
    };
    /**
     * Keep a quieter television or conversation from the full recognizer. Its words would merge
     * with the wake phrase, and an utterance that never pauses never produces the final that
     * proves the request. The uploaded audio is not altered.
     */
    const silenceBackground = (audio: Float32Array, startSample: number) => {
      if (backgroundLimit === undefined) return;
      const limit = 10 ** (backgroundLimit / 10);
      for (let from = 0; from < audio.length; from += FRAME_SAMPLES) {
        const at = startSample + from;
        const inPhrase = at >= phraseSpan && at < phraseSpan + PHRASE_SAMPLES;
        if (!inPhrase && powerAround(at) < limit) audio.fill(0, from, from + FRAME_SAMPLES);
      }
    };
    /**
     * Learn how loudly the phrase that ends here was said. A later end of the same phrase never
     * lowers its level: it includes the pause after it, and a television would then pass. An
     * earlier end can, because the first measurement may include a louder start of the request.
     */
    const measurePhrase = (endSample: number) => {
      const oldest = Math.max(0, throughSample - recent.length);
      const levels: number[] = [];
      const first = Math.max(oldest, endSample - LEVEL_SAMPLES);
      for (let from = first; from < first + LEVEL_SAMPLES; from += FRAME_SAMPLES) {
        if (from + FRAME_SAMPLES > throughSample) break;
        let energy = 0;
        for (let i = from; i < from + FRAME_SAMPLES; i++) energy += recent[i % recent.length]! ** 2;
        levels.push(10 * Math.log10(energy / FRAME_SAMPLES));
      }
      const level = levels.sort((a, b) => b - a)[LEVEL_FRAMES - 1] ?? SILENCE_DB;
      const framesAgo = Math.ceil((throughSample - first) / FRAME_SAMPLES);
      const later = phrase ? endSample - phrase.endSample : 0;
      if (later > 0 && later < PHRASE_SAMPLES && level < phrase!.level) return;
      phraseSpan = Math.max(oldest, endSample - PHRASE_SAMPLES);
      if (level <= SILENCE_DB) return;
      phrase = { level, endSample };
      backgroundLimit = activity.follow(level, framesAgo);
    };
    /** The cheap constrained recognizer is never held back; the full one stays withdrawable. */
    const post = (queue: Operation[]) => {
      for (const operation of queue === fullQueue ? queue.slice(0, MAX_POSTED_OPERATIONS) : queue) {
        operation.post?.();
        operation.post = undefined;
      }
    };
    const feed = (
      recognizer: Recognizer,
      queue: Operation[],
      kind: Operation['kind'],
      samples: Float32Array,
      endSample: number,
    ) => {
      const audio = samples.slice();
      if (recognizer === full) {
        fullAccepted += samples.length;
        if (kind !== 'idle') silenceBackground(audio, endSample - samples.length);
      }
      queue.push({
        final: false,
        kind,
        endSample,
        audio,
        post: () => recognizer.acceptWaveformFloat(audio, 16000),
      });
      post(queue);
    };
    const replay = (recognizer: Recognizer, queue: Operation[], start: number) => {
      for (let from = start; from < throughSample; from += CHUNK_SAMPLES) {
        const samples = new Float32Array(Math.min(CHUNK_SAMPLES, throughSample - from));
        for (let i = 0; i < samples.length; i++) samples[i] = recent[(from + i) % recent.length]!;
        feed(recognizer, queue, 'replay', samples, from + samples.length);
      }
    };
    const requestFinal = (
      recognizer: Recognizer,
      queue: Operation[],
      settlement: Partial<Operation> = {},
    ) => {
      queue.push({
        final: true,
        kind: 'live',
        endSample: throughSample,
        post: () => recognizer.retrieveFinalResult(),
        ...settlement,
      });
      post(queue);
    };
    /** The last adjacent constrained pair, in seconds from baseSample. */
    const wakePair = (words: readonly RecognizedWord[]) => {
      for (let i = words.length - 1; i > 0; i--)
        if (words[i - 1]!.word === 'hey' && words[i]!.word === 'goblin')
          return { start: words[i - 1]!.start, end: words[i]!.end };
      return undefined;
    };
    const verified = () => verifiedWake(wakeWords, fullWords, baseSample, throughSample);
    const phraseEnd = () => {
      const pair = wakePair(wakeWords);
      return pair && baseSample + Math.round(pair.end * 16_000);
    };
    /** Resume from the disproved phrase, so a real wake spoken meanwhile is still heard. */
    const reject = (resumeSample: number) => {
      const current = epoch;
      if (callbacks.rejected() && !disposed && current === epoch) listen(resumeSample);
    };
    const notify = () => {
      const boundary = verified();
      if (boundary) {
        callbacks.boundary(boundary);
        return;
      }
      const end = phraseEnd();
      if (
        candidate &&
        end !== undefined &&
        fullFinalized >= end + Math.round(WAKE_ALIGNMENT_SECONDS * 16_000)
      )
        reject(end);
    };
    const observeCandidate = (acknowledgedSample: number, phraseEndSample?: number) => {
      candidate = true;
      wakeStopSample = acknowledgedSample + WAKE_TAIL_SAMPLES;
      const start = Math.max(
        baseSample,
        throughSample - recent.length,
        (phraseEndSample === undefined ? acknowledgedSample : phraseEndSample - LEVEL_SAMPLES) -
          VERIFY_PRE_ROLL_SAMPLES,
      );
      measurePhrase(phraseEndSample ?? acknowledgedSample);
      fullOrigin = start - fullAccepted;
      fullRecognized = fullFinalized = start;
      replay(full!, fullQueue, start);
      callbacks.candidate(throughSample);
    };
    /**
     * Connect a recognizer to its own operation queue. Replies from a replaced one are ignored.
     * Audio still queued in the worker for it is decoded there and its words are discarded.
     */
    const createRecognizer = (
      queue: Operation[],
      current: () => Recognizer | undefined,
      receive: (
        operation: Operation,
        message: RecognitionMessage,
        words?: RecognizedWord[],
      ) => void,
      grammar?: string,
    ) => {
      const recognizer = new model.KaldiRecognizer(16000, ...(grammar ? [grammar] : []));
      recognizer.setWords(true);
      const live = () => !disposed && current() === recognizer;
      const reply = (message: RecognitionMessage, final: boolean) => {
        if (!live()) return;
        const operation = queue.shift();
        const result = final ? (message.result?.result ?? []) : undefined;
        if (!operation || (operation.final && !final) || (result && result.length > MAX_WORDS)) {
          operation?.reject?.();
          fail();
          return;
        }
        receive(operation, message, result?.filter(validWord));
        if (live()) post(queue);
        if (live()) operation.resolve?.();
        else operation.reject?.();
      };
      recognizer.on('partialresult', (message) => reply(message, false));
      recognizer.on('result', (message) => reply(message, true));
      // Worker failures are routed to their recognizer, rather than the model's error event.
      recognizer.on('error', () => {
        if (live()) fail();
      });
      return recognizer;
    };
    const createWake = () => {
      wakeQueue = [];
      wake = createRecognizer(
        wakeQueue,
        () => wake,
        (operation, message, words) => {
          wakeRecognized = operation.endSample;
          if (!words) {
            if (!candidate && /(?:^|\s)hey goblin\s*$/.test(message.result?.partial ?? ''))
              observeCandidate(operation.endSample);
            return;
          }
          if (wakeWords.length + words.length > MAX_WORDS) {
            fail();
            return;
          }
          wakeWords.push(...words);
          const current = epoch;
          const pair = wakePair(wakeWords);
          if (pair) {
            const end = baseSample + Math.round(pair.end * 16_000);
            // A request without a pause can reveal its wake only here, long after the phrase.
            if (!candidate) observeCandidate(operation.endSample, end);
            // A late partial may have measured the pause after the phrase; now its place is known.
            else measurePhrase(end);
          }
          if (disposed || current !== epoch) return;
          // Unrelated standby speech is neither kept nor counted toward the word limit.
          if (!candidate) wakeWords = [];
          // Resume where the false partial was heard: always past the previous start, and early
          // enough that a wake straddling this final is not split.
          if (candidate && !pair) reject(wakeStopSample - WAKE_TAIL_SAMPLES);
          else notify();
        },
        JSON.stringify(['hey goblin', '[unk]']),
      );
    };
    const createFull = () => {
      full = createRecognizer(
        fullQueue,
        () => full,
        (operation, message, words) => {
          if (operation.kind === 'idle') return;
          fullRecognized = operation.endSample;
          if (!words) {
            // Only a final can accept a wake, but a partial that heard a further second of speech
            // without "goblin" can dismiss one, instead of decoding the rest of a conversation.
            const end = phraseEnd();
            if (
              end !== undefined &&
              fullRecognized >= end + DISMISSAL_CONTEXT_SAMPLES &&
              !/(?:^|\s)goblin(?:\s|$)/.test(message.result?.partial ?? '') &&
              !verified()
            )
              reject(end);
            return;
          }
          if (fullWords.length + words.length > MAX_WORDS) {
            fail();
            return;
          }
          fullFinalized = operation.endSample;
          const shift = (fullOrigin - baseSample) / 16_000;
          fullWords.push(
            ...words.map(({ word, start, end }) => ({
              word,
              start: start + shift,
              end: end + shift,
            })),
          );
          notify();
        },
      );
      // Search the silent part of the graph now, while no wake is waiting for it.
      for (let i = 0; i < PREPARATION_SAMPLES; i += CHUNK_SAMPLES)
        feed(full, fullQueue, 'idle', new Float32Array(CHUNK_SAMPLES), 0);
    };
    /** Detach the full recognizer from this capture and displace its decoded audio with silence. */
    const idleFull = () => {
      const posted = fullQueue.filter((operation) => !operation.post);
      for (const { post: unposted, audio } of fullQueue)
        if (unposted && audio) {
          fullAccepted -= audio.length;
          audio.fill(0);
        }
      fullQueue.splice(0, fullQueue.length, ...posted);
      for (const operation of fullQueue) {
        operation.kind = 'idle';
        delete operation.resolve;
        delete operation.reject;
      }
      requestFinal(full!, fullQueue, { kind: 'idle' });
      feed(full!, fullQueue, 'idle', new Float32Array(CHUNK_SAMPLES), 0);
    };
    /** Return to standby at a retained position, replaying what was heard since. */
    const listen = (startSample: number) => {
      epoch++;
      for (const operation of [...wakeQueue, ...fullQueue]) operation.reject?.();
      wake?.remove();
      if (candidate) idleFull();
      wakeWords = [];
      fullWords = [];
      candidate = false;
      backgroundLimit = phrase = undefined;
      activity.unfollow();
      wakeListening = true;
      wakeStopSample = Infinity;
      baseSample = Math.max(startSample, baseSample, throughSample - MAX_RESUME_SAMPLES);
      wakeRecognized = baseSample;
      createWake();
      replay(wake!, wakeQueue, baseSample);
    };
    const reset = (startSample: number, sameRoom = false) => {
      if (disposed) return;
      recent.fill(0);
      baseSample = throughSample = startSample;
      activity.reset(sameRoom);
      vad!._fvad_reset(vadPointer);
      vad!._fvad_set_sample_rate(vadPointer, 16000);
      vad!._fvad_set_mode(vadPointer, 2);
      listen(startSample);
    };
    createFull();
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
          return activity.observe(result === 1, energy / samples.length);
        } finally {
          heap.fill(0, framePointer / 2, framePointer / 2 + 160);
        }
      },
      push: (samples, startSample) => {
        if (disposed || startSample !== throughSample || samples.length > CHUNK_SAMPLES)
          throw new Error('local-engine');
        const verifying = fullQueue.filter(({ kind }) => kind === 'live').length;
        if (
          (wakeListening && throughSample - wakeRecognized >= MAX_LAG_SAMPLES) ||
          verifying >= MAX_QUEUED_OPERATIONS
        )
          throw new LocalEngineOverloadError();
        for (let i = 0; i < samples.length; i++)
          recent[(startSample + i) % recent.length] = samples[i]!;
        throughSample += samples.length;
        if (candidate) feed(full!, fullQueue, 'live', samples, throughSample);
        if (!wakeListening) return;
        feed(wake!, wakeQueue, 'live', samples, throughSample);
        if (throughSample < wakeStopSample) return;
        wakeListening = false;
        requestFinal(wake!, wakeQueue);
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
            requestFinal(wake!, wakeQueue, operation);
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
        if (candidate) await settled((operation) => requestFinal(full!, fullQueue, operation));
        if (disposed || epoch !== current) throw new Error('local-engine');
        return verified();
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
