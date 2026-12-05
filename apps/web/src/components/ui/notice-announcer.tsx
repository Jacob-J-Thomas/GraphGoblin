import { useLayoutEffect, useRef } from 'react';

/** How a notice's words are announced: an error assertively, every other kind politely. */
export type NoticePoliteness = 'polite' | 'assertive';

interface Announcement {
  text: string;
  politeness: NoticePoliteness;
  node: HTMLParagraphElement;
  /** Published into a live channel, not proof of speech by native assistive technology. */
  published: boolean;
}

const remembered = new WeakMap<object, Announcement>();
const current = new Set<Announcement>();
const pending = new Set<Announcement>();
const anchors = new Set<HTMLElement>();
const environmentListeners = new Set<() => void>();
let host: HTMLDivElement | undefined;
let polite: HTMLDivElement | undefined;
let assertive: HTMLDivElement | undefined;
let restore: ReturnType<typeof setTimeout> | undefined;
let observer: MutationObserver | undefined;
let modals: HTMLDialogElement[] = [];

/**
 * Native :modal, unlike [open], excludes modeless dialogs. The aria-modal fallback is only for
 * engines without that selector (including the jsdom dialog stand-in); it is not native proof.
 * Opening order and native focus identify the topmost modal, not its position in the DOM.
 */
function activeModal(): HTMLDialogElement | undefined {
  const shown = [...document.querySelectorAll<HTMLDialogElement>('dialog')].filter((dialog) => {
    try {
      return dialog.matches(':modal');
    } catch {
      return dialog.open && dialog.getAttribute('aria-modal') === 'true';
    }
  });
  modals = modals.filter((dialog) => shown.includes(dialog));
  for (const dialog of shown) {
    if (!modals.includes(dialog)) modals.push(dialog);
  }
  const focused = modals.findLast((dialog) => dialog.contains(document.activeElement));
  return focused ?? modals.at(-1);
}

/** Whether a presentation can be perceived now, including native modal background blocking. */
export function isNoticeExposed(element: Element | null): boolean {
  if (!element?.isConnected) return false;
  if (element.closest('[hidden], [inert], [aria-hidden="true"], dialog:not([open])')) return false;
  const modal = activeModal();
  if (modal && !modal.contains(element)) return false;
  for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
    const style = getComputedStyle(ancestor);
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    ) {
      return false;
    }
  }
  return true;
}

function channel(item: Announcement): HTMLDivElement | undefined {
  return item.politeness === 'polite' ? polite : assertive;
}

function deliver(item: Announcement): void {
  channel(item)?.append(item.node);
  item.published = true;
}

function ensureHost(): HTMLDivElement {
  if (host) return host;
  const container = document.createElement('div');
  host = container;
  container.className = 'sr-only';
  container.dataset.noticeAnnouncer = '';
  const region = (politeness: NoticePoliteness) => {
    const node = document.createElement('div');
    node.dataset.noticeChannel = politeness;
    node.setAttribute('aria-live', politeness);
    node.setAttribute('aria-atomic', 'false');
    node.setAttribute('aria-relevant', 'additions text');
    container.append(node);
    return node;
  };
  polite = region('polite');
  assertive = region('assertive');
  return host;
}

/**
 * Moving an existing live subtree or restoring unchanged words is not new news. Preserve its
 * DOM nodes, mute both channels for the move, then restore them on the next task. Genuinely new
 * words arriving meanwhile wait until the live regions are ready. Whether a particular native
 * browser/AT combination honors this silent move must be checked with that combination.
 */
function silenceMove(): void {
  polite?.setAttribute('aria-live', 'off');
  assertive?.setAttribute('aria-live', 'off');
  clearTimeout(restore);
  restore = setTimeout(() => {
    restore = undefined;
    polite?.setAttribute('aria-live', 'polite');
    assertive?.setAttribute('aria-live', 'assertive');
    // A separate task establishes the live region before adding any new announcement.
    if (pending.size > 0) {
      restore = setTimeout(() => {
        restore = undefined;
        for (const item of [...pending]) {
          pending.delete(item);
          if (current.has(item)) deliver(item);
        }
      }, 0);
    }
  }, 0);
}

