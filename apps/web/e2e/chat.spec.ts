import type { ChatConversation, ChatSession, ChatTurn } from '@graphgoblin/contracts';
import { control, expect, test } from './fixtures.js';

test('owner Chat recovers a lost native-turn acknowledgement by read only, and system loops stay editable', async ({
  page,
  request,
}, testInfo) => {
  const instance = await control(request, '/apps', {
    requireApiKey: true,
  });
  const url = String(instance['url']);
  const token = String(instance['token']);
  const headers = { authorization: `Bearer ${token}` };
  await control(request, '/harness/script', {
    instanceId: String(instance['instanceId']),
    turns: [
      {
        finalText: 'Owner native reply with exact result <strong>plain text</strong>.',
      },
    ],
  });
  await page.addInitScript((key) => localStorage.setItem('graphgoblin-api-key', key), token);
  let posts = 0;
  let recoveryReads = 0;
  let loseAcknowledgement = true;
  await page.route('**/chat/conversations/*/turns', async (route) => {
    if (route.request().method() === 'POST') {
      posts++;
      if (loseAcknowledgement) {
        loseAcknowledgement = false;
        const response = await route.fetch();
        expect(response.status()).toBe(202);
        await route.abort('failed');
        return;
      }
    }
    await route.continue();
  });
  await page.route('**/chat/conversations/*/requests/*', async (route) => {
    expect(route.request().method()).toBe('GET');
    recoveryReads++;
    await route.continue();
  });
  await page.goto(`${url}/app/`);
  await expect(page).toHaveURL(`${url}/app/chat`);
  const nav = page.getByRole('navigation', { name: 'Main' });
  await expect(nav.getByRole('link')).toHaveText([
    'Chat',
    'Loops',
    'Runs',
    'Events',
    'System Health',
    'Settings',
  ]);
  // Send is gated until this document's PWA update guard holds its shared Web Lock lease
  // (registerPwa starts startChatUpdateGuard). Wait for that native lease, then send once.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const name = `graphgoblin-chat-update-v1:${new URL('/app/', window.location.origin).href}`;
        const { held = [] } = await navigator.locks.query();
        return held.some((lock) => lock.name === name && lock.mode === 'shared');
      }),
    )
    .toBe(true);
  await page
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('Remember one native request.');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByRole('button', { name: 'Check status', exact: true })).toBeVisible();
  expect(posts).toBe(1);
  page.once('dialog', (dialog) => {
    expect(dialog.type()).toBe('beforeunload');
    void dialog.accept();
  });
  await page.reload();
  await expect(page.locator('[data-chat-reply]')).toHaveText(
    /Owner native reply with exact result <strong>plain text<\/strong>\./,
  );
  expect(posts).toBe(1);
  expect(recoveryReads).toBeGreaterThan(0);
  await expect(page.locator('[data-chat-reply] strong')).toHaveCount(0);
  const conversations = (await (
    await request.get(`${url}/chat/conversations`, { headers })
  ).json()) as { items: ChatConversation[] };
  const turns = (await (
    await request.get(`${url}/chat/conversations/${conversations.items[0]!.id}/turns`, { headers })
  ).json()) as { items: ChatTurn[] };
  expect(turns.items).toHaveLength(1);
  expect(turns.items[0]).toMatchObject({
    runStatus: 'succeeded',
    response: { reply: 'Owner native reply with exact result <strong>plain text</strong>.' },
  });
  const run = await request.get(`${url}/runs/${turns.items[0]!.runId}`, { headers });
  expect(await run.json()).toMatchObject({ status: 'succeeded' });
  const session = (await (
    await request.get(`${url}/chat/session`, { headers })
  ).json()) as ChatSession;
  await page.getByRole('link', { name: 'Loops', exact: true }).click();
  // Cards are semantic sections labelled by their headings.
  const systemCard = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'System loops', exact: true }) });
  await expect(systemCard.getByRole('link', { name: /^Gateway chat$/i })).toBeVisible();
  await expect(systemCard.getByRole('button', { name: /Delete/ })).toHaveCount(0);
  await expect(
    page.getByText('You have no loops of your own yet. System loops are listed below.'),
  ).toBeVisible();
  await systemCard.getByRole('link', { name: /^Edit Gateway chat$/i }).click();
  await expect(page.getByText('System', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open Chat', exact: true })).toHaveCount(2);
  await expect(page.getByRole('link', { name: 'Open Chat', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: 'Open in Runs', exact: true })).toHaveCount(0);
  expect(session.systemLoopId).toBeTruthy();
  await nav.getByRole('link', { name: 'Settings', exact: true }).click();
  await page.setViewportSize({ width: 360, height: 900 });
  const voiceWrites: string[] = [];
  page.on('request', (sent) => {
    if (new URL(sent.url()).pathname.startsWith('/chat/voice/') && sent.method() !== 'GET')
      voiceWrites.push(`${sent.method()} ${new URL(sent.url()).pathname}`);
  });
  await page.getByRole('button', { name: 'Set up voice', exact: true }).click();
  const setup = page.getByRole('dialog', { name: 'Set up voice', exact: true });
  await expect(setup.getByText('1. Choose a route', { exact: true })).toBeVisible();
  await expect(setup.getByRole('radio', { name: /On this gateway/ })).toBeVisible();
  await setup.getByRole('radio', { name: /Cloud provider/ }).check();
  await setup.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(setup.getByLabel('OpenAI API key', { exact: true })).toHaveValue('');
  await expect(setup.getByRole('button', { name: 'Save and test', exact: true })).toBeDisabled();
  await expect(setup.getByText(/OpenAI receives each audio clip/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: testInfo.outputPath('owner-voice-setup-360.png'), fullPage: true });
  await setup.getByRole('button', { name: 'Close', exact: true }).click();
  expect(voiceWrites).toEqual([]);
  // The disposable API uses its FakeClock; align the browser for the real expiry display.
  await page.clock.setFixedTime(new Date(turns.items[0]!.createdAt));
  for (const theme of ['dark', 'light']) {
    await page.evaluate((value) => {
      document.documentElement.dataset['theme'] = value;
      localStorage.setItem('graphgoblin-theme', value);
    }, theme);
    for (const width of [360, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`${url}/app/chat`);
      await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
      ).toBe(true);
      await page.screenshot({
        path: testInfo.outputPath(`owner-chat-${theme}-${width}.png`),
        fullPage: true,
      });
    }
    await page.setViewportSize({ width: 360, height: 900 });
    await page.goto(`${url}/app/chat/devices`);
    await page.getByRole('button', { name: 'Pair a device', exact: true }).first().click();
    const pairing = page.getByRole('dialog', { name: 'Pair a device' });
    await expect(pairing.getByRole('heading', { name: 'This computer only' })).toBeVisible();
    await pairing.getByRole('button', { name: 'Generate pairing link', exact: true }).click();
    // The loopback warning is a shared notice; the shared announcer holds a hidden copy.
    await expect(
      pairing
        .getByRole('group', { name: 'This computer only', exact: true })
        .getByText(/For a phone, set up a reachable HTTPS gateway address first\./),
    ).toBeVisible();
    await expect(pairing.getByLabel('Pairing code', { exact: true })).toHaveText(/^[\w-]{43}$/);
    const pairingLink = await pairing
      .getByRole('link', { name: 'Open Goblin on this computer', exact: true })
      .getAttribute('href');
    expect(new URL(pairingLink!).origin).toBe(url);
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`owner-pairing-${theme}-360.png`),
      fullPage: true,
    });
    await pairing.getByRole('button', { name: 'Done', exact: true }).click();
  }
});

