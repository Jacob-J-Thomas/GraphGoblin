import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Dialog, NoticeAnnouncer } from '../components/ui/index.js';
import { UpdateToast } from './UpdateToast.js';
import { usePwaStore } from './store.js';

afterEach(() =>
  usePwaStore.setState({
    needRefresh: false,
    applyUpdate: undefined,
    offlineReady: false,
    applying: false,
    blockedReason: undefined,
  }),
);

describe('guarded update notice', () => {
  it('keeps a vetoed update actionable with a clear reason, then applies only on retry', async () => {
    const user = userEvent.setup();
    const apply = vi.fn(() => {
      usePwaStore.getState().setUpdateBlocked('Voice is still pending in another tab.');
      return Promise.resolve(false);
    });
    render(<UpdateToast />);
    act(() => usePwaStore.getState().promptUpdate(apply));
    await user.click(screen.getByRole('button', { name: 'Update' }));
    expect(await screen.findByText('Voice is still pending in another tab.')).toBeInTheDocument();
    expect(screen.getByText('A new version is available')).toBeInTheDocument();
    const success = vi.fn(() => Promise.resolve(true));
    act(() => usePwaStore.getState().promptUpdate(success));
    await user.click(screen.getByRole('button', { name: 'Update' }));
    expect(screen.queryByText('A new version is available')).not.toBeInTheDocument();
    expect(success).toHaveBeenCalledTimes(1);
  });

  it('holds repeat clicks while checking and restores the prompt after an unexpected failure', async () => {
    let reject!: (error: Error) => void;
    const apply = vi.fn(
      () =>
        new Promise<boolean>((_resolve, fail) => {
          reject = fail;
        }),
    );
    act(() => usePwaStore.getState().promptUpdate(apply));
    render(<UpdateToast />);
    act(() => {
      usePwaStore.getState().confirm();
      usePwaStore.getState().confirm();
    });
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
    expect(apply).toHaveBeenCalledTimes(1);
    await act(async () => {
      reject(new Error('worker unavailable'));
      await Promise.resolve();
    });
    expect(screen.getByText('The update could not be checked. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled();
  });

  it('keeps later update prompts when an older async apply settles', async () => {
    let finish!: (accepted: boolean) => void;
    usePwaStore.getState().promptUpdate(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    usePwaStore.getState().confirm();
    const next = vi.fn();
    usePwaStore.getState().promptUpdate(next);
    finish(true);
    await Promise.resolve();
    expect(usePwaStore.getState().applyUpdate).toBe(next);
    expect(usePwaStore.getState().needRefresh).toBe(true);
    usePwaStore.getState().promptUpdate(() => {
      throw new Error('failed');
    });
    usePwaStore.getState().confirm();
    expect(usePwaStore.getState().blockedReason).toContain('could not be checked');
  });
});

describe('shared Update/Later presentation', () => {
  const advance = (milliseconds: number) => act(() => vi.advanceTimersByTimeAsync(milliseconds));
  const notice = () => screen.getByRole('group', { name: 'Update available' });
  const announcement = () => document.querySelector('[data-notice-channel="polite"] p');
  function view() {
    return render(
      <>
        <button type="button">Workspace action</button>
        <UpdateToast />
        <NoticeAnnouncer />
      </>,
    );
  }
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('keeps Update/Later untimed with no close control and the existing highlight placement', async () => {
    const apply = vi.fn(() => true);
    act(() => usePwaStore.getState().promptUpdate(apply));
    view();
    await advance(1);
    const words = announcement();
    const snapshot = usePwaStore.getState();
    expect(notice()).toHaveAttribute('data-notice', 'decision');
    expect(
      within(notice()).queryByRole('button', { name: 'Dismiss notice' }),
    ).not.toBeInTheDocument();
    expect(notice()).toHaveClass(
      'fixed',
      'right-6',
      'bottom-6',
      'max-sm:inset-x-4',
      'max-sm:bottom-4',
    );
    expect(notice()).toHaveClass('before:bg-accent-highlight', 'before:glow-highlight-edge');
    expect(notice().querySelector('span[aria-hidden="true"]')).toHaveClass(
      'rounded-full',
      'bg-accent-highlight',
    );
    await advance(60_000);
    expect(notice()).toBeVisible();
    expect(announcement()).toBe(words);
    expect(usePwaStore.getState()).toBe(snapshot);
    expect(apply).not.toHaveBeenCalled();
    expect(notice().querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull();
    expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
    expect(document.querySelectorAll('[data-notice-channel="polite"] p')).toHaveLength(1);
    expect(document.querySelectorAll('[data-notice-channel="assertive"] p')).toHaveLength(0);
  });

  it('announces one prompt, excludes checking controls, and keeps a veto reason actionable', async () => {
    let finish!: (accepted: boolean) => void;
    const apply = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    act(() => usePwaStore.getState().promptUpdate(apply));
    view();
    await advance(1);
    const words = announcement();
    expect(words).toHaveTextContent('A new version is available');
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await advance(1);
    expect(screen.getByRole('button', { name: 'Checking…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Later' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Checking…' }));
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(apply).toHaveBeenCalledTimes(1);
    expect(usePwaStore.getState().needRefresh).toBe(true);
    expect(announcement()).toBe(words);
    expect(document.querySelector('[data-notice-announcer]')).not.toHaveTextContent('Checking');
    await act(async () => {
      usePwaStore.getState().setUpdateBlocked('Voice is still pending in another tab.');
      finish(false);
      await Promise.resolve();
    });
    await advance(1);
    expect(within(notice()).getByText('Voice is still pending in another tab.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Update' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Later' })).toBeEnabled();
    expect(document.querySelectorAll('[data-notice-channel="polite"] p')).toHaveLength(1);
    expect(announcement()).toHaveTextContent('Voice is still pending in another tab.');
    await advance(12_000);
    expect(within(notice()).getByText('Voice is still pending in another tab.')).toBeVisible();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('lets the keyboard choose Later without applying, and restores the preceding workspace focus', async () => {
    vi.useRealTimers();
    const user = userEvent.setup();
    const apply = vi.fn(() => true);
    act(() => usePwaStore.getState().promptUpdate(apply));
    view();
    const workspace = screen.getByRole('button', { name: 'Workspace action' });
    act(() => workspace.focus());
    await user.tab();
    expect(screen.getByRole('button', { name: 'Update' })).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Later' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('group', { name: 'Update available' })).not.toBeInTheDocument();
    expect(usePwaStore.getState().needRefresh).toBe(false);
    expect(usePwaStore.getState().applyUpdate).toBe(apply);
    expect(apply).not.toHaveBeenCalled();
    expect(workspace).toHaveFocus();
    expect(document.querySelector('[data-notice-announcer]')?.textContent).toBe('');
  });

  it('applies only the explicit Update choice and restores focus when the fake apply does not reload', async () => {
    vi.useRealTimers();
    const user = userEvent.setup();
    const apply = vi.fn(() => true);
    act(() => usePwaStore.getState().promptUpdate(apply));
    view();
    const workspace = screen.getByRole('button', { name: 'Workspace action' });
    act(() => workspace.focus());
    await user.tab();
    await user.keyboard('{Enter}');
    expect(apply).toHaveBeenCalledTimes(1);
    expect(usePwaStore.getState().needRefresh).toBe(false);
    expect(usePwaStore.getState().applyUpdate).toBeUndefined();
    expect(screen.queryByRole('group', { name: 'Update available' })).not.toBeInTheDocument();
    expect(workspace).toHaveFocus();
  });

  it('does not steal focus when a prompt arrives or when an apply settles after focus left', async () => {
    let finish!: (accepted: boolean) => void;
    const apply = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    view();
    const workspace = screen.getByRole('button', { name: 'Workspace action' });
    act(() => workspace.focus());
    act(() => usePwaStore.getState().promptUpdate(apply));
    expect(workspace).toHaveFocus();
    act(() => screen.getByRole('button', { name: 'Update' }).focus());
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    act(() => workspace.focus());
    await act(async () => {
      finish(true);
      await Promise.resolve();
    });
    expect(workspace).toHaveFocus();
    expect(screen.queryByRole('group', { name: 'Update available' })).not.toBeInTheDocument();
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('keeps one occurrence on rerender and creates a new same-text prompt after Later', async () => {
    const apply = vi.fn(() => true);
    act(() => usePwaStore.getState().promptUpdate(apply));
    const rendered = view();
    await advance(1);
    const words = announcement();
    rendered.rerender(
      <>
        <button type="button">Workspace action</button>
        <UpdateToast />
        <NoticeAnnouncer />
      </>,
    );
    await advance(1);
    expect(announcement()).toBe(words);
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(words?.isConnected).toBe(false);
    act(() => usePwaStore.getState().promptUpdate(apply));
    await advance(1);
    expect(notice()).toBeVisible();
    expect(announcement()).toHaveTextContent('A new version is available');
    expect(announcement()).not.toBe(words);
    expect(apply).not.toHaveBeenCalled();
  });

  it('keeps the new worker prompt when the older apply resolves and applies only the new explicit choice', async () => {
    let finish!: (accepted: boolean) => void;
    const older = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          finish = resolve;
        }),
    );
    act(() => usePwaStore.getState().promptUpdate(older));
    view();
    await advance(1);
    const oldWords = announcement();
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    const next = vi.fn(() => true);
    act(() => usePwaStore.getState().promptUpdate(next));
    await advance(1);
    const newWords = announcement();
    expect(newWords).not.toBe(oldWords);
    await act(async () => {
      finish(true);
      await Promise.resolve();
    });
    expect(notice()).toBeVisible();
    expect(usePwaStore.getState().applyUpdate).toBe(next);
    expect(announcement()).toBe(newWords);
    expect(next).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    expect(next).toHaveBeenCalledTimes(1);
    expect(older).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('group', { name: 'Update available' })).not.toBeInTheDocument();
  });

  it('retains the prompt and its announcement identity through a modal presentation handoff', async () => {
    // Modal membership is controlled here; native browser/screen-reader routing is separate QA.
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, 'matches').mockImplementation(function (this: Element, selector) {
      if (selector === ':modal')
        return (
          this instanceof HTMLDialogElement &&
          this.open &&
          this.getAttribute('aria-modal') === 'true'
        );
      return matches.call(this, selector);
    });
    function Harness() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            Inspect
          </button>
          <UpdateToast />
          {open ? (
            <Dialog open title="Inspect work" onClose={() => setOpen(false)}>
              <p>Workspace details</p>
            </Dialog>
          ) : null}
          <NoticeAnnouncer />
        </>
      );
    }
    const apply = vi.fn(() => true);
    act(() => usePwaStore.getState().promptUpdate(apply));
    const snapshot = usePwaStore.getState();
    render(<Harness />);
    await advance(1);
    const words = announcement();
    const inspect = screen.getByRole('button', { name: 'Inspect' });
    act(() => inspect.focus());
    fireEvent.click(inspect);
    await advance(1);
    const dialog = screen.getByRole('dialog', { name: 'Inspect work' });
    expect(dialog).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Update available' })).not.toBeInTheDocument();
    expect(announcement()).toBeNull();
    await advance(12_000);
    expect(usePwaStore.getState()).toBe(snapshot);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await advance(2);
    expect(notice()).toBeVisible();
    expect(announcement()).toBe(words);
    expect(inspect).toHaveFocus();
    expect(apply).not.toHaveBeenCalled();
    expect(usePwaStore.getState()).toBe(snapshot);
    expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
  });
});
