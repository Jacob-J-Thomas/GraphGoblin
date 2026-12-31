import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createLocalSpeechEngine,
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
  const callbacks = { candidate: vi.fn(), boundary: vi.fn(), failure: vi.fn() };
  const engine = await createLocalSpeechEngine(callbacks, abort.signal);
  engines.push(engine);
  return {
    engine,
    callbacks,
    abort,
    wake: model.recognizers[0]!,
    full: model.recognizers[1]!,
  };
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
    expect(f.full.grammar).toBeUndefined();
    expect(f.wake.setWords).toHaveBeenCalledWith(true);
    expect(f.full.setWords).toHaveBeenCalledWith(true);
  });

  it('retains an early wake candidate after preceding speech, but verifies finals before boundaries', async () => {
    const f = await fixture();
    f.engine.push(new Float32Array(1600), 0);
    f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
    expect(f.callbacks.candidate).toHaveBeenCalledExactlyOnceWith(1600);
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
    f.full.emit('result', { result: shortFull });
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
    f.engine.push(new Float32Array(160), 1600);
    f.wake.emit('result', { result: [word('[unk]', 0, 0.01), ...shortWake] });
    f.full.emit('partialresult', { partial: 'private request words stay local' });
    expect(f.callbacks.candidate).toHaveBeenCalledOnce();
    expect(f.callbacks.boundary).toHaveBeenCalledExactlyOnceWith(shortBoundary);
  });

  it.each(['hey gobbling', 'they goblin', 'nothey goblin', 'hey goblin [unk]', '[unk] hey'])(
    'does not start a candidate from partial %s',
    async (partial) => {
      const f = await fixture();
      f.engine.push(new Float32Array(1600), 0);
      f.wake.emit('partialresult', { partial });
      f.full.emit('partialresult', { partial: 'hey goblin' });
      expect(f.callbacks.candidate).not.toHaveBeenCalled();
      expect(f.callbacks.boundary).not.toHaveBeenCalled();
    },
  );

  it('vetoes a candidate when the full recognizer reports a near phrase', async () => {
    const f = await fixture();
    f.engine.push(new Float32Array(1600), 0);
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    f.full.emit('result', { result: [word('gobbling', 0.03, 0.07)] });
    const final = f.engine.flush();
    f.wake.emit('result', { result: shortWake });
    f.full.emit('result', {});
    await expect(final).resolves.toBeUndefined();
    expect(f.callbacks.boundary).not.toHaveBeenCalled();
  });

  it('waits for every preceding input and both final replies, independent of recognizer arrival order', async () => {
    const f = await fixture();
    f.engine.push(new Float32Array(800), 0);
    f.engine.push(new Float32Array(800), 800);
    const final = f.engine.flush();
    let done = false;
    void final.then(() => {
      done = true;
    });
    expect(f.wake.retrieveFinalResult).toHaveBeenCalledOnce();
    f.full.emit('partialresult', { partial: 'request' });
    f.full.emit('result', { result: shortFull });
    f.full.emit('result', {});
    f.wake.emit('partialresult', { partial: '[unk] hey goblin' });
    f.wake.emit('result', { result: shortWake });
    await settle();
    expect(done).toBe(false);
    f.wake.emit('result', {});
    await expect(final).resolves.toEqual(shortBoundary);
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

  it.each([0, 1])(
    'rejects pending finalization on recognizer %i error and ignores late replies',
    async (index) => {
      const f = await fixture();
      f.engine.push(new Float32Array(1600), 0);
      const final = f.engine.flush();
      const rejected = expect(final).rejects.toThrow('local-engine');
      model.recognizers[index]!.emit('error');
      await rejected;
      f.wake.emit('result', { result: shortWake });
      f.full.emit('result', { result: shortFull });
      expect(f.callbacks.failure).toHaveBeenCalledOnce();
      expect(f.callbacks.candidate).not.toHaveBeenCalled();
      expect(f.callbacks.boundary).not.toHaveBeenCalled();
      expect(model.worker.terminate).toHaveBeenCalledOnce();
    },
  );

  it('fails closed on an unsolicited worker acknowledgement', async () => {
    const f = await fixture();
    f.full.emit('result', { result: shortFull });
    f.full.emit('result', { result: shortFull });
    expect(f.callbacks.failure).toHaveBeenCalledOnce();
    expect(() => f.engine.push(new Float32Array(160), 0)).toThrow('local-engine');
  });

  it('bounds queued work and rejects discontinuous or oversized input', async () => {
    const f = await fixture();
    expect(() => f.engine.push(new Float32Array(1601), 0)).toThrow('local-engine');
    expect(() => f.engine.push(new Float32Array(160), 1)).toThrow('local-engine');
    for (let i = 0; i < 32; i++) f.engine.push(new Float32Array(160), i * 160);
    expect(() => f.engine.push(new Float32Array(160), 5120)).toThrow('local-engine');
    expect(f.wake.acceptWaveformFloat).toHaveBeenCalledTimes(32);
  });

  it('cancels pending operations on reset and ignores old recognizer callbacks', async () => {
    const f = await fixture();
    f.engine.push(new Float32Array(1600), 0);
    const final = f.engine.flush();
    const rejected = expect(final).rejects.toThrow('local-engine');
    f.engine.reset(3200);
    await rejected;
    expect(f.wake.remove).toHaveBeenCalledOnce();
    f.wake.emit('partialresult', { partial: 'hey goblin' });
    f.wake.emit('result', { result: shortWake });
    f.full.emit('error');
    expect(f.callbacks.candidate).not.toHaveBeenCalled();
    expect(f.callbacks.failure).not.toHaveBeenCalled();
    f.engine.push(new Float32Array(1600), 3200);
    model.recognizers[2]!.emit('result', { result: shortWake });
    model.recognizers[3]!.emit('result', { result: shortFull });
    expect(f.callbacks.boundary).toHaveBeenCalledWith({
      phraseStartSample: 3360,
      phraseEndSample: 4320,
      requestSpeech: { startSample: 4320, endSample: 4640 },
    });
  });

  it('resets standby only after both input queues drain and never discards an acknowledged candidate', async () => {
    const f = await fixture();
    expect(f.engine.resetWhenIdle?.(1)).toBe(false);
    f.engine.push(new Float32Array(1600), 0);
    expect(f.engine.resetWhenIdle?.(1600)).toBe(false);
    f.full.emit('partialresult', { partial: '' });
    expect(f.engine.resetWhenIdle?.(1600)).toBe(false);
    f.wake.emit('partialresult', { partial: '' });
    expect(f.engine.resetWhenIdle?.(1600)).toBe(true);
    f.engine.push(new Float32Array(1600), 1600);
    model.recognizers[2]!.emit('partialresult', { partial: '[unk] hey goblin' });
    model.recognizers[3]!.emit('partialresult', { partial: '' });
    expect(f.engine.resetWhenIdle?.(3200)).toBe(false);
    expect(model.recognizers).toHaveLength(4);
    f.engine.dispose();
    expect(f.engine.resetWhenIdle?.(3200)).toBe(false);
  });
});

