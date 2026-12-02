import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { MouseEvent } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Button } from './button.js';
import { NoticeAnnouncer } from './notice-announcer.js';
import { createNoticeOccurrence, Notice, REPORT_NOTICE_MS } from './notice.js';

const spoken = () => document.querySelector('[data-notice-channel="polite"]')!;
const close = () => screen.getByRole('button', { name: 'Dismiss suggestion' });
afterEach(() => {
  vi.useRealTimers();
});

describe('Notice close input gate (#626)', () => {
  it.each([
    ['displayed unavailable', true, true],
    ['live unavailable', false, false],
    ['both unavailable', true, false],
  ] as const)(
    'refuses %s without sealing dismissal, moving focus or changing speech',
    async (_, unavailable, live) => {
      const user = userEvent.setup();
      const closed = vi.fn();
      const occurrence = createNoticeOccurrence();
      const shown = (blocked: boolean, ready: boolean) => (
        <>
          <Notice
            kind="warning"
            occurrence={occurrence}
            title="Suggestion"
            closeLabel="Dismiss suggestion"
            closeGate={{
              unavailable: blocked,
              gesture: blocked ? 'settling' : undefined,
              canClose: () => ready,
            }}
            onClose={closed}
          >
            Optional suggestion.
          </Notice>
          <Button>After</Button>
          <NoticeAnnouncer />
        </>
      );
      const view = render(shown(unavailable, live));
      const button = close();
      const said = spoken().firstElementChild;
      act(() => button.focus());
      expect(button).toBeEnabled();
      expect(button).not.toHaveClass('pointer-events-none');
      if (unavailable) {
        expect(button).toHaveAttribute('aria-disabled', 'true');
        expect(button).toHaveAttribute('data-gesture', 'settling');
      } else {
        expect(button).not.toHaveAttribute('aria-disabled');
        expect(button).not.toHaveAttribute('data-gesture');
      }
      fireEvent.click(button, { detail: 1 });
      await user.keyboard('{Enter}');
      await user.keyboard('[Space]');
      expect(closed).not.toHaveBeenCalled();
      expect(close()).toBe(button);
      expect(button).toHaveFocus();
      expect(spoken().firstElementChild).toBe(said);
      expect(spoken().children).toHaveLength(1);
      view.rerender(shown(false, true));
      expect(close()).toBe(button);
      fireEvent.click(button);
      expect(closed).toHaveBeenCalledOnce();
      expect(screen.queryByRole('group', { name: 'Suggestion' })).toBeNull();
      expect(spoken()).toBeEmptyDOMElement();
      expect(screen.getByRole('button', { name: 'After' })).toHaveFocus();
    },
  );

  it.each([0, 1, 2])(
    'passes click detail %s before removing the box, after sealing the occurrence',
    (detail) => {
      const occurrence = createNoticeOccurrence();
      const calls: { detail: number | undefined; attached: boolean }[] = [];
      const closed = (event?: MouseEvent<HTMLButtonElement>) => {
        calls.push({ detail: event?.detail, attached: !!event?.currentTarget.isConnected });
        // A second delivery cannot run either callback again, even before the first one returns.
        fireEvent.click(button);
        screen.getByRole('button', { name: 'Canvas focus' }).focus();
      };
      const otherClosed = vi.fn();
      const shown = (first: boolean) => (
        <>
          {first ? (
            <Notice
              kind="warning"
              title="Suggestion"
              occurrence={occurrence}
              closeLabel="Dismiss suggestion"
              onClose={closed}
            >
              Optional.
            </Notice>
          ) : null}
          <Notice kind="warning" title="Suggestion" occurrence={occurrence} onClose={otherClosed}>
            Optional.
          </Notice>
          <Button>Canvas focus</Button>
          <NoticeAnnouncer />
        </>
      );
      const view = render(shown(true));
      const button = close();
      act(() => button.focus());
      fireEvent.click(button, { detail });
      expect(calls).toEqual([{ detail, attached: true }]);
      expect(otherClosed).not.toHaveBeenCalled();
      expect(screen.getByRole('button', { name: 'Canvas focus' })).toHaveFocus();
      expect(spoken()).toBeEmptyDOMElement();
      view.rerender(shown(false));
      expect(screen.queryByRole('group', { name: 'Suggestion' })).toBeNull();
      expect(otherClosed).not.toHaveBeenCalled();
    },
  );

  it('leaves default close naming and focus behavior intact and never adds a decision close', () => {
    render(
      <>
        <Notice kind="warning" title="Ordinary">
          Warning.
        </Notice>
        <Notice kind="decision" tone="warn" title="Required" actions={<Button>Choose</Button>}>
          Choose before continuing.
        </Notice>
      </>,
    );
    const ordinary = screen.getByRole('group', { name: 'Ordinary' });
    const button = within(ordinary).getByRole('button', { name: 'Dismiss notice' });
    expect(button).not.toHaveAttribute('aria-disabled');
    expect(button).not.toHaveAttribute('data-gesture');
    expect(
      within(screen.getByRole('group', { name: 'Required' })).getAllByRole('button'),
    ).toHaveLength(1);
    act(() => button.focus());
    fireEvent.click(button);
    expect(screen.getByRole('button', { name: 'Choose' })).toHaveFocus();
  });

  it('passes no click for report expiry and leaves its clock independent of a temporary input gate', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const input: (number | undefined)[] = [];
    render(
      <>
        <Notice
          kind="report"
          tone="good"
          title="Completed"
          closeGate={{ unavailable: true, gesture: 'panning', canClose: () => false }}
          onClose={(event) => input.push(event?.detail)}
        >
          Done.
        </Notice>
        <Button>Elsewhere</Button>
        <NoticeAnnouncer />
      </>,
    );
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    act(() => elsewhere.focus());
    act(() => {
      vi.advanceTimersByTime(REPORT_NOTICE_MS - 1);
    });
    expect(screen.getByRole('group', { name: 'Completed' })).toBeVisible();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.queryByRole('group', { name: 'Completed' })).toBeNull();
    expect(input).toEqual([undefined]);
    expect(elsewhere).toHaveFocus();
    expect(spoken()).toBeEmptyDOMElement();
  });
});
