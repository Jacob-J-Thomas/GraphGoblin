/**
 * Small icon badges (#886). An icon and a short label in a small badge read as one centred group:
 * one CSS pixel moved from the gap to the label side, so at the default text scale the icon side
 * has 7 px inside the border, the gap is 3 px and the label side has 8 px, and a label keeps
 * exactly the room it had. Height, typography, colours, tone meanings, forced colours, truncation,
 * text-only badges and medium badges stay as they were. The checks measure the editor's and the
 * Runs table's own badges, and copies of them made in the page for arrangements and widths the
 * app does not show. The last test attaches the four captures for joint review.
 */
import { RunRecordSchema, type RunRecord } from '@graphgoblin/contracts';
import { fakeUlid, samplePin } from '@graphgoblin/contracts/testing';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { approvalLoop, expect, openDraftTab, test, uniqueLoopName } from './fixtures.js';

// page.route must see the Runs list request, and it skips requests a service worker handles.
test.use({ serviceWorkers: 'block' });

/** CSS px: fractional layout may put an edge this far from its whole-pixel position. */
const TOLERANCE = 0.5;

/**
 * The small badge at the default text scale. Height, type, icon, the text-only insets and the gap
 * between other children are as before #886; the icon-and-label insets and gap are #886's.
 */
const SMALL = {
  height: 20,
  fontSize: 11,
  fontWeight: 600,
  icon: 11,
  stroke: 2,
  /** Text only, either side. */
  inset: 7,
  /** Between two children that are not an icon and its label: a quarter rem. */
  gap: 4,
  iconSide: 7,
  iconGap: 3,
  labelSide: 8,
} as const;

/** The medium badge at the default text scale, as before #886. */
const MEDIUM = {
  height: 24,
  fontSize: 12,
  icon: 13,
  stroke: 2.5,
  /** Text only, either side; with an icon, the label side. */
  inset: 10,
  iconSide: 7,
  gap: 5,
} as const;

/**
 * The horizontal room around a label before #886: borders, insets, icon and gap. A label exactly
 * this much narrower than its badge's box fits, and one pixel less cuts it short. Small text is
 * 1 + 7 + 7 + 1, small icon 1 + 7 + 11 + 4 + 7 + 1, medium text 1 + 10 + 10 + 1 and medium icon
 * 1 + 7 + 13 + 5 + 10 + 1.
 */
const ALLOCATION = { smallText: 16, smallIcon: 31, mediumText: 22, mediumIcon: 37 } as const;

type Theme = 'light' | 'dark';
type Tone = 'neutral' | 'good' | 'bad' | 'warn' | 'info';

const THEMES = ['light', 'dark'] as const satisfies readonly Theme[];

/** Each tone's fill and text colour in both themes: the palette before #886. */
const TONES: Record<Theme, Record<Tone, { background: string; color: string }>> = {
  light: {
    neutral: { background: 'rgb(237, 235, 230)', color: 'rgb(51, 48, 43)' },
    good: { background: 'rgb(220, 232, 254)', color: 'rgb(30, 59, 126)' },
    bad: { background: 'rgb(255, 228, 208)', color: 'rgb(124, 49, 16)' },
    warn: { background: 'rgb(254, 240, 195)', color: 'rgb(116, 73, 13)' },
    info: { background: 'rgb(234, 228, 254)', color: 'rgb(72, 43, 142)' },
  },
  dark: {
    neutral: { background: 'rgb(43, 39, 35)', color: 'rgb(224, 221, 214)' },
    good: { background: 'rgb(19, 33, 63)', color: 'rgb(189, 212, 252)' },
    bad: { background: 'rgb(53, 23, 7)', color: 'rgb(254, 199, 160)' },
    warn: { background: 'rgb(46, 33, 8)', color: 'rgb(253, 224, 138)' },
    info: { background: 'rgb(33, 22, 64)', color: 'rgb(214, 203, 253)' },
  },
};

/**
 * Every run status with what it means (its tone: blue success, orange failure, amber waiting or
 * attention, violet running, neutral otherwise) and the glyph beside its word.
 */
const STATUSES = [
  { status: 'queued', tone: 'neutral', glyph: 'queued' },
  { status: 'running', tone: 'info', glyph: 'running' },
  { status: 'waiting', tone: 'warn', glyph: 'wait' },
  { status: 'paused', tone: 'warn', glyph: 'paused' },
  { status: 'succeeded', tone: 'good', glyph: 'succeeded' },
  { status: 'failed', tone: 'bad', glyph: 'failed' },
  { status: 'cancelled', tone: 'neutral', glyph: 'cancelled' },
  { status: 'exhausted', tone: 'bad', glyph: 'exhausted' },
] as const satisfies readonly { status: RunRecord['status']; tone: Tone; glyph: string }[];

