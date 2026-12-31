import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  LoopDefinitionSchema,
  type ChatAudioUpload,
  type ChatConversation,
  type ChatPairingCreated,
  type ChatSession,
  type ChatTurn,
} from '@graphgoblin/contracts';
import { createSystemChatDefinition, enableChatAudio } from '@graphgoblin/domain';
import { chromium, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { control, expect, test } from './fixtures.js';

const fixtureDirectory = resolve('e2e/fixtures/hands-free');
const sampleRate = 16_000;
const leadingFrames = sampleRate;
const trailingFrames = 15 * sampleRate;
const question = 'Synthetic hands-free question (fake gateway STT)';

interface BrowserEvidence {
  getUserMediaCalls: number;
  frames: number;
  chunks: number;
  workletNodes: number;
  audioContexts: number;
  workletContextIds: number[];
  addModuleContextIds: number[];
  addModuleFailures: string[];
}
declare global {
  interface Window {
    __handsFreeEvidence: BrowserEvidence;
  }
}

function inspectWav(bytes: Buffer): { frames: number; pcm: Buffer } {
  expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
  expect(bytes.readUInt32LE(4)).toBe(bytes.length - 8);
  expect(bytes.subarray(8, 16).toString()).toBe('WAVEfmt ');
  expect(bytes.readUInt32LE(16)).toBe(16);
  expect(bytes.readUInt16LE(20)).toBe(1);
  expect(bytes.readUInt16LE(22)).toBe(1);
  expect(bytes.readUInt32LE(24)).toBe(sampleRate);
  expect(bytes.readUInt16LE(32)).toBe(2);
  expect(bytes.readUInt16LE(34)).toBe(16);
  expect(bytes.subarray(36, 40).toString()).toBe('data');
  expect(bytes.readUInt32LE(40)).toBe(bytes.length - 44);
  return { frames: (bytes.length - 44) / 2, pcm: bytes.subarray(44) };
}

function sourcePcm(bytes: Buffer): Buffer {
  expect(bytes.subarray(0, 4).toString()).toBe('RIFF');
  expect(bytes.subarray(8, 12).toString()).toBe('WAVE');
  let format = false;
  let pcm: Buffer | undefined;
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const id = bytes.toString('ascii', offset, offset + 4);
    const size = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    expect(start + size).toBeLessThanOrEqual(bytes.length);
    if (id === 'fmt ') {
      expect(bytes.readUInt16LE(start)).toBe(1);
      expect(bytes.readUInt16LE(start + 2)).toBe(1);
      expect(bytes.readUInt32LE(start + 4)).toBe(sampleRate);
      expect(bytes.readUInt16LE(start + 14)).toBe(16);
      format = true;
    }
    if (id === 'data') pcm = bytes.subarray(start, start + size);
    offset = start + size + (size % 2);
  }
  expect(format).toBe(true);
  expect(pcm).toBeDefined();
  expect(pcm!.length % 2).toBe(0);
  return pcm!;
}

