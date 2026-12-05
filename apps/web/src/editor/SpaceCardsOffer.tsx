import { useId, useLayoutEffect, useRef, useSyncExternalStore, type MouseEvent } from 'react';
import { Button } from '../components/ui/index.js';
import { Notice, type NoticeOccurrence } from '../components/ui/notice.js';
import type { ViewportGestureGate } from './viewport-gesture.js';

/** The offer panel's measured size in CSS pixels, which its result then keeps. */
export interface OfferBox {
  readonly width: number;
  readonly height: number;
}

// The offer and its result share one wrapper and one box, so the result covers what the offer did.
const WRAPPER = 'nokey pointer-events-none absolute inset-x-0 top-3 z-[5] flex justify-center px-4';
const BOX = 'pointer-events-auto w-full max-w-md min-w-0';

/**
 * The optional, persistent Space cards suggestion (#208, #626). The shared notice owns its
 * close control and announcement. Both controls use the canvas's existing viewport gate;
 * unavailable controls stay visible and focusable, so no press falls through to the canvas.
 * A pointer activation measures the original box before it leaves; keyboard input leaves no
 * shield. `nokey` keeps the canvas's Delete/Backspace and xyflow's Space-to-pan off its controls.
 */
export function SpaceCardsOffer({
  count,
  occurrence,
  viewport,
  onSpace,
  onDismiss,
}: {
  count: number;
  occurrence?: NoticeOccurrence;
  /** The canvas's gate: only `ready` lets the buttons act. */
  viewport: Pick<ViewportGestureGate, 'state' | 'subscribe'>;
  onSpace: (box: OfferBox | undefined) => void;
  onDismiss: (box: OfferBox | undefined) => void;
}) {
  const helpId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const gesture = useSyncExternalStore(viewport.subscribe, viewport.state);
  const settling = gesture === 'ready' ? undefined : gesture;
  // A press acts only when the buttons are shown available and the gate agrees right now.
  const guarded = (act: (box: OfferBox | undefined) => void) => (event: MouseEvent) => {
    if (settling || viewport.state() !== 'ready') return;
    const box = event.detail > 0 ? sectionRef.current?.getBoundingClientRect() : undefined;
    act(box && { width: box.width, height: box.height });
  };
  return (
    <div className={WRAPPER}>
      <section
        ref={sectionRef}
        aria-label={`${count} cards are stacked in one spot`}
        data-testid="space-cards-offer"
        className={BOX}
      >
        <Notice
          kind="warning"
          {...(occurrence ? { occurrence } : {})}
          title={`${count} cards are stacked in one spot`}
          closeLabel="Dismiss suggestion"
          closeGate={{
            unavailable: !!settling,
            gesture: settling,
            canClose: () => viewport.state() === 'ready',
          }}
          onClose={(event) => {
            const box =
              event && event.detail > 0 ? sectionRef.current?.getBoundingClientRect() : undefined;
            onDismiss(box && { width: box.width, height: box.height });
          }}
        >
          <p id={helpId} className="text-xs text-muted">
            Space cards puts them in columns that follow the connections. Only card positions
            change; Undo puts them back.
          </p>
          <Button
            variant="outline"
            size="sm"
            className="mt-2"
            aria-describedby={helpId}
            aria-disabled={settling ? true : undefined}
            data-gesture={settling}
            onClick={guarded(onSpace)}
          >
            Space cards
          </Button>
        </Notice>
      </section>
    </div>
  );
}

/**
 * The inert area left by a pointer activation, in the original measured box and same commit.
 * It has no result prose, controls, focus, announcement or event-cancelling handler. The next
 * press cannot reach what the offer covered, even after a separate result notice closes or
 * expires. It ends only at the next outside pointerdown, returning offer, new load or unmount.
 * Like the original shield, resizing may re-centre or shrink it; native hit testing is separate.
 */
export function SpaceCardsResult({
  box,
  onEnd,
}: {
  box: OfferBox;
  /** Called at a `pointerdown` outside the result. */
  onEnd: () => void;
}) {
  const ref = useRef<HTMLElement>(null);
  // A layout effect adds the listener in the commit that shows the result, before any press.
  useLayoutEffect(() => {
    const press = (event: PointerEvent) => {
      if (event.target instanceof Node && ref.current?.contains(event.target)) return;
      onEnd();
    };
    document.addEventListener('pointerdown', press, { capture: true, passive: true });
    return () => document.removeEventListener('pointerdown', press, { capture: true });
  }, [onEnd]);
  return (
    <div className={WRAPPER}>
      <section
        ref={ref}
        data-testid="space-cards-result"
        style={{ width: box.width, height: box.height }}
        className={`${BOX} overflow-hidden rounded-lg border border-default bg-surface-raised shadow-2 select-none`}
        aria-hidden="true"
      >
        <span />
      </section>
    </div>
  );
}

/** A real action's result, outside the inert box so its close is never under the next press. */
export function SpaceCardsFeedback({
  occurrence,
  message,
  kind,
  offset,
  viewport,
  onClose,
}: {
  occurrence: NoticeOccurrence;
  message: string;
  kind: 'report' | 'warning';
  /** Fixed for this action; removing the shield must not move a control during a press. */
  offset: number;
  viewport: Pick<ViewportGestureGate, 'state' | 'subscribe'>;
  onClose: (event?: MouseEvent<HTMLButtonElement>) => void;
}) {
  const gesture = useSyncExternalStore(viewport.subscribe, viewport.state);
  const settling = gesture === 'ready' ? undefined : gesture;
  const content = {
    occurrence,
    onClose,
    'aria-label': 'Space cards result',
    closeGate: {
      unavailable: !!settling,
      gesture: settling,
      canClose: () => viewport.state() === 'ready',
    },
  };
  return (
    <div className={WRAPPER} style={{ marginTop: offset }}>
      <div className={BOX}>
        {kind === 'report' ? (
          <Notice kind="report" tone="good" {...content}>
            {message}
          </Notice>
        ) : (
          <Notice kind="warning" {...content}>
            {message}
          </Notice>
        )}
      </div>
    </div>
  );
}
