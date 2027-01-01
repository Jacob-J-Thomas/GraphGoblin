import { speechText } from '@graphgoblin/domain';
import {
  SpeechError,
  type SpeechEngine,
  type SpeechErrorCode,
} from '@graphgoblin/infrastructure/process';
import { ChatError } from './errors.js';

/** Replies spoken at once for all devices of this gateway; each device waits for its own. */
const MAX_ACTIVE = 4;

const problems: Record<SpeechErrorCode, readonly [status: number, message: string]> = {
  SPEECH_UNAVAILABLE: [
    409,
    'This gateway has no speech engine. Spoken replies need a gateway that runs on a Mac.',
  ],
  SPEECH_CANCELLED: [499, 'Speaking this reply was cancelled.'],
  SPEECH_FAILED: [502, 'This reply could not be spoken. Its text is unaffected.'],
};

/**
 * Speaks a finished reply (#681). The text is the record: the audio is made on request, returned
 * once and kept nowhere, and a failure changes nothing about the turn.
 */
export class SpeechService {
  private readonly active = new Set<string>();
  private readonly jobs = new Set<Promise<unknown>>();
  private readonly stopping = new AbortController();

  constructor(private readonly engine: SpeechEngine) {}

  /** `audience` is the owner and device that asked; each can have one reply spoken at a time. */
  async speak(audience: string, reply: string, signal: AbortSignal): Promise<Buffer> {
    if (this.active.has(audience) || this.active.size >= MAX_ACTIVE)
      throw new ChatError('SPEECH_BUSY', 429, 'Another reply is being spoken. Try again shortly.');
    const text = speechText(reply);
    if (!text) throw new ChatError('SPEECH_EMPTY', 409, 'This reply has nothing to read aloud.');
    this.active.add(audience);
    const job = this.engine.synthesize(text, AbortSignal.any([signal, this.stopping.signal]));
    this.jobs.add(job);
    try {
      return await job;
    } catch (error) {
      const code = error instanceof SpeechError ? error.code : 'SPEECH_FAILED';
      throw new ChatError(code, ...problems[code]);
    } finally {
      this.active.delete(audience);
      this.jobs.delete(job);
    }
  }

  /** Shutdown waits for open requests, so speech ends first. */
  stop(): void {
    this.stopping.abort();
  }
  async close(): Promise<void> {
    this.stop();
    await Promise.allSettled([...this.jobs]);
  }
}
