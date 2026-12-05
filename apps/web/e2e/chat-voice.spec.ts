import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  LoopDefinitionSchema,
  type ChatAudioUpload,
  type ChatConversation,
  type ChatPairingCreated,
  type ChatSession,
  type ChatTurn,
  type VoiceTranscription,
} from '@graphgoblin/contracts';
import { createSystemChatDefinition, enableChatAudio } from '@graphgoblin/domain';
import type { APIRequestContext, Page, Route } from '@playwright/test';
import { control, expect, test as base } from './fixtures.js';

/** Real Chromium media/worklet capture; speech recognition and the reply provider are fakes. */
const test = base.extend<object, { publicAudioFile: string }>({
  publicAudioFile: [
    // Playwright requires destructuring even when a fixture has no dependencies.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const directory = await mkdtemp(join(tmpdir(), 'gg-e2e-public-voice-'));
      const path = join(directory, 'public-jfk.wav');
      // The bundled public-domain JFK sample, never an ambient or private microphone.
      try {
        const controlUrl = process.env['GG_E2E_CONTROL_URL'];
        if (!controlUrl) throw new Error('The disposable E2E control server is unavailable');
        const response = await fetch(`${controlUrl}/voice/public-sample`, { method: 'POST' });
        expect(response.ok).toBe(true);
        const sample = (await response.json()) as { wavBase64: string };
        await writeFile(path, Buffer.from(sample.wavBase64, 'base64'));
        await use(path);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    },
    { scope: 'worker' },
  ],
  browser: [
    async ({ playwright, launchOptions, channel, headless, publicAudioFile }, use) => {
      const browser = await playwright.chromium.launch({
        ...launchOptions,
        ...(channel ? { channel } : {}),
        headless,
        args: [
          ...(launchOptions.args ?? []),
          '--use-fake-device-for-media-stream',
          '--use-fake-ui-for-media-stream',
          `--use-file-for-fake-audio-capture=${publicAudioFile}`,
        ],
      });
      try {
        await use(browser);
      } finally {
        await browser.close();
      }
    },
    { scope: 'worker' },
  ],
});
test.use({ permissions: ['microphone'] });

interface CaptureEvidence {
  context: BaseAudioContext;
  sampleRate: number;
  chunks: number[];
  frames: number;
  stopped?: { sequence: number; frames: number };
}
declare global {
  interface Window {
    __ggVoiceCaptures: CaptureEvidence[];
  }
}

async function observeNativeWorklets(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const NativeAudioWorkletNode = window.AudioWorkletNode;
    window.__ggVoiceCaptures = [];
    // Pass through to the native constructor and observe messages. No PCM, ACK, media, or
    // timing implementation is replaced: the built app and Chromium run the actual worklet.
    window.AudioWorkletNode = class extends NativeAudioWorkletNode {
      constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(context, name, options);
        if (name !== 'goblin-pcm-capture') return;
        const evidence: CaptureEvidence = {
          context,
          sampleRate: context.sampleRate,
          chunks: [],
          frames: 0,
        };
        window.__ggVoiceCaptures.push(evidence);
        this.port.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
          if (!data || typeof data !== 'object') return;
          const message = data as Record<string, unknown>;
          if (message['type'] === 'chunk' && message['samples'] instanceof ArrayBuffer) {
            evidence.chunks.push(Number(message['sequence']));
            evidence.frames += message['samples'].byteLength / Float32Array.BYTES_PER_ELEMENT;
          } else if (message['type'] === 'stopped') {
            evidence.stopped = {
              sequence: Number(message['sequence']),
              frames: Number(message['frames']),
            };
          }
        });
      }
    };
  });
}

async function waitForAudio(page: Page, index: number): Promise<void> {
  // A sample-count wait, not a microphone-performance deadline or a simulated clock.
  await expect
    .poll(() =>
      page.evaluate((i) => {
        const capture = window.__ggVoiceCaptures[i];
        return capture ? capture.frames / capture.sampleRate : 0;
      }, index),
    )
    .toBeGreaterThanOrEqual(1);
}

