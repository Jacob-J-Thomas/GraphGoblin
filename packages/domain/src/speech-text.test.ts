import { describe, expect, it } from 'vitest';
import { SPEECH_MAX_CHARACTERS, speechText } from './speech-text.js';

describe('speechText', () => {
  it('reads plain prose unchanged', () => {
    expect(speechText('There are three teaspoons in a tablespoon.')).toBe(
      'There are three teaspoons in a tablespoon.',
    );
  });
  it('speaks the words of Markdown and pauses after headings and list items', () => {
    expect(
      speechText(
        [
          '## Pancakes 🥞',
          '',
          '- [x] **Flour**, `200 g`',
          '* _Milk_ and snake_case',
          '1. Mix ~~badly~~ well!',
          '> Serve [warm](https://example.com/a_b).',
          '---',
          'See <https://example.com/x> or <b>ask</b>',
        ].join('\n'),
      ),
    ).toBe(
      [
        'Pancakes.',
        'Flour, 200 g.',
        'Milk and snake_case.',
        '1. Mix badly well!',
        'Serve warm.',
        'See a link or ask.',
      ].join('\n'),
    );
  });
  it('reads table cells and skips their rules', () => {
    expect(speechText('| Cup | Grams |\r\n|-----|:---:|\r\n| 1 | 120 |')).toBe(
      'Cup, Grams.\n1, 120.',
    );
  });
  it('names a code example instead of reading it, even when it never closes', () => {
    expect(speechText('Run this:\n```sh\nrm -rf build\n```\nDone')).toBe(
      'Run this:\nThere is a code example on screen.\nDone.',
    );
    expect(speechText('~~~~\na\n~~~\nb')).toBe('There is a code example on screen.');
  });
  it('recognizes code blocks inside lists and quotes, and inline code that looks like one', () => {
    expect(speechText('- ```js\n  secret()\n  ```\nAfter')).toBe(
      'There is a code example on screen.\nAfter.',
    );
    expect(speechText('> ```\n> secret()\n> ```\n> After')).toBe(
      'There is a code example on screen.\nAfter.',
    );
    expect(speechText('```npm i``` installs it\nAfter')).toBe('npm i installs it.\nAfter.');
  });
  it('keeps arithmetic and comparisons', () => {
    expect(speechText('5*3=15, 2 * 4 and a<b while c>d')).toBe('5*3=15, 2 * 4 and a<b while c>d.');
  });
  it.each(['_', '[', ' ', '<a', '*', '`', '[](', '|', '> ', '<a b="', 'http://', '-', '\n'])(
    'stays fast on a hostile reply of %j',
    (piece) => {
      const started = performance.now();
      speechText(piece.repeat(Math.floor(32_000 / piece.length)));
      speechText(`x${piece.repeat(Math.floor(15_000 / piece.length))}x`);
      expect(performance.now() - started).toBeLessThan(500);
    },
  );
  it('never passes a macOS embedded speech command through', () => {
    const text = speechText('Hi [[slnc 90000]] there [ [volm 1]] \u0007 end[[');
    expect(text).not.toMatch(/\[|\]/);
    expect(text).toBe('Hi slnc 90000 there volm 1 end.');
  });
  it.each(['', '  \n ', '---', '🎉', '***'])('has nothing to say for %j', (reply) => {
    expect(speechText(reply)).toBe('');
  });
  it('reads no flag, skin tone or keycap mark', () => {
    expect(
      speechText('Flag \u{1F1FA}\u{1F1F8} day, step 1\u{FE0F}\u{20E3} \u{1F44D}\u{1F3FD}'),
    ).toBe('Flag day, step 1.');
  });
  it('stops a long reply at a sentence and says the rest is on screen', () => {
    const text = speechText('One more sentence here. '.repeat(400));
    expect(text.length).toBeLessThanOrEqual(SPEECH_MAX_CHARACTERS);
    expect(text).toMatch(/sentence here\.\nThe rest is on screen\.$/);
  });
  it('keeps every spoken word when only the source of a long reply is cut', () => {
    expect(speechText(`Here is the file.\n\`\`\`\n${'code\n'.repeat(4_000)}\`\`\`\nDone.`)).toBe(
      'Here is the file.\nThere is a code example on screen.\nThe rest is on screen.',
    );
  });
  it.each([
    ['word '.repeat(50), /word\nThe rest/],
    ['x'.repeat(200), /x\nThe rest/],
    [`Hi. ${'word '.repeat(50)}`, /word\nThe rest/],
    [`Hi.${' '.repeat(300)}`, /^Hi\.\nThe rest/],
  ])('bounds a long reply without sentences: %#', (reply, end) => {
    const text = speechText(reply, 60);
    expect(text.length).toBeLessThanOrEqual(60);
    expect(text).toMatch(end);
  });
});
