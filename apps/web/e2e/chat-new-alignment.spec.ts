import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import type { ChatConversation, ChatPairingCreated } from '@graphgoblin/contracts';
import { control, expect, test } from './fixtures.js';

// page.route must see the conversation responses, and it skips requests a service worker
// handles; the layout under test does not depend on the worker.
test.use({ serviceWorkers: 'block' });

const REPLIES = ['First layout reply', 'Second layout reply'] as const;
/** Wider than the selector at 320 px, and with 200% text at desktop widths too. */
const LONG_TITLE = 'A long conversation title about the goblin market field trip plan';
/**
 * Full reply-footer matrix, retaining the first four #677 cells and their indexed meanings.
 * 320 CSS px is also the layout width of a 640 px window at 200% browser zoom. The 200% root
 * font is text scaling instead: the viewport keeps its CSS width while rem-sized controls double.
 */
const LAYOUTS = [
  { width: 320, theme: 'dark', rootFont: '100%' },
  { width: 320, theme: 'light', rootFont: '200%' },
  { width: 1280, theme: 'light', rootFont: '100%' },
  { width: 1280, theme: 'dark', rootFont: '200%' },
  { width: 320, theme: 'light', rootFont: '100%' },
  { width: 320, theme: 'dark', rootFont: '200%' },
  { width: 360, theme: 'light', rootFont: '100%' },
  { width: 360, theme: 'dark', rootFont: '100%' },
  { width: 360, theme: 'light', rootFont: '200%' },
  { width: 360, theme: 'dark', rootFont: '200%' },
  { width: 1280, theme: 'dark', rootFont: '100%' },
  { width: 1280, theme: 'light', rootFont: '200%' },
] as const;
type Layout = (typeof LAYOUTS)[number];
type Placement = 'header' | 'row';
interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

const layoutName = ({ width, theme, rootFont }: Layout) => `${width}px ${theme} ${rootFont}`;
const titled = (conversation: ChatConversation) => ({ ...conversation, title: LONG_TITLE });
const overlaps = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
const near = (actual: number, expected: number, message: string) => {
  expect(Math.abs(actual - expected), message).toBeLessThanOrEqual(1);
};

interface ServedReply {
  createdAt: string;
  runId: string;
  reply: string;
}

interface ReplyCopyCapture {
  readonly writes: string[];
  readonly writeText: (text: string) => Promise<void>;
  readonly clipboard: { readonly writeText: (text: string) => Promise<void> };
}

declare global {
  interface Window {
    readonly __alignmentReplyCopy?: ReplyCopyCapture;
  }
}

/** Observe served turn metadata without changing any response. */
function observeReplyTurns(page: Page): Map<string, ServedReply> {
  const turns = new Map<string, ServedReply>();
  const collect = (value: unknown): void => {
    if (Array.isArray(value)) {
      for (const item of value) collect(item);
      return;
    }
    if (!value || typeof value !== 'object') return;
    const item = value as Record<string, unknown>;
    const response = item['response'];
    if (
      response &&
      typeof response === 'object' &&
      'reply' in response &&
      typeof response.reply === 'string' &&
      REPLIES.some((reply) => reply === response.reply) &&
      typeof item['createdAt'] === 'string' &&
      typeof item['runId'] === 'string'
    ) {
      turns.set(response.reply, {
        reply: response.reply,
        createdAt: item['createdAt'],
        runId: item['runId'],
      });
    }
    for (const child of Object.values(item)) collect(child);
  };
  page.on('response', async (response) => {
    if (!new URL(response.url()).pathname.startsWith('/chat/')) return;
    if (!response.headers()['content-type']?.includes('application/json')) return;
    try {
      collect(await response.json());
    } catch {
      // A missing served turn still fails the lookup below; never synthesize its metadata.
    }
  });
  return turns;
}