function routeHost(): void {
  const modal = activeModal();
  const anchor = [...anchors].find(
    (candidate) => modal !== undefined || isNoticeExposed(candidate.parentElement),
  );
  if (!anchor) return;
  const node = ensureHost();
  const parent = modal ?? anchor.parentElement;
  if (!parent || node.parentElement === parent) return;
  if (
    node.isConnected ||
    current.size > 0 ||
    polite?.childElementCount ||
    assertive?.childElementCount
  ) {
    silenceMove();
  }
  if (modal) modal.append(node);
  else parent.insertBefore(node, anchor.nextSibling);
}

function refreshEnvironment(records: MutationRecord[] = []): void {
  // Mutation records preserve showModal opening order even when focus did not move.
  for (const record of records) {
    if (
      record.type === 'attributes' &&
      record.attributeName === 'open' &&
      record.target instanceof HTMLDialogElement
    ) {
      modals = modals.filter((dialog) => dialog !== record.target);
      if (record.target.open) modals.push(record.target);
    }
  }
  routeHost();
  for (const listener of [...environmentListeners]) listener();
}

const onEnvironmentEvent = () => refreshEnvironment();

function startWatching(): void {
  if (observer) return;
  observer = new MutationObserver(refreshEnvironment);
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      'open',
      'hidden',
      'inert',
      'aria-hidden',
      'aria-describedby',
      'id',
      'style',
      'class',
    ],
  });
  document.addEventListener('focusin', onEnvironmentEvent, true);
  document.addEventListener('close', onEnvironmentEvent, true);
}

function stopWatching(): void {
  if (anchors.size > 0 || environmentListeners.size > 0) return;
  observer?.disconnect();
  observer = undefined;
  document.removeEventListener('focusin', onEnvironmentEvent, true);
  document.removeEventListener('close', onEnvironmentEvent, true);
  modals = [];
}

/** One observer shared by all occurrence lifetimes and the announcer. */
export function watchNoticeEnvironment(listener: () => void): () => void {
  environmentListeners.add(listener);
  startWatching();
  return () => {
    environmentListeners.delete(listener);
    stopWatching();
  };
}

/**
 * The same occurrence and words keep their node even after a presentation handoff. New words
 * replace it; a genuinely new occurrence uses a new owner object even if its words are equal.
 */
export function announceNotice(owner: object, text: string, politeness: NoticePoliteness): void {
  const previous = remembered.get(owner);
  const unchanged =
    previous !== undefined && previous.text === text && previous.politeness === politeness;
  if (unchanged && current.has(previous)) return;
  let item: Announcement;
  if (unchanged) {
    item = previous;
  } else {
    if (previous) {
      current.delete(previous);
      pending.delete(previous);
      previous.node.remove();
    }
    const node = document.createElement('p');
    node.textContent = text;
    item = { text, politeness, node, published: false };
    remembered.set(owner, item);
  }
  current.add(item);
  if (anchors.size === 0) return;
  routeHost();
  if (unchanged && item.published) {
    silenceMove();
    channel(item)?.append(item.node);
  } else if (restore !== undefined) {
    pending.add(item);
  } else {
    deliver(item);
  }
}

/** Removal is silent. The weak cache preserves identity without retaining abandoned events. */
export function withdrawNotice(owner: object, forget = false): void {
  const item = remembered.get(owner);
  if (!item) return;
  current.delete(item);
  pending.delete(item);
  item.node.remove();
  if (forget) remembered.delete(owner);
}

/**
 * Mount at each app entry. All mounts share exactly one stable host and two channels; the host
 * moves inside the active native modal, then back to the entry, without moving keyboard focus.
 * Notice presentations outside that modal (or otherwise hidden/inert) cannot publish through it.
 * This DOM routing is not a substitute for native browser and screen-reader acceptance.
 */
export function NoticeAnnouncer() {
  const anchorRef = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const node = anchorRef.current;
    if (!node) return;
    anchors.add(node);
    startWatching();
    routeHost();
    for (const item of current) {
      if (item.node.parentElement === channel(item)) continue;
      if (item.published) {
        silenceMove();
        channel(item)?.append(item.node);
      } else if (restore !== undefined) pending.add(item);
      else deliver(item);
    }
    return () => {
      anchors.delete(node);
      if (anchors.size > 0) routeHost();
      else {
        clearTimeout(restore);
        restore = undefined;
        pending.clear();
        // Keep this one detached host for StrictMode replay; no listener or timer retains it.
        host?.remove();
        polite?.setAttribute('aria-live', 'polite');
        assertive?.setAttribute('aria-live', 'assertive');
      }
      stopWatching();
    };
  }, []);
  return <span ref={anchorRef} hidden data-notice-announcer-anchor="" />;
}