/** One run in each status, checked against the API's run contract, newest first. */
const RUNS: RunRecord[] = STATUSES.map(({ status }, index) =>
  RunRecordSchema.parse({
    id: fakeUlid(`badge-run-${status}`),
    ownerId: 'local',
    loopId: fakeUlid('badge-loop'),
    versionId: fakeUlid('badge-version'),
    pinned: samplePin(),
    invocationId: fakeUlid(`badge-invocation-${status}`),
    status,
    iteration: 1,
    createdAt: `2026-12-27T12:0${STATUSES.length - 1 - index}:00.000Z`,
    lastEventSeq: 0,
  }),
);

/** The views captured for review: both themes on a narrow screen and on a desktop screen. */
const VIEWS = [
  { theme: 'light', width: 360, height: 780 },
  { theme: 'dark', width: 360, height: 780 },
  { theme: 'light', width: 1440, height: 900 },
  { theme: 'dark', width: 1440, height: 900 },
] as const satisfies readonly { theme: Theme; width: number; height: number }[];

/** A label far longer than any box it is put in here. */
const OVERLONG = 'a long badge label that cannot fit '.repeat(6).trim();

/** Inherited properties that shape text, carried from a badge to its copies and to a probe. */
const TYPOGRAPHY = [
  'font-family',
  'font-style',
  'font-stretch',
  'letter-spacing',
  'word-spacing',
  'font-feature-settings',
  'font-variation-settings',
  'font-kerning',
  'text-transform',
];

/** The id of the temporary container that holds copies of badges; withCopies removes it. */
const COPIES = 'badge-copies';

interface IconGeometry {
  glyph: string | null;
  width: number;
  height: number;
  /** Vertical centre. */
  middle: number;
  stroke: number;
  color: string;
}

interface LabelGeometry {
  text: string;
  width: number;
  height: number;
  /** Vertical centre. */
  middle: number;
  fontSize: number;
  fontWeight: number;
  lineHeight: number;
  whiteSpace: string;
  overflowX: string;
  textOverflow: string;
  scrollWidth: number;
  clientWidth: number;
}

/** Where a badge's parts are, in CSS px, and how it is drawn. */
interface Geometry {
  /** The badge's children by tag name, in order. */
  children: string[];
  width: number;
  height: number;
  /** How far the badge's right edge lies beyond the box it sits in. */
  beyondBox: number;
  borderWidths: number[];
  borderStyle: string;
  borderColor: string;
  background: string;
  color: string;
  /** From the inner edge of the border to the first child. */
  start: number;
  /** From the last child to the far inner edge of the border. */
  end: number;
  /** The space between each child and the next. */
  gaps: number[];
  /** The badge's vertical centre. */
  middle: number;
  icon: IconGeometry | null;
  label: LabelGeometry | null;
}

/** `actual` is within TOLERANCE of `expected`; a missing value fails. */
function near(actual: number | undefined, expected: number, what: string): void {
  const off = Math.abs((actual ?? Number.NaN) - expected);
  expect(off, `${what}: ${String(actual)}, not ${expected}`).toBeLessThanOrEqual(TOLERANCE);
}

function measure(badge: Locator): Promise<Geometry> {
  return badge.evaluate((element): Geometry => {
    const middle = (rect: DOMRect) => (rect.top + rect.bottom) / 2;
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const borderWidths = [
      style.borderTopWidth,
      style.borderRightWidth,
      style.borderBottomWidth,
      style.borderLeftWidth,
    ].map(parseFloat);
    const children = [...element.children];
    const rects = children.map((child) => child.getBoundingClientRect());
    const first = rects[0];
    const last = rects.at(-1);
    if (!first || !last) throw new Error('The badge has no children');
    const icon = children.find((child) => child.localName === 'svg');
    const label = children.find((child) => child.localName === 'span');
    const parent = element.parentElement?.getBoundingClientRect();
    const iconGeometry = (svg: Element) => {
      const rect = svg.getBoundingClientRect();
      const css = getComputedStyle(svg);
      return {
        glyph: svg.getAttribute('data-icon'),
        width: rect.width,
        height: rect.height,
        middle: middle(rect),
        stroke: parseFloat(css.strokeWidth),
        color: css.color,
      };
    };
    const labelGeometry = (span: Element) => {
      const rect = span.getBoundingClientRect();
      const css = getComputedStyle(span);
      return {
        text: span.textContent ?? '',
        width: rect.width,
        height: rect.height,
        middle: middle(rect),
        fontSize: parseFloat(css.fontSize),
        fontWeight: Number(css.fontWeight),
        lineHeight: parseFloat(css.lineHeight),
        whiteSpace: css.whiteSpace,
        overflowX: css.overflowX,
        textOverflow: css.textOverflow,
        scrollWidth: span.scrollWidth,
        clientWidth: span.clientWidth,
      };
    };
    return {
      children: children.map((child) => child.localName),
      width: box.width,
      height: box.height,
      beyondBox: box.right - (parent?.right ?? Number.NaN),
      borderWidths,
      borderStyle: style.borderTopStyle,
      borderColor: style.borderTopColor,
      background: style.backgroundColor,
      color: style.color,
      start: first.left - box.left - (borderWidths[3] ?? Number.NaN),
      end: box.right - (borderWidths[1] ?? Number.NaN) - last.right,
      gaps: rects.slice(1).map((rect, index) => rect.left - rects[index]!.right),
      middle: middle(box),
      icon: icon ? iconGeometry(icon) : null,
      label: label ? labelGeometry(label) : null,
    };
  });
}

