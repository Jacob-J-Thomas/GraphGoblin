import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { cn } from '../../lib/utils.js';
import { Icon, type IconName } from '../icons/index.js';
import type { Tone } from './badge.js';
import { Button } from './button.js';
import {
  announceNotice,
  isNoticeExposed,
  watchNoticeEnvironment,
  withdrawNotice,
} from './notice-announcer.js';

/** How long a report stays on screen, not counting time while it is hovered or holds focus. */
export const REPORT_NOTICE_MS = 6_000;

/**
 * What a notice is for. The kind alone sets its behaviour (#626); its tone only colours it.
 *
 * - `report` says that something happened and asks nothing. It clears itself after about six
 *   seconds (REPORT_NOTICE_MS), paused while it is hovered or holds focus; its × closes it
 *   sooner. If its time runs out during a primary pointer press, it goes once that press has
 *   delivered its click or ended without one, so it never moves what the press is on.
 * - `warning` and `error` stay until the user closes them with the ×. They behave the same: an
 *   error is drawn in the failure tone and announced assertively, a warning in the attention tone
 *   and announced politely.
 * - `decision` waits for one of its required `actions`. It has no ×, and it stays until its owner
 *   removes it once the user has chosen.
 */
export type NoticeKind = 'report' | 'warning' | 'error' | 'decision';

interface NoticeContent {
  /**
   * One occurrence shared by presentations that move between owners or locations. Create it
   * when the event happens and keep it until that event ends. Omit it for an element-local notice.
   * A new event needs a new handle, even when its words are identical. Do not share a handle
   * between different kinds of notice.
   */
  occurrence?: NoticeOccurrence;
  /** A short heading. It names the notice for assistive technology and starts its announcement. */
  title?: string;
  /**
   * Names an untitled notice for assistive technology. It is neither shown nor announced, so it
   * changes nothing the notice says; a `title`, when given, names the notice instead.
   */
  'aria-label'?: string;
  className?: string;
  /** What the notice says. It may hold links; a decision's choices go in `actions`. */
  children?: ReactNode;
}

interface Closable {
  /**
   * Called when the user closes the notice with its ×, or a report's time runs out. The notice
   * removes its presentation either way. Use this callback only for presentation bookkeeping or
   * safe focus; keep the underlying result, error, required context and operation state intact.
   * A manual close passes its click, before the box leaves; expiry passes no event.
   */
  onClose?: (event?: ReactMouseEvent<HTMLButtonElement>) => void;
  /** The close control's accessible name; its standard name is Dismiss notice. */
  closeLabel?: string;
  /**
   * A temporary input gate, as on a canvas settling after a pan. Both the displayed state and
   * the live check must permit a manual close. The button stays focusable and keeps its hit
   * target. This gates input only; it neither changes the notice's kind nor pauses its clock.
   */
  closeGate?: {
    unavailable: boolean;
    gesture?: string | undefined;
    canClose: () => boolean;
  };
  actions?: never;
}

export type NoticeProps = NoticeContent &
  (
    | ({ kind: 'report'; tone: Tone } & Closable)
    | ({ kind: 'warning'; tone?: never } & Closable)
    | ({ kind: 'error'; tone?: never } & Closable)
    | {
        kind: 'decision';
        tone: Tone;
        /** The required choices: choosing one is the only way the notice goes. */
        actions: ReactElement;
        onClose?: never;
        closeLabel?: never;
        closeGate?: never;
      }
  );

const TONES: Record<Tone, { box: string; accent: string; icon: IconName }> = {
  neutral: {
    box: 'bg-status-neutral-bg border-status-neutral-border',
    accent: 'text-status-neutral-fg',
    icon: 'info',
  },
  good: {
    box: 'bg-status-good-bg border-status-good-border',
    accent: 'text-status-good-fg',
    icon: 'check-circle',
  },
  bad: {
    box: 'bg-status-bad-bg border-status-bad-border',
    accent: 'text-status-bad-fg',
    icon: 'failed',
  },
  warn: {
    box: 'bg-status-warn-bg border-status-warn-border',
    accent: 'text-status-warn-fg',
    icon: 'alert',
  },
  info: {
    box: 'bg-status-info-bg border-status-info-border',
    accent: 'text-status-info-fg',
    icon: 'info',
  },
};

