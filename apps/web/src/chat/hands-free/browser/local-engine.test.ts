import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLocalSpeechEngine,
  LocalEngineOverloadError,
  verifiedWake,
  type LocalSpeechEngine,
  type RecognizedWord,
} from './local-engine.js';

const dependencies = vi.hoisted(() => ({ model: vi.fn(), fvad: vi.fn() }));
vi.mock('vosk-browser', () => ({ Model: dependencies.model }));
vi.mock('/goblin/hands-free/v1/fvad.js', () => ({ default: dependencies.fvad }));

const word = (word: string, start: number, end: number, conf = 1): RecognizedWord => ({
  word,
  start,
  end,
  conf,
});
const wake = [word('hey', 0.1, 0.3), word('goblin', 0.3, 0.9)];

describe('verified wake phrase', () => {
  it('places the phrase in the capture stream, wherever it is in the utterance', () => {
    const boundary = { phraseStartSample: 3200, phraseEndSample: 16_000 };
    expect(verifiedWake(wake, 1600, 32_000)).toEqual(boundary);
    expect(
      verifiedWake(
        [word('[unk]', 0, 0.1), ...wake, word('[unk]', 0.9, 2), word('hey', 2, 2.1)],
        1600,
        32_000,
      ),
    ).toEqual(boundary);
  });
  it('accepts a quick phrase the recognizer is only fairly sure of', () => {
    const quick = [word('hey', 0.1, 0.25), word('goblin', 0.28, 0.61, 0.9)];
    expect(verifiedWake(quick, 0, 32_000)).toBeDefined();
  });
  it('bounds a phrase whose “hey” was placed at the start of earlier noise', () => {
    const early = [word('hey', 0.1, 14), word('goblin', 14, 14.5)];
    expect(verifiedWake(early, 0, 320_000)).toEqual({
      phraseStartSample: 208_000,
      phraseEndSample: 232_000,
    });
  });
  it.each([
    ['nothing', []],
    ['unknown words', [word('[unk]', 0.1, 0.9)]],
    ['goblin alone', [wake[1]!]],
    ['hey alone', [wake[0]!]],
    ['a separated pair', [wake[0]!, word('[unk]', 0.3, 0.4), word('goblin', 0.4, 0.9)]],
    ['overlapping words', [word('hey', 0.1, 0.5), word('goblin', 0.3, 0.9)]],
    ['a gap between the words', [wake[0]!, word('goblin', 0.4, 0.9)]],
    ['a word too short to be goblin', [wake[0]!, word('goblin', 0.3, 0.51)]],
    ['an unsure goblin', [wake[0]!, word('goblin', 0.3, 0.9, 0.664)]],
    ['missing confidence', [wake[0]!, word('goblin', 0.3, 0.9, NaN)]],
    ['malformed timing', [wake[0]!, word('goblin', 0.3, NaN)]],
    ['a phrase beyond the audio heard', [word('hey', 1.5, 1.7), word('goblin', 1.7, 2.1)]],
  ])('refuses %s', (_name, words) => {
    expect(verifiedWake(words, 0, 32_000)).toBeUndefined();
  });
});