async function prepareReplyChecks(
  page: Page,
  permissions: readonly string[] | undefined,
  serviceWorkers: string | undefined,
): Promise<Map<string, ServedReply>> {
  expect(serviceWorkers, 'reply checks require blocked service workers').toBe('block');
  expect(
    (permissions ?? []).filter((permission) => /^clipboard-(read|write)$/.test(permission)),
    'reply checks must not have clipboard permissions',
  ).toEqual([]);
  await page.addInitScript(() => {
    const writes: string[] = [];
    const writeText = async (text: string): Promise<void> => {
      writes.push(text);
    };
    const clipboard = Object.freeze({ writeText });
    Object.defineProperty(navigator, 'clipboard', {
      value: clipboard,
      configurable: false,
      writable: false,
    });
    Object.defineProperty(window, '__alignmentReplyCopy', {
      value: Object.freeze({ writes, writeText, clipboard }),
      configurable: false,
      writable: false,
    });
  });
  return observeReplyTurns(page);
}

/** Verify the fixture object and writer identity before exposing captured strings. */
async function capturedReplies(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const capture = window.__alignmentReplyCopy;
    const descriptor = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    if (
      !capture ||
      !descriptor ||
      descriptor.value !== capture.clipboard ||
      navigator.clipboard.writeText !== capture.writeText
    ) {
      throw new Error('Fixture-only reply capture is missing or changed; Copy reply is unsafe');
    }
    return [...capture.writes];
  });
}

async function servedReply(turns: Map<string, ServedReply>, reply: string): Promise<ServedReply> {
  await expect.poll(() => turns.has(reply), `served metadata for "${reply}"`).toBe(true);
  const turn = turns.get(reply);
  if (!turn) throw new Error(`No served metadata for "${reply}"`);
  return turn;
}

