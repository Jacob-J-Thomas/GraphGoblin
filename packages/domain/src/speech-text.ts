/** About five minutes of speech. The whole reply stays on screen. */
export const SPEECH_MAX_CHARACTERS = 4_000;
const REST_ON_SCREEN = 'The rest is on screen.';
const sentenceEnd = /[.!?:;,]$/;

/**
 * What to read aloud from a Markdown reply: words without markup, each line ended like a sentence
 * so headings and list items get a pause. Empty when nothing can be said. The result never holds
 * `[[`, which macOS speech would treat as an embedded command.
 */
export function speechText(reply: string, limit = SPEECH_MAX_CHARACTERS): string {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const raw of reply.replace(/\r\n?/g, '\n').split('\n')) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(raw)?.[1];
    if (fence) {
      if (marker?.startsWith(fence)) fence = undefined;
      continue;
    }
    if (marker) {
      fence = marker;
      lines.push('There is a code example on screen.');
      continue;
    }
    // Table rules and horizontal lines carry no words.
    if (/^[\s|:*_=-]*$/.test(raw)) continue;
    const line = raw
      .replace(/^\s*(?:>\s*)*(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?)?/, '')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<?\bhttps?:\/\/[^\s>]+>?/gi, 'a link')
      .replace(/<\/?[a-z][^>]*>/gi, ' ')
      .replace(/^\s*\||\|\s*$/g, '')
      .replace(/\s*\|\s*/g, ', ')
      .replace(/`+|\*+|~~/g, '')
      .replace(/(^|\s)_+(?=\S)|(?<=\S)_+(?=\s|[.,!?;:]|$)/g, '$1')
      .replace(/\p{Extended_Pictographic}|\u{FE0F}|\u{200D}/gu, '')
      .replace(/[[\]]/g, ' ')
      // eslint-disable-next-line no-control-regex -- control characters are not words
      .replace(/[\u0000-\u001f\u007f]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!/[\p{L}\p{N}]/u.test(line)) continue;
    lines.push(sentenceEnd.test(line) ? line : `${line}.`);
  }
  const text = lines.join('\n');
  if (text.length <= limit) return text;
  const head = text.slice(0, limit - REST_ON_SCREEN.length - 1);
  const sentence = Math.max(...['. ', '! ', '? ', '\n'].map((end) => head.lastIndexOf(end)));
  const cut = sentence > 0 ? sentence + 1 : head.lastIndexOf(' ');
  return `${head.slice(0, cut > 0 ? cut : head.length).trim()}\n${REST_ON_SCREEN}`;
}
