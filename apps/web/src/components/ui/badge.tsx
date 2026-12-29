import type { HTMLAttributes } from 'react';
import { variants } from '../../lib/variants.js';
import { ellipsize } from './ellipsis.js';

export type Tone = 'neutral' | 'good' | 'bad' | 'warn' | 'info';

/**
 * Status tones: blue means success and orange failure (colour-blind safe), amber waiting or
 * attention, violet running or information. Anything that carries meaning pairs a tone with an
 * icon or a word, never colour alone.
 */
const TONE_CLASSES: Record<Tone, string> = {
  neutral: 'bg-status-neutral-bg text-status-neutral-fg',
  good: 'bg-status-good-bg text-status-good-fg',
  bad: 'bg-status-bad-bg text-status-bad-fg',
  warn: 'bg-status-warn-bg text-status-warn-fg',
  info: 'bg-status-info-bg text-status-info-fg',
};

/**
 * A small badge holding just a leading icon and its label (the span `ellipsize` makes) moves one
 * pixel from the gap to the label side (#886): the glyphs leave whitespace inside their boxes, so
 * the label side looked tighter than the icon side. At the default text scale that is 7 px, a 3 px
 * gap and 8 px inside the border, in place of 7, 4 and 7, so the label keeps exactly the room it
 * had; the gap stays the quarter-rem space unit less that pixel, so it still grows with enlarged
 * text. An icon alone, text alone and other arrangements keep the symmetric spacing, and forced
 * colours use the same spacing.
 */
const SMALL_ICON_LABEL =
  'has-[>svg:first-child+span:last-child]:gap-x-[calc(var(--space-1)_-_1px)] has-[>svg:first-child+span:last-child]:pe-[8px]';

const badgeClasses = variants({
  // The transparent border becomes visible in forced-colours mode, where backgrounds are dropped.
  // A badge never grows wider than its container, nor widens a grid column; overlong text ends in
  // an ellipsis (ellipsize). It does not shrink in a flex row, as before.
  base: 'inline-flex max-w-full min-w-0 shrink-0 items-center rounded-full border border-transparent font-semibold leading-none whitespace-nowrap',
  variants: {
    tone: TONE_CLASSES,
    size: {
      sm: ['h-5 gap-1 px-[7px] text-[11px] [&_svg]:size-[11px]', SMALL_ICON_LABEL],
      md: 'h-6 gap-[5px] px-2.5 text-xs has-[svg]:pl-[7px] [&_svg]:size-[13px] [&_svg]:stroke-[2.5]',
    },
  },
  defaults: { tone: 'neutral', size: 'md' },
});

export function Badge({
  tone,
  size,
  className,
  children,
  ...props
}: HTMLAttributes<HTMLSpanElement> & { tone?: Tone; size?: 'sm' | 'md' }) {
  return (
    <span className={badgeClasses({ tone, size, className })} {...props}>
      {ellipsize(children)}
    </span>
  );
}
