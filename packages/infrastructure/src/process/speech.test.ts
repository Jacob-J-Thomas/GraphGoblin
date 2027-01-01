import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScriptRunRequest, ScriptRunResult } from '@graphgoblin/engine';
import { ProcessScripts } from './scripts.js';
import { MacSpeechEngine, SpeechError } from './speech.js';

const completed: ScriptRunResult = {
  state: 'completed',
  exitCode: 0,
  stdout: '',
  stderr: '',
  stdoutBytes: 0,
  stderrBytes: 0,
  timedOut: false,
  stdoutOverflow: false,
  stderrOverflow: false,
};
/** As macOS writes it: the sound follows a padding chunk. */
function speechWav(sound: number): Buffer {
  const chunk = (id: string, bytes: number) => {
    const header = Buffer.from(`${id}\0\0\0\0`);
    header.writeUInt32LE(bytes, 4);
    return Buffer.concat([header, Buffer.alloc(bytes + (bytes % 2), 1)]);
  };
  return Buffer.concat([
    Buffer.from('RIFF\0\0\0\0WAVE'),
    chunk('fmt ', 16),
    chunk('FLLR', 4_043),
    chunk('data', sound),
  ]);
}
const wav = speechWav(64);
const signal = () => new AbortController().signal;
let root: string;
let directory: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'gg-speech-'));
  directory = join(root, 'speech');
});
afterEach(() => rm(root, { recursive: true, force: true }));

function fixture(write: (path: string, request: ScriptRunRequest) => unknown, result = completed) {
  const run = vi.fn(async (request: ScriptRunRequest) => {
    await write(request.args[3]!, request);
    return result;
  });
  const engine = new MacSpeechEngine({ run }, directory, {
    platform: 'darwin',
    executable: process.execPath,
  });
  return { engine, run };
}
const code = (code: string) => expect.objectContaining({ name: 'SpeechError', code }) as Error;

describe('macOS speech', () => {
  it('returns the spoken text as WAV and leaves no file', async () => {
    const f = fixture((path) => writeFile(path, wav));
    await expect(f.engine.synthesize('Three teaspoons.', signal())).resolves.toEqual(wav);
    const request = f.run.mock.calls[0]![0];
    expect(request).toMatchObject({
      command: process.execPath,
      stdin: 'Three teaspoons.',
      inheritEnv: false,
      cwd: directory,
    });
    expect(request.args).toEqual([
      '-f',
      '-',
      '-o',
      expect.stringMatching(/\.wav$/),
      '--file-format=WAVE',
      '--data-format=LEI16@22050',
    ]);
    expect(request.env).toEqual({ HOME: expect.any(String) as string, LC_ALL: 'en_US.UTF-8' });
    expect(await readdir(directory)).toEqual([]);
  });

  it('removes what an interrupted gateway left', async () => {
    const f = fixture((path) => writeFile(path, wav));
    await f.engine.sweep();
    await mkdir(directory);
    await writeFile(join(directory, 'old.wav'), wav);
    await f.engine.sweep();
    await expect(readdir(directory)).rejects.toThrow('ENOENT');
    await f.engine.synthesize('One.', signal());
    expect(await readdir(directory)).toEqual([]);
  });

  it.each([
    ['no file', () => undefined, completed],
    ['silence', (path: string) => writeFile(path, speechWav(0)), completed],
    ['a header alone', (path: string) => writeFile(path, wav.subarray(0, 44)), completed],
    ['something else', (path: string) => writeFile(path, Buffer.alloc(100)), completed],
    ['a link', (path: string) => symlink(process.execPath, path), completed],
    ['a failed exit', (path: string) => writeFile(path, wav), { ...completed, exitCode: 1 }],
    ['a timeout', (path: string) => writeFile(path, wav), { ...completed, timedOut: true }],
    [
      'an unknown outcome',
      (path: string) => writeFile(path, wav),
      { ...completed, state: 'outcome-uncertain' as const },
    ],
    [
      'a broken runner',
      () => {
        throw new Error('private path');
      },
      completed,
    ],
  ])('reports %s as one bounded failure and leaves no file', async (_name, write, result) => {
    const f = fixture(write, result);
    await expect(f.engine.synthesize('Text.', signal())).rejects.toEqual(code('SPEECH_FAILED'));
    expect(await readdir(directory)).toEqual([]);
  });

  it('does not start when already cancelled and discards speech cancelled meanwhile', async () => {
    const early = fixture(() => undefined);
    await expect(early.engine.synthesize('Text.', AbortSignal.abort())).rejects.toEqual(
      code('SPEECH_CANCELLED'),
    );
    expect(early.run).not.toHaveBeenCalled();
    const controller = new AbortController();
    const late = fixture(async (path) => {
      await writeFile(path, wav);
      controller.abort();
    });
    await expect(late.engine.synthesize('Text.', controller.signal)).rejects.toEqual(
      code('SPEECH_CANCELLED'),
    );
    expect(await readdir(directory)).toEqual([]);
  });

  it.each([
    { platform: 'linux' as const, executable: process.execPath },
    { platform: 'darwin' as const, executable: '/nonexistent/say' },
  ])('is unavailable on other systems or without the engine: %j', async (options) => {
    const run = vi.fn();
    const engine = new MacSpeechEngine({ run }, directory, options);
    await expect(engine.available()).resolves.toBe(false);
    await expect(engine.synthesize('Text.', signal())).rejects.toBeInstanceOf(SpeechError);
    expect(run).not.toHaveBeenCalled();
  });

  // Runs on the macOS CI job; the installed engine is the only evidence of its real behaviour.
  it.runIf(process.platform === 'darwin')(
    'speaks with the engine that ships with macOS',
    async () => {
      const engine = new MacSpeechEngine(new ProcessScripts(), directory);
      await expect(engine.available()).resolves.toBe(true);
      const speech = await engine.synthesize('It’s three teaspoons at the café.', signal());
      // At least half a second of 22 050 Hz mono PCM16.
      expect(speech.length).toBeGreaterThan(22_050);
      expect(speech.toString('latin1', 0, 4)).toBe('RIFF');
      expect(await readdir(directory)).toEqual([]);
    },
    60_000,
  );
});