/** An icon and its label, centred together, with #886's insets and the given gap. */
function expectIconGroup(geometry: Geometry, what: string, gap: number): void {
  const label = geometry.label?.middle ?? Number.NaN;
  expect(geometry.children, what).toEqual(['svg', 'span']);
  near(geometry.start, SMALL.iconSide, `${what}: icon side`);
  near(geometry.gaps[0], gap, `${what}: gap`);
  near(geometry.end, SMALL.labelSide, `${what}: label side`);
  near(geometry.icon?.middle, label, `${what}: icon and label centres`);
  near(geometry.icon?.middle, geometry.middle, `${what}: group centred in the badge`);
}

/** A label alone, with the same inset on either side. */
function expectTextOnly(geometry: Geometry, what: string, inset: number): void {
  expect(geometry.children, what).toEqual(['span']);
  expect(geometry.gaps, what).toEqual([]);
  near(geometry.start, inset, `${what}: leading inset`);
  near(geometry.end, inset, `${what}: trailing inset`);
}

/** A small badge's height, border and type at the default text scale, as before #886. */
function expectSmallType(geometry: Geometry, what: string): void {
  near(geometry.height, SMALL.height, `${what}: height`);
  expect(geometry.borderWidths, what).toEqual([1, 1, 1, 1]);
  near(geometry.label?.fontSize, SMALL.fontSize, `${what}: text size`);
  expect(geometry.label?.fontWeight, `${what}: weight`).toBe(SMALL.fontWeight);
  near(geometry.label?.lineHeight, SMALL.fontSize, `${what}: line height`);
}

/** Geist has loaded and two frames have passed, so text and layout are final. */
async function settle(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        await document.fonts.ready;
        return [...document.fonts].some(
          (face) => face.family.replace(/"/g, '') === 'Geist' && face.status === 'loaded',
        );
      }),
    )
    .toBe(true);
  await page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}

const rootFontSize = (page: Page) =>
  page.evaluate(() => parseFloat(getComputedStyle(document.documentElement).fontSize));

/** Run `check` with the root text at 200% (text enlargement, not zoom), then restore it. */
async function atDoubleText(page: Page, check: () => Promise<void>): Promise<void> {
  const base = await rootFontSize(page);
  const style = await page.addStyleTag({ content: 'html { font-size: 200% !important; }' });
  try {
    await expect.poll(() => rootFontSize(page)).toBe(base * 2);
    await settle(page);
    await check();
  } finally {
    await style.evaluate((element) => (element as Element).remove());
    await expect.poll(() => rootFontSize(page)).toBe(base);
  }
}

interface BadgeLoop {
  loopId: string;
  name: string;
}

/** A loop whose inference node has an expression that does not compile and an output schema. */
async function createBadgeLoop(request: APIRequestContext): Promise<BadgeLoop> {
  const name = uniqueLoopName('badge spacing');
  const definition = approvalLoop(name);
  const inference = {
    kind: 'inference',
    label: 'Badge node',
    config: {
      prompt: { template: 'Hi' },
      input: [{ op: 'drop', target: 'messages', where: 'vars.' }],
      output: { schema: { jsonSchema: {} } },
    },
  };
  const nodes = definition.nodes.map((node) =>
    node.id === 'approve' ? { ...node, ...inference } : node,
  );
  const body = { definition: { ...definition, nodes } };
  const created = await request.post('/loops', { data: body });
  expect(created.status()).toBe(201);
  const { loop } = (await created.json()) as { loop: { id: string } };
  return { loopId: loop.id, name };
}

/** The editor's badges this spec measures, in a node editor opened from the keyboard. */
interface EditorBadges {
  dialog: Locator;
  /** The Context tab's alert triangle and "1 error": small, bad tone. */
  alert: Locator;
  /** Advanced options' "1 set": small, neutral, text only. */
  set: Locator;
  /** The toolbar's "draft only": medium, neutral, text only. */
  draft: Locator;
  /** The node's issue count, a separately styled button that opens the issue popover. */
  issues: Locator;
}

/** Open the loop's editor, then its inference node's editor from the keyboard, fonts loaded. */
async function openEditor(page: Page, loop: BadgeLoop): Promise<EditorBadges> {
  await openDraftTab(page, loop.loopId, loop.name);
  const node = page.locator('.react-flow__node[data-id="approve"]');
  await expect(node).toBeVisible();
  await node.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Edit inference approve' });
  await expect(dialog).toBeVisible();
  const context = dialog.getByRole('tab', { name: /^Context.*1 error$/ });
  const advanced = dialog.getByRole('button', { name: /^Advanced\b/ });
  await expect(advanced).toHaveAccessibleName('Advanced 1 set');
  const badges: EditorBadges = {
    dialog,
    alert: context.locator('span.rounded-full:has(> svg[data-icon="alert"])'),
    set: advanced.locator('span.rounded-full', { hasText: /^1 set$/ }),
    draft: page.locator('span.rounded-full', { hasText: /^draft only$/ }).first(),
    issues: dialog.getByRole('button', { name: /issues? on approve$/ }),
  };
  for (const badge of [badges.alert, badges.set]) {
    await expect(badge).toHaveCount(1);
  }
  await expect(badges.draft).toBeVisible();
  await settle(page);
  return badges;
}

