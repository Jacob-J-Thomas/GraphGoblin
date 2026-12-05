import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { REPORT_NOTICE_MS } from '../components/ui/notice.js';
import { NoticeAnnouncer } from '../components/ui/notice-announcer.js';
import { ChatMarkdown, CopyReply } from './ChatMarkdown.js';

interface ReplyItem {
  id: string;
  text: string;
}

/** Replies laid out as ChatSurface lays them out, with the shared announcer every app entry mounts. */
function Replies({ items }: { items: readonly ReplyItem[] }) {
  return (
    <>
      <NoticeAnnouncer />
      {items.map((item) => (
        <CopyReply key={item.id} text={item.text}>
          <ChatMarkdown text={item.text} />
        </CopyReply>
      ))}
    </>
  );
}

const secureContext = Object.getOwnPropertyDescriptor(window, 'isSecureContext');

/** A stand-in for the Clipboard API. It can only write; nothing here reads any clipboard. */
function setClipboard(writeText?: (text: string) => Promise<void>): void {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: writeText ? { writeText } : undefined,
  });
}

function setSecureContext(secure: boolean): void {
  Object.defineProperty(window, 'isSecureContext', { configurable: true, value: secure });
}

/** Writes that settle only when a test settles them, kept in the order they were asked for. */
function heldWrites() {
  const held: { text: string; resolve: () => void; reject: (error: Error) => void }[] = [];
  const writeText = vi.fn(
    (text: string) =>
      new Promise<void>((resolve, reject) => {
        held.push({ text, resolve, reject });
      }),
  );
  return { writeText, held };
}

