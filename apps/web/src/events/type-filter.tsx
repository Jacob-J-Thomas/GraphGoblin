/**
 * The Events page's row type link (#856). Nothing here uses hooks or the router, so each part can
 * be called directly. A plain activation hands the filter to the page, which applies it through
 * its own search params; a modified, middle or already-cancelled click is left to the browser,
 * whose href opens the same filtered address.
 */

/** The Events page's link style, shared by its run, loop and type links. */
export const EVENT_LINK_CLASS = 'touch-target text-link underline-offset-[3px] hover:underline';

/** The parts of a click that decide whether the page or the browser follows a type link. */
export interface Activation {
  defaultPrevented: boolean;
  button: number;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
}

/** A type link's accessible name: what it does, with the visible type. */
export function typeLinkName(type: string): string {
  return `Show only ${type} events`;
}

/**
 * The search a type link applies: `type` first, then the current `before` if there is one. No
 * other parameter is carried, so the list starts again from the newest page.
 */
export function typeFilterSearch(current: URLSearchParams, type: string): string {
  const next = new URLSearchParams();
  next.set('type', type);
  const before = current.get('before');
  if (before !== null) next.set('before', before);
  return next.toString();
}

/** An unmodified, uncancelled primary click. Enter on a link produces one. */
export function isPlainActivation(event: Activation): boolean {
  return (
    !event.defaultPrevented &&
    event.button === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.altKey
  );
}

/** Whether the type now shown is the one a row's link has just applied. */
export function shouldFocusTypeClear(request: string | null, type: string | null): boolean {
  return type !== null && request === type;
}

/**
 * A row's type. While it is the active filter it is plain code, since a link could do nothing.
 * Otherwise it is a native link to the filtered address, named for what it does; a plain
 * activation stays in the page through `onApply`.
 */
export function EventTypeCell({
  type,
  activeType,
  search,
  onApply,
}: {
  type: string;
  activeType: string | null;
  search: URLSearchParams;
  onApply: (type: string, search: string) => void;
}) {
  if (type === activeType) return <code>{type}</code>;
  const next = typeFilterSearch(search, type);
  return (
    <a
      className={EVENT_LINK_CLASS}
      href={`?${next}`}
      aria-label={typeLinkName(type)}
      onClick={(event) => {
        if (!isPlainActivation(event)) return;
        event.preventDefault();
        onApply(type, next);
      }}
    >
      <code>{type}</code>
    </a>
  );
}