async function playbackBytes(page: Page, index: number): Promise<Buffer> {
  const source = await page
    .getByLabel(`Play recording ${index + 1}`, { exact: true })
    .getAttribute('src');
  expect(source).toMatch(/^blob:/);
  return Buffer.from(
    await page.evaluate(
      async (url) => [...new Uint8Array(await (await fetch(url!)).arrayBuffer())],
      source,
    ),
  );
}

function canonicalWav(bytes: Buffer): { frames: number; durationMs: number } {
  expect(bytes.length).toBeGreaterThan(44);
  expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
  expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8);
  expect(bytes.subarray(8, 16).toString()).toBe('WAVEfmt ');
  expect(bytes.readUInt32LE(16)).toBe(16);
  expect(bytes.readUInt16LE(20)).toBe(1);
  expect(bytes.readUInt16LE(22)).toBe(1);
  expect(bytes.readUInt32LE(24)).toBe(16_000);
  expect(bytes.readUInt32LE(28)).toBe(32_000);
  expect(bytes.readUInt16LE(32)).toBe(2);
  expect(bytes.readUInt16LE(34)).toBe(16);
  expect(bytes.subarray(36, 40).toString()).toBe('data');
  expect(bytes.readUInt32LE(40)).toBe(bytes.length - 44);
  expect((bytes.length - 44) % 2).toBe(0);
  const pcm = bytes.subarray(44);
  let energy = 0;
  for (let offset = 0; offset < pcm.length; offset += 2)
    energy += bytes.readInt16LE(offset + 44) ** 2;
  expect(Math.sqrt(energy / (pcm.length / 2))).toBeGreaterThan(10);
  return { frames: pcm.length / 2, durationMs: (pcm.length / 2 / 16_000) * 1000 };
}

// This native process reads the API's saved recording. It checks transport/storage identity,
// then emits a deliberately labelled fake transcript; it does not claim to recognize speech.
const fixtureNormalizer = `
const fs = require('node:fs');
const crypto = require('node:crypto');
let input = '';
process.stdin.on('data', part => input += part);
process.stdin.on('end', () => {
  const payload = JSON.parse(input).invocation.trigger.payload.input;
  if (payload.kind === 'text') {
    console.log(JSON.stringify({ text: payload.text }));
    return;
  }
  const wav = fs.readFileSync(payload.audio.path);
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 16) !== 'WAVEfmt ' ||
      wav.readUInt32LE(4) !== wav.length - 8 || wav.readUInt32LE(24) !== 16000 ||
      wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16 ||
      wav.toString('ascii', 36, 40) !== 'data' || wav.readUInt32LE(40) !== wav.length - 44)
    throw new Error('Fixture received noncanonical WAV');
  const evidence = { bytes: wav.length, frames: (wav.length - 44) / 2,
    sha256: crypto.createHash('sha256').update(wav).digest('hex') };
  const transcript = 'Public JFK sample (fake STT): ' + JSON.stringify(evidence);
  console.log(JSON.stringify({ text: payload.caption ? payload.caption + '\\n\\n' + transcript : transcript }));
});
`;

