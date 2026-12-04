import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button } from './button.js';
import { Dialog } from './dialog.js';
import { NoticeAnnouncer } from './notice-announcer.js';
import { createNoticeOccurrence, Notice, REPORT_NOTICE_MS } from './notice.js';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** Fake only what a report's time reads, so React and Testing Library keep their own scheduling. */
function fakeClock(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** The shared channel, including the brief muted interval used for a silent handoff. */
function spoken(politeness: 'polite' | 'assertive'): HTMLElement {
  const region = document.querySelector<HTMLElement>(
    `[data-notice-announcer] [data-notice-channel="${politeness}"]`,
  );
  if (!region) throw new Error('No notice announcer is mounted.');
  return region;
}

function noticeWith(text: string): HTMLElement {
  return screen.getByText(text).closest<HTMLElement>('[data-notice]') as HTMLElement;
}

/** A report above a button, as the rename notice sits above the node dialog's buttons. */
function reportAbove(text: string, onClose: () => void = () => undefined) {
  return (
    <>
      <Notice key={text} kind="report" tone="info" onClose={onClose}>
        {text}
      </Notice>
      <Button>Done</Button>
    </>
  );
}

/** A primary press going down on `target`, as a mouse sends it. */
function pressOn(target: Element): void {
  fireEvent.pointerDown(target, { button: 0 });
  fireEvent.mouseDown(target, { button: 0 });
}

/** Its release, which the click the press produces follows in the same task. */
function releaseOn(target: Element): void {
  fireEvent.pointerUp(target, { button: 0 });
  fireEvent.mouseUp(target, { button: 0 });
}

describe('Notice', () => {
  it('gives each kind its tone, a right-side × to all but a decision, and no live region', () => {
    render(
      <>
        <Notice kind="error" title="Publish failed">
          The draft could not be saved.
        </Notice>
        <Notice kind="warning" title="Storage is low" />
        <Notice kind="report" tone="good">
          Published version 4.
        </Notice>
        <Notice
          kind="decision"
          tone="warn"
          title="The draft changed on the server"
          actions={<Button>Reload server draft</Button>}
        />
      </>,
    );
    const error = screen.getByRole('group', { name: 'Publish failed' });
    expect(error).toHaveAttribute('data-notice', 'error');
    expect(error).toHaveClass('bg-status-bad-bg', 'grid-cols-[auto_minmax(0,1fr)_auto]');
    expect(error.querySelector('svg[data-icon="failed"]')).not.toBeNull();
    const warning = screen.getByRole('group', { name: 'Storage is low' });
    expect(warning).toHaveClass('bg-status-warn-bg');
    expect(warning.querySelector('svg[data-icon="alert"]')).not.toBeNull();
    const report = noticeWith('Published version 4.');
    expect(report).toHaveAttribute('data-notice', 'report');
    expect(report).toHaveClass('bg-status-good-bg');
    expect(report.querySelector('svg[data-icon="check-circle"]')).not.toBeNull();
    const decision = screen.getByRole('group', { name: 'The draft changed on the server' });
    expect(decision).toHaveClass('bg-status-warn-bg', 'grid-cols-[auto_minmax(0,1fr)]');
    expect(within(decision).getAllByRole('button')).toHaveLength(1);
    expect(within(decision).getByRole('button', { name: 'Reload server draft' })).toBeVisible();

    const closes = screen.getAllByRole('button', { name: 'Dismiss notice' });
    expect(closes).toHaveLength(3);
    for (const close of closes) {
      expect(close.parentElement?.lastElementChild).toBe(close);
      expect(close).toHaveClass('col-start-3', 'row-start-1', 'row-span-2', '-my-1.5');
      expect(close).toHaveClass('bg-transparent', 'size-8', 'focus-visible:outline-2');
      expect(close.querySelector('svg[data-icon="close"]')).not.toBeNull();
    }
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.querySelector('[aria-live]')).toBeNull();
  });

  it('breaks an overlong word instead of spilling out of its box', () => {
    const word = 'W'.repeat(350);
    render(
      <Notice kind="error" title={word}>
        {word}
      </Notice>,
    );
    expect(screen.getByRole('group', { name: word })).toHaveClass('wrap-anywhere', 'min-w-0');
    expect(screen.getAllByText(word)[1]).toHaveClass('col-start-2', 'min-w-0');
  });

  it('names an untitled notice by its aria-label, neither shown nor announced', () => {
    render(
      <>
        <Notice kind="warning" aria-label="Storage pressure">
          <p>Storage is low.</p>
        </Notice>
        <Notice kind="error">Save failed.</Notice>
        <NoticeAnnouncer />
      </>,
    );
    const named = screen.getByRole('group', { name: 'Storage pressure' });
    expect(named).toHaveAttribute('data-notice', 'warning');
    expect(named).not.toHaveAttribute('aria-labelledby');
    expect(within(named).getByText('Storage is low.')).toBeVisible();
    expect(screen.queryByText('Storage pressure')).toBeNull();
    expect(spoken('polite').textContent).toBe('Storage is low.');
    expect(spoken('assertive').textContent).toBe('Save failed.');

    // Given no title and no label, a notice stays unnamed, as before.
    const unnamed = document.querySelector('[data-notice="error"]');
    expect(unnamed).toHaveTextContent('Save failed.');
    expect(unnamed).not.toHaveAttribute('aria-label');
    expect(unnamed).not.toHaveAttribute('aria-labelledby');
  });

  it('keeps its title as its name and its announcement when an aria-label is also given', () => {
    render(
      <>
        <Notice kind="report" tone="info" title="Renamed draft to writer" aria-label="Rename">
          Nodes that used draft now use writer.
        </Notice>
        <NoticeAnnouncer />
      </>,
    );
    const notice = screen.getByRole('group', { name: 'Renamed draft to writer' });
    expect(notice).not.toHaveAttribute('aria-label');
    expect(screen.queryByRole('group', { name: 'Rename' })).toBeNull();
    expect(spoken('polite').textContent).toBe(
      'Renamed draft to writer. Nodes that used draft now use writer.',
    );
  });

  it('clears a report after about six seconds, and keeps warnings, errors and decisions', () => {
    fakeClock();
    const closed = vi.fn();
    render(
      <>
        <Notice kind="report" tone="warn" onClose={closed}>
          Connection refused
        </Notice>
        <Notice kind="warning">Storage is low.</Notice>
        <Notice kind="error">Save failed.</Notice>
        <Notice kind="decision" tone="warn" actions={<Button>Keep waiting</Button>}>
          Shutdown is taking a while.
        </Notice>
      </>,
    );
    advance(REPORT_NOTICE_MS - 1);
    expect(screen.getByText('Connection refused')).toBeInTheDocument();
    advance(1);
    expect(screen.queryByText('Connection refused')).toBeNull();
    expect(closed).toHaveBeenCalledOnce();
    advance(10 * REPORT_NOTICE_MS);
    expect(screen.getByText('Storage is low.')).toBeInTheDocument();
    expect(screen.getByText('Save failed.')).toBeInTheDocument();
    expect(screen.getByText('Shutdown is taking a while.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Dismiss notice' })).toHaveLength(2);
  });

  it('pauses a report while it is hovered, then lets it finish the time it had left', () => {
    fakeClock();
    render(
      <Notice kind="report" tone="good">
        Spaced 7 cards.
      </Notice>,
    );
    const notice = noticeWith('Spaced 7 cards.');
    advance(2_000);
    fireEvent.mouseEnter(notice);
    advance(10 * REPORT_NOTICE_MS);
    expect(notice).toBeInTheDocument();
    fireEvent.mouseLeave(notice);
    advance(REPORT_NOTICE_MS - 2_001);
    expect(notice).toBeInTheDocument();
    advance(1);
    expect(notice).not.toBeInTheDocument();
  });

  it('pauses a report while focus is inside it, and resumes once focus leaves', () => {
    fakeClock();
    render(
      <>
        <Notice kind="report" tone="info" title="Renamed draft to writer">
          <a href="#review">Review the change</a>
        </Notice>
        <Button>Elsewhere</Button>
      </>,
    );
    const notice = screen.getByRole('group', { name: 'Renamed draft to writer' });
    const link = within(notice).getByRole('link', { name: 'Review the change' });
    const close = within(notice).getByRole('button', { name: 'Dismiss notice' });
    advance(1_000);
    fireEvent.focus(link);
    advance(10 * REPORT_NOTICE_MS);
    // Focus moving within the notice keeps it paused.
    fireEvent.blur(link, { relatedTarget: close });
    fireEvent.focus(close);
    advance(10 * REPORT_NOTICE_MS);
    expect(notice).toBeInTheDocument();
    fireEvent.blur(close, { relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }) });
    advance(REPORT_NOTICE_MS - 1_001);
    expect(notice).toBeInTheDocument();
    advance(1);
    expect(notice).not.toBeInTheDocument();
  });

  it('gives a report its full time again when its words change', () => {
    fakeClock();
    const report = (text: string) => (
      <Notice kind="report" tone="good">
        {text}
      </Notice>
    );
    const { rerender } = render(report('Published version 4.'));
    advance(4_000);
    rerender(report('Published version 5.'));
    advance(REPORT_NOTICE_MS - 1);
    expect(screen.getByText('Published version 5.')).toBeInTheDocument();
    advance(1);
    expect(screen.queryByText('Published version 5.')).toBeNull();
  });

  it('keeps a report’s announcement and time when only a control in it changes', () => {
    fakeClock();
    const applied = (label: string) => (
      <>
        <Notice kind="report" tone="good" title="Voice draft applied">
          <p>Saved as a draft.</p>
          <Button>{label}</Button>
        </Notice>
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(applied('Undo'));
    expect(spoken('polite').textContent).toBe('Voice draft applied. Saved as a draft.');
    const said = spoken('polite').firstElementChild;
    advance(4_000);
    rerender(applied('Undoing…'));
    expect(spoken('polite').firstElementChild).toBe(said);
    advance(REPORT_NOTICE_MS - 4_001);
    expect(screen.getByRole('group', { name: 'Voice draft applied' })).toBeInTheDocument();
    advance(1);
    expect(screen.queryByRole('group', { name: 'Voice draft applied' })).toBeNull();
  });

  it('never goes during a primary press, and a press adds no time to it (#273 A2)', () => {
    fakeClock();
    const closed = vi.fn();
    const { rerender } = render(reportAbove('Renamed draft to writer.', closed));
    const done = screen.getByRole('button', { name: 'Done' });
    const shownAtClick: boolean[] = [];
    done.addEventListener('click', () => {
      shownAtClick.push(document.querySelector('[data-notice]') !== null);
    });

    // A press that ends before the time runs out adds nothing to it.
    advance(1_000);
    pressOn(done);
    advance(2_000);
    releaseOn(done);
    fireEvent.click(done);
    advance(REPORT_NOTICE_MS - 3_001);
    expect(screen.getByText('Renamed draft to writer.')).toBeInTheDocument();
    advance(1);
    expect(screen.queryByText('Renamed draft to writer.')).toBeNull();
    expect(closed).toHaveBeenCalledOnce();

    // Time that runs out during a press keeps the report through the release, so nothing moves
    // under the pointer, until the click the press produces has reached its button.
    rerender(reportAbove('Renamed writer to editor.', closed));
    advance(REPORT_NOTICE_MS - 1_000);
    pressOn(done);
    advance(10 * REPORT_NOTICE_MS);
    expect(screen.getByText('Renamed writer to editor.')).toBeInTheDocument();
    releaseOn(done);
    expect(screen.getByText('Renamed writer to editor.')).toBeInTheDocument();
    fireEvent.click(done);
    expect(shownAtClick).toEqual([true, true]);
    expect(closed).toHaveBeenCalledOnce();
    advance(1);
    expect(screen.queryByText('Renamed writer to editor.')).toBeNull();
    expect(closed).toHaveBeenCalledTimes(2);
  });

  it('stops waiting when the press ends without a click, but still pauses while hovered', () => {
    fakeClock();
    const { rerender } = render(reportAbove('Spaced 7 cards.'));
    const done = screen.getByRole('button', { name: 'Done' });
    const shown = (text: string) => screen.queryByText(text) !== null;
    /** Let the report's time run out while the primary button is down on Done. */
    const runOutPressed = () => {
      advance(REPORT_NOTICE_MS - 1);
      pressOn(done);
      advance(1);
    };

    // The browser cancelling the press, or the window losing focus, ends it at once.
    runOutPressed();
    expect(shown('Spaced 7 cards.')).toBe(true);
    fireEvent.pointerCancel(done);
    advance(1);
    expect(shown('Spaced 7 cards.')).toBe(false);
    rerender(reportAbove('Spaced 8 cards.'));
    runOutPressed();
    fireEvent.blur(window);
    advance(1);
    expect(shown('Spaced 8 cards.')).toBe(false);

    // A release that no click follows ends the press at the next task.
    rerender(reportAbove('Spaced 9 cards.'));
    runOutPressed();
    releaseOn(done);
    expect(shown('Spaced 9 cards.')).toBe(true);
    advance(1);
    expect(shown('Spaced 9 cards.')).toBe(false);

    // Hovered when the press ends, it waits until the pointer leaves.
    rerender(reportAbove('Spaced 10 cards.'));
    runOutPressed();
    fireEvent.mouseEnter(noticeWith('Spaced 10 cards.'));
    releaseOn(done);
    fireEvent.click(done);
    advance(10 * REPORT_NOTICE_MS);
    expect(shown('Spaced 10 cards.')).toBe(true);
    fireEvent.mouseLeave(noticeWith('Spaced 10 cards.'));
    advance(1);
    expect(shown('Spaced 10 cards.')).toBe(false);

    // A secondary button is no press that a click could follow.
    rerender(reportAbove('Spaced 11 cards.'));
    fireEvent.pointerDown(done, { button: 2 });
    advance(REPORT_NOTICE_MS);
    expect(shown('Spaced 11 cards.')).toBe(false);
    fireEvent.pointerUp(done, { button: 2 });
  });

  it('announces its title and prose, not its controls, their descriptions or a disclosure', () => {
    const words =
      'Review the voice draft. Applying saves a draft; Publish remains a separate action.';
    const review = (reason?: string, busy = false) => (
      <>
        <Notice kind="warning" title="Review the voice draft">
          <p>
            Applying saves a draft; <a href="#publish">Publish</a> remains a separate action.
          </p>
          <details>
            <summary>Proposed voice step</summary>
            <pre>{'{ "id": "chat-normalize" }'}</pre>
          </details>
          {reason ? <p id="apply-reason">{reason}</p> : null}
          {reason ? <Button>Retry device draft storage</Button> : null}
          <Button
            disabled={Boolean(reason) || busy}
            aria-describedby={reason ? 'apply-reason' : undefined}
          >
            {busy ? 'Applying voice draft…' : 'Apply reviewed voice draft'}
          </Button>
        </Notice>
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(review('Wait for this device’s draft to finish loading.'));
    expect(spoken('polite').textContent).toBe(words);
    const said = spoken('polite').firstElementChild;

    // A control's label or description changing, or a disclosure opening, says nothing more.
    rerender(review());
    rerender(review(undefined, true));
    screen.getByText('Proposed voice step').closest('details')?.setAttribute('open', '');
    rerender(review('Your draft has local changes. Save them, then create a new preview.'));
    const apply = screen.getByRole('button', { name: 'Apply reviewed voice draft' });
    expect(apply).toHaveAccessibleDescription(
      'Your draft has local changes. Save them, then create a new preview.',
    );
    expect(spoken('polite').children).toHaveLength(1);
    expect(spoken('polite').firstElementChild).toBe(said);
    expect(spoken('polite').textContent).toBe(words);
    expect(spoken('assertive')).toBeEmptyDOMElement();
  });

  it('closes by removing itself only: no new words, no announcement, focus moves on', async () => {
    const user = userEvent.setup();
    const closed = vi.fn();
    function Suggestion() {
      const [message, setMessage] = useState('7 cards are stacked in one spot.');
      return (
        <>
          <Notice
            kind="report"
            tone="info"
            title="Space cards"
            onClose={() => {
              closed();
              setMessage('Suggestion dismissed.');
            }}
          >
            {message}
          </Notice>
          <Button>Fit view</Button>
          <NoticeAnnouncer />
        </>
      );
    }
    render(<Suggestion />);
    expect(spoken('polite')).toHaveTextContent('Space cards. 7 cards are stacked in one spot.');
    await user.tab();
    expect(screen.getByRole('button', { name: 'Dismiss notice' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(closed).toHaveBeenCalledOnce();
    expect(screen.queryByRole('group', { name: 'Space cards' })).toBeNull();
    expect(screen.queryByText(/7 cards|dismissed/i)).toBeNull();
    expect(screen.getByRole('button', { name: 'Fit view' })).toHaveFocus();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(spoken('assertive')).toBeEmptyDOMElement();
  });

  it('falls back to the control before it, and leaves focus that onClose placed', async () => {
    const user = userEvent.setup();
    const { unmount } = render(
      <>
        <Button>Save</Button>
        <Notice kind="error">Save failed.</Notice>
      </>,
    );
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}');
    expect(screen.queryByText('Save failed.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveFocus();
    unmount();

    const status = () => screen.getByRole('button', { name: 'Save status' });
    render(
      <>
        <Button>Save status</Button>
        <Notice kind="warning" onClose={() => status().focus()}>
          Saved on this device only.
        </Notice>
        <Button>Publish</Button>
      </>,
    );
    await user.tab();
    await user.tab();
    await user.keyboard('{Enter}');
    expect(screen.queryByText('Saved on this device only.')).toBeNull();
    expect(status()).toHaveFocus();
  });

  it('speaks through the shared announcer once per notice, errors assertively', () => {
    const view = (published: string) => (
      <>
        <Notice kind="error" title="Publish failed">
          The draft could not be saved.
        </Notice>
        <Notice kind="report" tone="good">
          {published}
        </Notice>
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view('Published version 4.'));
    expect(spoken('assertive').children).toHaveLength(1);
    expect(spoken('assertive')).toHaveTextContent('Publish failed. The draft could not be saved.');
    expect(spoken('polite').children).toHaveLength(1);
    const said = spoken('polite').firstElementChild;
    expect(said).toHaveTextContent('Published version 4.');

    rerender(view('Published version 4.'));
    expect(spoken('polite').firstElementChild).toBe(said);

    rerender(view('Published version 5.'));
    expect(spoken('polite').children).toHaveLength(1);
    expect(spoken('polite').firstElementChild).not.toBe(said);
    expect(spoken('polite')).toHaveTextContent('Published version 5.');
    expect(spoken('assertive').children).toHaveLength(1);
  });

  it('announces a decision’s words but not its choices, nor what is hidden from readers', () => {
    render(
      <>
        <Notice
          kind="decision"
          tone="warn"
          title="Shutdown is taking a while."
          actions={<Button>Keep waiting</Button>}
        >
          Runs are still finishing.<span aria-hidden="true"> …</span>
        </Notice>
        <NoticeAnnouncer />
      </>,
    );
    expect(spoken('polite').textContent).toBe(
      'Shutdown is taking a while. Runs are still finishing.',
    );
    expect(spoken('assertive')).toBeEmptyDOMElement();
  });

  it('announces once under StrictMode and silently withdraws its words when it goes', () => {
    const view = (shown: boolean) => (
      <StrictMode>
        {shown ? <Notice kind="warning">Storage is low.</Notice> : null}
        <NoticeAnnouncer />
      </StrictMode>
    );
    const { rerender } = render(view(true));
    expect(spoken('polite').children).toHaveLength(1);
    expect(spoken('polite')).toHaveTextContent('Storage is low.');
    rerender(view(false));
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(spoken('assertive')).toBeEmptyDOMElement();
  });
});

describe('Notice occurrence lifetime', () => {
  it('keeps a dismissal across owner remounts, but shows a new event with the same words', () => {
    const first = createNoticeOccurrence();
    const next = createNoticeOccurrence();
    const closed = vi.fn();
    const view = (occurrence: typeof first, location: string) => (
      <>
        <Notice
          key={location}
          occurrence={occurrence}
          kind="warning"
          title="Connection"
          onClose={closed}
        >
          The gateway is unavailable.
        </Notice>
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view(first, 'shell'));
    const said = spoken('polite').firstElementChild;
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notice' }));
    expect(closed).toHaveBeenCalledOnce();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(document.querySelector('[data-notice-anchor]')).toBeNull();
    rerender(view(first, 'editor'));
    expect(screen.queryByRole('group', { name: 'Connection' })).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
    rerender(view(next, 'editor'));
    expect(screen.getByRole('group', { name: 'Connection' })).toBeVisible();
    expect(spoken('polite').firstElementChild).not.toBe(said);
    expect(spoken('polite')).toHaveTextContent('Connection. The gateway is unavailable.');
    expect(closed).toHaveBeenCalledOnce();
  });

  it('elects one overlapping presentation and calls only its latest close callback once', () => {
    const occurrence = createNoticeOccurrence();
    const oldClose = vi.fn();
    const latestClose = vi.fn(() => {
      // Reentrant delivery before the first close finishes must still close only once.
      if (closingButton) fireEvent.click(closingButton);
    });
    const otherClose = vi.fn();
    const view = (first: boolean, onClose = oldClose) => (
      <>
        {first ? (
          <section data-testid="first">
            <Notice occurrence={occurrence} kind="warning" title="Result" onClose={onClose}>
              Current result.
            </Notice>
          </section>
        ) : null}
        <section data-testid="second">
          <Notice occurrence={occurrence} kind="warning" title="Result" onClose={otherClose}>
            Current result.
          </Notice>
        </section>
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view(true));
    expect(screen.getAllByRole('group', { name: 'Result' })).toHaveLength(1);
    expect(within(screen.getByTestId('first')).getByRole('group')).toBeVisible();
    expect(within(screen.getByTestId('second')).queryByRole('group')).toBeNull();
    const said = spoken('polite').firstElementChild;
    rerender(view(true, latestClose));
    expect(spoken('polite').firstElementChild).toBe(said);
    const close = screen.getByRole('button', { name: 'Dismiss notice' });
    const closingButton = close;
    fireEvent.click(close);
    fireEvent.click(close);
    expect(latestClose).toHaveBeenCalledOnce();
    expect(oldClose).not.toHaveBeenCalled();
    expect(otherClose).not.toHaveBeenCalled();
    rerender(view(false));
    expect(screen.queryByRole('group', { name: 'Result' })).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
  });

  it('retains report time and announcement identity across an unmounted handoff gap', () => {
    fakeClock();
    const occurrence = createNoticeOccurrence();
    const shellClose = vi.fn();
    const editorClose = vi.fn();
    const view = (location: 'shell' | 'editor' | null) => (
      <>
        {location ? (
          <Notice
            key={location}
            occurrence={occurrence}
            kind="report"
            tone="good"
            title="Renamed"
            onClose={location === 'shell' ? shellClose : editorClose}
          >
            References were updated.
          </Notice>
        ) : null}
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view('shell'));
    const said = spoken('polite').firstElementChild;
    advance(2_000);
    rerender(view(null));
    expect(spoken('polite')).toBeEmptyDOMElement();
    advance(10 * REPORT_NOTICE_MS);
    expect(shellClose).not.toHaveBeenCalled();
    rerender(view('editor'));
    expect(spoken('polite').firstElementChild).toBe(said);
    advance(REPORT_NOTICE_MS - 2_001);
    expect(screen.getByRole('group', { name: 'Renamed' })).toBeVisible();
    advance(1);
    expect(screen.queryByRole('group', { name: 'Renamed' })).toBeNull();
    expect(editorClose).toHaveBeenCalledOnce();
    expect(shellClose).not.toHaveBeenCalled();
    expect(spoken('polite')).toBeEmptyDOMElement();
  });

  it('keeps elapsed time through an overlapping handoff and releases the departed owner’s hover', () => {
    fakeClock();
    const occurrence = createNoticeOccurrence();
    const closed = vi.fn();
    const view = (first: boolean) => (
      <>
        {first ? (
          <Notice occurrence={occurrence} kind="report" tone="info" title="Rename">
            Saved as a draft.
          </Notice>
        ) : null}
        <Notice occurrence={occurrence} kind="report" tone="info" title="Rename" onClose={closed}>
          Saved as a draft.
        </Notice>
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view(true));
    const said = spoken('polite').firstElementChild;
    advance(3_000);
    fireEvent.mouseEnter(screen.getByRole('group', { name: 'Rename' }));
    advance(10 * REPORT_NOTICE_MS);
    rerender(view(false));
    expect(screen.getAllByRole('group', { name: 'Rename' })).toHaveLength(1);
    expect(spoken('polite').firstElementChild).toBe(said);
    advance(2_999);
    expect(screen.getByRole('group', { name: 'Rename' })).toBeVisible();
    advance(1);
    expect(screen.queryByRole('group', { name: 'Rename' })).toBeNull();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('does not release a focused owner’s hold when another presentation attaches or detaches', () => {
    fakeClock();
    const occurrence = createNoticeOccurrence();
    const view = (overlap: boolean) => (
      <>
        <Notice occurrence={occurrence} kind="report" tone="good" title="Published">
          Version 4 is available.
        </Notice>
        {overlap ? (
          <Notice occurrence={occurrence} kind="report" tone="good" title="Published">
            Version 4 is available.
          </Notice>
        ) : null}
        <Button>Elsewhere</Button>
      </>
    );
    const { rerender } = render(view(false));
    advance(1_000);
    const close = screen.getByRole('button', { name: 'Dismiss notice' });
    fireEvent.focus(close);
    rerender(view(true));
    advance(10 * REPORT_NOTICE_MS);
    rerender(view(false));
    expect(screen.getByRole('group', { name: 'Published' })).toBeVisible();
    fireEvent.blur(close, { relatedTarget: screen.getByRole('button', { name: 'Elsewhere' }) });
    advance(4_999);
    expect(screen.getByRole('group', { name: 'Published' })).toBeVisible();
    advance(1);
    expect(screen.queryByRole('group', { name: 'Published' })).toBeNull();
  });

  it('uses one announcement node through StrictMode replay and one clock through remounts', async () => {
    fakeClock();
    const occurrence = createNoticeOccurrence();
    const closed = vi.fn();
    const additions = new Set<Node>();
    const observation = new MutationObserver((records) => {
      for (const record of records) {
        if (
          !(record.target instanceof Element) ||
          !record.target.hasAttribute('data-notice-channel')
        ) {
          continue;
        }
        for (const node of record.addedNodes) {
          if (node.nodeName === 'P') additions.add(node);
        }
      }
    });
    observation.observe(document.body, { childList: true, subtree: true });
    const view = (location: string) => (
      <StrictMode>
        <Notice
          key={location}
          occurrence={occurrence}
          kind="report"
          tone="good"
          title="Completed"
          onClose={closed}
        >
          The operation finished.
        </Notice>
        <NoticeAnnouncer />
      </StrictMode>
    );
    const { rerender } = render(view('first'));
    await act(() => Promise.resolve());
    const said = spoken('polite').firstElementChild;
    expect(additions.size).toBe(1);
    advance(2_000);
    rerender(view('second'));
    await act(() => Promise.resolve());
    expect(spoken('polite').firstElementChild).toBe(said);
    expect(additions.size).toBe(1);
    advance(3_999);
    expect(screen.getByRole('group', { name: 'Completed' })).toBeVisible();
    advance(1);
    expect(closed).toHaveBeenCalledOnce();
    expect(spoken('polite')).toBeEmptyDOMElement();
    observation.disconnect();
  });

  it('replaces changed live words, keeps unchanged words, and announces words returning after silence', () => {
    const occurrence = createNoticeOccurrence();
    const view = (words: string) => (
      <>
        <Notice occurrence={occurrence} kind="warning" aria-label="Result">
          {words}
        </Notice>
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view('First result.'));
    const first = spoken('polite').firstElementChild;
    rerender(view('First result.'));
    expect(spoken('polite').firstElementChild).toBe(first);
    rerender(view('Updated result.'));
    const updated = spoken('polite').firstElementChild;
    expect(updated).not.toBe(first);
    expect(updated).toHaveTextContent('Updated result.');
    rerender(view(''));
    expect(spoken('polite')).toBeEmptyDOMElement();
    rerender(view('Updated result.'));
    expect(spoken('polite').firstElementChild).not.toBe(updated);
    expect(spoken('polite')).toHaveTextContent('Updated result.');
  });

  it('updates prose changed inside a child without resetting time for child-control changes', async () => {
    fakeClock();
    function Body() {
      const [updated, setUpdated] = useState(false);
      const [busy, setBusy] = useState(false);
      return (
        <>
          <p>{updated ? 'Second result.' : 'First result.'}</p>
          <Button onClick={() => setUpdated(true)}>Update words</Button>
          <Button onClick={() => setBusy(true)}>{busy ? 'Working…' : 'Work'}</Button>
        </>
      );
    }
    render(
      <>
        <Notice kind="report" tone="good" title="Result">
          <Body />
        </Notice>
        <NoticeAnnouncer />
      </>,
    );
    advance(4_000);
    fireEvent.click(screen.getByRole('button', { name: 'Update words' }));
    await act(() => Promise.resolve());
    expect(spoken('polite')).toHaveTextContent('Result. Second result.');
    const said = spoken('polite').firstElementChild;
    advance(4_000);
    fireEvent.click(screen.getByRole('button', { name: 'Work' }));
    await act(() => Promise.resolve());
    expect(spoken('polite').firstElementChild).toBe(said);
    advance(1_999);
    expect(screen.getByRole('group', { name: 'Result' })).toBeVisible();
    advance(1);
    expect(screen.queryByRole('group', { name: 'Result' })).toBeNull();
  });

  it('gives a new occurrence its full report time without requiring a new React key', () => {
    fakeClock();
    const first = createNoticeOccurrence();
    const next = createNoticeOccurrence();
    const closed = vi.fn();
    const view = (occurrence: typeof first) => (
      <>
        <Notice occurrence={occurrence} kind="report" tone="good" title="Saved" onClose={closed}>
          The draft is saved.
        </Notice>
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view(first));
    const said = spoken('polite').firstElementChild;
    advance(5_000);
    rerender(view(next));
    expect(spoken('polite').firstElementChild).not.toBe(said);
    advance(REPORT_NOTICE_MS - 1);
    expect(screen.getByRole('group', { name: 'Saved' })).toBeVisible();
    advance(1);
    expect(screen.queryByRole('group', { name: 'Saved' })).toBeNull();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('keeps a press tracked when a report moves between owners during that press', () => {
    fakeClock();
    const occurrence = createNoticeOccurrence();
    const closed = vi.fn();
    const view = (location: string) => (
      <>
        <Notice
          key={location}
          occurrence={occurrence}
          kind="report"
          tone="good"
          title="Rename"
          onClose={closed}
        >
          Updated references.
        </Notice>
        <Button>Done</Button>
      </>
    );
    const { rerender } = render(view('page'));
    advance(REPORT_NOTICE_MS - 1);
    const done = screen.getByRole('button', { name: 'Done' });
    pressOn(done);
    rerender(view('editor'));
    advance(10);
    expect(screen.getByRole('group', { name: 'Rename' })).toBeVisible();
    let presentAtClick = false;
    done.addEventListener('click', () => {
      presentAtClick = document.querySelector('[data-notice]') !== null;
    });
    releaseOn(done);
    fireEvent.click(done);
    expect(presentAtClick).toBe(true);
    advance(1);
    expect(screen.queryByRole('group', { name: 'Rename' })).toBeNull();
    expect(closed).toHaveBeenCalledOnce();
  });

  it('releases timers and announcement entries on unmount, retaining only the idle lifetime', () => {
    fakeClock();
    const occurrence = createNoticeOccurrence();
    const closed = vi.fn();
    const view = (
      <>
        <Notice occurrence={occurrence} kind="report" tone="good" title="Finished" onClose={closed}>
          Work is complete.
        </Notice>
        <NoticeAnnouncer />
      </>
    );
    const first = render(view);
    advance(2_000);
    first.unmount();
    expect(document.querySelector('[data-notice-announcer]')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    advance(10 * REPORT_NOTICE_MS);
    expect(closed).not.toHaveBeenCalled();
    const second = render(view);
    advance(3_999);
    expect(screen.getByRole('group', { name: 'Finished' })).toBeVisible();
    advance(1);
    expect(closed).toHaveBeenCalledOnce();
    second.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

/**
 * jsdom 30's selector engine recognizes :modal but silently returns false; its dialog stand-in
 * has no top layer. Model only the selector's modal membership for these routing tests. This
 * deliberately establishes no native inertness, focus containment or screen-reader behavior.
 */
function standInForModalMembership(): void {
  const matches = Element.prototype.matches;
  vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
    this: Element,
    selector: string,
  ) {
    if (selector === ':modal') {
      return (
        this instanceof HTMLDialogElement && this.open && this.getAttribute('aria-modal') === 'true'
      );
    }
    return matches.call(this, selector);
  });
}

describe('Notice shared announcement route', () => {
  it('does not present or announce hidden, aria-hidden, inert or CSS-hidden owners', async () => {
    const occurrence = createNoticeOccurrence();
    const view = (step: number) => (
      <>
        <section
          hidden={step < 1}
          aria-hidden={step < 2 ? 'true' : undefined}
          inert={step < 3}
          style={{ display: step < 4 ? 'none' : undefined }}
        >
          <Notice occurrence={occurrence} kind="warning" title="Unavailable">
            Gateway unavailable.
          </Notice>
        </section>
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view(0));
    for (let step = 0; step < 4; step += 1) {
      rerender(view(step));
      await act(() => Promise.resolve());
      expect(document.querySelector('[data-notice]')).toBeNull();
      expect(spoken('polite')).toBeEmptyDOMElement();
    }
    rerender(view(4));
    await waitFor(() => expect(screen.getByRole('group', { name: 'Unavailable' })).toBeVisible());
    expect(spoken('polite')).toHaveTextContent('Unavailable. Gateway unavailable.');
  });

  it('does not publish a box hidden by its own CSS and lets an exposed owner take over', async () => {
    const occurrence = createNoticeOccurrence();
    const view = (hidden: boolean) => (
      <>
        <style>{'.notice-test-hidden { display: none; }'}</style>
        <section data-testid="css-owner">
          <Notice
            occurrence={occurrence}
            kind="warning"
            {...(hidden ? { className: 'notice-test-hidden' } : {})}
            title="CSS result"
          >
            Current words.
          </Notice>
        </section>
        <section data-testid="visible-owner">
          <Notice occurrence={occurrence} kind="warning" title="CSS result">
            Current words.
          </Notice>
        </section>
        <Notice kind="error" className="notice-test-hidden" title="Hidden error">
          These words must not be announced.
        </Notice>
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view(true));
    await waitFor(() =>
      expect(within(screen.getByTestId('visible-owner')).getByRole('group')).toBeVisible(),
    );
    expect(within(screen.getByTestId('css-owner')).queryByRole('group')).toBeNull();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(spoken('polite').children).toHaveLength(1);
    const said = spoken('polite').firstElementChild;
    rerender(view(false));
    await waitFor(() =>
      expect(within(screen.getByTestId('css-owner')).getByRole('group')).toBeVisible(),
    );
    expect(within(screen.getByTestId('visible-owner')).queryByRole('group')).toBeNull();
    expect(spoken('polite').firstElementChild).toBe(said);
  });

  it('excludes hidden prose and controls without silencing visible prose', () => {
    render(
      <>
        <Notice kind="warning" title="Visible">
          <p>Readable words.</p>
          <span hidden>Hidden words.</span>
          <span inert>Inert words.</span>
          <span style={{ display: 'none' }}>CSS-hidden words.</span>
          <span style={{ visibility: 'hidden' }}>Invisible words.</span>
          <Button>Operate</Button>
        </Notice>
        <NoticeAnnouncer />
      </>,
    );
    expect(spoken('polite').textContent).toBe('Visible. Readable words.');
  });

  it('moves one stable host into a modal and back without replacing unchanged speech or focus', async () => {
    // This exercises controlled modal membership, not native top-layer inertness or speech.
    standInForModalMembership();
    const occurrence = createNoticeOccurrence();
    const closed = vi.fn();
    const view = (open: boolean) => (
      <>
        <Button>Open editor</Button>
        <section data-testid="page">
          <Notice occurrence={occurrence} kind="warning" title="Rename" onClose={closed}>
            Review updated references.
          </Notice>
        </section>
        <Dialog open={open} title="Editor" onClose={() => undefined}>
          <Notice occurrence={occurrence} kind="warning" title="Rename" onClose={closed}>
            Review updated references.
          </Notice>
        </Dialog>
        <NoticeAnnouncer />
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view(false));
    const host = document.querySelector('[data-notice-announcer]');
    const said = spoken('polite').firstElementChild;
    act(() => screen.getByRole('button', { name: 'Open editor' }).focus());
    rerender(view(true));
    const modal = screen.getByRole('dialog', { name: 'Editor' });
    await waitFor(() => expect(modal).toContainElement(host as HTMLElement));
    await waitFor(() => expect(within(modal).getByRole('group', { name: 'Rename' })).toBeVisible());
    expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
    expect(within(screen.getByTestId('page')).queryByRole('group')).toBeNull();
    expect(spoken('polite').firstElementChild).toBe(said);
    expect(within(modal).getByRole('heading', { name: 'Editor' })).toHaveFocus();
    await waitFor(() => expect(spoken('polite')).toHaveAttribute('aria-live', 'polite'));
    rerender(view(false));
    await waitFor(() =>
      expect(
        within(screen.getByTestId('page')).getByRole('group', { name: 'Rename' }),
      ).toBeVisible(),
    );
    expect(modal).not.toContainElement(host as HTMLElement);
    expect(document.querySelector('[data-notice-announcer]')).toBe(host);
    expect(spoken('polite').firstElementChild).toBe(said);
    expect(screen.getByRole('button', { name: 'Open editor' })).toHaveFocus();
    expect(closed).not.toHaveBeenCalled();
  });

  it('routes to the active modal in opening order, excludes background errors, and returns on close', async () => {
    standInForModalMembership();
    const view = (upper: boolean) => (
      <>
        {/* Deliberately before the first-opened modal in DOM order. */}
        <Dialog open={upper} title="Upper" onClose={() => undefined}>
          <Notice kind="error" title="Upper failure">
            Retry upper.
          </Notice>
        </Dialog>
        <Dialog open title="Lower" onClose={() => undefined}>
          <Notice kind="error" title="Lower failure">
            Retry lower.
          </Notice>
        </Dialog>
        <Notice kind="error" title="Background failure">
          Retry background.
        </Notice>
        <NoticeAnnouncer />
      </>
    );
    const { rerender } = render(view(false));
    const lower = screen.getByRole('dialog', { name: 'Lower' });
    await waitFor(() =>
      expect(spoken('assertive')).toHaveTextContent('Lower failure. Retry lower.'),
    );
    const host = document.querySelector('[data-notice-announcer]');
    const lowerWords = spoken('assertive').firstElementChild;
    expect(lower).toContainElement(host as HTMLElement);
    expect(spoken('assertive')).not.toHaveTextContent('Background');
    rerender(view(true));
    const upper = screen.getByRole('dialog', { name: 'Upper' });
    await waitFor(() => expect(upper).toContainElement(host as HTMLElement));
    await waitFor(() =>
      expect(spoken('assertive').textContent).toBe('Upper failure. Retry upper.'),
    );
    expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
    expect(within(lower).queryByRole('group')).toBeNull();
    rerender(view(false));
    await waitFor(() => expect(lower).toContainElement(host as HTMLElement));
    await waitFor(() => expect(spoken('assertive').firstElementChild).toBe(lowerWords));
    expect(spoken('assertive')).not.toHaveTextContent('Upper failure');
    expect(spoken('assertive')).not.toHaveTextContent('Background failure');
  });

  it('keeps the route outside a modeless dialog', () => {
    render(
      <>
        <dialog open aria-modal="false" aria-label="Modeless">
          <Notice kind="warning" title="Inside">
            Modeless notice.
          </Notice>
        </dialog>
        <Notice kind="warning" title="Outside">
          Page notice.
        </Notice>
        <NoticeAnnouncer />
      </>,
    );
    const dialog = screen.getByRole('dialog', { name: 'Modeless' });
    expect(dialog).not.toContainElement(document.querySelector('[data-notice-announcer]'));
    expect(screen.getAllByRole('group')).toHaveLength(2);
    expect(spoken('polite').children).toHaveLength(2);
  });
});
