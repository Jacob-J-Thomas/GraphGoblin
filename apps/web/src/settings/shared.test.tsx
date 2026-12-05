import { GraphGoblinApiError, modelCatalog } from '@graphgoblin/api-client';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { FakeApi } from '../__fixtures__/fake-api.js';
import { renderWith } from '../__fixtures__/render.js';
import { useApi } from '../api/context.js';
import { createNoticeOccurrence, NoticeAnnouncer } from '../components/ui/index.js';
import { CATALOG_MESSAGES } from './sections/ModelCatalogSection.js';
import {
  EnableSwitch,
  MutationError,
  SettingsFeedbackNotice,
  restoreVanishedToggleFocus,
  SecretsLink,
} from './shared.js';

describe('MutationError', () => {
  it('uses caller messages, otherwise preserves the normal error display', () => {
    const error = new GraphGoblinApiError({ status: 409, code: 'MODEL_MANAGED_BY_HARNESS' });
    const occurrence = createNoticeOccurrence();
    const { rerender } = renderWith(<MutationError error={error} occurrence={occurrence} />);
    expect(screen.getByRole('group', { name: 'Settings operation failed' })).toHaveTextContent(
      'MODEL_MANAGED_BY_HARNESS',
    );
    rerender(
      <MutationError
        error={error}
        messages={{ MODEL_MANAGED_BY_HARNESS: 'Managed elsewhere.' }}
        occurrence={occurrence}
      />,
    );
    expect(screen.getByRole('group', { name: 'Settings operation failed' })).toHaveTextContent(
      'Managed elsewhere.',
    );
    rerender(
      <MutationError
        error={new Error('Failed to save.')}
        occurrence={occurrence}
        messages={CATALOG_MESSAGES}
      />,
    );
    expect(screen.getByRole('group', { name: 'Settings operation failed' })).toHaveTextContent(
      'Failed to save.',
    );
    rerender(<MutationError error={null} occurrence={occurrence} />);
    expect(
      screen.queryByRole('group', { name: 'Settings operation failed' }),
    ).not.toBeInTheDocument();
  });
});

