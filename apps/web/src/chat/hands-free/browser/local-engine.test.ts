import { describe, expect, it } from 'vitest';
import { verifiedWake, type RecognizedWord } from './local-engine.js';

const word = (word: string, start: number, end: number): RecognizedWord => ({ word, start, end });
const wake = [word('hey', 0.1, 0.3), word('goblin', 0.3, 0.9)];
const full = [
  word('the', 0.1, 0.3),
  word('goblin', 0.3, 0.9),
  word('turn', 0.9, 1.1),
  word('lights', 1.2, 1.5),
];

describe('conjunctive final local wake alignment', () => {
  it('requires a constrained final phrase, aligned full Goblin and a separate later request word', () => {
    expect(verifiedWake(wake, full, 1600, 32000)).toEqual({
      phraseStartSample: 3200,
      phraseEndSample: 16000,
      requestSpeech: { startSample: 16000, endSample: 25600 },
    });
  });
  it('never accepts constrained partials alone or a wake-only final', () => {
    expect(verifiedWake([], full, 0, 32000)).toBeUndefined();
    expect(verifiedWake(wake, full.slice(0, 2), 0, 32000)).toEqual({
      phraseStartSample: 1600,
      phraseEndSample: 14400,
    });
  });
  it.each(['global', 'googling', 'gobbling'])(
    'vetoes full-vocabulary %s despite a constrained Goblin',
    (near) => {
      expect(
        verifiedWake(wake, [full[0]!, word(near, 0.3, 0.9), ...full.slice(2)], 0, 32000),
      ).toBeUndefined();
    },
  );
  it('vetoes unknown or nonadjacent constrained words and unrelated later Goblin', () => {
    expect(
      verifiedWake([word('[unk]', 0.1, 0.3), ...wake.slice(1)], full, 0, 32000),
    ).toBeUndefined();
    expect(
      verifiedWake([wake[0]!, word('[unk]', 0.3, 0.4), wake[1]!], full, 0, 32000),
    ).toBeUndefined();
    expect(
      verifiedWake(wake, [word('goblin', 2, 2.5), word('turn', 2.5, 3)], 0, 64000),
    ).toBeUndefined();
  });
  it('rejects malformed, overlapping and future recognition boundaries', () => {
    expect(
      verifiedWake(wake, [full[0]!, word('goblin', NaN, 0.9), ...full.slice(2)], 0, 32000),
    ).toBeUndefined();
    expect(verifiedWake(wake, full, 0, 1000)).toBeUndefined();
    expect(verifiedWake(wake, [full[0]!, full[1]!, word('turn', 0.8, 1.1)], 0, 32000)).toEqual({
      phraseStartSample: 1600,
      phraseEndSample: 14400,
    });
  });
});
