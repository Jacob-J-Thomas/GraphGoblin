import { resolve } from 'node:path';
import type { APIRequestContext, Locator, Page, Route } from '@playwright/test';
import type { ChatPairingCreated } from '@graphgoblin/contracts';
import { control, expect, test } from './fixtures.js';

/** REPORT_NOTICE_MS in components/ui/notice.tsx (#626): a report's time when nothing holds it. */
const REPORT_MS = 6_000;
/** An address reserved for documentation (TEST-NET-1). It is never contacted and is never a secure context. */
const LAN_HOST = '192.0.2.10';

/** Synthetic replies scripted into the disposable gateway. Each copy must equal its source. */
const OWNER_REPLIES = [
  'Owner reply one keeps **raw Markdown** in the copy.',
  `Owner reply two wraps ${'goblin'.repeat(16)} inside its column.`,
] as const;
const GOBLIN_REPLIES = [
  'Goblin reply one keeps `inline code` in the copy.',
  'Goblin reply two stays *selectable* by hand.',
] as const;
/** How each client displays its first reply. */
const OWNER_FIRST_SHOWN = 'Owner reply one keeps raw Markdown in the copy.';
const GOBLIN_FIRST_SHOWN = 'Goblin reply one keeps inline code in the copy.';
/**
 * One fresh reply per client at the LAN origin, sent there like any other message. Plain text, so
 * each displays exactly as scripted. Nothing is carried over from the loopback origin.
 */
const LAN_OWNER_REPLY = 'Owner reply at the LAN address stays selectable by hand.';
const LAN_GOBLIN_REPLY = 'Goblin reply at the LAN address stays selectable by hand.';

/** Where the stand-in clipboard on the secure origin records what the page wrote. */
interface RecordedWrites {
  copyReplyWrites: string[];
}

const copyButton = (reply: Locator) =>
  reply.getByRole('button', { name: 'Copy reply', exact: true });
const copiedReport = (reply: Locator) =>
  reply.getByRole('group', { name: 'Reply copied', exact: true });
const cannotCopy = (reply: Locator) =>
  reply.getByRole('group', { name: "Couldn't copy this reply", exact: true });

/**
 * As in chat.spec and goblin.spec: on the secure loopback origin the first send waits for this
 * document's update-guard lease. A non-secure origin has no Web Locks and so no lease; it is never
 * waited for there.
 */
async function waitForChatReadiness(page: Page, scope: '/app/' | '/goblin/'): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(async (path) => {
        const name = `graphgoblin-chat-update-v1:${new URL(path, window.location.origin).href}`;
        const { held = [] } = await navigator.locks.query();
        return held.some((lock) => lock.name === name && lock.mode === 'shared');
      }, scope),
    )
    .toBe(true);
}

/** Send one message per scripted reply, each after the previous reply has arrived. */
async function sendEach(page: Page, client: string, count: number): Promise<void> {
  const replies = page.locator('[data-chat-reply]');
  for (let index = 0; index < count; index++) {
    await page
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill(`${client} question ${index + 1}`);
    await page.getByRole('button', { name: 'Send message' }).click();
    await expect(replies).toHaveCount(index + 1);
  }
}

/**
 * Send one scripted question once the composer is really ready to send, then find its reply by its
 * own text, whatever else the conversation already shows. No lease is awaited here.
 */
async function sendOnce(page: Page, question: string, reply: string): Promise<Locator> {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(question);
  const send = page.getByRole('button', { name: 'Send message' });
  await expect(send).toBeEnabled();
  await send.click();
  const shown = page.locator('[data-chat-reply]').filter({ hasText: reply });
  await expect(shown).toHaveCount(1);
  return shown;
}

/**
 * Answer requests for a plain-HTTP LAN address from the disposable loopback gateway, as if the
 * gateway were reached at that address. The browser sees a non-secure origin, as on the owner's
 * LAN, and the gateway sees its own origin. The address itself is never contacted.
 */
