import { resolve } from 'node:path';
import {
  ChatConversationSchema,
  ChatQueueSchema,
  ChatTurnSchema,
  type ChatPairingCreated,
  type ChatTurn,
} from '@graphgoblin/contracts';
import type { Locator, Page } from '@playwright/test';
import { control, expect, test } from './fixtures.js';

/**
 * #679 in both entries of the shared ChatSurface: owner Chat and the Goblin PWA. The gateway,
 * its built shells, credentials, session readiness and Goblin's explicit pairing are real.
 * Conversation, turn and request reads are explicit route fakes, each parsed by the public chat
 * contract, so every transcript state is deterministic. They show how contract fields are
 * presented, not how the API projects a run into them; capture, upload and a real voice turn are
 * covered by chat-voice.spec.ts.
 */
const createdAt = '2026-11-07T10:00:00.000Z';
const ulid = (n: number) => `01JTRANSCR${String(n).padStart(16, '0')}`;
const conversation = ChatConversationSchema.parse({
  id: ulid(0),
  createdAt,
  updatedAt: createdAt,
  lastTurn: 7,
  title: 'Transcript fixtures',
});
const literal =
  '  First spoken line\n\n\tSecond <b>not bold</b> & **not strong** `not code`\n' +
  'w'.repeat(160) +
  '  ';
const caption = 'Typed caption';
const afterCaption = 'Spoken after the caption';
const arriving = 'Spoken words that arrived later';
const audio = (text?: string) => ({
  kind: 'audio' as const,
  audioId: ulid(200),
  ...(text === undefined ? {} : { caption: text }),
});
const reply = (n: number) => ({
  protocol: 'graphgoblin.chat.v1' as const,
  reply: `Fixture reply ${n}`,
});

function chatTurn(n: number, fields: Partial<ChatTurn>): ChatTurn {
  return ChatTurnSchema.parse({
    id: ulid(n),
    conversationId: conversation.id,
    requestId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
    runId: ulid(100 + n),
    createdAt,
    turn: n,
    ...fields,
  });
}

/** Every state in one conversation; turn 7 is active until its transcript may arrive. */
function fixtureTurns(arrived: boolean): ChatTurn[] {
  const local = {
    ready: true,
    route: 'local' as const,
    cloudFallbackAllowed: false,
    message: 'Pinned local route.',
  };
  const cloud = {
    ready: true,
    route: 'cloud' as const,
    cloudProvider: 'OpenAI' as const,
    cloudFallbackAllowed: false,
    message: 'Pinned cloud route.',
  };
  const last: Partial<ChatTurn> = arrived
    ? { inputTranscript: arriving, runStatus: 'succeeded', response: reply(7) }
    : { runStatus: 'running' };
  return [
    chatTurn(1, {
      input: { kind: 'text', text: 'A typed text turn' },
      runStatus: 'succeeded',
      response: reply(1),
    }),
    chatTurn(2, {
      input: audio(),
      inputTranscript: literal,
      voice: local,
      runStatus: 'succeeded',
      response: reply(2),
    }),
    chatTurn(3, {
      input: audio(caption),
      inputTranscript: `${caption}\n\n${afterCaption}`,
      voice: cloud,
      runStatus: 'succeeded',
      response: reply(3),
    }),
    // A successful custom loop that recorded no transcript.
    chatTurn(4, {
      input: audio('Caption without a transcript'),
      runStatus: 'succeeded',
      response: reply(4),
    }),
    chatTurn(5, {
      input: audio(),
      runStatus: 'failed',
      error: {
        code: 'CHAT_AUDIO_NORMALIZATION_INVALID',
        message: 'The voice step returned no transcript.',
      },
    }),
    chatTurn(6, {
      input: audio(),
      runStatus: 'failed',
      error: { code: 'FIXTURE_LOOP_FAILED', message: 'A later step failed.' },
    }),
    chatTurn(7, { input: audio(), ...last }),
  ];
}

