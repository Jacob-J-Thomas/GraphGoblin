/** About five minutes of speech. The whole reply stays on screen. */
export const SPEECH_MAX_CHARACTERS = 4_000;
const REST_ON_SCREEN = 'The rest is on screen.';
const sentenceEnd = /[.!?:;,]$/;
const listOrHeading = /^ ?(?:(?:[-*+]|\d{1,9}[.)]) (?:\[[ xX]\] )?|#{1,6} )/;

/**
 * What to read aloud from a Markdown reply: words without markup, each line ended like a sentence
 * so headings and list items get a pause. Empty when nothing can be said. The result never holds
 * `[[`, which macOS speech would treat as an embedded command.
 *
 * Every pattern here stays linear on hostile text, because this runs on the gateway's one thread.
 */
export function speechText(reply: string, limit = SPEECH_MAX_CHARACTERS): string {
  // Markup is a small part of a reply, so more source than this cannot all be spoken.
  const source = reply.slice(0, limit * 4);
  const lines: string[] = [];
  let fence: string | undefined;
  for (const raw of source.split(/\r\n?|\n/)) {
    const line = raw.replace(/\s+/g, ' ').replace(/^[ >]+/, '');
    if (fence) {
      if (line.startsWith(fence) && /^(?:`+|~+) ?$/.test(line)) fence = undefined;
      continue;
    }
    // A code block can open inside a list item. Backticks later in the line make it inline code.
    const opening = /^(?:`{3,}(?=[^`]*$)|~{3,})/.exec(line.replace(listOrHeading, ''));
    if (opening) {
      fence = opening[0];
      lines.push('There is a code example on screen.');
      continue;
    }
    // Table rules and horizontal lines carry no words.
    if (/^[ |:*_=-]*$/.test(line)) continue;
    const words = line
      .replace(/^(?:[-*+] (?:\[[ xX]\] )?|#{1,6} )/, '')
      .replace(/!?\[([^[\]]*)\]\([^()]*\)/g, '$1')
      .replace(/<?\bhttps?:\/\/[^ >]+>?/gi, 'a link')
      .replace(/<\/?[a-z][a-z0-9]*(?: [a-z-]+="[^"<>]*")* ?\/?>/gi, ' ')
      .replace(/^\||\| ?$/g, '')
      .replace(/ ?\| ?/g, ', ')
      .replace(/`+|~~+/g, '')
      .replace(/[*_]+/g, (marks, at: number, all: string) => {
        // Keep multiplication and names such as snake_case.
        const joined = `${all[at - 1] ?? ''}${all[at + marks.length] ?? ''}`;
        return (marks.startsWith('_') ? /^[\p{L}\p{N}]{2}$/u : /^(?:\d\d| {2})$/).test(joined)
          ? marks
          : '';
      })
      .replace(
        /\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}]|\u{20E3}|\u{FE0F}|\u{200D}/gu,
        '',
      )
      // eslint-disable-next-line no-control-regex -- control characters are not words
      .replace(/[[\]\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!/[\p{L}\p{N}]/u.test(words)) continue;
    lines.push(sentenceEnd.test(words) ? words : `${words}.`);
  }
  const text = lines.join('\n');
  if (text.length <= limit && source.length === reply.length) return text;
  if (text.length + REST_ON_SCREEN.length < limit) return `${text}\n${REST_ON_SCREEN}`.trim();
  const head = text.slice(0, limit - REST_ON_SCREEN.length - 1);
  const sentence = Math.max(...['. ', '! ', '? ', '\n'].map((end) => head.lastIndexOf(end)));
  // A short first sentence is no reason to drop a long text that follows it.
  const cut = sentence > head.length / 2 ? sentence + 1 : head.lastIndexOf(' ');
  return `${head.slice(0, cut > 0 ? cut : head.length).trim()}\n${REST_ON_SCREEN}`;
}