type RecognitionMessage = { result?: { partial?: string; result?: RecognizedWord[] } };
class FakeRecognizer {
  readonly listeners = new Map<string, ((message: RecognitionMessage) => void)[]>();
  setWords = vi.fn();
  acceptWaveformFloat = vi.fn();
  retrieveFinalResult = vi.fn();
  remove = vi.fn();
  constructor(
    readonly rate: number,
    readonly grammar?: string,
  ) {}
  on(type: string, callback: (message: RecognitionMessage) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), callback]);
  }
  emit(type: 'result' | 'partialresult' | 'error', result?: RecognitionMessage['result']): void {
    this.listeners.get(type)?.forEach((callback) => callback(result ? { result } : {}));
  }
}
class FakeModel {
  readonly recognizers: FakeRecognizer[] = [];
  readonly listeners = new Map<string, ((message: { result?: boolean }) => void)[]>();
  readonly worker = Object.assign(new EventTarget(), { terminate: vi.fn() });
  readonly KaldiRecognizer: new (rate: number, grammar?: string) => FakeRecognizer;
  ready = true;
  terminate = vi.fn();
  constructor() {
    const recognizers = this.recognizers;
    this.KaldiRecognizer = class extends FakeRecognizer {
      constructor(rate: number, grammar?: string) {
        super(rate, grammar);
        recognizers.push(this);
      }
    };
  }
  on(type: string, callback: (message: { result?: boolean }) => void): void {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), callback]);
  }
  emit(type: string, result?: boolean): void {
    this.listeners
      .get(type)
      ?.forEach((callback) => callback(result === undefined ? {} : { result }));
  }
}
function fakeVad() {
  return {
    HEAP16: new Int16Array(1024),
    _malloc: vi.fn(() => 32),
    _free: vi.fn(),
    _fvad_new: vi.fn(() => 1),
    _fvad_set_sample_rate: vi.fn(() => 0),
    _fvad_set_mode: vi.fn(() => 0),
    _fvad_process: vi.fn(() => 1),
    _fvad_reset: vi.fn(),
    _fvad_free: vi.fn(),
  };
}
let model: FakeModel;
let vad: ReturnType<typeof fakeVad>;
let loadAutomatically: boolean;
const engines: LocalSpeechEngine[] = [];
const aborts: AbortController[] = [];
async function fixture() {
  const abort = new AbortController();
  aborts.push(abort);
  const callbacks = {
    candidate: vi.fn(),
    boundary: vi.fn(),
    rejected: vi.fn(() => false),
    failure: vi.fn(),
  };
  const engine = await createLocalSpeechEngine(callbacks, abort.signal);
  engines.push(engine);
  return { engine, callbacks, abort, wake: model.recognizers[0]! };
}
function acknowledge(recognizer: FakeRecognizer, count: number) {
  for (let i = 0; i < count; i++) recognizer.emit('partialresult', { partial: '' });
}
/** One acknowledged chunk whose partial makes a candidate. */
async function candidate() {
  const f = await fixture();
  f.engine.push(new Float32Array(1600), 0);
  f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
  return f;
}
const shortWake = [word('hey', 0.01, 0.05), word('goblin', 0.05, 0.35)];
const shortBoundary = { phraseStartSample: 160, phraseEndSample: 5600 };
/** Recognition has heard all of that phrase but has not reported it. */
async function phrase() {
  const f = await fixture();
  for (let i = 0; i < 4; i++) f.engine.push(new Float32Array(1600), i * 1600);
  acknowledge(f.wake, 3);
  return f;
}
beforeEach(() => {
  model = new FakeModel();
  vad = fakeVad();
  loadAutomatically = true;
  dependencies.model.mockReset().mockImplementation(function () {
    if (loadAutomatically) queueMicrotask(() => model.emit('load', true));
    return model;
  });
  dependencies.fvad.mockReset().mockResolvedValue(vad);
});
afterEach(() => {
  engines.splice(0).forEach((engine) => engine.dispose());
  aborts.splice(0).forEach((abort) => abort.abort());
});