// Recording replaces the message box (#623), so Enter there cannot end or send a capture. The
// pointer case clicks Send during the second capture with the box empty. The keyboard case ends
// both clips with Done, then types its caption and presses Enter in the message box.
const CAPTION = 'Typed fixture caption';
for (const { submit, keyboard, caption, reducedMotion } of [
  {
    submit: 'Send button during capture',
    keyboard: false,
    caption: undefined,
    reducedMotion: 'no-preference',
  },
  {
    submit: 'textarea Enter after Done',
    keyboard: true,
    caption: CAPTION,
    reducedMotion: 'reduce',
  },
] as const) {
  test(`native AudioWorklet retains Done, appends, and ${submit} submits complete audio once`, async ({
    page,
    request,
    publicAudioFile,
  }, testInfo) => {
    const instance = await control(request, '/apps', { requireApiKey: true });
    const url = String(instance['url']);
    const token = String(instance['token']);
    const headers = { authorization: `Bearer ${token}` };
    const sessionResponse = await request.get(`${url}/chat/session`, { headers });
    expect(sessionResponse.status()).toBe(200);
    const session = (await sessionResponse.json()) as ChatSession;
    expect(session.systemLoopId).toBeTruthy();
    const definition = enableChatAudio(
      createSystemChatDefinition({ name: 'Public fake-audio browser fixture', harness: 'codex' }),
      {
        id: 'chat-normalize',
        kind: 'script',
        label: 'Fixture fake STT',
        ui: { x: 160, y: 0 },
        config: {
          command: process.execPath,
          args: ['-e', fixtureNormalizer],
          cwd: 'workspace',
          stdin: 'thread',
          stdout: 'last-output',
        },
      },
    );
    expect(
      (
        await request.put(`${url}/loops/${session.systemLoopId!}/draft`, {
          headers,
          data: { definition: LoopDefinitionSchema.parse(definition) },
        })
      ).status(),
    ).toBe(200);
    expect(
      (await request.post(`${url}/loops/${session.systemLoopId!}/publish`, { headers })).status(),
    ).toBe(200);
    const reply = `Real browser capture accepted through ${submit}; recognition is a fixture.`;
    await control(request, '/harness/script', {
      instanceId: instance['instanceId'],
      turns: [
        {
          matchPrompt: `${caption ? `${caption}\n\n` : ''}Public JFK sample (fake STT):`,
          finalText: reply,
        },
      ],
    });
    // The recording level meter is checked under this motion preference.
    await page.emulateMedia({ reducedMotion });
    await observeNativeWorklets(page);
    await page.addInitScript((key) => localStorage.setItem('graphgoblin-api-key', key), token);
    let uploads = 0;
    let turns = 0;
    page.on('request', (sent) => {
      if (sent.method() !== 'POST') return;
      const path = new URL(sent.url()).pathname;
      if (path === '/chat/audio') uploads++;
      if (/^\/chat\/conversations\/[^/]+\/turns$/.test(path)) turns++;
    });
    let releaseUpload!: () => void;
    const uploadHeld = new Promise<void>((done) => {
      releaseUpload = done;
    });
    let observedUpload!: (upload: {
      bytes: Buffer;
      audio: ChatAudioUpload;
      digest: string;
    }) => void;
    const receivedUpload = new Promise<{ bytes: Buffer; audio: ChatAudioUpload; digest: string }>(
      (done) => {
        observedUpload = done;
      },
    );
    await page.route('**/chat/audio', async (route) => {
      expect(route.request().method()).toBe('POST');
      const bytes = route.request().postDataBuffer()!;
      const digest = route.request().headers()['x-content-sha256']!;
      expect(route.request().headers()['content-type']).toBe('audio/wav');
      expect(route.request().headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/);
      const received = await route.fetch();
      expect(received.status()).toBe(201);
      observedUpload({ bytes, audio: (await received.json()) as ChatAudioUpload, digest });
      await uploadHeld;
      await route.fulfill({ response: received });
    });
    try {
      await page.goto(`${url}/app/chat`);
      // Record is gated until this document's PWA update guard holds its shared Web Lock lease
      // (registerPwa starts startChatUpdateGuard('/app/')); granting it clears the local gate.
      // Wait read-only for that native lease before the first Record; no lock is changed.
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const scope = new URL('/app/', window.location.origin).href;
            const name = `graphgoblin-chat-update-v1:${scope}`;
            const { held = [] } = await navigator.locks.query();
            return held.some((lock) => lock.name === name && lock.mode === 'shared');
          }),
        )
        .toBe(true);
      const message = page.getByRole('textbox', { name: 'Message', exact: true });
      const record = page.getByRole('button', { name: 'Record voice message', exact: true });
      const addMore = page.getByRole('button', { name: 'Add more voice', exact: true });
      const done = page.getByRole('button', { name: 'Done recording', exact: true });
      const sendButton = page.getByRole('button', { name: 'Send message', exact: true });
      const recordings = page.getByRole('list', { name: 'Voice recordings' }).getByRole('listitem');
      // Capture replaces the microphone and the message box with ×, a level meter and Done, and
      // focus moves to Done. The meter follows the real captured samples; reduced motion shows one
      // bar instead of five.
      const expectRecording = async (discard: string) => {
        const group = page.getByRole('group', { name: 'Voice recording', exact: true });
        await expect(done).toBeFocused();
        await expect(group.getByRole('button', { name: discard, exact: true })).toBeVisible();
        await expect(message).toHaveCount(0);
        await expect(record).toHaveCount(0);
        await expect(addMore).toHaveCount(0);
        await expect(
          page.getByRole('status').filter({ hasText: /^Recording \d+:\d{2} \/ 2:00$/ }),
        ).toBeVisible();
        const level = group.locator('.voice-level');
        await expect(level).toHaveAttribute('aria-hidden', 'true');
        await expect
          .poll(() =>
            level.evaluate((meter) => Number(meter.style.getPropertyValue('--voice-level'))),
          )
          .toBeGreaterThan(0);
        expect(
          await level
            .locator('span')
            .evaluateAll((bars) => bars.map((bar) => getComputedStyle(bar).display)),
        ).toEqual(
          reducedMotion === 'reduce'
            ? ['block', 'none', 'none', 'none', 'none']
            : ['block', 'block', 'block', 'block', 'block'],
        );
      };
      // The microphone sits at the left of the empty message box.
      await expect(record).toBeVisible();
      const [micRect, boxRect] = await Promise.all([record.boundingBox(), message.boundingBox()]);
      expect(micRect!.x + micRect!.width).toBeLessThanOrEqual(boxRect!.x);
      if (keyboard) {
        // A keyboard user reaches the microphone just before the message box.
        await message.focus();
        await page.keyboard.press('Shift+Tab');
        // Chat can receive focus before the gateway reports voice readiness.
        await expect(record).toBeEnabled();
        await expect(record).toBeFocused();
        await page.keyboard.press('Enter');
      } else {
        // Any text hides the microphone and clearing the box restores it. This caption is
        // withdrawn before recording, so the message is sent without one.
        await message.pressSequentially(CAPTION);
        await expect(record).toHaveCount(0);
        await expect(message).toBeFocused();
        await message.clear();
        await expect(record).toBeVisible();
        await record.click();
      }
      await expectRecording('Discard recording');
      await waitForAudio(page, 0);
      // Done retains the clip without uploading or submitting and returns focus to the box.
      if (keyboard) await page.keyboard.press('Enter');
      else await done.click();
      await expect(recordings).toHaveCount(1);
      await expect(done).toHaveCount(0);
      await expect(message).toBeFocused();
      const first = await playbackBytes(page, 0);
      const firstWav = canonicalWav(first);
      expect(uploads).toBe(0);
      expect(turns).toBe(0);
      // With the box still empty, the microphone appends another clip.
      if (keyboard) {
        await page.keyboard.press('Shift+Tab');
        await expect(addMore).toBeFocused();
        await page.keyboard.press('Enter');
      } else await addMore.click();
      await expectRecording('Discard voice draft');
      await waitForAudio(page, 1);
      expect(turns).toBe(0);
      expect(uploads).toBe(0);
      if (keyboard) {
        // Done finalizes the second clip. The caption typed afterwards hides the microphone until
        // cleared; Enter in the message box then submits it with both retained clips.
        await page.keyboard.press('Enter');
        await expect(recordings).toHaveCount(2);
        await expect(message).toBeFocused();
        await page.keyboard.type(CAPTION);
        await expect(addMore).toHaveCount(0);
        await message.clear();
        await expect(addMore).toBeVisible();
        await expect(message).toBeFocused();
        await page.keyboard.type(CAPTION);
        await expect(addMore).toHaveCount(0);
        await expect(message).toHaveValue(CAPTION);
        expect(uploads).toBe(0);
        expect(turns).toBe(0);
        await page.keyboard.press('Enter');
      } else {
        // Send during capture finalizes its last samples and submits both clips, uncaptioned.
        await sendButton.click();
      }
      const uploaded = await receivedUpload;
      // Send keeps focus while its finished capture gives way to the box; Enter stays in the box.
      await expect(keyboard ? message : sendButton).toBeFocused();
      await expect(recordings).toHaveCount(2);
      const second = await playbackBytes(page, 1);
      const secondWav = canonicalWav(second);
      const complete = canonicalWav(uploaded.bytes);
      expect(uploaded.bytes.subarray(44)).toEqual(
        Buffer.concat([first.subarray(44), second.subarray(44)]),
      );
      expect(complete.frames).toBe(firstWav.frames + secondWav.frames);
      expect(complete.durationMs).toBeGreaterThanOrEqual(2_000);
      expect(uploaded.digest).toBe(createHash('sha256').update(uploaded.bytes).digest('hex'));
      expect(uploaded.audio.bytes).toBe(uploaded.bytes.length);
      expect(uploaded.audio.mimeType).toBe('audio/wav');
      const capture = await page.evaluate(() =>
        window.__ggVoiceCaptures.map(({ context, ...evidence }) => ({
          ...evidence,
          state: context.state,
        })),
      );
      expect(capture).toHaveLength(2);
      for (const [index, item] of capture.entries()) {
        expect(item.state).toBe('closed');
        expect(item.stopped).toEqual({ sequence: item.chunks.length, frames: item.frames });
        expect(item.chunks).toEqual(Array.from({ length: item.chunks.length }, (_, i) => i + 1));
        expect([firstWav.frames, secondWav.frames][index]).toBe(
          Math.round((item.frames * 16_000) / item.sampleRate),
        );
      }
      // Repeat real keyboard Send while the gateway acknowledgement is deliberately held.
      await message.press('Enter');
      await message.press('Enter');
      expect(uploads).toBe(1);
      expect(turns).toBe(0);
      releaseUpload();
      await expect(page.locator('[data-chat-reply] p')).toHaveText(reply);
      expect(uploads).toBe(1);
      expect(turns).toBe(1);
      const conversations = (await (
        await request.get(`${url}/chat/conversations`, { headers })
      ).json()) as { items: ChatConversation[] };
      expect(conversations.items).toHaveLength(1);
      const history = (await (
        await request.get(`${url}/chat/conversations/${conversations.items[0]!.id}/turns`, {
          headers,
        })
      ).json()) as { items: ChatTurn[] };
      expect(history.items).toHaveLength(1);
      const spoken =
        'Public JFK sample (fake STT): ' +
        JSON.stringify({
          bytes: uploaded.bytes.length,
          frames: complete.frames,
          sha256: uploaded.digest,
        });
      // The caption is what the box held at Send: none after it was typed and cleared before
      // recording, or the caption typed after Done.
      expect(history.items[0]).toMatchObject({
        runStatus: 'succeeded',
        input: { kind: 'audio', audioId: uploaded.audio.id, ...(caption ? { caption } : {}) },
        inputTranscript: caption ? `${caption}\n\n${spoken}` : spoken,
        response: { reply },
      });
      if (!caption) expect(history.items[0]!.input).not.toHaveProperty('caption');
      const harness = await control(request, '/harness/requests', {
        instanceId: instance['instanceId'],
      });
      expect(harness['started']).toHaveLength(1);
      await expect(page.getByRole('list', { name: 'Voice recordings' })).toHaveCount(0);
      // #679: the sent bubble shows the recorded (fixture) transcript directly, any caption once,
      // and no disclosure, title or player: the chat API returns no sent audio. Uncaptioned, the
      // transcript is the bubble's first line, after its screen-reader-only "You:".
      const bubble = page
        .getByRole('list', { name: 'Conversation', exact: true })
        .locator(':scope > li > article')
        .first();
      const expectTranscriptBubble = async () => {
        if (caption) await expect(bubble.getByText(spoken, { exact: true })).toBeVisible();
        else await expect(bubble.getByText(spoken)).toHaveText(`You: ${spoken}`);
        await expect(bubble.getByText(CAPTION)).toHaveCount(caption ? 1 : 0);
        await expect(bubble.locator('details, summary, audio')).toHaveCount(0);
        await expect(bubble.getByText(/^(Transcript|Voice message)$/)).toHaveCount(0);
      };
      await expectTranscriptBubble();
      // A reload reads it from the gateway's history; nothing is uploaded or submitted again.
      await page.reload();
      await expectTranscriptBubble();
      expect(uploads).toBe(1);
      expect(turns).toBe(1);
      await testInfo.attach('public-audio-capture-evidence', {
        contentType: 'application/json',
        body: JSON.stringify(
          {
            submit,
            caption: caption ?? null,
            reducedMotion,
            source: 'bundled public-domain voiceProbeSample; Chromium fake input only',
            sourceSha256: createHash('sha256')
              .update(await readFile(publicAudioFile))
              .digest('hex'),
            recognition: 'fake native fixture script; no STT/provider qualification',
            uploads,
            turns,
            frames: complete.frames,
            durationMs: complete.durationMs,
            sha256: uploaded.digest,
            capture,
          },
          null,
          2,
        ),
      });
    } finally {
      releaseUpload();
    }
  });
}