/** Remove prior reply focus and hover before sampling or independently focusing a control. */
async function leaveReplyUnfocused(page: Page): Promise<void> {
  await page.mouse.move(0, 0);
  await page.evaluate(async () => {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

/** The reply contract is separate from the retained header and sidebar checks. */
async function expectReplyFooter(
  page: Page,
  chat: Locator,
  layout: Layout,
  owner: boolean,
  turn: ServedReply,
): Promise<void> {
  const label = `${owner ? 'owner' : 'Goblin'} ${layoutName(layout)} reply`;
  await leaveReplyUnfocused(page);
  const geometry = await chat.evaluate((section) => {
    const article = section.querySelector('[data-chat-reply]')?.closest('article');
    const time = article?.querySelector('time');
    const footer = time?.parentElement;
    const copy = article?.querySelector('button');
    const composer = section.querySelector('textarea');
    if (!article || !time || !footer || !copy || !composer) return null;
    const run = [...article.querySelectorAll('a')].find(
      (element) => element.textContent?.trim() === 'Open run',
    );
    // The shared ancestor of turns and composer excludes Goblin's sidebar.
    let column: Element | null = article.parentElement;
    while (column && !column.contains(composer)) column = column.parentElement;
    if (!column || !section.contains(column)) return null;
    const children = [...footer.children].filter((element) => {
      const style = getComputedStyle(element);
      return style.display !== 'none' && !['absolute', 'fixed'].includes(style.position);
    });
    const elements = [...new Set([article, footer, ...children, copy, ...(run ? [run] : [])])];
    const boxes = new Map(
      [...new Set([column, time, ...elements])].map((element) => {
        const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
        return [
          element,
          {
            left,
            right,
            top,
            bottom,
            width,
            height,
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
          },
        ] as const;
      }),
    );
    const childName = (element: Element) => {
      if (element === time) return 'time';
      if (element === copy) return 'Copy reply';
      if (element === run) return 'Open run';
      return `${element.tagName.toLowerCase()}[${children.indexOf(element)}]`;
    };
    const sample = (element: Element) => {
      let name = childName(element);
      if (element === article) name = 'reply article';
      else if (element === footer) name = 'reply footer';
      else if (children.includes(element)) name = `reply footer child ${name}`;
      return { name, ...boxes.get(element)! };
    };
    const outer = boxes.get(column)!;
    const style = getComputedStyle(column);
    const timeStyle = getComputedStyle(time);
    return {
      column: {
        ...outer,
        contentLeft: outer.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
        contentRight:
          outer.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight),
        contentTop: outer.top + parseFloat(style.borderTopWidth) + parseFloat(style.paddingTop),
        contentBottom:
          outer.bottom - parseFloat(style.borderBottomWidth) - parseFloat(style.paddingBottom),
      },
      article: sample(article),
      footer: sample(footer),
      children: children.map(sample),
      elements: elements.map(sample),
      copy: sample(copy),
      run: run ? sample(run) : null,
      time: {
        ...sample(time),
        inFlow: children.includes(time),
        position: timeStyle.position,
        display: timeStyle.display,
        opacity: timeStyle.opacity,
        dateTime: time.getAttribute('datetime'),
      },
    };
  });
  if (!geometry) throw new Error(`${label}: reply, footer, controls or content column missing`);
  // Containment must report before any new clipping, overlap or control interaction.
  let contained = true;
  for (const element of geometry.elements) {
    const excess = Math.max(
      geometry.column.contentLeft - element.left,
      element.right - geometry.column.contentRight,
      0,
    );
    expect
      .soft(
        excess,
        `${label}: ${element.name} outside the column content box by ${excess.toFixed(2)} CSS px`,
      )
      .toBeLessThanOrEqual(1);
    if (excess > 1) contained = false;
  }
  if (!contained) return;
  for (const element of geometry.elements) {
    expect(element.scrollWidth, `${label}: ${element.name} is not clipped`).toBeLessThanOrEqual(
      element.clientWidth + 1,
    );
  }
  const copy = chat.getByRole('button', { name: 'Copy reply', exact: true });
  const run = chat.getByRole('link', { name: 'Open run', exact: true });
  const time = chat.locator('article time');
  await expect(copy).toHaveAccessibleName('Copy reply');
  await expect(run).toHaveCount(owner ? 1 : 0);
  if (owner) {
    await expect(run).toHaveText('Open run');
    await expect(run).toHaveAttribute('href', `/app/runs/${turn.runId}`);
  }
  if (owner && layout.width === 320 && layout.rootFont === '200%') {
    expect(
      geometry.time.inFlow,
      `${label}: hidden time stays in flow (${geometry.time.position}, ${geometry.time.display})`,
    ).toBe(true);
    expect(geometry.time.opacity, `${label}: time is hidden before focus`).toBe('0');
    expect(geometry.time.right, `${label}: hidden time right edge`).toBeLessThanOrEqual(
      geometry.column.contentRight + 1,
    );
  }
  const controls = [{ target: copy, box: geometry.copy }];
  if (owner) {
    if (!geometry.run) throw new Error(`${label}: Open run has no sampled box`);
    controls.push({ target: run, box: geometry.run });
  }
  for (const { target, box } of controls) {
    expect(overlaps(box, geometry.time), `${label}: ${box.name} overlaps time`).toBe(false);
    await target.click({ trial: true, position: { x: box.width / 2, y: box.height / 2 } });
  }
  if (geometry.run) {
    expect(overlaps(geometry.copy, geometry.run), `${label}: reply controls overlap`).toBe(false);
  }
  for (const { target } of controls) {
    await leaveReplyUnfocused(page);
    await expect(time).toHaveCSS('opacity', '0');
    await target.focus();
    await expect(target).toBeFocused();
    await expect(time).toHaveCSS('opacity', '1');
    await expect(time).toHaveAttribute('datetime', turn.createdAt);
  }
  const before = await capturedReplies(page);
  await copy.click();
  await expect.poll(() => capturedReplies(page)).toEqual([...before, turn.reply]);
}

/** Give each listed or created conversation a long title; everything else stays the server's. */
async function useLongTitles(page: Page): Promise<void> {
  await page.route(
    (url) => url.pathname === '/chat/conversations',
    async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as ChatConversation | { items: ChatConversation[] };
      const json = 'items' in body ? { ...body, items: body.items.map(titled) } : titled(body);
      await route.fulfill({ response, json });
    },
  );
}

async function applyLayout(page: Page, layout: Layout): Promise<void> {
  await page.setViewportSize({ width: layout.width, height: 800 });
  await page.evaluate(async ({ theme, rootFont }) => {
    document.documentElement.dataset['theme'] = theme;
    document.documentElement.style.fontSize = rootFont;
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  }, layout);
}

/**
 * The enabled button does not imply that the startup update guard has acquired its lease.
 * Observe the normal shared lease before this document's first send, scoped to its surface
 * (#775). This query neither acquires nor changes a lock.
 */
async function waitForChatReadiness(page: Page, scopePath: '/app/' | '/goblin/'): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(async (path) => {
        const scope = new URL(path, window.location.origin).href;
        const name = `graphgoblin-chat-update-v1:${scope}`;
        const { held = [] } = await navigator.locks.query();
        return held.some((lock) => lock.name === name && lock.mode === 'shared');
      }, scopePath),
    )
    .toBe(true);
}