/** The cross-and-Error badge on the issue popover's expression issue. */
const issueBadge = (popover: Locator) =>
  popover
    .getByRole('button', { name: /EXPRESSION_INVALID/ })
    .locator('span.rounded-full:has(> svg[data-icon="failed"])');

/** Pin the node's issue popover open and return its row's cross-and-Error badge. */
async function openIssueRow(page: Page, issues: Locator): Promise<Locator> {
  await issues.click();
  const popover = page.getByRole('dialog', { name: 'Issues on approve' });
  await expect(popover).toBeVisible();
  const error = issueBadge(popover);
  await expect(error).toHaveText('Error');
  return error;
}

/** The issue row's cross-and-Error badge and the Context tab's alert-and-1-error badge. */
async function smallIconBadges(page: Page, badges: EditorBadges) {
  const error = await openIssueRow(page, badges.issues);
  return [
    { badge: error, text: 'Error', glyph: 'failed' },
    { badge: badges.alert, text: '1 error', glyph: 'alert' },
  ] as const;
}

/** What a copy of a badge changes. */
interface Change {
  /** The label's new text. */
  text?: string;
  /** Leave out the label or the icon. */
  without?: 'label' | 'icon';
  /** Put a second text element right after the label. */
  secondLabel?: boolean;
  /** The width of the copy's box in CSS px; without it the box fits the copy. */
  width?: number;
}

/**
 * Copy a rendered badge, classes and all, into a box of its own in the temporary container, with
 * the original's inherited typography, and change only what `change` says.
 */
async function copyBadge(source: Locator, name: string, change: Change = {}): Promise<Locator> {
  await source.evaluate(
    (original, { id, name, change, typography }) => {
      let container = document.getElementById(id);
      if (!container) {
        container = document.createElement('div');
        container.id = id;
        container.style.cssText =
          'position: fixed; top: 0; left: 0; width: max-content; pointer-events: none';
        document.body.append(container);
      }
      const inherited = getComputedStyle(original);
      const box = document.createElement('div');
      for (const property of typography) {
        box.style.setProperty(property, inherited.getPropertyValue(property));
      }
      box.style.width = change.width === undefined ? 'max-content' : `${change.width}px`;
      const copy = original.cloneNode(true) as Element;
      copy.setAttribute('data-badge-copy', name);
      const label = copy.querySelector(':scope > span');
      if (change.text !== undefined) {
        if (!label) throw new Error(`${name}: the badge has no label`);
        label.textContent = change.text;
      }
      if (change.secondLabel && label) label.after(label.cloneNode(true));
      if (change.without === 'label') label?.remove();
      if (change.without === 'icon') copy.querySelector(':scope > svg')?.remove();
      box.append(copy);
      container.append(box);
    },
    { id: COPIES, name, change, typography: TYPOGRAPHY },
  );
  return source.page().locator(`[data-badge-copy="${name}"]`);
}

/** Put a copy of `from`'s icon first in the copy named `name`. */
async function addIcon(from: Locator, name: string): Promise<void> {
  await from.evaluate((original, copyName) => {
    const icon = original.querySelector(':scope > svg');
    const copy = document.querySelector(`[data-badge-copy="${copyName}"]`);
    if (!icon || !copy) throw new Error(`${copyName}: no icon to copy, or no copy`);
    copy.prepend(icon.cloneNode(true));
  }, name);
}

/** Run `check`, then remove every copy, whether or not it passed. */
async function withCopies(page: Page, check: () => Promise<void>): Promise<void> {
  try {
    await check();
  } finally {
    await page.evaluate((id) => document.getElementById(id)?.remove(), COPIES);
  }
}

/** A label's text on one line in the label's own font, measured apart from any badge (CSS px). */
function naturalWidth(badge: Locator): Promise<number> {
  return badge.evaluate((element, typography) => {
    const label = element.querySelector(':scope > span');
    if (!label) throw new Error('The badge has no label');
    const style = getComputedStyle(label);
    const probe = document.createElement('span');
    for (const property of [...typography, 'font-size', 'font-weight']) {
      probe.style.setProperty(property, style.getPropertyValue(property));
    }
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.whiteSpace = 'nowrap';
    probe.textContent = label.textContent;
    document.body.append(probe);
    try {
      return probe.getBoundingClientRect().width;
    } finally {
      probe.remove();
    }
  }, TYPOGRAPHY);
}

