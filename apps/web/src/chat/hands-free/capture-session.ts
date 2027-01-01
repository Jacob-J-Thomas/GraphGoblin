import { signed16, VOICE_SAMPLE_RATE } from '../pcm.js';

/** Shared runtime default and hard ceiling for retained requests and lexical proof. */
export const HANDS_FREE_MAX_REQUEST_MS = 120_000;

/**
 * Speech may still resume an automatic Send this long after the silence limit. It is measured in
 * audio, so a slow device cannot extend the clip with whatever is said while it is recognizing.
 */
const RESUME_GRACE_SAMPLES = 8_000;

export interface CaptureOptions {
  /** Measured in input samples, never callback or wall-clock time. */
  silenceMs?: number;
  preRollMs?: number;
  wakeTimeoutMs?: number;
  maxRequestMs?: number;
}

export interface CaptureFrame {
  generation: number;
  startSample: number;
  /** Contiguous, mono, 16-kHz PCM. The session copies the retained samples. */
  samples: Float32Array;
  /** An injected VAD decision for this frame; this alone never proves a request. */
  speech: boolean;
  /** Input the recognizer has finished with. Unrecognized audio is not wake inactivity. */
  recognizedThroughSample?: number;
}

export interface WakeBoundary {
  generation: number;
  candidateId: number;
  phraseStartSample: number;
  /** Exclusive end of the verified wake phrase in the same PCM sample stream. */
  phraseEndSample: number;
  /**
   * Separate verified speech/word evidence after the phrase, not VAD hangover.
   * The detector adapter must establish this from its final, aligned result.
   * No text is needed or retained here. Missing proof can never produce PCM.
   */
  requestSpeech?: { startSample: number; endSample: number };
}

export type FinalizeReason = 'silence' | 'manual' | 'limit';

export interface FinalizeEvent {
  type: 'finalize';
  generation: number;
  candidateId: number;
  token: number;
  reason: FinalizeReason;
  /** A flush acknowledgement must cover at least this sample boundary. */
  endSample: number;
}

export interface ReadyEvent {
  type: 'ready';
  generation: number;
  candidateId: number;
  /** An immutable consumer key fixing device, conversation and credential identity. */
  identity: string;
  /** One canonical mono 16-kHz signed PCM16 payload, without a WAV header. */
  pcm: ArrayBuffer;
  startSample: number;
  endSample: number;
  sampleRate: typeof VOICE_SAMPLE_RATE;
  reason: FinalizeReason;
}

export type DiscardReason =
  | 'cancelled'
  | 'invalid-audio'
  | 'invalid-boundary'
  | 'invalid-flush'
  | 'no-request-speech'
  | 'rejected-wake'
  | 'unverified-wake'
  | 'wake-timeout';

export type CaptureEvent =
  | FinalizeEvent
  | ReadyEvent
  | { type: 'resumed'; generation: number; candidateId: number; token: number }
  | { type: 'discarded'; generation: number; reason: DiscardReason };

export interface CaptureSnapshot {
  state:
    | 'inactive'
    | 'standby'
    | 'verifying-wake'
    | 'waiting-speech'
    | 'recording'
    | 'pending-send'
    | 'finalizing'
    | 'ready';
  generation: number;
  identity: string | undefined;
  candidateId: number | undefined;
  nextSample: number;
  retainedStartSample: number;
  retainedSamples: number;
}

interface Candidate {
  id: number;
  observedAtSample: number;
  retainedStartSample: number;
  boundary?: { startSample: number; endSample: number };
  requestSpeech?: { startSample: number; endSample: number };
  finalization?: FinalizeEvent;
  /** Fixed request end. Speech after it belongs to nobody's request and is never sent. */
  endSample?: number | undefined;
}

function samplesForMs(value: number, maximum: number): number {
  if (!Number.isFinite(value) || value <= 0 || value > maximum) {
    throw new RangeError(`Capture duration must be positive and at most ${maximum} ms.`);
  }
  const samples = Math.round((value * VOICE_SAMPLE_RATE) / 1000);
  if (!Number.isSafeInteger(samples) || samples < 1) {
    throw new RangeError('Capture duration must contain at least one complete sample.');
  }
  return samples;
}

function sampleIndex(value: number): boolean {
  return Number.isSafeInteger(value) && value >= 0;
}

/**
 * Pure, bounded request segmentation. This class owns no microphone, timers,
 * recognition model, storage, network request or automatic retry. Its caller
 * supplies contiguous PCM, VAD and independently verified numeric word bounds.
 * A tentative wake only retains local memory. A flush barrier plus a verified
 * phrase and a separate request-speech proof release at most one PCM payload.
 */
