import { describe, expect, it } from 'vitest';
import { RequestEndpoint } from './request-endpoint.js';

const SILENCE = 250;
/** Synthetic levels in 10 ms frames; positions below are in frames. */
function fixture(lead = 400, room = -50) {
  const endpoint = new RequestEndpoint();
  let frames = 0;
  const hear = (count: number, db: number, voice = true) => {
    for (let i = 0; i < count; i++) endpoint.observe(voice, 10 ** (db / 10));
    frames += count;
  };
  const heard = (silence = SILENCE) => {
    const request = endpoint.request(silence);
    return (
      request && {
        start: request.startSample / 160,
        end: request.endSample / 160,
        ended: request.ended,
      }
    );
  };
  hear(lead, room, false);
  /** The wake phrase, 0.7 seconds at -20 dB. */
  const phrase = () => {
    hear(70, -20);
    endpoint.follow(frames * 160);
  };
  return { endpoint, hear, heard, phrase, at: () => frames };
}

describe('RequestEndpoint', () => {
  it('reports nothing before a phrase and nothing for a phrase alone', () => {
    const f = fixture();
    f.hear(300, -10);
    expect(f.heard()).toBeUndefined();
    f.phrase();
    f.hear(500, -50);
    expect(f.heard()).toBeUndefined();
  });

  it('ends a request after the silence interval, just past its last word', () => {
    const f = fixture();
    f.phrase();
    const start = f.at();
    f.hear(200, -22);
    f.hear(100, -50);
    expect(f.heard()).toEqual({ start, end: start + 220, ended: false });
    f.hear(200, -50);
    expect(f.heard()).toMatchObject({ start, end: start + 220, ended: true });
  });

  it('uses the silence interval of the capture that asks', () => {
    for (const [silence, ended] of [
      [250, false],
      [100, true],
    ] as const) {
      const f = fixture();
      f.phrase();
      f.hear(200, -22);
      f.hear(120, -50);
      expect(f.heard(silence)).toMatchObject({ ended });
    }
  });

  it('keeps a pause within a request', () => {
    const f = fixture();
    f.phrase();
    const start = f.at();
    f.hear(100, -22);
    f.hear(190, -50);
    f.hear(100, -22);
    expect(f.heard()).toMatchObject({ start, ended: false });
    f.hear(260, -50);
    expect(f.heard()).toMatchObject({ start, end: start + 410, ended: true });
  });

  it.each([
    [30, 10],
    [30, 20],
    [30, 40],
    [60, 30],
    [150, 20],
    [150, 40],
    [190, 20],
  ])('keeps short last words after a pause of %i frames: %i frames', (pause, words) => {
    const f = fixture();
    f.phrase();
    const start = f.at();
    f.hear(100, -22);
    f.hear(pause, -50);
    f.hear(words, -22);
    f.hear(SILENCE, -50);
    expect(f.heard()).toEqual({ start, end: start + 100 + pause + words + 20, ended: true });
  });

  it('ends a little before the whole interval, and adds nothing said later', () => {
    const f = fixture();
    f.phrase();
    const start = f.at();
    f.hear(100, -22);
    f.hear(200, -50);
    expect(f.heard()).toMatchObject({ ended: false });
    f.hear(1, -50);
    f.hear(100, -22);
    expect(f.heard()).toEqual({ start, end: start + 120, ended: true });
  });

  it('ends while a television reaches the level of the talker in short bursts', () => {
    const f = fixture(400, -32);
    f.phrase();
    const start = f.at();
    f.hear(200, -22);
    for (let i = 0; i < 6; i++) {
      f.hear(42, -32);
      f.hear(8, -22);
    }
    const request = f.heard()!;
    expect(request.ended).toBe(true);
    expect(request.end).toBeLessThanOrEqual(start + 230);
  });

  it('stays open while another voice is as loud and as steady as the talker', () => {
    const f = fixture();
    f.phrase();
    f.hear(200, -22);
    f.hear(1000, -24);
    expect(f.heard()).toMatchObject({ ended: false });
  });

  it('does not take a quieter voice after the phrase for a request', () => {
    const f = fixture(400, -30);
    f.phrase();
    f.hear(500, -30);
    expect(f.heard()).toBeUndefined();
  });

  it('hears a question asked well below the phrase only in a quiet room', () => {
    for (const [room, asked] of [
      [-60, true],
      [-40, false],
    ] as const) {
      const f = fixture(400, room);
      f.phrase();
      f.hear(200, -33);
      expect(f.heard() !== undefined).toBe(asked);
    }
  });

  it('hears a question up to 9 dB below the phrase over ordinary room sound', () => {
    for (const [level, asked] of [
      [-28.5, true],
      [-29.5, false],
    ] as const) {
      const f = fixture(400, -40);
      f.phrase();
      f.hear(200, level);
      expect(f.heard() !== undefined).toBe(asked);
    }
  });

  it('does not call the room quiet before it has heard three seconds of it', () => {
    const f = fixture(289, -60);
    f.phrase();
    f.hear(200, -33);
    expect(f.heard()).toBeUndefined();
  });

  it('ignores clicks, and loud sound that is not a voice', () => {
    const f = fixture();
    f.phrase();
    for (let i = 0; i < 20; i++) {
      f.hear(8, -10);
      f.hear(40, -50, false);
    }
    f.hear(300, -10, false);
    expect(f.heard()).toBeUndefined();
  });

  it('judges a request whose phrase is only recognized after both were said', () => {
    const f = fixture();
    f.hear(70, -20);
    const start = f.at();
    f.hear(200, -22);
    f.hear(260, -50);
    f.hear(300, -18); // Somebody else, later.
    f.endpoint.follow(start * 160);
    expect(f.heard()).toEqual({ start, end: start + 220, ended: true });
  });

  it('follows a phrase said as listening starts', () => {
    const f = fixture(0);
    f.hear(10, -20);
    f.endpoint.follow(f.at() * 160);
    const start = f.at();
    f.hear(100, -22);
    expect(f.heard()).toMatchObject({ start, ended: false });
  });

  it('reports nothing for a phrase with no retained audio', () => {
    const f = fixture(0);
    f.endpoint.follow(0);
    f.hear(100, -22);
    expect(f.heard()).toBeUndefined();
  });

  it('forgets the phrase but knows the room until it is reset', () => {
    for (const reset of [false, true]) {
      const f = fixture(400, -60);
      f.phrase();
      f.hear(100, -22);
      f.endpoint.unfollow();
      expect(f.heard()).toBeUndefined();
      f.hear(1_000, -60, false);
      if (reset) f.endpoint.reset(f.at() * 160);
      f.hear(100, -60, false);
      f.phrase();
      // Soft speech counts only while the room is known to be quiet.
      f.hear(200, -33);
      expect(f.heard() === undefined).toBe(reset);
    }
  });

  it('keeps judging across its bounded history', () => {
    const f = fixture(8_900);
    f.phrase();
    const start = f.at();
    f.hear(300, -22);
    f.hear(260, -50);
    expect(f.heard()).toMatchObject({ start, end: start + 320, ended: true });
  });
});