function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(pcm.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function paddedFixture(
  name: string,
): Promise<{ path: string; bytes: Buffer; source: Buffer; cleanup(): Promise<void> }> {
  const source = await readFile(join(fixtureDirectory, `${name}.wav`));
  const pcm = sourcePcm(source);
  const bytes = wav(
    Buffer.concat([Buffer.alloc(leadingFrames * 2), pcm, Buffer.alloc(trailingFrames * 2)]),
  );
  const directory = await mkdtemp(join(tmpdir(), 'gg-hands-free-'));
  const path = join(directory, 'synthetic.wav');
  await writeFile(path, bytes);
  return { path, bytes, source, cleanup: () => rm(directory, { recursive: true, force: true }) };
}

async function openSyntheticBrowser(file: string): Promise<{ browser: Browser; page: Page }> {
  const browser = await chromium.launch({
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      `--use-file-for-fake-audio-capture=${file}`,
    ],
  });
  const context = await browser.newContext({
    permissions: ['microphone'],
    serviceWorkers: 'allow',
  });
  const page = await context.newPage();
  await page.addInitScript(() => {
    const evidence: BrowserEvidence = {
      getUserMediaCalls: 0,
      frames: 0,
      chunks: 0,
      workletNodes: 0,
      audioContexts: 0,
      workletContextIds: [],
      addModuleContextIds: [],
      addModuleFailures: [],
    };
    window.__handsFreeEvidence = evidence;
    const contextIds = new WeakMap<BaseAudioContext, number>();
    const NativeContext = window.AudioContext;
    window.AudioContext = class extends NativeContext {
      constructor(options?: AudioContextOptions) {
        super(options);
        const id = ++evidence.audioContexts;
        contextIds.set(this, id);
        const nativeAddModule = this.audioWorklet.addModule.bind(this.audioWorklet);
        Object.defineProperty(this.audioWorklet, 'addModule', {
          configurable: true,
          value: (...args: Parameters<AudioWorklet['addModule']>) => {
            evidence.addModuleContextIds.push(id);
            return nativeAddModule(...args).catch((error: unknown) => {
              evidence.addModuleFailures.push(error instanceof Error ? error.name : String(error));
              throw error;
            });
          },
        });
      }
    };
    const nativeMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
      configurable: true,
      value: (constraints: MediaStreamConstraints) => {
        evidence.getUserMediaCalls++;
        return nativeMedia(constraints);
      },
    });
    const NativeNode = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends NativeNode {
      constructor(context: BaseAudioContext, name: string, options?: AudioWorkletNodeOptions) {
        super(context, name, options);
        if (name !== 'goblin-hands-free-pcm') return;
        evidence.workletNodes++;
        evidence.workletContextIds.push(contextIds.get(context) ?? -1);
        this.port.addEventListener('message', ({ data }: MessageEvent<unknown>) => {
          if (!data || typeof data !== 'object') return;
          const message = data as { type?: unknown; samples?: unknown };
          if (message.type === 'chunk' && message.samples instanceof ArrayBuffer) {
            evidence.chunks++;
            evidence.frames += message.samples.byteLength / Float32Array.BYTES_PER_ELEMENT;
          }
        });
      }
    };
  });
  return { browser, page };
}

const normalizer = `
const fs = require('node:fs');
let input = '';
process.stdin.on('data', part => input += part);
process.stdin.on('end', () => {
  const payload = JSON.parse(input).invocation.trigger.payload.input;
  if (payload.kind !== 'audio') throw new Error('Synthetic hands-free test expected audio');
  const wav = fs.readFileSync(payload.audio.path);
  if (wav.toString('ascii', 0, 4) !== 'RIFF' || wav.readUInt32LE(24) !== 16000 ||
      wav.readUInt16LE(22) !== 1 || wav.readUInt16LE(34) !== 16)
    throw new Error('Noncanonical hands-free audio');
  console.log(JSON.stringify({ text: 'Synthetic hands-free question (fake gateway STT)' }));
});
`;

async function openPairedChat(page: Page, request: APIRequestContext, scriptedTurns = 1) {
  const instance = await control(request, '/apps', {
    requireApiKey: true,
    env: { GG_GOBLIN_DIST: resolve('dist-goblin') },
  });
  const url = String(instance['url']);
  const ownerHeaders = { authorization: `Bearer ${String(instance['token'])}` };
  const sessionResponse = await request.get(`${url}/chat/session`, { headers: ownerHeaders });
  expect(sessionResponse.status()).toBe(200);
  const session = (await sessionResponse.json()) as ChatSession;
  const definition = enableChatAudio(
    createSystemChatDefinition({ name: 'Synthetic hands-free browser fixture', harness: 'codex' }),
    {
      id: 'chat-normalize',
      kind: 'script',
      label: 'Fake fixture STT',
      ui: { x: 160, y: 0 },
      config: {
        command: process.execPath,
        args: ['-e', normalizer],
        cwd: 'workspace',
        stdin: 'thread',
        stdout: 'last-output',
      },
    },
  );
  expect(
    (
      await request.put(`${url}/loops/${session.systemLoopId!}/draft`, {
        headers: ownerHeaders,
        data: { definition: LoopDefinitionSchema.parse(definition) },
      })
    ).status(),
  ).toBe(200);
  expect(
    (
      await request.post(`${url}/loops/${session.systemLoopId!}/publish`, { headers: ownerHeaders })
    ).status(),
  ).toBe(200);
  await control(request, '/harness/script', {
    instanceId: instance['instanceId'],
    turns: Array.from({ length: scriptedTurns }, () => ({
      matchPrompt: question,
      finalText: 'A tablespoon has three teaspoons.',
    })),
  });
  await page.context().route('**/chat/session', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    if (!response.ok()) return route.fulfill({ response });
    const actual = (await response.json()) as ChatSession;
    return route.fulfill({
      response,
      json: {
        ...actual,
        readiness: { ...actual.readiness, audio: { ready: true } },
        voice: {
          ready: true,
          route: 'local',
          cloudFallbackAllowed: false,
          message: 'Synthetic browser test: gateway STT is a fixture.',
        },
      },
    });
  });
  const pairing = await request.post(`${url}/chat/pairings`, { headers: ownerHeaders, data: {} });
  expect(pairing.status()).toBe(201);
  const { code } = (await pairing.json()) as ChatPairingCreated;
  await page.goto(`${url}/goblin/#pair=${encodeURIComponent(code)}`);
  await page.getByRole('button', { name: 'Pair this browser instead' }).click();
  await page.getByLabel('Device name', { exact: true }).fill('Synthetic hands-free browser');
  await page.getByRole('button', { name: 'Pair this browser', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Set up your microphone' })
    .getByRole('button', { name: 'Not now' })
    .click();
  await expect(page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const scope = new URL('/goblin/', location.origin).href;
        const { held = [] } = await navigator.locks.query();
        return held.some(
          (lock) => lock.name === `graphgoblin-chat-update-v1:${scope}` && lock.mode === 'shared',
        );
      }),
    )
    .toBe(true);
  return { url, instanceId: instance['instanceId'] };
}