export class HandsFreeCaptureSession {
  private readonly silenceSamples: number;
  private readonly preRollSamples: number;
  private readonly wakeTimeoutSamples: number;
  private readonly maxRequestSamples: number;
  private readonly buffer: Float32Array;
  private generation = 0;
  private candidateSequence = 0;
  private finalizationSequence = 0;
  private mode: 'inactive' | 'armed' | 'ready' = 'inactive';
  private identity: string | undefined;
  private nextSample = 0;
  private recognizedSample = 0;
  private retainedStart = 0;
  private retainedEnd = 0;
  private lastSpeechEnd: number | undefined;
  /** Where each long silence in the retained audio began. */
  private gaps: number[] = [];
  private candidate: Candidate | undefined;

  constructor(options: CaptureOptions = {}) {
    this.silenceSamples = samplesForMs(options.silenceMs ?? 2500, 60_000);
    this.preRollSamples = samplesForMs(options.preRollMs ?? 5000, 30_000);
    this.wakeTimeoutSamples = samplesForMs(options.wakeTimeoutMs ?? 5000, 60_000);
    this.maxRequestSamples = samplesForMs(
      options.maxRequestMs ?? HANDS_FREE_MAX_REQUEST_MS,
      HANDS_FREE_MAX_REQUEST_MS,
    );
    // Fixed allocation bounds both standby and late-alignment capture memory.
    this.buffer = new Float32Array(
      this.preRollSamples +
        this.maxRequestSamples +
        Math.max(this.silenceSamples, this.wakeTimeoutSamples),
    );
  }

  arm(identity: string, startSample = 0): number {
    if (!identity || !sampleIndex(startSample)) {
      throw new RangeError('A fixed capture identity and valid initial sample index are required.');
    }
    this.generation++;
    this.mode = 'armed';
    this.identity = identity;
    this.nextSample = startSample;
    this.clearAudio();
    return this.generation;
  }

  snapshot(): CaptureSnapshot {
    let state: CaptureSnapshot['state'];
    if (this.mode !== 'armed') state = this.mode;
    else if (!this.candidate) state = 'standby';
    else if (this.candidate.finalization) state = 'finalizing';
    else if (!this.candidate.boundary) state = 'verifying-wake';
    else if (!this.candidate.requestSpeech) state = 'waiting-speech';
    else state = this.nextSample > this.speechEnd()! ? 'pending-send' : 'recording';
    return {
      state,
      generation: this.generation,
      identity: this.identity,
      candidateId: this.candidate?.id,
      nextSample: this.nextSample,
      retainedStartSample: this.retainedStart,
      retainedSamples: this.retainedEnd - this.retainedStart,
    };
  }

  append(frame: CaptureFrame): CaptureEvent[] {
    if (frame.generation !== this.generation || this.mode !== 'armed') return [];
    if (
      frame.startSample !== this.nextSample ||
      !(frame.samples instanceof Float32Array) ||
      frame.samples.length === 0 ||
      typeof frame.speech !== 'boolean' ||
      (frame.recognizedThroughSample !== undefined &&
        !sampleIndex(frame.recognizedThroughSample)) ||
      !sampleIndex(frame.startSample + frame.samples.length) ||
      frame.samples.some((value) => !Number.isFinite(value))
    ) {
      return this.discard('invalid-audio', true);
    }
    this.nextSample += frame.samples.length;
    this.recognizedSample = Math.min(
      this.nextSample,
      frame.recognizedThroughSample ?? this.nextSample,
    );
    const candidate = this.candidate;
    const events: CaptureEvent[] = [];
    if (frame.speech) this.observeGap(frame.startSample);
    if (
      candidate?.finalization?.reason === 'silence' &&
      frame.speech &&
      candidate.endSample === undefined
    ) {
      events.push({
        type: 'resumed',
        generation: this.generation,
        candidateId: candidate.id,
        token: candidate.finalization.token,
      });
      delete candidate.finalization;
    }

    const limit = candidate
      ? candidate.boundary
        ? candidate.boundary.endSample + this.maxRequestSamples
        : candidate.retainedStartSample + this.buffer.length
      : this.nextSample;
    const keepStart = candidate
      ? frame.startSample
      : Math.max(frame.startSample, this.nextSample - this.preRollSamples);
    const keepEnd = Math.min(this.nextSample, limit);
    if (!candidate)
      this.dropBefore(Math.max(this.retainedStart, this.nextSample - this.preRollSamples));
    for (let sample = keepStart; sample < keepEnd; sample++) {
      this.buffer[sample % this.buffer.length] = frame.samples[sample - frame.startSample]!;
    }
    this.retainedEnd = Math.max(this.retainedEnd, keepEnd);
    if (frame.speech && keepEnd > keepStart) this.lastSpeechEnd = keepEnd;
    if (this.lastSpeechEnd !== undefined && this.lastSpeechEnd <= this.retainedStart) {
      this.lastSpeechEnd = undefined;
    }
    if (candidate && this.nextSample >= limit) events.push(...this.finalize('limit'));
    events.push(...this.evaluate());
    return events;
  }