type Hold = 'hover' | 'focus';

/**
 * Whether a primary pointer press is under way (#273 A2), as the editor's usePrimaryPress
 * (editor/pointer-press.ts) also reads it: from a mouse's main button, a touch or a pen going
 * down until the click it produces has been delivered. A browser clicks where a press and its
 * release meet, so a report that went during a press would move what lies below it, and the
 * click could land on something else.
 *
 * The press begins at `pointerdown` or `mousedown`. Its release is followed in the same task by
 * its click, so it ends once that click has bubbled to the window, after every handler of it; a
 * release that no click follows, or whose click is stopped, ends at the next task.
 * `pointercancel`, `dragend` and the window losing focus end it at once. The window hears the
 * press and release in the capture phase, before any element can stop them.
 *
 * Only reports on screen listen. A press already under way when the first of them appears is
 * not seen; a report that appears during a press has moved what lies below it already, which its
 * owner prevents by holding it back until the press ends (as the rename notice does).
 */
let pressing = false;
/** Set from a press's release until its click has passed or the next task, whichever is first. */
let releasing: ReturnType<typeof setTimeout> | undefined;
/** What each report on screen does when a press ends. */
const pressEnds = new Set<() => void>();

function endPress(): void {
  clearTimeout(releasing);
  releasing = undefined;
  if (!pressing) return;
  pressing = false;
  for (const ended of [...pressEnds]) ended();
  stopWatchingPresses();
}

const onPress = (event: MouseEvent) => {
  if (event.button !== 0) return;
  clearTimeout(releasing);
  releasing = undefined;
  pressing = true;
};
const onRelease = (event: MouseEvent) => {
  if (!pressing || event.button !== 0 || releasing !== undefined) return;
  releasing = setTimeout(endPress, 0);
};
// Only the click that follows a release ends the press; a keyboard's click during one does not.
const onClick = () => {
  if (releasing !== undefined) endPress();
};
// A field's blur reaches the window only in the capture phase; this listener hears its own.
const onWindowBlur = (event: FocusEvent) => {
  if (event.target === event.currentTarget) endPress();
};

const PRESSES = ['pointerdown', 'mousedown'] as const;
const RELEASES = ['pointerup', 'mouseup'] as const;
/** A drag or a touch the browser takes for scrolling ends a press without a click. */
const CANCELS = ['pointercancel', 'dragend'] as const;

function stopWatchingPresses(): void {
  // Keep an in-flight press tracked across a handoff with no mounted presentation in between.
  if (pressEnds.size > 0 || pressing) return;
  for (const type of PRESSES) window.removeEventListener(type, onPress, true);
  for (const type of RELEASES) window.removeEventListener(type, onRelease, true);
  for (const type of CANCELS) window.removeEventListener(type, endPress, true);
  window.removeEventListener('click', onClick);
  window.removeEventListener('blur', onWindowBlur);
  clearTimeout(releasing);
  releasing = undefined;
}

/** Hear the end of every primary press while a report is on screen; the result stops it. */
function watchPresses(ended: () => void): () => void {
  if (pressEnds.size === 0) {
    for (const type of PRESSES) window.addEventListener(type, onPress, true);
    for (const type of RELEASES) window.addEventListener(type, onRelease, true);
    for (const type of CANCELS) window.addEventListener(type, endPress, true);
    window.addEventListener('click', onClick);
    window.addEventListener('blur', onWindowBlur);
  }
  pressEnds.add(ended);
  return () => {
    pressEnds.delete(ended);
    stopWatchingPresses();
  };
}

