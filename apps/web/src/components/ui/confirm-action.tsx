import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { restoreFocusAfterRemoval } from '../../lib/focus.js';
import { errorMessage } from '../../lib/utils.js';
import { Icon, type IconName } from '../icons/index.js';
import { Button } from './button.js';
import { Notice } from './notice.js';

/**
 * The opener. By default it shows the action's icon beside a visible label. `iconTrigger` instead
 * draws that one shared icon alone in the square icon button (32 px, 44 px on coarse pointers),
 * for a compact control its surroundings explain, such as × beside Done. With no visible text it
 * needs `accessibleName` and takes no `triggerLabel`. The confirmation is the same either way.
 */
type ConfirmActionTrigger =
  | {
      /** The opener's name; defaults to the verb and the item name. */
      accessibleName?: string;
      /** Visible opener text beside the action's icon; defaults to the verb. */
      triggerLabel?: string;
      iconTrigger?: undefined;
    }
  | {
      accessibleName: string;
      triggerLabel?: undefined;
      iconTrigger: IconName;
    };

/**
 * Shared destructive action: modal background blocking, safe focus, and retry. A failed
 * attempt shows the shared error Notice (#626), one per attempt, so a repeat with the same
 * words appears and is announced again. Its × removes only that presentation: the dialog, its
 * choices, the pending state and the failure kept for onDismiss stay as they were.
 */
