import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { HANDS_FREE_WORKLET_SOURCE } from './pcm-worklet.js';

type Message = {
  type: string;
  samples?: ArrayBuffer;
  sequence: number;
  frames?: number;
  marker?: number;
};
function fixture(rate = 16_000) {
  const messages: Message[] = [];
  let Processor!: new () => {
    process(inputs: Float32Array[][]): boolean;
    port: { onmessage: (event: { data: unknown }) => void };
  };
  class Base {
    port = {
      onmessage: (_event: { data: unknown }) => undefined,
      postMessage: (message: Message) => messages.push(message),
    };
  }
  runInNewContext(HANDS_FREE_WORKLET_SOURCE, {
    AudioWorkletProcessor: Base,
    registerProcessor: (_name: string, type: typeof Processor) => {
      Processor = type;
    },
    sampleRate: rate,
    Float32Array,
    Math,
    Number,
  });
  const processor = new Processor();
  const feed = (samples: Float32Array, channels = [samples]) => processor.process([channels]);
  const flush = (marker = 1) => processor.port.onmessage({ data: { type: 'flush', marker } });
  const pcm = () =>
    new Float32Array(
      messages.filter((m) => m.type === 'chunk').flatMap((m) => [...new Float32Array(m.samples!)]),
    );
  return { processor, messages, feed, flush, pcm };
}

describe('continuing hands-free PCM worklet', () => {
  it('flushes final partial frames before a sequence-checked marker and continues the same stream', () => {
    const f = fixture();
    f.feed(new Float32Array([0.25, -0.5, 0.75]));
    f.flush(7);
    expect(f.messages).toEqual([
      expect.objectContaining({ type: 'chunk', sequence: 1 }),
      { type: 'flushed', sequence: 1, frames: 3, marker: 7 },
    ]);
    f.processor.port.onmessage({ data: { type: 'ack', sequence: 1 } });
    f.feed(new Float32Array([-0.25]));
    f.flush(8);
    expect([...f.pcm()]).toEqual([0.25, -0.5, 0.75, -0.25]);
    expect(f.messages.at(-1)).toEqual({ type: 'flushed', sequence: 2, frames: 4, marker: 8 });
  });

  it('returns false after stop so the retained context can collect the processor', () => {
    const f = fixture();
    f.processor.port.onmessage({ data: { type: 'stop' } });
    expect(f.feed(new Float32Array(128))).toBe(false);
    expect(f.messages).toEqual([]);
  });

  it.each([4000, 192000, NaN])(
    'returns false when unsupported source rate %s terminates the processor',
    (rate) => {
      const f = fixture(rate);
      expect(f.feed(new Float32Array(128))).toBe(false);
      expect(f.messages).toEqual([expect.objectContaining({ type: 'error' })]);
    },
  );

  it('downmixes channels without changing canonical frame counts', () => {
    const f = fixture();
    f.feed(new Float32Array(2), [new Float32Array([0.5, -0.5]), new Float32Array([0, 0.5])]);
    f.flush();
    expect([...f.pcm()]).toEqual([0.25, 0]);
  });

  it.each([8_000, 44_100, 48_000, 96_000])(
    'resamples the actual %i-Hz source to exactly 16k mono',
    (rate) => {
      const f = fixture(rate);
      for (let i = 0; i < rate / 10; i += 128) {
        const count = Math.min(128, rate / 10 - i);
        f.feed(
          Float32Array.from(
            { length: count },
            (_, j) => Math.sin((2 * Math.PI * 440 * (i + j)) / rate) * 0.5,
          ),
        );
      }
      f.flush();
      const pcm = f.pcm();
      expect(pcm).toHaveLength(1600);
      let error = 0;
      for (let i = 80; i < pcm.length - 80; i++)
        error += (pcm[i]! - Math.sin((2 * Math.PI * 440 * i) / 16000) * 0.5) ** 2;
      expect(Math.sqrt(error / (pcm.length - 160))).toBeLessThan(0.015);
    },
  );

  it('attenuates source frequencies above the canonical Nyquist limit', () => {
    const f = fixture(48_000);
    for (let i = 0; i < 4800; i += 128)
      f.feed(
        Float32Array.from({ length: Math.min(128, 4800 - i) }, (_, j) =>
          Math.sin((2 * Math.PI * 12_000 * (i + j)) / 48000),
        ),
      );
    f.flush();
    const middle = f.pcm().slice(80, -80);
    expect(
      Math.sqrt(middle.reduce((sum, value) => sum + value * value, 0) / middle.length),
    ).toBeLessThan(0.03);
  });

  it('fails closed on invalid source samples and never emits later audio', () => {
    const f = fixture();
    expect(f.feed(new Float32Array([NaN]))).toBe(false);
    f.feed(new Float32Array([0.5]));
    f.flush();
    expect(f.messages).toEqual([expect.objectContaining({ type: 'error' })]);
  });

  it('bounds unacknowledged transfer queues and stops on overload', () => {
    const f = fixture();
    for (let i = 0; i < 40; i++) f.feed(new Float32Array(1600));
    expect(f.messages.filter((m) => m.type === 'chunk')).toHaveLength(32);
    expect(f.messages.at(-1)?.type).toBe('error');
  });
});