describe('local speech worker protocol', () => {
  it('configures one local 16 kHz recognizer that knows only the wake phrase', async () => {
    const f = await phrase();
    f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
    expect(dependencies.model).toHaveBeenCalledWith('/goblin/hands-free/v1/model.tar.gz', -2);
    expect(f.wake.rate).toBe(16000);
    expect(JSON.parse(f.wake.grammar!)).toEqual(['hey goblin', '[unk]']);
    expect(f.wake.setWords).toHaveBeenCalledWith(true);
    f.engine.push(new Float32Array(1600), 6400);
    f.wake.emit('result', { result: shortWake });
    expect(f.callbacks.boundary).toHaveBeenCalledOnce();
    expect(model.recognizers).toHaveLength(1);
  });

  it('accepts a wake only from a final', async () => {
    const f = await phrase();
    f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
    expect(f.callbacks.candidate).toHaveBeenCalledExactlyOnceWith(6400);
    f.engine.push(new Float32Array(1600), 6400);
    f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
    expect(f.callbacks.candidate).toHaveBeenCalledOnce();
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
    f.engine.push(new Float32Array(1600), 8000);
    f.wake.emit('result', { result: [word('[unk]', 0, 0.01), ...shortWake] });
    expect(f.callbacks.boundary).toHaveBeenCalledExactlyOnceWith(shortBoundary);
  });

  it('copies each chunk, because the caller erases it on return', async () => {
    const f = await fixture();
    const samples = new Float32Array(1600).fill(0.5);
    f.engine.push(samples, 0);
    samples.fill(0);
    expect((f.wake.acceptWaveformFloat.mock.calls[0]![0] as Float32Array)[0]).toBe(0.5);
  });

  it('finalizes the recognizer half a second after a candidate, then rests it', async () => {
    const f = await candidate();
    for (let i = 1; i < 5; i++) f.engine.push(new Float32Array(1600), i * 1600);
    expect(f.wake.retrieveFinalResult).not.toHaveBeenCalled();
    f.engine.push(new Float32Array(1600), 8000);
    expect(f.wake.retrieveFinalResult).toHaveBeenCalledOnce();
    f.engine.push(new Float32Array(1600), 9600);
    expect(f.wake.acceptWaveformFloat).toHaveBeenCalledTimes(6);
  });

  it('reports the live position once the wake is verified, and recognition until then', async () => {
    const f = await candidate();
    for (let i = 1; i < 6; i++) f.engine.push(new Float32Array(1600), i * 1600);
    acknowledge(f.wake, 2);
    expect(f.engine.recognizedSample()).toBe(4800);
    acknowledge(f.wake, 3);
    f.wake.emit('result', { result: shortWake });
    f.engine.push(new Float32Array(1600), 9600);
    expect(f.engine.recognizedSample()).toBe(11_200);
  });

  it.each(['hey gobbling', 'they goblin', 'nothey goblin', 'hey goblin [unk]', '[unk] hey'])(
    'does not start a candidate from partial %s',
    async (partial) => {
      const f = await fixture();
      f.engine.push(new Float32Array(1600), 0);
      f.wake.emit('partialresult', { partial });
      expect(f.callbacks.candidate).not.toHaveBeenCalled();
      expect(f.callbacks.boundary).not.toHaveBeenCalled();
    },
  );

  it('finds a wake that only a late final reveals, after a request without a pause', async () => {
    const f = await fixture();
    for (let i = 0; i < 70; i++) f.engine.push(new Float32Array(1600), i * 1600);
    for (let i = 0; i < 69; i++) f.wake.emit('partialresult', { partial: 'hey goblin [unk]' });
    f.wake.emit('result', {
      result: [word('hey', 3, 3.2), word('goblin', 3.2, 3.6), word('[unk]', 3.6, 6.4)],
    });
    expect(f.callbacks.candidate).toHaveBeenCalledExactlyOnceWith(112_000);
    expect(f.callbacks.boundary).toHaveBeenCalledExactlyOnceWith({
      phraseStartSample: 48_000,
      phraseEndSample: 57_600,
    });
    // Words after the phrase can neither move nor repeat it.
    f.engine.push(new Float32Array(1600), 112_000);
    f.wake.emit('result', { result: shortWake });
    expect(f.callbacks.boundary).toHaveBeenCalledOnce();
  });

  /** Feed 100 ms at one level as the runtime does: the speech detector first, then recognition. */
  const hear = (engine: LocalSpeechEngine, chunk: number, level: number) => {
    for (let i = 0; i < 10; i++) engine.speech(new Float32Array(160).fill(level));
    engine.push(new Float32Array(1600).fill(level), chunk * 1600);
  };

  it('judges the request from the verified phrase until the next reset', async () => {
    const f = await fixture();
    // Three seconds of room, the phrase in chunks 30 to 36, two seconds of request, then quiet.
    for (let i = 0; i < 37; i++) hear(f.engine, i, i < 30 ? 0.01 : 0.3);
    acknowledge(f.wake, 36);
    f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
    for (let i = 37; i < 57; i++) hear(f.engine, i, 0.3);
    expect(f.engine.request(2500)).toBeUndefined();
    acknowledge(f.wake, 5);
    f.wake.emit('result', { result: [word('hey', 3, 3.3), word('goblin', 3.3, 3.7)] });
    expect(f.engine.request(2500)).toEqual({
      startSample: 59_200,
      endSample: 91_200,
      ended: false,
    });
    for (let i = 57; i < 77; i++) hear(f.engine, i, 0.01);
    expect(f.engine.request(2500)).toMatchObject({ ended: false });
    // A capture with a shorter silence setting would already have ended.
    for (let i = 77; i < 83; i++) hear(f.engine, i, 0.01);
    expect(f.engine.request(2500)).toMatchObject({ endSample: 94_400, ended: true });
    f.engine.reset(83 * 1600);
    expect(f.engine.request(2500)).toBeUndefined();
  });

  it('keeps exact positions and the quiet room through standby maintenance', async () => {
    const f = await fixture();
    for (let i = 0; i < 40; i++) hear(f.engine, i, 0.001);
    f.wake.emit('partialresult', { partial: '' });
    acknowledge(f.wake, 39);
    // The runtime judges a chunk, then maintains, then queues that chunk.
    for (let i = 0; i < 10; i++) f.engine.speech(new Float32Array(160).fill(0.001));
    expect(f.engine.resetWhenIdle?.(40 * 1600)).toBe(true);
    f.engine.push(new Float32Array(1600).fill(0.001), 40 * 1600);
    const wake = model.recognizers.at(-1)!;
    for (let i = 41; i < 48; i++) hear(f.engine, i, 0.3);
    acknowledge(wake, 7);
    wake.emit('partialresult', { partial: '[unk] hey goblin' });
    // Thirteen decibels softer than the phrase: heard only in a room known to be quiet.
    for (let i = 48; i < 58; i++) hear(f.engine, i, 0.067);
    acknowledge(wake, 5);
    wake.emit('result', { result: [word('hey', 0.1, 0.4), word('goblin', 0.4, 0.8)] });
    expect(f.engine.request(2500)).toEqual({
      startSample: 48 * 1600,
      endSample: 58 * 1600,
      ended: false,
    });
    for (let i = 58; i < 83; i++) hear(f.engine, i, 0.001);
    expect(f.engine.request(2500)).toEqual({
      startSample: 48 * 1600,
      endSample: 60 * 1600,
      ended: true,
    });
  });

  it.each([
    [2500, false],
    [1000, true],
  ])('ends a request by the silence setting it is asked with: %i', async (silenceMs, ended) => {
    const f = await fixture();
    for (let i = 0; i < 27; i++) hear(f.engine, i, 0.3);
    acknowledge(f.wake, 26);
    f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
    for (let i = 27; i < 42; i++) hear(f.engine, i, 0.01);
    acknowledge(f.wake, 5);
    f.wake.emit('result', { result: [word('hey', 1, 1.3), word('goblin', 1.3, 1.7)] });
    expect(f.engine.request(silenceMs)).toMatchObject({ ended });
  });

  it('verifies a wake first revealed by the final of a flush', async () => {
    const f = await phrase();
    const final = f.engine.flush();
    acknowledge(f.wake, 1);
    f.wake.emit('result', { result: shortWake });
    expect(f.callbacks.candidate).toHaveBeenCalledExactlyOnceWith(6400);
    await expect(final).resolves.toEqual(shortBoundary);
    expect(f.callbacks.failure).not.toHaveBeenCalled();
  });

  it('settles a flush without a wake', async () => {
    const f = await fixture();
    const final = f.engine.flush();
    f.wake.emit('result', { result: [word('[unk]', 0, 0.1)] });
    await expect(final).resolves.toBeUndefined();
    expect(f.callbacks.rejected).not.toHaveBeenCalled();
  });

  it('settles every flush that overlaps or follows the scheduled final', async () => {
    const f = await candidate();
    for (let i = 1; i < 6; i++) f.engine.push(new Float32Array(1600), i * 1600);
    const first = f.engine.flush();
    const second = f.engine.flush();
    acknowledge(f.wake, 5);
    f.wake.emit('result', { result: shortWake });
    await expect(first).resolves.toEqual(shortBoundary);
    await expect(second).resolves.toEqual(shortBoundary);
    await expect(f.engine.flush()).resolves.toEqual(shortBoundary);
    expect(f.wake.retrieveFinalResult).toHaveBeenCalledOnce();
  });

  it('rejects every overlapping flush when recognition is reset', async () => {
    const f = await candidate();
    for (let i = 1; i < 6; i++) f.engine.push(new Float32Array(1600), i * 1600);
    const rejected = [f.engine.flush(), f.engine.flush()].map((final) =>
      expect(final).rejects.toThrow('local-engine'),
    );
    f.engine.reset(9600);
    await Promise.all(rejected);
    expect(f.callbacks.failure).not.toHaveBeenCalled();
  });

  it('fails a partial reply to an explicit final request', async () => {
    const f = await fixture();
    const final = f.engine.flush();
    const rejected = expect(final).rejects.toThrow('local-engine');
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    await rejected;
    expect(f.callbacks.failure).toHaveBeenCalledOnce();
    expect(f.callbacks.candidate).not.toHaveBeenCalled();
  });

  it('rejects pending finalization on a recognizer error and ignores late replies', async () => {
    const f = await phrase();
    const final = f.engine.flush();
    const rejected = expect(final).rejects.toThrow('local-engine');
    f.wake.emit('error');
    await rejected;
    f.wake.emit('result', { result: shortWake });
    expect(f.callbacks.failure).toHaveBeenCalledOnce();
    expect(f.callbacks.candidate).not.toHaveBeenCalled();
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
    expect(model.worker.terminate).toHaveBeenCalledOnce();
  });

  it('fails closed on an unsolicited acknowledgement', async () => {
    const f = await fixture();
    f.wake.emit('result', { result: shortWake });
    expect(f.callbacks.failure).toHaveBeenCalledOnce();
    expect(() => f.engine.push(new Float32Array(160), 0)).toThrow('local-engine');
  });

  it.each(['one reply', 'several replies'])('bounds retained words from %s', async (replies) => {
    const f = await candidate();
    f.callbacks.rejected.mockReturnValue(false);
    const words = (count: number) =>
      Array.from({ length: count }, (_, i) => word('x', i + 1, i + 2));
    f.engine.push(new Float32Array(1600), 1600);
    f.engine.push(new Float32Array(1600), 3200);
    if (replies === 'one reply') f.wake.emit('result', { result: words(1025) });
    else {
      f.wake.emit('result', { result: words(1000) });
      expect(f.callbacks.failure).not.toHaveBeenCalled();
      f.wake.emit('result', { result: words(25) });
    }
    expect(f.callbacks.failure).toHaveBeenCalledOnce();
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
  });

  it('does not count unrelated standby speech toward the word limit', async () => {
    const f = await fixture();
    for (let i = 0; i < 3; i++) {
      f.engine.push(new Float32Array(1600), i * 1600);
      f.wake.emit('result', {
        result: Array.from({ length: 1000 }, (_, n) => word('[unk]', n, n + 1)),
      });
    }
    expect(f.callbacks.failure).not.toHaveBeenCalled();
  });

  it('rejects discontinuous or oversized input', async () => {
    const f = await fixture();
    expect(() => f.engine.push(new Float32Array(1601), 0)).toThrow('local-engine');
    expect(() => f.engine.push(new Float32Array(160), 1)).toThrow('local-engine');
    expect(f.wake.acceptWaveformFloat).not.toHaveBeenCalled();
  });

  it('absorbs ten seconds of recognition lag, then reports overload instead of growing', async () => {
    const f = await fixture();
    for (let i = 0; i < 100; i++) f.engine.push(new Float32Array(1600), i * 1600);
    expect(() => f.engine.push(new Float32Array(1600), 160_000)).toThrow(LocalEngineOverloadError);
    expect(f.wake.acceptWaveformFloat).toHaveBeenCalledTimes(100);
    acknowledge(f.wake, 1);
    expect(() => f.engine.push(new Float32Array(1600), 160_000)).not.toThrow();
  });

  it('cancels pending operations on reset and ignores old callbacks', async () => {
    const f = await phrase();
    const final = f.engine.flush();
    const rejected = expect(final).rejects.toThrow('local-engine');
    f.engine.reset(6400);
    await rejected;
    expect(f.wake.remove).toHaveBeenCalledOnce();
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    f.wake.emit('result', { result: shortWake });
    f.wake.emit('error');
    expect(f.callbacks.candidate).not.toHaveBeenCalled();
    expect(f.callbacks.failure).not.toHaveBeenCalled();
  });

  it('rejects a candidate as soon as its final has no wake phrase', async () => {
    const f = await candidate();
    f.engine.push(new Float32Array(1600), 1600);
    f.wake.emit('result', { result: [word('[unk]', 0, 0.2)] });
    expect(f.callbacks.rejected).toHaveBeenCalledOnce();
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
    // The consumer kept this capture, so the recognizer was not replaced.
    expect(model.recognizers).toHaveLength(1);
  });

  it('hears a real wake spoken while a false one was still being disproved', async () => {
    const f = await fixture();
    f.callbacks.rejected.mockReturnValue(true);
    const chunk = (i: number) => new Float32Array(1600).fill((i + 1) / 100);
    f.engine.push(chunk(0), 0);
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    for (let i = 1; i < 8; i++) f.engine.push(chunk(i), i * 1600);
    acknowledge(f.wake, 5);
    f.wake.emit('result', { result: [word('[unk]', 0, 0.1)] });
    const second = model.recognizers[1]!;
    // Everything after the false partial goes to the recognizer that replaces this one.
    const heard = second.acceptWaveformFloat.mock.calls.map(([samples]) =>
      Math.round((samples as Float32Array)[0]! * 100),
    );
    expect(heard).toEqual([2, 3, 4, 5, 6, 7, 8]);
    acknowledge(second, 6);
    second.emit('partialresult', { partial: '[unk] hey goblin' });
    expect(f.callbacks.candidate).toHaveBeenCalledTimes(2);
    expect(f.callbacks.failure).not.toHaveBeenCalled();
    expect(() => f.engine.push(chunk(8), 12_800)).not.toThrow();
  });

  it('reports overload when standby itself falls ten seconds behind after a rejection', async () => {
    const f = await fixture();
    f.callbacks.rejected.mockReturnValue(true);
    f.engine.push(new Float32Array(1600), 0);
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    for (let i = 1; i < 90; i++) f.engine.push(new Float32Array(1600), i * 1600);
    acknowledge(f.wake, 5);
    f.wake.emit('result', { result: [word('[unk]', 0, 0.1)] });
    // Standby restarts eight seconds back, not at the nine-second-old phrase.
    for (let i = 90; i < 110; i++) f.engine.push(new Float32Array(1600), i * 1600);
    expect(() => f.engine.push(new Float32Array(1600), 176_000)).toThrow(LocalEngineOverloadError);
  });

  it('resets standby only after its queue drains and never discards an acknowledged candidate', async () => {
    const f = await fixture();
    expect(f.engine.resetWhenIdle?.(1)).toBe(false);
    f.engine.push(new Float32Array(1600), 0);
    expect(f.engine.resetWhenIdle?.(1600)).toBe(false);
    f.wake.emit('partialresult', { partial: '' });
    expect(f.engine.resetWhenIdle?.(1600)).toBe(true);
    f.engine.push(new Float32Array(1600), 1600);
    model.recognizers[1]!.emit('partialresult', { partial: '[unk] hey goblin' });
    expect(f.engine.resetWhenIdle?.(3200)).toBe(false);
    expect(model.recognizers).toHaveLength(2);
    f.engine.dispose();
    expect(f.engine.resetWhenIdle?.(3200)).toBe(false);
  });

  it.each(['partial', 'final'] as const)(
    'stops cleanly when the %s candidate callback disposes the engine',
    async (kind) => {
      const f = await phrase();
      f.callbacks.candidate.mockImplementation(() => f.engine.dispose());
      if (kind === 'final') {
        f.wake.emit('partialresult', { partial: '' });
        void f.engine.flush().catch(() => undefined);
      }
      if (kind === 'partial') f.wake.emit('partialresult', { partial: 'hey goblin' });
      else f.wake.emit('result', { result: shortWake });
      expect(f.callbacks.boundary).not.toHaveBeenCalled();
      expect(f.callbacks.failure).not.toHaveBeenCalled();
      expect(f.wake.remove).toHaveBeenCalledOnce();
    },
  );
});

