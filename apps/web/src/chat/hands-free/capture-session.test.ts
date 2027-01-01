import { describe, expect, it } from 'vitest';
import { verifiedWake } from './browser/local-engine.js';
import {
  HandsFreeCaptureSession,
  type CaptureEvent,
  type CaptureOptions,
  type FinalizeEvent,
  type ReadyEvent,
} from './capture-session.js';

// All PCM, VAD decisions, wake candidates and word boundaries here are synthetic.
// These tests establish capture invariants, not recognition accuracy or Pi support.
function fixture(options: CaptureOptions = {}) {
  const session = new HandsFreeCaptureSession(options);
  const generation = session.arm('device/conversation/credential:fixed');
  const append = (count: number, speech = false, value = 0) =>
    session.append({
      generation,
      startSample: session.snapshot().nextSample,
      samples: new Float32Array(count).fill(value),
      speech,
    });
  return { session, generation, append };
}

function request(options: CaptureOptions = {}) {
  const f = fixture(options);
  f.append(160, false, 0.125); // Deliberately retained room audio must never be emitted.
  f.append(320, true, 0.25); // Wake phrase [160,480).
  f.append(640, true, 0.75); // No pause: request starts exactly at sample 480.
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
      requestSpeech: { startSample: 480, endSample: 640 },
    });
  return { ...f, candidateId, verify };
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

  it.each([2490, 2500, 2510])('uses the sample clock at %i ms of silence', (silenceMs) => {
    const f = request();
    f.verify();
    const events = f.append(silenceMs * 16);
    expect(events.filter((event) => event.type === 'finalize')).toHaveLength(
      silenceMs < 2500 ? 0 : 1,
    );
    expect(f.session.snapshot().state).toBe(silenceMs < 2500 ? 'pending-send' : 'finalizing');
    if (silenceMs >= 2500) {
      const clip = ready(finish(f.session, finalization(events)));
      expect(clip.pcm.byteLength).toBe(640 * 2);
      expect(clip).toMatchObject({
        identity: 'device/conversation/credential:fixed',
        startSample: 480,
        endSample: 1120,
        sampleRate: 16_000,
      });
      expect([...new Int16Array(clip.pcm)]).toEqual(new Array(640).fill(24_575));
      expect(f.session.snapshot()).toMatchObject({ state: 'ready', retainedSamples: 0 });
    }
  });

  it.each([1000, 2500])(
    'keeps wake-only VAD hangover waiting until the wake timeout at silence=%i',
    (silenceMs) => {
      const f = fixture({ silenceMs });
      f.append(320, true, 0.25);
      f.append(160, true, 0);
      const candidateId = f.session.candidateWake({
        generation: f.generation,
        observedAtSample: 480,
      })!;
      f.session.verifyWakeBoundary({
        generation: f.generation,
        candidateId,
        phraseStartSample: 0,
        phraseEndSample: 320,
      });
      expect(f.append(silenceMs * 16)).toEqual([]);
      expect(f.session.snapshot().state).toBe('waiting-speech');
      expect(f.append((5000 - silenceMs) * 16)).toEqual([
        expect.objectContaining({ type: 'discarded', reason: 'wake-timeout' }),
      ]);
    },
  );

  it('preserves a request beginning after a pause longer than the silence threshold', () => {
    const f = fixture({ silenceMs: 1000 });
    f.append(320, true, 0.25);
    f.append(160, true, 0);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 480,
    })!;
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId,
      phraseStartSample: 0,
      phraseEndSample: 320,
    });
    expect(f.append(48_000)).toEqual([]);
    f.append(320, true, 0.5);
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId,
      phraseStartSample: 0,
      phraseEndSample: 320,
      requestSpeech: { startSample: 48_480, endSample: 48_800 },
    });
    const clip = ready(finish(f.session, finalization(f.append(16_000))));
    expect(clip.startSample).toBe(320);
    expect(clip.endSample).toBe(48_800);
    expect(new Int16Array(clip.pcm).at(-1)).toBe(16_384);
  });

  it('fails closed instead of stranding manual finalization if speech extends beyond its completed barrier', () => {
    const f = request();
    f.verify();
    const event = finalization(f.session.send(f.generation));
    const flushedThroughSample = f.session.snapshot().nextSample;
    f.append(160, true, -0.5);
    expect(
      f.session.completeFinalization({
        generation: f.generation,
        token: event.token,
        flushedThroughSample,
      }),
    ).toEqual([expect.objectContaining({ type: 'discarded', reason: 'invalid-flush' })]);
    expect(f.session.snapshot().state).toBe('standby');
    expect(finish(f.session, event)).toEqual([]);
  });

  it('supports an adjusted threshold without basing it on late recognition time', () => {
    const f = request({ silenceMs: 1000 });
    expect(f.append(16_000)).toEqual([]);
    const event = finalization(f.verify());
    expect(f.session.send(f.generation)).toEqual([]);
    expect(event.reason).toBe('silence');
    expect(ready(finish(f.session, event)).endSample).toBe(1120);
  });

  it('accepts late verified alignment and preserves exact first and final no-pause samples', () => {
    const f = fixture();
    f.append(160, false, 0.125);
    f.append(320, true, 0.25);
    f.session.append({
      generation: f.generation,
      startSample: 480,
      samples: new Float32Array([0.5, -0.25, 0.75]),
      speech: true,
    });
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 483,
    })!;
    expect(f.append(40_000)).toEqual([]);
    const event = finalization(
      f.session.verifyWakeBoundary({
        generation: f.generation,
        candidateId,
        phraseStartSample: 160,
        phraseEndSample: 480,
        requestSpeech: { startSample: 480, endSample: 483 },
      }),
    );
    const clip = ready(finish(f.session, event));
    expect([...new Int16Array(clip.pcm)]).toEqual([16_384, -8192, 24_575]);
    expect(clip.endSample - clip.startSample).toBe(3);
  });

  it('keeps a pause after the wake phrase and safely trims only trailing silence', () => {
    const f = fixture();
    f.append(320, true, 0.25);
    f.append(160);
    f.append(320, true, 0.5);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 800,
    })!;
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId,
      phraseStartSample: 0,
      phraseEndSample: 320,
      requestSpeech: { startSample: 480, endSample: 640 },
    });
    const clip = ready(finish(f.session, finalization(f.append(40_000))));
    expect(clip.pcm.byteLength).toBe(480 * 2);
    expect([...new Int16Array(clip.pcm).slice(0, 160)]).toEqual(new Array(160).fill(0));
    expect(new Int16Array(clip.pcm).at(-1)).toBe(16_384);
  });

  it('never releases candidate audio before the boundary and request proof are verified', () => {
    const f = request();
    expect(f.append(40_000)).toEqual([]);
    const event = finalization(f.session.send(f.generation));
    expect(finish(f.session, event)).toEqual([
      expect.objectContaining({ type: 'discarded', reason: 'unverified-wake' }),
    ]);
    expect(f.session.snapshot()).toMatchObject({ state: 'standby', retainedSamples: 0 });
  });

  it('does not mistake wake-only VAD hangover for a request', () => {
    const f = fixture();
    f.append(320, true, 0.25);
    f.append(320, true, 0); // Synthetic VAD hangs true after the last wake-word sample.
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 640,
    })!;
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId,
      phraseStartSample: 0,
      phraseEndSample: 320,
    });
    expect(f.append(40_000)).toEqual([]);
    expect(f.session.snapshot().state).toBe('waiting-speech');
    expect(f.append(40_000)).toEqual([
      expect.objectContaining({ type: 'discarded', reason: 'wake-timeout' }),
    ]);
    expect(f.session.snapshot().retainedSamples).toBe(0);
  });

  /** A wake at [0,320), request speech to 960, then `gap` samples of silence and other speech. */
  function lateProof(gap: number, options: CaptureOptions = {}) {
    const f = fixture(options);
    f.append(320, true, 0.25);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 320,
    })!;
    f.append(640, true, 0.5);
    f.append(gap);
    f.append(1600, true, 0.9); // Someone else talking before recognition has caught up.
    const verify = (endSample: number) =>
      f.session.verifyWakeBoundary({
        generation: f.generation,
        candidateId,
        phraseStartSample: 0,
        phraseEndSample: 320,
        requestSpeech: { startSample: 320, endSample },
      });
    const complete = (token: number) =>
      f.session.completeFinalization({
        generation: f.generation,
        token,
        flushedThroughSample: f.session.snapshot().nextSample,
      });
    return { ...f, verify, complete };
  }

  it.each([48_000, 64_000])(
    'never adds speech heard after the silence limit when proof arrives late: gap=%i',
    (gap) => {
      const f = lateProof(gap);
      const finalize = finalization(f.verify(900));
      expect(finalize.reason).toBe('silence');
      // Neither more speech nor later full-vocabulary words can reopen or extend the clip.
      expect(f.append(1600, true, 0.9)).toEqual([]);
      f.verify(960 + gap + 1600);
      const ready = f
        .complete(finalize.token)
        .find((item): item is ReadyEvent => item.type === 'ready')!;
      expect(ready.endSample).toBe(960);
      expect(ready.pcm.byteLength).toBe(640 * 2);
    },
  );

  it.each(['late candidate', 'released false candidate'])(
    'ends the request at its own silence when the wake is only recognized afterwards: %s',
    (order) => {
      const f = fixture();
      f.append(320, true, 0.25);
      if (order === 'released false candidate') {
        const earlier = f.session.candidateWake({
          generation: f.generation,
          observedAtSample: 320,
        })!;
        f.append(640, true, 0.5);
        f.append(64_000);
        f.append(1600, true, 0.9);
        f.session.releaseWake(f.generation, earlier);
      } else {
        f.append(640, true, 0.5);
        f.append(64_000);
        f.append(1600, true, 0.9);
      }
      const candidateId = f.session.candidateWake({
        generation: f.generation,
        observedAtSample: f.session.snapshot().nextSample,
      })!;
      const finalize = finalization(
        f.session.verifyWakeBoundary({
          generation: f.generation,
          candidateId,
          phraseStartSample: 0,
          phraseEndSample: 320,
          requestSpeech: { startSample: 320, endSample: 66_000 },
        }),
      );
      const ready = f.session
        .completeFinalization({
          generation: f.generation,
          token: finalize.token,
          flushedThroughSample: f.session.snapshot().nextSample,
        })
        .find((item): item is ReadyEvent => item.type === 'ready')!;
      expect(ready.endSample).toBe(960);
    },
  );

  it('does not let recognized background words keep a request open', () => {
    const f = fixture();
    f.append(320, true, 0.25);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 320,
    })!;
    f.append(640, true, 0.5);
    const verify = (endSample: number) =>
      f.session.verifyWakeBoundary({
        generation: f.generation,
        candidateId,
        phraseStartSample: 0,
        phraseEndSample: 320,
        requestSpeech: { startSample: 320, endSample },
      });
    f.append(30_000, false, 0.01);
    // A television's words reach sample 30,000, but the talker stopped at 960.
    verify(30_000);
    // Half a second of slack covers a sentence that fades below the detector.
    const finalize = finalization(f.append(960 + 8_000 + 40_000 - 30_960));
    expect(finalize.reason).toBe('silence');
    const ready = f.session
      .completeFinalization({
        generation: f.generation,
        token: finalize.token,
        flushedThroughSample: f.session.snapshot().nextSample,
      })
      .find((item): item is ReadyEvent => item.type === 'ready')!;
    expect(ready.endSample).toBe(960 + 8_000);
  });

  it('keeps a late-proved request inside the recording limit', () => {
    const f = lateProof(48_000, { maxRequestMs: 20 });
    const finalize = finalization(f.verify(600));
    const ready = f
      .complete(finalize.token)
      .find((item): item is ReadyEvent => item.type === 'ready')!;
    expect(ready.endSample).toBe(320 + 320);
  });

  it('keeps a pause shorter than the limit and grace inside a late-proved request', () => {
    const f = lateProof(47_999);
    expect(f.verify(900)).toEqual([]);
    const finalize = finalization(f.append(40_000));
    const ready = f
      .complete(finalize.token)
      .find((item): item is ReadyEvent => item.type === 'ready')!;
    expect(ready.endSample).toBe(960 + 47_999 + 1600);
  });

  it('does not mistake the pause between the wake and its request for the end of the request', () => {
    const f = fixture();
    f.append(320, true, 0.25);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 320,
    })!;
    f.append(160, true); // VAD hangover past the phrase.
    f.append(49_600);
    f.append(1600, true, 0.5);
    expect(
      f.session.verifyWakeBoundary({
        generation: f.generation,
        candidateId,
        phraseStartSample: 0,
        phraseEndSample: 320,
        requestSpeech: { startSample: 50_100, endSample: 51_600 },
      }),
    ).toEqual([]);
    expect(finalization(f.append(40_000)).reason).toBe('silence');
  });

  it.each([
    [47_840, true],
    [48_000, false],
  ])(
    'limits how long speech can resume a pending automatic Send: gap=%i resumes=%s',
    (gap, resumes) => {
      const f = request();
      f.verify();
      const finalize = finalization(f.append(gap));
      const events = f.append(160, true, 0.9);
      expect(events.some(({ type }) => type === 'resumed')).toBe(resumes);
      if (resumes) return;
      const ready = f.session
        .completeFinalization({
          generation: f.generation,
          token: finalize.token,
          flushedThroughSample: f.session.snapshot().nextSample,
        })
        .find((item): item is ReadyEvent => item.type === 'ready')!;
      expect(ready.endSample).toBe(1120);
    },
  );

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
    // Four seconds of silence arrive while verification is still working on the wake itself.
    expect(behind(64_000, 160)).toEqual([]);
    expect(behind(160, 16_159)).toEqual([]);
    expect(f.session.snapshot().state).toBe('verifying-wake');
    expect(behind(160, 16_160)).toEqual([
      expect.objectContaining({ type: 'discarded', reason: 'wake-timeout' }),
    ]);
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
    ).toEqual([expect.objectContaining({ type: 'discarded', reason: 'invalid-audio' })]);
  });

  it('times out a candidate with no speech without requesting a send', () => {
    const f = fixture({ wakeTimeoutMs: 1000 });
    f.append(160);
    f.session.candidateWake({ generation: f.generation, observedAtSample: 160 });
    expect(f.append(15_999)).toEqual([]);
    expect(f.append(1)).toEqual([
      expect.objectContaining({ type: 'discarded', reason: 'wake-timeout' }),
    ]);
    expect(f.session.snapshot().retainedSamples).toBe(0);
  });

  it('discards a rejected near-phrase locally and ignores its later callbacks', () => {
    const f = request();
    expect(f.session.rejectWake(f.generation, f.candidateId)).toEqual([
      expect.objectContaining({ type: 'discarded', reason: 'rejected-wake' }),
    ]);
    expect(f.verify()).toEqual([]);
    expect(f.session.send(f.generation)).toEqual([]);
    expect(f.session.snapshot().retainedSamples).toBe(0);
  });

  it('resumes the same clip before the deadline and restarts its silence threshold', () => {
    const f = request();
    f.verify();
    expect(f.append(39_840)).toEqual([]);
    f.append(160, true, -0.5);
    expect(f.session.snapshot().state).toBe('recording');
    expect(f.append(39_840)).toEqual([]);
    const clip = ready(finish(f.session, finalization(f.append(160))));
    expect(clip.startSample).toBe(480);
    expect(clip.endSample).toBe(41_120);
    expect(new Int16Array(clip.pcm).at(-1)).toBe(-16_384);
  });

  it('invalidates an automatic finalization when final flushed frames contain resumed speech', () => {
    const f = request();
    f.verify();
    const first = finalization(f.append(40_000));
    const resumed = f.append(2, true, -0.5);
    expect(resumed).toEqual([expect.objectContaining({ type: 'resumed', token: first.token })]);
    expect(finish(f.session, first)).toEqual([]);
    const second = finalization(f.append(40_000));
    expect(second.token).not.toBe(first.token);
    expect(new Int16Array(ready(finish(f.session, second)).pcm).at(-1)).toBe(-16_384);
  });

  it('includes final partial speech frames after manual Send only after their flush acknowledgement', () => {
    const f = request();
    f.verify();
    const event = finalization(f.session.send(f.generation));
    f.append(3, true, -0.75);
    const clip = ready(finish(f.session, event));
    expect(clip.pcm.byteLength).toBe(643 * 2);
    expect(new Int16Array(clip.pcm).at(-1)).toBe(-24_576);
  });

  it.each(['timer-first', 'send-first'] as const)('finalizes once when %s races', (order) => {
    const f = request();
    f.verify();
    const first = order === 'timer-first' ? f.append(40_000) : f.session.send(f.generation);
    const second = order === 'timer-first' ? f.session.send(f.generation) : f.append(40_000);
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
    const event = finalization(f.append(40_000));
    expect(f.session.cancel(f.generation)).toEqual([
      expect.objectContaining({ type: 'discarded', reason: 'cancelled' }),
    ]);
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
        requestSpeech: { startSample: 480, endSample: 640 },
      }),
    ).toEqual([]);
    expect(f.session.snapshot().candidateId).toBe(f.candidateId);
    f.verify();
    expect(ready(finish(f.session, finalization(f.append(40_000)))).startSample).toBe(480);
  });

  it.each([
    { phraseStartSample: -1 },
    { phraseStartSample: 480 },
    { phraseEndSample: 1121 },
    { phraseEndSample: 480.5 },
    { requestSpeech: { startSample: 479, endSample: 640 } },
    { requestSpeech: { startSample: 640, endSample: 640 } },
    { requestSpeech: { startSample: 480, endSample: 1121 } },
    { requestSpeech: { startSample: NaN, endSample: 640 } },
  ])('fails closed on malformed, overlapping or future alignment: %j', (change) => {
    const f = request();
    const events = f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId: f.candidateId,
      phraseStartSample: 160,
      phraseEndSample: 480,
      requestSpeech: { startSample: 480, endSample: 640 },
      ...change,
    });
    expect(events).toEqual([
      expect.objectContaining({ type: 'discarded', reason: 'invalid-boundary' }),
    ]);
    expect(f.verify()).toEqual([]);
    expect(f.session.snapshot().retainedSamples).toBe(0);
  });

  it('rejects a boundary whose start fell outside the bounded pre-roll', () => {
    const f = request({ preRollMs: 10 });
    expect(f.verify()).toEqual([
      expect.objectContaining({ type: 'discarded', reason: 'invalid-boundary' }),
    ]);
  });

  it('does not allow a second aligned result to change an already pinned phrase boundary', () => {
    const f = request();
    f.verify();
    expect(
      f.session.verifyWakeBoundary({
        generation: f.generation,
        candidateId: f.candidateId,
        phraseStartSample: 160,
        phraseEndSample: 481,
        requestSpeech: { startSample: 481, endSample: 640 },
      }),
    ).toEqual([expect.objectContaining({ type: 'discarded', reason: 'invalid-boundary' })]);
  });

  it('allows later request-word proof after the same wake-only boundary', () => {
    const f = request();
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId: f.candidateId,
      phraseStartSample: 160,
      phraseEndSample: 480,
    });
    expect(f.session.snapshot().state).toBe('waiting-speech');
    f.verify();
    expect(ready(finish(f.session, finalization(f.append(40_000)))).pcm.byteLength).toBe(1280);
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
        requestSpeech: { startSample: 320, endSample: 640 },
      }),
    );
    expect(event.reason).toBe('limit');
    const clip = ready(finish(f.session, event));
    expect(clip).toMatchObject({ startSample: 320, endSample: 1920, reason: 'limit' });
    expect(clip.pcm.byteLength).toBe(1600 * 2);
    expect(new Int16Array(clip.pcm).at(-1)).toBe(24_575);
  });

  it.each([
    { startSample: 1, samples: new Float32Array([0]) },
    { startSample: 0, samples: new Float32Array([NaN]) },
    { startSample: 0, samples: new Float32Array([Infinity]) },
    { startSample: 0, samples: new Float32Array(0) },
  ])('cancels discontinuous or invalid PCM without sending', (frame) => {
    const f = fixture();
    expect(f.session.append({ generation: f.generation, speech: false, ...frame })).toEqual([
      expect.objectContaining({ type: 'discarded', reason: 'invalid-audio' }),
    ]);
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
    ).toEqual([expect.objectContaining({ type: 'discarded', reason: 'invalid-flush' })]);
    expect(finish(f.session, event)).toEqual([]);
  });

  it('accepts a flush barrier followed only by silence while recognition finishes', () => {
    const f = request();
    f.verify();
    const event = finalization(f.append(40_000));
    const flushedThroughSample = f.session.snapshot().nextSample;
    f.append(1600);
    const clip = ready(
      f.session.completeFinalization({
        generation: f.generation,
        token: event.token,
        flushedThroughSample,
      }),
    );
    expect(clip.endSample).toBe(1120);
  });

  it('preserves the last verified request word even when VAD ends before it', () => {
    const f = request();
    f.append(3, false, -0.75);
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId: f.candidateId,
      phraseStartSample: 160,
      phraseEndSample: 480,
      requestSpeech: { startSample: 480, endSample: 1123 },
    });
    const clip = ready(finish(f.session, finalization(f.append(40_000))));
    expect(clip.endSample).toBe(1123);
    expect(new Int16Array(clip.pcm).at(-1)).toBe(-24_576);
  });

  it('copies frame and boundary evidence rather than retaining caller-owned mutable input', () => {
    const f = request();
    const samples = new Float32Array([0.5]);
    f.session.append({ generation: f.generation, startSample: 1120, samples, speech: true });
    samples[0] = -1;
    const requestSpeech = { startSample: 480, endSample: 1121 };
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId: f.candidateId,
      phraseStartSample: 160,
      phraseEndSample: 480,
      requestSpeech,
    });
    requestSpeech.endSample = 900_000;
    const clip = ready(finish(f.session, finalization(f.append(40_000))));
    expect(clip.endSample).toBe(1121);
    expect(new Int16Array(clip.pcm).at(-1)).toBe(16_384);
  });

  it('preserves absolute boundaries after the bounded standby ring wraps', () => {
    const f = fixture({ preRollMs: 100, maxRequestMs: 100, silenceMs: 100, wakeTimeoutMs: 100 });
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
      requestSpeech: { startSample: 16_320, endSample: 16_960 },
    });
    const clip = ready(finish(f.session, finalization(f.append(1600))));
    expect(clip).toMatchObject({ startSample: 16_320, endSample: 16_960 });
    expect([...new Int16Array(clip.pcm)]).toEqual(new Array(640).fill(16_384));
  });

  it('bounds memory while late alignment and flush acknowledgements are stalled', () => {
    const f = fixture({ preRollMs: 100, maxRequestMs: 100, silenceMs: 100, wakeTimeoutMs: 100 });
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
      requestSpeech: { startSample: 160, endSample: 320 },
    });
    const clip = ready(finish(f.session, event));
    expect(clip).toMatchObject({ startSample: 160, endSample: 1760, reason: 'limit' });
    expect(clip.pcm.byteLength).toBe(3200);
  });

  it.each([
    { priorProof: true, finalWords: 'straddling', expectedReady: true },
    { priorProof: true, finalWords: 'later-only', expectedReady: true },
    { priorProof: false, finalWords: 'early-and-straddling', expectedReady: true },
    { priorProof: false, finalWords: 'straddling', expectedReady: false },
    { priorProof: false, finalWords: 'later-only', expectedReady: false },
    { priorProof: false, finalWords: 'wake-only', expectedReady: false },
  ])(
    'selects real in-bound words at the configured cap: %j',
    ({ priorProof, finalWords, expectedReady }) => {
      const f = fixture({ preRollMs: 100, maxRequestMs: 100, silenceMs: 100, wakeTimeoutMs: 100 });
      f.append(320, true, 0.25);
      f.append(320, true, 0.5);
      const candidateId = f.session.candidateWake({
        generation: f.generation,
        observedAtSample: 640,
      })!;
      const wake = [
        { word: 'hey', start: 0, end: 0.01 },
        { word: 'goblin', start: 0.01, end: 0.02 },
      ];
      const goblin = { word: 'goblin', start: 0.01, end: 0.02 };
      const early = { word: 'request', start: 0.02, end: 0.04 };
      if (priorProof)
        f.session.verifyWakeBoundary({
          ...verifiedWake(wake, [goblin, early], 0, 640, 1600)!,
          generation: f.generation,
          candidateId,
        });
      const events: CaptureEvent[] = [];
      while (f.session.snapshot().nextSample < (priorProof ? 2240 : 4800))
        events.push(...f.append(160, true, 0.5));
      events.push(...f.append(320, true, 0.5));
      const event = finalization(events);
      const final = [
        goblin,
        ...(finalWords === 'early-and-straddling' ? [early] : []),
        ...(finalWords === 'straddling' || finalWords === 'early-and-straddling'
          ? [{ word: 'tail', start: 0.11, end: 0.15 }]
          : []),
        ...(finalWords === 'later-only' ? [{ word: 'later', start: 0.13, end: 0.15 }] : []),
      ];
      const proof = verifiedWake(wake, final, 0, f.session.snapshot().nextSample, 1600)!;
      expect(proof.requestSpeech).toEqual(
        finalWords === 'early-and-straddling' ? { startSample: 320, endSample: 640 } : undefined,
      );
      expect(
        f.session.verifyWakeBoundary({ ...proof, generation: f.generation, candidateId }),
      ).toEqual([]);
      const complete = finish(f.session, event);
      if (expectedReady) {
        const clip = ready(complete);
        expect(clip).toMatchObject({ startSample: 320, endSample: 1920, reason: 'limit' });
        expect(clip.pcm.byteLength).toBe(3200);
        expect(new Int16Array(clip.pcm)[0]).toBe(16_384);
        expect(new Int16Array(clip.pcm).at(-1)).toBe(16_384);
      } else
        expect(complete).toEqual([
          expect.objectContaining({ type: 'discarded', reason: 'no-request-speech' }),
        ]);
      expect(finish(f.session, event)).toEqual([]);
      expect(f.session.snapshot().retainedSamples).toBe(0);
    },
  );

  it('caps the default request at exactly 120 seconds of canonical mono PCM16', () => {
    const f = fixture();
    f.append(320, true, 0.25);
    const candidateId = f.session.candidateWake({
      generation: f.generation,
      observedAtSample: 320,
    })!;
    f.append(160, true, 0.5);
    f.session.verifyWakeBoundary({
      generation: f.generation,
      candidateId,
      phraseStartSample: 0,
      phraseEndSample: 320,
      requestSpeech: { startSample: 320, endSample: 480 },
    });
    const event = finalization(f.append(1_920_000, true, 0.75));
    const clip = ready(finish(f.session, event));
    expect(clip.endSample - clip.startSample).toBe(120 * 16_000);
    expect(clip.pcm.byteLength).toBe(120 * 16_000 * 2);
    expect(new Int16Array(clip.pcm)[0]).toBe(16_384);
    expect(new Int16Array(clip.pcm).at(-1)).toBe(24_575);
  });

  it.each(['cancel-first', 'ready-first'] as const)(
    'keeps the cancel/finalization race single-shot: %s',
    (order) => {
      const f = request();
      f.verify();
      const event = finalization(f.append(40_000));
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
    const event = finalization(f.append(40_000));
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
    expect(() => new HandsFreeCaptureSession({ silenceMs: 0.00001 })).toThrow(RangeError);
  });

  it.each([
    { silenceMs: 0 },
    { silenceMs: NaN },
    { preRollMs: -1 },
    { wakeTimeoutMs: 0 },
    { maxRequestMs: 120_001 },
  ])('refuses unsafe capture limits: %j', (options) => {
    expect(() => new HandsFreeCaptureSession(options)).toThrow(RangeError);
  });
});