async function send(chat: Locator, text: string, reply: string): Promise<void> {
  const sendMessage = chat.getByRole('button', { name: 'Send message', exact: true });
  await chat.getByRole('textbox', { name: 'Message', exact: true }).fill(text);
  await expect(sendMessage).toHaveAttribute('aria-disabled', 'false');
  await sendMessage.click();
  await expect(chat.locator('[data-chat-reply]')).toContainText(reply);
}

/**
 * Playwright's trial click checks the hit target without clicking. Here it checks the middle of a
 * control and near the middle of each edge, avoiding rounded corners: every point must land on the
 * control itself, so nothing covers or clips any part of it.
 */
async function expectOwnHitArea(target: Locator, label: string): Promise<void> {
  await test.step(`${label} hit area`, async () => {
    const box = await target.boundingBox();
    if (!box) throw new Error(`${label} has no box`);
    const { width, height } = box;
    for (const position of [
      { x: width / 2, y: height / 2 },
      { x: 4, y: height / 2 },
      { x: width - 4, y: height / 2 },
      { x: width / 2, y: 4 },
      { x: width / 2, y: height - 4 },
    ]) {
      await target.click({ trial: true, position });
    }
  });
}

/**
 * New chat is enabled, ends at the chat column's right edge, keeps its whole label and hit area
 * and overlaps nothing beside it. A selector starts at the column's left edge, keeps its whole hit
 * area, and either fills its line up to New chat or spans the column on a line of its own, stacked
 * with New chat.
 *
 * Horizontal containment covers the blocks holding the title, New chat and the selector (the page
 * header and the conversation row, direct children of the chat column): nothing in them may leave
 * the column's content box or overflow its block. The conversation turns below are outside #677
 * and outside this check; their reflow at 320 px with 200% text is a separate follow-up.
 */