// #623 Dictation uses the same real Chromium capture and native worklet. Only guided voice
// readiness (GET /chat/session) and each transcription are fulfilled here, as labelled fixtures.
// Settings, pairing, local storage, the text turn and its scripted reply are the gateway's own.
type Audience = 'owner' | 'goblin';
type Traffic = Record<'uploads' | 'conversations' | 'turns' | 'transcriptions', number>;
interface HeldTranscription {
  bytes: Buffer;
  route: Route;
}
const DICTATED = 'Synthetic dictated words from the fake STT fixture';
const EDITED = `${DICTATED}, edited by hand`;
const GUIDED_VOICE = {
  ready: true,
  route: 'local',
  cloudFallbackAllowed: false,
  message: 'Synthetic fixture: voice transcribes on this gateway.',
} as NonNullable<ChatSession['voice']>;
/** ChatClient.transcribe's off-turn POST, device-scoped under /chat/. */
const isTranscription = (target: URL) =>
  target.pathname.startsWith('/chat/') && target.pathname.includes('transcri');

/** Read-only, as above: the update guard's shared lease gates the microphone and Send. */
async function waitForChatLease(page: Page, scope: '/app/' | '/goblin/'): Promise<void> {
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

/** A disposable gateway, opened as the owner's Chat or by an ordinarily paired Goblin. */
async function openChat(page: Page, request: APIRequestContext, audience: Audience) {
  const instance = await control(request, '/apps', {
    requireApiKey: true,
    env: { GG_GOBLIN_DIST: resolve('dist-goblin') },
  });
  const url = String(instance['url']);
  const ownerToken = String(instance['token']);
  await observeNativeWorklets(page);
  // Guided voice readiness, for dictation's route and the chat loop. Nothing else is changed.
  await page.route('**/chat/session', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const session = (await response.json()) as ChatSession;
    return route.fulfill({
      response,
      json: {
        ...session,
        readiness: { ...session.readiness, audio: { ready: true } },
        voice: GUIDED_VOICE,
      },
    });
  });
  // Each transcription waits for the test's explicit fake answer; no provider is reached.
  const held: HeldTranscription[] = [];
  await page.route(isTranscription, (route) => {
    held.push({ bytes: route.request().postDataBuffer()!, route });
  });
  const traffic: Traffic = { uploads: 0, conversations: 0, turns: 0, transcriptions: 0 };
  page.on('request', (sent) => {
    if (sent.method() !== 'POST') return;
    const target = new URL(sent.url());
    const path = target.pathname;
    if (path === '/chat/audio') traffic.uploads++;
    else if (path === '/chat/conversations') traffic.conversations++;
    else if (path.startsWith('/chat/conversations/') && path.endsWith('/turns')) traffic.turns++;
    else if (isTranscription(target)) traffic.transcriptions++;
  });
  if (audience === 'owner') {
    await page.addInitScript((key) => localStorage.setItem('graphgoblin-api-key', key), ownerToken);
    await page.goto(`${url}/app/chat`);
  } else {
    // Ordinary pairing, as in goblin.spec: the owner key creates the code outside the browser.
    const pairing = await request.post(`${url}/chat/pairings`, {
      headers: { authorization: `Bearer ${ownerToken}` },
      data: {},
    });
    expect(pairing.status()).toBe(201);
    const { code } = (await pairing.json()) as ChatPairingCreated;
    await page.goto(`${url}/goblin/#pair=${encodeURIComponent(code)}`);
    await page.getByRole('button', { name: 'Pair this browser instead' }).click();
    await page.getByLabel('Device name', { exact: true }).fill('Dictation fixture device');
    await page.getByRole('button', { name: 'Pair this browser' }).click();
    await page
      .getByRole('dialog', { name: 'Set up your microphone' })
      .getByRole('button', { name: 'Not now' })
      .click();
  }
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  // API reads use this browser's own credential: the owner key, or the device token it stored.
  const token =
    audience === 'owner'
      ? ownerToken
      : await page.evaluate(() => {
          const device = localStorage.getItem('graphgoblin.goblin.device.v1')!;
          return (JSON.parse(device) as { deviceToken: string }).deviceToken;
        });
  return {
    url,
    instanceId: instance['instanceId'],
    headers: { authorization: `Bearer ${token}` },
    held,
    traffic,
  };
}