test('empty owner Chat fits its real offline banner and keeps the composer in view after resize', async ({
  page,
  context,
  request,
}, testInfo) => {
  const instance = await control(request, '/apps', { requireApiKey: true });
  const url = String(instance['url']);
  const token = String(instance['token']);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.addInitScript((key) => localStorage.setItem('graphgoblin-api-key', key), token);
  let mutations = 0;
  page.on('request', (sent) => {
    if (new URL(sent.url()).pathname.startsWith('/chat/') && sent.method() !== 'GET') mutations++;
  });
  const sessionLoaded = page.waitForResponse(
    (received) => new URL(received.url()).pathname === '/chat/session' && received.status() === 200,
  );
  await page.goto(`${url}/app/chat`);
  await sessionLoaded;
  const chat = page.getByRole('region', { name: 'Chat', exact: true });
  const measurements = [];
  const measure = async (phase: string, offline: boolean) => {
    await expect(chat.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
    await expect(chat.getByRole('textbox', { name: 'Message', exact: true })).toHaveValue('');
    await expect(chat.locator('[data-chat-reply]')).toHaveCount(0);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise<void>((done) =>
        requestAnimationFrame(() => requestAnimationFrame(() => done())),
      );
    });
    const geometry = await chat.evaluate((section) => {
      const box = (element: Element) => {
        const { top, bottom, height } = element.getBoundingClientRect();
        return { top, bottom, height };
      };
      // The shell's connection notice is the shared Notice group named by its title. The
      // shared announcer's hidden copy is not the banner and is never measured.
      const notices = [...document.querySelectorAll('[role="group"][data-notice]')];
      const banner = notices.find((element) => {
        const title = document.getElementById(element.getAttribute('aria-labelledby') ?? '');
        return title?.textContent === 'You are offline';
      });
      return {
        scrollTop: document.scrollingElement!.scrollTop,
        excess: document.scrollingElement!.scrollHeight - window.innerHeight,
        viewport: { width: window.innerWidth, height: window.innerHeight },
        header: box(document.querySelector('header')!),
        section: box(section),
        composer: box(section.querySelector('form')!),
        offlineBanner: banner ? box(banner) : null,
      };
    });
    expect(geometry.scrollTop).toBe(0);
    expect(geometry.excess).toBeLessThanOrEqual(1);
    expect(geometry.composer.top).toBeGreaterThanOrEqual(0);
    expect(geometry.composer.bottom).toBeLessThanOrEqual(geometry.viewport.height + 1);
    if (offline) {
      expect(geometry.offlineBanner).not.toBeNull();
      expect(geometry.offlineBanner!.top).toBeGreaterThanOrEqual(geometry.header.bottom);
    } else expect(geometry.offlineBanner).toBeNull();
    return { phase, ...geometry };
  };
  try {
    // The phone case leaves room for the natural wrapping of the offline explanation.
    // Shorter viewports must remain scrollable when their real content needs that space.
    for (const viewport of [
      { width: 1280, height: 860 },
      { width: 360, height: 960 },
    ]) {
      await page.setViewportSize(viewport);
      measurements.push(await measure('online after resize', false));
      await context.setOffline(true);
      await expect(page.getByText('You are offline', { exact: true })).toBeVisible();
      measurements.push(await measure('real browser offline banner', true));
      await context.setOffline(false);
      await expect(page.getByText('You are offline', { exact: true })).toBeHidden();
      await expect(
        page.getByText('Cannot reach the GraphGoblin API', { exact: true }),
      ).toBeHidden();
      measurements.push(await measure('banner removed after reconnect', false));
    }
    expect(mutations).toBe(0);
    await testInfo.attach('empty-owner-chat-geometry', {
      contentType: 'application/json',
      body: JSON.stringify(measurements, null, 2),
    });
  } finally {
    await context.setOffline(false);
  }
});