describe('EnableSwitch', () => {
  it.each([
    ['MODEL_MANAGED_BY_HARNESS', 409],
    ['LITELLM_NOT_CONFIGURED', 409],
    ['MODEL_NOT_FOUND', 404],
  ] as const)(
    'checks the generic %s message mapping, pending state, rollback and retry',
    async (code, status) => {
      let finish!: () => void;
      const held = new Promise<void>((resolve) => {
        finish = resolve;
      });
      const onToggle = vi.fn<() => Promise<void>>(async () => {
        await held;
        throw new GraphGoblinApiError({ status, code });
      });
      function Example() {
        const [enabled, setEnabled] = useState(true);
        return (
          <EnableSwitch
            name="Example"
            enabled={enabled}
            onToggle={async (next) => {
              await onToggle();
              setEnabled(next);
            }}
            messages={CATALOG_MESSAGES}
          />
        );
      }
      renderWith(<Example />);
      const user = userEvent.setup();
      const toggle = screen.getByRole('switch', { name: 'Enable Example' });
      await user.click(toggle);
      expect(toggle).not.toBeChecked();
      expect(toggle).not.toBeDisabled();
      expect(toggle).toHaveAttribute('aria-disabled', 'true');
      expect(toggle).toHaveAttribute('aria-busy', 'true');
      expect(toggle).toHaveFocus();
      expect(within(toggle.parentElement!).getByRole('status')).toHaveTextContent(
        'Example: Disabling…',
      );
      await user.keyboard(' {Enter}');
      expect(onToggle).toHaveBeenCalledTimes(1);
      await act(() => Promise.resolve(finish()));
      const message = CATALOG_MESSAGES[code]!;
      expect(
        await screen.findByRole('group', { name: 'Settings operation failed' }),
      ).toHaveTextContent(message);
      expect(toggle).toBeChecked();
      expect(toggle).toHaveAttribute('aria-disabled', 'false');
      expect(toggle).toHaveAttribute('aria-busy', 'false');
      expect(toggle).toHaveAccessibleDescription(`Example: Enabled ${message}`);
      expect(toggle).toHaveFocus();
      onToggle.mockImplementation(() => Promise.resolve());
      await user.click(toggle);
      await waitFor(() => expect(toggle).toHaveAttribute('aria-busy', 'false'));
      expect(
        screen.queryByRole('group', { name: 'Settings operation failed' }),
      ).not.toBeInTheDocument();
      expect(within(toggle.parentElement!).getByRole('status')).toHaveTextContent(
        'Example: Disabled',
      );
    },
  );

  it('blocks a second activation before the pending render', async () => {
    let finish!: () => void;
    const onToggle = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    renderWith(<EnableSwitch name="Example" enabled onToggle={onToggle} />);
    const toggle = screen.getByRole('switch');
    act(() => {
      fireEvent.click(toggle);
      fireEvent.click(toggle);
    });
    await waitFor(() => expect(onToggle).toHaveBeenCalledTimes(1));
    await act(() => Promise.resolve(finish()));
  });

  it.each(['first', 'second'] as const)(
    'keeps focus on the second switch when the %s held PATCH finishes first',
    async (firstToFinish) => {
      const api = new FakeApi();
      api.catalog = ['first', 'second'].map((model) => ({
        harness: 'codex',
        model,
        source: 'harness',
        displayName: model,
        efforts: ['low'],
        defaultEffort: 'low',
        enabled: true,
      }));
      const finish = new Map<string, () => void>();
      api.override(
        'PATCH /model-catalog/:harness/:model',
        (call, params) =>
          new Promise<Response>((resolve) => {
            finish.set(params[1]!, () => {
              void Promise.resolve(api.builtIn(call)).then(resolve);
            });
          }),
      );
      function Row({ name }: { name: string }) {
        const client = useApi();
        const [enabled, setEnabled] = useState(true);
        return (
          <EnableSwitch
            name={name}
            enabled={enabled}
            onToggle={async (next) => {
              const result = await modelCatalog.setEnabled(client, 'codex', name, next);
              setEnabled(result.enabled);
            }}
          />
        );
      }
      renderWith(
        <>
          <Row name="first" />
          <Row name="second" />
        </>,
        '/',
        api,
      );
      const user = userEvent.setup();
      const first = screen.getByRole('switch', { name: 'Enable first' });
      const second = screen.getByRole('switch', { name: 'Enable second' });
      await user.tab();
      expect(first).toHaveFocus();
      await user.keyboard(' ');
      await user.tab();
      expect(second).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(first).toHaveAttribute('aria-busy', 'true');
      expect(second).toHaveAttribute('aria-busy', 'true');
      const a = firstToFinish === 'first' ? first : second;
      const b = a === first ? second : first;
      await act(() => Promise.resolve(finish.get(firstToFinish)!()));
      await waitFor(() => expect(a).toHaveAttribute('aria-busy', 'false'));
      expect(second).toHaveFocus();
      expect(b).toHaveAttribute('aria-busy', 'true');
      await act(() =>
        Promise.resolve(finish.get(firstToFinish === 'first' ? 'second' : 'first')!()),
      );
      await waitFor(() => expect(b).toHaveAttribute('aria-busy', 'false'));
      expect(second).toHaveFocus();
      expect(first).not.toBeChecked();
      expect(second).not.toBeChecked();
      expect(api.callsTo('PATCH', '/model-catalog/codex/first')[0]?.body).toEqual({
        enabled: false,
      });
      expect(api.callsTo('PATCH', '/model-catalog/codex/second')[0]?.body).toEqual({
        enabled: false,
      });
    },
  );
});