  candidateWake(input: { generation: number; observedAtSample: number }): number | undefined {
    if (
      input.generation !== this.generation ||
      this.mode !== 'armed' ||
      this.candidate ||
      !sampleIndex(input.observedAtSample) ||
      input.observedAtSample < this.retainedStart ||
      input.observedAtSample > this.nextSample
    ) {
      return undefined;
    }
    this.candidate = {
      id: ++this.candidateSequence,
      observedAtSample: input.observedAtSample,
      retainedStartSample: this.retainedStart,
    };
    return this.candidate.id;
  }

  verifyWakeBoundary(input: WakeBoundary): CaptureEvent[] {
    const candidate = this.match(input.generation, input.candidateId);
    if (!candidate) return [];
    const proof = input.requestSpeech;
    if (
      !sampleIndex(input.phraseStartSample) ||
      !sampleIndex(input.phraseEndSample) ||
      input.phraseStartSample < candidate.retainedStartSample ||
      input.phraseStartSample > candidate.observedAtSample ||
      input.phraseEndSample <= input.phraseStartSample ||
      input.phraseEndSample > this.retainedEnd ||
      (candidate.boundary &&
        (candidate.boundary.startSample !== input.phraseStartSample ||
          candidate.boundary.endSample !== input.phraseEndSample)) ||
      (proof &&
        (!sampleIndex(proof.startSample) ||
          !sampleIndex(proof.endSample) ||
          proof.startSample < input.phraseEndSample ||
          proof.endSample <= proof.startSample ||
          proof.endSample > this.retainedEnd ||
          proof.endSample > input.phraseEndSample + this.maxRequestSamples))
    ) {
      return this.discard('invalid-boundary');
    }
    candidate.boundary = { startSample: input.phraseStartSample, endSample: input.phraseEndSample };
    if (proof) {
      candidate.requestSpeech = {
        startSample: Math.min(proof.startSample, candidate.requestSpeech?.startSample ?? Infinity),
        endSample: Math.max(proof.endSample, candidate.requestSpeech?.endSample ?? 0),
      };
      const requestStart = candidate.requestSpeech.startSample;
      candidate.endSample ??= this.gaps.find((startSample) => startSample > requestStart);
      if (candidate.endSample !== undefined)
        candidate.requestSpeech.endSample = Math.min(
          candidate.requestSpeech.endSample,
          candidate.endSample,
        );
    }
    this.dropBefore(input.phraseEndSample);
    const limit = input.phraseEndSample + this.maxRequestSamples;
    if (this.retainedEnd > limit) this.dropAfter(limit);
    if (candidate.endSample !== undefined)
      candidate.endSample = Math.min(candidate.endSample, limit);
    if (this.lastSpeechEnd !== undefined) this.lastSpeechEnd = Math.min(this.lastSpeechEnd, limit);
    const events = this.nextSample >= limit ? this.finalize('limit') : [];
    return [...events, ...this.evaluate()];
  }

  rejectWake(generation: number, candidateId: number): CaptureEvent[] {
    return this.match(generation, candidateId) ? this.discard('rejected-wake') : [];
  }

  /** Forget a disproved candidate but keep ordinary standby pre-roll, which may hold a real wake. */
  releaseWake(generation: number, candidateId: number): void {
    if (!this.match(generation, candidateId)) return;
    this.candidate = undefined;
    this.dropBefore(Math.max(this.retainedStart, this.nextSample - this.preRollSamples));
  }

  send(generation: number): CaptureEvent[] {
    return generation === this.generation && this.mode === 'armed' && this.candidate
      ? this.finalize('manual')
      : [];
  }

  completeFinalization(input: {
    generation: number;
    token: number;
    flushedThroughSample: number;
  }): CaptureEvent[] {
    const candidate = this.candidate;
    const finalization = candidate?.finalization;
    if (
      input.generation !== this.generation ||
      this.mode !== 'armed' ||
      !candidate ||
      !finalization ||
      input.token !== finalization.token
    ) {
      return [];
    }
    if (!sampleIndex(input.flushedThroughSample) || input.flushedThroughSample > this.nextSample) {
      return this.discard('invalid-flush');
    }
    if (input.flushedThroughSample < finalization.endSample) return [];
    if (!candidate.boundary) return this.discard('unverified-wake');
    if (!candidate.requestSpeech) return this.discard('no-request-speech');
    const endSample = this.speechEnd()!;
    // A completed barrier cannot prove a later extension. Terminate locally instead of
    // leaving a non-resumable manual/limit token permanently finalizing.
    if (endSample > input.flushedThroughSample) return this.discard('invalid-flush');
    const startSample = candidate.boundary.endSample;
    if (endSample <= Math.max(startSample, candidate.requestSpeech.startSample)) {
      return this.discard('no-request-speech');
    }
    const samples = new Float32Array(endSample - startSample);
    for (let sample = startSample; sample < endSample; sample++) {
      samples[sample - startSample] = this.buffer[sample % this.buffer.length]!;
    }
    const ready: ReadyEvent = {
      type: 'ready',
      generation: this.generation,
      candidateId: candidate.id,
      identity: this.identity!,
      pcm: signed16(samples),
      startSample,
      endSample,
      sampleRate: VOICE_SAMPLE_RATE,
      reason: finalization.reason,
    };
    samples.fill(0);
    this.clearAudio();
    this.mode = 'ready';
    return [ready];
  }

