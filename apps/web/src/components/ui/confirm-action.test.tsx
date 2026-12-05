import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmAction } from './confirm-action.js';
import { NoticeAnnouncer } from './notice-announcer.js';

type Politeness = 'polite' | 'assertive';
/** What the one shared notice announcer holds at a politeness: a node per announcement. */
const announcements = (politeness: Politeness) =>
  Array.from(
    document.querySelector(`[data-notice-announcer] [aria-live="${politeness}"]`)!.children,
  );
const said = (politeness: Politeness) =>
  announcements(politeness).map((announcement) => announcement.textContent);
/** A ConfirmAction's failure notice, named by its title. */
const failureNotice = (name: string) =>
  screen.getByRole('group', { name: `Could not delete “${name}”.` });
const closeOf = (notice: HTMLElement) =>
  within(notice).getByRole('button', { name: 'Dismiss notice' });

describe('ConfirmAction', () => {
  describe('icon-only opener', () => {
    const resolved = () => Promise.resolve();

    it('leaves the labelled default opener unchanged without an icon trigger', () => {
      render(
        <>
          <ConfirmAction name="nightly" consequences="Gone." onConfirm={resolved} />
          <ConfirmAction
            name="recording 1"
            accessibleName="Remove recording 1"
            triggerLabel="Remove"
            consequences="Gone."
            onConfirm={resolved}
          />
        </>,
      );
      for (const [name, label] of [
        ['Delete nightly', 'Delete'],
        ['Remove recording 1', 'Remove'],
      ] as const) {
        const trigger = screen.getByRole('button', { name });
        expect(trigger).toHaveTextContent(label);
        expect(trigger).toHaveClass('h-8', 'pointer-coarse:h-11', 'bg-danger-subtle');
        expect(trigger).not.toHaveClass('size-8');
        expect(trigger.querySelectorAll('svg')).toHaveLength(1);
        expect(trigger.querySelector('[data-icon="trash"]')).not.toBeNull();
      }
    });

    it('draws only the named icon, stays in the tab order and opens the same modal', async () => {
      const user = userEvent.setup();
      const confirm = vi.fn(resolved);
      render(
        <>
          <button type="button">Before</button>
          <ConfirmAction
            name="recording"
            accessibleName="Discard recording"
            iconTrigger="close"
            consequences={<p>Nothing is kept.</p>}
            onConfirm={confirm}
          />
        </>,
      );
      const trigger = screen.getByRole('button', { name: 'Discard recording' });
      expect(trigger.textContent).toBe('');
      expect(trigger.querySelectorAll('svg')).toHaveLength(1);
      expect(trigger.querySelector('[data-icon="close"]')).not.toBeNull();
      expect(trigger).toHaveAttribute('type', 'button');
      expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
      // The shared square icon button: 32 px, 44 px on coarse pointers, the usual focus ring.
      expect(trigger).toHaveClass(
        'size-8',
        'pointer-coarse:size-11',
        'bg-danger-subtle',
        'focus-visible:outline-2',
      );
      expect(trigger).not.toHaveClass('h-8');
      expect(trigger).not.toHaveAttribute('tabindex');
      await user.tab();
      await user.tab();
      expect(trigger).toHaveFocus();
      await user.keyboard('{Enter}');
      const dialog = screen.getByRole('alertdialog', { name: 'Delete “recording”?' });
      expect(dialog).toHaveAccessibleDescription('Nothing is kept. This cannot be undone.');
      const keep = screen.getByRole('button', { name: 'Keep' });
      const confirmButton = screen.getByRole('button', { name: 'Confirm delete recording' });
      expect(keep).toHaveFocus();
      // Only the opener changed: the confirmation keeps the action's own control.
      expect(confirmButton).toHaveTextContent('Confirm delete');
      expect(confirmButton.querySelector('[data-icon="trash"]')).not.toBeNull();
      fireEvent.keyDown(dialog, { key: 'Tab' });
      expect(confirmButton).toHaveFocus();
      fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
      expect(keep).toHaveFocus();
      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      fireEvent(dialog, escape);
      expect(escape.defaultPrevented).toBe(false);
      fireEvent(dialog, new Event('cancel', { cancelable: true }));
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      await user.click(trigger);
      await user.click(screen.getByRole('button', { name: 'Keep' }));
      await waitFor(() => expect(trigger).toHaveFocus());
      expect(confirm).not.toHaveBeenCalled();
    });

    it('keeps pending protection, failure retry and removal focus behind it', async () => {
      const user = userEvent.setup();
      let finish!: (outcome: 'fail' | 'remove') => void;
      function Composer() {
        const [recording, setRecording] = useState(true);
        return (
          <div>
            {recording ? (
              <ConfirmAction
                name="voice draft"
                accessibleName="Discard voice draft"
                iconTrigger="close"
                consequences="Every recording in this draft is removed."
                onConfirm={() =>
                  new Promise<void>((resolve, reject) => {
                    finish = (outcome) => {
                      if (outcome === 'fail') reject(new Error('Still sending.'));
                      else {
                        setRecording(false);
                        resolve();
                      }
                    };
                  })
                }
                returnFocusTo="message"
              />
            ) : null}
            <textarea id="message" aria-label="Message" />
          </div>
        );
      }
      render(<Composer />);
      const trigger = screen.getByRole('button', { name: 'Discard voice draft' });
      await user.click(trigger);
      const dialog = screen.getByRole('alertdialog');
      const confirmButton = screen.getByRole('button', { name: 'Confirm delete voice draft' });
      await user.click(confirmButton);
      expect(confirmButton).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Keep' })).toBeDisabled();
      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      fireEvent(dialog, escape);
      expect(escape.defaultPrevented).toBe(true);
      fireEvent(dialog, new Event('cancel', { cancelable: true }));
      expect(dialog).toHaveAttribute('aria-busy', 'true');
      expect(dialog).toHaveFocus();
      await act(() => Promise.resolve(finish('fail')));
      expect(
        await within(dialog).findByRole('group', { name: 'Could not delete “voice draft”.' }),
      ).toHaveTextContent('Still sending.');
      expect(dialog).toHaveAttribute('aria-busy', 'false');
      expect(trigger).toBeInTheDocument();
      await user.click(confirmButton);
      expect(
        within(dialog).queryByRole('group', { name: 'Could not delete “voice draft”.' }),
      ).not.toBeInTheDocument();
      await act(() => Promise.resolve(finish('remove')));
      expect(trigger).not.toBeInTheDocument();
      await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus());
    });

    it('requires a name, refuses a visible label and disables like any opener', () => {
      const unnamed = {
        name: 'draft',
        iconTrigger: 'close',
        consequences: 'Gone.',
        onConfirm: resolved,
      } as const;
      const labelled = {
        ...unnamed,
        name: 'clip',
        accessibleName: 'Discard clip',
        triggerLabel: 'Discard',
      } as const;
      render(
        <>
          {/* @ts-expect-error An icon-only opener has no visible text, so it must be named. */}
          <ConfirmAction {...unnamed} />
          {/* @ts-expect-error An icon-only opener shows no visible label. */}
          <ConfirmAction {...labelled} />
          <ConfirmAction
            name="busy"
            accessibleName="Discard busy"
            iconTrigger="close"
            disabled
            consequences="Gone."
            onConfirm={resolved}
          />
        </>,
      );
      // An untyped caller still gets the derived name, and the icon wins over a stray label.
      expect(screen.getByRole('button', { name: 'Delete draft' }).textContent).toBe('');
      expect(screen.getByRole('button', { name: 'Discard clip' }).textContent).toBe('');
      expect(screen.getByRole('button', { name: 'Discard busy' })).toBeDisabled();
    });
  });

  it.each(['Keep', 'Escape'] as const)(
    'starts no removal watch after plain %s, even when unrelated content renders',
    async (cancel) => {
      render(
        <ConfirmAction name="kept" consequences="Gone." onConfirm={() => Promise.resolve()} />,
      );
      const user = userEvent.setup();
      const trigger = screen.getByRole('button', { name: 'Delete kept' });
      await user.click(trigger);
      const observe = vi.spyOn(MutationObserver.prototype, 'observe');
      if (cancel === 'Keep') await user.click(screen.getByRole('button', { name: 'Keep' }));
      else fireEvent(screen.getByRole('alertdialog'), new Event('cancel', { cancelable: true }));
      expect(trigger).toHaveFocus();
      expect(observe).not.toHaveBeenCalled();
      trigger.blur();
      const badge = document.createElement('span');
      document.body.append(badge);
      await act(() => Promise.resolve());
      expect(document.activeElement).toBe(document.body);
      badge.remove();
    },
  );

  it.each(['same tick', 'after the refresh frame'] as const)(
    'focuses the section heading when action settlement and row removal occur %s',
    async (timing) => {
      const frames: FrameRequestCallback[] = [];
      vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((callback) => {
        frames.push(callback);
        return frames.length;
      });
      const flushFrames = () => frames.splice(0).forEach((callback) => callback(0));
      let finish!: () => void;
      const action = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let remove!: () => void;
      function Rows() {
        const [exists, setExists] = useState(true);
        remove = () => setExists(false);
        return (
          <section aria-labelledby="race-heading">
            <h2 id="race-heading">Models</h2>
            {exists ? (
              <ConfirmAction
                name="race row"
                consequences="Gone."
                onConfirm={() => action}
                onConfirmed={() => Promise.resolve()}
              />
            ) : null}
          </section>
        );
      }
      render(<Rows />);
      const user = userEvent.setup();
      const trigger = screen.getByRole('button', { name: 'Delete race row' });
      await user.click(trigger);
      await user.click(screen.getByRole('button', { name: 'Confirm delete race row' }));
      await act(async () => {
        finish();
        if (timing === 'same tick') remove();
        await action;
      });
      act(flushFrames);
      if (timing === 'after the refresh frame') {
        // The refresh and every scheduled frame finish while React still shows the opener.
        expect(trigger).toHaveFocus();
        await act(() => Promise.resolve(remove()));
        act(flushFrames);
      }
      expect(trigger).not.toBeInTheDocument();
      expect(screen.getByRole('heading', { name: 'Models' })).toHaveFocus();
    },
  );

  it('prevents busy Escape at keydown before the browser can close or restore background focus', async () => {
    let finish!: () => void;
    render(
      <ConfirmAction
        name="keydown"
        consequences="Gone."
        onConfirm={() =>
          new Promise<void>((resolve) => {
            finish = resolve;
          })
        }
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Delete keydown' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete keydown' }));
    const modal = screen.getByRole('alertdialog');
    try {
      const escape = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      fireEvent(modal, escape);
      expect(escape.defaultPrevented).toBe(true);
      expect(modal).toHaveFocus();
    } finally {
      await act(() => Promise.resolve(finish()));
    }
  });

  it('ignores a queued stale native close after an idle confirmation has reopened', async () => {
    render(<ConfirmAction name="stale" consequences="Gone." onConfirm={() => Promise.resolve()} />);
    const user = userEvent.setup();
    const trigger = screen.getByRole('button', { name: 'Delete stale' });
    await user.click(trigger);
    const modal = screen.getByRole<HTMLDialogElement>('alertdialog');
    modal.open = false;
    trigger.focus(); // The browser's native close returns focus before delivering the event.
    fireEvent(modal, new Event('close'));
    await waitFor(() => expect(trigger).toHaveFocus());
    await user.click(trigger);
    await act(
      () =>
        new Promise<void>((resolve) =>
          setTimeout(() => {
            fireEvent(modal, new Event('close'));
            resolve();
          }, 0),
        ),
    );
    expect(screen.getByRole('alertdialog')).toBe(modal);
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    fireEvent(modal, escape);
    expect(escape.defaultPrevented).toBe(false);
    fireEvent(modal, new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('review: reopens a queued native close while busy', async () => {
    let finish!: () => void;
    const show = vi.spyOn(HTMLDialogElement.prototype, 'showModal');
    render(
      <ConfirmAction
        name="busy"
        consequences="Versions are removed."
        onConfirm={() =>
          new Promise<void>((resolve) => {
            finish = resolve;
          })
        }
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Delete busy' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete busy' }));
    const modal = screen.getByRole<HTMLDialogElement>('alertdialog');
    try {
      await act(
        () =>
          new Promise<void>((resolve) =>
            queueMicrotask(() => {
              modal.open = false;
              fireEvent(modal, new Event('close'));
              resolve();
            }),
          ),
      );
      expect(show).toHaveBeenCalledTimes(2);
      expect(modal.open).toBe(true);
      expect(modal).toHaveFocus();
    } finally {
      await act(() => Promise.resolve(finish()));
    }
  });

  it('review: follows an idle native close so the trigger can open again', async () => {
    render(<ConfirmAction name="idle" consequences="Gone." onConfirm={() => Promise.resolve()} />);
    const user = userEvent.setup();
    const trigger = screen.getByRole('button', { name: 'Delete idle' });
    await user.click(trigger);
    const modal = screen.getByRole<HTMLDialogElement>('alertdialog');
    modal.open = false;
    fireEvent(modal, new Event('close'));
    await user.click(trigger);
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  });

  it('consumes a queued programmatic close after reopening without swallowing the next native close', async () => {
    vi.spyOn(HTMLDialogElement.prototype, 'close').mockImplementation(function (
      this: HTMLDialogElement,
    ) {
      this.open = false;
    });
    render(<ConfirmAction name="race" consequences="Gone." onConfirm={() => Promise.resolve()} />);
    const user = userEvent.setup();
    const trigger = screen.getByRole('button', { name: 'Delete race' });
    await user.click(trigger);
    const modal = screen.getByRole<HTMLDialogElement>('alertdialog');
    await user.click(screen.getByRole('button', { name: 'Keep' }));
    await user.click(trigger);
    fireEvent(modal, new Event('close'));
    expect(modal.open).toBe(true);
    await act(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    modal.open = false;
    fireEvent(modal, new Event('close'));
    await user.click(trigger);
    expect(modal.open).toBe(true);
  });

  it('preserves an existing tabindex on the explicit fallback target', async () => {
    function Rows() {
      const [exists, setExists] = useState(true);
      return (
        <>
          <h2 id="fallback" tabIndex={0}>
            Models
          </h2>
          {exists ? (
            <ConfirmAction
              name="model"
              returnFocusTo="fallback"
              consequences="Gone."
              onConfirm={() => {
                setExists(false);
                return Promise.resolve();
              }}
            />
          ) : null}
        </>
      );
    }
    render(<Rows />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Delete model' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete model' }));
    const heading = screen.getByRole('heading');
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAttribute('tabindex', '0');
  });

  it('review: derives the revoke name and announces a dialog with a ban icon', () => {
    render(
      <ConfirmAction
        action="revoke"
        name="CI"
        consequences="Clients get 401."
        onConfirm={() => Promise.resolve()}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Revoke CI' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(trigger.querySelector('[data-icon="cancelled"]')).not.toBeNull();
  });

  it('review: pending content cannot select status text through a disabled button', async () => {
    let finish!: () => void;
    render(
      <ConfirmAction
        name="pending"
        consequences="Gone."
        onConfirm={() =>
          new Promise<void>((resolve) => {
            finish = resolve;
          })
        }
      />,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Delete pending' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete pending' }));
    try {
      expect(screen.getByRole('alertdialog')).toHaveClass('select-none');
    } finally {
      await act(() => Promise.resolve(finish()));
    }
  });

  it('review: an explicit focus target wins over the first section heading without tabindex residue', async () => {
    function Rows() {
      const [exists, setExists] = useState(true);
      const options = { returnFocusTo: 'chosen-heading' };
      return (
        <section aria-labelledby="first-heading">
          <h2 id="first-heading">First</h2>
          <h2 id="chosen-heading">Chosen</h2>
          {exists ? (
            <ConfirmAction
              {...options}
              name="row"
              consequences="Gone."
              onConfirm={() => {
                setExists(false);
                return Promise.resolve();
              }}
            />
          ) : null}
        </section>
      );
    }
    render(<Rows />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Delete row' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete row' }));
    const heading = screen.getByRole('heading', { name: 'Chosen' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAttribute('tabindex', '-1');
    heading.blur();
    expect(heading).not.toHaveAttribute('tabindex');
  });
  it('names the item, announces consequences, focuses Keep, and returns focus on cancellation', async () => {
    const user = userEvent.setup();
    const confirm = vi.fn();
    render(
      <ConfirmAction
        name="nightly"
        consequences={<p>All versions are removed.</p>}
        onConfirm={confirm}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Delete nightly' });
    expect(trigger).toHaveClass('h-8', 'bg-danger-subtle', 'cursor-pointer');
    await user.click(trigger);
    const dialog = screen.getByRole('alertdialog', { name: 'Delete “nightly”?' });
    expect(dialog).toHaveAccessibleDescription('All versions are removed. This cannot be undone.');
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(screen.getByRole('button', { name: 'Confirm delete nightly' })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    fireEvent.keyDown(dialog, { key: 'ArrowDown' });
    await user.click(screen.getByRole('button', { name: 'Keep' }));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(confirm).not.toHaveBeenCalled();
    await user.click(trigger);
    fireEvent(screen.getByRole('alertdialog'), new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('locks confirmation, Keep and Escape while pending, and closes after success', async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const confirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <ConfirmAction
        action="revoke"
        name="CI"
        accessibleName="Revoke CI"
        consequences="Clients get 401."
        onConfirm={confirm}
      />,
    );
    const trigger = screen.getByRole('button', { name: 'Revoke CI' });
    await user.click(trigger);
    const button = screen.getByRole('button', { name: 'Confirm revoke CI' });
    await user.click(button);
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent('Revoking…');
    expect(screen.getByRole('button', { name: 'Keep' })).toBeDisabled();
    expect(screen.getByRole('status')).toHaveTextContent('Please wait');
    fireEvent.click(button);
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Tab' });
    expect(screen.getByRole('alertdialog')).toHaveFocus();
    fireEvent(screen.getByRole('alertdialog'), new Event('cancel', { cancelable: true }));
    expect(screen.getByRole('alertdialog')).toHaveAttribute('aria-busy', 'true');
    expect(confirm).toHaveBeenCalledTimes(1);
    await act(() => Promise.resolve(finish()));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('keeps errors announced until retried or dismissed, including a second failure', async () => {
    const user = userEvent.setup();
    const confirm = vi
      .fn()
      .mockRejectedValueOnce(new Error('Already removed (404)'))
      .mockRejectedValueOnce(new Error('Still unavailable'))
      .mockResolvedValue(undefined);
    render(
      <>
        <ConfirmAction name="token" consequences="Scripts fail." onConfirm={confirm} />
        <NoticeAnnouncer />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Delete token' }));
    await user.click(screen.getByRole('button', { name: 'Confirm delete token' }));
    const first = await waitFor(() => failureNotice('token'));
    expect(first).toHaveAttribute('data-notice', 'error');
    expect(first).toHaveTextContent('Already removed (404)');
    expect(said('assertive')).toEqual(['Could not delete “token”. Already removed (404)']);
    expect(screen.getByRole('alertdialog')).toHaveAttribute('aria-busy', 'false');
    await user.click(screen.getByRole('button', { name: 'Confirm delete token' }));
    await waitFor(() => expect(failureNotice('token')).toHaveTextContent('Still unavailable'));
    expect(first).not.toBeInTheDocument();
    expect(said('assertive')).toEqual(['Could not delete “token”. Still unavailable']);
    await user.click(screen.getByRole('button', { name: 'Keep' }));
    await user.click(screen.getByRole('button', { name: 'Delete token' }));
    expect(document.querySelector('[data-notice]')).toBeNull();
    expect(said('assertive')).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'Confirm delete token' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it.each([true, false])(
    'returns focus to a surviving heading after row removal (section: %s)',
    async (section) => {
      function Rows() {
        const [exists, setExists] = useState(true);
        const action = exists ? (
          <ConfirmAction
            {...(!section ? { returnFocusTo: 'loops-heading' } : {})}
            name="row"
            consequences="Row is removed."
            onConfirm={() => {
              setExists(false);
              return Promise.resolve();
            }}
          />
        ) : null;
        return (
          <main>
            <h1 id="loops-heading">Loops</h1>
            {section ? (
              <section aria-labelledby="secrets-heading">
                <h2 id="secrets-heading">Secrets</h2>
                {action}
              </section>
            ) : (
              action
            )}
          </main>
        );
      }
      render(<Rows />);
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Delete row' }));
      await user.click(screen.getByRole('button', { name: 'Confirm delete row' }));
      await waitFor(() =>
        expect(screen.getByRole('heading', { name: section ? 'Secrets' : 'Loops' })).toHaveFocus(),
      );
      screen.getByRole('heading', { name: section ? 'Secrets' : 'Loops' }).blur();
      expect(
        screen.getByRole('heading', { name: section ? 'Secrets' : 'Loops' }),
      ).not.toHaveAttribute('tabindex');
    },
  );

  it('closes the failure notice silently, keeping the dialog, its choices and the original failure', async () => {
    // Controlled membership only: jsdom's :modal returns false and has no native top layer.
    const matches = Element.prototype.matches;
    const modalMembership = vi.spyOn(Element.prototype, 'matches').mockImplementation(function (
      this: Element,
      selector: string,
    ) {
      if (selector === ':modal') {
        return (
          this instanceof HTMLDialogElement &&
          this.open &&
          this.getAttribute('aria-modal') === 'true'
        );
      }
      return matches.call(this, selector);
    });
    try {
      const user = userEvent.setup();
      const original = new Error('Already removed (404)');
      const confirm = vi.fn().mockRejectedValue(original);
      const confirmed = vi.fn(() => Promise.resolve());
      const dismissed = vi.fn();
      render(
        <>
          <ConfirmAction
            name="token"
            consequences="Scripts fail."
            onConfirm={confirm}
            onConfirmed={confirmed}
            onDismiss={dismissed}
          />
          <NoticeAnnouncer />
        </>,
      );
      const trigger = screen.getByRole('button', { name: 'Delete token' });
      await user.click(trigger);
      await user.click(screen.getByRole('button', { name: 'Confirm delete token' }));
      const modal = screen.getByRole<HTMLDialogElement>('alertdialog');
      const notice = await waitFor(() => failureNotice('token'));
      expect(notice).toHaveAttribute('data-notice', 'error');
      // The shared channel is inside the controlled active modal; the visible notice is not live.
      await waitFor(() => {
        const channels = document.querySelectorAll('[aria-live="assertive"]');
        expect(channels).toHaveLength(1);
        expect(modal.querySelector('[aria-live="assertive"]')).toBe(channels[0]);
        expect(said('assertive')).toEqual(['Could not delete “token”. Already removed (404)']);
      });
      expect(said('polite')).toEqual([]);
      expect(notice).toHaveAttribute('role', 'group');
      expect(notice).not.toHaveAttribute('aria-live');
      expect(notice).not.toHaveAttribute('aria-atomic');
      expect(notice).not.toHaveAttribute('aria-relevant');
      expect(notice.querySelector('[role="alert"], [aria-live]')).toBeNull();
      // A close that never held focus, as from a pointer that does not focus buttons, moves none.
      expect(modal).toHaveFocus();
      const observe = vi.spyOn(MutationObserver.prototype, 'observe');
      fireEvent.click(closeOf(notice));
      expect(observe).not.toHaveBeenCalled();
      observe.mockRestore();
      expect(notice).not.toBeInTheDocument();
      expect(said('assertive')).toEqual([]);
      expect(said('polite')).toEqual([]);
      expect(modal).toHaveFocus();
      expect(modal.open).toBe(true);
      expect(modal).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('button', { name: 'Confirm delete token' })).toBeEnabled();
      expect(screen.getByRole('button', { name: 'Keep' })).toBeEnabled();
      expect(confirm).toHaveBeenCalledTimes(1);
      expect(confirmed).not.toHaveBeenCalled();
      expect(dismissed).not.toHaveBeenCalled();
      // Keep after the close still hands the refresh decision the original failure.
      await user.click(screen.getByRole('button', { name: 'Keep' }));
      expect(dismissed).toHaveBeenCalledOnce();
      expect(dismissed.mock.lastCall?.[0]).toBe(original);
      expect(confirmed).not.toHaveBeenCalled();
      expect(confirm).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(trigger).toHaveFocus());
    } finally {
      modalMembership.mockRestore();
    }
  });

  it('shows and announces each genuine same-text failure anew, closed in between or not', async () => {
    const user = userEvent.setup();
    const confirm = vi.fn().mockRejectedValue(new Error('Gateway busy'));
    render(
      <>
        <ConfirmAction name="token" consequences="Scripts fail." onConfirm={confirm} />
        <NoticeAnnouncer />
      </>,
    );
    const words = 'Could not delete “token”. Gateway busy';
    await user.click(screen.getByRole('button', { name: 'Delete token' }));
    const confirmButton = screen.getByRole('button', { name: 'Confirm delete token' });
    await user.click(confirmButton);
    const first = await waitFor(() => failureNotice('token'));
    expect(said('assertive')).toEqual([words]);
    await user.click(closeOf(first));
    expect(first).not.toBeInTheDocument();
    expect(said('assertive')).toEqual([]);
    expect(screen.getByRole('button', { name: 'Keep' })).toHaveFocus();
    await user.click(confirmButton);
    const second = await waitFor(() => failureNotice('token'));
    expect(second).not.toBe(first);
    expect(second).toHaveTextContent('Gateway busy');
    const heard = announcements('assertive');
    expect(heard.map((node) => node.textContent)).toEqual([words]);
    await user.click(confirmButton);
    const third = await waitFor(() => {
      const notice = failureNotice('token');
      expect(notice).not.toBe(second);
      return notice;
    });
    expect(third).toHaveTextContent('Gateway busy');
    expect(said('assertive')).toEqual([words]);
    expect(announcements('assertive')[0]).not.toBe(heard[0]);
    expect(confirm).toHaveBeenCalledTimes(3);
  });

  it('wraps Tab and Shift+Tab through the failure notice’s × and hands its focus to Keep on close', async () => {
    const user = userEvent.setup();
    const confirm = vi.fn().mockRejectedValue(new Error('Still in use'));
    render(<ConfirmAction name="model" consequences="Gone." onConfirm={confirm} />);
    await user.click(screen.getByRole('button', { name: 'Delete model' }));
    const confirmButton = screen.getByRole('button', { name: 'Confirm delete model' });
    const keep = screen.getByRole('button', { name: 'Keep' });
    await user.click(confirmButton);
    const modal = screen.getByRole('alertdialog');
    const notice = await waitFor(() => failureNotice('model'));
    const close = closeOf(notice);
    // After a failure the modal holds focus; Shift+Tab stays inside it.
    expect(modal).toHaveFocus();
    await user.tab({ shift: true });
    expect(keep).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab();
    expect(confirmButton).toHaveFocus();
    await user.tab();
    expect(keep).toHaveFocus();
    await user.tab({ shift: true });
    expect(confirmButton).toHaveFocus();
    await user.tab({ shift: true });
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(keep).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    // Closing from the keyboard moves focus to the safe choice, never toward confirmation.
    await user.keyboard('{Enter}');
    expect(notice).not.toBeInTheDocument();
    expect(keep).toHaveFocus();
    expect(modal).toHaveAttribute('open');
    expect(confirm).toHaveBeenCalledTimes(1);
    // With the notice closed, the two choices wrap as before.
    await user.tab();
    expect(confirmButton).toHaveFocus();
    await user.tab({ shift: true });
    expect(keep).toHaveFocus();
  });

  it.each([
    ['delete', 'Confirm delete item', 'Deleting…', 'Keep'],
    ['revoke', 'Confirm revoke item', 'Revoking…', 'Keep'],
    ['sign-out', 'Sign out', 'Sign out', 'Keep'],
    ['cancel-request', 'Cancel request', 'Cancelling…', 'Keep running'],
  ] as const)(
    'keeps %s pending display, busy guard and choices around a closed failure notice',
    async (action, confirmName, busyLabel, keepName) => {
      const user = userEvent.setup();
      let fail!: (failure: Error) => void;
      const confirm = vi.fn(
        () =>
          new Promise<void>((_, reject) => {
            fail = reject;
          }),
      );
      render(
        <ConfirmAction
          action={action}
          name="item"
          accessibleName="Open item"
          consequences="Gone."
          onConfirm={confirm}
        />,
      );
      await user.click(screen.getByRole('button', { name: 'Open item' }));
      const modal = screen.getByRole('alertdialog');
      const confirmButton = within(modal).getByRole('button', { name: confirmName });
      await user.click(confirmButton);
      // Sign-out shows no pending state, yet its busy guard still refuses a second request.
      expect(confirmButton).toHaveTextContent(busyLabel);
      expect(modal).toHaveAttribute('aria-busy', String(action !== 'sign-out'));
      expect(within(modal).getByRole('status').textContent).toBe(
        action === 'sign-out' ? '' : 'Please wait…',
      );
      fireEvent.click(confirmButton);
      expect(confirm).toHaveBeenCalledTimes(1);
      await act(() => Promise.resolve(fail(new Error('Gateway busy'))));
      const notice = within(modal).getByRole('group');
      expect(notice).toHaveAttribute('data-notice', 'error');
      expect(notice).toHaveTextContent('Gateway busy');
      await user.click(closeOf(notice));
      expect(notice).not.toBeInTheDocument();
      expect(within(modal).getByRole('button', { name: keepName })).toHaveFocus();
      expect(confirmButton).toBeEnabled();
      expect(modal).toHaveAttribute('aria-busy', 'false');
      expect(confirm).toHaveBeenCalledTimes(1);
    },
  );
});