describe('local speech engine resources and failures', () => {
  it.each(['error', 'messageerror', 'model-error'] as const)(
    'rejects initial loading on %s',
    async (event) => {
      loadAutomatically = false;
      const abort = new AbortController();
      aborts.push(abort);
      const callbacks = {
        candidate: vi.fn(),
        boundary: vi.fn(),
        rejected: vi.fn(),
        failure: vi.fn(),
      };
      const pending = createLocalSpeechEngine(callbacks, abort.signal);
      const rejected = expect(pending).rejects.toThrow('local-engine');
      await vi.waitFor(() => expect(dependencies.model).toHaveBeenCalledOnce());
      if (event === 'model-error') model.emit('error');
      else model.worker.dispatchEvent(new Event(event));
      await rejected;
      expect(callbacks.failure).toHaveBeenCalledOnce();
      expect(model.worker.terminate).toHaveBeenCalledOnce();
      expect(dependencies.fvad).not.toHaveBeenCalled();
    },
  );

  it('rejects a failed model load without initializing VAD', async () => {
    loadAutomatically = false;
    const pending = createLocalSpeechEngine(
      { candidate: vi.fn(), boundary: vi.fn(), rejected: vi.fn(() => false), failure: vi.fn() },
      new AbortController().signal,
    );
    const rejected = expect(pending).rejects.toThrow('local-engine');
    await vi.waitFor(() => expect(dependencies.model).toHaveBeenCalledOnce());
    model.emit('load', false);
    await rejected;
    expect(dependencies.fvad).not.toHaveBeenCalled();
    expect(model.worker.terminate).toHaveBeenCalledOnce();
  });

  it('does not construct a worker after an already aborted request', async () => {
    const abort = new AbortController();
    abort.abort();
    await expect(
      createLocalSpeechEngine(
        { candidate: vi.fn(), boundary: vi.fn(), rejected: vi.fn(() => false), failure: vi.fn() },
        abort.signal,
      ),
    ).rejects.toThrow();
    expect(dependencies.model).not.toHaveBeenCalled();
  });

  it('rejects a pending model load on abort without reporting failure', async () => {
    loadAutomatically = false;
    const abort = new AbortController();
    const callbacks = {
      candidate: vi.fn(),
      boundary: vi.fn(),
      rejected: vi.fn(),
      failure: vi.fn(),
    };
    const pending = createLocalSpeechEngine(callbacks, abort.signal);
    const rejected = expect(pending).rejects.toThrow('local-engine');
    await vi.waitFor(() => expect(dependencies.model).toHaveBeenCalledOnce());
    abort.abort();
    await rejected;
    model.emit('load', true);
    expect(callbacks.failure).not.toHaveBeenCalled();
    expect(model.worker.terminate).toHaveBeenCalledOnce();
  });

  it('ignores VAD initialization that completes after cancellation', async () => {
    let release!: (value: ReturnType<typeof fakeVad>) => void;
    dependencies.fvad.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const abort = new AbortController();
    const pending = createLocalSpeechEngine(
      { candidate: vi.fn(), boundary: vi.fn(), rejected: vi.fn(() => false), failure: vi.fn() },
      abort.signal,
    );
    const rejected = expect(pending).rejects.toThrow('local-engine');
    await vi.waitFor(() => expect(dependencies.fvad).toHaveBeenCalledOnce());
    abort.abort();
    release(vad);
    await rejected;
    expect(vad._fvad_new).not.toHaveBeenCalled();
    expect(model.worker.terminate).toHaveBeenCalledOnce();
  });

  it.each(['vad', 'frame', 'rate', 'mode'] as const)(
    'frees allocated resources after %s initialization failure',
    async (failure) => {
      if (failure === 'vad') vad._fvad_new.mockReturnValue(0);
      if (failure === 'frame') vad._malloc.mockReturnValue(0);
      if (failure === 'rate') vad._fvad_set_sample_rate.mockReturnValue(-1);
      if (failure === 'mode') vad._fvad_set_mode.mockReturnValue(-1);
      await expect(
        createLocalSpeechEngine(
          { candidate: vi.fn(), boundary: vi.fn(), rejected: vi.fn(() => false), failure: vi.fn() },
          new AbortController().signal,
        ),
      ).rejects.toThrow('local-engine');
      expect(vad._fvad_free).toHaveBeenCalledTimes(failure === 'vad' ? 0 : 1);
      expect(vad._free).toHaveBeenCalledTimes(failure === 'frame' ? 0 : 1);
      expect(model.worker.terminate).toHaveBeenCalledOnce();
    },
  );

  it('clamps and pads VAD frames, clearing the heap after success or invalid audio', async () => {
    const f = await fixture();
    vad._fvad_process.mockImplementation(() => {
      expect(Array.from(vad.HEAP16.slice(16, 20))).toEqual([-32768, 32767, 0, 0]);
      return 1;
    });
    // One voiced frame is not yet speech; a sustained run is.
    for (let i = 1; i < 12; i++) expect(f.engine.speech(new Float32Array([-2, 2]))).toBe(false);
    expect(f.engine.speech(new Float32Array([-2, 2]))).toBe(true);
    expect(vad.HEAP16.every((sample) => sample === 0)).toBe(true);
    expect(() => f.engine.speech(new Float32Array([0.5, NaN]))).toThrow('local-audio');
    expect(vad.HEAP16.every((sample) => sample === 0)).toBe(true);
    expect(() => f.engine.speech(new Float32Array())).toThrow('local-vad');
    expect(() => f.engine.speech(new Float32Array(161))).toThrow('local-vad');
    vad._fvad_process.mockReturnValue(0);
    f.engine.reset(0);
    expect(f.engine.speech(new Float32Array(160))).toBe(false);
    vad._fvad_process.mockReturnValue(-1);
    expect(() => f.engine.speech(new Float32Array(160))).toThrow('local-vad');
  });

  it('disposes once, rejects pending flush, frees resources and suppresses all late events', async () => {
    const f = await fixture();
    const final = f.engine.flush();
    const rejected = expect(final).rejects.toThrow('local-engine');
    f.engine.dispose();
    f.engine.dispose();
    f.abort.abort();
    await rejected;
    f.wake.emit('result', { result: shortWake });
    model.worker.dispatchEvent(new Event('error'));
    model.emit('error');
    f.engine.reset(0);
    expect(vad._fvad_free).toHaveBeenCalledExactlyOnceWith(1);
    expect(vad._free).toHaveBeenCalledExactlyOnceWith(32);
    expect(model.terminate).toHaveBeenCalledOnce();
    expect(model.worker.terminate).toHaveBeenCalledOnce();
    expect(f.callbacks.failure).not.toHaveBeenCalled();
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
    expect(() => f.engine.speech(new Float32Array(160))).toThrow('local-vad');
    await expect(f.engine.flush()).rejects.toThrow('local-engine');
  });
});