async function expectAligned(
  chat: Locator,
  placement: Placement,
  withSelector: boolean,
  label: string,
): Promise<void> {
  const newChat = chat.getByRole('button', { name: 'New chat', exact: true });
  const selector = chat.getByRole('combobox', { name: 'Conversation', exact: true });
  await expect(selector, label).toHaveCount(withSelector ? 1 : 0);
  await expect(newChat, label).toBeEnabled();
  await expectOwnHitArea(newChat, `${label}: New chat`);
  if (withSelector) {
    await expect(selector, label).toBeEnabled();
    await expectOwnHitArea(selector, `${label}: selector`);
  }
  const geometry = await chat.evaluate((section) => {
    const rect = (element: Element) => {
      const { left, right, top, bottom, width, height } = element.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const describe = (element: Element) =>
      `${element.tagName.toLowerCase()} "${(element.textContent ?? '').trim().slice(0, 40)}"`;
    const outer = section.getBoundingClientRect();
    const style = getComputedStyle(section);
    const contentLeft = outer.left + parseFloat(style.paddingLeft);
    const contentRight = outer.right - parseFloat(style.paddingRight);
    const heading = section.querySelector('h1');
    const select = section.querySelector('select');
    const button = [...section.querySelectorAll('button')].find(
      (candidate) => candidate.textContent?.trim() === 'New chat',
    );
    if (!button) return null;
    // The chat column's direct child that holds an element: the page header or conversation row.
    const block = (element: Element) => {
      let current = element;
      while (current.parentElement && current.parentElement !== section) {
        current = current.parentElement;
      }
      return current;
    };
    const held = [heading, button, select].flatMap((element) => (element ? [element] : []));
    const blocks = [...new Set(held.map(block))];
    const descendants = (element: Element) => [element, ...element.querySelectorAll('*')];
    // A visually hidden label is a 1 px box without a visible edge.
    const visible = (element: Element) => rect(element).width > 1 && rect(element).height > 1;
    const escapes = (element: Element) =>
      rect(element).left < contentLeft - 1 || rect(element).right > contentRight + 1;
    const overflows = (element: Element) => element.scrollWidth - element.clientWidth > 1;
    const clipped = (element: Element) => element.clientWidth > 0 && overflows(element);
    const siblings = Array.from(button.parentElement?.children ?? []);
    const others = siblings.filter((element) => element !== button && visible(element));
    return {
      contentLeft,
      contentRight,
      innerWidth: window.innerWidth,
      rem: parseFloat(getComputedStyle(document.documentElement).fontSize),
      escaped: blocks.flatMap(descendants).filter(visible).filter(escapes).map(describe),
      overflowing: blocks.filter(overflows).map(describe),
      cutOff: descendants(button).filter(clipped).map(describe),
      neighbours: others.map(rect),
      heading: heading ? rect(heading) : null,
      selector: select ? rect(select) : null,
      newChat: rect(button),
    };
  });
  if (!geometry) throw new Error(`${label}: New chat has no box`);
  const { contentLeft, contentRight, newChat: button, selector: field } = geometry;
  expect(contentRight, `${label}: column in viewport`).toBeLessThanOrEqual(geometry.innerWidth);
  expect(geometry.escaped, `${label}: header or row outside the column`).toEqual([]);
  expect(geometry.overflowing, `${label}: header or row overflows`).toEqual([]);
  expect(geometry.cutOff, `${label}: New chat label cut off`).toEqual([]);
  near(button.right, contentRight, `${label}: New chat right edge`);
  expect(button.left, `${label}: New chat left edge`).toBeGreaterThanOrEqual(contentLeft - 1);
  for (const neighbour of geometry.neighbours) {
    expect(overlaps(button, neighbour), `${label}: New chat over another action`).toBe(false);
  }
  if (geometry.heading)
    expect(overlaps(button, geometry.heading), `${label}: New chat over title`).toBe(false);
  if (!withSelector) return;
  if (!field) throw new Error(`${label}: selector has no box`);
  near(field.left, contentLeft, `${label}: selector left edge`);
  expect(overlaps(field, button), `${label}: selector over New chat`).toBe(false);
  const sameLine = placement === 'row' && button.top < field.bottom && field.top < button.bottom;
  if (sameLine) {
    const space = button.left - field.right;
    expect(space, `${label}: selector stops before New chat`).toBeGreaterThanOrEqual(0);
    expect(space, `${label}: selector fills the row`).toBeLessThanOrEqual(geometry.rem);
  } else {
    near(field.right, contentRight, `${label}: selector right edge`);
    if (placement === 'header') {
      expect(field.top, `${label}: below header`).toBeGreaterThanOrEqual(button.bottom);
    } else {
      expect(button.top, `${label}: wrapped below`).toBeGreaterThanOrEqual(field.bottom);
    }
  }
}

/** One surface without a selector, then beside a long one, then New chat in the tightest case. */
async function checkSurface(
  page: Page,
  chat: Locator,
  placement: Placement,
  turns: Map<string, ServedReply>,
): Promise<void> {
  const newChat = chat.getByRole('button', { name: 'New chat', exact: true });
  const selector = chat.getByRole('combobox', { name: 'Conversation', exact: true });
  const empty = chat.getByRole('heading', { name: 'What’s the move?', exact: true });
  await waitForChatReadiness(page, '/app/');
  await send(chat, 'First layout message', REPLIES[0]);
  const turn = await servedReply(turns, REPLIES[0]);
  for (const layout of LAYOUTS) {
    await applyLayout(page, layout);
    await expectAligned(chat, placement, false, `${placement} ${layoutName(layout)}`);
    await expectReplyFooter(page, chat, layout, true, turn);
  }
  await newChat.click();
  await expect(empty).toBeVisible();
  await send(chat, 'Second layout message', REPLIES[1]);
  await expect(selector.locator('option')).toHaveCount(2);
  await expect(selector.locator('option:checked')).toContainText(LONG_TITLE);
  for (const layout of LAYOUTS) {
    await applyLayout(page, layout);
    await expectAligned(chat, placement, true, `${placement} ${layoutName(layout)} selector`);
  }
  // The tightest case still starts a new conversation with both saved ones selectable.
  await applyLayout(page, LAYOUTS[1]);
  await newChat.click();
  await expect(empty).toBeVisible();
  await expect(selector.locator('option')).toHaveCount(3);
  await expect(selector.locator('option:checked')).toHaveText('New chat');
}

/** Open the local conversation drawer only when the responsive layout needs it. */
async function openGoblinChats(chat: Locator): Promise<Locator> {
  const opener = chat.getByRole('button', { name: 'Open chats', exact: true });
  if (await opener.count()) {
    await opener.focus();
    await opener.press('Enter');
    await expect(chat.getByRole('dialog', { name: 'Chats', exact: true })).toBeVisible();
  }
  return chat.getByRole('navigation', { name: 'Conversations', exact: true });
}

/** #680 replaces only Goblin's selector row with the approved sidebar/drawer composition. */
async function expectGoblinAligned(
  page: Page,
  chat: Locator,
  layout: Layout,
  count: number,
): Promise<void> {
  const label = `Goblin ${layoutName(layout)}`;
  await applyLayout(page, layout);
  const status = page.getByTestId('goblin-status');
  await expect(status).toContainText('Connected');
  const headerGeometry = await status.evaluate((element) => {
    const rect = (item: Element) => {
      const { left, right, top, bottom, width, height } = item.getBoundingClientRect();
      return { left, right, top, bottom, width, height };
    };
    const visible = [element, ...element.querySelectorAll('*')].filter((item) => {
      const box = rect(item);
      return box.width > 0 && box.height > 0;
    });
    return {
      status: rect(element),
      readable: visible.every(
        (item) =>
          rect(item).left >= 0 &&
          rect(item).right <= window.innerWidth + 1 &&
          item.scrollWidth <= item.clientWidth + 1,
      ),
      controls: [...element.closest('header')!.querySelectorAll('button')].map(rect),
    };
  });
  expect(headerGeometry.readable, `${label}: full connection status reflows`).toBe(true);
  for (const control of headerGeometry.controls) {
    expect(
      overlaps(headerGeometry.status, control),
      `${label}: status does not overlap header controls`,
    ).toBe(false);
  }
  await expectOwnHitArea(
    page.getByRole('button', { name: 'Settings', exact: true }),
    `${label}: Settings`,
  );
  const install = page.getByRole('button', { name: 'Install', exact: true });
  if (await install.count()) await expectOwnHitArea(install, `${label}: Install`);
  const nav = await openGoblinChats(chat);
  await expect(nav).toBeVisible();
  await expect(chat.getByRole('navigation')).toHaveCount(1);
  await expect(chat.getByRole('combobox')).toHaveCount(0);
  const choices = nav.getByRole('list', { name: 'Recent chats' }).getByRole('button');
  await expect(choices).toHaveCount(count);
  await expect(nav.locator('[aria-current="page"]')).toHaveCount(1);
  const newChat = nav.getByRole('button', { name: 'New chat', exact: true });
  await expect(newChat).toBeEnabled();
  await expectOwnHitArea(newChat, `${label}: New chat`);
  const geometry = await nav.evaluate((element) => {
    const rect = (item: Element) => {
      const { left, right, top, bottom } = item.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    const button = [...element.querySelectorAll('button')].find(
      (item) => item.textContent?.trim() === 'New chat',
    )!;
    const list = element.querySelector('ul')!;
    const row = button.parentElement!;
    return {
      nav: rect(element),
      button: rect(button),
      list: rect(list),
      viewport: window.innerWidth,
      overflow: element.scrollWidth - element.clientWidth,
      clipped: [button, ...button.querySelectorAll('*')].some(
        (item) => item.clientWidth > 0 && item.scrollWidth > item.clientWidth + 1,
      ),
      neighbours: [...row.children].filter((item) => item !== button).map(rect),
    };
  });
  near(geometry.button.right, geometry.nav.right, `${label}: New chat at sidebar right edge`);
  expect(geometry.nav.left, label).toBeGreaterThanOrEqual(0);
  expect(geometry.nav.right, label).toBeLessThanOrEqual(geometry.viewport + 1);
  expect(geometry.overflow, label).toBeLessThanOrEqual(1);
  expect(geometry.clipped, `${label}: whole New chat label`).toBe(false);
  expect(geometry.button.bottom, `${label}: above recent conversations`).toBeLessThanOrEqual(
    geometry.list.top,
  );
  for (const neighbour of geometry.neighbours)
    expect(overlaps(geometry.button, neighbour), label).toBe(false);
  for (const choice of await choices.all()) {
    await expect(choice).toBeEnabled();
    await expect(choice).toContainText(LONG_TITLE);
    await expectOwnHitArea(choice, `${label}: conversation`);
    expect(
      await choice.evaluate((element) =>
        [element, ...element.querySelectorAll('*')].every(
          (item) => item.clientWidth === 0 || item.scrollWidth <= item.clientWidth + 1,
        ),
      ),
      `${label}: readable full conversation title`,
    ).toBe(true);
  }
  const opener = chat.getByRole('button', { name: 'Open chats', exact: true });
  if (await opener.count()) {
    const drawer = chat.getByRole('dialog', { name: 'Chats', exact: true });
    await expect(drawer).toHaveAttribute('aria-modal', 'true');
    const close = drawer.getByRole('button', { name: 'Close chats' });
    await expectOwnHitArea(close, `${label}: drawer close`);
    await close.focus();
    await page.keyboard.press('Shift+Tab');
    await expect(choices.last()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(close).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(drawer).not.toBeVisible();
    await expect(opener).toBeFocused();
  } else {
    const composer = chat.getByRole('textbox', { name: 'Message', exact: true });
    await composer.fill('Kept layout draft');
    await chat.getByRole('button', { name: 'Hide chats', exact: true }).click();
    await expect(chat.getByRole('navigation')).toHaveCount(0);
    const show = chat.getByRole('button', { name: 'Show chats', exact: true });
    await expect(show).toBeFocused();
    await expectOwnHitArea(show, `${label}: collapsed sidebar`);
    await expect(composer).toHaveValue('Kept layout draft');
    await show.press('Enter');
    await expect(nav).toBeVisible();
  }
  const title = chat.locator('[data-goblin-conversation-title]');
  await expect(title).toHaveText(LONG_TITLE);
  expect(
    await title.evaluate((element) => element.scrollWidth <= element.clientWidth + 1),
    `${label}: selected title reflows`,
  ).toBe(true);
  const composer = chat.getByRole('textbox', { name: 'Message', exact: true });
  await expectOwnHitArea(composer, `${label}: composer`);
  await composer.click();
  await expect(composer).toBeFocused();
  const keptDraft = await composer.inputValue();
  if (!keptDraft.trim()) await composer.fill('Layout hit-area draft');
  await expect(chat.getByRole('button', { name: 'Send message', exact: true })).toHaveAttribute(
    'aria-disabled',
    'false',
  );
  await expectOwnHitArea(
    chat.getByRole('button', { name: 'Send message', exact: true }),
    `${label}: Send`,
  );
  await composer.fill(keptDraft);
  // Erasing back to an empty draft removes Send; focus stays in the composer.
  await expect(
    chat.getByRole('button', { name: 'Send message', exact: true }),
    `${label}: Send only for sendable text`,
  ).toHaveCount(keptDraft.trim() ? 1 : 0);
  await expect(composer, `${label}: composer keeps focus`).toBeFocused();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    `${label}: page reflows`,
  ).toBe(true);
}

async function checkGoblinSurface(
  page: Page,
  chat: Locator,
  turns: Map<string, ServedReply>,
): Promise<void> {
  await expect(chat.getByRole('button', { name: 'New chat', exact: true })).toHaveCount(0);
  await waitForChatReadiness(page, '/goblin/');
  await send(chat, 'First layout message', REPLIES[0]);
  const turn = await servedReply(turns, REPLIES[0]);
  for (const layout of LAYOUTS) {
    await expectGoblinAligned(page, chat, layout, 1);
    await expectReplyFooter(page, chat, layout, false, turn);
  }
  let nav = await openGoblinChats(chat);
  await nav.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(chat.getByRole('heading', { name: 'What’s the move?', exact: true })).toBeVisible();
  await send(chat, 'Second layout message', REPLIES[1]);
  for (const layout of LAYOUTS) await expectGoblinAligned(page, chat, layout, 2);
  await applyLayout(page, LAYOUTS[1]);
  nav = await openGoblinChats(chat);
  // Both rows deliberately have the same long title. Selection must use their actual IDs.
  const previous = nav.locator('li button:not([aria-current])');
  await expect(previous).toHaveCount(1);
  await previous.focus();
  await previous.press('Enter');
  await expect(chat.locator('[data-chat-reply]')).toContainText(REPLIES[0]);
  await expect(chat.getByRole('button', { name: 'Open chats' })).toBeFocused();
  nav = await openGoblinChats(chat);
  await nav.getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(chat.getByRole('heading', { name: 'What’s the move?', exact: true })).toBeVisible();
  nav = await openGoblinChats(chat);
  await expect(nav.getByRole('list', { name: 'Recent chats' }).getByRole('button')).toHaveCount(2);
  await expect(nav.locator('[aria-current]')).toHaveCount(0);
  await expect(nav.getByRole('button', { name: 'New chat', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(chat.locator('[data-goblin-conversation-title]')).toHaveText('New chat');
}

test('owner Chat keeps New chat at the header right edge above a full-width selector', async ({
  page,
  request,
  permissions,
  serviceWorkers,
}) => {
  const turns = await prepareReplyChecks(page, permissions, serviceWorkers);
  const instance = await control(request, '/apps', { requireApiKey: true });
  const token = String(instance['token']);
  await control(request, '/harness/script', {
    instanceId: String(instance['instanceId']),
    turns: REPLIES.map((finalText) => ({ finalText })),
  });
  await page.addInitScript((key) => localStorage.setItem('graphgoblin-api-key', key), token);
  await useLongTitles(page);
  await page.goto(`${String(instance['url'])}/app/chat`);
  await capturedReplies(page);
  await checkSurface(
    page,
    page.getByRole('region', { name: 'Chat', exact: true }),
    'header',
    turns,
  );
});

test('Goblin keeps New chat above real conversations in its responsive sidebar and drawer', async ({
  page,
  request,
  permissions,
  serviceWorkers,
}) => {
  const turns = await prepareReplyChecks(page, permissions, serviceWorkers);
  const instance = await control(request, '/apps', {
    requireApiKey: true,
    env: { GG_GOBLIN_DIST: resolve('dist-goblin') },
  });
  const url = String(instance['url']);
  await control(request, '/harness/script', {
    instanceId: String(instance['instanceId']),
    turns: REPLIES.map((finalText) => ({ finalText })),
  });
  const created = await request.post(`${url}/chat/pairings`, {
    headers: { authorization: `Bearer ${String(instance['token'])}` },
    data: {},
  });
  expect(created.status()).toBe(201);
  const pairing = (await created.json()) as ChatPairingCreated;
  await useLongTitles(page);
  await page.goto(`${url}/goblin/`);
  await capturedReplies(page);
  await page.getByLabel('Pairing code', { exact: true }).fill(pairing.code);
  await page.getByLabel('Device name', { exact: true }).fill('Layout check device');
  await page.getByRole('button', { name: 'Pair this browser', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Set up your microphone', exact: true })
    .getByRole('button', { name: 'Not now', exact: true })
    .click();
  await checkGoblinSurface(
    page,
    page.getByRole('region', { name: 'Goblin chat', exact: true }),
    turns,
  );
});