export function ConfirmAction({
  action = 'delete',
  name,
  accessibleName,
  triggerLabel,
  iconTrigger,
  disabled = false,
  'aria-describedby': describedBy,
  consequences,
  onConfirm,
  onConfirmed,
  onDismiss,
  returnFocusTo,
}: {
  action?: 'delete' | 'revoke' | 'sign-out' | 'cancel-request';
  name: string;
  disabled?: boolean;
  /** Description of the opener, separate from the confirmation's consequences. */
  'aria-describedby'?: string | undefined;
  consequences: ReactNode;
  onConfirm: () => Promise<unknown>;
  /** Optional list refresh; never extends the destructive request's pending state. */
  onConfirmed?: () => Promise<unknown>;
  /** Called after dismissal, retaining the original failure for list refresh decisions. */
  onDismiss?: (error: unknown) => void | Promise<unknown>;
  /** Element id to focus after removal; defaults to the owning section's labelled heading. */
  returnFocusTo?: string;
} & ConfirmActionTrigger) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  /** The failure on show: each failed attempt is its own occurrence and keys its own Notice. */
  const [failureNotice, setFailureNotice] = useState<{ occurrence: number; message: string }>();
  const busyRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const programmaticClosesRef = useRef({ count: 0 });
  const failureRef = useRef<unknown>(undefined);
  const occurrencesRef = useRef(0);
  const cancelFocusRestoreRef = useRef<() => void>(() => {});
  const restoreRemovedFocusRef = useRef<(refresh?: Promise<unknown>) => void>(() => {});
  const id = useId();
  const verb =
    action === 'delete'
      ? 'Delete'
      : action === 'revoke'
        ? 'Revoke'
        : action === 'sign-out'
          ? 'Sign out on this device'
          : 'Cancel request';
  const icon = action === 'delete' ? 'trash' : 'cancelled';

  const dismiss = () => {
    setOpen(false);
    setFailureNotice(undefined);
    const refresh = onDismiss?.(failureRef.current);
    // Plain Keep/Escape relies on native dialog focus return and starts no removal watch.
    if (refresh) restoreRemovedFocusRef.current(refresh);
    failureRef.current = undefined;
  };

  /**
   * Closing the failure notice only hides it: it never dismisses, confirms, refreshes or
   * retries, and the failure kept for onDismiss stays. A close that held focus moves it to
   * Keep, the safe choice, not toward confirmation; focus anywhere else stays where it is.
   */
  const noticeClosed = () => {
    const active = document.activeElement;
    if (active?.closest('[data-notice]') && dialogRef.current?.contains(active)) {
      keepRef.current?.focus();
    }
  };

  useEffect(() => {
    if (!open) return;
    const modal = dialogRef.current!;
    const opener = triggerRef.current!;
    const closeEvents = programmaticClosesRef.current;
    const section = opener.closest<HTMLElement>('section[aria-labelledby]');
    const fallbackId = returnFocusTo ?? section?.getAttribute('aria-labelledby');
    // An explicit page fallback can outlive the section removed with its last row.
    const scope =
      (returnFocusTo ? undefined : section) ?? opener.closest('main') ?? opener.ownerDocument.body;
    cancelFocusRestoreRef.current();
    restoreRemovedFocusRef.current = (refresh) => {
      cancelFocusRestoreRef.current();
      cancelFocusRestoreRef.current = restoreFocusAfterRemoval({
        opener,
        modal,
        scope,
        refresh,
        target: fallbackId ? () => opener.ownerDocument.getElementById(fallbackId) : undefined,
      });
    };
    modal.showModal();
    keepRef.current!.focus();
    return () => {
      if (modal.open) {
        // close events are queued: consume our own event even if this dialog reopens first.
        closeEvents.count++;
        modal.close();
      }
    };
  }, [open, returnFocusTo]);

  const confirm = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setPending(action !== 'sign-out');
    setFailureNotice(undefined);
    failureRef.current = undefined;
    dialogRef.current!.focus();
    const restoreRemovedFocus = restoreRemovedFocusRef.current;
    try {
      await onConfirm();
      setOpen(false);
      restoreRemovedFocus(onConfirmed?.());
    } catch (failure) {
      failureRef.current = failure;
      occurrencesRef.current += 1;
      setFailureNotice({ occurrence: occurrencesRef.current, message: errorMessage(failure) });
    } finally {
      busyRef.current = false;
      setPending(false);
    }
  };

  return (
    <>
      <Button
        ref={triggerRef}
        disabled={disabled}
        size={iconTrigger ? 'icon' : 'sm'}
        variant={action === 'cancel-request' ? 'outline' : 'destructive-soft'}
        aria-label={accessibleName ?? `${verb} ${name}`}
        aria-describedby={describedBy}
        aria-haspopup="dialog"
        onClick={() => {
          setFailureNotice(undefined);
          setOpen(true);
        }}
      >
        <Icon name={iconTrigger ?? icon} />
        {iconTrigger ? null : (triggerLabel ?? verb)}
      </Button>
      <dialog
        ref={dialogRef}
        role="alertdialog"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-description`}
        aria-modal="true"
        aria-busy={pending}
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && busyRef.current) {
            event.preventDefault();
            return;
          }
          if (event.key !== 'Tab') return;
          if (busyRef.current) {
            event.preventDefault();
            return;
          }
          // Tab wraps among the modal's own choices. A shown failure notice's × comes first,
          // before the confirmation, and Keep stays last. Shift+Tab from the modal itself, which
          // holds focus after a failed attempt, goes to Keep rather than out of the modal.
          const modal = event.currentTarget;
          const active = document.activeElement;
          const first =
            modal.querySelector<HTMLElement>('[data-notice-close]') ?? confirmRef.current!;
          if (!event.shiftKey && active === keepRef.current) {
            event.preventDefault();
            first.focus();
          } else if (event.shiftKey && (active === first || active === modal)) {
            event.preventDefault();
            keepRef.current!.focus();
          }
        }}
        onCancel={(event) => {
          event.preventDefault();
          if (!busyRef.current) dismiss();
        }}
        onClose={(event) => {
          if (programmaticClosesRef.current.count > 0) {
            programmaticClosesRef.current.count--;
            return;
          }
          const modal = event.currentTarget;
          // A queued close can arrive after the same dialog has already reopened.
          if (modal.open) return;
          if (busyRef.current && modal.isConnected) {
            modal.showModal();
            modal.focus();
          } else dismiss();
        }}
        className={`fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%_-_2rem)] max-w-[520px] overflow-y-auto rounded-lg border border-strong bg-surface-overlay p-5 text-left whitespace-normal text-default shadow-3 backdrop:bg-surface-inverse/75 ${pending ? 'select-none' : ''}`}
      >
        <h2 id={`${id}-title`} className="mb-3 text-lg font-semibold text-heading wrap-anywhere">
          {action === 'sign-out'
            ? 'Sign out on this device?'
            : action === 'cancel-request'
              ? 'Cancel this request?'
              : `${verb} “${name}”?`}
        </h2>
        <div id={`${id}-description`} className="grid gap-3 text-sm wrap-anywhere">
          {consequences}
          {action === 'delete' || action === 'revoke' ? <p>This cannot be undone.</p> : null}
        </div>
        {failureNotice ? (
          <Notice
            key={failureNotice.occurrence}
            kind="error"
            className="mt-4"
            title={`Could not ${action} “${name}”.`}
            onClose={noticeClosed}
          >
            {failureNotice.message}
          </Notice>
        ) : null}
        <div className="mt-5 flex flex-wrap gap-2">
          <Button
            ref={confirmRef}
            size="sm"
            variant="destructive"
            disabled={pending}
            aria-label={
              action === 'sign-out'
                ? 'Sign out'
                : action === 'cancel-request'
                  ? 'Cancel request'
                  : `Confirm ${action} ${name}`
            }
            onClick={() => void confirm()}
          >
            <Icon name={icon} />
            {pending
              ? action === 'delete'
                ? 'Deleting…'
                : action === 'revoke'
                  ? 'Revoking…'
                  : 'Cancelling…'
              : action === 'sign-out'
                ? 'Sign out'
                : action === 'cancel-request'
                  ? 'Cancel request'
                  : `Confirm ${action}`}
          </Button>
          <Button ref={keepRef} size="sm" variant="outline" disabled={pending} onClick={dismiss}>
            {action === 'cancel-request' ? 'Keep running' : 'Keep'}
          </Button>
          {/* The action's own progress, not a notice (#626): a local status by design. */}
          <span role="status" className="self-center text-sm text-muted">
            {pending ? 'Please wait…' : ''}
          </span>
        </div>
      </dialog>
    </>
  );
}