async function observeTraffic(page: Page) {
  const traffic = {
    uploads: 0,
    turns: 0,
    bytes: [] as Buffer[],
    urls: [] as string[],
    logs: [] as string[],
    leakedText: false,
  };
  page.on('console', (message) => traffic.logs.push(message.text()));
  page.on('pageerror', (error) => traffic.logs.push(error.message));
  page.on('request', (sent) => {
    traffic.urls.push(sent.url());
    if (sent.method() !== 'POST') return;
    const path = new URL(sent.url()).pathname;
    if (path === '/chat/audio') traffic.uploads++;
    if (/^\/chat\/conversations\/[^/]+\/turns$/.test(path)) traffic.turns++;
    if (
      path.startsWith('/chat/') &&
      path !== '/chat/audio' &&
      /hey goblin|how many teaspoons|hey global|hey gobbling|the goblin/i.test(
        sent.postData() ?? '',
      )
    )
      traffic.leakedText = true;
  });
  await page.route('**/chat/audio', async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(request.headers()['content-type']).toBe('audio/wav');
    expect(request.headers()['idempotency-key']).toMatch(/^[a-f0-9-]{36}$/);
    const bytes = request.postDataBuffer()!;
    inspectWav(bytes);
    expect(request.headers()['x-content-sha256']).toBe(
      createHash('sha256').update(bytes).digest('hex'),
    );
    traffic.bytes.push(Buffer.from(bytes));
    const response = await route.fetch();
    expect(response.status()).toBe(201);
    const audio = (await response.json()) as ChatAudioUpload;
    expect(audio.bytes).toBe(bytes.length);
    await route.fulfill({ response });
  });
  return traffic;
}

async function enable(page: Page): Promise<void> {
  const region = page.getByRole('region', { name: 'Hands-free' });
  await expect(region).toContainText('Hands-free: Off');
  expect(await page.evaluate(() => window.__handsFreeEvidence.getUserMediaCalls)).toBe(0);
  await region.getByRole('button', { name: 'Enable hands-free' }).click();
  await expect(region).toContainText('Waiting for “Hey Goblin”', { timeout: 120_000 });
  await expect
    .poll(() => page.evaluate(() => window.__handsFreeEvidence.getUserMediaCalls))
    .toBe(1);
}

/** Independent approximate waveform alignment against the source fixture, not model text. */
function bestStart(source: Buffer, uploaded: Buffer): { frame: number; correlation: number } {
  const a = inspectWav(source);
  const b = inspectWav(uploaded);
  let best = { frame: -1, correlation: -1 };
  const comparisonFrames = Math.min(6400, b.frames);
  for (let start = 0; start + comparisonFrames <= a.frames; start += 16) {
    let dot = 0,
      left = 0,
      right = 0;
    for (let offset = 0; offset < comparisonFrames; offset += 16) {
      const x = a.pcm.readInt16LE((start + offset) * 2);
      const y = b.pcm.readInt16LE(offset * 2);
      dot += x * y;
      left += x * x;
      right += y * y;
    }
    const correlation = dot / Math.sqrt(left * right || 1);
    if (correlation > best.correlation) best = { frame: start, correlation };
  }
  return best;
}