/** The real Settings control: the owner's Settings page or the Goblin settings sheet. */
async function chooseDictation(page: Page, audience: Audience): Promise<void> {
  const dictation = page.getByRole('radio', { name: 'Dictation', exact: true });
  if (audience === 'owner') await page.getByRole('link', { name: 'Settings', exact: true }).click();
  else await page.locator('#goblin-settings').click();
  // Voice message stays the default until the user chooses otherwise.
  await expect(page.getByRole('radio', { name: 'Voice message', exact: true })).toBeChecked();
  await page.locator('label').filter({ has: dictation }).click();
  await expect(dictation).toBeChecked();
  if (audience === 'owner') await page.goBack();
  else {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Settings', exact: true })).toBeHidden();
  }
  await waitForChatLease(page, audience === 'owner' ? '/app/' : '/goblin/');
  await expect(page.getByRole('button', { name: 'Dictate message', exact: true })).toBeEnabled();
}

/** Dictates the public sample until Done and returns its one transcription request, held. */
async function dictate(page: Page, held: HeldTranscription[], traffic: Traffic): Promise<Route> {
  const index = await page.evaluate(() => window.__ggVoiceCaptures.length);
  const count = held.length;
  const before = { ...traffic };
  await page.getByRole('button', { name: 'Dictate message', exact: true }).click();
  const done = page.getByRole('button', { name: 'Done dictating', exact: true });
  await expect(done).toBeFocused();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toHaveCount(0);
  await waitForAudio(page, index);
  // Dictating uploads nothing and creates no conversation or turn.
  expect(traffic).toEqual(before);
  await done.click();
  await expect.poll(() => held.length).toBe(count + 1);
  const { bytes, route } = held[count]!;
  // The request carries exactly the captured samples as canonical 16 kHz mono PCM WAV.
  const wav = canonicalWav(bytes);
  const capture = await page.evaluate((i) => {
    const { frames, sampleRate, chunks, stopped } = window.__ggVoiceCaptures[i]!;
    return { frames, sampleRate, sequence: chunks.length, stopped };
  }, index);
  expect(capture.stopped).toEqual({ sequence: capture.sequence, frames: capture.frames });
  expect(wav.frames).toBe(Math.round((capture.frames * 16_000) / capture.sampleRate));
  expect(wav.durationMs).toBeGreaterThanOrEqual(1_000);
  expect(traffic).toEqual({ ...before, transcriptions: before.transcriptions + 1 });
  return route;
}