async function serveFromGateway(route: Route, lanOrigin: string, gatewayOrigin: string) {
  try {
    const sent = route.request();
    const target = new URL(sent.url());
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(await sent.allHeaders())) {
      if (name === 'host' || name.startsWith(':')) continue;
      headers[name] = value.startsWith(lanOrigin)
        ? `${gatewayOrigin}${value.slice(lanOrigin.length)}`
        : value;
    }
    const response = await route.fetch({
      url: `${gatewayOrigin}${target.pathname}${target.search}`,
      headers,
      maxRedirects: 0,
    });
    const returned = response.headers();
    const location = returned['location'];
    if (location?.startsWith(gatewayOrigin))
      returned['location'] = `${lanOrigin}${location.slice(gatewayOrigin.length)}`;
    await route.fulfill({ response, headers: returned });
  } catch {
    // The page moved on, or the test ended, while the gateway was still answering.
    await route.abort('failed').catch(() => undefined);
  }
}

/** The control is the shared copy icon, not a text label, and sits in line beside the start of its reply. */
async function expectInlineIcon(reply: Locator): Promise<void> {
  const copy = copyButton(reply);
  await expect(copy).toBeVisible();
  expect((await copy.textContent())?.trim()).toBe('');
  await expect(copy.locator('svg[data-icon="copy"]')).toHaveCount(1);
  const text = await reply.locator('p').first().boundingBox();
  const button = await copy.boundingBox();
  if (!text || !button)
    throw new Error('The reply text and its copy control must both be laid out.');
  expect(button.x).toBeGreaterThanOrEqual(text.x + text.width - 1);
  expect(button.y).toBeLessThan(text.y + text.height);
  expect(button.y + button.height).toBeGreaterThan(text.y);
}

/** The reply's own text can still be selected by hand. */
async function expectSelectable(page: Page, shown: string): Promise<void> {
  await page
    .locator('[data-chat-reply] p')
    .filter({ hasText: shown })
    .first()
    .click({ clickCount: 3 });
  expect(await page.evaluate(() => window.getSelection()?.toString() ?? '')).toContain(shown);
}

/**
 * Copy the last reply with the pointer and the first with the keyboard. Each writes its own
 * original text, only its own control shows the check, and each report leaves after the standard
 * time.
 */