test('real local wake engine sends one request-only canonical WAV and admitted turn', async ({
  request,
}, testInfo) => {
  test.setTimeout(180_000);
  const fixture = await paddedFixture('no-pause');
  const { browser, page } = await openSyntheticBrowser(fixture.path);
  try {
    const traffic = await observeTraffic(page);
    const { url, instanceId } = await openPairedChat(page, request);
    await enable(page);
    await expect.poll(() => traffic.uploads, { timeout: 45_000 }).toBe(1);
    await expect(page.locator('[data-chat-reply] p')).toContainText(
      'A tablespoon has three teaspoons.',
      { timeout: 45_000 },
    );
    expect(traffic.uploads).toBe(1);
    expect(traffic.turns).toBe(1);
    expect(traffic.bytes).toHaveLength(1);
    expect(traffic.leakedText).toBe(false);
    expect(traffic.logs.some((message) => /hey goblin|how many teaspoons/i.test(message))).toBe(
      false,
    );
    expect(
      traffic.urls
        .filter((item) => /^https?:/.test(item))
        .every((item) => new URL(item).origin === new URL(url).origin),
    ).toBe(true);
    expect(
      await page.evaluate(() =>
        Object.values(localStorage).some((value) => /hey goblin|how many teaspoons/i.test(value)),
      ),
    ).toBe(false);
    const captured = traffic.bytes[0]!;
    const parsed = inspectWav(captured);
    expect(parsed.frames).toBeGreaterThan(15_000);
    expect(parsed.frames).toBeLessThan(120_000);
    const source = wav(Buffer.concat([Buffer.alloc(leadingFrames * 2), sourcePcm(fixture.source)]));
    const aligned = bestStart(source, captured);
    expect(aligned.correlation).toBeGreaterThan(0.5);
    // The no-pause fixture's qualified Goblin.end is at source frame 10,080;
    // this bound excludes its wake words and retains the first request phoneme.
    expect(aligned.frame).toBeGreaterThan(leadingFrames + 9_000);
    expect(aligned.frame).toBeLessThan(leadingFrames + 11_000);
    expect(aligned.frame + parsed.frames).toBeGreaterThan(leadingFrames + 38_000);
    const harness = await control(request, '/harness/requests', { instanceId });
    expect(harness['started']).toHaveLength(1);
    const credentials = await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('graphgoblin.goblin.device.v1')!) as {
          deviceToken: string;
        },
    );
    const headers = { authorization: `Bearer ${credentials.deviceToken}` };
    const conversations = (await (
      await request.get(`${url}/chat/conversations`, { headers })
    ).json()) as { items: ChatConversation[] };
    expect(conversations.items).toHaveLength(1);
    const turns = (await (
      await request.get(`${url}/chat/conversations/${conversations.items[0]!.id}/turns`, {
        headers,
      })
    ).json()) as { items: ChatTurn[] };
    expect(turns.items).toHaveLength(1);
    expect(turns.items[0]).toMatchObject({
      runStatus: 'succeeded',
      input: { kind: 'audio' },
      inputTranscript: question,
    });
    const output = process.env['GG_HANDS_FREE_CAPTURE_DIR'];
    if (output) {
      await mkdir(output, { recursive: true });
      const digest = createHash('sha256').update(captured).digest('hex');
      const path = join(output, `synthetic-question-upload-${digest.slice(0, 12)}.wav`);
      try {
        await writeFile(path, captured, { flag: 'wx' });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        expect(await readFile(path)).toEqual(captured);
      }
    }
    await testInfo.attach('hands-free-synthetic-waveform', {
      body: JSON.stringify(
        {
          sourceSha256: createHash('sha256').update(fixture.source).digest('hex'),
          uploadedSha256: createHash('sha256').update(captured).digest('hex'),
          alignment: aligned,
          frames: parsed.frames,
          uploads: traffic.uploads,
          turns: traffic.turns,
          runs: (harness['started'] as unknown[]).length,
          note: 'Real browser local Vosk/fvad/AudioWorklet and API; fake microphone file, STT and reply. No Pi evidence.',
        },
        null,
        2,
      ),
      contentType: 'application/json',
    });
    const region = page.getByRole('region', { name: 'Hands-free' });
    await region.getByRole('button', { name: 'Mute hands-free' }).click();
    await expect(region).toContainText('Hands-free: Muted');
    const calls = await page.evaluate(() => window.__handsFreeEvidence.getUserMediaCalls);
    await page.reload();
    await expect(page.getByRole('region', { name: 'Hands-free' })).toContainText(
      'Hands-free: Muted',
    );
    expect(await page.evaluate(() => window.__handsFreeEvidence.getUserMediaCalls)).toBe(0);
    expect(calls).toBeGreaterThanOrEqual(1);
    await expect
      .poll(() => page.evaluate(() => Boolean(navigator.serviceWorker.controller)))
      .toBe(true);
    await page.context().unroute('**/chat/session');
    await page.context().setOffline(true);
    await page.reload({ waitUntil: 'domcontentloaded' });
    const offlineAssets = await page.evaluate(async () => {
      const names = ['model.tar.gz', 'fvad.js', 'fvad.wasm'];
      return Promise.all(
        names.map(async (name) => {
          const response = await fetch(`/goblin/hands-free/v1/${name}`);
          return { name, ok: response.ok, bytes: (await response.arrayBuffer()).byteLength };
        }),
      );
    });
    expect(offlineAssets).toEqual([
      { name: 'model.tar.gz', ok: true, bytes: 41_184_738 },
      { name: 'fvad.js', ok: true, bytes: 14_922 },
      { name: 'fvad.wasm', ok: true, bytes: 20_569 },
    ]);
  } finally {
    await browser.close();
    await fixture.cleanup();
  }
});

