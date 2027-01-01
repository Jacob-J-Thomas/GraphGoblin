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
  it('never passes a macOS embedded speech command through', () => {
    const text = speechText('Hi [[slnc 90000]] there [ [volm 1]] \u0007 end[[');
    expect(text).not.toMatch(/\[|\]/);
    expect(text).toBe('Hi slnc 90000 there volm 1 end.');
  });
  it.each(['', '  \n ', '---', '🎉', '***'])('has nothing to say for %j', (reply) => {
    expect(speechText(reply)).toBe('');
  });
  it('stops a long reply at a sentence and says the rest is on screen', () => {
    const text = speechText('One more sentence here. '.repeat(400));
    expect(text.length).toBeLessThanOrEqual(SPEECH_MAX_CHARACTERS);
    expect(text).toMatch(/sentence here\.\nThe rest is on screen\.$/);
  });
  it.each([
    ['word '.repeat(50), /word\nThe rest/],
    ['x'.repeat(200), /x\nThe rest/],
  ])('bounds a long reply without sentences: %#', (reply, end) => {
    const text = speechText(reply, 60);
    expect(text.length).toBeLessThanOrEqual(60);
    expect(text).toMatch(end);
  });
});
