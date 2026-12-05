import { act, cleanup, render, screen, within, type RenderResult } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary.js';
import { NoticeAnnouncer, REPORT_NOTICE_MS } from './ui/index.js';

const TITLE = 'This screen failed to render';

/** What the screen throws while it renders, or undefined once it is fixed. */
let failure: string | undefined;
function Fragile() {
  if (failure !== undefined) throw new Error(failure);
  return <p>recovered</p>;
}

function renderScreen() {
  return render(
    <ErrorBoundary>
      <Fragile />
    </ErrorBoundary>,
  );
}

/** The words the shared announcer holds at one politeness. */
function announced(announcer: RenderResult, politeness: 'polite' | 'assertive'): string {
  return announcer.container.querySelector(`[aria-live="${politeness}"]`)?.textContent ?? '';
}

function failureNotice(): HTMLElement {
  return screen.getByRole('group', { name: TITLE });
}

function dismiss(notice: HTMLElement): HTMLElement {
  return within(notice).getByRole('button', { name: 'Dismiss notice' });
}

beforeEach(() => {
  failure = 'replay exploded';
  // React and the boundary both report a caught render error to the console.
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('ErrorBoundary', () => {
  it('shows the error as a notice in place of the screen and retries on request', async () => {
    const announcer = render(<NoticeAnnouncer />);
    renderScreen();
    const notice = failureNotice();
    expect(within(notice).getByText('replay exploded')).toBeInTheDocument();
    expect(screen.queryByText('recovered')).not.toBeInTheDocument();
    // What failed is said once, assertively; Try again is a control beside it, not read out.
    expect(announced(announcer, 'assertive')).toBe(`${TITLE}. replay exploded`);
    expect(announced(announcer, 'polite')).toBe('');
    failure = undefined;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(screen.getByText('recovered')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: TITLE })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(announced(announcer, 'assertive')).toBe('');
  });

  it('closes the notice without retrying or resetting, and keeps Try again', async () => {
    const announcer = render(<NoticeAnnouncer />);
    renderScreen();
    const notice = failureNotice();
    // Fixed now: the screen would render if closing the notice retried it.
    failure = undefined;
    await userEvent.click(dismiss(notice));

    expect(notice).not.toBeInTheDocument();
    expect(screen.queryByText('replay exploded')).not.toBeInTheDocument();
    expect(screen.queryByText('recovered')).not.toBeInTheDocument();
    expect(announced(announcer, 'assertive')).toBe('');
    expect(announced(announcer, 'polite')).toBe('');
    expect(document.body).not.toHaveTextContent(/dismissed/i);
    // Focus moves from the × to the action that remains, the one control left.
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(retry).toHaveFocus();
    expect(screen.getAllByRole('button')).toHaveLength(1);

    await userEvent.click(retry);
    expect(screen.getByText('recovered')).toBeInTheDocument();
  });

  it('shows a failure after Try again as a new notice, though the last was closed', async () => {
    const announcer = render(<NoticeAnnouncer />);
    renderScreen();
    await userEvent.click(dismiss(failureNotice()));
    expect(screen.queryByRole('group', { name: TITLE })).not.toBeInTheDocument();

    // The screen fails again, in the same words: a new failure, shown and said afresh.
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(within(failureNotice()).getByText('replay exploded')).toBeInTheDocument();
    expect(announced(announcer, 'assertive')).toBe(`${TITLE}. replay exploded`);
    expect(screen.getAllByRole('button', { name: 'Try again' })).toHaveLength(1);
  });

  it('keeps the error notice until it is closed: no time removes it', () => {
    vi.useFakeTimers();
    renderScreen();
    act(() => {
      vi.advanceTimersByTime(REPORT_NOTICE_MS * 3);
    });
    expect(within(failureNotice()).getByText('replay exploded')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('contains the failure to its screen and clears it when the route remounts', async () => {
    const shell = (route: string) => (
      <>
        <nav aria-label="Main">
          <a href="#loops">Loops</a>
        </nav>
        <ErrorBoundary key={route}>
          <Fragile />
        </ErrorBoundary>
      </>
    );
    const view = render(shell('/runs/a'));
    await userEvent.click(dismiss(failureNotice()));
    expect(screen.getByRole('link', { name: 'Loops' })).toBeInTheDocument();

    // Another route that fails as well shows its own notice.
    view.rerender(shell('/runs/b'));
    expect(within(failureNotice()).getByText('replay exploded')).toBeInTheDocument();

    failure = undefined;
    view.rerender(shell('/loops'));
    expect(screen.getByText('recovered')).toBeInTheDocument();
    expect(screen.queryByRole('group', { name: TITLE })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Loops' })).toBeInTheDocument();
  });
});