test('real local engine rearms after reply and sends a second request once', async ({
  request,
}, testInfo) => {
  test.setTimeout(180_000);
  const fixture = await paddedFixture('no-pause');
  const { browser, page } = await openSyntheticBrowser(fixture.path);
  const traffic = await observeTraffic(page);
  try {
    const { url, instanceId } = await openPairedChat(page, request, 2);
    await enable(page);
    const region = page.getByRole('region', { name: 'Hands-free' });
    const replies = page.locator('[data-chat-reply] p').filter({
      hasText: 'A tablespoon has three teaspoons.',
    });
    await expect.poll(() => traffic.uploads, { timeout: 45_000 }).toBe(1);
    await expect(replies).toHaveCount(1, { timeout: 45_000 });
    await expect(region).toContainText('Waiting for “Hey Goblin”', { timeout: 45_000 });
    await expect
      .poll(() => page.evaluate(() => window.__handsFreeEvidence.getUserMediaCalls), {
        timeout: 45_000,
      })
      .toBeGreaterThanOrEqual(2);
    await expect.poll(() => traffic.uploads, { timeout: 45_000 }).toBe(2);
    await expect(replies).toHaveCount(2, { timeout: 45_000 });
    await region.getByRole('button', { name: 'Mute hands-free' }).click();
    await expect(region).toContainText('Hands-free: Muted');
    expect(traffic.uploads).toBe(2);
    expect(traffic.turns).toBe(2);
    expect(traffic.bytes).toHaveLength(2);
    expect(
      await page.evaluate(() => window.__handsFreeEvidence.workletNodes),
    ).toBeGreaterThanOrEqual(2);
    const audio = await page.evaluate(() => window.__handsFreeEvidence);
    expect(audio.audioContexts).toBe(1);
    expect(audio.workletContextIds.length).toBeGreaterThanOrEqual(2);
    expect(audio.workletContextIds.every((id) => id === 1)).toBe(true);
    // A retained AudioContext owns one processor registration across every re-arm.
    expect(audio.addModuleContextIds).toEqual([1]);
    expect(audio.addModuleFailures).toEqual([]);
    expect(traffic.leakedText).toBe(false);
    expect(traffic.logs.some((message) => /hey goblin|how many teaspoons/i.test(message))).toBe(
      false,
    );
    expect(
      traffic.urls
        .filter((item) => /^https?:/.test(item))
        .every((item) => new URL(item).origin === new URL(url).origin),
    ).toBe(true);
    const source = wav(Buffer.concat([Buffer.alloc(leadingFrames * 2), sourcePcm(fixture.source)]));
    const alignment = traffic.bytes.map((bytes) => {
      const { frames } = inspectWav(bytes);
      const match = bestStart(source, bytes);
      expect(match.correlation).toBeGreaterThan(0.5);
      expect(match.frame).toBeGreaterThan(leadingFrames + 9_000);
      expect(match.frame).toBeLessThan(leadingFrames + 11_000);
      expect(match.frame + frames).toBeGreaterThan(leadingFrames + 38_000);
      return { ...match, frames, sha256: createHash('sha256').update(bytes).digest('hex') };
    });
    const harness = await control(request, '/harness/requests', { instanceId });
    expect(harness['started']).toHaveLength(2);
    const credentials = await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem('graphgoblin.goblin.device.v1')!) as {
          deviceToken: string;
        },
    );
    const headers = { authorization: `Bearer ${credentials.deviceToken}` };
    const conversations = (await (
      await request.get(`${url}/chat/conversations`, { headers })
    ).json()) as { items: ChatConversation[] };
    expect(conversations.items).toHaveLength(1);
    const turns = (await (
      await request.get(`${url}/chat/conversations/${conversations.items[0]!.id}/turns`, {
        headers,
      })
    ).json()) as { items: ChatTurn[] };
    expect(turns.items).toHaveLength(2);
    for (const turn of turns.items)
      expect(turn).toMatchObject({
        runStatus: 'succeeded',
        input: { kind: 'audio' },
        inputTranscript: question,
      });
    expect(turns.items[0]!.input).not.toEqual(turns.items[1]!.input);
    const output = process.env['GG_HANDS_FREE_CAPTURE_DIR'];
    if (output) {
      await mkdir(output, { recursive: true });
      for (const [index, bytes] of traffic.bytes.entries()) {
        const path = join(
          output,
          `rearm-upload-${index + 1}-${alignment[index]!.sha256.slice(0, 12)}.wav`,
        );
        try {
          await writeFile(path, bytes, { flag: 'wx' });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
          expect(await readFile(path)).toEqual(bytes);
        }
      }
    }
    await testInfo.attach('hands-free-two-turn-waveforms', {
      body: JSON.stringify(
        {
          sourceSha256: createHash('sha256').update(fixture.source).digest('hex'),
          alignment,
          uploads: traffic.uploads,
          turns: traffic.turns,
          runs: (harness['started'] as unknown[]).length,
          note: 'Real browser local Vosk/fvad/AudioWorklet and API; synthetic file microphone, fake gateway STT and replies. No Pi evidence.',
        },
        null,
        2,
      ),
      contentType: 'application/json',
    });
  } finally {
    const observed = await page.evaluate(() => window.__handsFreeEvidence).catch(() => undefined);
    const evidence = {
      browser: observed,
      uploads: traffic.uploads,
      turns: traffic.turns,
      logs: traffic.logs,
    };
    await testInfo.attach('hands-free-rearm-browser-observation', {
      body: JSON.stringify(evidence, null, 2),
      contentType: 'application/json',
    });
    const output = process.env['GG_HANDS_FREE_CAPTURE_DIR'];
    const variant = process.env['GG_HANDS_FREE_REARM_VARIANT'];
    if (output && variant) {
      await mkdir(output, { recursive: true });
      await writeFile(
        join(output, `rearm-observation-${variant}.json`),
        JSON.stringify(evidence, null, 2),
      );
    }
    await browser.close();
    await fixture.cleanup();
  }
});