/** A badge layout, where its copies come from, and the original room around its label. */
interface Layout {
  name: string;
  /** The editor badge its copies come from, and whether they gain a copy of the alert icon. */
  source: 'set' | 'alert' | 'draft';
  addIcon: boolean;
  label: string;
  allocation: number;
  height: number;
  fontSize: number;
  /** The icon's side, or null without one. */
  icon: number | null;
}

const LAYOUTS: readonly Layout[] = [
  {
    name: 'small text',
    source: 'set',
    addIcon: false,
    label: '1 set',
    allocation: ALLOCATION.smallText,
    height: SMALL.height,
    fontSize: SMALL.fontSize,
    icon: null,
  },
  {
    name: 'small icon',
    source: 'alert',
    addIcon: false,
    label: '1 error',
    allocation: ALLOCATION.smallIcon,
    height: SMALL.height,
    fontSize: SMALL.fontSize,
    icon: SMALL.icon,
  },
  {
    name: 'medium text',
    source: 'draft',
    addIcon: false,
    label: 'draft only',
    allocation: ALLOCATION.mediumText,
    height: MEDIUM.height,
    fontSize: MEDIUM.fontSize,
    icon: null,
  },
  {
    name: 'medium icon',
    source: 'draft',
    addIcon: true,
    label: 'succeeded',
    allocation: ALLOCATION.mediumIcon,
    height: MEDIUM.height,
    fontSize: MEDIUM.fontSize,
    icon: MEDIUM.icon,
  },
];

/** A copy in `layout`; a medium icon layout is the medium text badge with the alert icon added. */
async function layoutCopy(badges: EditorBadges, layout: Layout, name: string, change: Change) {
  const copy = await copyBadge(badges[layout.source], name, change);
  if (layout.addIcon) await addIcon(badges.alert, name);
  return copy;
}

/** The natural width of `text` as a label in `layout`. */
async function layoutNaturalWidth(badges: EditorBadges, layout: Layout, text: string) {
  const copy = await layoutCopy(badges, layout, `${layout.name}: ${text}, natural`, { text });
  return naturalWidth(copy);
}

/** Every probe point across the badge's middle hits the badge: nothing covers or clips it. */
function drawnInFull(badge: Locator): Promise<boolean> {
  return badge.evaluate((element) => {
    const box = element.getBoundingClientRect();
    const y = (box.top + box.bottom) / 2;
    const inside =
      box.left >= 0 && box.top >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
    const probes = [box.left + 2, (box.left + box.right) / 2, box.right - 2];
    return inside && probes.every((x) => element.contains(document.elementFromPoint(x, y)));
  });
}

/** The Runs table showing exactly RUNS, from a page-local GET /runs; other requests are real. */
async function showRuns(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === '/runs',
    (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      return route.fulfill({ json: { items: RUNS, nextCursor: null } });
    },
  );
  await page.goto('/app/runs');
  const statuses = page.getByRole('table').locator('span.rounded-full[data-status]');
  await expect(statuses).toHaveCount(RUNS.length);
  await settle(page);
}

const runBadge = (page: Page, status: string) =>
  page.getByRole('table').locator(`span.rounded-full[data-status="${status}"]`);

/** Show `theme` on the current page, as the theme control's attribute does. */
async function showTheme(page: Page, theme: Theme): Promise<void> {
  await page.evaluate((value) => {
    document.documentElement.dataset['theme'] = value;
  }, theme);
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

/** The badge has `tone`'s fill and text colour in `theme`. */
async function expectTone(badge: Locator, theme: Theme, tone: Tone): Promise<void> {
  await expect(badge).toHaveCSS('background-color', TONES[theme][tone].background);
  await expect(badge).toHaveCSS('color', TONES[theme][tone].color);
}

/** A text-only medium badge at `scale` times the default text: its sizes are in rem. */
async function expectMediumText(badge: Locator, name: string, scale: 1 | 2): Promise<void> {
  const geometry = await measure(badge);
  const what = `${name} at ${scale * 100}% text`;
  expect(geometry.borderWidths, what).toEqual([1, 1, 1, 1]);
  near(geometry.height, MEDIUM.height * scale, `${what}: height`);
  near(geometry.label?.fontSize, MEDIUM.fontSize * scale, `${what}: text size`);
  expectTextOnly(geometry, what, MEDIUM.inset * scale);
  near(geometry.label?.width, await naturalWidth(badge), `${what}: natural label width`);
}

/** A medium badge with an icon at `scale` times the default text. */
async function expectMediumIcon(badge: Locator, status: string, scale: 1 | 2): Promise<void> {
  const geometry = await measure(badge);
  const what = `${status} at ${scale * 100}% text`;
  expect(geometry.children, what).toEqual(['svg', 'span']);
  expect(geometry.borderWidths, what).toEqual([1, 1, 1, 1]);
  near(geometry.height, MEDIUM.height * scale, `${what}: height`);
  near(geometry.label?.fontSize, MEDIUM.fontSize * scale, `${what}: text size`);
  // Fixed pixels: the icon side, the gap, the icon and its stroke. In rem: the label side.
  near(geometry.start, MEDIUM.iconSide, `${what}: icon side`);
  near(geometry.gaps[0], MEDIUM.gap, `${what}: gap`);
  near(geometry.end, MEDIUM.inset * scale, `${what}: label side`);
  near(geometry.icon?.width, MEDIUM.icon, `${what}: icon width`);
  near(geometry.icon?.height, MEDIUM.icon, `${what}: icon height`);
  near(geometry.icon?.stroke, MEDIUM.stroke, `${what}: stroke`);
  near(geometry.icon?.middle, geometry.label?.middle ?? Number.NaN, `${what}: centres`);
  if (scale === 1) {
    near(geometry.label?.width, await naturalWidth(badge), `${what}: natural label width`);
  }
}

test('Small Error and 1 error badges center the icon and label vertically with balanced edge padding', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  const icons = await smallIconBadges(page, badges);
  for (const { badge, text } of icons) {
    expectIconGroup(await measure(badge), text, SMALL.iconGap);
  }
  // Enlarged text: the insets are fixed pixels; the gap is the quarter-rem unit less the pixel.
  await atDoubleText(page, async () => {
    for (const { badge, text } of icons) {
      const geometry = await measure(badge);
      near(geometry.height, SMALL.height * 2, `${text} at 200% text: height`);
      expectIconGroup(geometry, `${text} at 200% text`, SMALL.gap * 2 - 1);
    }
  });
});