/** Answer this conversation's reads from fixtures; anything else reaches the real gateway. */
async function fakeTranscriptReads(page: Page, state: { arrived: boolean }): Promise<void> {
  const base = `/chat/conversations/${conversation.id}`;
  await page.route(
    (url) => url.pathname.startsWith('/chat/conversations'),
    async (route) => {
      const sent = route.request();
      const path = new URL(sent.url()).pathname;
      const turns = fixtureTurns(state.arrived);
      const body =
        sent.method() !== 'GET'
          ? undefined
          : path === '/chat/conversations'
            ? { items: [conversation] }
            : path === `${base}/turns`
              ? { items: turns }
              : path === `${base}/queue`
                ? ChatQueueSchema.parse({ items: [] })
                : turns.find((item) => path === `${base}/requests/${item.requestId}`);
      if (body === undefined) {
        await route.continue();
        return;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    },
  );
}

/** A turn's sent bubble: the first article of its row in the conversation. */
function sentBubble(page: Page, turn: number): Locator {
  return page
    .getByRole('list', { name: 'Conversation', exact: true })
    .locator(':scope > li')
    .nth(turn - 1)
    .locator(':scope > article')
    .first();
}

/** A turn's reply: the article of its row that the surface marks as a reply. */
function replyArticle(page: Page, turn: number): Locator {
  return page
    .getByRole('list', { name: 'Conversation', exact: true })
    .locator(':scope > li')
    .nth(turn - 1)
    .locator(':scope > article[data-chat-reply]');
}

async function expectTranscriptStates(
  page: Page,
  region: string,
  state: { arrived: boolean },
): Promise<void> {
  const chat = page.getByRole('region', { name: region, exact: true });
  await expect(chat.getByRole('list', { name: 'Conversation', exact: true })).toBeVisible();
  const mutations: string[] = [];
  page.on('request', (sent) => {
    const path = new URL(sent.url()).pathname;
    if (path.startsWith('/chat/') && sent.method() !== 'GET')
      mutations.push(`${sent.method()} ${path}`);
  });
  for (let turn = 1; turn <= 7; turn++) {
    const bubble = sentBubble(page, turn);
    await expect(bubble).toBeVisible();
    await expect(bubble.locator('details, summary, audio')).toHaveCount(0);
    await expect(bubble.getByText(/^(Transcript|Voice message)$/)).toHaveCount(0);
  }
  // A text turn is unchanged and has no voice state.
  const text = sentBubble(page, 1);
  await expect(text.getByText('A typed text turn')).toBeVisible();
  await expect(text.getByText(/transcri|not confirmed/i)).toHaveCount(0);
  // Voice-only: the exact recorded text without a click, literal, wrapped and attributed.
  const voiceOnly = sentBubble(page, 2);
  const words = voiceOnly.locator('p').first();
  await expect(words).toBeVisible();
  expect(await words.evaluate((node) => node.textContent)).toBe(`You: ${literal}`);
  await expect(words).toHaveCSS('white-space', 'pre-wrap');
  await expect(voiceOnly.locator('b, strong, em, code')).toHaveCount(0);
  await expect(voiceOnly.getByText('Transcribed on this gateway', { exact: true })).toBeVisible();
  // A caption the preset composed into the transcript appears once.
  const composed = sentBubble(page, 3);
  await expect(composed.getByText(caption)).toHaveCount(1);
  await expect(composed.getByText(afterCaption, { exact: true })).toBeVisible();
  expect((await composed.textContent())?.split(caption)).toHaveLength(2);
  await expect(composed.getByText('Transcribed by OpenAI', { exact: true })).toBeVisible();
  // Without a transcript: one short state, while a loop outcome keeps its own line below.
  const captionOnly = sentBubble(page, 4);
  await expect(captionOnly.getByText('Caption without a transcript')).toBeVisible();
  await expect(captionOnly.getByText('No transcript available.')).toBeVisible();
  await expect(sentBubble(page, 5).getByText('Transcription failed.')).toBeVisible();
  await expect(sentBubble(page, 6).getByText('No transcript available.')).toBeVisible();
  for (const failure of ['The voice step returned no transcript.', 'A later step failed.'])
    await expect(chat.getByText(`The chat loop failed: ${failure}`)).toBeVisible();
  await expect(chat.locator('li > article').getByText(/chat loop failed/)).toHaveCount(0);
  // Active: no transcript yet and progress in the composer, until a later read brings both.
  const active = sentBubble(page, 7);
  const progress = chat.locator('form [aria-busy="true"]');
  await expect(active.getByText('No transcript yet.')).toBeVisible();
  await expect(progress).toContainText('Working…');
  state.arrived = true;
  await expect(active.getByText(arriving)).toBeVisible();
  await expect(active.getByText('No transcript yet.')).toHaveCount(0);
  await expect(progress).toHaveCount(0);
  // The reply shows in its turn's reply article; its arrival is announced as polite status.
  await expect(replyArticle(page, 7).getByText('Fixture reply 7', { exact: true })).toBeVisible();
  await expect(chat.locator('[role="status"][aria-live="polite"]')).toHaveText(
    'Reply: Fixture reply 7',
  );
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(words).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  expect(mutations).toEqual([]);
}

test('owner Chat shows voice transcripts and states in bubbles', async ({ page, request }) => {
  const instance = await control(request, '/apps', { requireApiKey: true });
  const token = String(instance['token']);
  const state = { arrived: false };
  await fakeTranscriptReads(page, state);
  await page.addInitScript((key) => localStorage.setItem('graphgoblin-api-key', key), token);
  await page.goto(`${String(instance['url'])}/app/chat`);
  await expectTranscriptStates(page, 'Chat', state);
});

test('Goblin shows the same voice transcripts and states', async ({ page, request }) => {
  const instance = await control(request, '/apps', {
    requireApiKey: true,
    env: { GG_GOBLIN_DIST: resolve('dist-goblin') },
  });
  const url = String(instance['url']);
  const headers = { authorization: `Bearer ${String(instance['token'])}` };
  const created = await request.post(`${url}/chat/pairings`, { headers, data: {} });
  expect(created.status()).toBe(201);
  const pairing = (await created.json()) as ChatPairingCreated;
  const state = { arrived: false };
  await fakeTranscriptReads(page, state);
  // The gateway's real one-time code, claimed only by the explicit Pair action.
  await page.goto(pairing.url!);
  await page.getByRole('button', { name: 'Pair this browser instead', exact: true }).click();
  await page.getByLabel('Device name', { exact: true }).fill('Transcript fixture device');
  await page.getByRole('button', { name: 'Pair this browser', exact: true }).click();
  await expectTranscriptStates(page, 'Goblin chat', state);
});
