import { useEffect, useRef } from 'react';
import { Icon } from '../components/icons/index.js';
import { Button } from '../components/ui/index.js';
import { useEditorStore } from './store.js';
import { historyShortcuts, isApplePlatform, type HistoryDirection } from './useUndoShortcuts.js';

/**
 * The history buttons' own classes on top of the ghost icon button: a 44 px target where the
 * primary pointer is coarse (touch), and no press movement. The ghost style nudges a pressed
 * button down 1 px, which moves it out from under the pointer: a press held on its top pixel row
 * lost the click (#208). These two stay where they are and show the press as a strong border
 * instead. The `!` makes
 * the override win over the ghost style's own `:active` rule whatever order the stylesheet emits
 * them in. Only these buttons change; the shared button styles are untouched.
 */
const HISTORY_BUTTON = 'pointer-coarse:size-11 active:translate-none! active:border-strong';

/**
 * A history button's place: its 32 px (44 px for touch), kept while the button is hidden (#629),
 * so neither button moves when the other comes or goes, and a pointer that stays where it pressed
 * meets an empty slot, never the opposite action (#479, #208).
 */
const HISTORY_SLOT = 'flex size-8 shrink-0 pointer-coarse:size-11';

/**
 * One of the toolbar's history buttons in its slot, named by what it will change ("Undo move
 * start"). With nothing to undo or redo it is hidden, not dimmed (#629): it could do nothing, and
 * the empty slot keeps its place. The name is visually hidden text
 * rather than `aria-label`, so it is never taken for the label of a field it mentions (a lookup
 * by label such as "Description" finds the field, not "Undo edit loop description").
 */
function HistoryButton({
  direction,
  step,
  shortcut,
}: {
  direction: HistoryDirection;
  /** The label of the step it would undo or redo, if any. */
  step: string | undefined;
  shortcut: string;
}) {
  if (step === undefined) return <span data-history-slot={direction} className={HISTORY_SLOT} />;
  const name = `${direction === 'undo' ? 'Undo' : 'Redo'} ${step}`;
  return (
    <span data-history-slot={direction} className={HISTORY_SLOT}>
      <Button
        size="icon"
        variant="ghost"
        // 32 px for a mouse (the icon size), 44 px for touch.
        className={HISTORY_BUTTON}
        title={name}
        data-history={direction}
        aria-keyshortcuts={shortcut}
        onClick={() => {
          useEditorStore.getState()[direction]();
        }}
      >
        <Icon name={direction} />
        <span className="sr-only">{name}</span>
      </Button>
    </span>
  );
}

/**
 * The history group's name. Focus lands on the group when the button it was on goes with its last
 * step (#269), so the name says what is not possible.
 */
function groupName(canUndo: boolean, canRedo: boolean): string {
  if (canUndo) return canRedo ? 'History' : 'History, nothing to redo';
  return canRedo ? 'History, nothing to undo' : 'History, nothing to undo or redo';
}

/**
 * The editor toolbar's Undo and Redo buttons (#17); the shortcuts are in useUndoShortcuts. Each is
 * shown only while it has a step (#629), in a group that keeps both slots. When the button that
 * holds focus goes with its last step, focus moves to the group (#269): not to the opposite
 * action, which a repeated Enter or Space would press, nor to the page. A keyboard user sees the
 * group's focus ring there; focus anywhere else (the canvas, a field, a node editor) stays put.
 */
export function UndoRedo({ apple = isApplePlatform() }: { apple?: boolean }) {
  const undoStep = useEditorStore((s) => s.past.at(-1)?.label);
  const redoStep = useEditorStore((s) => s.future.at(-1)?.label);
  const shortcuts = historyShortcuts(apple);
  const groupRef = useRef<HTMLDivElement>(null);
  // A store listener runs as the step is taken, before React removes the button whose stack has
  // emptied: if that button holds focus, it moves to the group and never falls to the page.
  useEffect(
    () =>
      useEditorStore.subscribe((state) => {
        const box = groupRef.current;
        const focused = document.activeElement;
        if (!box || !(focused instanceof HTMLElement) || !box.contains(focused)) return;
        const gone =
          focused.dataset.history === 'undo'
            ? state.past.length === 0
            : focused.dataset.history === 'redo' && state.future.length === 0;
        if (gone) box.focus();
      }),
    [],
  );
  return (
    <div
      ref={groupRef}
      role="group"
      aria-label={groupName(undoStep !== undefined, redoStep !== undefined)}
      // Not a Tab stop: it only takes the focus a vanished button held (#269).
      tabIndex={-1}
      className="flex items-center gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
    >
      <HistoryButton direction="undo" step={undoStep} shortcut={shortcuts.undo} />
      <HistoryButton direction="redo" step={redoStep} shortcut={shortcuts.redo} />
    </div>
  );
}