describe('EnableSwitch focus and description', () => {
  it('describes the switch with its help and reports the focused opener of a refused toggle', async () => {
    const failures: (HTMLElement | null)[] = [];
    renderWith(
      <EnableSwitch
        name="Jev"
        enabled
        description="Disabling Jev also stops Exit predicates that use Jev."
        onToggle={() => Promise.reject(new GraphGoblinApiError({ status: 403, code: 'FORBIDDEN' }))}
        onError={(_error, { opener }) => {
          failures.push(opener);
        }}
      />,
    );
    const toggle = screen.getByRole('switch', { name: 'Enable Jev' });
    expect(toggle).toHaveAccessibleDescription(
      'Jev: Enabled Disabling Jev also stops Exit predicates that use Jev.',
    );
    // Activated with focus on it: the switch is the opener.
    await userEvent.setup().click(toggle);
    await waitFor(() => expect(failures).toEqual([toggle]));
    // Activated without focus (a script click): there is no opener to restore.
    act(() => toggle.blur());
    fireEvent.click(toggle);
    await waitFor(() => expect(failures).toEqual([toggle, null]));
  });
});

describe('restoreVanishedToggleFocus', () => {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));

  it('focuses the heading only when the focused switch is gone and focus fell to the body', async () => {
    const heading = document.createElement('h2');
    const opener = document.createElement('button');
    const kept = document.createElement('button');
    const other = document.createElement('button');
    document.body.append(heading, opener, kept, other);
    try {
      opener.focus();
      opener.remove();
      restoreVanishedToggleFocus({ opener }, heading);
      await frame();
      expect(heading).toHaveFocus();
      heading.blur();
      // The switch is still on the page: focus stays where it is.
      restoreVanishedToggleFocus({ opener: kept }, heading);
      await frame();
      expect(heading).not.toHaveFocus();
      // Focus moved on deliberately: kept there.
      other.focus();
      restoreVanishedToggleFocus({ opener }, heading);
      await frame();
      expect(other).toHaveFocus();
      // No opener (the switch did not have focus): nothing moves.
      other.blur();
      restoreVanishedToggleFocus({ opener: null }, heading);
      await frame();
      expect(document.activeElement).toBe(document.body);
    } finally {
      heading.remove();
      kept.remove();
      other.remove();
    }
  });
});

describe('SecretsLink', () => {
  it('moves focus to the Secrets heading, or behaves as a plain link without the section', async () => {
    const user = userEvent.setup();
    const { unmount } = renderWith(
      <>
        <SecretsLink>Open Secrets</SecretsLink>
        <section id="secrets" aria-labelledby="secrets-title">
          <h2 id="secrets-title">Secrets</h2>
        </section>
      </>,
    );
    const link = screen.getByRole('link', { name: 'Open Secrets' });
    expect(link).toHaveAttribute('href', '#secrets');
    await user.click(link);
    expect(screen.getByRole('heading', { name: 'Secrets' })).toHaveFocus();
    unmount();
    renderWith(<SecretsLink>Open Secrets</SecretsLink>);
    const plain = screen.getByRole('link', { name: 'Open Secrets' });
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    plain.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(false);
  });
});