test('A small icon without a label keeps symmetric padding', async ({ page, request }) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  const icons = await smallIconBadges(page, badges);
  await withCopies(page, async () => {
    for (const { badge, glyph } of icons) {
      const what = `${glyph} without a label`;
      const geometry = await measure(await copyBadge(badge, what, { without: 'label' }));
      expect(geometry.children, what).toEqual(['svg']);
      near(geometry.start, SMALL.inset, `${what}: leading inset`);
      near(geometry.end, SMALL.inset, `${what}: trailing inset`);
      near(geometry.height, SMALL.height, `${what}: height`);
      near(geometry.icon?.width, SMALL.icon, `${what}: icon`);
      near(geometry.icon?.middle, geometry.middle, `${what}: centred`);
    }
  });
});

test('Small badges leave a 3 px gap between the label and either the cross or the alert triangle', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  // The room around the label before #886: 7 + 11 + 4 + 7.
  const room = SMALL.inset + SMALL.icon + SMALL.gap + SMALL.inset;
  for (const { badge, text, glyph } of await smallIconBadges(page, badges)) {
    const geometry = await measure(badge);
    expect(geometry.icon?.glyph, text).toBe(glyph);
    expect(geometry.label?.text, glyph).toBe(text);
    expectIconGroup(geometry, `${text} beside ${glyph}`, SMALL.iconGap);
    const icon = geometry.icon?.width ?? Number.NaN;
    const around = geometry.start + icon + (geometry.gaps[0] ?? Number.NaN) + geometry.end;
    near(around, room, `${text}: the label keeps its room`);
  }
});

test('Small badges with separate text elements and no SVG keep their original gap', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  const cases = [
    { source: badges.set, what: '1 set', change: { secondLabel: true } },
    { source: badges.alert, what: '1 error', change: { without: 'icon', secondLabel: true } },
  ] as const;
  await withCopies(page, async () => {
    for (const { source, what, change } of cases) {
      const geometry = await measure(await copyBadge(source, `${what} twice`, change));
      expect(geometry.children, what).toEqual(['span', 'span']);
      near(geometry.gaps[0], SMALL.gap, `${what}: gap between two labels`);
      near(geometry.start, SMALL.inset, `${what}: leading inset`);
      near(geometry.end, SMALL.inset, `${what}: trailing inset`);
    }
  });
});

test('Small badges remain 20 px high with and without an icon at the default text scale', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  expect(await rootFontSize(page), 'default text scale').toBe(16);
  for (const { badge, text } of await smallIconBadges(page, badges)) {
    const geometry = await measure(badge);
    expectSmallType(geometry, text);
    near(geometry.icon?.width, SMALL.icon, `${text}: icon width`);
    near(geometry.icon?.height, SMALL.icon, `${text}: icon height`);
    near(geometry.icon?.stroke, SMALL.stroke, `${text}: stroke`);
  }
  const textOnly = await measure(badges.set);
  expectSmallType(textOnly, '1 set');
  expect(textOnly.icon, '1 set').toBeNull();
});

test('Constrained labels do not increase the height of small badges with or without an icon', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  await withCopies(page, async () => {
    for (const layout of LAYOUTS.filter(({ height }) => height === SMALL.height)) {
      const natural = await layoutNaturalWidth(badges, layout, layout.label);
      const constrained = [
        { name: 'one pixel short', text: layout.label, width: natural + layout.allocation - 1 },
        { name: 'narrow', text: OVERLONG, width: 60 },
      ];
      for (const { name, text, width } of constrained) {
        const what = `${layout.name}, ${name}, in ${width} px`;
        const geometry = await measure(await layoutCopy(badges, layout, what, { text, width }));
        near(geometry.height, SMALL.height, `${what}: height`);
        near(geometry.label?.height, SMALL.fontSize, `${what}: one line`);
        expect(geometry.beyondBox, `${what}: inside its box`).toBeLessThanOrEqual(0.01);
        if (layout.icon !== null) near(geometry.icon?.height, layout.icon, `${what}: icon`);
      }
    }
  });
});

