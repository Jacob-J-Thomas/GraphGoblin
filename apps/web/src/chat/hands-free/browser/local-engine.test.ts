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

const word = (word: string, start: number, end: number): RecognizedWord => ({ word, start, end });
const wake = [word('hey', 0.1, 0.3), word('goblin', 0.3, 0.9)];
const full = [
  word('the', 0.1, 0.3),
  word('goblin', 0.3, 0.9),
  word('turn', 0.9, 1.1),
  word('lights', 1.2, 1.5),
];

describe('conjunctive final local wake alignment', () => {
  it('requires a constrained final phrase, aligned full Goblin and a separate later request word', () => {
    expect(verifiedWake(wake, full, 1600, 32000)).toEqual({
      phraseStartSample: 3200,
      phraseEndSample: 16000,
      requestSpeech: { startSample: 16000, endSample: 25600 },
    });
  });
  it('bounds a phrase whose “hey” was placed at the start of earlier noise', () => {
    const early = [word('hey', 0.1, 14), word('goblin', 14, 14.5)];
    const heard = [word('goblin', 14, 14.5), word('how', 14.6, 14.9)];
    expect(verifiedWake(early, heard, 0, 320_000)).toMatchObject({
      phraseStartSample: 208_000,
      phraseEndSample: 232_000,
    });
  });
  it('never accepts constrained partials alone or a wake-only final', () => {
    expect(verifiedWake([], full, 0, 32000)).toBeUndefined();
    expect(verifiedWake(wake, full.slice(0, 2), 0, 32000)).toEqual({
      phraseStartSample: 1600,
      phraseEndSample: 14400,
    });
  });
  it.each(['global', 'googling', 'gobbling'])(
    'vetoes full-vocabulary %s despite a constrained Goblin',
    (near) => {
      expect(
        verifiedWake(wake, [full[0]!, word(near, 0.3, 0.9), ...full.slice(2)], 0, 32000),
      ).toBeUndefined();
    },
  );
  it('vetoes unknown or nonadjacent constrained words and unrelated later Goblin', () => {
    expect(
      verifiedWake([word('[unk]', 0.1, 0.3), ...wake.slice(1)], full, 0, 32000),
    ).toBeUndefined();
    expect(
      verifiedWake([wake[0]!, word('[unk]', 0.3, 0.4), wake[1]!], full, 0, 32000),
    ).toBeUndefined();
    expect(
      verifiedWake(wake, [word('goblin', 2, 2.5), word('turn', 2.5, 3)], 0, 64000),
    ).toBeUndefined();
  });
  it('rejects malformed, overlapping and future recognition boundaries', () => {
    expect(
      verifiedWake(wake, [full[0]!, word('goblin', NaN, 0.9), ...full.slice(2)], 0, 32000),
    ).toBeUndefined();
    expect(verifiedWake(wake, full, 0, 1000)).toBeUndefined();
    expect(verifiedWake(wake, [full[0]!, full[1]!, word('turn', 0.8, 1.1)], 0, 32000)).toEqual({
      phraseStartSample: 1600,
      phraseEndSample: 14400,
    });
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
async function settle() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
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
  return {
    engine,
    callbacks,
    abort,
    wake: model.recognizers.find(({ grammar }) => grammar)!,
    full: model.recognizers.find(({ grammar }) => !grammar)!,
  };
}
/** Loading expands the full recognizer's search graph with one second of silence. */
const PREPARED = 1;
async function prepared() {
  const f = await fixture();
  acknowledge(f.full, 10);
  f.full.acceptWaveformFloat.mockClear();
  return f;
}
function acknowledge(recognizer: FakeRecognizer, count: number) {
  for (let i = 0; i < count; i++) recognizer.emit('partialresult', { partial: '' });
}
/** The full recognizer's clock counts all audio it has accepted, not the stream. */
const later = (words: RecognizedWord[], seconds: number) =>
  words.map((item) => word(item.word, item.start + seconds, item.end + seconds));
/** One acknowledged chunk whose constrained partial starts verification from sample zero. */
async function candidate() {
  const f = await prepared();
  f.engine.push(new Float32Array(1600), 0);
  f.wake.emit('partialresult', { partial: 'hey goblin' });
  return f;
}
const shortWake = [word('hey', 0.01, 0.03), word('goblin', 0.03, 0.07)];
const shortFull = [...shortWake, word('question', 0.07, 0.09)];
const shortBoundary = {
  phraseStartSample: 160,
  phraseEndSample: 1120,
  requestSpeech: { startSample: 1120, endSample: 1440 },
};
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
  it('configures two local 16kHz recognizers with only one constrained grammar', async () => {
    const f = await fixture();
    expect(dependencies.model).toHaveBeenCalledWith('/goblin/hands-free/v1/model.tar.gz', -2);
    expect(f.wake.rate).toBe(16000);
    expect(JSON.parse(f.wake.grammar!)).toEqual(['hey goblin', '[unk]']);
    expect(f.full.rate).toBe(16000);
    expect(f.full.grammar).toBeUndefined();
    expect(f.wake.setWords).toHaveBeenCalledWith(true);
    expect(f.full.setWords).toHaveBeenCalledWith(true);
  });

  it('keeps standby audio away from the full recognizer, which cannot run in real time cold', async () => {
    const f = await prepared();
    for (let i = 0; i < 50; i++) {
      f.engine.push(new Float32Array(1600).fill(0.1), i * 1600);
      f.wake.emit('partialresult', { partial: '[unk]' });
    }
    expect(f.wake.acceptWaveformFloat).toHaveBeenCalledTimes(50);
    expect(f.full.acceptWaveformFloat).not.toHaveBeenCalled();
    expect(f.engine.recognizedSample()).toBe(80_000);
  });

  it('replays exactly the two seconds before the acknowledged wake, then live audio', async () => {
    const f = await prepared();
    const chunk = (i: number) => new Float32Array(1600).fill((i + 1) / 100);
    for (let i = 0; i < 40; i++) f.engine.push(chunk(i), i * 1600);
    for (let i = 0; i < 37; i++) f.wake.emit('partialresult', { partial: '' });
    expect(f.full.acceptWaveformFloat).not.toHaveBeenCalled();
    f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
    // Acknowledged through chunk 38 of 40, so the replay covers chunks 18 to 39.
    expect(f.callbacks.candidate).toHaveBeenCalledExactlyOnceWith(64_000);
    f.engine.push(chunk(40), 64_000);
    expect(f.engine.recognizedSample()).toBe(18 * 1600);
    // Only two chunks are posted ahead, so an abandoned capture can withdraw the rest.
    expect(f.full.acceptWaveformFloat).toHaveBeenCalledTimes(2);
    acknowledge(f.full, 1);
    expect(f.engine.recognizedSample()).toBe(19 * 1600);
    acknowledge(f.full, 21);
    const heard = f.full.acceptWaveformFloat.mock.calls.map(
      ([samples]) => Math.round((samples as Float32Array)[0]! * 100) - 1,
    );
    expect(heard).toEqual(Array.from({ length: 23 }, (_, i) => i + 18));
    f.wake.emit('partialresult', { partial: '' });
    f.wake.emit('result', { result: [word('hey', 3, 3.2), word('goblin', 3.2, 3.6)] });
    f.full.emit('result', {
      result: later([word('goblin', 1.4, 1.8), word('question', 1.8, 2)], PREPARED),
    });
    expect(f.callbacks.boundary).toHaveBeenCalledExactlyOnceWith({
      phraseStartSample: 48_000,
      phraseEndSample: 57_600,
      requestSpeech: { startSample: 57_600, endSample: 60_800 },
    });
  });

  it('verifies real audio even though the caller erases each chunk on return', async () => {
    const f = await candidate();
    for (let i = 1; i < 6; i++) {
      const samples = new Float32Array(1600).fill(i / 10);
      f.engine.push(samples, i * 1600);
      samples.fill(0);
    }
    const heard: number[] = [];
    f.full.acceptWaveformFloat.mockImplementation((samples: Float32Array) => {
      heard.push(Math.round(samples[0]! * 10));
    });
    acknowledge(f.full, 6);
    expect(heard).toEqual([2, 3, 4, 5]);
  });

  /** Feed 100 ms at one level as the runtime does: the speech detector first, then recognition. */
  const hear = (engine: LocalSpeechEngine, chunk: number, level: number) => {
    for (let i = 0; i < 10; i++) engine.speech(new Float32Array(160).fill(level));
    engine.push(new Float32Array(1600).fill(level), chunk * 1600);
  };

  it('silences sound far quieter than the wake phrase before full recognition', async () => {
    const f = await prepared();
    const push = (chunk: number, level: number) => hear(f.engine, chunk, level);
    // A television at a tenth of the talker's amplitude, the phrase, then the television again.
    for (let i = 0; i < 20; i++) push(i, 0.05);
    for (let i = 20; i < 28; i++) push(i, 0.5);
    acknowledge(f.wake, 27);
    f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
    for (let i = 28; i < 33; i++) push(i, 0.5);
    for (let i = 33; i < 50; i++) push(i, 0.05);
    acknowledge(f.full, 42);
    const heard = f.full.acceptWaveformFloat.mock.calls.map(([samples]) =>
      Math.max(...(samples as Float32Array)),
    );
    // Replay starts at chunk 8. Chunks next to the speech keep their edges.
    expect(heard).toHaveLength(42);
    expect(heard.slice(0, 10).every((level) => level === 0)).toBe(true);
    expect(heard.slice(12, 25).every((level) => level === 0.5)).toBe(true);
    expect(heard.slice(28).every((level) => level === 0)).toBe(true);
    // The constrained recognizer, which finds quiet wakes, still hears everything.
    const wakeHeard = f.wake.acceptWaveformFloat.mock.calls.map(
      ([samples]) => (samples as Float32Array)[0],
    );
    expect(wakeHeard.every((level) => level! > 0)).toBe(true);
  });

  it('measures the phrase, not a louder sound just before it', async () => {
    const f = await prepared();
    const level = (chunk: number) => (chunk < 12 ? 0.9 : 0.05);
    for (let i = 0; i < 22; i++) f.engine.push(new Float32Array(1600).fill(level(i)), i * 1600);
    acknowledge(f.wake, 21);
    f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
    for (let i = 22; i < 30; i++) f.engine.push(new Float32Array(1600).fill(0.05), i * 1600);
    acknowledge(f.full, 28);
    const heard = f.full.acceptWaveformFloat.mock.calls.map(
      ([samples]) => (samples as Float32Array)[800]!,
    );
    // Replay starts at chunk 2; the phrase and the request are 25 dB below the earlier sound.
    expect(heard).toHaveLength(28);
    expect(heard.every((value) => value > 0)).toBe(true);
  });

  it('measures the phrase again once the constrained final places it', async () => {
    const f = await prepared();
    // The phrase fills one second; its partial arrives a second into the pause after it.
    const push = (chunk: number, level: number) =>
      f.engine.push(new Float32Array(1600).fill(level), chunk * 1600);
    for (let i = 0; i < 20; i++) push(i, i < 10 ? 0.5 : 0.02);
    acknowledge(f.wake, 19);
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    for (let i = 20; i < 25; i++) push(i, 0.02);
    acknowledge(f.wake, 5);
    f.wake.emit('result', { result: [word('hey', 0.1, 0.4), word('goblin', 0.4, 0.9)] });
    for (let i = 25; i < 35; i++) push(i, 0.02);
    acknowledge(f.full, 35);
    const heard = f.full.acceptWaveformFloat.mock.calls.map(
      ([samples]) => (samples as Float32Array)[800],
    );
    expect(heard).toHaveLength(35);
    expect(heard.slice(25).every((level) => level === 0)).toBe(true);
  });

  it('measures the phrase where “goblin” is when “hey” is placed over earlier steady noise', async () => {
    const f = await prepared();
    const push = (chunk: number, level: number) => hear(f.engine, chunk, level);
    // Three seconds of noise 20 dB below the phrase, which fills chunks 30 to 36.
    for (let i = 0; i < 38; i++) push(i, i >= 30 && i < 37 ? 0.5 : 0.05);
    acknowledge(f.wake, 37);
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    for (let i = 38; i < 43; i++) push(i, 0.05);
    acknowledge(f.wake, 5);
    f.wake.emit('result', { result: [word('hey', 0.1, 3.2), word('goblin', 3.2, 3.7)] });
    for (let i = 43; i < 55; i++) push(i, 0.05);
    acknowledge(f.full, 37);
    const heard = f.full.acceptWaveformFloat.mock.calls.map(
      ([samples]) => (samples as Float32Array)[800],
    );
    expect(heard.slice(-10).every((level) => level === 0)).toBe(true);
    // The noise does not count as speech either, so the silence interval runs.
    expect(f.engine.speech(new Float32Array(160).fill(0.05))).toBe(false);
  });

  it('keeps the phrase level when a pause makes “goblin” end late', async () => {
    const f = await prepared();
    const push = (chunk: number, level: number) => hear(f.engine, chunk, level);
    // A television 20 dB below the phrase, which fills chunks 30 to 36 and ends at 3.7 s.
    for (let i = 0; i < 38; i++) push(i, i >= 30 && i < 37 ? 0.5 : 0.05);
    acknowledge(f.wake, 37);
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    for (let i = 38; i < 43; i++) push(i, 0.05);
    acknowledge(f.wake, 5);
    f.wake.emit('result', { result: [word('hey', 3, 3.3), word('goblin', 3.3, 4.2)] });
    for (let i = 43; i < 55; i++) push(i, 0.05);
    acknowledge(f.full, 37);
    const heard = f.full.acceptWaveformFloat.mock.calls.map(
      ([samples]) => (samples as Float32Array)[800],
    );
    expect(heard.slice(-10).every((level) => level === 0)).toBe(true);
    expect(f.engine.speech(new Float32Array(160).fill(0.05))).toBe(false);
  });

  it('corrects the phrase level when the request started louder before the partial', async () => {
    const f = await prepared();
    const push = (chunk: number, level: number) => hear(f.engine, chunk, level);
    // A quiet room, the phrase in chunks 30 to 36, then a loud start of the request.
    for (let i = 0; i < 40; i++) push(i, i < 30 ? 0.001 : i < 37 ? 0.1 : 0.5);
    acknowledge(f.wake, 39);
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    for (let i = 40; i < 45; i++) push(i, 0.02);
    acknowledge(f.wake, 5);
    f.wake.emit('result', { result: [word('hey', 3, 3.3), word('goblin', 3.3, 3.7)] });
    for (let i = 45; i < 57; i++) push(i, 0.02);
    acknowledge(f.full, 39);
    const heard = f.full.acceptWaveformFloat.mock.calls.map(
      ([samples]) => (samples as Float32Array)[800],
    );
    expect(heard.slice(-10).every((level) => Math.abs(level! - 0.02) < 1e-6)).toBe(true);
  });

  it('keeps speech somewhat quieter than the wake phrase', async () => {
    const f = await prepared();
    for (let i = 0; i < 8; i++) f.engine.push(new Float32Array(1600).fill(0.5), i * 1600);
    acknowledge(f.wake, 7);
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    for (let i = 8; i < 20; i++) f.engine.push(new Float32Array(1600).fill(0.125), i * 1600);
    acknowledge(f.full, 20);
    const heard = f.full.acceptWaveformFloat.mock.calls.map(
      ([samples]) => (samples as Float32Array)[800],
    );
    expect(heard).toHaveLength(20);
    expect(heard.slice(8).every((level) => level === 0.125)).toBe(true);
  });

  it('verifies finals before boundaries after an early wake candidate', async () => {
    const f = await prepared();
    f.engine.push(new Float32Array(1600), 0);
    f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
    expect(f.callbacks.candidate).toHaveBeenCalledExactlyOnceWith(1600);
    f.full.emit('result', { result: later(shortFull, PREPARED) });
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
    f.engine.push(new Float32Array(160), 1600);
    f.wake.emit('result', { result: [word('[unk]', 0, 0.01), ...shortWake] });
    f.full.emit('partialresult', { partial: 'private request words stay local' });
    expect(f.callbacks.candidate).toHaveBeenCalledOnce();
    expect(f.callbacks.boundary).toHaveBeenCalledExactlyOnceWith(shortBoundary);
  });

  it('finalizes the constrained recognizer half a second after a candidate, then rests it', async () => {
    const f = await candidate();
    for (let i = 1; i < 5; i++) f.engine.push(new Float32Array(1600), i * 1600);
    expect(f.wake.retrieveFinalResult).not.toHaveBeenCalled();
    f.engine.push(new Float32Array(1600), 8000);
    expect(f.wake.retrieveFinalResult).toHaveBeenCalledOnce();
    f.engine.push(new Float32Array(1600), 9600);
    expect(f.wake.acceptWaveformFloat).toHaveBeenCalledTimes(6);
    acknowledge(f.full, 7);
    expect(f.full.acceptWaveformFloat).toHaveBeenCalledTimes(7);
  });

  it.each(['hey gobbling', 'they goblin', 'nothey goblin', 'hey goblin [unk]', '[unk] hey'])(
    'does not start a candidate from partial %s',
    async (partial) => {
      const f = await prepared();
      f.engine.push(new Float32Array(1600), 0);
      f.wake.emit('partialresult', { partial });
      expect(f.callbacks.candidate).not.toHaveBeenCalled();
      expect(f.callbacks.boundary).not.toHaveBeenCalled();
      expect(f.full.acceptWaveformFloat).not.toHaveBeenCalled();
    },
  );

  it('vetoes a candidate when the full recognizer reports a near phrase', async () => {
    const f = await candidate();
    f.full.emit('result', { result: later([word('gobbling', 0.03, 0.07)], PREPARED) });
    const final = f.engine.flush();
    f.wake.emit('result', { result: shortWake });
    await settle();
    f.full.emit('result', {});
    await expect(final).resolves.toBeUndefined();
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
  });

  it('verifies a wake first revealed by the constrained final of a flush', async () => {
    const f = await prepared();
    f.engine.push(new Float32Array(800), 0);
    f.engine.push(new Float32Array(800), 800);
    const final = f.engine.flush();
    let done = false;
    void final.then(() => {
      done = true;
    });
    acknowledge(f.wake, 2);
    f.wake.emit('result', { result: shortWake });
    expect(f.callbacks.candidate).toHaveBeenCalledExactlyOnceWith(1600);
    await settle();
    expect(f.full.retrieveFinalResult).toHaveBeenCalledOnce();
    f.full.emit('result', { result: later(shortFull, PREPARED) });
    await settle();
    expect(done).toBe(false);
    f.full.emit('result', {});
    await expect(final).resolves.toEqual(shortBoundary);
    expect(f.callbacks.failure).not.toHaveBeenCalled();
  });

  it('settles a flush without a candidate and without waking the full recognizer', async () => {
    const f = await prepared();
    const final = f.engine.flush();
    f.wake.emit('result', { result: [word('[unk]', 0, 0.1)] });
    await expect(final).resolves.toBeUndefined();
    expect(f.full.retrieveFinalResult).not.toHaveBeenCalled();
  });

  it('settles every flush that overlaps or follows the scheduled constrained final', async () => {
    const f = await candidate();
    for (let i = 1; i < 6; i++) f.engine.push(new Float32Array(1600), i * 1600);
    const first = f.engine.flush();
    const second = f.engine.flush();
    acknowledge(f.wake, 5);
    f.wake.emit('result', { result: shortWake });
    await settle();
    acknowledge(f.full, 6);
    f.full.emit('result', { result: later(shortFull, PREPARED) });
    f.full.emit('result', {});
    await expect(first).resolves.toEqual(shortBoundary);
    await expect(second).resolves.toEqual(shortBoundary);
    const third = f.engine.flush();
    await settle();
    f.full.emit('result', {});
    await expect(third).resolves.toEqual(shortBoundary);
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
    const f = await prepared();
    const final = f.engine.flush();
    const rejected = expect(final).rejects.toThrow('local-engine');
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    await rejected;
    expect(f.callbacks.failure).toHaveBeenCalledOnce();
    expect(f.callbacks.candidate).not.toHaveBeenCalled();
  });

  it.each(['wake', 'full'] as const)(
    'rejects pending finalization on %s recognizer error and ignores late replies',
    async (which) => {
      const f = await prepared();
      f.engine.push(new Float32Array(1600), 0);
      const final = f.engine.flush();
      const rejected = expect(final).rejects.toThrow('local-engine');
      f[which].emit('error');
      await rejected;
      f.wake.emit('result', { result: shortWake });
      f.full.emit('result', { result: shortFull });
      expect(f.callbacks.failure).toHaveBeenCalledOnce();
      expect(f.callbacks.candidate).not.toHaveBeenCalled();
      expect(f.callbacks.boundary).not.toHaveBeenCalled();
      expect(model.worker.terminate).toHaveBeenCalledOnce();
    },
  );

  it.each(['wake', 'full'] as const)(
    'fails closed on an unsolicited %s acknowledgement',
    async (which) => {
      const f = await prepared();
      f[which].emit('result', { result: shortFull });
      f[which].emit('result', { result: shortFull });
      expect(f.callbacks.failure).toHaveBeenCalledOnce();
      expect(() => f.engine.push(new Float32Array(160), 0)).toThrow('local-engine');
    },
  );

  it.each(['wake', 'full'] as const)('bounds retained %s words', async (which) => {
    const f = await candidate();
    const final = f.engine.flush();
    const rejected = expect(final).rejects.toThrow('local-engine');
    f[which].emit('result', {
      result: Array.from({ length: 1025 }, (_, i) => word('x', i + 1, i + 2)),
    });
    await rejected;
    expect(f.callbacks.failure).toHaveBeenCalledOnce();
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
  });

  it('rejects discontinuous or oversized input', async () => {
    const f = await prepared();
    expect(() => f.engine.push(new Float32Array(1601), 0)).toThrow('local-engine');
    expect(() => f.engine.push(new Float32Array(160), 1)).toThrow('local-engine');
    expect(f.wake.acceptWaveformFloat).not.toHaveBeenCalled();
  });

  it('absorbs ten seconds of recognition lag, then reports overload instead of growing', async () => {
    const f = await prepared();
    for (let i = 0; i < 100; i++) f.engine.push(new Float32Array(1600), i * 1600);
    expect(() => f.engine.push(new Float32Array(1600), 160_000)).toThrow(LocalEngineOverloadError);
    expect(f.wake.acceptWaveformFloat).toHaveBeenCalledTimes(100);
    acknowledge(f.wake, 1);
    expect(() => f.engine.push(new Float32Array(1600), 160_000)).not.toThrow();
  });

  it('counts unfinished verification toward the same bound', async () => {
    const f = await candidate();
    for (let i = 1; i <= 100; i++) {
      f.engine.push(new Float32Array(1600), i * 1600);
      if (i < 6) acknowledge(f.wake, 1);
    }
    expect(() => f.engine.push(new Float32Array(1600), 161_600)).toThrow(LocalEngineOverloadError);
  });

  it('cancels pending operations on reset and ignores old wake callbacks', async () => {
    const f = await prepared();
    f.engine.push(new Float32Array(1600), 0);
    const final = f.engine.flush();
    const rejected = expect(final).rejects.toThrow('local-engine');
    f.engine.reset(3200);
    await rejected;
    expect(f.wake.remove).toHaveBeenCalledOnce();
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    f.wake.emit('result', { result: shortWake });
    f.wake.emit('error');
    expect(f.callbacks.candidate).not.toHaveBeenCalled();
    expect(f.callbacks.failure).not.toHaveBeenCalled();
  });

  it('keeps one warm full recognizer and ends its utterance between captures', async () => {
    const f = await candidate();
    f.engine.push(new Float32Array(1600).fill(0.5), 1600);
    f.engine.reset(3200);
    acknowledge(f.full, 2);
    f.full.emit('result', {});
    expect(f.full.remove).not.toHaveBeenCalled();
    expect(f.full.retrieveFinalResult).toHaveBeenCalledOnce();
    const last = f.full.acceptWaveformFloat.mock.calls.at(-1)![0] as Float32Array;
    expect(last.every((value) => value === 0)).toBe(true);
    // Without a candidate it has heard nothing new.
    f.engine.reset(3200);
    expect(f.full.retrieveFinalResult).toHaveBeenCalledOnce();
    expect(model.recognizers.filter(({ grammar }) => !grammar)).toEqual([f.full]);
  });

  it('keeps its clock when a capture is abandoned before load-time preparation finishes', async () => {
    const f = await fixture();
    f.engine.push(new Float32Array(1600), 0);
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    f.engine.reset(1600);
    const second = model.recognizers[2]!;
    f.engine.push(new Float32Array(1600), 1600);
    second.emit('partialresult', { partial: 'hey goblin' });
    const final = f.engine.flush();
    second.emit('result', { result: shortWake });
    await settle();
    // Two prepared chunks were already posted; the other eight and the first capture were withdrawn.
    acknowledge(f.full, 2);
    f.full.emit('result', {});
    acknowledge(f.full, 2);
    const posted = f.full.acceptWaveformFloat.mock.calls.reduce(
      (sum, [samples]) => sum + (samples as Float32Array).length,
      0,
    );
    expect(posted).toBe(4 * 1600);
    f.full.emit('result', { result: later(shortFull, 0.3) });
    await expect(final).resolves.toEqual({
      phraseStartSample: 1760,
      phraseEndSample: 2720,
      requestSpeech: { startSample: 2720, endSample: 3040 },
    });
    expect(f.callbacks.failure).not.toHaveBeenCalled();
  });

  it('never lets words from an abandoned capture verify a later one', async () => {
    const f = await candidate();
    for (let i = 1; i < 4; i++) f.engine.push(new Float32Array(1600).fill(0.5), i * 1600);
    f.engine.reset(3200);
    const second = model.recognizers[2]!;
    // The later phrase sits a second into its stream, so stale words map to plausible times.
    for (let i = 0; i < 12; i++) f.engine.push(new Float32Array(1600), 3200 + i * 1600);
    acknowledge(second, 11);
    second.emit('partialresult', { partial: '[unk] hey goblin' });
    const position = f.engine.recognizedSample();
    const phrase = later(shortWake, 1);
    // Prepared silence, two posted chunks and the displacing silence; two more were withdrawn.
    const accepted = PREPARED + 0.3;
    f.full.emit('partialresult', { partial: 'hey goblin question' });
    f.full.emit('partialresult', { partial: 'hey goblin question' });
    f.full.emit('result', { result: later(shortFull, 1 + accepted) });
    f.full.emit('partialresult', { partial: '' });
    expect(f.engine.recognizedSample()).toBe(position);
    const loud = f.full.acceptWaveformFloat.mock.calls.filter(
      ([samples]) => (samples as Float32Array)[0] === 0.5,
    );
    expect(loud).toHaveLength(1);
    const final = f.engine.flush();
    second.emit('result', { result: phrase });
    await settle();
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
    acknowledge(f.full, 12);
    f.full.emit('result', { result: later(shortFull, 1 + accepted) });
    await expect(final).resolves.toEqual({
      phraseStartSample: 3200 + 16_160,
      phraseEndSample: 3200 + 17_120,
      requestSpeech: { startSample: 3200 + 17_120, endSample: 3200 + 17_440 },
    });
    expect(f.callbacks.boundary).toHaveBeenCalledOnce();
    expect(f.callbacks.failure).not.toHaveBeenCalled();
  });

  it('rejects a candidate as soon as its constrained final has no wake phrase', async () => {
    const f = await candidate();
    f.engine.push(new Float32Array(1600), 1600);
    f.wake.emit('result', { result: [word('[unk]', 0, 0.2)] });
    expect(f.callbacks.rejected).toHaveBeenCalledOnce();
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
  });

  it.each([true, false])(
    'rejects a near phrase once a full final covers it, constrained final first: %s',
    async (wakeFirst) => {
      const f = await candidate();
      for (let i = 1; i < 6; i++) f.engine.push(new Float32Array(1600), i * 1600);
      const near = () => {
        // An early endpoint before the phrase ends proves nothing yet.
        f.full.emit('result', { result: later([word('hey', 0.01, 0.03)], PREPARED) });
        expect(f.callbacks.rejected).not.toHaveBeenCalled();
        acknowledge(f.full, 2);
        f.full.emit('result', { result: later([word('gobbling', 0.03, 0.07)], PREPARED) });
      };
      const constrained = () => f.wake.emit('result', { result: shortWake });
      if (wakeFirst) {
        constrained();
        near();
      } else {
        near();
        expect(f.callbacks.rejected).not.toHaveBeenCalled();
        constrained();
      }
      expect(f.callbacks.rejected).toHaveBeenCalledOnce();
      expect(f.callbacks.boundary).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['hey googling how many', true],
    ['hey goblin how many', false],
  ])(
    'dismisses a wake early only when the partial "%s" lacks goblin: %s',
    async (partial, gone) => {
      const f = await candidate();
      for (let i = 1; i < 14; i++) f.engine.push(new Float32Array(1600), i * 1600);
      acknowledge(f.wake, 5);
      f.wake.emit('result', { result: shortWake });
      // The phrase ends at 70 ms; ten chunks are 1 s of input, one more passes a further second.
      for (let i = 0; i < 10; i++) f.full.emit('partialresult', { partial });
      expect(f.callbacks.rejected).not.toHaveBeenCalled();
      f.full.emit('partialresult', { partial });
      expect(f.callbacks.rejected).toHaveBeenCalledTimes(gone ? 1 : 0);
      expect(f.callbacks.boundary).not.toHaveBeenCalled();
    },
  );

  it.each([1600, 9600])(
    'never retries the same false partial, even when its final comes early: %i',
    async (through) => {
      const f = await prepared();
      f.callbacks.rejected.mockReturnValue(true);
      f.engine.push(new Float32Array(1600), 0);
      f.wake.emit('partialresult', { partial: 'hey goblin' });
      for (let at = 1600; at < 9600; at += 1600) f.engine.push(new Float32Array(1600), at);
      acknowledge(f.wake, through / 1600 - 1);
      f.wake.emit('result', { result: [word('[unk]', 0, 0.1)] });
      const heard = model.recognizers[2]!.acceptWaveformFloat.mock.calls.reduce(
        (sum, [samples]) => sum + (samples as Float32Array).length,
        0,
      );
      expect(heard).toBe(9600 - 1600);
    },
  );

  it('reports overload when standby itself falls ten seconds behind after a rejection', async () => {
    const f = await prepared();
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

  it('hears a real wake spoken while a near phrase was still being disproved', async () => {
    const f = await prepared();
    f.callbacks.rejected.mockReturnValue(true);
    const chunk = (i: number) => new Float32Array(1600).fill((i + 1) / 100);
    f.engine.push(chunk(0), 0);
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    for (let i = 1; i < 8; i++) f.engine.push(chunk(i), i * 1600);
    acknowledge(f.wake, 5);
    f.wake.emit('result', { result: shortWake });
    acknowledge(f.full, 7);
    f.full.emit('result', { result: later([word('gobbling', 0.03, 0.07)], PREPARED) });
    expect(f.callbacks.rejected).toHaveBeenCalledOnce();
    const second = model.recognizers[2]!;
    // Everything after the near phrase, which ended at 70 ms, goes back to the wake recognizer.
    const heard = second.acceptWaveformFloat.mock.calls.flatMap(([samples]) =>
      Array.from(samples as Float32Array),
    );
    expect(heard).toHaveLength(8 * 1600 - 1120);
    expect(Math.round(heard[0]! * 100)).toBe(1);
    expect(Math.round(heard.at(-1)! * 100)).toBe(8);
    second.emit('partialresult', { partial: '[unk] hey goblin' });
    expect(f.callbacks.candidate).toHaveBeenCalledTimes(2);
    expect(f.callbacks.failure).not.toHaveBeenCalled();
    expect(() => f.engine.push(chunk(8), 12_800)).not.toThrow();
  });

  it('replays from before a phrase that only a late constrained final reveals', async () => {
    const f = await prepared();
    for (let i = 0; i < 70; i++) f.engine.push(new Float32Array(1600).fill(i / 100), i * 1600);
    for (let i = 0; i < 69; i++) f.wake.emit('partialresult', { partial: 'hey goblin [unk]' });
    f.wake.emit('result', {
      result: [word('hey', 3, 3.2), word('goblin', 3.2, 3.6), word('[unk]', 3.6, 6.4)],
    });
    expect(f.callbacks.candidate).toHaveBeenCalledOnce();
    const first = f.full.acceptWaveformFloat.mock.calls[0]![0] as Float32Array;
    // Two seconds before "hey" at 3 s, not two seconds before the final at 7 s.
    expect(Math.round(first[0]! * 100)).toBe(10);
    acknowledge(f.full, 60);
    expect(f.full.acceptWaveformFloat).toHaveBeenCalledTimes(60);
  });

  it('does not count unrelated standby speech toward the word limit', async () => {
    const f = await prepared();
    for (let i = 0; i < 3; i++) {
      f.engine.push(new Float32Array(1600), i * 1600);
      f.wake.emit('result', {
        result: Array.from({ length: 1000 }, (_, n) => word('[unk]', n, n + 1)),
      });
    }
    expect(f.callbacks.failure).not.toHaveBeenCalled();
  });

  it('does not count replayed or abandoned work as live lag', async () => {
    const f = await prepared();
    for (let i = 0; i < 90; i++) f.engine.push(new Float32Array(1600), i * 1600);
    acknowledge(f.wake, 89);
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    for (let i = 90; i < 140; i++) f.engine.push(new Float32Array(1600), i * 1600);
    f.engine.reset(224_000);
    expect(() => f.engine.push(new Float32Array(1600), 224_000)).not.toThrow();
  });

  it('resets standby only after its queue drains and never discards an acknowledged candidate', async () => {
    const f = await prepared();
    expect(f.engine.resetWhenIdle?.(1)).toBe(false);
    f.engine.push(new Float32Array(1600), 0);
    expect(f.engine.resetWhenIdle?.(1600)).toBe(false);
    f.wake.emit('partialresult', { partial: '' });
    expect(f.engine.resetWhenIdle?.(1600)).toBe(true);
    // No verification ran, so an idle reset costs the full recognizer nothing.
    expect(f.full.retrieveFinalResult).not.toHaveBeenCalled();
    f.engine.push(new Float32Array(1600), 1600);
    model.recognizers[2]!.emit('partialresult', { partial: '[unk] hey goblin' });
    expect(f.engine.resetWhenIdle?.(3200)).toBe(false);
    expect(model.recognizers).toHaveLength(3);
    f.engine.dispose();
    expect(f.engine.resetWhenIdle?.(3200)).toBe(false);
  });

  it.each(['partial', 'final'] as const)(
    'stops cleanly when the %s candidate callback disposes the engine',
    async (kind) => {
      const f = await prepared();
      f.callbacks.candidate.mockImplementation(() => f.engine.dispose());
      f.engine.push(new Float32Array(1600), 0);
      if (kind === 'partial') f.wake.emit('partialresult', { partial: 'hey goblin' });
      else f.wake.emit('result', { result: shortWake });
      expect(f.callbacks.boundary).not.toHaveBeenCalled();
      expect(f.callbacks.failure).not.toHaveBeenCalled();
      expect(f.full.remove).toHaveBeenCalledOnce();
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
    f.full.emit('result', { result: shortFull });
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

describe('bounded lexical request proof', () => {
  it('uses the last complete in-bound word rather than inventing an endpoint for a crossing word', () => {
    const wake = [word('hey', 0, 0.01), word('goblin', 0.01, 0.02)];
    const full = [word('goblin', 0.01, 0.02), word('first', 0.02, 0.04), word('tail', 0.11, 0.15)];
    expect(verifiedWake(wake, full, 0, 2560, 1600)).toEqual({
      phraseStartSample: 0,
      phraseEndSample: 320,
      requestSpeech: { startSample: 320, endSample: 640 },
    });
    expect(verifiedWake(wake, full.slice(0, 1).concat(full.slice(2)), 0, 2560, 1600)).toEqual({
      phraseStartSample: 0,
      phraseEndSample: 320,
    });
  });
  it('keeps exact-cap words but excludes future words and words wholly after the cap', () => {
    const wake = [word('hey', 0, 0.01), word('goblin', 0.01, 0.02)];
    expect(
      verifiedWake(
        wake,
        [
          word('goblin', 0.01, 0.02),
          word('exact', 0.1, 0.12),
          word('later', 0.13, 0.15),
          word('future', 0.16, 0.2),
        ],
        0,
        2560,
        1600,
      )?.requestSpeech,
    ).toEqual({ startSample: 1600, endSample: 1920 });
  });
  it.each([0, -1, 0.5, NaN, 1_920_001])(
    'refuses an invalid configured request proof bound: %s',
    (maxRequestSamples) => {
      expect(verifiedWake(wake, full, 0, 32_000, maxRequestSamples)).toBeUndefined();
    },
  );
});