test('paired tabs lease one microphone and transfer it only after deliberate mute', async ({
  request,
}) => {
  test.setTimeout(180_000);
  const fixture = await paddedFixture('wake-only');
  const { browser, page } = await openSyntheticBrowser(fixture.path);
  try {
    const firstTraffic = await observeTraffic(page);
    const { url, instanceId } = await openPairedChat(page, request);
    const first = page.getByRole('region', { name: 'Hands-free' });
    await expect(first).toContainText('Hands-free: Off');
    expect(await page.evaluate(() => window.__handsFreeEvidence.getUserMediaCalls)).toBe(0);
    const secondPage = await page.context().newPage();
    await secondPage.addInitScript(() => {
      const evidence: BrowserEvidence = {
        getUserMediaCalls: 0,
        frames: 0,
        chunks: 0,
        workletNodes: 0,
        audioContexts: 0,
        workletContextIds: [],
        addModuleContextIds: [],
        addModuleFailures: [],
      };
      window.__handsFreeEvidence = evidence;
      const nativeMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      Object.defineProperty(navigator.mediaDevices, 'getUserMedia', {
        configurable: true,
        value: (constraints: MediaStreamConstraints) => {
          evidence.getUserMediaCalls++;
          return nativeMedia(constraints);
        },
      });
    });
    const secondTraffic = await observeTraffic(secondPage);
    await secondPage.goto(`${url}/goblin/`);
    const second = secondPage.getByRole('region', { name: 'Hands-free' });
    await enable(secondPage);
    // Consent stored for the device must not activate an already open peer tab.
    await expect(first).toContainText('Hands-free: Paused');
    expect(await page.evaluate(() => window.__handsFreeEvidence.getUserMediaCalls)).toBe(0);
    await first.getByRole('button', { name: 'Resume hands-free' }).click();
    await expect(first).toContainText('Unavailable', { timeout: 120_000 });
    await expect(first).toContainText('Another tab or microphone control is using the microphone.');
    expect(await page.evaluate(() => window.__handsFreeEvidence.getUserMediaCalls)).toBe(0);
    await expect(second).toContainText('Waiting for “Hey Goblin”');
    await second.getByRole('button', { name: 'Mute hands-free' }).click();
    await expect(second).toContainText('Hands-free: Muted');
    await expect(first).toContainText('Hands-free: Muted');
    await first.getByRole('button', { name: 'Resume hands-free' }).click();
    await expect(first).toContainText('Waiting for “Hey Goblin”', { timeout: 120_000 });
    expect(await page.evaluate(() => window.__handsFreeEvidence.getUserMediaCalls)).toBe(1);
    await expect(second).toContainText('Hands-free: Paused');
    expect(await secondPage.evaluate(() => window.__handsFreeEvidence.getUserMediaCalls)).toBe(1);
    expect(firstTraffic.uploads + secondTraffic.uploads).toBe(0);
    expect(firstTraffic.turns + secondTraffic.turns).toBe(0);
    const harness = await control(request, '/harness/requests', { instanceId });
    expect(harness['started']).toHaveLength(0);
    await first.getByRole('button', { name: 'Mute hands-free' }).click();
  } finally {
    await browser.close();
    await fixture.cleanup();
  }
});