test('All five badge tones retain their light and dark colors and their status words and glyphs', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  for (const theme of THEMES) {
    await showTheme(page, theme);
    await expectTone(badges.alert, theme, 'bad');
    await expectTone(badges.set, theme, 'neutral');
  }
  await showRuns(page);
  for (const theme of THEMES) {
    await showTheme(page, theme);
    for (const { status, tone, glyph } of STATUSES) {
      const badge = runBadge(page, status);
      await expectTone(badge, theme, tone);
      await expect(badge, status).toBeVisible();
      await expect(badge, status).toHaveText(status);
      const icon = badge.locator(':scope > svg');
      await expect(icon, status).toHaveAttribute('data-icon', glyph);
      await expect(icon, status).toHaveAttribute('aria-hidden', 'true');
      // The glyph draws in the badge's own text colour.
      await expect(icon, status).toHaveAttribute('stroke', 'currentColor');
      await expect(icon, status).toHaveCSS('color', TONES[theme][tone].color);
    }
  }
});

test('Forced colors preserve the small icon badge system-color border, readable label and visible glyph', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  const icons = await smallIconBadges(page, badges);
  await page.emulateMedia({ forcedColors: 'active' });
  expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(true);
  for (const { badge, text, glyph } of icons) {
    await expect(badge, text).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    const geometry = await measure(badge);
    expect(geometry.borderStyle, text).toBe('solid');
    expect(geometry.borderWidths, text).toEqual([1, 1, 1, 1]);
    expect(geometry.borderColor, `${text}: visible edge`).not.toBe(geometry.background);
    expect(geometry.color, `${text}: readable`).not.toBe(geometry.background);
    expect(geometry.label?.text, text).toBe(text);
    near(geometry.label?.width, await naturalWidth(badge), `${text}: whole label shown`);
    expect(geometry.icon?.glyph, text).toBe(glyph);
    near(geometry.icon?.width, SMALL.icon, `${text}: glyph size`);
    expect(geometry.icon?.color, `${text}: glyph in the text colour`).toBe(geometry.color);
    expectIconGroup(geometry, `${text} in forced colours`, SMALL.iconGap);
    expect(await drawnInFull(badge), `${text}: drawn in full`).toBe(true);
  }
});

test('Disabling forced colors restores the transparent border', async ({ page, request }) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  const icons = await smallIconBadges(page, badges);
  await page.emulateMedia({ forcedColors: 'active' });
  for (const { badge, text } of icons) {
    await expect(badge, text).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
  }
  await page.emulateMedia({ forcedColors: 'none' });
  expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(false);
  for (const { badge, text } of icons) {
    await expect(badge, text).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    await expectTone(badge, 'dark', 'bad');
    expectIconGroup(await measure(badge), `${text} after forced colours`, SMALL.iconGap);
  }
});

test('Overlong badge labels truncate at the original boundary while retaining full text and full-size icons', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  // The whole text stays in the DOM, so a parent's accessible name keeps it: openEditor finds the
  // Context tab and Advanced by names that include their badges' words.
  await withCopies(page, async () => {
    for (const layout of LAYOUTS) {
      const natural = await layoutNaturalWidth(badges, layout, layout.label);
      const cases = [
        { name: 'one pixel short', text: layout.label, width: natural + layout.allocation - 1 },
        { name: 'overlong', text: OVERLONG, width: 120 },
      ];
      for (const { name, text, width } of cases) {
        const what = `${layout.name}, ${name}, in ${width} px`;
        const copy = await layoutCopy(badges, layout, what, { text, width });
        const full = await naturalWidth(copy);
        const geometry = await measure(copy);
        const label = geometry.label;
        expect(label?.width ?? full, `${what}: cut short`).toBeLessThan(full - TOLERANCE);
        expect(label?.text, `${what}: whole text kept`).toBe(text);
        expect(label?.whiteSpace, what).toBe('nowrap');
        expect(label?.overflowX, what).toBe('clip');
        expect(label?.textOverflow, what).toBe('ellipsis');
        expect(geometry.beyondBox, `${what}: inside its box`).toBeLessThanOrEqual(0.01);
        near(geometry.height, layout.height, `${what}: height`);
        near(label?.height, layout.fontSize, `${what}: one line`);
        const hidden = (label?.scrollWidth ?? 0) - (label?.clientWidth ?? 0);
        if (name === 'overlong') expect(hidden, `${what}: overflow clipped`).toBeGreaterThan(0);
        if (layout.icon !== null) {
          near(geometry.icon?.width, layout.icon, `${what}: icon width`);
          near(geometry.icon?.height, layout.icon, `${what}: icon height`);
        }
      }
    }
  });
});

