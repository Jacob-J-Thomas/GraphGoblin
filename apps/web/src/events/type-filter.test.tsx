import { fireEvent, render, screen } from '@testing-library/react';
import type { ReactElement, ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  EVENT_LINK_CLASS,
  EventTypeCell,
  isPlainActivation,
  shouldFocusTypeClear,
  typeFilterSearch,
  typeLinkName,
  type Activation,
} from './type-filter.js';

const BEFORE = '2099-01-01T00:00:00.000Z';
const BEFORE_QUERY = 'before=2099-01-01T00%3A00%3A00.000Z';
const EXACT = 'a b&c#d%e é';
const PLAIN: Activation = {
  defaultPrevented: false,
  button: 0,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
};
/** Clicks left to the browser, which opens the link's href as it normally would. */
const LEFT_TO_BROWSER: [string, Partial<Activation>][] = [
  ['Ctrl', { ctrlKey: true }],
  ['Cmd', { metaKey: true }],
  ['Shift', { shiftKey: true }],
  ['Alt', { altKey: true }],
  ['middle', { button: 1 }],
  ['already cancelled', { defaultPrevented: true }],
];

/** The element EventTypeCell returns, as these tests read it. */
type CellElement = ReactElement<{
  className?: string;
  href?: string;
  'aria-label'?: string;
  onClick?: (event: Activation & { preventDefault: () => void }) => void;
  children?: ReactNode;
}>;

function cell(
  type: string,
  activeType: string | null,
  search = new URLSearchParams(),
  onApply = vi.fn(),
): CellElement {
  return EventTypeCell({ type, activeType, search, onApply }) as CellElement;
}

function renderCell(type: string, activeType: string | null, search = new URLSearchParams()) {
  const onApply = vi.fn();
  const view = render(
    <EventTypeCell type={type} activeType={activeType} search={search} onApply={onApply} />,
  );
  return { ...view, onApply };
}

describe('EventTypeCell and type filter helpers (#856)', () => {
  it('renders another type as a native link named for what it does, in the page link style', () => {
    renderCell('issue-ready', null);
    const link = screen.getByRole('link', { name: 'Show only issue-ready events' });
    expect(link.tagName).toBe('A');
    expect(link).toHaveAttribute('href', '?type=issue-ready');
    expect(link).toHaveAttribute('class', EVENT_LINK_CLASS);
    expect(EVENT_LINK_CLASS).toBe('touch-target text-link underline-offset-[3px] hover:underline');
    expect(link).not.toHaveAttribute('role');
    expect(link).not.toHaveAttribute('aria-live');
    expect(link.children).toHaveLength(1);
    expect(link.firstElementChild?.tagName).toBe('CODE');
    expect(link.textContent).toBe('issue-ready');
    expect(typeLinkName('issue-ready')).toBe('Show only issue-ready events');
  });

  it('keeps the active type plain code without an href or handler, and links any other type', () => {
    const active = cell('chosen', 'chosen', new URLSearchParams('type=chosen'));
    expect(active.type).toBe('code');
    expect('href' in active.props).toBe(false);
    expect('onClick' in active.props).toBe(false);
    expect(active.props.children).toBe('chosen');
    expect(cell('other', 'chosen', new URLSearchParams('type=chosen')).type).toBe('a');
    expect(cell('chosen', null).type).toBe('a');

    renderCell('chosen', 'chosen', new URLSearchParams('type=chosen'));
    expect(screen.getByText('chosen').tagName).toBe('CODE');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('applies type first and keeps only a current before, dropping every other parameter', () => {
    expect(typeFilterSearch(new URLSearchParams(), 'chosen')).toBe('type=chosen');
    const paged = new URLSearchParams('type=old&limit=1');
    expect(typeFilterSearch(paged, 'chosen')).toBe('type=chosen');
    const current = new URLSearchParams(`cursor=abc&${BEFORE_QUERY}&anchor=event-1&type=old`);
    const next = typeFilterSearch(current, 'chosen');
    expect(next).toBe(`type=chosen&${BEFORE_QUERY}`);
    expect(new URLSearchParams(next).get('before')).toBe(BEFORE);
    expect(cell('chosen', null, current).props.href).toBe(`?${next}`);
  });

  it('hands only an unmodified, uncancelled primary click to the page', () => {
    expect(isPlainActivation(PLAIN)).toBe(true);
    for (const [name, change] of LEFT_TO_BROWSER) {
      expect(isPlainActivation({ ...PLAIN, ...change }), name).toBe(false);
    }

    const onApply = vi.fn();
    const link = cell('issue-ready', null, new URLSearchParams(BEFORE_QUERY), onApply);
    for (const [name, change] of LEFT_TO_BROWSER) {
      const preventDefault = vi.fn();
      link.props.onClick!({ ...PLAIN, ...change, preventDefault });
      expect(preventDefault, name).not.toHaveBeenCalled();
    }
    expect(onApply).not.toHaveBeenCalled();

    const preventDefault = vi.fn();
    link.props.onClick!({ ...PLAIN, preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith('issue-ready', `type=issue-ready&${BEFORE_QUERY}`);
  });

  it('carries a type with a space, &, #, % and a non-ASCII letter through exactly', () => {
    const { onApply } = renderCell(EXACT, null, new URLSearchParams(BEFORE_QUERY));
    const link = screen.getByRole('link', { name: `Show only ${EXACT} events` });
    expect(link).toHaveAttribute('aria-label', typeLinkName(EXACT));
    expect(link.textContent).toBe(EXACT);
    const href = link.getAttribute('href') ?? '';
    expect(href.startsWith('?')).toBe(true);
    expect(href.indexOf('#')).toBe(-1);
    expect(href.slice(1)).toBe(typeFilterSearch(new URLSearchParams(BEFORE_QUERY), EXACT));
    const linked = new URLSearchParams(href.slice(1));
    expect(linked.get('type')).toBe(EXACT);
    expect(linked.get('before')).toBe(BEFORE);

    expect(fireEvent.click(link)).toBe(false);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledWith(EXACT, href.slice(1));
  });

  it('moves focus only when the recorded request is the type that now shows', () => {
    expect(shouldFocusTypeClear('chosen', 'chosen')).toBe(true);
    expect(shouldFocusTypeClear(null, 'chosen')).toBe(false);
    expect(shouldFocusTypeClear('chosen', null)).toBe(false);
    expect(shouldFocusTypeClear(null, null)).toBe(false);
    expect(shouldFocusTypeClear('other', 'chosen')).toBe(false);
  });
});