  cancel(generation: number): CaptureEvent[] {
    return generation === this.generation && this.mode !== 'inactive'
      ? this.discard('cancelled', true)
      : [];
  }

  private match(generation: number, candidateId: number): Candidate | undefined {
    return generation === this.generation &&
      this.mode === 'armed' &&
      this.candidate?.id === candidateId
      ? this.candidate
      : undefined;
  }

  private speechEnd(): number | undefined {
    if (this.candidate?.endSample !== undefined) return this.candidate.endSample;
    const proof = this.candidate?.requestSpeech;
    if (this.lastSpeechEnd === undefined || !proof) return this.lastSpeechEnd ?? proof?.endSample;
    if (this.lastSpeechEnd <= proof.startSample) return proof.endSample;
    // Recognized words can finish a fading sentence, but words the detector placed in the
    // background, such as a television, must not keep the request open.
    return Math.max(
      this.lastSpeechEnd,
      Math.min(proof.endSample, this.lastSpeechEnd + RESUME_GRACE_SAMPLES),
    );
  }

  /**
   * Speech resumed: a silence past the limit and grace ends the request that came before it. Gaps
   * are kept for all retained audio, because a wake can be recognized after they have passed.
   */
  private observeGap(resumedAt: number): void {
    const startSample = this.speechEnd();
    if (
      startSample === undefined ||
      resumedAt - startSample < this.silenceSamples + RESUME_GRACE_SAMPLES
    )
      return;
    this.gaps.push(startSample);
    if (this.candidate?.requestSpeech) this.candidate.endSample ??= startSample;
  }

  private evaluate(): CaptureEvent[] {
    const candidate = this.candidate;
    if (!candidate || candidate.finalization) return [];
    const speechEnd = this.speechEnd();
    if (
      !candidate.requestSpeech &&
      this.recognizedSample - Math.max(candidate.observedAtSample, speechEnd ?? 0) >=
        this.wakeTimeoutSamples
    ) {
      return this.discard('wake-timeout');
    }
    return candidate.requestSpeech &&
      speechEnd !== undefined &&
      this.nextSample - speechEnd >= this.silenceSamples
      ? this.finalize('silence')
      : [];
  }

  private finalize(reason: FinalizeReason): CaptureEvent[] {
    const candidate = this.candidate!;
    if (candidate.finalization) {
      // Once the bound is reached, later speech cannot resume an unbounded clip.
      if (reason === 'limit') candidate.finalization.reason = 'limit';
      return [];
    }
    candidate.finalization = {
      type: 'finalize',
      generation: this.generation,
      candidateId: candidate.id,
      token: ++this.finalizationSequence,
      reason,
      endSample: this.nextSample,
    };
    // Give the consumer a value snapshot, not the internal mutable barrier.
    return [{ ...candidate.finalization }];
  }

  private discard(reason: DiscardReason, terminate = false): CaptureEvent[] {
    const generation = this.generation;
    this.clearAudio();
    if (terminate) {
      this.generation++;
      this.mode = 'inactive';
      this.identity = undefined;
    }
    return [{ type: 'discarded', generation, reason }];
  }

  private clearAudio(): void {
    this.buffer.fill(0);
    this.retainedStart = this.nextSample;
    this.retainedEnd = this.nextSample;
    this.lastSpeechEnd = undefined;
    this.gaps = [];
    this.candidate = undefined;
  }

  private dropBefore(boundary: number): void {
    this.gaps = this.gaps.filter((startSample) => startSample > boundary);
    for (let sample = this.retainedStart; sample < Math.min(boundary, this.retainedEnd); sample++) {
      this.buffer[sample % this.buffer.length] = 0;
    }
    this.retainedStart = boundary;
  }

  private dropAfter(boundary: number): void {
    for (let sample = boundary; sample < this.retainedEnd; sample++) {
      this.buffer[sample % this.buffer.length] = 0;
    }
    this.retainedEnd = boundary;
  }
}