describe('settings occurrence ownership', () => {
  it('keeps a closed operation closed across presentation removal and gives a new attempt its own event', async () => {
    const sameError = new Error('The write was refused.');
    function Owner() {
      const [occurrence, setOccurrence] = useState(createNoticeOccurrence);
      const [shown, setShown] = useState(true);
      const dialogRef = useRef<HTMLDialogElement>(null);
      return (
        <>
          <button onClick={() => setShown((value) => !value)}>Move presentation</button>
          <button onClick={() => setOccurrence(createNoticeOccurrence())}>Try again</button>
          <button onClick={() => dialogRef.current?.showModal()}>Open dialog</button>
          {shown ? <MutationError error={sameError} occurrence={occurrence} /> : null}
          <button>Next setting</button>
          <dialog ref={dialogRef} aria-modal="true" aria-label="Setting confirmation">
            <button onClick={() => dialogRef.current?.close()}>Cancel dialog</button>
          </dialog>
        </>
      );
    }
    renderWith(
      <>
        <NoticeAnnouncer />
        <Owner />
      </>,
    );
    const user = userEvent.setup();
    const notice = await screen.findByRole('group', { name: 'Settings operation failed' });
    expect(notice).toHaveAttribute('data-notice', 'error');
    expect(notice.closest('[aria-live], [role="alert"], [role="status"]')).toBeNull();
    const announcements = () => [...document.querySelectorAll('[data-notice-channel] p')];
    await waitFor(() => expect(announcements()).toHaveLength(1));
    const firstAnnouncement = announcements()[0];
    // Match notice.test.tsx's controlled modal membership: jsdom has no native top layer.
    // This models routing only, not native inertness, focus containment or screen-reader speech.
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
      await user.click(screen.getByRole('button', { name: 'Open dialog' }));
      expect(screen.getByRole('dialog', { name: 'Setting confirmation' })).toBeVisible();
      await waitFor(() => expect(announcements()).toHaveLength(0));
      await user.click(screen.getByRole('button', { name: 'Cancel dialog' }));
      await waitFor(() => expect(announcements()).toHaveLength(1));
      expect(announcements()[0]).toBe(firstAnnouncement);
    } finally {
      modalMembership.mockRestore();
    }
    const returned = screen.getByRole('group', { name: 'Settings operation failed' });
    await user.click(within(returned).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.getByRole('button', { name: 'Next setting' })).toHaveFocus();
    expect(announcements()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Move presentation' }));
    await user.click(screen.getByRole('button', { name: 'Move presentation' }));
    expect(
      screen.queryByRole('group', { name: 'Settings operation failed' }),
    ).not.toBeInTheDocument();
    expect(announcements()).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(
      await screen.findByRole('group', { name: 'Settings operation failed' }),
    ).toHaveTextContent('The write was refused.');
    await waitFor(() => expect(announcements()).toHaveLength(1));
    expect(announcements()[0]).not.toBe(firstAnnouncement);
    expect(announcements()[0]).toHaveTextContent('The write was refused.');
  });

  it('closes only toggle feedback, retaining the refused value, linked help and explicit retry', async () => {
    const error = new GraphGoblinApiError({ status: 403, code: 'FORBIDDEN' });
    const onToggle = vi.fn(() => Promise.reject(error));
    renderWith(
      <>
        <NoticeAnnouncer />
        <EnableSwitch name="Example" enabled onToggle={onToggle} />
        <button>Next setting</button>
      </>,
    );
    const user = userEvent.setup();
    const toggle = screen.getByRole('switch', { name: 'Enable Example' });
    await user.click(toggle);
    const first = await screen.findByRole('group', { name: 'Settings operation failed' });
    await user.click(within(first).getByRole('button', { name: 'Dismiss notice' }));
    expect(onToggle).toHaveBeenCalledTimes(1);
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription('Example: Enabled FORBIDDEN');
    expect(screen.getByRole('button', { name: 'Next setting' })).toHaveFocus();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(document.querySelector('[data-notice-announcer]')).not.toHaveTextContent('FORBIDDEN');
    await user.click(toggle);
    const second = await screen.findByRole('group', { name: 'Settings operation failed' });
    expect(second).toHaveTextContent('FORBIDDEN');
    expect(onToggle).toHaveBeenCalledTimes(2);
    expect(toggle).toHaveAccessibleDescription('Example: Enabled FORBIDDEN');
  });

  it('uses the shared report clock while keeping durable result context', async () => {
    vi.useFakeTimers();
    try {
      renderWith(
        <>
          <NoticeAnnouncer />
          <SettingsFeedbackNotice
            feedback={{
              occurrence: createNoticeOccurrence(),
              message: 'Models refreshed.',
              kind: 'report',
            }}
          />
          <p>Saved connection: http://127.0.0.1:11434</p>
        </>,
      );
      await act(async () => {
        await Promise.resolve();
      });
      const notice = screen.getByRole('group', { name: 'Settings operation result' });
      expect(notice).toHaveAttribute('data-notice', 'report');
      fireEvent.mouseEnter(notice);
      await act(() => vi.advanceTimersByTimeAsync(12_000));
      expect(notice).toBeInTheDocument();
      fireEvent.mouseLeave(notice);
      await act(() => vi.advanceTimersByTimeAsync(5_999));
      expect(notice).toBeInTheDocument();
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(notice).not.toBeInTheDocument();
      expect(screen.getByText('Saved connection: http://127.0.0.1:11434')).toBeInTheDocument();
      expect(document.querySelector('[data-notice-announcer]')).not.toHaveTextContent(
        'Models refreshed.',
      );
    } finally {
      vi.useRealTimers();
    }
  });
});
