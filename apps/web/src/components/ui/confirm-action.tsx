import {
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react';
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
  const programmaticClosesRef = useRef({ count: 0 });
  const failureRef = useRef<unknown>(undefined);
  const occurrencesRef = useRef(0);
  const cancelFocusRestoreRef = useRef<() => void>(() => {});
  const restoreRemovedFocusRef = useRef<(refresh?: Promise<unknown>) => void>(() => {});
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
      <ConfirmDialog
        dialogRef={dialogRef}
        keepRef={keepRef}
        busyRef={busyRef}
        pending={pending}
        title={
          action === 'sign-out'
            ? 'Sign out on this device?'
            : action === 'cancel-request'
              ? 'Cancel this request?'
              : `${verb} “${name}”?`
        }
        notice={
          failureNotice ? (
            <Notice
              key={failureNotice.occurrence}
              kind="error"
              className="mt-4"
              title={`Could not ${action} “${name}”.`}
              onClose={noticeClosed}
            >
              {failureNotice.message}
            </Notice>
          ) : null
        }
        confirmLabel={
          action === 'sign-out'
            ? 'Sign out'
            : action === 'cancel-request'
              ? 'Cancel request'
              : `Confirm ${action} ${name}`
        }
        confirm={
          <>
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
          </>
        }
        keep={action === 'cancel-request' ? 'Keep running' : 'Keep'}
        onConfirm={() => void confirm()}
        onKeep={dismiss}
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
      >
        {consequences}
        {action === 'delete' || action === 'revoke' ? <p>This cannot be undone.</p> : null}
      </ConfirmDialog>
    </>
  );
}

/**
 * The shared confirmation modal (#628): a native `<dialog role="alertdialog">` its owner shows
 * with `showModal()`, so the browser blocks everything behind it, a dialog it opens from included.
 * Tab wraps among its own choices; Escape takes the safe choice, `keep`, except while `busyRef`
 * holds. Its keys, Escape and close stay inside it: React would otherwise pass them on to an
 * enclosing dialog (whose Escape would close it too) or to a page shortcut.
 */
function ConfirmDialog({
  dialogRef,
  keepRef,
  busyRef,
  pending = false,
  title,
  children,
  notice,
  confirm,
  confirmLabel,
  keep,
  onConfirm,
  onKeep,
  onClose,
}: {
  dialogRef: RefObject<HTMLDialogElement | null>;
  keepRef: RefObject<HTMLButtonElement | null>;
  /** True while a confirmation is in flight: Escape and Tab then do nothing. */
  busyRef?: RefObject<boolean> | undefined;
  pending?: boolean;
  title: ReactNode;
  /** The consequences; they describe the modal. */
  children: ReactNode;
  /** Shown after the consequences, before the choices (a failure). */
  notice?: ReactNode;
  confirm: ReactNode;
  confirmLabel?: string | undefined;
  keep: ReactNode;
  onConfirm: () => void;
  onKeep: () => void;
  /** The native close event, for the owner to tell its own closes from the browser's. */
  onClose: (event: SyntheticEvent<HTMLDialogElement>) => void;
}) {
  const id = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);
  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-description`}
      aria-modal="true"
      aria-busy={pending}
      tabIndex={-1}
      onKeyDown={(event) => {
        // Keys pressed in the modal are its own: no dialog or shortcut behind it acts on them.
        event.stopPropagation();
        const busy = busyRef?.current === true;
        if (event.key === 'Escape' && busy) {
          event.preventDefault();
          return;
        }
        if (event.key !== 'Tab') return;
        if (busy) {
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
        // Escape answers this modal only, never a dialog it was opened from.
        event.stopPropagation();
        if (busyRef?.current !== true) onKeep();
      }}
      onClose={(event) => {
        event.stopPropagation();
        onClose(event);
      }}
      className={`fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%_-_2rem)] max-w-[520px] overflow-y-auto rounded-lg border border-strong bg-surface-overlay p-5 text-left whitespace-normal text-default shadow-3 backdrop:bg-surface-inverse/75 ${pending ? 'select-none' : ''}`}
    >
      <h2 id={`${id}-title`} className="mb-3 text-lg font-semibold text-heading wrap-anywhere">
        {title}
      </h2>
      <div id={`${id}-description`} className="grid gap-3 text-sm wrap-anywhere">
        {children}
      </div>
      {notice}
      <div className="mt-5 flex flex-wrap gap-2">
        <Button
          ref={confirmRef}
          size="sm"
          variant="destructive"
          disabled={pending}
          aria-label={confirmLabel}
          onClick={onConfirm}
        >
          {confirm}
        </Button>
        <Button ref={keepRef} size="sm" variant="outline" disabled={pending} onClick={onKeep}>
          {keep}
        </Button>
        {/* The action's own progress, not a notice (#626): a local status by design. */}
        <span role="status" className="self-center text-sm text-muted">
          {pending ? 'Please wait…' : ''}
        </span>
      </div>
    </dialog>
  );
}

/**
 * The shared confirmation modal as a small controlled interface (#628): shown while mounted, for a
 * confirmation whose opener lives elsewhere (a list row's ×, inside the card editor's own modal).
 * Focus starts on `keep`, the safe choice. The owner unmounts it after either choice and places
 * focus itself: the modal never moves focus as it closes or unmounts. Only the first choice
 * counts, so a repeated press or key cannot confirm twice.
 */
export function ConfirmModal({
  title,
  children,
  confirm,
  keep,
  onConfirm,
  onKeep,
}: {
  title: ReactNode;
  /** What confirming does; it describes the modal. */
  children: ReactNode;
  confirm: ReactNode;
  keep: ReactNode;
  onConfirm: () => void;
  onKeep: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const closesRef = useRef({ count: 0 });
  const chosenRef = useRef(false);
  const choose = (choice: () => void) => {
    if (chosenRef.current) return;
    chosenRef.current = true;
    choice();
  };
  useEffect(() => {
    const modal = dialogRef.current!;
    const closes = closesRef.current;
    if (!modal.open) modal.showModal();
    keepRef.current?.focus();
    return () => {
      if (modal.open) {
        // Our own close (Strict Mode, or the owner unmounting it): its queued event is ignored.
        closes.count++;
        modal.close();
      }
    };
  }, []);
  return (
    <ConfirmDialog
      dialogRef={dialogRef}
      keepRef={keepRef}
      title={title}
      confirm={confirm}
      keep={keep}
      onConfirm={() => choose(onConfirm)}
      onKeep={() => choose(onKeep)}
      onClose={(event) => {
        if (closesRef.current.count > 0) {
          closesRef.current.count--;
          return;
        }
        // Closed by the browser (a repeated Esc) and not reopened since: the safe choice.
        if (!event.currentTarget.open) choose(onKeep);
      }}
    >
      {children}
    </ConfirmDialog>
  );
}