for (const [audience, who] of [
  ['owner', 'Owner Chat'],
  ['goblin', 'Paired Goblin'],
] as const) {
  test(`${who} chooses Dictation in Settings, edits the transcript, and Send submits only that text`, async ({
    page,
    request,
  }) => {
    const chat = await openChat(page, request, audience);
    const reply = `Fixture reply to the ${who} edited dictation.`;
    await control(request, '/harness/script', {
      instanceId: chat.instanceId,
      turns: [{ matchPrompt: EDITED, finalText: reply }],
    });
    await chooseDictation(page, audience);
    const message = page.getByRole('textbox', { name: 'Message', exact: true });
    const transcription = await dictate(page, chat.held, chat.traffic);
    await expect(page.getByText('Transcribing your dictation…')).toBeVisible();
    await transcription.fulfill({
      json: { text: ` ${DICTATED} `, route: 'local' } satisfies VoiceTranscription,
    });
    // Editable text with the caret after it; nothing is uploaded, created or sent.
    await expect(message).toHaveValue(DICTATED);
    await expect(message).toBeFocused();
    await expect(
      page.getByText('Dictated text added to your message. Transcribed on this gateway.'),
    ).toBeAttached();
    await page.keyboard.type(EDITED.slice(DICTATED.length));
    await expect(message).toHaveValue(EDITED);
    expect(chat.traffic).toEqual({ uploads: 0, conversations: 0, turns: 0, transcriptions: 1 });
    await expect(page.getByRole('button', { name: 'Send message', exact: true })).toHaveAttribute(
      'aria-disabled',
      'false',
    );
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(page.locator('[data-chat-reply]')).toContainText(reply);
    await expect(message).toHaveValue('');
    // The successful Send leaves with the dictated text; focus returns to the message box.
    await expect(page.getByRole('button', { name: 'Send message', exact: true })).toHaveCount(0);
    await expect(message).toBeFocused();
    expect(chat.traffic).toMatchObject({ uploads: 0, turns: 1, transcriptions: 1 });
    const harness = await control(request, '/harness/requests', { instanceId: chat.instanceId });
    expect(harness['started']).toHaveLength(1);
    const conversations = (await (
      await request.get(`${chat.url}/chat/conversations`, { headers: chat.headers })
    ).json()) as { items: ChatConversation[] };
    expect(conversations.items).toHaveLength(1);
    const history = (await (
      await request.get(`${chat.url}/chat/conversations/${conversations.items[0]!.id}/turns`, {
        headers: chat.headers,
      })
    ).json()) as { items: ChatTurn[] };
    expect(history.items).toHaveLength(1);
    expect(history.items[0]).toMatchObject({ runStatus: 'succeeded', response: { reply } });
    expect(history.items[0]!.input).toEqual({ kind: 'text', text: EDITED });
  });
}