describe('local speech engine resources and failures', () => {
  it.each(['error', 'messageerror', 'model-error'] as const)(
    'rejects initial loading on %s',
    async (event) => {
      loadAutomatically = false;
      const abort = new AbortController();
      aborts.push(abort);
      const callbacks = { candidate: vi.fn(), boundary: vi.fn(), failure: vi.fn() };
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
      { candidate: vi.fn(), boundary: vi.fn(), failure: vi.fn() },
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
        { candidate: vi.fn(), boundary: vi.fn(), failure: vi.fn() },
        abort.signal,
      ),
    ).rejects.toThrow();
    expect(dependencies.model).not.toHaveBeenCalled();
  });

  it('rejects a pending model load on abort without reporting failure', async () => {
    loadAutomatically = false;
    const abort = new AbortController();
    const callbacks = { candidate: vi.fn(), boundary: vi.fn(), failure: vi.fn() };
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
      { candidate: vi.fn(), boundary: vi.fn(), failure: vi.fn() },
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
          { candidate: vi.fn(), boundary: vi.fn(), failure: vi.fn() },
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
    expect(f.engine.speech(new Float32Array([-2, 2]))).toBe(true);
    expect(vad.HEAP16.every((sample) => sample === 0)).toBe(true);
    expect(() => f.engine.speech(new Float32Array([0.5, NaN]))).toThrow('local-audio');
    expect(vad.HEAP16.every((sample) => sample === 0)).toBe(true);
    expect(() => f.engine.speech(new Float32Array())).toThrow('local-vad');
    expect(() => f.engine.speech(new Float32Array(161))).toThrow('local-vad');
    vad._fvad_process.mockReturnValue(0);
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
