import { describe, expect, it } from 'vitest';
import {
  HandsFreeCaptureSession,
  type CaptureEvent,
  type CaptureFrame,
  type CaptureOptions,
  type FinalizeEvent,
  type ReadyEvent,
} from './capture-session.js';

// All PCM, VAD decisions, wake candidates and request extents here are synthetic.
// These tests establish capture invariants, not recognition accuracy or Pi support.
function fixture(options: CaptureOptions = {}) {
  const session = new HandsFreeCaptureSession(options);
  const generation = session.arm('device/conversation/credential:fixed');
  const append = (
    count: number,
    speech = false,
    value = 0,
    request?: NonNullable<CaptureFrame['request']>,
  ) =>
    session.append({
      generation,
      startSample: session.snapshot().nextSample,
      samples: new Float32Array(count).fill(value),
      speech,
      request,
    });
  return { session, generation, append };
}

/** Room [0,160), phrase [160,480), and with no pause a request [480,1120). */
function request(options: CaptureOptions = {}) {
  const f = fixture(options);
  f.append(160, false, 0.125); // Deliberately retained room audio must never be emitted.
  f.append(320, true, 0.25);
  f.append(640, true, 0.75);
  const candidateId = f.session.candidateWake({
    generation: f.generation,
    observedAtSample: 1120,
  })!;
  const verify = () =>
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId,
      phraseStartSample: 160,
      phraseEndSample: 480,
    });
  const open = (count = 160, endSample = 1120) =>
    f.append(count, false, 0, { startSample: 480, endSample, ended: false });
  const end = (count = 160, endSample = 1120) =>
    f.append(count, false, 0, { startSample: 480, endSample, ended: true });
  return { ...f, candidateId, verify, open, end };
}

function finalization(events: CaptureEvent[]): FinalizeEvent {
  const event = events.find((item): item is FinalizeEvent => item.type === 'finalize');
  expect(event).toBeDefined();
  return event!;
}

function finish(session: HandsFreeCaptureSession, event: FinalizeEvent) {
  return session.completeFinalization({
    generation: event.generation,
    token: event.token,
    flushedThroughSample: session.snapshot().nextSample,
  });
}

function ready(events: CaptureEvent[]): ReadyEvent {
  const event = events.find((item): item is ReadyEvent => item.type === 'ready');
  expect(event).toBeDefined();
  return event!;
}

const discarded = (reason: string): unknown[] => [
  expect.objectContaining({ type: 'discarded', reason }),
];