/** Let pending write results, and the renders they cause, finish. */
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 0)));
const icon = (button: HTMLElement) => button.querySelector('svg')?.getAttribute('data-icon');
const politeChannel = () => document.querySelector('[data-notice-channel="polite"]');

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'clipboard');
  if (secureContext) Object.defineProperty(window, 'isSecureContext', secureContext);
  else Reflect.deleteProperty(window, 'isSecureContext');
});
describe('safe chat Markdown', () => {
  it('renders readable inline text, lists and fenced code without interpreting HTML or loading media', () => {
    const { container } = render(
      <ChatMarkdown
        text={
          '**Strong** and *emphasis* and `inline`\n\n- one\n- two\n\n1. first\n2. next\n\n```js\nconst value = 1;\n```\n\n<script>alert(1)</script> ![remote](https://tracker.test/pixel) [bad](javascript:alert) [relative](/private) [good](https://example.com/help) [mail](mailto:a@example.com)'
        }
      />,
    );
    expect(container.querySelector('strong')).toHaveTextContent('Strong');
    expect(container.querySelector('em')).toHaveTextContent('emphasis');
    expect(container.querySelector('ul')).toHaveTextContent('one');
    expect(container.querySelector('ol')).toHaveTextContent('first');
    expect(container.querySelector('pre code')).toHaveTextContent('const value = 1;');
    expect(container.querySelector('script,img,iframe')).toBeNull();
    expect(screen.getByRole('link', { name: /good/ })).toHaveAttribute(
      'href',
      'https://example.com/help',
    );
    expect(screen.getByRole('link', { name: /good/ })).toHaveTextContent('example.com');
    expect(screen.getAllByRole('link')).toHaveLength(2);
  });
  it('copies the original text of the reply it sits beside, confirming with a check and a shared report', async () => {
    const writeText = vi.fn((_text: string) => Promise.resolve());
    setClipboard(writeText);
    setSecureContext(true);
    render(
      <Replies
        items={[
          { id: 'first', text: 'First **raw** reply' },
          { id: 'second', text: 'Second `raw` reply' },
        ]}
      />,
    );
    const [first, second] = screen.getAllByRole('button', { name: 'Copy reply' });
    for (const button of [first!, second!]) {
      expect(button).toHaveAttribute('type', 'button');
      expect(button).toHaveTextContent('');
      expect(button).not.toHaveAttribute('tabindex');
      expect(button.className).not.toMatch(/opacity-0/);
      expect(icon(button)).toBe('copy');
    }
    expect(screen.getByText('raw', { selector: 'strong' })).toBeVisible();
    second!.focus();
    expect(second).toHaveFocus();
    fireEvent.click(second!);
    expect(await screen.findByRole('group', { name: 'Reply copied' })).toBeVisible();
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('Second `raw` reply');
    expect(second).toHaveAccessibleName('Copy reply');
    expect(icon(second!)).toBe('check');
    expect(icon(first!)).toBe('copy');
    expect(second).toHaveFocus();
    await waitFor(() => expect(politeChannel()).toHaveTextContent('Reply copied'));
    fireEvent.click(first!);
    await waitFor(() =>
      expect(screen.getAllByRole('group', { name: 'Reply copied' })).toHaveLength(2),
    );
    expect(writeText).toHaveBeenLastCalledWith('First **raw** reply');
    expect(icon(first!)).toBe('check');
  });
  it('shows the check exactly as long as its report, which leaves after the standard time', async () => {
    vi.useFakeTimers();
    setClipboard(() => Promise.resolve());
    setSecureContext(true);
    render(<Replies items={[{ id: 'reply', text: 'Timed reply' }]} />);
    const button = screen.getByRole('button', { name: 'Copy reply' });
    fireEvent.click(button);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(screen.getByRole('group', { name: 'Reply copied' })).toBeVisible();
    expect(icon(button)).toBe('check');
    await act(() => vi.advanceTimersByTimeAsync(REPORT_NOTICE_MS - 100));
    expect(screen.getByRole('group', { name: 'Reply copied' })).toBeVisible();
    expect(icon(button)).toBe('check');
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(screen.queryByRole('group', { name: 'Reply copied' })).toBeNull();
    expect(icon(button)).toBe('copy');
  });
  it('says why it cannot copy on a non-secure origin instead of doing nothing, and leaves the text selectable', async () => {
    setClipboard(undefined);
    setSecureContext(false);
    render(<Replies items={[{ id: 'reply', text: 'Plain **HTTP** reply' }]} />);
    const button = screen.getByRole('button', { name: 'Copy reply' });
    fireEvent.click(button);
    const warning = await screen.findByRole('group', { name: "Couldn't copy this reply" });
    expect(warning).toHaveTextContent("This page isn't on a secure (HTTPS) address");
    expect(warning).toHaveTextContent("Select the reply's text to copy it yourself.");
    expect(screen.queryByRole('group', { name: 'Reply copied' })).toBeNull();
    expect(icon(button)).toBe('copy');
    await waitFor(() => expect(politeChannel()).toHaveTextContent("Couldn't copy this reply"));
    const text = screen.getByText('HTTP', { selector: 'strong' });
    expect(text).toBeVisible();
    expect(text.closest('.select-none, [inert], [aria-hidden="true"]')).toBeNull();
  });
  it('reports a refused write truthfully, replacing an earlier confirmation, then confirms the next success', async () => {
    const writeText = vi.fn((_text: string) => Promise.resolve());
    setClipboard(writeText);
    setSecureContext(true);
    render(<Replies items={[{ id: 'reply', text: 'Refusable reply' }]} />);
    const button = screen.getByRole('button', { name: 'Copy reply' });
    fireEvent.click(button);
    expect(await screen.findByRole('group', { name: 'Reply copied' })).toBeVisible();
    writeText.mockRejectedValueOnce(
      new DOMException('Write permission denied.', 'NotAllowedError'),
    );
    fireEvent.click(button);
    const warning = await screen.findByRole('group', { name: "Couldn't copy this reply" });
    expect(warning).toHaveTextContent("The browser didn't let this page copy.");
    expect(screen.queryByRole('group', { name: 'Reply copied' })).toBeNull();
    expect(icon(button)).toBe('copy');
    fireEvent.click(button);
    expect(await screen.findByRole('group', { name: 'Reply copied' })).toBeVisible();
    expect(screen.queryByRole('group', { name: "Couldn't copy this reply" })).toBeNull();
    expect(writeText).toHaveBeenCalledTimes(3);
  });
  it('ignores a result that arrives after its reply changed or after a later press', async () => {
    const { writeText, held } = heldWrites();
    setClipboard(writeText);
    setSecureContext(true);
    const { rerender } = render(<Replies items={[{ id: 'reply', text: 'Draft reply' }]} />);
    const button = screen.getByRole('button', { name: 'Copy reply' });
    fireEvent.click(button);
    rerender(<Replies items={[{ id: 'reply', text: 'Final reply' }]} />);
    held[0]!.resolve();
    await settle();
    expect(screen.queryByRole('group', { name: 'Reply copied' })).toBeNull();
    expect(icon(button)).toBe('copy');

    fireEvent.click(button);
    fireEvent.click(button);
    expect(held.map((write) => write.text)).toEqual(['Draft reply', 'Final reply', 'Final reply']);
    held[2]!.resolve();
    expect(await screen.findByRole('group', { name: 'Reply copied' })).toBeVisible();
    held[1]!.reject(new Error('An earlier write failed late.'));
    await settle();
    expect(screen.queryByRole('group', { name: "Couldn't copy this reply" })).toBeNull();
    expect(screen.getByRole('group', { name: 'Reply copied' })).toBeVisible();
    expect(icon(button)).toBe('check');
  });
});

it('renders common headings and an introduction followed immediately by lists, keeping unsafe content inert', () => {
  const { container } = render(
    <ChatMarkdown
      text={
        '### A useful answer\nIntro:\n- first **item**\n- second item\nMore detail.\n1. Do this\n2. Then that\n<script>bad()</script>\n## [unsafe](javascript:alert) ![remote](https://tracker.test/pixel)'
      }
    />,
  );
  expect(screen.getByText('A useful answer')).toHaveClass('font-semibold');
  expect(screen.getByText('Intro:')).toBeVisible();
  expect(container.querySelector('ul')?.children).toHaveLength(2);
  expect(container.querySelector('ol')?.children).toHaveLength(2);
  expect(screen.getByText('More detail.')).toBeVisible();
  expect(container.querySelector('script,img,iframe,a')).toBeNull();
});
