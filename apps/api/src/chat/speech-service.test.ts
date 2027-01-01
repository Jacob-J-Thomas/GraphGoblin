import { describe, expect, it, vi } from 'vitest';
import { SpeechError, type SpeechEngine } from '@graphgoblin/infrastructure/process';
import type { ChatError } from './errors.js';
import { SpeechService } from './speech-service.js';

const wav = Buffer.from('RIFF');
const signal = () => new AbortController().signal;
function fixture(synthesize: SpeechEngine['synthesize'] = () => Promise.resolve(wav)) {
  const engine = { available: vi.fn(() => Promise.resolve(true)), synthesize: vi.fn(synthesize) };
  return { engine, service: new SpeechService(engine) };
}
/** An engine that speaks until it is released or cancelled. */
function held() {
  const releases: (() => void)[] = [];
  const f = fixture(
    (_text, abort) =>
      new Promise((resolve, reject) => {
        releases.push(() => resolve(wav));
        abort.addEventListener('abort', () => reject(new SpeechError('SPEECH_CANCELLED')));
      }),
  );
  return { ...f, releases };
}
const code = (code: string, status: number) =>
  expect.objectContaining({ name: 'ChatError', code, status }) as Error;

describe('SpeechService', () => {
  it('speaks the words of a reply without its Markdown', async () => {
    const f = fixture();
    await expect(f.service.speak('device:a', '**Three** teaspoons', signal())).resolves.toBe(wav);
    expect(f.engine.synthesize.mock.calls[0]![0]).toBe('Three teaspoons.');
  });

  it('does not start the engine for a reply without words', async () => {
    const f = fixture();
    await expect(f.service.speak('device:a', '---', signal())).rejects.toEqual(
      code('SPEECH_EMPTY', 409),
    );
    expect(f.engine.synthesize).not.toHaveBeenCalled();
  });

  it.each([
    [new SpeechError('SPEECH_UNAVAILABLE'), 'SPEECH_UNAVAILABLE', 409],
    [new SpeechError('SPEECH_CANCELLED'), 'SPEECH_CANCELLED', 499],
    [new SpeechError('SPEECH_FAILED'), 'SPEECH_FAILED', 502],
    [new Error('/private/path'), 'SPEECH_FAILED', 502],
  ])('reports %s as a bounded problem', async (error, expected, status) => {
    const f = fixture(() => Promise.reject(error));
    const failure = await f.service.speak('device:a', 'Hi', signal()).catch((e: unknown) => e);
    expect(failure).toEqual(code(expected, status));
    expect((failure as ChatError).message).not.toContain('/private');
    // The next reply is not blocked by this one.
    await expect(f.service.speak('device:a', 'Hi', signal())).rejects.toEqual(
      code(expected, status),
    );
  });

  it('speaks one reply at a time for a device and a few for the whole gateway', async () => {
    const f = held();
    const first = f.service.speak('device:0', 'Hi', signal());
    await expect(f.service.speak('device:0', 'Hi', signal())).rejects.toEqual(
      code('SPEECH_BUSY', 429),
    );
    const others = [1, 2, 3].map((i) => f.service.speak(`device:${i}`, 'Hi', signal()));
    await expect(f.service.speak('device:4', 'Hi', signal())).rejects.toEqual(
      code('SPEECH_BUSY', 429),
    );
    f.releases.forEach((release) => release());
    await Promise.all([first, ...others]);
    const again = f.service.speak('device:0', 'Hi', signal());
    f.releases.at(-1)!();
    await again;
  });

  it('stops speaking when the gateway closes', async () => {
    const f = held();
    const speaking = expect(f.service.speak('device:a', 'Hi', signal())).rejects.toEqual(
      code('SPEECH_CANCELLED', 499),
    );
    f.service.stop();
    await speaking;
    await f.service.close();
  });
});
