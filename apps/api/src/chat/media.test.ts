import { describe, it, expect } from 'vitest';
import { ChatError } from './errors.js';
import { normalizeChatMediaType, validateCanonicalChatWav } from './media.js';
import { voiceProbeSample } from './voice-sample.js';

/** Canonical 16 kHz mono PCM16 WAV: the included sample's header and `dataBytes` of silence. */
function canonicalWav(dataBytes: number): Buffer {
  const wav = Buffer.alloc(44 + dataBytes);
  voiceProbeSample().copy(wav, 0, 0, 44);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.writeUInt32LE(dataBytes, 40);
  return wav;
}
function refusal(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}
describe('canonical voice WAV boundary', () => {
  it('accepts included PCM16 speech and rejects malformed rate, lengths, alignment and excess duration', () => {
    const good = voiceProbeSample();
    expect(validateCanonicalChatWav(good).durationSeconds).toBeGreaterThan(1);
    for (const mutate of [
      (b: Buffer) => b.writeUInt32LE(48000, 24),
      (b: Buffer) => b.writeUInt16LE(2, 22),
      (b: Buffer) => b.writeUInt32LE(1, 40),
      (b: Buffer) => b.writeUInt32LE(1, 4),
      (b: Buffer) => b.writeUInt16LE(3, 20),
    ]) {
      const bad = Buffer.from(good);
      mutate(bad);
      expect(() => validateCanonicalChatWav(bad)).toThrow();
    }
    expect(() => validateCanonicalChatWav(good.subarray(0, 43))).toThrow();
    const long = Buffer.alloc(44 + 32000 * 121);
    good.copy(long, 0, 0, 44);
    long.writeUInt32LE(long.length - 8, 4);
    long.writeUInt32LE(long.length - 44, 40);
    expect(() => validateCanonicalChatWav(long)).toThrow('120 seconds');
  });

  it('accepts exactly 120 seconds and one aligned sample, and refuses one more sample as too long', () => {
    expect(validateCanonicalChatWav(canonicalWav(32000 * 120)).durationSeconds).toBe(120);
    expect(validateCanonicalChatWav(canonicalWav(2)).durationSeconds).toBe(2 / 32000);
    const tooLong = refusal(() => validateCanonicalChatWav(canonicalWav(32000 * 120 + 2)));
    expect(tooLong).toBeInstanceOf(ChatError);
    expect(tooLong).toMatchObject({ code: 'CHAT_AUDIO_TOO_LONG', status: 413 });
  });

  it('refuses empty, misaligned, truncated, padded and self-consistent non-canonical PCM as invalid', () => {
    const good = voiceProbeSample();
    const edited = (edit: (wav: Buffer) => void) => {
      const wav = Buffer.from(good);
      edit(wav);
      return wav;
    };
    const padded = Buffer.concat([good, Buffer.alloc(2)]);
    padded.writeUInt32LE(padded.length - 8, 4);
    const cases: Record<string, Uint8Array> = {
      'no samples': canonicalWav(0),
      'odd payload': canonicalWav(3),
      'declared past the end': edited((wav) => wav.writeUInt32LE(wav.readUInt32LE(40) + 2, 40)),
      'bytes after the declared payload': padded,
      'big-endian container': edited((wav) => wav.write('RIFX', 0, 'ascii')),
      'not a WAVE form': edited((wav) => wav.write('AVI ', 8, 'ascii')),
      'extended format chunk': edited((wav) => wav.writeUInt32LE(18, 16)),
      'another chunk before the payload': edited((wav) => wav.write('LIST', 36, 'ascii')),
      'inconsistent byte rate': edited((wav) => wav.writeUInt32LE(16000, 28)),
      'inconsistent block alignment': edited((wav) => wav.writeUInt16LE(4, 32)),
      '8-bit samples': edited((wav) => wav.writeUInt16LE(8, 34)),
      'consistent 22.05 kHz mono': edited((wav) => {
        wav.writeUInt32LE(22050, 24);
        wav.writeUInt32LE(44100, 28);
      }),
      'consistent 16 kHz stereo': edited((wav) => {
        wav.writeUInt16LE(2, 22);
        wav.writeUInt32LE(64000, 28);
        wav.writeUInt16LE(4, 32);
      }),
    };
    for (const [label, bytes] of Object.entries(cases)) {
      const error = refusal(() => validateCanonicalChatWav(bytes));
      expect(error, label).toBeInstanceOf(ChatError);
      expect(error, label).toMatchObject({ code: 'CHAT_AUDIO_INVALID_WAV', status: 400 });
    }
  });

  it('validates exactly the bytes of a view into a larger buffer', () => {
    const good = voiceProbeSample();
    const backing = Buffer.alloc(good.length + 16, 0xff);
    good.copy(backing, 8);
    const view = new Uint8Array(backing.buffer, backing.byteOffset + 8, good.length);
    expect(validateCanonicalChatWav(view)).toEqual(validateCanonicalChatWav(good));
    const shifted = new Uint8Array(backing.buffer, backing.byteOffset + 7, good.length);
    expect(refusal(() => validateCanonicalChatWav(shifted))).toMatchObject({
      code: 'CHAT_AUDIO_INVALID_WAV',
    });
  });

  it('normalizes the WAV aliases dictation admits and refuses unknown types or parameters', () => {
    for (const header of [
      'audio/wav',
      'AUDIO/X-WAV',
      'audio/wav; codecs=pcm',
      'audio/x-wav;codecs="pcm"',
    ])
      expect(normalizeChatMediaType(header)).toBe('audio/wav');
    // A supported non-WAV container keeps its type, so the dictation route can refuse it.
    expect(normalizeChatMediaType('audio/mpeg')).toBe('audio/mpeg');
    for (const header of [
      undefined,
      '',
      'text/plain',
      'audio/wav; codecs=pcm; rate=16000',
      'audio/wav; codecs=speex',
      'audio/wav; charset=utf-8',
    ])
      expect(
        refusal(() => normalizeChatMediaType(header)),
        String(header),
      ).toMatchObject({
        code: 'CHAT_MEDIA_UNSUPPORTED',
        status: 415,
      });
  });
});