interface ReportClock {
  restart(): void;
  hold(reason: Hold): void;
  release(reason: Hold): void;
  resume(): void;
  suspend(): void;
}

/** One clock per occurrence, counting only its presented, unheld time. */
function reportClock(expire: () => void): ReportClock {
  const holds = new Set<Hold>();
  let remaining = REPORT_NOTICE_MS;
  let startedAt = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let unwatch: (() => void) | undefined;
  let active = false;
  const pause = () => {
    if (timer === undefined) return;
    clearTimeout(timer);
    timer = undefined;
    remaining -= Date.now() - startedAt;
  };
  const run = () => {
    if (!active || timer !== undefined || holds.size > 0) return;
    startedAt = Date.now();
    timer = setTimeout(
      () => {
        timer = undefined;
        remaining = 0;
        if (!pressing) expire();
      },
      Math.max(0, remaining),
    );
  };
  const pressEnded = () => {
    if (remaining <= 0) run();
  };
  return {
    restart: () => {
      pause();
      remaining = REPORT_NOTICE_MS;
      run();
    },
    hold: (reason) => {
      holds.add(reason);
      pause();
    },
    release: (reason) => {
      holds.delete(reason);
      run();
    },
    resume: () => {
      active = true;
      unwatch ??= watchPresses(pressEnded);
      run();
    },
    suspend: () => {
      active = false;
      pause();
      unwatch?.();
      unwatch = undefined;
    },
  };
}

const occurrenceBrand: unique symbol = Symbol('NoticeOccurrence');

/** Opaque identity owned by the event's lifetime, not by any one of its presentations. */
export interface NoticeOccurrence {
  readonly [occurrenceBrand]: true;
}

interface Presentation {
  anchor: HTMLElement;
  closed: (event?: ReactMouseEvent<HTMLButtonElement>) => void;
  updated: () => void;
  available: () => boolean;
  holds: Set<Hold>;
}

interface OccurrenceState {
  attach(owner: object, presentation: Presentation): () => void;
  update(owner: object, kind: NoticeKind, words: string): void;
  refresh(): void;
  hold(owner: object, reason: Hold, held: boolean): void;
  close(owner: object, event?: ReactMouseEvent<HTMLButtonElement>): void;
  selected(this: void): object | null;
  isClosed(): boolean;
  subscribe(this: void, listener: () => void): () => void;
}

const occurrences = new WeakMap<NoticeOccurrence, OccurrenceState>();

/**
 * Create once per event (for example, one outage or rename result), then pass the handle as
 * `occurrence` wherever that notice is presented. Keeping it preserves dismissal, speech identity
 * and remaining report time across unmounts. The last presentation leaving releases its timer,
 * observer and live-region entry; the retained handle holds only idle state. Drop it when the
 * event ends. A later event gets a new handle. Creating a handle starts no work.
 */
export function createNoticeOccurrence(): NoticeOccurrence {
  return Object.freeze({ [occurrenceBrand]: true as const });
}

