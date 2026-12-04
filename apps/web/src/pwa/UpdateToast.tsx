import { useEffect, useRef, useState } from 'react';
import { Button, createNoticeOccurrence, Notice } from '../components/ui/index.js';
import { focusFallback } from '../lib/focus.js';
import { usePwaStore } from './store.js';

/**
 * The waiting worker owns an Update/Later decision. This observer stays in the app layout;
 * replacing its Notice presentation does not create another prompt or replay its announcement.
 * A different waiting worker, or a prompt after Later, is a new occurrence. Applying or vetoing
 * the same worker keeps its occurrence and the store's existing guarded-update semantics.
 */
export function UpdateToast() {
  const needRefresh = usePwaStore((s) => s.needRefresh);
  const applyUpdate = usePwaStore((s) => s.applyUpdate);
  const confirm = usePwaStore((s) => s.confirm);
  const dismiss = usePwaStore((s) => s.dismiss);
  const applying = usePwaStore((s) => s.applying);
  const blockedReason = usePwaStore((s) => s.blockedReason);
  const [prompt, setPrompt] = useState(() => ({
    applyUpdate,
    needRefresh,
    occurrence: createNoticeOccurrence(),
  }));
  if (prompt.applyUpdate !== applyUpdate || prompt.needRefresh !== needRefresh)
    setPrompt({ applyUpdate, needRefresh, occurrence: createNoticeOccurrence() });

  const containerRef = useRef<HTMLDivElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const heldFocusRef = useRef(false);
  useEffect(() => {
    const track = (event: FocusEvent) => {
      heldFocusRef.current =
        event.target instanceof Node && (containerRef.current?.contains(event.target) ?? false);
    };
    document.addEventListener('focusin', track);
    return () => document.removeEventListener('focusin', track);
  }, []);
  useEffect(() => {
    if (needRefresh) return;
    if (heldFocusRef.current && document.activeElement === document.body)
      focusFallback(
        previousFocusRef.current?.isConnected
          ? previousFocusRef.current
          : (document.querySelector('main h1') ?? document.querySelector('h1')),
      );
    heldFocusRef.current = false;
  }, [needRefresh]);

  if (!needRefresh) return null;
  return (
    <div
      ref={containerRef}
      className="contents"
      onFocusCapture={(event) => {
        if (
          event.relatedTarget instanceof HTMLElement &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          previousFocusRef.current = event.relatedTarget;
      }}
    >
      <Notice
        kind="decision"
        tone="info"
        aria-label="Update available"
        occurrence={prompt.occurrence}
        // Keep the existing compact bottom-right update placement and reserved magenta dot/edge.
        // Position and accent stay local; decision behaviour and announcements come from Notice.
        className="fixed right-6 bottom-6 z-50 flex! items-center gap-3 overflow-hidden rounded-lg! border border-l! border-default bg-surface-overlay! py-3 pr-3 pl-4 text-sm font-medium text-default shadow-3 before:absolute before:inset-y-0 before:left-0 before:w-[3px] before:bg-accent-highlight before:glow-highlight-edge max-sm:inset-x-4 max-sm:bottom-4 [&>svg]:hidden [&>div:last-child]:mt-0"
        actions={
          <>
            <Button size="sm" onClick={confirm} disabled={applying}>
              {applying ? 'Checking…' : 'Update'}
            </Button>
            <Button size="sm" variant="ghost" onClick={dismiss} disabled={applying}>
              Later
            </Button>
          </>
        }
      >
        <div className="flex items-center gap-3">
          <span
            aria-hidden="true"
            className="size-2 shrink-0 rounded-full bg-accent-highlight ring-4 ring-accent-highlight-subtle"
          />
          <span className="max-sm:flex-1">
            A new version is available
            {blockedReason && <span className="block text-xs text-muted">{blockedReason}</span>}
          </span>
        </div>
      </Notice>
    </div>
  );
}