describe('frame-indexed hands-free request capture', () => {
  it('keeps bounded local pre-roll and emits nothing without a candidate', () => {
    const f = fixture({ preRollMs: 100 });
    for (let i = 0; i < 20; i++) expect(f.append(1600, true, 0.25)).toEqual([]);
    expect(f.session.snapshot()).toMatchObject({
      state: 'standby',
      retainedSamples: 1600,
      retainedStartSample: 30_400,
      nextSample: 32_000,
    });
  });

  it('sends the exact samples between the phrase and where the request ended', () => {
    const f = request();
    f.verify();
    expect(f.open(16_000)).toEqual([]);
    expect(f.session.snapshot().state).toBe('pending-send');
    const event = finalization(f.end());
    expect(event.reason).toBe('silence');
    expect(f.session.snapshot().state).toBe('finalizing');
    const clip = ready(finish(f.session, event));
    expect(clip).toMatchObject({
      identity: 'device/conversation/credential:fixed',
      startSample: 480,
      endSample: 1120,
      sampleRate: 16_000,
      reason: 'silence',
    });
    expect([...new Int16Array(clip.pcm)]).toEqual(new Array(640).fill(24_575));
    expect(f.session.snapshot()).toMatchObject({ state: 'ready', retainedSamples: 0 });
  });

  it('continues the same clip when the talker resumes during pending Send', () => {
    const f = request();
    f.verify();
    f.open(16_000);
    expect(f.session.snapshot().state).toBe('pending-send');
    f.append(160, true, -0.5, { startSample: 480, endSample: 17_280, ended: false });
    expect(f.session.snapshot().state).toBe('recording');
    const clip = ready(finish(f.session, finalization(f.end(160, 17_280))));
    expect(clip).toMatchObject({ startSample: 480, endSample: 17_280 });
    expect(new Int16Array(clip.pcm).at(-1)).toBe(-16_384);
  });

  it('keeps a pause between the wake phrase and the request', () => {
    const f = fixture();
    f.append(320, true, 0.25);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 320,
    })!;
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId,
      phraseStartSample: 0,
      phraseEndSample: 320,
    });
    expect(f.append(48_000)).toEqual([]);
    expect(f.session.snapshot().state).toBe('waiting-speech');
    f.append(320, true, 0.5, { startSample: 48_320, endSample: 48_640, ended: false });
    const clip = ready(
      finish(
        f.session,
        finalization(
          f.append(40_000, false, 0, { startSample: 48_320, endSample: 48_640, ended: true }),
        ),
      ),
    );
    expect(clip).toMatchObject({ startSample: 320, endSample: 48_640 });
    expect(new Int16Array(clip.pcm)[0]).toBe(0);
    expect(new Int16Array(clip.pcm).at(-1)).toBe(16_384);
  });

  it('never adds what is heard after the request ended', () => {
    const f = request();
    f.verify();
    const event = finalization(f.end());
    expect(f.append(1600, true, 0.9, { startSample: 480, endSample: 2880, ended: true })).toEqual(
      [],
    );
    expect(ready(finish(f.session, event)).endSample).toBe(1120);
  });

  it('ignores a request before its wake is verified, then takes it whole', () => {
    const f = request();
    expect(f.end()).toEqual([]);
    expect(f.session.snapshot().state).toBe('verifying-wake');
    f.verify();
    expect(ready(finish(f.session, finalization(f.end()))).endSample).toBe(1120);
  });

  it('cuts the clip at the phrase even if the request is placed earlier', () => {
    const f = request();
    f.verify();
    const event = finalization(
      f.append(160, false, 0, { startSample: 0, endSample: 1120, ended: true }),
    );
    expect(ready(finish(f.session, event)).startSample).toBe(480);
  });

  it.each([480, 300])('ignores a request that ends within the phrase: %i', (endSample) => {
    const f = request();
    f.verify();
    expect(f.append(160, false, 0, { startSample: 200, endSample, ended: true })).toEqual([]);
    expect(f.session.snapshot().state).toBe('waiting-speech');
  });

  it('never releases candidate audio before the phrase is verified', () => {
    const f = request();
    const event = finalization(f.session.send(f.generation));
    expect(finish(f.session, event)).toEqual(discarded('unverified-wake'));
    expect(f.session.snapshot()).toMatchObject({ state: 'standby', retainedSamples: 0 });
  });

  it('abandons a wake alone after five seconds, whatever the voice detector says', () => {
    const f = fixture();
    f.append(320, true, 0.25);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 320,
    })!;
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId,
      phraseStartSample: 0,
      phraseEndSample: 320,
    });
    expect(f.append(79_999, true, 0.1)).toEqual([]);
    expect(f.session.snapshot().state).toBe('waiting-speech');
    expect(f.append(1, true, 0.1)).toEqual(discarded('wake-timeout'));
    expect(f.session.snapshot().retainedSamples).toBe(0);
  });

  it('releases a disproved candidate but keeps bounded pre-roll for the next wake', () => {
    const f = fixture({ preRollMs: 100 });
    f.append(320, true, 0.25);
    const first = f.session.candidateWake({ generation: f.generation, observedAtSample: 320 })!;
    f.append(3200, true, 0.5);
    f.session.releaseWake(f.generation, first + 1);
    expect(f.session.snapshot().candidateId).toBe(first);
    f.session.releaseWake(f.generation, first);
    expect(f.session.snapshot()).toMatchObject({ state: 'standby', retainedSamples: 1600 });
    const second = f.session.candidateWake({ generation: f.generation, observedAtSample: 3520 })!;
    expect(second).not.toBe(first);
    expect(
      f.session.verifyWakeBoundary({
        generation: f.generation,
        candidateId: second,
        phraseStartSample: 2000,
        phraseEndSample: 2400,
      }),
    ).toEqual([]);
    expect(f.session.snapshot().state).toBe('waiting-speech');
  });

  it('does not count audio the recognizer has not finished with as wake inactivity', () => {
    const f = fixture({ wakeTimeoutMs: 1000 });
    const behind = (count: number, recognizedThroughSample: number) =>
      f.session.append({
        generation: f.generation,
        startSample: f.session.snapshot().nextSample,
        samples: new Float32Array(count),
        speech: false,
        recognizedThroughSample,
      });
    f.append(160);
    f.session.candidateWake({ generation: f.generation, observedAtSample: 160 });
    // Four seconds of silence arrive while recognition is still working on the wake itself.
    expect(behind(64_000, 160)).toEqual([]);
    expect(behind(160, 16_159)).toEqual([]);
    expect(f.session.snapshot().state).toBe('verifying-wake');
    expect(behind(160, 16_160)).toEqual(discarded('wake-timeout'));
  });

  it.each([-1, 0.5, NaN])('refuses an invalid recognized position: %s', (value) => {
    const f = fixture();
    expect(
      f.session.append({
        generation: f.generation,
        startSample: 0,
        samples: new Float32Array(160),
        speech: false,
        recognizedThroughSample: value,
      }),
    ).toEqual(discarded('invalid-audio'));
  });

  it('discards a rejected near phrase locally and ignores its later callbacks', () => {
    const f = request();
    expect(f.session.rejectWake(f.generation, f.candidateId)).toEqual(discarded('rejected-wake'));
    expect(f.verify()).toEqual([]);
    expect(f.session.send(f.generation)).toEqual([]);
    expect(f.session.snapshot().retainedSamples).toBe(0);
  });

  it('runs a manual Send through its flush acknowledgement and no further', () => {
    const f = request();
    f.verify();
    f.open();
    const event = finalization(f.session.send(f.generation));
    f.append(3, false, -0.75);
    const flushedThroughSample = f.session.snapshot().nextSample;
    f.append(160, true, 0.9);
    const clip = ready(
      f.session.completeFinalization({
        generation: f.generation,
        token: event.token,
        flushedThroughSample,
      }),
    );
    expect(clip).toMatchObject({ startSample: 480, endSample: 1283, reason: 'manual' });
    expect(new Int16Array(clip.pcm).at(-1)).toBe(-24_576);
  });

  it.each([
    [4_799, false],
    [4_800, true],
  ])(
    'sends a request too soft for the endpoint detector only on Send: speech=%i sent=%s',
    (count, sent) => {
      const f = fixture();
      f.append(320, true, 0.25);
      const candidateId = f.session.candidateWake({
        generation: f.generation,
        observedAtSample: 320,
      })!;
      f.session.verifyWakeBoundary({
        generation: f.generation,
        candidateId,
        phraseStartSample: 0,
        phraseEndSample: 320,
      });
      f.append(count, true, 0.01);
      f.append(16_000);
      const events = finish(f.session, finalization(f.session.send(f.generation)));
      if (sent) expect(ready(events)).toMatchObject({ startSample: 320, endSample: 21_120 });
      else expect(events).toEqual(discarded('no-request-speech'));
    },
  );

  it.each(['silence-first', 'send-first'] as const)('finalizes once when %s races', (order) => {
    const f = request();
    f.verify();
    const first = order === 'silence-first' ? f.end() : f.session.send(f.generation);
    const second = order === 'silence-first' ? f.session.send(f.generation) : f.end();
    const event = finalization(first);
    expect(second).toEqual([]);
    expect(finish(f.session, event).filter((item) => item.type === 'ready')).toHaveLength(1);
    expect(finish(f.session, event)).toEqual([]);
    expect(f.session.send(f.generation)).toEqual([]);
    expect(f.append(160, true)).toEqual([]);
  });

  it('cancels a pending finalization and ignores callbacks from the cancelled generation', () => {
    const f = request();
    f.verify();
    const event = finalization(f.end());
    expect(f.session.cancel(f.generation)).toEqual(discarded('cancelled'));
    expect(finish(f.session, event)).toEqual([]);
    expect(f.verify()).toEqual([]);
    expect(f.append(160, true)).toEqual([]);
    expect(f.session.snapshot()).toMatchObject({ state: 'inactive', retainedSamples: 0 });
    const next = f.session.arm('other-fixed-identity', 900_000);
    expect(next).toBeGreaterThan(f.generation);
    expect(f.session.snapshot()).toMatchObject({
      identity: 'other-fixed-identity',
      nextSample: 900_000,
    });
  });

  it('ignores duplicate activation and mismatched candidate results without replacing a capture', () => {
    const f = request();
    expect(
      f.session.candidateWake({ generation: f.generation, observedAtSample: 1120 }),
    ).toBeUndefined();
    expect(
      f.session.verifyWakeBoundary({
        generation: f.generation,
        candidateId: f.candidateId + 1,
        phraseStartSample: 160,
        phraseEndSample: 480,
      }),
    ).toEqual([]);
    expect(f.session.snapshot().candidateId).toBe(f.candidateId);
    f.verify();
    expect(ready(finish(f.session, finalization(f.end()))).startSample).toBe(480);
  });

  it.each([
    { phraseStartSample: -1 },
    { phraseStartSample: 480 },
    { phraseEndSample: 1121 },
    { phraseEndSample: 480.5 },
  ])('fails closed on malformed, overlapping or future alignment: %j', (change) => {
    const f = request();
    const events = f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId: f.candidateId,
      phraseStartSample: 160,
      phraseEndSample: 480,
      ...change,
    });
    expect(events).toEqual(discarded('invalid-boundary'));
    expect(f.verify()).toEqual([]);
    expect(f.session.snapshot().retainedSamples).toBe(0);
  });

  it('rejects a boundary whose start fell outside the bounded pre-roll', () => {
    const f = request({ preRollMs: 10 });
    expect(f.verify()).toEqual(discarded('invalid-boundary'));
  });

  it('does not allow a second result to change an already pinned phrase boundary', () => {
    const f = request();
    f.verify();
    expect(f.verify()).toEqual([]);
    expect(
      f.session.verifyWakeBoundary({
        generation: f.generation,
        candidateId: f.candidateId,
        phraseStartSample: 160,
        phraseEndSample: 481,
      }),
    ).toEqual(discarded('invalid-boundary'));
  });

  it('bounds a long request and finalizes its one canonical prefix at the configured limit', () => {
    const f = fixture({ maxRequestMs: 100 });
    f.append(320, true, 0.25);
    f.append(2000, true, 0.75);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 2320,
    })!;
    const event = finalization(
      f.session.verifyWakeBoundary({
        generation: f.generation,
        candidateId,
        phraseStartSample: 0,
        phraseEndSample: 320,
      }),
    );
    expect(event.reason).toBe('limit');
    f.append(160, true, 0.75, { startSample: 320, endSample: 2480, ended: false });
    const clip = ready(finish(f.session, event));
    expect(clip).toMatchObject({ startSample: 320, endSample: 1920, reason: 'limit' });
    expect(clip.pcm.byteLength).toBe(1600 * 2);
    expect(new Int16Array(clip.pcm).at(-1)).toBe(24_575);
  });

  it('reports the recording limit when it is reached while another reason is finalizing', () => {
    const f = request({ maxRequestMs: 100 });
    f.verify();
    f.open();
    const event = finalization(f.session.send(f.generation));
    expect(f.append(2000, true, 0.5)).toEqual([]);
    expect(ready(finish(f.session, event))).toMatchObject({ endSample: 2080, reason: 'limit' });
  });

  it.each([
    { startSample: 1, samples: new Float32Array([0]) },
    { startSample: 0, samples: new Float32Array([NaN]) },
    { startSample: 0, samples: new Float32Array([Infinity]) },
    { startSample: 0, samples: new Float32Array(0) },
  ])('cancels discontinuous or invalid PCM without sending', (frame) => {
    const f = fixture();
    expect(f.session.append({ generation: f.generation, speech: false, ...frame })).toEqual(
      discarded('invalid-audio'),
    );
    expect(f.session.snapshot()).toMatchObject({ state: 'inactive', retainedSamples: 0 });
  });

  it('does not accept a fabricated flush acknowledgement from the future', () => {
    const f = request();
    f.verify();
    const event = finalization(f.session.send(f.generation));
    expect(
      f.session.completeFinalization({
        generation: f.generation,
        token: event.token,
        flushedThroughSample: f.session.snapshot().nextSample + 1,
      }),
    ).toEqual(discarded('invalid-flush'));
    expect(finish(f.session, event)).toEqual([]);
  });

  it('copies frames and extents rather than retaining caller-owned mutable input', () => {
    const f = request();
    f.verify();
    const samples = new Float32Array([0.5]);
    const extent = { startSample: 480, endSample: 1121, ended: true };
    const event = finalization(
      f.session.append({
        generation: f.generation,
        startSample: 1120,
        samples,
        speech: true,
        request: extent,
      }),
    );
    samples[0] = -1;
    extent.endSample = 900_000;
    const clip = ready(finish(f.session, event));
    expect(clip.endSample).toBe(1121);
    expect(new Int16Array(clip.pcm).at(-1)).toBe(16_384);
  });

  it('preserves absolute boundaries after the bounded standby ring wraps', () => {
    const f = fixture({ preRollMs: 100, maxRequestMs: 100, wakeTimeoutMs: 100 });
    for (let i = 0; i < 10; i++) f.append(1600, false, -0.75);
    f.append(320, true, 0.25);
    f.append(640, true, 0.5);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 16_960,
    })!;
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId,
      phraseStartSample: 16_000,
      phraseEndSample: 16_320,
    });
    const event = finalization(
      f.append(160, false, 0, { startSample: 16_320, endSample: 16_960, ended: true }),
    );
    const clip = ready(finish(f.session, event));
    expect(clip).toMatchObject({ startSample: 16_320, endSample: 16_960 });
    expect([...new Int16Array(clip.pcm)]).toEqual(new Array(640).fill(16_384));
  });

  it('bounds memory while verification and flush acknowledgements are stalled', () => {
    const f = fixture({ preRollMs: 100, maxRequestMs: 100, wakeTimeoutMs: 100 });
    f.append(160, true, 0.25);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 160,
    })!;
    const event = finalization(f.append(5000, true, 0.5));
    expect(event.reason).toBe('limit');
    expect(f.session.snapshot().retainedSamples).toBe(4800);
    expect(f.append(20_000, true, -0.5)).toEqual([]);
    expect(f.session.snapshot().retainedSamples).toBe(4800);
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId,
      phraseStartSample: 0,
      phraseEndSample: 160,
    });
    f.append(160, true, -0.5, { startSample: 160, endSample: 1760, ended: false });
    expect(f.session.snapshot().retainedSamples).toBe(1600);
    const clip = ready(finish(f.session, event));
    expect(clip).toMatchObject({ startSample: 160, endSample: 1760, reason: 'limit' });
  });

  it('caps the default request at exactly 120 seconds of canonical mono PCM16', () => {
    const f = fixture();
    f.append(320, true, 0.25);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 320,
    })!;
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId,
      phraseStartSample: 0,
      phraseEndSample: 320,
    });
    const event = finalization(
      f.append(1_920_160, true, 0.75, { startSample: 320, endSample: 1_920_480, ended: false }),
    );
    const clip = ready(finish(f.session, event));
    expect(clip.pcm.byteLength).toBe(120 * 16_000 * 2);
    expect(new Int16Array(clip.pcm).at(-1)).toBe(24_575);
  });

  it.each(['cancel-first', 'ready-first'] as const)(
    'keeps the cancel/finalization race single-shot: %s',
    (order) => {
      const f = request();
      f.verify();
      const event = finalization(f.end());
      const events =
        order === 'cancel-first'
          ? [...f.session.cancel(f.generation), ...finish(f.session, event)]
          : [...finish(f.session, event), ...f.session.cancel(f.generation)];
      expect(events.filter((item) => item.type === 'ready')).toHaveLength(
        order === 'cancel-first' ? 0 : 1,
      );
      expect(f.session.snapshot().generation).toBeGreaterThan(f.generation);
      expect(finish(f.session, event)).toEqual([]);
    },
  );

  it('requires a flush barrier that covers the finalization request', () => {
    const f = request();
    f.verify();
    const event = finalization(f.end());
    expect(
      f.session.completeFinalization({
        generation: f.generation,
        token: event.token,
        flushedThroughSample: event.endSample - 1,
      }),
    ).toEqual([]);
    expect(ready(finish(f.session, event)).endSample).toBe(1120);
  });

  it('rejects invalid arm identities, indices and sub-sample configuration', () => {
    const session = new HandsFreeCaptureSession();
    expect(session.snapshot().state).toBe('inactive');
    expect(() => session.arm('')).toThrow(RangeError);
    expect(() => session.arm('fixed', -1)).toThrow(RangeError);
    expect(() => session.arm('fixed', 0.5)).toThrow(RangeError);
    expect(() => new HandsFreeCaptureSession({ wakeTimeoutMs: 0.00001 })).toThrow(RangeError);
  });

  it.each([
    { preRollMs: -1 },
    { wakeTimeoutMs: 0 },
    { wakeTimeoutMs: NaN },
    { maxRequestMs: 120_001 },
  ])('refuses unsafe capture limits: %j', (options) => {
    expect(() => new HandsFreeCaptureSession(options)).toThrow(RangeError);
  });
});