function occurrenceState(occurrence: NoticeOccurrence): OccurrenceState {
  const existing = occurrences.get(occurrence);
  if (existing) return existing;
  const presentations = new Map<object, Presentation>();
  const listeners = new Set<() => void>();
  let selected: object | null = null;
  let closed = false;
  let words: string | undefined;
  let kind: NoticeKind | undefined;
  let clock: ReportClock | undefined;
  let unwatch: (() => void) | undefined;
  let readQueued = false;
  const publish = () => {
    for (const listener of [...listeners]) listener();
  };
  const syncHolds = () => {
    const holds = selected ? presentations.get(selected)?.holds : undefined;
    for (const reason of ['hover', 'focus'] as const) {
      if (holds?.has(reason)) clock?.hold(reason);
      else clock?.release(reason);
    }
  };
  const refresh = () => {
    const next = closed
      ? null
      : ([...presentations].find(
          ([, item]) => isNoticeExposed(item.anchor.parentElement) && item.available(),
        )?.[0] ?? null);
    if (next === selected) {
      if (selected && !readQueued) {
        readQueued = true;
        // Read after the whole commit, when every owner's latest props and refs are installed.
        queueMicrotask(() => {
          readQueued = false;
          if (selected) presentations.get(selected)?.updated();
        });
      }
      return;
    }
    if (selected) presentations.get(selected)?.holds.clear();
    selected = next;
    syncHolds();
    if (selected) clock?.resume();
    else {
      clock?.suspend();
      withdrawNotice(occurrence);
    }
    publish();
  };
  const close = (owner: object, event?: ReactMouseEvent<HTMLButtonElement>) => {
    if (closed || owner !== selected || kind === 'decision') return;
    closed = true;
    clock?.suspend();
    unwatch?.();
    unwatch = undefined;
    withdrawNotice(occurrence);
    const presentation = presentations.get(owner);
    selected = null;
    // Seal dismissal before notifying the owner: a synchronous rerender or second close cannot
    // reopen it or invoke another presentation's callback. Let its callback place focus first.
    try {
      presentation?.closed(event);
    } finally {
      publish();
    }
  };
  const state: OccurrenceState = {
    attach: (owner, presentation) => {
      presentations.set(owner, presentation);
      if (!closed) unwatch ??= watchNoticeEnvironment(refresh);
      refresh();
      return () => {
        presentations.delete(owner);
        refresh();
        if (presentations.size === 0) {
          clock?.suspend();
          unwatch?.();
          unwatch = undefined;
          withdrawNotice(occurrence);
        }
      };
    },
    update: (owner, nextKind, nextWords) => {
      if (closed || owner !== selected) return;
      const changed = words !== nextWords || kind !== nextKind;
      words = nextWords;
      kind = nextKind;
      if (kind === 'report') {
        clock ??= reportClock(() => {
          if (selected) close(selected);
        });
        syncHolds();
        if (changed) clock.restart();
        clock.resume();
      } else clock?.suspend();
      if (nextWords) {
        announceNotice(occurrence, nextWords, kind === 'error' ? 'assertive' : 'polite');
      } else withdrawNotice(occurrence, true);
    },
    refresh,
    hold: (owner, reason, held) => {
      const presentation = presentations.get(owner);
      if (!presentation || owner !== selected) return;
      if (held) presentation.holds.add(reason);
      else presentation.holds.delete(reason);
      syncHolds();
    },
    close,
    selected: () => selected,
    isClosed: () => closed,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  occurrences.set(occurrence, state);
  return state;
}

/**
 * What in a notice's body is not part of what it says. A reader hears nothing hidden from them. A
 * control (a button, a list to choose from, a text field) they reach and operate, and its words
 * change with its state. A disclosure's contents, open or closed, they open for themselves.
 */
const UNSPOKEN = [
  '[aria-hidden="true"]',
  '[hidden]',
  '[inert]',
  'button',
  '[role="button"]',
  'select',
  'textarea',
  'details',
].join(',');

/**
 * The words a notice announces: its title, then the prose of its body. Left out is what UNSPOKEN
 * names, and a control's description (`aria-describedby`), which a reader hears with the control:
 * a control's label or description changing is not news, and announces nothing.
 */
function spokenWords(title: string | undefined, body: HTMLElement | null): string {
  const parts: string[] = [];
  if (body && !body.closest('[aria-hidden="true"]')) {
    const descriptions = new Set<Element>();
    for (const described of Array.from(body.querySelectorAll('[aria-describedby]'))) {
      for (const id of described.getAttribute('aria-describedby')?.split(/\s+/) ?? []) {
        const description = id ? body.ownerDocument.getElementById(id) : null;
        if (description && body.contains(description)) descriptions.add(description);
      }
    }
    // Text is heard unless an element around it is not; such an element is skipped whole.
    const heard = (node: Node) => {
      if (!(node instanceof Element)) return NodeFilter.FILTER_ACCEPT;
      return node.matches(UNSPOKEN) || descriptions.has(node) || !isNoticeExposed(node)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_SKIP;
    };
    const shown = NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT;
    const walker = document.createTreeWalker(body, shown, heard);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      parts.push(node.nodeValue ?? '');
    }
  }
  const text = parts.join(' ').replace(/\s+/g, ' ').trim();
  const heading = title?.trim() ?? '';
  if (!heading || !text) return heading || text;
  return /[.!?:…]$/.test(heading) ? `${heading} ${text}` : `${heading}. ${text}`;
}