async function expectCopies(page: Page, [firstRaw, lastRaw]: readonly [string, string]) {
  const replies = page.locator('[data-chat-reply]');
  await expect(replies).toHaveCount(2);
  const first = replies.first();
  const last = replies.last();
  await expectInlineIcon(first);
  await expectInlineIcon(last);
  const writes = () =>
    page.evaluate(() => (window as unknown as RecordedWrites).copyReplyWrites.slice());

  await copyButton(last).click();
  await expect(copiedReport(last)).toBeVisible();
  expect(await writes()).toEqual([lastRaw]);
  await expect(copyButton(last).locator('svg[data-icon="check"]')).toHaveCount(1);
  await expect(copyButton(first).locator('svg[data-icon="copy"]')).toHaveCount(1);
  await expect(copiedReport(first)).toHaveCount(0);
  await expect(page.locator('[data-notice-channel="polite"]')).toContainText('Reply copied');

  // The control is the next keyboard stop after its reply.
  await first.focus();
  await page.keyboard.press('Tab');
  await expect(copyButton(first)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(copiedReport(first)).toBeVisible();
  const shownAt = Date.now();
  expect(await writes()).toEqual([lastRaw, firstRaw]);
  await expect(copyButton(first)).toHaveAccessibleName('Copy reply');
  await expect(copyButton(first).locator('svg[data-icon="check"]')).toHaveCount(1);

  // Neither the pointer nor focus holds a report, so each report and its check leave after the standard time.
  await page.mouse.move(0, 0);
  await expect(copiedReport(first)).toBeHidden({ timeout: REPORT_MS + 5_000 });
  expect(Date.now() - shownAt).toBeGreaterThan(REPORT_MS - 1_500);
  await expect(copiedReport(last)).toBeHidden();
  await expect(page.locator('[data-chat-reply] svg[data-icon="check"]')).toHaveCount(0);
  await expect(copyButton(first)).toBeFocused();
}

/**
 * A plain-HTTP LAN address is a real non-secure context. The browser itself withholds the
 * Clipboard API, randomUUID, Web Locks and service workers there but keeps getRandomValues, and
 * nothing in this test stands in for any of them.
 */
async function expectNonSecureOrigin(page: Page): Promise<void> {
  expect(
    await page.evaluate(() => ({
      secure: window.isSecureContext,
      clipboard: typeof navigator.clipboard,
      randomUUID: typeof crypto.randomUUID,
      getRandomValues: typeof crypto.getRandomValues,
      locks: typeof navigator.locks,
      serviceWorker: typeof navigator.serviceWorker,
      standIn: 'copyReplyWrites' in window,
    })),
  ).toEqual({
    secure: false,
    clipboard: 'undefined',
    randomUUID: 'undefined',
    getRandomValues: 'function',
    locks: 'undefined',
    serviceWorker: 'undefined',
    standIn: false,
  });
}

/**
 * Pair Goblin in this browser as goblin.spec pairs it, with a fresh code from the disposable
 * gateway. Each origin gets its own pairing, so no device data is read back out of the browser.
 */
async function pairGoblin(
  page: Page,
  request: APIRequestContext,
  gateway: { url: string; token: string },
  origin: string,
  deviceName: string,
): Promise<void> {
  const created = await request.post(`${gateway.url}/chat/pairings`, {
    headers: { authorization: `Bearer ${gateway.token}` },
    data: {},
  });
  expect(created.status()).toBe(201);
  const { code } = (await created.json()) as ChatPairingCreated;
  await page.goto(`${origin}/goblin/#pair=${encodeURIComponent(code)}`);
  await page.getByRole('button', { name: 'Pair this browser instead' }).click();
  await page.getByLabel('Device name', { exact: true }).fill(deviceName);
  await page.getByRole('button', { name: 'Pair this browser' }).click();
  // Goblin's microphone offer, wherever it appears, is declined by the test's locator handler.
}

/**
 * On a non-secure origin a press, by pointer or by keyboard, says truthfully that this page cannot
 * copy. The control keeps its name, its copy icon and focus, and the reply text stays selectable.
 */
async function expectCopyRefused(page: Page, reply: Locator, shown: string): Promise<void> {
  const refused = cannotCopy(reply);
  await expectInlineIcon(reply);

  await copyButton(reply).click();
  await expect(refused).toContainText("This page isn't on a secure (HTTPS) address");
  await expect(copiedReport(reply)).toHaveCount(0);
  await expect(copyButton(reply).locator('svg[data-icon="copy"]')).toHaveCount(1);
  await expect(page.locator('[data-notice-channel="polite"]')).toContainText(
    "Couldn't copy this reply",
  );
  // A warning stays until it is closed. Closing it leaves the reply and its control in place.
  await refused.getByRole('button', { name: 'Dismiss notice', exact: true }).click();
  await expect(refused).toHaveCount(0);
  await expect(copyButton(reply)).toBeVisible();

  // By keyboard as well. The warning is announced without taking focus from the control.
  await reply.focus();
  await page.keyboard.press('Tab');
  await expect(copyButton(reply)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(refused).toContainText("This page isn't on a secure (HTTPS) address");
  await expect(copyButton(reply)).toBeFocused();
  await expect(copyButton(reply)).toHaveAccessibleName('Copy reply');
  await expect(copyButton(reply).locator('svg[data-icon="copy"]')).toHaveCount(1);
  await expect(copiedReport(reply)).toHaveCount(0);

  await expectSelectable(page, shown);
}

test('Copy reply sits beside each reply in owner Chat and Goblin, copies its raw text, and says so on a non-secure origin', async ({
  page,
  context,
  request,
}) => {
  test.slow();
  const instance = await control(request, '/apps', {
    requireApiKey: true,
    env: { GG_GOBLIN_DIST: resolve('dist-goblin') },
  });
  const url = String(instance['url']);
  const token = String(instance['token']);
  const gatewayOrigin = new URL(url).origin;
  const lan = new URL(url);
  lan.hostname = LAN_HOST;
  const lanOrigin = lan.origin;

  // Nothing leaves this machine. The gateway answers for the LAN address, and every other request is refused.
  const outside: string[] = [];
  await context.route(
    (target) => target.origin !== gatewayOrigin,
    async (route) => {
      if (new URL(route.request().url()).origin === lanOrigin) {
        await serveFromGateway(route, lanOrigin, gatewayOrigin);
        return;
      }
      outside.push(route.request().url());
      await route.abort('blockedbyclient');
    },
  );
  await control(request, '/harness/script', {
    instanceId: String(instance['instanceId']),
    turns: [...OWNER_REPLIES, ...GOBLIN_REPLIES, LAN_OWNER_REPLY, LAN_GOBLIN_REPLY].map(
      (finalText) => ({ finalText }),
    ),
  });
  // Only the disposable gateway's test key, and only on the two test origins.
  await page.addInitScript(
    ({ key, origins }) => {
      if (origins.includes(window.location.origin))
        localStorage.setItem('graphgoblin-api-key', key);
    },
    { key: token, origins: [gatewayOrigin, lanOrigin] },
  );
  // On the secure loopback origin, writes are recorded instead of touching the real clipboard, and
  // the stand-in offers no way to read. The LAN origin keeps the browser's own Clipboard API, which
  // is absent there.
  await page.addInitScript((origin) => {
    if (window.location.origin !== origin) return;
    const writes: string[] = [];
    Object.defineProperty(window, 'copyReplyWrites', { value: writes });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: (text: string) => {
          writes.push(text);
          return Promise.resolve();
        },
      },
    });
  }, gatewayOrigin);

  // Goblin offers microphone setup after pairing. These are text-only tests, so the offer is
  // declined whenever it appears, on either origin.
  const microphone = page.getByRole('dialog', { name: 'Set up your microphone' });
  await page.addLocatorHandler(microphone, async () => {
    await microphone.getByRole('button', { name: 'Not now' }).click();
  });

  // Owner Chat on the gateway: two replies, checked at the narrowest width.
  await page.goto(`${url}/app/chat`);
  await waitForChatReadiness(page, '/app/');
  await sendEach(page, 'Owner', OWNER_REPLIES.length);
  await page.setViewportSize({ width: 360, height: 800 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
  await expectCopies(page, OWNER_REPLIES);
  await expectSelectable(page, OWNER_FIRST_SHOWN);

  // Goblin, paired in this browser as goblin.spec pairs it: two replies.
  await page.setViewportSize({ width: 1024, height: 900 });
  await pairGoblin(page, request, { url, token }, url, 'Copy reply browser');
  await waitForChatReadiness(page, '/goblin/');
  await sendEach(page, 'Goblin', GOBLIN_REPLIES.length);
  await expectCopies(page, GOBLIN_REPLIES);
  await expectSelectable(page, GOBLIN_FIRST_SHOWN);

  // The same gateway at a plain-HTTP LAN address, which is a real non-secure context. Nothing is
  // carried over from the loopback origin: owner Chat gets the test key from the init script above,
  // Goblin gets a fresh pairing of its own, and each sends a fresh scripted message there. Their
  // claim and request IDs are ordinary identifiers drawn without randomUUID (#678); the test key
  // and device token are bearer secrets and are never read back out of the browser.
  const lanErrors: string[] = [];
  page.on('pageerror', (error) => lanErrors.push(`${error.name}: ${error.message}`));
  await page.goto(`${lanOrigin}/app/chat`);
  await expectNonSecureOrigin(page);
  const ownerReply = await sendOnce(page, 'Owner question on the LAN', LAN_OWNER_REPLY);
  await expectCopyRefused(page, ownerReply, LAN_OWNER_REPLY);
  await pairGoblin(page, request, { url, token }, lanOrigin, 'Copy reply LAN browser');
  await expectNonSecureOrigin(page);
  const goblinReply = await sendOnce(page, 'Goblin question on the LAN', LAN_GOBLIN_REPLY);
  await expectCopyRefused(page, goblinReply, LAN_GOBLIN_REPLY);
  // The chat update guard and the rest of each client started there without an uncaught error.
  expect(lanErrors).toEqual([]);
  expect(new URL(page.url()).origin).toBe(lanOrigin);
  expect(outside).toEqual([]);
});
