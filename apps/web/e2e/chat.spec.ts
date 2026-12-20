import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import type { BrowserContext, Page, Route } from '@playwright/test';
import type {
  ChatConversation,
  ChatPendingInput,
  ChatQueue,
  ChatRemovedInput,
  ChatRequest,
  ChatSendRequest,
  ChatSession,
  ChatTurn,
} from '@graphgoblin/contracts';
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
  await expect(nav.getByRole('link')).toHaveText(['Chat', 'Loops', 'Runs', 'Events', 'Settings']);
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

const ACTIVE_RUN = ['queued', 'running', 'waiting', 'paused'];

/**
 * A deterministic gateway for one conversation's admission (#707). The served app, its real
 * session, credentials and update guard stay real; only conversation reads and queue actions are
 * answered here, so a long-running request and the messages waiting behind it have exact timing.
 * Like the gateway, it admits nothing while a request runs or a hold stands, and only the hold
 * token that stands now releases it.
 */
function queueGateway() {
  const ulid = (serial: number) => `01JQ${String(serial).padStart(22, '0')}`;
  const conversationId = ulid(1);
  const startedAt = new Date(Date.now() - 60_000).toISOString();
  let serial = 1;
  let position = 0;
  let items: ChatPendingInput[] = [];
  let hold: ChatQueue['hold'];
  const turns: ChatTurn[] = [];
  const removed = new Map<string, ChatRemovedInput>();
  const gates = new Map<'removal' | 'continue', Promise<void>>();
  const log = {
    posts: [] as string[],
    removals: [] as string[],
    continues: [] as string[],
    cancels: [] as string[],
    unexpected: [] as string[],
  };
  const active = () => turns.find((turn) => ACTIVE_RUN.includes(turn.runStatus));
  const admit = (input: ChatTurn['input'], requestId: string, at = new Date().toISOString()) => {
    const admitted: ChatTurn = {
      id: ulid(++serial),
      conversationId,
      requestId,
      turn: turns.length + 1,
      runId: ulid(++serial),
      createdAt: at,
      input,
      runStatus: 'running',
    };
    turns.push(admitted);
    return admitted;
  };
  admit({ kind: 'text', text: 'First long request' }, randomUUID(), startedAt);
  /** Normal dispatch: the head waits until nothing runs and no hold stands. */
  const dispatch = () => {
    const [next, ...rest] = items;
    if (!next || hold || active()) return;
    items = rest;
    admit(next.input, next.requestId, next.createdAt);
  };
  const queue = (): ChatQueue => ({ items, ...(hold ? { hold } : {}) });
  const find = (requestId: string): ChatRequest | undefined =>
    turns.find((turn) => turn.requestId === requestId) ??
    items.find((item) => item.requestId === requestId) ??
    removed.get(requestId);
  const reply = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });
  const missing = (route: Route) =>
    reply(route, 404, { code: 'NOT_FOUND', detail: 'Unknown request.' });
  const send = (route: Route) => {
    const body = route.request().postDataJSON() as ChatSendRequest;
    log.posts.push(body.input.kind === 'text' ? body.input.text : body.input.audioId);
    // An identical retry returns the same receipt; it never queues or admits twice.
    const known = find(body.requestId);
    if (known) return reply(route, 202, known);
    if (!active() && !hold && !items.length)
      return reply(route, 202, admit(body.input, body.requestId));
    const pending: ChatPendingInput = {
      state: 'pending',
      id: ulid(++serial),
      conversationId,
      requestId: body.requestId,
      position: ++position,
      createdAt: new Date().toISOString(),
      input: body.input,
    };
    items.push(pending);
    return reply(route, 202, pending);
  };
  const remove = async (route: Route, requestId: string) => {
    log.removals.push(requestId);
    await gates.get('removal');
    const pending = items.find((item) => item.requestId === requestId);
    if (!pending) {
      // Admission (or an earlier removal) won: report what this request is now.
      const known = find(requestId);
      return known ? reply(route, 200, known) : missing(route);
    }
    items = items.filter((item) => item !== pending);
    const tombstone: ChatRemovedInput = {
      state: 'removed',
      id: pending.id,
      conversationId,
      requestId,
      position: pending.position,
      createdAt: pending.createdAt,
    };
    removed.set(requestId, tombstone);
    return reply(route, 200, tombstone);
  };
  const proceed = async (route: Route) => {
    const { holdToken } = route.request().postDataJSON() as { holdToken: string };
    log.continues.push(holdToken);
    await gates.get('continue');
    // Compare-and-set: a stale or repeated token releases nothing.
    if (hold?.token === holdToken) {
      hold = undefined;
      dispatch();
    }
    return reply(route, 200, queue());
  };
  const cancel = (route: Route, turnId: string) => {
    log.cancels.push(turnId);
    const target = turns.find((turn) => turn.id === turnId);
    if (!target) return missing(route);
    // Stop affects exactly this request; the messages waiting behind it are held, never cancelled.
    if (ACTIVE_RUN.includes(target.runStatus)) {
      target.runStatus = 'cancelled';
      if (items.length) hold = { token: randomUUID(), reason: 'stopped' };
    }
    return reply(route, 200, target);
  };
  const handle = (route: Route) => {
    const sent = route.request();
    const method = sent.method();
    const pathname = new URL(sent.url()).pathname;
    const [collection, id, resource, item, extra] = pathname.split('/').slice(2);
    if (collection === 'turns' && id && resource === 'cancel' && !item && method === 'POST')
      return cancel(route, id);
    if (collection === 'conversations' && !id && method === 'GET') {
      const record: ChatConversation = {
        id: conversationId,
        createdAt: startedAt,
        updatedAt: startedAt,
        lastTurn: turns.length,
        title: 'Queue regression',
      };
      return reply(route, 200, { items: [record] });
    }
    if (collection === 'conversations' && id === conversationId && !extra) {
      if (resource === 'turns' && !item && method === 'GET')
        return reply(route, 200, { items: turns });
      if (resource === 'turns' && !item && method === 'POST') return send(route);
      if (resource === 'queue' && !item && method === 'GET') return reply(route, 200, queue());
      if (resource === 'queue' && item === 'continue' && method === 'POST') return proceed(route);
      if (resource === 'requests' && item && method === 'GET') {
        const known = find(item);
        return known ? reply(route, 200, known) : missing(route);
      }
      if (resource === 'requests' && item && method === 'DELETE') return remove(route, item);
    }
    log.unexpected.push(`${method} ${pathname}`);
    return missing(route);
  };
  return {
    turns,
    log,
    install: (context: BrowserContext) =>
      context.route(
        (url) =>
          url.pathname.startsWith('/chat/conversations') ||
          /^\/chat\/turns\/[^/]+\/cancel$/.test(url.pathname),
        handle,
      ),
    /** Holds the next removal or Continue answer until the returned release is called. */
    gate: (name: 'removal' | 'continue') => {
      let release!: () => void;
      gates.set(
        name,
        new Promise<void>((resolve) => {
          release = resolve;
        }),
      );
      return () => {
        gates.delete(name);
        release();
      };
    },
    /** Ends the running request as the engine would: success dispatches, failure holds. */
    finish: (outcome: 'failed' | 'succeeded', text = 'Synthetic reply.') => {
      const target = active();
      if (!target) throw new Error('No request is running.');
      if (outcome === 'failed') {
        target.runStatus = 'failed';
        target.error = { code: 'HARNESS_FAILED', message: 'Synthetic provider failure.' };
        if (items.length) hold = { token: randomUUID(), reason: 'failure' };
      } else {
        target.runStatus = 'succeeded';
        target.response = { protocol: 'graphgoblin.chat.v1', reply: text };
        dispatch();
      }
    },
  };
}