const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/**
 * Focus what follows `box` in the page, or what precedes it when nothing follows, inside the dialog
 * that holds it if any: a keyboard user who closes a notice keeps their place.
 */
function focusPast(box: HTMLElement): void {
  const scope: ParentNode = box.closest('dialog, [role="dialog"]') ?? document;
  const candidates = Array.from(scope.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (element) => !box.contains(element) && isNoticeExposed(element),
  );
  const after = candidates.find(
    (element) => (box.compareDocumentPosition(element) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  );
  (after ?? candidates[candidates.length - 1])?.focus();
}

/**
 * The one standard notice (#626). Its `kind` alone sets how it behaves; see NoticeKind.
 *
 * Closing, with the × on the right or when a report's time runs out, removes the notice and does
 * nothing else: its words are never replaced and nothing is announced. A closed notice stays
 * closed for the life of its occurrence, or its element when no occurrence is supplied. To show
 * another, supply a new occurrence, render a new element (a new key), or clear only
 * presentation state in `onClose` and render it again later. When the × held focus, focus moves
 * to what follows the notice, unless `onClose` has already placed it. A report whose time runs out
 * during a primary pointer press goes once that press has delivered its click or ended without
 * one, never while it could still move what the press is on.
 *
 * The notice is not a live region. Its words, its title and then the prose of its body, are
 * announced through the one shared NoticeAnnouncer when it appears and again only when they
 * change: an error assertively, every other kind politely. What a reader reaches and operates is
 * not read out: a decision's actions, a control in the body and its description, a disclosure and
 * what it holds. So a control's label or description changing, or a disclosure opening, announces
 * nothing. A word too long for the line (a path, an id, a URL) breaks rather than spilling out of
 * the box.
 *
 * Its title names it for assistive technology. An untitled notice may be named by `aria-label`
 * instead, which is neither shown nor announced; a title, when given, takes precedence.
 */
export function Notice(props: NoticeProps) {
  const [open, setOpen] = useState(true);
  if (!props.occurrence && !open) return null;
  // An ordinary notice still has an element-local lifetime; a new kind starts its own clock.
  return <NoticeBox key={props.kind} {...props} onRemoved={() => setOpen(false)} />;
}

function NoticeBox(props: NoticeProps & { onRemoved: () => void }) {
  const { kind, title, className, children, onRemoved, 'aria-label': ariaLabel } = props;
  const tone = props.kind === 'warning' ? 'warn' : props.kind === 'error' ? 'bad' : props.tone;
  const style = TONES[tone];
  const closable = kind !== 'decision';
  const actions = props.kind === 'decision' ? props.actions : undefined;
  const onClose = props.kind === 'decision' ? undefined : props.onClose;
  const [localOccurrence] = useState(createNoticeOccurrence);
  const state = occurrenceState(props.occurrence ?? localOccurrence);
  const [owner] = useState(() => ({}));
  const selected = useSyncExternalStore(state.subscribe, state.selected, state.selected) === owner;
  const id = useId();
  const titleId = `${id}-title`;
  const anchorRef = useRef<HTMLSpanElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const latestCloseRef = useRef<(event?: ReactMouseEvent<HTMLButtonElement>) => void>(
    () => undefined,
  );
  const latestReadRef = useRef<() => void>(() => undefined);
  const latestAvailableRef = useRef<() => boolean>(() => true);
  const ownHiddenRef = useRef(false);
  const [ownHidden, setOwnHidden] = useState(false);

  useLayoutEffect(() => {
    latestAvailableRef.current = () => {
      const node = boxRef.current;
      if (!node) return true;
      const style = getComputedStyle(node);
      const hidden =
        style.display === 'none' ||
        style.visibility === 'hidden' ||
        style.visibility === 'collapse';
      if (hidden !== ownHiddenRef.current) {
        ownHiddenRef.current = hidden;
        setOwnHidden(hidden);
      }
      return !hidden;
    };
    latestReadRef.current = () => {
      if (boxRef.current) state.update(owner, kind, spokenWords(title, bodyRef.current));
    };
    latestCloseRef.current = (event) => {
      const node = boxRef.current;
      onClose?.(event);
      if (node?.contains(document.activeElement)) focusPast(node);
      onRemoved();
    };
    state.refresh();
  });
  useLayoutEffect(() => {
    const node = anchorRef.current;
    if (!node) return;
    const holds = new Set<Hold>();
    // StrictMode can replay effects while the same DOM still holds focus or the pointer.
    if (boxRef.current?.contains(document.activeElement)) holds.add('focus');
    if (boxRef.current?.matches(':hover')) holds.add('hover');
    return state.attach(owner, {
      anchor: node,
      closed: (event) => latestCloseRef.current(event),
      updated: () => latestReadRef.current(),
      available: () => latestAvailableRef.current(),
      holds,
    });
  }, [state, owner]);

  useEffect(() => {
    if (selected) latestReadRef.current();
  });

  if (state.isClosed()) return null;

  // The marker keeps a presentation's location discoverable without duplicating its visible or
  // accessible content. An overlapping owner takes over only when the current one leaves or
  // becomes unavailable (for example, behind a native modal). A box hidden by its own CSS stays
  // mounted, hidden, so style changes can make it eligible again without a selection loop.
  return (
    <>
      <span ref={anchorRef} hidden data-notice-anchor="" />
      {selected || ownHidden ? (
        <div
          ref={boxRef}
          role="group"
          aria-labelledby={title ? titleId : undefined}
          aria-label={title ? undefined : ariaLabel}
          data-notice={kind}
          onMouseEnter={() => state.hold(owner, 'hover', true)}
          onMouseLeave={() => state.hold(owner, 'hover', false)}
          onFocus={() => state.hold(owner, 'focus', true)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget))
              state.hold(owner, 'focus', false);
          }}
          className={cn(
            'grid gap-x-3 gap-y-0.5 rounded-md border-l-4 px-4 py-3',
            closable ? 'grid-cols-[auto_minmax(0,1fr)_auto]' : 'grid-cols-[auto_minmax(0,1fr)]',
            'min-w-0 text-sm leading-snug text-default wrap-anywhere',
            style.box,
            className,
          )}
        >
          <Icon name={style.icon} className={cn('row-span-2 mt-px size-[18px]', style.accent)} />
          {title ? (
            <p id={titleId} className={cn('col-start-2 font-semibold', style.accent)}>
              {title}
            </p>
          ) : null}
          {children !== undefined && children !== null ? (
            <div ref={bodyRef} className="col-start-2 min-w-0 [&_a]:text-link">
              {children}
            </div>
          ) : null}
          {actions ? <div className="col-start-2 mt-2 flex flex-wrap gap-2">{actions}</div> : null}
          {closable ? (
            <Button
              variant="ghost"
              size="icon"
              aria-label={props.closeLabel ?? 'Dismiss notice'}
              aria-disabled={props.closeGate?.unavailable || undefined}
              data-gesture={props.closeGate?.gesture}
              data-notice-close=""
              className="-my-1.5 col-start-3 row-span-2 row-start-1 self-start"
              onClick={(event) => {
                if (props.closeGate?.unavailable || props.closeGate?.canClose() === false) return;
                state.close(owner, event);
              }}
            >
              <Icon name="close" />
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