test('Paired Goblin dictation discarded while transcribing, then refused, retries and sends nothing and keeps the drafts', async ({
  page,
  request,
}) => {
  const chat = await openChat(page, request, 'goblin');
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  const sendButton = page.getByRole('button', { name: 'Send message', exact: true });
  const recordings = page.getByRole('list', { name: 'Voice recordings' }).getByRole('listitem');
  // In the default Voice message mode, one finished clip is kept as a voice draft, not uploaded.
  await waitForChatLease(page, '/goblin/');
  const record = page.getByRole('button', { name: 'Record voice message', exact: true });
  await expect(record).toBeEnabled();
  const index = await page.evaluate(() => window.__ggVoiceCaptures.length);
  await record.click();
  await waitForAudio(page, index);
  await page.getByRole('button', { name: 'Done recording', exact: true }).click();
  await expect(recordings).toHaveCount(1);
  const clip = await playbackBytes(page, 0);
  await chooseDictation(page, 'goblin');
  await expect(recordings).toHaveCount(1);
  // × while transcribing keeps nothing from that dictation, even when its answer arrives late.
  const abandoned = await dictate(page, chat.held, chat.traffic);
  await expect(page.getByText('Transcribing your dictation…')).toBeVisible();
  // The kept clip would otherwise be sendable: Send does nothing while dictating.
  await expect(sendButton).toHaveAttribute('aria-disabled', 'true');
  await sendButton.click({ force: true });
  await page.getByRole('button', { name: 'Discard dictation', exact: true }).click();
  await page
    .getByRole('alertdialog')
    .getByRole('button', { name: 'Confirm delete dictation', exact: true })
    .click();
  await expect(message).toBeFocused();
  await abandoned
    .fulfill({ json: { text: 'Late fixture words', route: 'local' } satisfies VoiceTranscription })
    .catch(() => undefined);
  // A refused transcription is reported once, with no retry action and no automatic retry.
  const refused = await dictate(page, chat.held, chat.traffic);
  await refused.fulfill({
    status: 429,
    json: {
      code: 'CHAT_AUDIO_BUSY',
      message: 'Synthetic fixture: another transcription is running.',
    },
  });
  const recovery = page.getByRole('group', { name: 'Dictation recovery', exact: true });
  await expect(recovery).toBeFocused();
  await expect(recovery).toContainText('Nothing was sent.');
  await expect(recovery.getByRole('button')).toHaveCount(0);
  // Both drafts are as they were: the empty message and the same retained clip.
  await expect(message).toHaveValue('');
  await expect(page.getByText('Late fixture words')).toHaveCount(0);
  await expect(recordings).toHaveCount(1);
  expect(await playbackBytes(page, 0)).toEqual(clip);
  expect(chat.held).toHaveLength(2);
  expect(chat.traffic).toEqual({ uploads: 0, conversations: 0, turns: 0, transcriptions: 2 });
});