/** Capture and display attempts on the queue tests' pages; neither is approved there (#707). */
let mediaAttempts: { capture: number; display: number } | undefined;

test.afterEach(() => {
  const attempts = mediaAttempts;
  mediaAttempts = undefined;
  if (attempts) expect(attempts).toEqual({ capture: 0, display: 0 });
});

for (const surface of ['owner', 'goblin'] as const)
  test(`${surface === 'owner' ? 'Owner Chat' : 'Goblin'} keeps messages waiting behind one running request and holds them until Continue queue`, async ({
    page,
    context,
    request,
  }, testInfo) => {
    test.setTimeout(120_000);
    const instance = await control(request, '/apps', {
      requireApiKey: true,
      env: { GG_GOBLIN_DIST: resolve('dist-goblin') },
    });
    const url = String(instance['url']);
    const token = String(instance['token']);
    const gateway = queueGateway();
    await gateway.install(context);
    await context.addInitScript((key) => localStorage.setItem('graphgoblin-api-key', key), token);
    // Capture is not approved here: every page refuses media before navigation, never natively.
    const attempts = { capture: 0, display: 0 };
    mediaAttempts = attempts;
    await context.exposeFunction('graphgoblinMediaAttempt', (kind: 'capture' | 'display') => {
      attempts[kind]++;
    });
    await context.addInitScript(() => {
      if (!window.isSecureContext) return;
      const report = (kind: 'capture' | 'display') => {
        const exposed = window as unknown as {
          graphgoblinMediaAttempt?: (attempt: 'capture' | 'display') => Promise<void>;
        };
        void exposed.graphgoblinMediaAttempt?.(kind);
      };
      const refuse = (kind: 'capture' | 'display') => () => {
        report(kind);
        return Promise.reject(
          new DOMException('Media capture is not approved in this test.', 'NotAllowedError'),
        );
      };
      navigator.mediaDevices.enumerateDevices = () => Promise.resolve([]);
      navigator.mediaDevices.getUserMedia = refuse('capture');
      navigator.mediaDevices.getDisplayMedia = refuse('display');
    });
    // The disposable API's FakeClock is fixed. Each page takes its time before navigating, so a
    // pairing link is not already expired, and declines only the optional microphone setup.
    const loops = (await (
      await request.get(`${url}/loops`, { headers: { authorization: `Bearer ${token}` } })
    ).json()) as { items: { createdAt: string }[] };
    const clockAt = new Date(loops.items[0]!.createdAt);
    const prepare = async (target: Page) => {
      await target.clock.setFixedTime(clockAt);
      await target.addLocatorHandler(
        target
          .getByRole('dialog', { name: 'Set up your microphone', exact: true })
          .getByRole('button', { name: 'Not now', exact: true }),
        (notNow) => notNow.click(),
      );
    };
    await prepare(page);
    const dialogs: string[] = [];
    const watch = (target: Page) =>
      target.on('dialog', (dialog) => {
        dialogs.push(dialog.type());
        void dialog.accept();
      });
    watch(page);
    let home = `${url}/app/chat`;
    if (surface === 'goblin') {
      // Pair this browser through the owner's real pairing flow; Goblin keeps its own credential.
      await page.goto(`${url}/app/chat/devices`);
      await page.getByRole('button', { name: 'Pair a device', exact: true }).first().click();
      const pairing = page.getByRole('dialog', { name: 'Pair a device' });
      await pairing.getByRole('button', { name: 'Generate pairing link', exact: true }).click();
      const link = await pairing
        .getByRole('link', { name: 'Open Goblin on this computer', exact: true })
        .getAttribute('href');
      expect(link).toBeTruthy();
      const paired = new URL(link!);
      paired.hash = '';
      home = paired.href;
      await page.goto(link!);
      // A pairing link is not enrollment consent: this browser pairs only when asked to.
      await page.getByRole('button', { name: 'Pair this browser instead', exact: true }).click();
      await page.getByLabel('Device name', { exact: true }).fill('Queue test browser');
      await page.getByRole('button', { name: 'Pair this browser', exact: true }).click();
    } else await page.goto(home);
    const surfaceOf = (target: Page) => {
      const chat = target.getByRole('region', {
        name: surface === 'owner' ? 'Chat' : 'Goblin chat',
        exact: true,
      });
      return {
        chat,
        message: chat.getByRole('textbox', { name: 'Message', exact: true }),
        thread: chat.getByRole('list', { name: 'Conversation', exact: true }),
        continueQueue: chat.getByRole('button', { name: 'Continue queue', exact: true }),
        waiting: (text: string) =>
          chat.getByRole('button', { name: `Remove waiting message: ${text}`, exact: true }),
      };
    };
    const { chat, message, thread, continueQueue, waiting } = surfaceOf(page);
    const removes = chat.getByRole('button', { name: /^Remove waiting/ });
    const stop = chat.getByRole('button', { name: 'Cancel request', exact: true });
    const runLinks = chat.getByRole('link', { name: 'Open run', exact: true });
    const working = chat.getByText('Working…');
    await expect(thread.getByText('First long request')).toBeVisible();
    await expect(working).toBeVisible();
    await expect(stop).toBeVisible();
    await expect(runLinks).toHaveCount(surface === 'owner' ? 1 : 0);
    // Send waits for this document's update-guard lease, as in owner recovery above.
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const { held = [] } = await navigator.locks.query();
          return held.some(
            (lock) =>
              lock.mode === 'shared' &&
              Boolean(lock.name?.startsWith('graphgoblin-chat-update-v1:')),
          );
        }),
      )
      .toBe(true);

    // Keyboard submission while a request runs: Shift+Enter is a newline, Enter queues.
    await message.fill('Second while busy');
    await message.press('Shift+Enter');
    await message.pressSequentially('with a second line');
    await expect(message).toHaveValue('Second while busy\nwith a second line');
    await message.press('Enter');
    const second = waiting('Second while busy with a second line');
    await expect(second).toHaveAccessibleDescription(/^Waiting\. Not sent to the chat loop yet\./);
    await expect(message).toHaveValue('');
    await expect(message).toBeFocused();
    await message.fill('Third while busy');
    await message.press('Enter');
    const third = waiting('Third while busy');
    await expect(third).toBeVisible();
    expect(
      await removes.evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute('aria-label')),
      ),
    ).toEqual([
      'Remove waiting message: Second while busy with a second line',
      'Remove waiting message: Third while busy',
    ]);
    await expect(chat.getByRole('listitem').filter({ has: third }).getByRole('link')).toHaveCount(
      0,
    );
    expect(gateway.log.posts).toEqual([
      'Second while busy\nwith a second line',
      'Third while busy',
    ]);
    expect(gateway.turns).toHaveLength(1);
    await expect(working).toBeVisible();

    // Removal stays truthful while unanswered, ignores a repeat and hands focus to the next row.
    const releaseRemoval = gateway.gate('removal');
    await second.focus();
    await page.keyboard.press('Enter');
    await expect(second).toHaveAttribute('aria-disabled', 'true');
    await expect(second).toHaveAccessibleDescription(/^Removing…/);
    await page.keyboard.press('Enter');
    await expect(thread.getByText('Second while busy')).toBeVisible();
    releaseRemoval();
    await expect(second).toHaveCount(0);
    await expect(third).toBeFocused();
    await expect(
      chat.getByRole('status').filter({ hasText: 'Removed. That message was not sent.' }),
    ).toHaveCount(1);
    expect(gateway.log.removals).toHaveLength(1);

    // A terminal failure holds what waits; nothing is admitted or retried without Continue.
    gateway.finish('failed');
    await expect(chat.getByText('The chat loop failed: Synthetic provider failure.')).toBeVisible();
    await expect(continueQueue).toHaveAccessibleDescription(
      'The last request failed. Waiting messages stay unsent until you continue. It won’t be retried.',
    );
    await expect(third).toHaveAccessibleDescription(/^Held\. Not sent to the chat loop\./);
    await expect(stop).toHaveCount(0);
    await expect(working).toHaveCount(0);
    expect(gateway.turns).toHaveLength(1);

    // 320px with an enlarged draft: no horizontal overflow and the held controls stay usable.
    await page.setViewportSize({ width: 320, height: 640 });
    await message.fill(
      Array.from(
        { length: 10 },
        (_, line) => `Enlarged draft line ${line + 1} stays here while held.`,
      ).join('\n'),
    );
    await expect(message).toBeInViewport();
    await expect(third).toBeVisible();
    await expect(continueQueue).toBeVisible();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath(`${surface}-held-queue-320.png`),
      fullPage: true,
    });
    await message.fill('');
    await page.setViewportSize({ width: 1280, height: 860 });

    // A second client sees the same held queue; the same token from both releases it once.
    const other = await context.newPage();
    watch(other);
    await prepare(other);
    await other.goto(home);
    const elsewhere = surfaceOf(other);
    await expect(elsewhere.waiting('Third while busy')).toBeVisible();
    await expect(elsewhere.continueQueue).toBeVisible();
    const releaseContinue = gateway.gate('continue');
    await continueQueue.focus();
    await page.keyboard.press('Enter');
    await expect(continueQueue).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Enter');
    await elsewhere.continueQueue.click();
    await expect.poll(() => gateway.log.continues.length).toBe(2);
    expect(new Set(gateway.log.continues).size).toBe(1);
    releaseContinue();
    await expect(continueQueue).toHaveCount(0);
    await expect(elsewhere.continueQueue).toHaveCount(0);
    await expect(message).toBeFocused();
    await expect(third).toHaveCount(0);
    await expect(thread.getByText('Third while busy')).toHaveCount(1);
    await expect(elsewhere.thread.getByText('Third while busy')).toHaveCount(1);
    await expect(working).toBeVisible();
    expect(gateway.turns.map((turn) => turn.runStatus)).toEqual(['failed', 'running']);
    await other.close();

    // Stop targets only the running request and holds the message queued behind it.
    await message.fill('Fourth while busy');
    await message.press('Enter');
    const fourth = waiting('Fourth while busy');
    await expect(fourth).toHaveAccessibleDescription(/^Waiting\. Not sent to the chat loop yet\./);
    await stop.click();
    const confirmation = page.getByRole('alertdialog');
    await expect(confirmation).toContainText(
      'Waiting messages stay unsent until you continue the queue.',
    );
    await confirmation.getByRole('button', { name: 'Cancel request', exact: true }).click();
    await expect(
      chat.getByText('Cancelled. Anything the chat loop already did stays done.'),
    ).toBeVisible();
    await expect(continueQueue).toHaveAccessibleDescription(
      'Stopped. Waiting messages stay unsent until you continue. The stopped request won’t restart.',
    );
    await expect(fourth).toHaveAccessibleDescription(/^Held\. Not sent to the chat loop\./);
    expect(gateway.log.cancels).toEqual([gateway.turns[1]!.id]);
    expect(gateway.turns.map((turn) => turn.runStatus)).toEqual(['failed', 'cancelled']);

    // Reload keeps the server-owned waiting content and hold, and replays nothing.
    await page.goto(home);
    await expect(fourth).toHaveAccessibleDescription(/^Held\. Not sent to the chat loop\./);
    await expect(continueQueue).toBeVisible();
    await expect(stop).toHaveCount(0);
    expect(gateway.log.posts).toHaveLength(3);

    await continueQueue.click();
    await expect(continueQueue).toHaveCount(0);
    await expect(fourth).toHaveCount(0);
    await expect(working).toBeVisible();
    gateway.finish('succeeded', 'Fourth reply, admitted once.');
    await expect(chat.locator('[data-chat-reply]')).toContainText('Fourth reply, admitted once.');
    await expect(working).toHaveCount(0);

    expect(gateway.turns.map((turn) => [turn.input, turn.runStatus])).toEqual([
      [{ kind: 'text', text: 'First long request' }, 'failed'],
      [{ kind: 'text', text: 'Third while busy' }, 'cancelled'],
      [{ kind: 'text', text: 'Fourth while busy' }, 'succeeded'],
    ]);
    expect(gateway.log.posts).toEqual([
      'Second while busy\nwith a second line',
      'Third while busy',
      'Fourth while busy',
    ]);
    expect(gateway.log.removals).toHaveLength(1);
    expect(gateway.log.continues).toHaveLength(3);
    expect(gateway.log.cancels).toHaveLength(1);
    expect(gateway.log.unexpected).toEqual([]);
    expect(dialogs).toEqual([]);
    await expect(runLinks).toHaveCount(surface === 'owner' ? 3 : 0);
  });