test('Exactly fitting labels do not truncate in small or medium badges with or without an icon', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  await withCopies(page, async () => {
    for (const layout of LAYOUTS) {
      const natural = await layoutNaturalWidth(badges, layout, layout.label);
      const width = natural + layout.allocation;
      const what = `${layout.name}, exact fit, in ${width} px`;
      const copy = await layoutCopy(badges, layout, what, { text: layout.label, width });
      const geometry = await measure(copy);
      near(geometry.label?.width, natural, `${what}: natural label width`);
      near(geometry.width, width, `${what}: fills its box`);
      expect(geometry.beyondBox, `${what}: inside its box`).toBeLessThanOrEqual(0.01);
      const hidden = (geometry.label?.scrollWidth ?? 1) - (geometry.label?.clientWidth ?? 0);
      expect(hidden, `${what}: nothing hidden`).toBeLessThanOrEqual(0);
      near(geometry.height, layout.height, `${what}: height`);
    }
  });
});

test('Small text-only badges retain their original typography, natural label width and symmetric 7 px padding', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  const geometry = await measure(badges.set);
  const natural = await naturalWidth(badges.set);
  expectSmallType(geometry, '1 set');
  expectTextOnly(geometry, '1 set', SMALL.inset);
  near(geometry.label?.width, natural, '1 set: natural label width');
  near(geometry.width, natural + ALLOCATION.smallText, '1 set: badge width');
  expect(geometry.label?.whiteSpace, '1 set').toBe('nowrap');
});

test('Removing the icon from a small badge leaves no extra trailing inset or empty gap', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  const icons = await smallIconBadges(page, badges);
  await withCopies(page, async () => {
    for (const { badge, text } of icons) {
      const what = `${text} without its icon`;
      const copy = await copyBadge(badge, what, { without: 'icon' });
      const geometry = await measure(copy);
      const natural = await naturalWidth(copy);
      expectTextOnly(geometry, what, SMALL.inset);
      near(geometry.width, natural + ALLOCATION.smallText, `${what}: width`);
      near(geometry.height, SMALL.height, `${what}: height`);
    }
  });
});

test('Medium badges retain their original dimensions and spacing with and without an icon', async ({
  page,
  request,
}) => {
  const badges = await openEditor(page, await createBadgeLoop(request));
  await expectMediumText(badges.draft, 'draft only', 1);
  await atDoubleText(page, () => expectMediumText(badges.draft, 'draft only', 2));
  await showRuns(page);
  for (const { status } of STATUSES) {
    await expectMediumIcon(runBadge(page, status), status, 1);
  }
  await atDoubleText(page, async () => {
    for (const { status } of STATUSES) {
      await expectMediumIcon(runBadge(page, status), status, 2);
    }
  });
});

test('Small icon badges are visible in light and dark at 360 by 780 and 1440 by 900', async ({
  page,
  request,
}, testInfo) => {
  const loop = await createBadgeLoop(request);
  // A page on the app's origin, so the stored theme can be set before each view's navigation.
  await page.goto('/app/loops');
  for (const { theme, width, height } of VIEWS) {
    const file = `${theme}-${width}x${height}.png`;
    await test.step(`${theme} theme at ${width} × ${height}`, async () => {
      await page.evaluate((value) => localStorage.setItem('graphgoblin-theme', value), theme);
      await page.setViewportSize({ width, height });
      const badges = await openEditor(page, loop);
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      expect(page.viewportSize()).toEqual({ width, height });
      await badges.alert.scrollIntoViewIfNeeded();
      // The keyboard journey: focus opens the popover and ArrowDown reaches its row.
      await badges.issues.focus();
      const popover = page.getByRole('dialog', { name: 'Issues on approve' });
      await expect(popover).toBeVisible();
      await page.keyboard.press('ArrowDown');
      await expect(popover.getByRole('button', { name: /EXPRESSION_INVALID/ })).toBeFocused();
      const shown = [
        { badge: issueBadge(popover), text: 'Error' },
        { badge: badges.alert, text: '1 error' },
      ];
      for (const { badge, text } of shown) {
        await expect(badge, text).toHaveText(text);
        await expect(badge, text).toBeInViewport({ ratio: 1 });
        expect(await drawnInFull(badge), `${text} in ${file}: drawn in full`).toBe(true);
        const geometry = await measure(badge);
        expectIconGroup(geometry, `${text} in ${file}`, SMALL.iconGap);
        near(geometry.label?.width, await naturalWidth(badge), `${text}: whole label`);
      }
      const path = testInfo.outputPath(file);
      await page.screenshot({ path });
      await testInfo.attach(file, { path, contentType: 'image/png' });
      // Esc closes the popover and returns focus to the issue count; the node editor stays open.
      await page.keyboard.press('Escape');
      await expect(popover).toBeHidden();
      await expect(badges.issues).toBeFocused();
      await expect(badges.dialog).toBeVisible();
    });
  }
});
