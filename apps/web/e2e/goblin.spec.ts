import { resolve } from 'node:path';
import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import {
  ChatConversationSchema,
  ChatTurnSchema,
  type ChatDevice,
  type ChatPairClaimRequest,
  type ChatPairingCreated,
  type ChatSession,
  type ChatTurn,
} from '@graphgoblin/contracts';
import { control, expect, test } from './fixtures.js';

async function captureDialogMatrix(
  page: Page,
  testInfo: TestInfo,
  name: string,
  role: 'dialog' | 'alertdialog',
) {
  for (const theme of ['dark', 'light']) {
    await page.evaluate((selected) => {
      document.documentElement.dataset['theme'] = selected;
    }, theme);
    for (const width of [360, 768, 1024, 1440, 512]) {
      await page.setViewportSize({ width, height: width === 512 ? 384 : 900 });
      const box = await page.getByRole(role).boundingBox();
      expect(box!.x).toBeGreaterThanOrEqual(0);
      expect(box!.x + box!.width).toBeLessThanOrEqual(width);
      await page.screenshot({
        path: testInfo.outputPath(`${name}-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
}

async function gateway(request: APIRequestContext) {
  const instance = await control(request, '/apps', {
    requireApiKey: true,
    env: { GG_GOBLIN_DIST: resolve('dist-goblin') },
  });
  const url = String(instance['url']);
  const headers = { authorization: `Bearer ${String(instance['token'])}` };
  const pairingResponse = await request.post(`${url}/chat/pairings`, { headers, data: {} });
  expect(pairingResponse.status()).toBe(201);
  return {
    url,
    headers,
    instanceId: String(instance['instanceId']),
    pairing: (await pairingResponse.json()) as ChatPairingCreated,
  };
}

async function settleLayout(page: Page): Promise<void> {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done())),
    );
  });
}

const LONG_REPLY_PARAGRAPHS = 40;
/** Several screens long at every checked size, so the view can rest in the reply's middle. */
const LONG_REPLY = Array.from(
  { length: LONG_REPLY_PARAGRAPHS },
  (_, index) =>
    `Long reply paragraph ${index + 1}: these lines stay readable beside a short draft.`,
).join('\n\n');

/** As in chat-new-alignment.spec (#775): a first send waits for the update guard's shared lease. */
async function waitForGoblinChatReadiness(page: Page): Promise<void> {
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const scope = new URL('/goblin/', window.location.origin).href;
        const name = `graphgoblin-chat-update-v1:${scope}`;
        const { held = [] } = await navigator.locks.query();
        return held.some((lock) => lock.name === name && lock.mode === 'shared');
      }),
    )
    .toBe(true);
}

/**
 * Rest the middle of the long reply in the middle of the view, then measure the band between
 * whatever still covers the top (a stuck header) and the sticky composer. The band is judged by
 * the reply's own line height and by hit-testing the reply itself, never by a pixel size taken
 * from one machine.
 */
async function expectReadingSpace(page: Page, label: string) {
  const chat = page.getByRole('region', { name: 'Goblin chat', exact: true });
  await chat.evaluate((section) => {
    const reply = section.querySelector('[data-chat-reply]')!.getBoundingClientRect();
    const top = window.scrollY + reply.top + reply.height / 2 - window.innerHeight / 2;
    window.scrollTo({ top, behavior: 'instant' });
  });
  await settleLayout(page);
  const reading = await chat.evaluate((section) => {
    const box = (element: Element | null) => {
      if (!element) return null;
      const { left, right, top, bottom } = element.getBoundingClientRect();
      return { left, right, top, bottom };
    };
    const reply = section.querySelector('[data-chat-reply]')!;
    const replyBox = box(reply)!;
    const header = box(document.querySelector('header'))!;
    const composer = box(section.querySelector('form'))!;
    const text = getComputedStyle(reply.querySelector('p') ?? reply);
    const line = Number.parseFloat(text.lineHeight) || Number.parseFloat(text.fontSize) * 1.2;
    // A header that scrolled away covers nothing; a stuck one covers down to its bottom edge.
    const top = Math.max(0, header.bottom);
    const bottom = Math.min(window.innerHeight, composer.top);
    const x = (Math.max(0, replyBox.left) + Math.min(window.innerWidth, replyBox.right)) / 2;
    return {
      scrollTop: document.scrollingElement!.scrollTop,
      viewportHeight: window.innerHeight,
      line,
      top,
      bottom,
      // Half a line inside each edge of the band, and its middle, must land on the reply.
      hits: [top + line / 2, (top + bottom) / 2, bottom - line / 2].map((y) =>
        reply.contains(document.elementFromPoint(x, y)),
      ),
      header,
      composer,
      reply: replyBox,
      sidebar: box(document.querySelector('aside[aria-label="Chats"]')),
    };
  });
  expect(reading.scrollTop, `${label}: inside the conversation`).toBeGreaterThan(0);
  expect(
    reading.reply.top <= reading.top && reading.reply.bottom >= reading.bottom,
    `${label}: the reply spans the band`,
  ).toBe(true);
  // Reading needs context rather than a sliver: at least three of the reply's own lines.
  expect(
    reading.bottom - reading.top,
    `${label}: unobscured transcript between header and composer`,
  ).toBeGreaterThanOrEqual(3 * reading.line);
  expect(reading.hits, `${label}: nothing covers the reply in that band`).toEqual([
    true,
    true,
    true,
  ]);
  expect(reading.composer.bottom, `${label}: whole composer in view`).toBeLessThanOrEqual(
    reading.viewportHeight + 1,
  );
  return { label, ...reading };
}

async function emptyGoblinGeometry(page: Page, noticeText?: string) {
  const chat = page.getByRole('region', { name: 'Goblin chat', exact: true });
  await expect(chat.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  await expect(chat.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('');
  await expect(chat.locator('[data-chat-reply]')).toHaveCount(0);
  const geometry = await chat.evaluate((section, expectedNotice) => {
    const box = (element: Element) => {
      const { top, bottom, height } = element.getBoundingClientRect();
      return { top, bottom, height };
    };
    // The visible outer Device notice box, never the shared announcer's hidden copy.
    const notice = [...document.querySelectorAll('[role="group"][data-notice]')].find(
      (element) =>
        expectedNotice !== null &&
        element.getAttribute('aria-label') === 'Device notice' &&
        element.textContent?.includes(expectedNotice),
    );
    return {
      scrollTop: document.scrollingElement!.scrollTop,
      excess: document.scrollingElement!.scrollHeight - window.innerHeight,
      horizontalExcess: document.scrollingElement!.scrollWidth - window.innerWidth,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      header: box(document.querySelector('header')!),
      section: box(section),
      composer: box(section.querySelector('form')!),
      notice: notice ? box(notice) : null,
    };
  }, noticeText ?? null);
  expect(geometry.scrollTop).toBe(0);
  expect(geometry.excess).toBeLessThanOrEqual(1);
  expect(geometry.horizontalExcess).toBeLessThanOrEqual(1);
  expect(geometry.composer.top).toBeGreaterThanOrEqual(0);
  expect(geometry.composer.bottom).toBeLessThanOrEqual(geometry.viewport.height + 1);
  if (noticeText) {
    expect(geometry.notice).not.toBeNull();
    expect(geometry.notice!.height).toBeGreaterThan(0);
    expect(geometry.notice!.top).toBeGreaterThanOrEqual(geometry.header.bottom);
    expect(geometry.notice!.bottom).toBeLessThanOrEqual(geometry.viewport.height);
  } else expect(geometry.notice).toBeNull();
  return geometry;
}

for (const viewport of [
  { width: 360, height: 740 },
  { width: 1280, height: 860 },
]) {
  test(`fresh same-machine pairing keeps empty Goblin at the top with a visible notice at ${viewport.width}x${viewport.height}`, async ({
    page,
    request,
  }, testInfo) => {
    const gatewayApp = await gateway(request);
    expect(new URL(gatewayApp.pairing.url!).origin).toBe(gatewayApp.url);
    await page.setViewportSize(viewport);
    let claims = 0;
    page.on('request', (sent) => {
      if (sent.method() === 'POST' && new URL(sent.url()).pathname === '/chat/pairings/claim')
        claims++;
    });
    await page.goto(gatewayApp.pairing.url!);
    await expect(
      page.getByRole('button', { name: 'Pair this browser instead', exact: true }),
    ).toBeVisible();
    expect(new URL(page.url()).hash).toBe('');
    expect(claims).toBe(0);
    await page.getByRole('button', { name: 'Pair this browser instead', exact: true }).click();
    const label = `Layout ${viewport.width}x${viewport.height}`;
    await page.getByLabel('Device name', { exact: true }).fill(label);
    await page.getByRole('button', { name: 'Pair this browser', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Set up your microphone' })
      .getByRole('button', { name: 'Not now' })
      .click();
    await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    const noticeText = `Paired as ${label}.`;
    const deviceNotice = page.getByRole('group', { name: 'Device notice', exact: true });
    await expect(deviceNotice.getByText(noticeText, { exact: true })).toBeVisible();
    // The pairing report expires after six active seconds. Hold it with the supported focus
    // pause on its own close control while its layout is measured; nothing is closed.
    await deviceNotice.getByRole('button', { name: 'Dismiss notice', exact: true }).focus();
    const measurements = [
      { phase: 'after explicit claim', ...(await emptyGoblinGeometry(page, noticeText)) },
    ];
    await expect(page.getByTestId('goblin-status')).toContainText('Connected');
    await settleLayout(page);
    measurements.push({
      phase: 'fonts and initial observers settled',
      ...(await emptyGoblinGeometry(page, noticeText)),
    });
    const resized =
      viewport.width === 360 ? { width: 1280, height: 860 } : { width: 360, height: 740 };
    for (const size of [resized, viewport]) {
      await page.setViewportSize(size);
      await settleLayout(page);
      measurements.push({
        phase: `resized ${size.width}x${size.height}`,
        ...(await emptyGoblinGeometry(page, noticeText)),
      });
    }
    expect(claims).toBe(1);
    // A restored empty device has no transient pairing notice and still must not reveal a tail.
    await page.reload();
    await expect(page.getByTestId('goblin-status')).toContainText('Connected');
    await expect(page.getByText(noticeText, { exact: true })).toHaveCount(0);
    await settleLayout(page);
    measurements.push({
      phase: 'reload without pairing notice',
      ...(await emptyGoblinGeometry(page)),
    });
    expect(claims).toBe(1);
    await testInfo.attach('empty-goblin-geometry', {
      contentType: 'application/json',
      body: JSON.stringify(measurements, null, 2),
    });
  });
}

test('a consumed code is refused without implicit Enter retries, then an explicit new code pairs', async ({
  page,
  browser,
  request,
}) => {
  const gatewayApp = await gateway(request);
  // Consume the real one-time code in one browser before trying it in separate storage.
  await page.goto(gatewayApp.pairing.url!);
  await page.getByRole('button', { name: 'Pair this browser instead', exact: true }).click();
  await page.getByLabel('Device name', { exact: true }).fill('First code consumer');
  await page.getByRole('button', { name: 'Pair this browser', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Set up your microphone' })
    .getByRole('button', { name: 'Not now' })
    .click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();

  const secondContext = await browser.newContext({ viewport: { width: 360, height: 740 } });
  try {
    const second = await secondContext.newPage();
    const claims: ChatPairClaimRequest[] = [];
    const claimStatuses: number[] = [];
    const sessionStatuses: number[] = [];
    second.on('request', (sent) => {
      if (sent.method() === 'POST' && new URL(sent.url()).pathname === '/chat/pairings/claim')
        claims.push(sent.postDataJSON() as ChatPairClaimRequest);
    });
    second.on('response', (received) => {
      if (new URL(received.url()).pathname === '/chat/pairings/claim')
        claimStatuses.push(received.status());
      if (new URL(received.url()).pathname === '/chat/session')
        sessionStatuses.push(received.status());
    });
    await second.goto(`${gatewayApp.url}/goblin/`);
    const code = second.getByLabel('Pairing code', { exact: true });
    const name = second.getByLabel('Device name', { exact: true });
    await code.fill(gatewayApp.pairing.code);
    await name.fill('Fresh replacement device');
    expect(claims).toHaveLength(0);
    await second.getByRole('button', { name: 'Pair this browser', exact: true }).click();
    // The refusal is an optional shared error notice; the saved attempt's required recovery
    // guidance stays beside it.
    const refusal = second.getByRole('group', { name: 'Pairing was refused', exact: true });
    await expect(refusal).toContainText(
      'The gateway currently refuses this code and the saved credential.',
    );
    const savedAttempt = 'The saved attempt is currently refused. Use a new code to replace it.';
    await expect(second.getByText(savedAttempt, { exact: true })).toBeVisible();
    await expect(second.locator('#goblin-pairing-error')).toBeFocused();
    expect(claims).toHaveLength(1);
    expect(claimStatuses).toEqual([401]);
    expect(sessionStatuses).toEqual([401]);
    const pending = await second.evaluate(() =>
      localStorage.getItem('graphgoblin.goblin.device.v1'),
    );
    expect(JSON.parse(pending!)).toMatchObject({ kind: 'pending', ...claims[0] });
    // From the focused refusal, Tab reaches the notice's own close control first, then the
    // explicit replacement action.
    await second.keyboard.press('Tab');
    await expect(
      refusal.getByRole('button', { name: 'Dismiss notice', exact: true }),
    ).toBeFocused();
    await second.keyboard.press('Tab');
    const replace = second.getByRole('button', { name: 'Use a new code', exact: true });
    await expect(replace).toBeFocused();
    await name.press('Enter');
    await code.press('Enter');
    await settleLayout(second);
    expect(claims).toHaveLength(1);
    expect(claimStatuses).toEqual([401]);
    expect(sessionStatuses).toEqual([401]);
    expect(await second.evaluate(() => localStorage.getItem('graphgoblin.goblin.device.v1'))).toBe(
      pending,
    );
    await expect(second.getByRole('button', { name: 'Retry pairing', exact: true })).toBeVisible();
    // Enter on the actual replacement button remains an explicit, keyboard-operable action.
    await replace.focus();
    await replace.press('Enter');
    await expect(code).toBeFocused();
    await expect(code).toHaveValue('');
    await expect(
      second
        .getByRole('group', { name: 'Pairing attempt replaced', exact: true })
        .getByText('Saved attempt forgotten. Paste a new code.', { exact: true }),
    ).toBeVisible();
    expect(
      await second.evaluate(() => localStorage.getItem('graphgoblin.goblin.device.v1')),
    ).toBeNull();
    expect(claims).toHaveLength(1);
    const generated = await request.post(`${gatewayApp.url}/chat/pairings`, {
      headers: gatewayApp.headers,
      data: {},
    });
    expect(generated.status()).toBe(201);
    const fresh = (await generated.json()) as ChatPairingCreated;
    await code.fill(fresh.code);
    await second.getByRole('button', { name: 'Pair this browser', exact: true }).click();
    await second
      .getByRole('dialog', { name: 'Set up your microphone' })
      .getByRole('button', { name: 'Not now' })
      .click();
    await expect(second.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    await expect(
      second
        .getByRole('group', { name: 'Device notice', exact: true })
        .getByText('Paired as Fresh replacement device.', { exact: true }),
    ).toBeVisible();
    expect(claims).toHaveLength(2);
    expect(claimStatuses).toEqual([401, 200]);
    expect(claims[1]!.code).toBe(fresh.code);
    expect(claims[1]!.claimId).not.toBe(claims[0]!.claimId);
    expect(claims[1]!.deviceToken).not.toBe(claims[0]!.deviceToken);
    const devices = (await (
      await request.get(`${gatewayApp.url}/chat/devices`, { headers: gatewayApp.headers })
    ).json()) as { items: ChatDevice[] };
    expect(devices.items.map((device) => device.label).sort()).toEqual([
      'First code consumer',
      'Fresh replacement device',
    ]);
    expect(devices.items.every((device) => !device.revokedAt)).toBe(true);
  } finally {
    await secondContext.close();
  }
});

test('Goblin pairs explicitly, executes a native turn, keeps API data out of its scoped cache, and signs out locally', async ({
  page,
  context,
  request,
}, testInfo) => {
  const gatewayApp = await gateway(request);
  await control(request, '/harness/script', {
    instanceId: gatewayApp.instanceId,
    turns: [
      {
        finalText: 'Peripheral native reply <b>literal text</b>',
      },
    ],
  });
  const mutations: string[] = [];
  const authorization: Promise<void>[] = [];
  page.on('request', (sent) => {
    const path = new URL(sent.url()).pathname;
    if (!path.startsWith('/chat/')) return;
    if (sent.method() !== 'GET') mutations.push(`${sent.method()} ${path}`);
    if (path !== '/chat/pairings/claim')
      authorization.push(
        sent.allHeaders().then((headers) => {
          expect(headers['authorization']).toMatch(/^Bearer ggd_[\w-]{43}$/);
        }),
      );
  });
  await page.addInitScript(() =>
    localStorage.setItem('graphgoblin-api-key', 'owner-secret-must-stay-local'),
  );
  await page.goto(`${gatewayApp.url}/goblin/#pair=${encodeURIComponent(gatewayApp.pairing.code)}`);
  await expect(
    page.getByRole('heading', { name: 'Install Goblin, then pair in the app' }),
  ).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  expect(mutations).toEqual([]);
  await expect(page.getByText('This page forgets the code if you reload or leave.')).toBeVisible();
  for (const theme of ['dark', 'light']) {
    await page.evaluate((selected) => {
      document.documentElement.dataset['theme'] = selected;
    }, theme);
    for (const width of [360, 768, 1024, 1440, 512]) {
      await page.setViewportSize({ width, height: width === 512 ? 384 : 900 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`install-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    document.documentElement.dataset['theme'] = 'dark';
  });
  await expect(page.getByRole('button', { name: 'Copy code' })).toBeVisible();
  await page.getByRole('button', { name: 'Copy code' }).click();
  expect(mutations).toEqual([]);
  await page.getByRole('button', { name: 'Pair this browser instead' }).click();
  await expect(page.getByLabel('Device name', { exact: true })).toBeFocused();
  await page.getByLabel('Device name', { exact: true }).fill('Browser peripheral');
  await page.getByRole('button', { name: 'Pair this browser' }).click();
  await page
    .getByRole('dialog', { name: 'Set up your microphone' })
    .getByRole('button', { name: 'Not now' })
    .click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  // QA: a freshly paired, empty composer has no Send at all rather than an unexplained disabled one.
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Send message' })).toHaveCount(0);
  expect(mutations.filter((value) => value.endsWith('/pairings/claim'))).toHaveLength(1);
  await expect(page.getByRole('navigation')).toHaveCount(1);
  await expect(page.getByRole('navigation', { name: 'Conversations', exact: true })).toBeVisible();
  await expect(page.locator('a[href^="/app/"]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Actual native turn');
  await expect(page.getByRole('button', { name: 'Send message' })).toHaveAttribute(
    'aria-disabled',
    'false',
  );
  await page.getByRole('button', { name: 'Send message' }).click();
  // The successful Send leaves with its text, and focus stays in the message box.
  await expect(page.getByRole('button', { name: 'Send message' })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeFocused();
  await expect(page.locator('[data-chat-reply]')).toContainText(
    'Peripheral native reply <b>literal text</b>',
  );
  await expect(page.locator('[data-chat-reply] b')).toHaveCount(0);
  const credential = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem('graphgoblin.goblin.device.v1')!) as {
        deviceToken: string;
      },
  );
  const deviceHeaders = { authorization: `Bearer ${credential.deviceToken}` };
  const conversations = (await (
    await request.get(`${gatewayApp.url}/chat/conversations`, { headers: deviceHeaders })
  ).json()) as { items: { id: string }[] };
  const turns = (await (
    await request.get(`${gatewayApp.url}/chat/conversations/${conversations.items[0]!.id}/turns`, {
      headers: deviceHeaders,
    })
  ).json()) as { items: ChatTurn[] };
  expect(turns.items).toHaveLength(1);
  expect(turns.items[0]).toMatchObject({
    runStatus: 'succeeded',
    response: { reply: 'Peripheral native reply <b>literal text</b>' },
  });
  const native = await request.get(`${gatewayApp.url}/runs/${turns.items[0]!.runId}`, {
    headers: gatewayApp.headers,
  });
  expect(native.ok()).toBe(true);
  expect(await native.json()).toMatchObject({ status: 'succeeded' });

  const manifest = (await (
    await request.get(`${gatewayApp.url}/goblin/manifest.webmanifest`)
  ).json()) as Record<string, unknown>;
  expect(manifest).toMatchObject({
    id: '/goblin/',
    start_url: '/goblin/',
    scope: '/goblin/',
    name: 'Goblin',
  });
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  const baseline = mutations.length;
  await page.reload();
  await expect(page.locator('[data-chat-reply]')).toBeVisible();
  expect(mutations).toHaveLength(baseline);
  const scopes = await page.evaluate(() =>
    navigator.serviceWorker.getRegistrations().then((items) => items.map((item) => item.scope)),
  );
  expect(scopes).toEqual([`${gatewayApp.url}/goblin/`]);
  const cached = await page.evaluate(async () => {
    const names = await caches.keys();
    return (
      await Promise.all(
        names.map(async (name) =>
          (await (await caches.open(name)).keys()).map((entry) => new URL(entry.url).pathname),
        ),
      )
    ).flat();
  });
  expect(cached.length).toBeGreaterThan(5);
  expect(cached.every((path) => path.startsWith('/goblin/'))).toBe(true);
  expect(cached.some((path) => /^\/(chat|loops|runs)/.test(path))).toBe(false);
  for (const theme of ['dark', 'light']) {
    await page.evaluate((selected) => {
      document.documentElement.dataset['theme'] = selected;
    }, theme);
    for (const width of [360, 768, 1024, 1440, 512]) {
      // 512×384 CSS pixels is reflow at 200% zoom of a 1024×768 window, as in responsive.spec.
      await page.setViewportSize({ width, height: width === 512 ? 384 : 900 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`goblin-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => {
    document.documentElement.dataset['theme'] = 'dark';
  });
  await context.setOffline(true);
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Unsent offline draft');
  await expect(page.getByRole('button', { name: 'Send message' })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  // A blocked Send exists only for real text, and it names its reason.
  await expect(page.getByRole('button', { name: 'Send message' })).toHaveAttribute(
    'aria-describedby',
    'chat-send-reason',
  );
  await expect(page.locator('#chat-send-reason')).toContainText(
    'You’re offline. Reconnect to send.',
  );
  await page.getByRole('button', { name: 'Send message' }).click({ force: true });
  expect(mutations).toHaveLength(baseline);
  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue(
    'Unsent offline draft',
  );
  expect(mutations).toHaveLength(baseline);
  await context.setOffline(false);
  await expect(page.getByRole('button', { name: 'Send message' })).toHaveAttribute(
    'aria-disabled',
    'false',
  );
  expect(mutations).toHaveLength(baseline);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await captureDialogMatrix(page, testInfo, 'gateway', 'dialog');
  await page.getByRole('button', { name: 'Sign out on this device' }).click();
  await captureDialogMatrix(page, testInfo, 'sign-out', 'alertdialog');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
  expect(
    await page.evaluate(() => localStorage.getItem('graphgoblin.goblin.device.v1')),
  ).toBeNull();
  expect(
    await page.evaluate(() => sessionStorage.getItem('graphgoblin.goblin.chat.v1')),
  ).toBeNull();
  const devices = (await (
    await request.get(`${gatewayApp.url}/chat/devices`, { headers: gatewayApp.headers })
  ).json()) as { items: ChatDevice[] };
  expect(devices.items).toHaveLength(1);
  expect(devices.items[0]?.revokedAt).toBeUndefined();
  await Promise.all(authorization);
});

test('peripheral pairing reflows in both themes and at 200% zoom without claiming on load', async ({
  page,
  request,
}, testInfo) => {
  const gatewayApp = await gateway(request);
  let claims = 0;
  page.on('request', (sent) => {
    if (new URL(sent.url()).pathname === '/chat/pairings/claim') claims++;
  });
  await page.goto(`${gatewayApp.url}/goblin/`);
  await expect(page.getByRole('heading', { name: 'Pair this device' })).toBeVisible();
  await page
    .getByLabel('Device name', { exact: true })
    .fill('A device name that is visible on the owner gateway');
  await page.getByLabel('Pairing code').fill('A'.repeat(43));
  for (const theme of ['dark', 'light']) {
    await page.evaluate((selected) => {
      document.documentElement.dataset['theme'] = selected;
    }, theme);
    for (const width of [360, 768, 1024, 1440, 512]) {
      await page.setViewportSize({ width, height: width === 512 ? 384 : 900 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`pair-${theme}-${width}.png`),
        fullPage: true,
      });
    }
  }
  expect(claims).toBe(0);
});

test('same-Mac loopback pairing without PUBLIC_URL generates, claims, chats, and revokes through the built UI', async ({
  page,
  context,
  request,
}) => {
  const instance = await control(request, '/apps', {
    requireApiKey: true,
    env: { GG_GOBLIN_DIST: resolve('dist-goblin') },
  });
  const url = String(instance['url']);
  const token = String(instance['token']);
  const headers = { authorization: `Bearer ${token}` };
  const loopsResponse = await request.get(`${url}/loops`, { headers });
  expect(loopsResponse.ok()).toBe(true);
  const loops = (await loopsResponse.json()) as { items: { id: string; createdAt: string }[] };
  expect(loops.items).toHaveLength(1);
  // Pairing expiry is driven by the disposable API's FakeClock, not the host clock.
  await page.clock.setFixedTime(new Date(loops.items[0]!.createdAt));
  await page.addInitScript((key) => localStorage.setItem('graphgoblin-api-key', key), token);
  await control(request, '/harness/script', {
    instanceId: String(instance['instanceId']),
    turns: [{ finalText: 'Same-Mac native reply' }],
  });
  const mutations: string[] = [];
  context.on('request', (sent) => {
    const path = new URL(sent.url()).pathname;
    if (path.startsWith('/chat/') && sent.method() !== 'GET')
      mutations.push(`${sent.method()} ${path}`);
  });
  await page.goto(`${url}/app/chat/devices`);
  await page.getByRole('button', { name: 'Pair a device', exact: true }).click();
  const pairingDialog = page.getByRole('dialog', { name: 'Pair a device', exact: true });
  await expect(
    pairingDialog.getByRole('heading', { name: 'This computer only', exact: true }),
  ).toBeVisible();
  expect(mutations).toEqual([]);
  const generated = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/chat/pairings' &&
      response.request().method() === 'POST',
  );
  await pairingDialog.getByRole('button', { name: 'Generate pairing link', exact: true }).click();
  const response = await generated;
  expect(response.status()).toBe(201);
  const pairing = (await response.json()) as ChatPairingCreated;
  expect(new URL(pairing.url!).origin).toBe(url);
  expect(new URL(pairing.url!).pathname).toBe('/goblin/');
  expect(new URL(pairing.url!).hash).toBe(`#pair=${pairing.code}`);
  expect(mutations).toEqual(['POST /chat/pairings']);
  const link = pairingDialog.getByRole('link', {
    name: 'Open Goblin on this computer',
    exact: true,
  });
  await expect(link).toHaveAttribute('href', pairing.url!);
  const opened = page.waitForEvent('popup');
  await link.click();
  const goblin = await opened;
  const authorization: Promise<void>[] = [];
  goblin.on('request', (sent) => {
    const path = new URL(sent.url()).pathname;
    if (!path.startsWith('/chat/')) return;
    authorization.push(
      sent.allHeaders().then((values) => {
        if (path === '/chat/pairings/claim') expect(values['authorization']).toBeUndefined();
        else expect(values['authorization']).toMatch(/^Bearer ggd_[\w-]{43}$/);
      }),
    );
  });
  try {
    await expect(
      goblin.getByRole('heading', {
        name: 'Install Goblin, then pair in the app',
        exact: true,
      }),
    ).toBeVisible();
    expect(new URL(goblin.url()).hash).toBe('');
    expect(mutations.filter((value) => value.endsWith('/pairings/claim'))).toHaveLength(0);
    await goblin.getByRole('button', { name: 'Pair this browser instead', exact: true }).click();
    await goblin.getByLabel('Device name', { exact: true }).fill('Same-Mac browser');
    await goblin.getByRole('button', { name: 'Pair this browser', exact: true }).click();
    await goblin
      .getByRole('dialog', { name: 'Set up your microphone' })
      .getByRole('button', { name: 'Not now' })
      .click();
    await expect(goblin.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    expect(mutations.filter((value) => value.endsWith('/pairings/claim'))).toHaveLength(1);
    await expect(goblin.getByRole('navigation')).toHaveCount(1);
    await expect(
      goblin.getByRole('navigation', { name: 'Conversations', exact: true }),
    ).toBeVisible();
    await expect(goblin.locator('a[href^="/app/"]')).toHaveCount(0);
    await goblin
      .getByRole('textbox', { name: 'Message', exact: true })
      .fill('Same-Mac loopback request');
    await goblin.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(goblin.locator('[data-chat-reply]')).toContainText('Same-Mac native reply');
    expect(
      mutations.filter((value) => /POST \/chat\/conversations\/[^/]+\/turns$/.test(value)),
    ).toHaveLength(1);
    const sessionResponse = await request.get(`${url}/chat/session`, { headers });
    expect(sessionResponse.ok()).toBe(true);
    const ownerSession = (await sessionResponse.json()) as ChatSession;
    const credential = await goblin.evaluate(
      () =>
        JSON.parse(localStorage.getItem('graphgoblin.goblin.device.v1')!) as {
          deviceToken: string;
        },
    );
    const deviceHeaders = { authorization: `Bearer ${credential.deviceToken}` };
    expect((await request.get(`${url}/loops`, { headers: deviceHeaders })).status()).toBe(403);
    await page.bringToFront();
    await pairingDialog.getByRole('button', { name: 'Done', exact: true }).click();
    const row = page
      .getByRole('row')
      .filter({ has: page.getByText('Same-Mac browser', { exact: true }) });
    await expect(row.getByText('Active', { exact: true })).toBeVisible();
    const devicesBefore = (await (
      await request.get(`${url}/chat/devices`, { headers })
    ).json()) as { items: ChatDevice[] };
    expect(devicesBefore.items).toHaveLength(1);
    expect(devicesBefore.items[0]!.loopId).not.toBe(ownerSession.systemLoopId);
    await row.getByRole('button', { name: 'Revoke Same-Mac browser', exact: true }).click();
    const confirm = page.getByRole('alertdialog', {
      name: 'Revoke “Same-Mac browser”?',
      exact: true,
    });
    await confirm
      .getByRole('button', { name: 'Confirm revoke Same-Mac browser', exact: true })
      .click();
    await expect(row.getByText('Revoked', { exact: true })).toBeVisible();
    await goblin.bringToFront();
    // Reload performs a read-only credential check; it must not replay the admitted message.
    await goblin.reload();
    await expect(
      goblin.getByRole('heading', { name: 'This device no longer has access', exact: true }),
    ).toBeVisible();
    expect(
      await goblin.evaluate(() => localStorage.getItem('graphgoblin.goblin.device.v1')),
    ).toBeNull();
    expect(
      await goblin.evaluate(() => sessionStorage.getItem('graphgoblin.goblin.chat.v1')),
    ).toBeNull();
    expect((await request.get(`${url}/chat/session`, { headers: deviceHeaders })).status()).toBe(
      401,
    );
    const retained = (await (await request.get(`${url}/chat/devices`, { headers })).json()) as {
      items: ChatDevice[];
    };
    expect(retained.items[0]).toMatchObject({
      id: devicesBefore.items[0]!.id,
      loopId: devicesBefore.items[0]!.loopId,
    });
    expect(retained.items[0]!.revokedAt).toBeTruthy();
    const historyResponse = await request.get(
      `${url}/runs?loopId=${devicesBefore.items[0]!.loopId}`,
      { headers },
    );
    expect(historyResponse.ok()).toBe(true);
    const history = (await historyResponse.json()) as {
      items: { status: string; loopId: string }[];
    };
    expect(history.items).toHaveLength(1);
    expect(history.items[0]).toMatchObject({
      status: 'succeeded',
      loopId: devicesBefore.items[0]!.loopId,
    });
    expect(
      mutations.filter((value) => /POST \/chat\/conversations\/[^/]+\/turns$/.test(value)),
    ).toHaveLength(1);
    await Promise.all(authorization);
  } finally {
    await goblin.close();
  }
});

test('emulated Home Screen context pairs in separate browser storage and revocation clears access', async ({
  browser,
  page,
  request,
}, testInfo) => {
  const gatewayApp = await gateway(request);
  const claims: string[] = [];
  page.on('request', (sent) => {
    if (new URL(sent.url()).pathname === '/chat/pairings/claim') claims.push(sent.url());
  });
  await page.goto(`${gatewayApp.url}/goblin/`);
  await expect(page.getByRole('heading', { name: 'Pair this device', exact: true })).toBeVisible();
  // Deliver a pairing link to an already open tab: hashchange must prefill and scrub it.
  await page.evaluate((code) => {
    window.location.hash = `pair=${encodeURIComponent(code)}`;
  }, gatewayApp.pairing.code);
  await expect(page.getByRole('button', { name: 'Pair this browser instead' })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  expect(claims).toEqual([]);
  const installed = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await installed.addInitScript(() =>
      Object.defineProperty(navigator, 'standalone', { value: true }),
    );
    const app = await installed.newPage();
    await app.goto(`${gatewayApp.url}/goblin/`);
    await expect(app.getByText('Install Goblin, then pair in the app')).toHaveCount(0);
    await app.getByLabel('Pairing code').fill(gatewayApp.pairing.code);
    await app.getByLabel('Device name', { exact: true }).fill('Emulated Home Screen');
    await app.getByRole('button', { name: 'Pair', exact: true }).click();
    await app
      .getByRole('dialog', { name: 'Set up your microphone' })
      .getByRole('button', { name: 'Not now', exact: true })
      .click();
    await expect(app.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    expect(
      await page.evaluate(() => localStorage.getItem('graphgoblin.goblin.device.v1')),
    ).toBeNull();
    const devices = (await (
      await request.get(`${gatewayApp.url}/chat/devices`, { headers: gatewayApp.headers })
    ).json()) as { items: ChatDevice[] };
    expect(devices.items).toHaveLength(1);
    await request.post(`${gatewayApp.url}/chat/devices/${devices.items[0]!.id}/revoke`, {
      headers: gatewayApp.headers,
      data: {},
    });
    await app.getByRole('button', { name: 'Settings', exact: true }).click();
    await app.getByRole('button', { name: 'Check connection' }).click();
    await expect(
      app.getByRole('heading', { name: 'This device no longer has access' }),
    ).toBeVisible();
    for (const theme of ['dark', 'light']) {
      await app.evaluate((selected) => {
        document.documentElement.dataset['theme'] = selected;
      }, theme);
      for (const width of [360, 768, 1024, 1440, 512]) {
        await app.setViewportSize({ width, height: width === 512 ? 384 : 900 });
        expect(
          await app.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        ).toBe(true);
        await app.screenshot({
          path: testInfo.outputPath(`access-lost-${theme}-${width}.png`),
          fullPage: true,
        });
      }
    }
    expect(
      await app.evaluate(() => localStorage.getItem('graphgoblin.goblin.device.v1')),
    ).toBeNull();
    expect(
      await app.evaluate(() => sessionStorage.getItem('graphgoblin.goblin.chat.v1')),
    ).toBeNull();
  } finally {
    await installed.close();
  }
});

test('Goblin Settings opens this device’s owner Devices row in a separate tab and keeps the chat and draft', async ({
  page,
  context,
  request,
}, testInfo) => {
  const gatewayApp = await gateway(request);
  await control(request, '/harness/script', {
    instanceId: gatewayApp.instanceId,
    turns: [{ finalText: LONG_REPLY }],
  });
  const mutations: string[] = [];
  context.on('request', (sent) => {
    const path = new URL(sent.url()).pathname;
    if (path.startsWith('/chat/') && sent.method() !== 'GET')
      mutations.push(`${sent.method()} ${path}`);
  });
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(gatewayApp.pairing.url!);
  await page.getByRole('button', { name: 'Pair this browser instead', exact: true }).click();
  await page.getByLabel('Device name', { exact: true }).fill('Owner handoff device');
  await page.getByRole('button', { name: 'Pair this browser', exact: true }).click();
  const offer = page.getByRole('dialog', { name: 'Set up your microphone' });
  await expect(offer.getByRole('button', { name: 'Not now', exact: true })).toBeVisible();
  // The first-pairing offer keeps its own content; the handoff belongs to open Settings only.
  await expect(page.locator('a[href^="/app/"]')).toHaveCount(0);
  await offer.getByRole('button', { name: 'Not now', exact: true }).click();
  await expect(page.getByTestId('goblin-status')).toContainText('Connected');
  const devices = (await (
    await request.get(`${gatewayApp.url}/chat/devices`, { headers: gatewayApp.headers })
  ).json()) as { items: ChatDevice[] };
  expect(devices.items).toHaveLength(1);
  // Read only the device ID from the saved record, for the two identity comparisons.
  const readDeviceId = () =>
    page.evaluate(() => {
      const saved = localStorage.getItem('graphgoblin.goblin.device.v1');
      if (saved === null) return null;
      return (JSON.parse(saved) as { deviceId?: string }).deviceId ?? null;
    });
  const deviceId = await readDeviceId();
  expect(deviceId).toBe(devices.items[0]!.id);
  const destination = `/app/chat/devices#device-${encodeURIComponent(deviceId!)}`;
  const entryName = 'Find this device’s chat loop on the gateway';
  const draft = 'Unsent draft kept beside the owner handoff';
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  // A real long conversation first; the reading checks below rest in the middle of its reply.
  await waitForGoblinChatReadiness(page);
  await message.fill('Send the long layout reply');
  const sendMessage = page.getByRole('button', { name: 'Send message', exact: true });
  await expect(sendMessage).toHaveAttribute('aria-disabled', 'false');
  // Keyboard activation: once the successful Send leaves with its text, focus is in the message
  // box rather than on the page, so a repeated key press cannot act on another control.
  await sendMessage.press('Enter');
  await expect(page.locator('[data-chat-reply]')).toContainText(
    `Long reply paragraph ${LONG_REPLY_PARAGRAPHS}:`,
  );
  await expect(sendMessage).toHaveCount(0);
  await expect(message).toBeFocused();
  await message.fill(draft);
  await expect
    .poll(
      async () =>
        (await page.evaluate(() => sessionStorage.getItem('graphgoblin.goblin.chat.v1'))) ?? '',
    )
    .toContain(draft);
  const header = page.getByRole('banner');
  await expect(header.getByRole('button')).toHaveCount(1);
  await expect(header).not.toContainText(new URL(gatewayApp.url).host);
  await expect(page.locator('a[href^="/app/"]')).toHaveCount(0);
  const readings: object[] = [];
  for (const text of [100, 200]) {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await settleLayout(page);
    const geometry = await page.evaluate(() => {
      const banner = document.querySelector('header')!;
      const box = (element: Element) => {
        const { left, right, width, height } = element.getBoundingClientRect();
        return { left, right, width, height };
      };
      return {
        overflow: banner.scrollWidth - banner.clientWidth,
        children: [...banner.children].filter((child) => child.id !== 'goblin-heading').map(box),
        settings: box(document.getElementById('goblin-settings')!),
      };
    });
    expect(geometry.overflow).toBeLessThanOrEqual(1);
    for (const child of geometry.children) {
      expect(child.left).toBeGreaterThanOrEqual(-0.5);
      expect(child.right).toBeLessThanOrEqual(320.5);
    }
    expect(geometry.settings.width).toBeGreaterThanOrEqual(44);
    expect(geometry.settings.height).toBeGreaterThanOrEqual(44);
    await expect(page.getByTestId('goblin-status')).toContainText('Connected');
    await page.screenshot({ path: testInfo.outputPath(`owner-handoff-header-320-${text}.png`) });
    // The long conversation with its short draft keeps readable transcript lines mid-reply.
    readings.push(await expectReadingSpace(page, `320x640 ${text}% text`));
    await page.screenshot({ path: testInfo.outputPath(`owner-handoff-reading-320-${text}.png`) });
    // From the draft, Settings stays a few Shift+Tab presses back and comes fully into view.
    const settingsControl = page.getByRole('button', { name: 'Settings', exact: true });
    await message.focus();
    for (let presses = 0; presses < 10; presses++) {
      if (await settingsControl.evaluate((element) => element === document.activeElement)) break;
      await page.keyboard.press('Shift+Tab');
    }
    await expect(settingsControl).toBeFocused();
    await expect(settingsControl).toBeInViewport({ ratio: 1 });
    if (text === 200) {
      await page.getByRole('button', { name: 'Settings', exact: true }).click();
      const narrow = page
        .getByRole('dialog', { name: 'Settings', exact: true })
        .getByRole('link', { name: entryName, exact: true });
      await narrow.scrollIntoViewIfNeeded();
      const box = (await narrow.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(-0.5);
      expect(box.x + box.width).toBeLessThanOrEqual(320.5);
      expect(box.height).toBeGreaterThanOrEqual(44);
      await page.screenshot({ path: testInfo.outputPath('owner-handoff-settings-320-200.png') });
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeHidden();
    }
  }
  // Desktop keeps its sticky header, and the sidebar's measured offset keeps it just below.
  for (const text of [100, 200]) {
    await page.setViewportSize({ width: 1280, height: 860 });
    await page.evaluate((percent) => {
      document.documentElement.style.fontSize = `${percent}%`;
    }, text);
    await settleLayout(page);
    const reading = await expectReadingSpace(page, `1280x860 ${text}% text`);
    expect(
      Math.abs(reading.header.top),
      `${reading.label}: header stays at the top`,
    ).toBeLessThanOrEqual(1);
    expect(reading.sidebar, `${reading.label}: sidebar`).not.toBeNull();
    expect(
      Math.abs(reading.sidebar!.top - reading.header.bottom),
      `${reading.label}: sidebar sticks right below the header`,
    ).toBeLessThanOrEqual(1);
    readings.push(reading);
  }
  await testInfo.attach('reading-space-geometry', {
    contentType: 'application/json',
    body: JSON.stringify(readings, null, 2),
  });
  await page.evaluate(() => {
    document.documentElement.style.fontSize = '';
  });
  await page.setViewportSize({ width: 1280, height: 860 });
  const settingsButton = page.getByRole('button', { name: 'Settings', exact: true });
  await settingsButton.focus();
  await page.keyboard.press('Enter');
  const settings = page.getByRole('dialog', { name: 'Settings', exact: true });
  await expect(settings).toBeVisible();
  const identity = settings.getByRole('region', { name: 'This device', exact: true });
  await expect(identity.getByText('Owner handoff device', { exact: true })).toBeVisible();
  const entry = identity.getByRole('link', { name: entryName, exact: true });
  await expect(entry).toHaveAttribute('href', destination);
  await expect(entry).toHaveAttribute('target', '_blank');
  await expect(entry).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(entry).toHaveAccessibleDescription(/in a new tab, so this chat stays open/);
  await expect(page.locator('a[href^="/app/"]')).toHaveCount(1);
  const entryBox = (await entry.boundingBox())!;
  const microphoneBox = (await settings
    .getByRole('heading', { name: 'Microphone on this device', exact: true })
    .boundingBox())!;
  const gatewayBox = (await settings
    .getByRole('heading', { name: 'Gateway', exact: true })
    .boundingBox())!;
  expect(entryBox.y).toBeLessThan(microphoneBox.y);
  expect(microphoneBox.y).toBeLessThan(gatewayBox.y);
  for (let presses = 0; presses < 10; presses++) {
    if (await entry.evaluate((element) => element === document.activeElement)) break;
    await page.keyboard.press('Tab');
  }
  await expect(entry).toBeFocused();
  await page.screenshot({ path: testInfo.outputPath('owner-handoff-settings-1280.png') });
  const sent = mutations.length;
  const gatewayOrigin = new URL(gatewayApp.url).origin;
  // Both waits are registered on the context before Enter, so the new tab's document navigation
  // is observed from its first request.
  const [owner, navigation] = await Promise.all([
    context.waitForEvent('page'),
    context.waitForEvent('request', {
      predicate: (candidate) => {
        const url = new URL(candidate.url());
        return (
          url.origin === gatewayOrigin &&
          url.pathname === '/app/chat/devices' &&
          candidate.isNavigationRequest() &&
          candidate.resourceType() === 'document'
        );
      },
    }),
    page.keyboard.press('Enter'),
  ]);
  try {
    // The observed request is the top-level document of the tab the link opened.
    expect(navigation.frame() === owner.mainFrame()).toBe(true);
    const requested = new URL(navigation.url());
    expect({ pathname: requested.pathname, search: requested.search }).toEqual({
      pathname: '/app/chat/devices',
      search: '',
    });
    // Presence only, so a failure never prints the header's value.
    const sentAuthorization = (await navigation.headerValue('authorization')) !== null;
    expect(sentAuthorization).toBe(false);
    const navigationResponse = await navigation.response();
    expect(navigationResponse).not.toBeNull();
    expect(navigationResponse!.ok()).toBe(true);
    await expect(owner).toHaveURL(`${gatewayApp.url}${destination}`);
    expect(
      await owner.evaluate(() => ({
        opener: window.opener === null,
        referrer: document.referrer,
        draft: sessionStorage.getItem('graphgoblin.goblin.chat.v1'),
      })),
    ).toEqual({ opener: true, referrer: '', draft: null });
    // Shared origin storage holds the device credential, and the owner app still asks for a key.
    await expect(
      owner.getByRole('heading', { name: 'API key required', exact: true }),
    ).toBeVisible();
  } finally {
    await owner.close();
  }
  await page.bringToFront();
  expect(new URL(page.url()).pathname).toBe('/goblin/');
  await expect(settings).toBeVisible();
  await expect(entry).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(settings).toBeHidden();
  await expect(settingsButton).toBeFocused();
  await expect(message).toHaveValue(draft);
  expect(await page.evaluate(() => sessionStorage.getItem('graphgoblin.goblin.chat.v1'))).toContain(
    draft,
  );
  expect(await readDeviceId()).toBe(deviceId);
  await expect(page.locator('a[href^="/app/"]')).toHaveCount(0);
  expect(mutations).toHaveLength(sent);
  expect(mutations.filter((value) => value.endsWith('/pairings/claim'))).toHaveLength(1);
});

/** Wait for target progress and a quiet interval before input or geometry comparisons. */
async function observeNavigationScroll(page: Page) {
  return page.evaluateHandle(() => {
    let required: { target: 'page' | 'list'; element: Element; start: number } | undefined;
    let previous: string | undefined;
    let quietSince = performance.now();
    const quietInterval = 500;
    const scroller = (target: 'page' | 'list') =>
      target === 'page'
        ? document.scrollingElement
        : document.querySelector('section[aria-label="Goblin chat"] nav')?.parentElement;
    const markActivity = () => {
      quietSince = performance.now();
    };
    const onScroll = (event: Event) => {
      if (
        event.target === document ||
        event.target === scroller('page') ||
        event.target === scroller('list')
      ) {
        markActivity();
      }
    };
    // Most Tabs only change focus within the visible list; a key alone is not motion.
    // Scroll activity and geometry changes still restart the full quiet interval.
    document.addEventListener('scroll', onScroll, true);
    document.addEventListener('wheel', markActivity, { capture: true, passive: true });
    window.addEventListener('resize', markActivity);

    const geometry = () => {
      const chat = document.querySelector('section[aria-label="Goblin chat"]')!;
      const navigation = chat.querySelector('nav[aria-label="Conversations"]');
      const elements = [
        document.scrollingElement!,
        document.querySelector('header')!,
        document.querySelector('[aria-label="Goblin notices"]')!,
        chat,
        ...chat.querySelectorAll('aside, dialog[open], [data-chat-reply], form'),
      ];
      if (navigation) elements.push(navigation, navigation.parentElement!);
      return JSON.stringify({
        viewport: [window.innerWidth, window.innerHeight],
        elements: elements.map((element) => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return [
            x,
            y,
            width,
            height,
            element.scrollTop,
            element.scrollHeight,
            element.clientHeight,
          ];
        }),
      });
    };

    return {
      expectScroll(target: 'page' | 'list') {
        const element = scroller(target);
        if (!element) throw new Error(`Missing ${target} scroll target`);
        if (required) throw new Error('Previous navigation scroll has not settled');
        required = { target, element, start: element.scrollTop };
        markActivity();
      },
      async settle() {
        await document.fonts.ready;
        const deadline = performance.now() + 5000;
        let unchangedFrames = 0;
        while (performance.now() < deadline) {
          await new Promise<void>((done) => requestAnimationFrame(() => done()));
          if (required && required.element !== scroller(required.target)) {
            throw new Error(`The ${required.target} scroll target changed before settling`);
          }
          const current = geometry();
          if (current !== previous) {
            previous = current;
            markActivity();
            unchangedFrames = 0;
          } else unchangedFrames++;
          // Revalidate quiet geometry across two fresh frames even when a key did not move it.
          // Actual motion still needs target progress and the full quiet interval.
          const progressed = !required || required.element.scrollTop !== required.start;
          if (
            progressed &&
            unchangedFrames >= 2 &&
            performance.now() - quietSince >= quietInterval
          ) {
            required = undefined;
            return;
          }
        }
        const progress = required
          ? `${required.target} offset ${required.start} -> ${required.element.scrollTop}`
          : 'no requested scroll';
        throw new Error(
          `Navigation did not settle: ${progress}; ${Math.round(performance.now() - quietSince)} ms quiet`,
        );
      },
      dispose() {
        document.removeEventListener('scroll', onScroll, true);
        document.removeEventListener('wheel', markActivity, true);
        window.removeEventListener('resize', markActivity);
      },
    };
  });
}

/** Sample the immediate geometry too, so an observer-delivery transition survives in the trace. */
async function navigationGeometry(page: Page) {
  return page.evaluate(async () => {
    const read = () => {
      const box = (element: Element) => {
        const { top, bottom, height } = element.getBoundingClientRect();
        return { top, bottom, height };
      };
      const chat = document.querySelector('section[aria-label="Goblin chat"]')!;
      const navigation = chat.querySelector(
        'aside nav[aria-label="Conversations"], dialog[open] nav[aria-label="Conversations"]',
      );
      const panel = navigation?.closest('dialog, aside');
      return {
        panel: panel ? box(panel) : null,
        header: box(document.querySelector('header')!),
        notices: box(document.querySelector('[aria-label="Goblin notices"]')!),
        viewportHeight: window.innerHeight,
        scrollTop: window.scrollY,
        listScroll: navigation?.parentElement?.scrollTop ?? null,
        reply: box(chat.querySelector('[data-chat-reply]')!),
      };
    };
    const samples = [read()];
    for (let frame = 0; frame < 3; frame++) {
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
      samples.push(read());
    }
    return samples;
  });
}

test.describe('Goblin navigation follows notices', () => {
  // Only these layout fixtures intercept reads; preserve the original worker/cache suite above.
  test.use({ serviceWorkers: 'block' });

  for (const width of [1280, 360]) {
    for (const rootText of [100, 200]) {
      test(`chats survive notice recovery at ${width}px and ${rootText}% text`, async ({
        page,
        context,
        request,
      }, testInfo) => {
        const gatewayApp = await gateway(request);
        const createdAt = '2026-11-07T10:00:00.000Z';
        const id = (index: number) => `01J802NAV${String(index).padStart(17, '0')}`;
        const chats = Array.from({ length: 32 }, (_, index) =>
          ChatConversationSchema.parse({
            id: id(index),
            title: `Navigation chat ${index + 1}`,
            createdAt,
            updatedAt: createdAt,
            lastTurn: 1,
          }),
        );
        const selectedChat = chats[chats.length - 1]!;
        const turn = ChatTurnSchema.parse({
          id: id(100),
          conversationId: selectedChat.id,
          requestId: '00000000-0000-4000-8000-000000000802',
          runId: id(101),
          createdAt,
          turn: 1,
          input: { kind: 'text', text: 'Read the long reply' },
          runStatus: 'succeeded',
          response: { protocol: 'graphgoblin.chat.v1', reply: LONG_REPLY },
        });
        // Pairing, session and connectivity are real; only history reads are deterministic.
        await page.route(
          (url) => url.pathname.startsWith('/chat/conversations'),
          async (route) => {
            const path = new URL(route.request().url()).pathname;
            const json =
              route.request().method() !== 'GET'
                ? undefined
                : path === '/chat/conversations'
                  ? { items: chats }
                  : path === `/chat/conversations/${selectedChat.id}/turns`
                    ? { items: [turn] }
                    : undefined;
            if (json === undefined) await route.continue();
            else await route.fulfill({ json });
          },
        );
        const draft = 'Keep this navigation draft';
        await page.addInitScript(
          (saved) => sessionStorage.setItem('graphgoblin.goblin.chat.v1', JSON.stringify(saved)),
          { conversationId: selectedChat.id, draft },
        );
        await page.setViewportSize({ width, height: 800 });
        await page.goto(gatewayApp.pairing.url!);
        await page.getByRole('button', { name: 'Pair this browser instead', exact: true }).click();
        await page.getByLabel('Device name', { exact: true }).fill('Navigation fixture');
        await page.getByRole('button', { name: 'Pair this browser', exact: true }).click();
        await page
          .getByRole('dialog', { name: 'Set up your microphone', exact: true })
          .getByRole('button', { name: 'Not now', exact: true })
          .click();
        // A restored device has an empty, already-mounted notice wrapper.
        await page.reload();
        await expect(page.getByTestId('goblin-status')).toContainText('Connected');
        await page.evaluate((percent) => {
          document.documentElement.style.fontSize = `${percent}%`;
        }, rootText);
        const chat = page.locator('section[aria-label="Goblin chat"]');
        const notices = page.locator('[aria-label="Goblin notices"]');
        const message = chat.locator('textarea');
        await expect(chat.locator('[data-chat-reply]')).toContainText(
          `Long reply paragraph ${LONG_REPLY_PARAGRAPHS}:`,
        );
        await expect(notices).toBeEmpty();
        await settleLayout(page);
        if (width === 1280) {
          await expect
            .poll(() =>
              chat
                .locator(':scope > div')
                .evaluate((layout) => layout.style.getPropertyValue('--goblin-navigation-start')),
            )
            .not.toBe('');
        }
        const scrolling = await observeNavigationScroll(page);
        const settleNavigation = () => scrolling.evaluate((monitor) => monitor.settle());
        await settleNavigation();
        // Enter through a surviving control, then reach the final chat only with real keys.
        const entry = chat.getByRole('button', {
          name: width === 1280 ? 'Hide chats' : 'Open chats',
          exact: true,
        });
        await entry.focus();
        await settleNavigation();
        if (width === 360) await entry.press('Enter');
        await settleNavigation();
        const nav = chat.getByRole('navigation', { name: 'Conversations', exact: true });
        const choices = nav.getByRole('list', { name: 'Recent chats' }).getByRole('button');
        await expect(choices).toHaveCount(chats.length);
        const selected = choices.last();
        await expect(selected).toHaveAttribute('aria-current', 'page');
        await page.keyboard.press('Tab');
        await settleNavigation();
        await page.keyboard.press('Tab');
        await settleNavigation();
        const beforeKeyScroll = await nav.evaluate((element) => element.parentElement!.scrollTop);
        await scrolling.evaluate((monitor) => monitor.expectScroll('list'));
        await page.keyboard.press('PageDown');
        await settleNavigation();
        await expect
          .poll(() => nav.evaluate((element) => element.parentElement!.scrollTop))
          .toBeGreaterThan(beforeKeyScroll);
        const reachSelected = async () => {
          for (let presses = 0; presses < chats.length + 3; presses++) {
            await settleNavigation();
            if (await selected.evaluate((element) => element === document.activeElement)) break;
            await page.keyboard.press('Tab');
          }
          await settleNavigation();
          await expect(selected).toBeFocused();
          expect(
            await selected.evaluate((element) => {
              const bounds = element.getBoundingClientRect();
              const scroller = element.closest('nav')!.parentElement!.getBoundingClientRect();
              const x = bounds.left + bounds.width / 2;
              const y = bounds.top + bounds.height / 2;
              return (
                bounds.top >= scroller.top - 1 &&
                bounds.bottom <= Math.min(scroller.bottom, window.innerHeight) + 1 &&
                element.contains(document.elementFromPoint(x, y))
              );
            }),
          ).toBe(true);
        };
        await reachSelected();
        const chatRetained = async () => {
          await settleNavigation();
          await expect(message).toHaveValue(draft);
          await expect(chat.locator('[data-goblin-conversation-title]')).toHaveText(
            selectedChat.title!,
          );
        };
        const keepNavigation = async () => {
          // A middle row's offset cannot be clamped by an expanding list viewport.
          for (let presses = 0; presses < 12; presses++) {
            await settleNavigation();
            await page.keyboard.press('Shift+Tab');
          }
          await settleNavigation();
          const keptFocus = await page.locator(':focus').elementHandle();
          const keptNav = await nav.elementHandle();
          const keptSelection = await selected.elementHandle();
          const listScroll = await nav.evaluate((element) => element.parentElement!.scrollTop);
          expect(listScroll).toBeGreaterThan(0);
          return async () => {
            await settleNavigation();
            expect(await keptFocus.evaluate((element) => element === document.activeElement)).toBe(
              true,
            );
            expect(await keptNav.evaluate((element) => element.isConnected)).toBe(true);
            expect(await keptSelection.evaluate((element) => element.isConnected)).toBe(true);
            await expect(selected).toHaveAttribute('aria-current', 'page');
            expect(await nav.evaluate((element) => element.parentElement!.scrollTop)).toBe(
              listScroll,
            );
            await chatRetained();
          };
        };
        let retained = await keepNavigation();
        const notice = notices.locator('[data-notice][aria-label="Device connection"]');
        const closeDrawer = async () => {
          await settleNavigation();
          await page.keyboard.press('Escape');
          await settleNavigation();
          await expect(chat.getByRole('dialog', { name: 'Chats' })).toHaveCount(0);
          await expect(nav).toHaveCount(0);
          await expect(entry).toBeFocused();
          await expect(entry).toHaveAttribute('aria-expanded', 'false');
          await chatRetained();
        };
        const openDrawer = async () => {
          // Wheel scrolling leaves the opener focused, even when it is offscreen.
          await settleNavigation();
          await expect(entry).toBeFocused();
          await page.keyboard.press('Enter');
          await settleNavigation();
          const drawer = chat.getByRole('dialog', { name: 'Chats' });
          await expect(drawer).toHaveAttribute('aria-modal', 'true');
          await expect(drawer.getByRole('heading', { name: 'Chats', exact: true })).toBeFocused();
          await expect(entry).toHaveAttribute('aria-expanded', 'true');
          await expect(notice).toHaveCount(0);
          await expect(choices).toHaveCount(chats.length);
          await expect(selected).toHaveAttribute('aria-current', 'page');
          await page.keyboard.press('Tab');
          await settleNavigation();
          await page.keyboard.press('Tab');
          await settleNavigation();
          const beforeKeyScroll = await nav.evaluate((element) => element.parentElement!.scrollTop);
          await scrolling.evaluate((monitor) => monitor.expectScroll('list'));
          await page.keyboard.press('PageDown');
          await settleNavigation();
          await expect
            .poll(() => nav.evaluate((element) => element.parentElement!.scrollTop))
            .toBeGreaterThan(beforeKeyScroll);
          await reachSelected();
          retained = await keepNavigation();
        };
        const measurements: {
          phase: string;
          samples: Awaited<ReturnType<typeof navigationGeometry>>;
        }[] = [];
        const measure = async (phase: string, navigationOpen = true) => {
          await settleNavigation();
          const samples = await navigationGeometry(page);
          measurements.push({ phase, samples });
          const last = samples[samples.length - 1]!;
          if (navigationOpen) {
            if (!last.panel) throw new Error(`Missing open Chats panel during ${phase}`);
            expect(Math.abs(last.panel.bottom - last.viewportHeight), phase).toBeLessThanOrEqual(1);
            if (width === 360) expect(Math.abs(last.panel.top), phase).toBeLessThanOrEqual(1);
            else expect(last.panel.top, phase).toBeGreaterThanOrEqual(last.header.bottom - 1);
            await retained();
          } else {
            expect(width).toBe(360);
            expect(last.panel, phase).toBeNull();
            expect(last.listScroll, phase).toBeNull();
            await expect(nav).toHaveCount(0);
            await expect(entry).toBeFocused();
            await expect(entry).toHaveAttribute('aria-expanded', 'false');
            await chatRetained();
          }
          return last;
        };
        // Root text changes the sticky composer; hit-test a wheel target in the page column.
        const moveToPageContent = async () => {
          await settleNavigation();
          const point = await chat.evaluate((section) => {
            const bounds = section.querySelector('[data-chat-reply]')!.getBoundingClientRect();
            const header = document.querySelector('header')!.getBoundingClientRect();
            const composer = section.querySelector('form')!.getBoundingClientRect();
            const top = Math.max(1, header.bottom, section.getBoundingClientRect().top);
            const bottom = Math.min(window.innerHeight - 1, composer.top);
            const x = Math.max(1, Math.min(window.innerWidth - 1, bounds.left + bounds.width / 2));
            if (bottom > top) {
              for (const fraction of [0.5, 0.25, 0.75]) {
                const y = top + (bottom - top) * fraction;
                const hit = document.elementFromPoint(x, y);
                if (
                  hit &&
                  section.contains(hit) &&
                  !hit.closest('aside, nav, dialog, form, textarea')
                ) {
                  return { x, y };
                }
              }
            }
            throw new Error('No page-content wheel target outside the chat list and composer');
          });
          await page.mouse.move(point.x, point.y);
          await settleNavigation();
        };
        try {
          await measure('empty mounted notice wrapper');
          if (width === 360) await closeDrawer();
          await settleNavigation();
          await context.setOffline(true);
          await expect(page.getByTestId('goblin-status')).toContainText('Offline');
          await expect(notice).toContainText('You’re offline.');
          await expect(notice).toBeVisible();
          await measure('late notice content', width === 1280);
          await notice.evaluate((element) => {
            element.style.minHeight = '12rem';
          });
          const tall = await measure('notice height grows', width === 1280);
          await notice.evaluate((element) => {
            element.style.minHeight = '';
          });
          const short = await measure('notice height shrinks', width === 1280);
          expect(tall.notices.height).toBeGreaterThan(short.notices.height);
          if (width === 360) {
            await openDrawer();
            await measure('notice suppressed behind Chats modal');
            await closeDrawer();
            await expect(notice).toContainText('You’re offline.');
            await expect(notice).toBeVisible();
            await measure('notice restored after Escape', false);
          }

          // Scroll through page content with the narrow modal closed, starting at the top.
          await settleNavigation();
          await page.mouse.move(width === 1280 ? 960 : 190, 315);
          await moveToPageContent();
          // Do not inject an upward wheel at the top: it can leave elastic motion behind.
          if (await page.evaluate(() => window.scrollY > 0)) {
            await scrolling.evaluate((monitor) => {
              if (window.scrollY > 0) monitor.expectScroll('page');
            });
            await page.mouse.wheel(0, -90000);
          }
          await settleNavigation();
          await settleLayout(page);
          await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
          await expect
            .poll(() =>
              page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight),
            )
            .toBeGreaterThanOrEqual(620);
          expect(
            await page.evaluate(
              () => document.scrollingElement!.scrollHeight - window.innerHeight - window.scrollY,
            ),
          ).toBeGreaterThan(620);
          await moveToPageContent();
          const wheelStart = await page.evaluate(() => ({
            top: window.scrollY,
            remaining:
              document.scrollingElement!.scrollHeight - window.innerHeight - window.scrollY,
          }));
          expect(wheelStart.top).toBe(0);
          expect(wheelStart.remaining).toBeGreaterThan(620);
          await scrolling.evaluate((monitor) => monitor.expectScroll('page'));
          await page.mouse.wheel(0, 620);
          await settleNavigation();
          await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(620);
          await settleLayout(page);
          expect(await page.evaluate((start) => window.scrollY - start, wheelStart.top)).toBe(620);
          const away = await measure('notice scrolls away', width === 1280);
          expect(away.scrollTop).toBeGreaterThan(0);
          if (width === 360) expect(away.notices.bottom).toBeLessThanOrEqual(0);
          else expect(away.notices.bottom).toBeLessThanOrEqual(away.header.bottom);
          await chat.evaluate((section) => {
            const reply = section.querySelector('[data-chat-reply]')!;
            const bounds = reply.getBoundingClientRect();
            const header = document.querySelector('header')!.getBoundingClientRect();
            const composer = section.querySelector('form')!.getBoundingClientRect();
            const top = Math.max(0, bounds.top, header.bottom);
            const bottom = Math.min(window.innerHeight, bounds.bottom, composer.top);
            const x = Math.max(1, Math.min(window.innerWidth - 1, bounds.left + bounds.width / 2));
            const y = (top + bottom) / 2;
            if (bottom <= top || !reply.contains(document.elementFromPoint(x, y))) {
              throw new Error('The long reply must be exposed after window wheel scrolling');
            }
          });

          let beforeReconnect = away;
          if (width === 360) {
            await openDrawer();
            beforeReconnect = await measure('scrolled offline drawer before reconnect');
          }
          await settleNavigation();
          const reconnected = page.waitForResponse(
            (response) =>
              response.request().method() === 'GET' &&
              new URL(response.url()).pathname === '/chat/session' &&
              response.status() === 200,
          );
          await context.setOffline(false);
          const session = await reconnected;
          expect(await session.finished()).toBeNull();
          await expect(page.getByTestId('goblin-status')).toContainText('Connected');
          await expect(notice).toHaveCount(0);
          await settleLayout(page);
          const recovered = await measure('notice disappears after reconnect');
          expect(Math.abs(recovered.reply.top - beforeReconnect.reply.top)).toBeLessThanOrEqual(1);
          // Recheck real keyboard reach after all notice and connectivity transitions.
          await settleNavigation();
          const beforeRecoveryKeyScroll = await nav.evaluate(
            (element) => element.parentElement!.scrollTop,
          );
          await scrolling.evaluate((monitor) => monitor.expectScroll('list'));
          await page.keyboard.press('PageDown');
          await settleNavigation();
          await expect
            .poll(() => nav.evaluate((element) => element.parentElement!.scrollTop))
            .toBeGreaterThan(beforeRecoveryKeyScroll);
          await reachSelected();
          if (width === 360) await closeDrawer();
        } finally {
          await scrolling.evaluate((monitor) => monitor.dispose());
          await scrolling.dispose();
          await context.setOffline(false);
          await testInfo.attach('navigation-notice-geometry', {
            contentType: 'application/json',
            body: JSON.stringify(measurements, null, 2),
          });
        }
      });
    }
  }
});
