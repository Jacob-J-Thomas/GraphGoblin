import { constants } from 'node:fs';
import { access, lstat, mkdir, open, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { ScriptPort } from '@graphgoblin/engine';

export type SpeechErrorCode = 'SPEECH_UNAVAILABLE' | 'SPEECH_CANCELLED' | 'SPEECH_FAILED';
/** Carries a fixed code only: never the text, a path or the engine's own output. */
export class SpeechError extends Error {
  constructor(readonly code: SpeechErrorCode) {
    super(code);
    this.name = 'SpeechError';
  }
}

/** Turns already plain text into one complete WAV. It keeps neither. */
export interface SpeechEngine {
  available(): Promise<boolean>;
  synthesize(text: string, signal: AbortSignal): Promise<Buffer>;
}

const SAY = '/usr/bin/say';
const SYNTHESIS_TIMEOUT_MS = 60_000;
/** About twelve minutes at this format, well past the longest text that is ever spoken. */
const MAX_WAV_BYTES = 32 * 1024 * 1024;

/**
 * The speech that ships with macOS, in the voice its owner chose in System Settings. It runs on the
 * gateway, needs no download or account and sends nothing anywhere. Other systems have no engine
 * every user already has, so there it reports unavailable.
 */
export class MacSpeechEngine implements SpeechEngine {
  constructor(
    private readonly scripts: ScriptPort,
    /** Private directory for the one file the engine writes; see `sweep`. */
    private readonly directory: string,
    private readonly options: { platform?: NodeJS.Platform; executable?: string } = {},
  ) {}

  /** Removes what a gateway that stopped mid-reply left. Call before the first reply. */
  async sweep(): Promise<void> {
    await rm(this.directory, { recursive: true, force: true });
  }

  async available(): Promise<boolean> {
    if ((this.options.platform ?? process.platform) !== 'darwin') return false;
    return access(this.options.executable ?? SAY, constants.X_OK).then(
      () => true,
      () => false,
    );
  }

  async synthesize(text: string, signal: AbortSignal): Promise<Buffer> {
    if (!(await this.available())) throw new SpeechError('SPEECH_UNAVAILABLE');
    if (signal.aborted) throw new SpeechError('SPEECH_CANCELLED');
    const path = join(this.directory, `${randomUUID()}.wav`);
    try {
      await mkdir(this.directory, { recursive: true, mode: 0o700 });
      const result = await this.scripts.run({
        command: this.options.executable ?? SAY,
        // The text goes through stdin, so it is never an argument other processes can read.
        args: ['-f', '-', '-o', path, '--file-format=WAVE', '--data-format=LEI16@22050'],
        cwd: this.directory,
        // The chosen voice is a preference of the account that runs the gateway.
        // Without a UTF-8 locale it could misread anything but plain English letters.
        env: { HOME: homedir(), LC_ALL: 'en_US.UTF-8' },
        inheritEnv: false,
        stdin: text,
        timeoutMs: SYNTHESIS_TIMEOUT_MS,
        maxStdoutBytes: 4096,
        maxStderrBytes: 4096,
        signal,
      });
      if (signal.aborted) throw new SpeechError('SPEECH_CANCELLED');
      if (result.state !== 'completed' || result.exitCode !== 0 || result.timedOut)
        throw new SpeechError('SPEECH_FAILED');
      return await readWav(path);
    } catch (error) {
      if (error instanceof SpeechError) throw error;
      throw new SpeechError('SPEECH_FAILED');
    } finally {
      await rm(path, { force: true, maxRetries: 4 }).catch(() => undefined);
    }
  }
}

async function readWav(path: string): Promise<Buffer> {
  const entry = await lstat(path);
  if (!entry.isFile() || entry.size > MAX_WAV_BYTES) throw new SpeechError('SPEECH_FAILED');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const wav = await handle.readFile();
    if (!hasSound(wav)) throw new SpeechError('SPEECH_FAILED');
    return wav;
  } finally {
    await handle.close();
  }
}

/** macOS pads the header, so only the data chunk tells speech from an accepted but silent text. */
function hasSound(wav: Buffer): boolean {
  if (wav.toString('latin1', 0, 4) !== 'RIFF' || wav.toString('latin1', 8, 12) !== 'WAVE')
    return false;
  for (let at = 12; at + 8 < wav.length;) {
    const size = wav.readUInt32LE(at + 4);
    if (wav.toString('latin1', at, at + 4) === 'data') return size > 0;
    at += 8 + size + (size % 2);
  }
  return false;
}