for (const name of ['wake-only', 'near-global', 'near-gobbling', 'near-the'] as const) {
  test(`real local detector rejects ${name} without upload, turn or run`, async ({ request }) => {
    test.setTimeout(180_000);
    const fixture = await paddedFixture(name);
    const { browser, page } = await openSyntheticBrowser(fixture.path);
    try {
      const traffic = await observeTraffic(page);
      const { url, instanceId } = await openPairedChat(page, request);
      await enable(page);
      const through = leadingFrames + sourcePcm(fixture.source).length / 2 + 3 * sampleRate;
      await expect
        .poll(() => page.evaluate(() => window.__handsFreeEvidence.frames), { timeout: 35_000 })
        .toBeGreaterThanOrEqual(through);
      expect(traffic.uploads).toBe(0);
      expect(traffic.turns).toBe(0);
      expect(traffic.leakedText).toBe(false);
      expect(
        traffic.logs.some((message) =>
          /hey goblin|hey global|hey gobbling|the goblin/i.test(message),
        ),
      ).toBe(false);
      expect(
        traffic.urls
          .filter((item) => /^https?:/.test(item))
          .every((item) => new URL(item).origin === new URL(url).origin),
      ).toBe(true);
      expect(
        await page.evaluate(() =>
          Object.values(localStorage).some((value) =>
            /hey goblin|hey global|hey gobbling|the goblin/i.test(value),
          ),
        ),
      ).toBe(false);
      const harness = await control(request, '/harness/requests', { instanceId });
      expect(harness['started']).toHaveLength(0);
      const region = page.getByRole('region', { name: 'Hands-free' });
      await region.getByRole('button', { name: 'Mute hands-free' }).click();
      await expect(region).toContainText('Hands-free: Muted');
    } finally {
      await browser.close();
      await fixture.cleanup();
    }
  });
}
