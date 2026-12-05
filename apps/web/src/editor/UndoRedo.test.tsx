import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { newLoopDefinition } from './model.js';
import { useEditorStore } from './store.js';
import { UndoRedo } from './UndoRedo.js';

const store = () => useEditorStore.getState();

/** Two steps to undo: move start, then edit loop description. */
const twoSteps = () =>
  act(() => {
    store().moveNode('start', { x: 40, y: 80 });
    store().updateMeta({ description: 'about' });
  });

/** One step each way: Undo move start, and Redo edit loop description. */
const bothWays = () => {
  twoSteps();
  act(() => store().undo());
};

/** The history group's slots, Undo's then Redo's, each kept while its button is hidden. */
function historySlots() {
  const group = screen.getByRole('group', { name: /^History/ });
  const slots = [...group.querySelectorAll<HTMLElement>('[data-history-slot]')];
  return [slots[0]!, slots[1]!] as const;
}

describe('UndoRedo', () => {
  beforeEach(() => store().load('L1', newLoopDefinition('a')));
  afterEach(() => store().reset());

  it('shows each button only while it has a step, in a slot that keeps its place', async () => {
    const user = userEvent.setup();
    render(<UndoRedo apple={false} />);
    // A fresh loop has nothing to undo or redo: no buttons, only the history group and its slots.
    const history = screen.getByRole('group', { name: 'History, nothing to undo or redo' });
    expect(screen.queryAllByRole('button')).toEqual([]);
    // Not a Tab stop: it only takes the focus a vanished button held (#269).
    expect(history).toHaveAttribute('tabindex', '-1');
    const [undoSlot, redoSlot] = historySlots();
    expect(undoSlot).toHaveAttribute('data-history-slot', 'undo');
    expect(redoSlot).toHaveAttribute('data-history-slot', 'redo');
    // Each slot is a button's size, so an empty one moves nothing (positions: e2e/undo.spec.ts).
    for (const slot of [undoSlot, redoSlot])
      expect(slot).toHaveClass('size-8', 'pointer-coarse:size-11');

    act(() => store().moveNode('start', { x: 40, y: 80 }));
    const undo = within(undoSlot).getByRole('button', { name: 'Undo move start' });
    expect(undo).toHaveAttribute('title', 'Undo move start');
    expect(undo).toHaveAttribute('aria-keyshortcuts', 'Control+Z');
    expect(undo).not.toHaveAttribute('aria-disabled');
    // 32 px for a mouse, 44 px for a coarse pointer (the size is checked in e2e/undo.spec.ts).
    expect(undo).toHaveClass('size-8', 'pointer-coarse:size-11');
    expect(within(redoSlot).queryByRole('button')).toBeNull();
    expect(history).toHaveAccessibleName('History, nothing to redo');

    // Keyboard operable. Enter takes Undo's last step, and Undo goes with it: focus moves to the
    // group, not to Redo (a repeated Enter would press it) nor to the page.
    await user.tab();
    expect(undo).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(store().definition!.nodes[0]!.ui).toEqual({ x: 0, y: 80 });
    expect(undo).not.toBeInTheDocument();
    expect(history).toHaveFocus();
    expect(history).toHaveAccessibleName('History, nothing to undo');
    await user.keyboard('{Enter}');
    expect(store().definition!.nodes[0]!.ui).toEqual({ x: 0, y: 80 });
    // Tab goes on to Redo; Space presses it, and focus falls back to the group again.
    const redo = within(redoSlot).getByRole('button', { name: 'Redo move start' });
    expect(redo).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+Z Control+Y');
    await user.tab();
    expect(redo).toHaveFocus();
    await user.keyboard(' ');
    expect(store().definition!.nodes[0]!.ui).toEqual({ x: 40, y: 80 });
    expect(redo).not.toBeInTheDocument();
    expect(history).toHaveFocus();
    const undoAgain = within(undoSlot).getByRole('button', { name: 'Undo move start' });

    // The name is the button's text, not a label: looking up a field by label never finds it.
    act(() => store().updateMeta({ description: 'about' }));
    expect(undoAgain).toHaveAccessibleName('Undo edit loop description');
    expect(screen.queryAllByLabelText(/description/i)).toEqual([]);
  });

  it('keeps focus on a button with a next step, and never takes focus from elsewhere', async () => {
    const user = userEvent.setup();
    twoSteps();
    render(
      <>
        <button type="button">Elsewhere</button>
        <UndoRedo apple={false} />
      </>,
    );
    const undo = screen.getByRole('button', { name: 'Undo edit loop description' });
    act(() => undo.focus());
    await user.keyboard('{Enter}');
    // The same button now names the next step, and keeps focus.
    expect(undo).toHaveAccessibleName('Undo move start');
    expect(undo).toHaveFocus();
    // Focus elsewhere is not the history's: emptying the stack leaves it there.
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    act(() => elsewhere.focus());
    act(() => store().undo());
    expect(undo).not.toBeInTheDocument();
    expect(elsewhere).toHaveFocus();
  });

  it('never puts the opposite action under presses repeated in one place', async () => {
    const user = userEvent.setup();
    twoSteps();
    render(<UndoRedo apple={false} />);
    const [undoSlot, redoSlot] = historySlots();
    // A pointer kept in one place presses the button there, or its empty slot once it has gone.
    const press = (slot: HTMLElement) => user.click(slot.querySelector('button') ?? slot);
    await press(undoSlot);
    await press(undoSlot);
    expect(store().past).toEqual([]);
    await press(undoSlot);
    // The third press meets Undo's empty slot: nothing is redone, and Redo keeps its own slot.
    expect(store().future).toHaveLength(2);
    expect(within(redoSlot).getByRole('button')).toHaveAccessibleName('Redo move start');

    // A new edit after an undo ends the branch: Redo goes; a press on its place does nothing.
    await press(redoSlot);
    act(() => store().updateMeta({ description: 'other' }));
    expect(within(redoSlot).queryByRole('button')).toBeNull();
    await press(redoSlot);
    expect(store().past).toHaveLength(2);
    expect(store().future).toEqual([]);
    const undo = within(undoSlot).getByRole('button');
    expect(undo).toHaveAccessibleName('Undo edit loop description');
  });

  it('shows the Apple shortcuts on Apple platforms', () => {
    bothWays();
    render(<UndoRedo apple />);
    expect(screen.getByRole('button', { name: 'Undo move start' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Meta+Z',
    );
    expect(screen.getByRole('button', { name: 'Redo edit loop description' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Meta+Shift+Z',
    );
  });

  it('reads the platform by default', () => {
    bothWays();
    render(<UndoRedo />);
    expect(screen.getByRole('button', { name: 'Undo move start' })).toHaveAttribute(
      'aria-keyshortcuts',
      'Control+Z',
    );
  });
});
