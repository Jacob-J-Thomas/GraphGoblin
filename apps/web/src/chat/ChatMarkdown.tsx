import { Fragment, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Icon } from '../components/icons/index.js';
import {
  Button,
  createNoticeOccurrence,
  Notice,
  type NoticeOccurrence,
} from '../components/ui/index.js';

/** Deliberately small Markdown surface: React escapes HTML; no images or embeds are loaded. */
function inline(value: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const pattern = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|!?\[[^\]\n]*\]\([^\s)]+\))/g;
  let end = 0;
  for (const match of value.matchAll(pattern)) {
    const index = match.index;
    if (index > end) parts.push(value.slice(end, index));
    const token = match[0];
    let node: ReactNode = token;
    if (token.startsWith('`'))
      node = (
        <code className="rounded bg-surface-raised px-1 font-mono text-sm">
          {token.slice(1, -1)}
        </code>
      );
    else if (token.startsWith('**')) node = <strong>{token.slice(2, -2)}</strong>;
    else if (token.startsWith('*')) node = <em>{token.slice(1, -1)}</em>;
    else if (!token.startsWith('!')) {
      const split = token.indexOf('](');
      const label = token.slice(1, split);
      const href = token.slice(split + 2, -1);
      try {
        const url = new URL(href);
        if (['https:', 'http:', 'mailto:'].includes(url.protocol))
          node = (
            <a href={url.href} rel="noopener noreferrer" target="_blank">
              {label}
              {url.hostname && label !== url.hostname ? (
                <span className="text-xs text-subtle"> ({url.hostname})</span>
              ) : null}
            </a>
          );
      } catch {
        /* Invalid/relative/unsafe links stay visible as text. */
      }
    }
    parts.push(<Fragment key={index}>{node}</Fragment>);
    end = index + token.length;
  }
  if (end < value.length) parts.push(value.slice(end));
  return parts;
}
export function ChatMarkdown({ text }: { text: string }) {
  const blocks = text.split(/(```[^\n]*\n[\s\S]*?(?:\n```|$))/g);
  return (
    <div className="grid gap-3 text-[15px] leading-normal wrap-anywhere">
      {blocks.map((block, index) => {
        if (!block) return null;
        if (block.startsWith('```')) {
          const first = block.indexOf('\n');
          const code = block.slice(first + 1).replace(/\n```$/, '');
          return (
            <pre
              key={index}
              className="max-w-full overflow-x-auto rounded-lg border border-default bg-surface-raised p-3 text-sm"
            >
              <code>{code}</code>
            </pre>
          );
        }
        const lines = block.split('\n');
        const content: ReactNode[] = [];
        let line = 0;
        while (line < lines.length) {
          const current = lines[line]!;
          if (!current.trim()) {
            line++;
            continue;
          }
          const heading = /^\s{0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/.exec(current);
          if (heading) {
            content.push(
              <p key={`${index}-${line}`} className="font-semibold text-heading">
                {inline(heading[1]!)}
              </p>,
            );
            line++;
            continue;
          }
          const ordered = /^\s*\d+[.)]\s+/.test(current);
          const unordered = /^\s*[-*+]\s+/.test(current);
          if (ordered || unordered) {
            const List = ordered ? 'ol' : 'ul';
            const pattern = ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/;
            const start = line;
            const items: ReactNode[] = [];
            while (line < lines.length && pattern.test(lines[line]!)) {
              items.push(<li key={line}>{inline(lines[line]!.replace(pattern, ''))}</li>);
              line++;
            }
            content.push(
              <List
                key={`${index}-${start}`}
                className={`ml-5 grid gap-1 ${ordered ? 'list-decimal' : 'list-disc'}`}
              >
                {items}
              </List>,
            );
            continue;
          }
          const start = line;
          const paragraph = [current];
          line++;
          while (
            line < lines.length &&
            lines[line]!.trim() &&
            !/^\s*(?:#{1,6}\s+|\d+[.)]\s+|[-*+]\s+)/.test(lines[line]!)
          ) {
            paragraph.push(lines[line]!);
            line++;
          }
          content.push(
            <p key={`${index}-${start}`} className="whitespace-pre-wrap">
              {inline(paragraph.join('\n'))}
            </p>,
          );
        }
        return content;
      })}
    </div>
  );
}
type CopyResult = 'copied' | 'insecure' | 'refused';

/** What one press of Copy reply did. It is shown only while its notice is on screen (#678). */
interface CopyOutcome {
  /** The press it answers. A later press, or a change to the reply, makes any other result stale. */
  attempt: number;
  /** The reply text it is about, so it never describes text the reply no longer has. */
  text: string;
  result: CopyResult;
  /** Each press is its own event, so a repeated outcome is shown and announced again. */
  occurrence: NoticeOccurrence;
}

const CANNOT_COPY = {
  insecure:
    "This page isn't on a secure (HTTPS) address, so the browser doesn't let it copy. Select the reply's text to copy it yourself.",
  refused: "The browser didn't let this page copy. Select the reply's text to copy it yourself.",
} as const;

/**
 * Write with the asynchronous Clipboard API. It never reads the clipboard, and it leaves the
 * reader's selection and focus where they are. Browsers withhold it outside a secure context
 * (plain HTTP on a LAN address, for example) and may refuse a write. Neither case is reported as
 * copied.
 */
async function writeReply(text: string): Promise<CopyResult> {
  const clipboard: Clipboard | undefined = navigator.clipboard;
  try {
    if (!clipboard?.writeText) throw new Error('This page has no Clipboard API.');
    await clipboard.writeText(text);
    return 'copied';
  } catch {
    return window.isSecureContext === false ? 'insecure' : 'refused';
  }
}

/**
 * A reply's content with its copy control in line beside it (#678). The control is the shared copy
 * icon on a real button named Copy reply. It copies the reply's original text (its Markdown
 * source), never its rendering. The icon becomes a check for exactly as long as the shared report
 * says so (#626). Where the browser cannot copy, a warning says why, and the text stays selectable
 * so it can be copied by hand. Only the latest press counts, and only for the text the reply still
 * has.
 */
export function CopyReply({ text, children }: { text: string; children: ReactNode }) {
  const [outcome, setOutcome] = useState<CopyOutcome>();
  const latestRef = useRef({ text, attempt: 0 });
  useLayoutEffect(() => {
    if (latestRef.current.text === text) return;
    // An earlier press answered for other text. Drop its outcome and any result still to arrive.
    latestRef.current = { text, attempt: latestRef.current.attempt + 1 };
    setOutcome(undefined);
  }, [text]);
  // Never present an outcome about other text, not even in the render before that reset.
  const shown = outcome?.text === text ? outcome : undefined;
  const copy = () => {
    const attempt = ++latestRef.current.attempt;
    void writeReply(text).then((result) => {
      if (latestRef.current.attempt !== attempt || latestRef.current.text !== text) return;
      setOutcome({ attempt, text, result, occurrence: createNoticeOccurrence() });
    });
  };
  // This only changes what is shown. Whatever was written stays on the clipboard.
  const closed = (attempt: number) => () =>
    setOutcome((current) => (current?.attempt === attempt ? undefined : current));
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2">
      <div className="min-w-0">{children}</div>
      <Button variant="ghost" size="icon" aria-label="Copy reply" className="-mt-1" onClick={copy}>
        <Icon name={shown?.result === 'copied' ? 'check' : 'copy'} />
      </Button>
      {shown === undefined ? null : shown.result === 'copied' ? (
        <Notice
          key={shown.attempt}
          kind="report"
          tone="good"
          title="Reply copied"
          occurrence={shown.occurrence}
          onClose={closed(shown.attempt)}
          className="col-span-2 mt-2"
        />
      ) : (
        <Notice
          key={shown.attempt}
          kind="warning"
          title="Couldn't copy this reply"
          occurrence={shown.occurrence}
          onClose={closed(shown.attempt)}
          className="col-span-2 mt-2"
        >
          {CANNOT_COPY[shown.result]}
        </Notice>
      )}
    </div>
  );
}
