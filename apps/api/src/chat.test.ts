import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_MAX_AUDIO_BYTES,
  CHAT_PROTOCOL,
  LoopDefinitionSchema,
  VOICE_NORMALIZER_COMMAND,
  type ChatConversation,
  type ChatDevice,
  type ChatPairingCreated,
  type ChatSession,
  type ChatTurn,
  type VoiceRouteInfo,
  type VoiceTranscription,
} from '@graphgoblin/contracts';
import { createSystemChatDefinition, enableChatAudio, readinessFailure } from '@graphgoblin/domain';
import { createTestApp, type TestApp } from './testing/test-app.js';
import { pairingBaseUrl } from './routes/chat.js';
import { normalizeChatMediaType } from './chat/media.js';
import { ChatError } from './chat/errors.js';
import { ChatAudioStoreError } from '@graphgoblin/infrastructure/fs';

let t: TestApp;
afterEach(async () => {
  await t?.close();
  vi.restoreAllMocks();
});
const headers = (token: string) => ({ authorization: `Bearer ${token}` });
const response = (reply: string) => ({ protocol: CHAT_PROTOCOL, reply });
function uploadAudio(payload: Buffer, contentType: string) {
  return t.app.inject({
    method: 'POST',
    url: '/chat/audio',
    headers: {
      'content-type': contentType,
      'idempotency-key': randomUUID(),
      'x-content-sha256': createHash('sha256').update(payload).digest('hex'),
    },
    payload,
  });
}
function canonicalWav(dataBytes = 2): Buffer {
  const bytes = Buffer.alloc(44 + dataBytes);
  bytes.write('RIFF', 0);
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16_000, 24);
  bytes.writeUInt32LE(32_000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(dataBytes, 40);
  bytes.writeInt16LE(1024, 44);
  return bytes;
}
async function conversation(token?: string): Promise<string> {
  const result = await t.app.inject({
    method: 'POST',
    url: '/chat/conversations',
    payload: {},
    ...(token ? { headers: headers(token) } : {}),
  });
  expect(result.statusCode, result.body).toBe(201);
  return result.json<ChatConversation>().id;
}
async function send(id: string, text = 'Hello', requestId = randomUUID(), token?: string) {
  return t.app.inject({
    method: 'POST',
    url: `/chat/conversations/${id}/turns`,
    payload: { requestId, input: { kind: 'text', text } },
    ...(token ? { headers: headers(token) } : {}),
  });
}
async function gateway() {
  const binding = await t.container.repos.chat.getBinding({
    ownerId: 'local',
    audienceKey: 'gateway',
  });
  expect(binding).toBeDefined();
  return binding!.loopId;
}
async function pair(ownerToken: string, label = 'Desk') {
  const created = await t.app.inject({
    method: 'POST',
    url: '/chat/pairings',
    headers: headers(ownerToken),
    payload: {},
  });
  expect(created.statusCode, created.body).toBe(201);
  const pairing = created.json<ChatPairingCreated>();
  const token = `ggd_${randomBytes(32).toString('base64url')}`;
  const claim = { code: pairing.code, claimId: randomUUID(), deviceToken: token, label };
  const claimed = await t.app.inject({
    method: 'POST',
    url: '/chat/pairings/claim',
    payload: claim,
  });
  expect(claimed.statusCode, claimed.body).toBe(200);
  return { pairing, token, claim, device: claimed.json<{ deviceId: string; label: string }>() };
}
async function audioDefinition(invalid = false) {
  const id = await gateway();
  const def = enableChatAudio(
    createSystemChatDefinition({ name: 'Audio chat', harness: 'codex' }),
    {
      id: 'chat-normalize',
      kind: 'script',
      label: 'Normalize',
      ui: { x: 160, y: 0 },
      config: {
        command: process.execPath,
        args: [
          '-e',
          `let body='';process.stdin.on('data',x=>body+=x);process.stdin.on('end',()=>{const t=JSON.parse(body),i=t.invocation.trigger.payload.input;console.log(JSON.stringify(${invalid ? '{bad:true}' : "{text:i.kind==='text'?i.text:require('node:fs').readFileSync(i.audio.path,'utf8')}"}));});`,
        ],
        cwd: 'workspace',
        stdin: 'thread',
        stdout: 'last-output',
      },
    },
  );
  expect(
    (
      await t.app.inject({
        method: 'PUT',
        url: `/loops/${id}/draft`,
        payload: { definition: LoopDefinitionSchema.parse(def) },
      })
    ).statusCode,
  ).toBe(200);
  const published = await t.app.inject({ method: 'POST', url: `/loops/${id}/publish` });
  expect(published.statusCode, published.body).toBe(200);
  return id;
}

const READY_LOCAL: VoiceRouteInfo = {
  ready: true,
  route: 'local',
  cloudFallbackAllowed: false,
  message: 'Local transcription on the gateway; audio stays here.',
};
function transcribeAudio(payload: Buffer, contentType = 'audio/wav', token?: string) {
  return t.app.inject({
    method: 'POST',
    url: '/chat/audio/transcribe',
    headers: { 'content-type': contentType, ...(token ? headers(token) : {}) },
    payload,
  });
}
async function deviceLoop(deviceId: string) {
  const binding = await t.container.repos.chat.getBinding({
    ownerId: 'local',
    audienceKey: `device:${deviceId}`,
  });
  expect(binding).toBeDefined();
  return binding!.loopId;
}
/** Publishes the guided voice preset pinned to the live owner config unless one is given. */
async function voiceDefinition(options: { loopId?: string; owner?: string; config?: string } = {}) {
  const id = options.loopId ?? (await gateway());
  const auth = options.owner ? headers(options.owner) : {};
  const config = options.config ?? JSON.stringify(await t.container.voice.config('local'));
  const name = (await t.container.repos.loops.getLoop(id))!.name;
  const def = enableChatAudio(createSystemChatDefinition({ name, harness: 'codex' }), {
    id: 'chat-normalize',
    kind: 'script',
    label: 'Normalize voice',
    ui: { x: 160, y: 0 },
    config: {
      command: VOICE_NORMALIZER_COMMAND,
      args: [],
      cwd: 'workspace',
      stdin: 'thread',
      stdout: 'last-output',
      env: { GG_VOICE_CONFIG: config },
      timeoutSeconds: 125,
    },
  });
  const saved = await t.app.inject({
    method: 'PUT',
    url: `/loops/${id}/draft`,
    headers: auth,
    payload: { definition: LoopDefinitionSchema.parse(def) },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const published = await t.app.inject({
    method: 'POST',
    url: `/loops/${id}/publish`,
    headers: auth,
  });
  expect(published.statusCode, published.body).toBe(200);
  return id;
}
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}
function draftFiles() {
  return readdir(`${t.dataDir}/voice/transcriptions`).catch((): string[] => []);
}
/** A real loopback request whose body and early close the test controls; inject cannot. */
async function openTranscription(length: number, token?: string) {
  const base = await t.app.listen({ host: '127.0.0.1', port: 0 });
  const request = httpRequest(new URL('/chat/audio/transcribe', base), {
    method: 'POST',
    agent: false,
    headers: {
      'content-type': 'audio/wav',
      'content-length': length,
      ...(token ? headers(token) : {}),
    },
  });
  const done = new Promise<{ status: number; body: string }>((resolve, reject) => {
    request.once('error', reject);
    request.once('response', (incoming) => {
      let body = '';
      incoming.setEncoding('utf8');
      incoming.on('data', (chunk: string) => {
        body += chunk;
      });
      incoming.once('end', () => resolve({ status: incoming.statusCode ?? 0, body }));
    });
  });
  return { request, done };
}
/**
 * Starts one real dictation upload and applies `change` once admission has authenticated it and
 * read its published loop, while the body is still incomplete. Returns the completed response.
 */
async function changedDuringUpload(change: () => Promise<unknown>, token?: string) {
  const admitted = deferred();
  vi.spyOn(t.container.voice, 'route').mockImplementation(() => {
    admitted.resolve();
    return Promise.resolve(READY_LOCAL);
  });
  const wav = canonicalWav();
  const open = await openTranscription(wav.length, token);
  open.request.write(wav.subarray(0, 20));
  await admitted.promise;
  await change();
  open.request.end(wav.subarray(20));
  return open.done;
}

describe('off-turn dictation transcription route', () => {
  it('returns the configured transcript as editable text and persists no turn, run or upload', async () => {
    t = await createTestApp();
    await voiceDefinition();
    vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    const session = (await t.app.inject('/chat/session')).json<ChatSession>();
    expect(session.voice).toMatchObject({ ready: true, route: 'local' });
    const text = '  Dictated draft, kept exactly for editing. ';
    const transcribe = vi
      .spyOn(t.container.voice, 'transcribe')
      .mockResolvedValue({ text, route: 'local' });
    const persistence = [
      vi.spyOn(t.container.repos.chat, 'createConversation'),
      vi.spyOn(t.container.repos.chat, 'beginUpload'),
      vi.spyOn(t.container.repos.chat, 'reserveAudio'),
      vi.spyOn(t.container.manager, 'startRun'),
    ];
    const wav = canonicalWav();
    const result = await transcribeAudio(wav);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toEqual({ text, route: 'local' });
    expect(result.headers['cache-control']).toBe('no-store');
    expect(transcribe).toHaveBeenCalledTimes(1);
    const [ownerId, audio, signal] = transcribe.mock.calls[0]!;
    expect(ownerId).toBe('local');
    expect(Buffer.from(audio)).toEqual(wav);
    expect(signal.aborted).toBe(false);
    for (const type of ['audio/x-wav', 'audio/wav;codecs=pcm'])
      expect((await transcribeAudio(wav, type)).statusCode, type).toBe(200);
    const cloud = { text: 'Cloud draft', route: 'cloud', cloudProvider: 'OpenAI' } as const;
    transcribe.mockResolvedValueOnce(cloud);
    expect((await transcribeAudio(wav)).json()).toEqual(cloud);
    for (const spy of persistence) expect(spy).not.toHaveBeenCalled();
    expect(t.harness.started).toHaveLength(0);
    expect(await t.container.repos.runs.list({})).toHaveLength(0);
    expect((await t.app.inject('/chat/conversations')).json().items).toHaveLength(0);
    const stored = await readdir(`${t.dataDir}/chat-audio`).catch((): string[] => []);
    expect(stored.filter((name) => name.endsWith('.audio'))).toHaveLength(0);
  });
  it('admits dictation only where this audience can already send guided voice messages', async () => {
    t = await createTestApp();
    const transcribe = vi.spyOn(t.container.voice, 'transcribe');
    const voice = async () => (await t.app.inject('/chat/session')).json<ChatSession>().voice;
    const refused = async (code: string, detail?: string) => {
      const result = await transcribeAudio(canonicalWav());
      expect(result.statusCode, result.body).toBe(409);
      expect(result.json()).toMatchObject({ code, ...(detail ? { detail } : {}) });
      expect(result.headers['cache-control']).toBe('no-store');
    };
    await refused(
      'CHAT_AUDIO_UNAVAILABLE',
      'configure chat-normalize in the published system loop to enable audio',
    );
    expect(await voice()).toBeUndefined();
    // A custom normalizer keeps voice messages but has no off-turn transcription.
    await audioDefinition();
    await refused('CHAT_DICTATION_UNAVAILABLE');
    expect(await voice()).toBeUndefined();
    const live = await t.container.voice.config('local');
    await voiceDefinition({ config: JSON.stringify({ ...live, revision: live.revision + 7 }) });
    await refused(
      'CHAT_AUDIO_UNAVAILABLE',
      'Review and publish voice settings for this chat loop.',
    );
    await voiceDefinition();
    await refused('CHAT_AUDIO_UNAVAILABLE', 'Set up voice in gateway settings.');
    expect(await voice()).toMatchObject({ ready: false });
    vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    t.harness.preflightResult = readinessFailure('codex', 'auth');
    await refused('CHAT_AUDIO_UNAVAILABLE');
    expect(await voice()).toMatchObject({ ready: false });
    expect(transcribe).not.toHaveBeenCalled();
    t.harness.preflightResult = { state: 'ready', ok: true, authenticated: true, problems: [] };
    transcribe.mockResolvedValue({ text: 'Ready again', route: 'local' });
    expect((await transcribeAudio(canonicalWav())).json()).toEqual({
      text: 'Ready again',
      route: 'local',
    });
  });
  it('refuses unsupported or oversized input before admission and keeps a separate dictation budget', async () => {
    t = await createTestApp();
    await voiceDefinition();
    const route = vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    const transcribe = vi.spyOn(t.container.voice, 'transcribe');
    for (const type of ['audio/webm', 'application/octet-stream', 'audio/wav;codecs=evil']) {
      const result = await transcribeAudio(canonicalWav(), type);
      expect(result.statusCode, type).toBe(415);
      expect(result.json().code).toBe('CHAT_MEDIA_UNSUPPORTED');
    }
    const oversized = await transcribeAudio(Buffer.alloc(CHAT_MAX_AUDIO_BYTES + 1));
    expect(oversized.statusCode).toBe(413);
    expect(oversized.json().code).toBe('CHAT_AUDIO_TOO_LARGE');
    expect(route).not.toHaveBeenCalled();
    const empty = await transcribeAudio(Buffer.alloc(0));
    expect(empty.statusCode, empty.body).toBe(400);
    expect(empty.json().code).toBe('CHAT_AUDIO_EMPTY');
    expect(transcribe).not.toHaveBeenCalled();
    const resampled = canonicalWav();
    resampled.writeUInt32LE(48_000, 24);
    // The configured-transcription service validates, then finds no dispatchable runtime.
    for (const [payload, status, code] of [
      [resampled, 400, 'CHAT_AUDIO_INVALID_WAV'],
      [canonicalWav(121 * 32_000), 413, 'CHAT_AUDIO_TOO_LONG'],
      [canonicalWav(), 409, 'VOICE_NOT_READY'],
    ] as const) {
      const result = await transcribeAudio(payload);
      expect(result.statusCode, result.body).toBe(status);
      expect(result.json().code).toBe(code);
    }
    expect(await draftFiles()).toEqual([]);
    transcribe.mockResolvedValue({ text: 'Within budget', route: 'local' });
    for (let i = 0; i < 2; i++)
      expect((await transcribeAudio(canonicalWav())).statusCode).toBe(200);
    const limited = await transcribeAudio(canonicalWav());
    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
    expect(limited.headers['cache-control']).toBe('no-store');
    expect(transcribe).toHaveBeenCalledTimes(5);
    // Voice messages keep their own upload budget.
    expect((await uploadAudio(canonicalWav(), 'audio/wav')).statusCode).toBe(201);
  });
  it('forwards bounded service failures without private detail and admits one at a time', async () => {
    t = await createTestApp();
    await voiceDefinition();
    const voice = t.container.voice;
    const original = voice.transcribe.bind(voice);
    let hold: { reached: () => void; release: Promise<void> } | undefined;
    vi.spyOn(voice, 'route').mockImplementation(async () => {
      const pending = hold;
      hold = undefined;
      if (pending) {
        pending.reached();
        await pending.release;
      }
      return READY_LOCAL;
    });
    const failed = 'The configured transcription could not complete this recording.';
    const transcribe = vi
      .spyOn(voice, 'transcribe')
      .mockRejectedValueOnce(
        new ChatError('VOICE_TRANSCRIPTION_CANCELLED', 499, 'Transcription was cancelled.'),
      )
      .mockRejectedValueOnce(new ChatError('VOICE_CLOUD_FAILED', 502, failed))
      .mockRejectedValueOnce(new Error('PRIVATE_PROVIDER_OUTPUT /private/dictation.wav'));
    const log = vi.spyOn(t.app.log, 'error');
    for (const [status, code, detail] of [
      [499, 'VOICE_TRANSCRIPTION_CANCELLED', 'Transcription was cancelled.'],
      [502, 'VOICE_CLOUD_FAILED', failed],
      [500, 'INTERNAL_ERROR', 'something went wrong on the server'],
    ] as const) {
      const result = await transcribeAudio(canonicalWav());
      expect(result.statusCode, result.body).toBe(status);
      expect(result.json()).toMatchObject({ status, code, detail });
      expect(result.headers['cache-control']).toBe('no-store');
      expect(result.body).not.toMatch(/PRIVATE_PROVIDER_OUTPUT|dictation\.wav/);
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_PROVIDER_OUTPUT');
    const reached = deferred();
    const release = deferred();
    transcribe.mockImplementationOnce((ownerId, audio, signal) => {
      hold = { reached: () => reached.resolve(), release: release.promise };
      return original(ownerId, audio, signal);
    });
    const first = transcribeAudio(canonicalWav());
    await reached.promise;
    const busy = await transcribeAudio(canonicalWav());
    expect(busy.statusCode, busy.body).toBe(429);
    expect(busy.json().code).toBe('CHAT_AUDIO_BUSY');
    release.resolve();
    const settled = await first;
    expect(settled.statusCode, settled.body).toBe(409);
    expect(settled.json().code).toBe('VOICE_NOT_READY');
    expect(transcribe).toHaveBeenCalledTimes(5);
    expect(await draftFiles()).toEqual([]);
  });
  it('admits owner keys and paired devices per audience, with separate budgets and revocation', async () => {
    t = await createTestApp({
      requireApiKey: true,
      env: { GG_PUBLIC_URL: 'https://goblin.example' },
    });
    const owner = await t.container.repos.apiKeys.create('local', 'owner', ['*']);
    expect((await transcribeAudio(canonicalWav())).statusCode).toBe(401);
    for (const scope of ['chat:read', 'loops:write']) {
      const key = await t.container.repos.apiKeys.create('local', scope, [scope]);
      const denied = await transcribeAudio(canonicalWav(), 'audio/wav', key.token);
      expect(denied.statusCode, scope).toBe(403);
      expect(denied.json().code).toBe('FORBIDDEN');
    }
    const kitchen = await pair(owner.token, 'Kitchen');
    const desk = await pair(owner.token, 'Desk');
    await voiceDefinition({
      loopId: await deviceLoop(kitchen.device.deviceId),
      owner: owner.token,
    });
    vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    const transcribe = vi
      .spyOn(t.container.voice, 'transcribe')
      .mockResolvedValue({ text: 'Kitchen draft', route: 'local' });
    const session = async (token: string) =>
      (await t.app.inject({ url: '/chat/session', headers: headers(token) })).json<ChatSession>();
    expect((await session(kitchen.token)).voice).toMatchObject({ ready: true, route: 'local' });
    expect((await session(desk.token)).voice).toBeUndefined();
    const scoped = await t.container.repos.apiKeys.create('local', 'chat', ['chat:write']);
    const unavailable = async (token: string) => {
      const result = await transcribeAudio(canonicalWav(), 'audio/wav', token);
      expect(result.statusCode, result.body).toBe(409);
      expect(result.json().code).toBe('CHAT_AUDIO_UNAVAILABLE');
    };
    // Each audience is admitted by its own bound loop; only Kitchen uses the guided preset.
    for (const token of [desk.token, scoped.token, owner.token]) await unavailable(token);
    for (let i = 0; i < 6; i++) {
      const result = await transcribeAudio(canonicalWav(), 'audio/wav', kitchen.token);
      expect(result.statusCode, result.body).toBe(200);
      expect(result.json()).toEqual({ text: 'Kitchen draft', route: 'local' });
    }
    const limited = await transcribeAudio(canonicalWav(), 'audio/wav', kitchen.token);
    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe('RATE_LIMITED');
    // The device budget is its own: other audiences are still judged only by readiness.
    for (const token of [desk.token, owner.token]) await unavailable(token);
    expect(transcribe).toHaveBeenCalledTimes(6);
    expect(transcribe.mock.calls.every(([ownerId]) => ownerId === 'local')).toBe(true);
    const revoked = await t.app.inject({
      method: 'POST',
      url: `/chat/devices/${kitchen.device.deviceId}/revoke`,
      payload: {},
      headers: headers(owner.token),
    });
    expect(revoked.statusCode).toBe(200);
    for (const token of [kitchen.token, 'ggd_invalid']) {
      const result = await transcribeAudio(canonicalWav(), 'audio/wav', token);
      expect(result.statusCode).toBe(401);
      expect(result.json().code).toBe('UNAUTHORIZED');
    }
    expect(transcribe).toHaveBeenCalledTimes(6);
  });
  it('aborts the configured transcription when the client closes the request', async () => {
    t = await createTestApp();
    await voiceDefinition();
    vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    const started = deferred<AbortSignal>();
    const transcribe = vi
      .spyOn(t.container.voice, 'transcribe')
      .mockImplementation((_ownerId, _audio, signal) => {
        started.resolve(signal);
        return new Promise<VoiceTranscription>((_resolve, reject) => {
          signal.addEventListener(
            'abort',
            () => reject(new ChatError('VOICE_TRANSCRIPTION_CANCELLED', 499, 'cancelled')),
            { once: true },
          );
        });
      });
    const wav = canonicalWav();
    const open = await openTranscription(wav.length);
    void open.done.catch(() => undefined);
    open.request.end(wav);
    const signal = await started.promise;
    expect(signal.aborted).toBe(false);
    open.request.destroy();
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(t.harness.started).toHaveLength(0);
  });
  it('does not dispatch a recording completed after its device was revoked', async () => {
    t = await createTestApp({
      requireApiKey: true,
      env: { GG_PUBLIC_URL: 'https://goblin.example' },
    });
    const owner = await t.container.repos.apiKeys.create('local', 'owner', ['*']);
    const device = await pair(owner.token, 'Kitchen');
    await voiceDefinition({
      loopId: await deviceLoop(device.device.deviceId),
      owner: owner.token,
    });
    const transcribe = vi
      .spyOn(t.container.voice, 'transcribe')
      .mockResolvedValue({ text: 'Must not be dispatched', route: 'local' });
    const admitted = deferred();
    vi.spyOn(t.container.voice, 'route').mockImplementation(() => {
      admitted.resolve();
      return Promise.resolve(READY_LOCAL);
    });
    const wav = canonicalWav();
    const open = await openTranscription(wav.length, device.token);
    open.request.write(wav.subarray(0, 20));
    await admitted.promise;
    const revoked = await t.app.inject({
      method: 'POST',
      url: `/chat/devices/${device.device.deviceId}/revoke`,
      payload: {},
      headers: headers(owner.token),
    });
    expect(revoked.statusCode).toBe(200);
    open.request.end(wav.subarray(20));
    const result = await open.done;
    // Admission preceded the revocation; the completed body must still not reach a provider.
    expect(transcribe).not.toHaveBeenCalled();
    expect(result.status, result.body).toBe(401);
  });
  it('dispatches a recording completed while its credential and readiness are unchanged', async () => {
    t = await createTestApp({ requireApiKey: true });
    const owner = await t.container.repos.apiKeys.create('local', 'owner', ['*']);
    await voiceDefinition({ owner: owner.token });
    const transcribe = vi
      .spyOn(t.container.voice, 'transcribe')
      .mockResolvedValue({ text: 'Dispatched once', route: 'local' });
    const result = await changedDuringUpload(() => Promise.resolve(), owner.token);
    expect(result.status, result.body).toBe(200);
    expect(JSON.parse(result.body)).toEqual({ text: 'Dispatched once', route: 'local' });
    expect(transcribe).toHaveBeenCalledTimes(1);
  });
  it.each([
    { change: 'revoked', detail: 'the API key is missing, malformed, or revoked' },
    {
      change: 'resolved to another principal',
      detail: 'the credential changed during this request',
    },
  ])(
    'does not dispatch a recording completed after its API key was $change',
    async ({ change, detail }) => {
      t = await createTestApp({ requireApiKey: true });
      const owner = await t.container.repos.apiKeys.create('local', 'owner', ['*']);
      const key = await t.container.repos.apiKeys.create('local', 'chat', ['chat:write']);
      await voiceDefinition({ owner: owner.token });
      const transcribe = vi
        .spyOn(t.container.voice, 'transcribe')
        .mockResolvedValue({ text: 'Must not be dispatched', route: 'local' });
      const keys = t.container.repos.apiKeys;
      const authenticate = keys.authenticate.bind(keys);
      // Mid-upload the store resolves this key as an unknown one, as it would once revoked, or as
      // the owner key, a principal other than the one admitted.
      const substitute = change === 'revoked' ? 'not-a-key' : owner.token;
      const result = await changedDuringUpload(() => {
        vi.spyOn(keys, 'authenticate').mockImplementation((token) =>
          authenticate(token === key.token ? substitute : token),
        );
        return Promise.resolve();
      }, key.token);
      expect(transcribe).not.toHaveBeenCalled();
      expect(result.status, result.body).toBe(401);
      expect(JSON.parse(result.body)).toMatchObject({ code: 'UNAUTHORIZED', detail });
    },
  );
  it('does not dispatch a recording completed after its audience lost the guided voice preset', async () => {
    t = await createTestApp();
    await voiceDefinition();
    const transcribe = vi
      .spyOn(t.container.voice, 'transcribe')
      .mockResolvedValue({ text: 'Must not be dispatched', route: 'local' });
    // A custom normalizer published mid-upload keeps voice messages but has no off-turn dictation.
    const result = await changedDuringUpload(() => audioDefinition());
    expect(transcribe).not.toHaveBeenCalled();
    expect(result.status, result.body).toBe(409);
    expect(JSON.parse(result.body)).toMatchObject({ code: 'CHAT_DICTATION_UNAVAILABLE' });
  });
});

describe('spoken replies', () => {
  const speech = (id: string, token?: string) =>
    t.app.inject({
      method: 'POST',
      url: `/chat/turns/${id}/speech`,
      payload: {},
      ...(token ? { headers: headers(token) } : {}),
    });
  const replied = async (finalText: string, token?: string) => {
    const id = await conversation(token);
    t.harness.script([{ finalText }]);
    const sent = await send(id, 'Hello', randomUUID(), token);
    expect(sent.statusCode, sent.body).toBe(202);
    await t.idle();
    return sent.json<ChatTurn>().id;
  };

  it('returns one finished reply as uncached WAV and leaves the turn as it was', async () => {
    t = await createTestApp();
    const wav = canonicalWav(64);
    const speak = vi.spyOn(t.container.speech, 'speak').mockResolvedValue(wav);
    const id = await replied('**Three** teaspoons');
    const before = (await t.app.inject(`/chat/turns/${id}`)).json<ChatTurn>();
    const result = await speech(id);
    expect(result.statusCode, result.body).toBe(200);
    expect(result.headers['content-type']).toBe('audio/wav');
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.rawPayload).toEqual(wav);
    expect(speak).toHaveBeenCalledWith(
      'local:gateway',
      '**Three** teaspoons',
      expect.any(AbortSignal),
    );
    expect((await t.app.inject(`/chat/turns/${id}`)).json()).toEqual(before);
    expect((await t.container.repos.runs.list({})).length).toBe(1);
  });

  it('refuses unknown turns, turns without a reply and a gateway without an engine', async () => {
    t = await createTestApp();
    const unknown = await speech('01ARZ3NDEKTSV4RRFFQ69G5FAV');
    expect(unknown.statusCode).toBe(404);
    const id = await conversation();
    t.harness.script([{ error: { code: 'X', message: 'Synthetic' } }]);
    const failed = (await send(id)).json<ChatTurn>();
    await t.idle();
    const silent = await speech(failed.id);
    expect(silent.statusCode, silent.body).toBe(409);
    expect(silent.json().code).toBe('CHAT_REPLY_UNAVAILABLE');
    vi.spyOn(t.container.speech, 'speak').mockRejectedValue(
      new ChatError('SPEECH_UNAVAILABLE', 409, 'No engine.'),
    );
    const unavailable = await speech(await replied('Hi'));
    expect(unavailable.statusCode).toBe(409);
    expect(unavailable.json()).toMatchObject({ code: 'SPEECH_UNAVAILABLE', detail: 'No engine.' });
  });

  it('speaks only replies the device can read, on its own budget', async () => {
    t = await createTestApp({
      requireApiKey: true,
      env: { GG_PUBLIC_URL: 'https://goblin.example' },
    });
    const owner = await t.container.repos.apiKeys.create('local', 'owner', ['*']);
    const kitchen = await pair(owner.token, 'Kitchen');
    const desk = await pair(owner.token, 'Desk');
    const speak = vi.spyOn(t.container.speech, 'speak').mockResolvedValue(canonicalWav());
    const id = await replied('Kitchen reply', kitchen.token);
    expect((await speech(id)).statusCode).toBe(401);
    expect((await speech(id, desk.token)).statusCode).toBe(404);
    expect((await speech(id, owner.token)).statusCode).toBe(404);
    expect(speak).not.toHaveBeenCalled();
    for (let i = 0; i < 20; i++) expect((await speech(id, kitchen.token)).statusCode).toBe(200);
    expect(speak.mock.calls[0]![0]).toBe(`local:device:${kitchen.device.deviceId}`);
    const limited = await speech(id, kitchen.token);
    expect(limited.statusCode).toBe(429);
    expect(limited.json().code).toBe('RATE_LIMITED');
    expect((await speech(id, desk.token)).statusCode).toBe(404);
  });

  it('stops speaking when the device goes away', async () => {
    t = await createTestApp();
    const id = await replied('A long reply');
    const started = deferred<AbortSignal>();
    vi.spyOn(t.container.speech, 'speak').mockImplementation((_audience, _reply, signal) => {
      started.resolve(signal);
      return new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () =>
          reject(new ChatError('SPEECH_CANCELLED', 499, 'Cancelled.')),
        ),
      );
    });
    const base = await t.app.listen({ host: '127.0.0.1', port: 0 });
    const request = httpRequest(new URL(`/chat/turns/${id}/speech`, base), {
      method: 'POST',
      agent: false,
      headers: { 'content-type': 'application/json', 'content-length': 2 },
    });
    request.on('error', () => undefined);
    request.end('{}');
    const signal = await started.promise;
    expect(signal.aborted).toBe(false);
    request.destroy();
    await vi.waitFor(() => expect(signal.aborted).toBe(true));
  });
});

describe('native workflow chat', () => {
  it('seeds one real published loop, admits once, and returns the exact native response and history', async () => {
    t = await createTestApp();
    const loopId = await gateway();
    expect((await t.container.repos.loops.getLoop(loopId))?.system?.audience).toEqual({
      kind: 'gateway',
    });
    const session = await t.app.inject('/chat/session');
    expect(session.json<ChatSession>()).toMatchObject({
      systemLoopId: loopId,
      readiness: { text: { ready: true }, audio: { ready: false, code: 'CHAT_AUDIO_UNAVAILABLE' } },
    });
    expect(session.headers['cache-control']).toBe('no-store');
    const id = await conversation();
    t.harness.script([{ finalText: 'Exact native reply' }, { finalText: 'Second actual reply' }]);
    const requestId = randomUUID();
    const [first, concurrent] = await Promise.all([
      send(id, 'Hello', requestId),
      send(id, 'Hello', requestId),
    ]);
    expect(first.statusCode, first.body).toBe(202);
    expect(concurrent.statusCode, concurrent.body).toBe(202);
    expect(first.json<ChatTurn>().id).toBe(concurrent.json<ChatTurn>().id);
    await t.idle();
    const turn = first.json<ChatTurn>();
    const recovered = await t.app.inject(`/chat/conversations/${id}/requests/${requestId}`);
    expect(recovered.json<ChatTurn>()).toMatchObject({
      runId: turn.runId,
      runStatus: 'succeeded',
      response: response('Exact native reply'),
    });
    expect((await t.container.repos.runs.list({ loopId })).length).toBe(1);
    const changed = await send(id, 'different', requestId);
    expect(changed.statusCode).toBe(409);
    expect(changed.json().code).toBe('CHAT_REQUEST_CONFLICT');
    t.harness.preflightResult = readinessFailure('codex', 'auth');
    expect((await send(id, 'Hello', requestId)).statusCode).toBe(202);
    expect((await send(id, 'new turn')).json().code).toBe('CHAT_NOT_READY');
    t.harness.preflightResult = { state: 'ready', ok: true, authenticated: true, problems: [] };
    const second = await send(id, 'Another');
    expect(second.statusCode, second.body).toBe(202);
    await t.idle();
    const thread = await t.container.manager.getThread(second.json<ChatTurn>().runId);
    expect(thread?.invocation.trigger.payload).toMatchObject({
      history: [
        { role: 'user', text: 'Hello' },
        { role: 'assistant', text: 'Exact native reply' },
      ],
    });
    expect(
      (await t.app.inject(`/chat/conversations/${id}/turns?after=1&limit=1`)).json().items,
    ).toHaveLength(1);
    expect((await t.app.inject('/chat/conversations?limit=1')).json().items).toHaveLength(1);
    expect((await t.app.inject(`/chat/turns/${turn.id}`)).statusCode).toBe(200);
    expect(
      (await t.app.inject(`/chat/conversations/${id}/requests/${randomUUID()}`)).statusCode,
    ).toBe(404);
  });

  it('rejects boundary saves/deletion while preserving interior edits and ordinary imports', async () => {
    t = await createTestApp();
    const loopId = await gateway();
    const def = createSystemChatDefinition({ name: 'Edited gateway', harness: 'codex' });
    const invalid = structuredClone(def);
    invalid.nodes = invalid.nodes.filter((node) => node.id !== 'chat-input');
    const saved = await t.app.inject({
      method: 'PUT',
      url: `/loops/${loopId}/draft`,
      payload: { definition: invalid },
    });
    expect(saved.json().code).toBe('SYSTEM_CHAT_CONTRACT_INVALID');
    const validated = await t.app.inject({
      method: 'POST',
      url: `/loops/${loopId}/validate`,
      payload: { definition: invalid },
    });
    expect(validated.json().publishable).toBe(false);
    expect((await t.app.inject({ method: 'DELETE', url: `/loops/${loopId}` })).json().code).toBe(
      'SYSTEM_LOOP_PROTECTED',
    );
    expect(
      (
        await t.app.inject({
          method: 'PUT',
          url: `/loops/${loopId}/draft`,
          payload: { definition: def },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await t.app.inject({ method: 'POST', url: `/loops/${loopId}/publish` })).statusCode,
    ).toBe(200);
    const incomplete = structuredClone(def);
    const exit = incomplete.nodes.find((node) => node.kind === 'exit');
    if (exit?.kind === 'exit') exit.config.returns = 'none';
    const incompleteSave = await t.app.inject({
      method: 'PUT',
      url: `/loops/${loopId}/draft`,
      payload: { definition: incomplete },
    });
    expect(incompleteSave.statusCode, incompleteSave.body).toBe(200);
    expect(incompleteSave.json().issues).toContainEqual(
      expect.objectContaining({ code: 'SYSTEM_CHAT_CONTRACT_INVALID' }),
    );
    expect(
      (await t.app.inject({ method: 'POST', url: `/loops/${loopId}/publish` })).json().code,
    ).toBe('SYSTEM_CHAT_CONTRACT_INVALID');
    const direct = await t.app.inject({
      method: 'POST',
      url: `/loops/${loopId}/runs`,
      payload: {
        allowDraft: true,
        versionId: incompleteSave.json<{ draft: { id: string } }>().draft.id,
        input: {
          protocol: CHAT_PROTOCOL,
          conversationId: t.container.ports.ids.next(),
          requestId: randomUUID(),
          turn: 1,
          input: { kind: 'text', text: 'must remain guarded' },
          history: [],
        },
      },
    });
    expect(direct.statusCode, direct.body).toBe(409);
    expect(direct.json().code).toBe('CHAT_NOT_READY');
    const imported = await t.app.inject({
      method: 'POST',
      url: '/loops/import?name=Imported%20Gateway%20Chat',
      payload: def,
    });
    expect(imported.statusCode).toBe(201);
    expect(imported.json().loop.system).toBeUndefined();
    const before = await t.container.repos.loops.listLoops('local');
    await t.container.repos.chat.ensureGateway('local', def);
    expect(await t.container.repos.loops.listLoops('local')).toHaveLength(before.length);
  });

  it('reports setup/readiness honestly, rejects target overrides, and bounds unknown object access', async () => {
    t = await createTestApp();
    t.harness.preflightResult = readinessFailure('codex', 'cli-missing');
    expect((await t.app.inject('/chat/session')).json().readiness.text.ready).toBe(false);
    const id = await conversation();
    const refused = await send(id);
    expect(refused.statusCode).toBe(409);
    expect(refused.json().code).toBe('CHAT_NOT_READY');
    expect(await t.container.repos.runs.list({})).toHaveLength(0);
    for (const field of ['history', 'ownerId', 'loopId', 'versionId', 'caller', 'return', 'path']) {
      const result = await t.app.inject({
        method: 'POST',
        url: `/chat/conversations/${id}/turns`,
        payload: {
          requestId: randomUUID(),
          input: { kind: 'text', text: 'hi' },
          [field]: 'forged',
        },
      });
      expect(result.statusCode, field).toBe(400);
    }
    const unknown = t.container.ports.ids.next();
    for (const url of [`/chat/conversations/${unknown}/turns`, `/chat/turns/${unknown}`])
      expect((await t.app.inject(url)).statusCode).toBe(404);
    expect((await send(unknown)).statusCode).toBe(404);
    const missingCancel = await t.app.inject({
      method: 'POST',
      url: `/chat/turns/${unknown}/cancel`,
      payload: {},
    });
    expect(missingCancel.statusCode).toBe(404);
    const upload = await uploadAudio(Buffer.from('bytes'), 'audio/webm');
    expect(upload.json().code).toBe('CHAT_AUDIO_UNAVAILABLE');
    expect(
      (await t.app.inject({ method: 'POST', url: '/chat/pairings', payload: {} })).json().code,
    ).toBe('CHAT_PAIRING_UNAVAILABLE');
  });

  it('keeps active turns single-file and cancels only through native run commands', async () => {
    t = await createTestApp();
    t.harness.script([{ finalText: 'late', delayMs: 2000 }]);
    const id = await conversation();
    const first = await send(id);
    const active = first.json<ChatTurn>();
    expect((await send(id, 'parallel')).json().code).toBe('CHAT_BUSY');
    const cancelled = await t.app.inject({
      method: 'POST',
      url: `/chat/turns/${active.id}/cancel`,
      payload: {},
    });
    expect(cancelled.statusCode).toBe(200);
    await t.idle();
    expect((await t.app.inject(`/chat/turns/${active.id}`)).json().runStatus).toBe('cancelled');
  });
});

describe('isolated device authorization and enrollment', () => {
  it('creates distinct system loop names without changing equivalent device labels', async () => {
    t = await createTestApp({
      requireApiKey: true,
      env: { GG_PUBLIC_URL: 'https://goblin.example' },
    });
    const owner = await t.container.repos.apiKeys.create('local', 'owner', ['*']);
    const a = await pair(owner.token, 'Écho  Desk');
    const b = await pair(owner.token, 'écho Desk');
    const legacy = await pair(owner.token, 'with\0NUL\uD800');
    const binding = (deviceId: string) =>
      t.container.repos.chat.getBinding({ ownerId: 'local', audienceKey: `device:${deviceId}` });
    const aBinding = await binding(a.device.deviceId);
    const bBinding = await binding(b.device.deviceId);
    expect(aBinding?.loopId).toBeDefined();
    expect(bBinding?.loopId).toBeDefined();
    expect(aBinding?.loopId).not.toBe(bBinding?.loopId);
    expect(a.device.label).toBe('Écho  Desk');
    expect(b.device.label).toBe('écho Desk');
    expect(await t.container.repos.loops.getLoop(aBinding!.loopId)).toMatchObject({
      name: 'Écho  Desk Chat',
    });
    expect(await t.container.repos.loops.getLoop(bBinding!.loopId)).toMatchObject({
      name: 'écho Desk Chat copy',
    });
    expect(
      (await t.container.repos.loops.getLatestPublished(bBinding!.loopId))?.definition.name,
    ).toBe('écho Desk Chat copy');
    const legacyBinding = await binding(legacy.device.deviceId);
    expect(await t.container.repos.loops.getLoop(legacyBinding!.loopId)).toMatchObject({
      name: 'with�NUL� Chat',
    });
  });

  it('clones once per claim, separates audiences, protects management, and revokes every request', async () => {
    t = await createTestApp({
      requireApiKey: true,
      env: { GG_PUBLIC_URL: 'https://goblin.example' },
    });
    const owner = await t.container.repos.apiKeys.create('local', 'owner', ['*']);
    const a = await pair(owner.token, 'Kitchen');
    const b = await pair(owner.token, 'Desk');
    expect(a.pairing.url).toBe(`https://goblin.example/goblin/#pair=${a.pairing.code}`);
    expect(a.pairing.url).not.toContain('?');
    const duplicate = await t.app.inject({
      method: 'POST',
      url: '/chat/pairings/claim',
      payload: { ...a.claim, label: 'Retry cannot rename the device' },
    });
    expect(duplicate.json()).toEqual(a.device);
    const mismatch = await t.app.inject({
      method: 'POST',
      url: '/chat/pairings/claim',
      payload: { ...a.claim, claimId: randomUUID() },
    });
    expect(mismatch.statusCode).toBe(401);
    const aSession = await t.app.inject({ url: '/chat/session', headers: headers(a.token) });
    expect(aSession.json<ChatSession>()).toMatchObject({
      audience: { kind: 'device', deviceId: a.device.deviceId },
      label: 'Kitchen',
    });
    expect(aSession.body).not.toContain('systemLoopId');
    const aConversation = await conversation(a.token);
    const bConversation = await conversation(b.token);
    expect(aConversation).not.toBe(bConversation);
    t.harness.script([{ finalText: 'For Kitchen only' }]);
    const sent = await send(aConversation, 'kitchen', randomUUID(), a.token);
    expect(sent.statusCode, sent.body).toBe(202);
    await t.idle();
    const turn = sent.json<ChatTurn>();
    for (const url of [
      '/loops',
      '/runs',
      '/settings',
      '/api-keys',
      '/chat/devices',
      '/chat/voice/config',
      '/chat/voice/loops',
      `/chat/voice/probes/${randomUUID()}`,
      `/chat/voice/installs/${randomUUID()}`,
      '/chat/unknown',
      '/healthz',
    ]) {
      const result = await t.app.inject({ url, headers: headers(a.token) });
      expect(result.statusCode, url).toBe(403);
    }
    for (const [method, url] of [
      ['PUT', '/chat/voice/config'],
      ['POST', '/chat/voice/probe'],
      ['POST', '/chat/voice/install'],
      ['POST', '/chat/voice/preview'],
      ['POST', '/chat/voice/stage'],
    ] as const) {
      const result = await t.app.inject({ method, url, payload: {}, headers: headers(a.token) });
      expect(result.statusCode, `${method} ${url}`).toBe(403);
    }
    for (const url of [
      `/chat/conversations/${aConversation}/turns`,
      `/chat/turns/${turn.id}`,
      `/chat/conversations/${aConversation}/requests/${turn.requestId}`,
    ]) {
      expect((await t.app.inject({ url, headers: headers(b.token) })).statusCode).toBe(404);
    }
    expect((await send(aConversation, 'foreign', randomUUID(), b.token)).statusCode).toBe(404);
    expect(
      (
        await t.app.inject({
          method: 'POST',
          url: `/chat/turns/${turn.id}/cancel`,
          payload: {},
          headers: headers(b.token),
        })
      ).statusCode,
    ).toBe(404);
    const list = await t.app.inject({ url: '/chat/devices', headers: headers(owner.token) });
    expect(list.json().items).toHaveLength(2);
    expect(list.body).not.toMatch(/ggd_|tokenHash|codeHash/);
    const devices = list.json<{ items: ChatDevice[] }>().items;
    expect(new Set(devices.map((device) => device.loopId)).size).toBe(2);
    const deviceVersions = await Promise.all(
      devices.map(async (device) => {
        const loop = (await t.container.repos.loops.getLoop(device.loopId))!;
        expect(loop.system?.audience).toEqual({ kind: 'device', deviceId: device.id });
        const version = (await t.container.repos.loops.getVersion(loop.currentVersionId!))!;
        expect(version.status).toBe('published');
        return version.id;
      }),
    );
    const gatewayId = await gateway();
    const gatewayDefinition = createSystemChatDefinition({
      name: 'Changed after pairing',
      harness: 'codex',
    });
    expect(
      (
        await t.app.inject({
          method: 'PUT',
          url: `/loops/${gatewayId}/draft`,
          headers: headers(owner.token),
          payload: { definition: gatewayDefinition },
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (
        await t.app.inject({
          method: 'POST',
          url: `/loops/${gatewayId}/publish`,
          headers: headers(owner.token),
        })
      ).statusCode,
    ).toBe(200);
    expect(
      await Promise.all(
        devices.map(
          async (device) =>
            (await t.container.repos.loops.getLoop(device.loopId))!.currentVersionId,
        ),
      ),
    ).toEqual(deviceVersions);
    const renamed = await t.app.inject({
      method: 'PATCH',
      url: `/chat/devices/${a.device.deviceId}`,
      payload: { label: 'Living room' },
      headers: headers(owner.token),
    });
    expect(renamed.json().label).toBe('Living room');
    for (let i = 0; i < 2; i++)
      expect(
        (
          await t.app.inject({
            method: 'POST',
            url: `/chat/devices/${a.device.deviceId}/revoke`,
            payload: {},
            headers: headers(owner.token),
          })
        ).statusCode,
      ).toBe(200);
    expect(
      (await t.app.inject({ url: '/chat/session', headers: headers(a.token) })).statusCode,
    ).toBe(401);
    expect(
      (await t.app.inject({ method: 'POST', url: '/chat/pairings/claim', payload: a.claim }))
        .statusCode,
    ).toBe(401);
    expect(
      (await t.app.inject({ url: '/chat/devices', headers: headers(owner.token) })).json().items,
    ).toHaveLength(2);
    expect(
      (await t.app.inject({ url: `/chat/turns/${turn.id}`, headers: headers(owner.token) }))
        .statusCode,
    ).toBe(404);
  });

  it('enforces chat scopes, wildcard enrollment, secure URL prerequisites, exact public mutation and rate limits', async () => {
    t = await createTestApp({
      requireApiKey: true,
      env: { GG_PUBLIC_URL: 'http://remote.example' },
    });
    const scoped = await t.container.repos.apiKeys.create('local', 'chat', ['chat:write']);
    expect(
      (await t.app.inject({ url: '/chat/session', headers: headers(scoped.token) })).statusCode,
    ).toBe(200);
    expect(
      (
        await t.app.inject({
          method: 'POST',
          url: '/chat/pairings',
          payload: {},
          headers: headers(scoped.token),
        })
      ).statusCode,
    ).toBe(403);
    const owner = await t.container.repos.apiKeys.create('local', 'owner', ['*']);
    expect(
      (
        await t.app.inject({
          method: 'POST',
          url: '/chat/pairings',
          payload: {},
          headers: headers(owner.token),
        })
      ).json().code,
    ).toBe('CHAT_PAIRING_UNAVAILABLE');
    expect((await t.app.inject('/chat/session')).statusCode).toBe(401);
    for (const token of ['ggd_invalid', 'ggd_' + 'A'.repeat(43), 'not-a-key'])
      expect(
        (await t.app.inject({ url: '/chat/session', headers: headers(token) })).statusCode,
      ).toBe(401);
    expect(
      (await t.app.inject({ method: 'POST', url: '/chat/pairings/other', payload: {} })).statusCode,
    ).toBe(401);
    const claim = {
      code: randomBytes(32).toString('base64url'),
      claimId: randomUUID(),
      deviceToken: `ggd_${randomBytes(32).toString('base64url')}`,
      label: 'Bad code',
    };
    for (let i = 0; i < 10; i++)
      expect(
        (await t.app.inject({ method: 'POST', url: '/chat/pairings/claim', payload: claim }))
          .statusCode,
      ).toBe(401);
    const limited = await t.app.inject({
      method: 'POST',
      url: '/chat/pairings/claim',
      payload: claim,
    });
    expect(limited.statusCode).toBe(429);
    expect(limited.headers['retry-after']).toBe('60');
    expect(limited.headers['cache-control']).toBe('no-store');
  });

  it('keeps device restrictions in local trusted mode and rejects expired claims without logging credential hashes', async () => {
    t = await createTestApp({
      requireApiKey: true,
      env: { GG_PUBLIC_URL: 'http://127.0.0.1:4747' },
    });
    const owner = await t.container.repos.apiKeys.create('local', 'owner', ['*']);
    const device = await pair(owner.token);
    t.container.config.requireApiKey = false;
    expect(
      (await t.app.inject({ url: '/settings', headers: headers(device.token) })).statusCode,
    ).toBe(403);
    expect(
      (await t.app.inject({ url: '/settings', headers: headers('ggd_invalid') })).statusCode,
    ).toBe(401);
    expect(
      (
        await t.app.inject({ method: 'POST', url: '/chat/pairings/claim', payload: device.claim })
      ).json().code,
    ).toBe('CHAT_PAIRING_UNAVAILABLE');
    t.container.config.requireApiKey = true;
    t.clock.advance(10 * 60_000 + 1);
    expect(
      (await t.app.inject({ method: 'POST', url: '/chat/pairings/claim', payload: device.claim }))
        .statusCode,
    ).toBe(401);
    vi.spyOn(t.container.repos.chat, 'claimPairing').mockRejectedValue(
      new Error('PRIVATE_CREDENTIAL_HASH'),
    );
    const log = vi.spyOn(t.app.log, 'error');
    const failed = await t.app.inject({
      method: 'POST',
      url: '/chat/pairings/claim',
      payload: device.claim,
    });
    expect(failed.statusCode).toBe(500);
    expect(failed.body).not.toContain('PRIVATE_CREDENTIAL_HASH');
    expect(JSON.stringify(log.mock.calls)).not.toContain('PRIVATE_CREDENTIAL_HASH');
  });

  it('caps enrollment attempts globally across source addresses', async () => {
    t = await createTestApp({ requireApiKey: true });
    const claim = {
      code: randomBytes(32).toString('base64url'),
      claimId: randomUUID(),
      deviceToken: `ggd_${randomBytes(32).toString('base64url')}`,
      label: 'Unknown enrollment',
    };
    for (let index = 1; index <= 100; index++) {
      const result = await t.app.inject({
        method: 'POST',
        url: '/chat/pairings/claim',
        remoteAddress: `127.1.0.${index}`,
        payload: claim,
      });
      expect(result.statusCode).toBe(401);
    }
    expect(
      (
        await t.app.inject({
          method: 'POST',
          url: '/chat/pairings/claim',
          remoteAddress: '127.2.0.1',
          payload: claim,
        })
      ).statusCode,
    ).toBe(429);
  });
});

describe('workflow audio transport and projection', () => {
  it('preserves bytes for a real Script normalizer, exposes its actual transcript, and consumes once', async () => {
    t = await createTestApp();
    await audioDefinition();
    const session = (await t.app.inject('/chat/session')).json<ChatSession>();
    expect(session.readiness.audio).toMatchObject({
      ready: true,
      message: expect.stringContaining('typed captions'),
    });
    const bytes = Buffer.from('actual fixture transcript');
    const upload = await uploadAudio(bytes, 'audio/webm;codecs=opus');
    expect(upload.statusCode, upload.body).toBe(201);
    expect(upload.body).not.toContain('path');
    const audioId = upload.json<{ id: string }>().id;
    expect(await readFile(t.container.chatAudio.resolve(audioId))).toEqual(bytes);
    const id = await conversation();
    t.harness.script([{ finalText: 'Workflow heard the audio' }]);
    const requestId = randomUUID();
    const sent = await t.app.inject({
      method: 'POST',
      url: `/chat/conversations/${id}/turns`,
      payload: { requestId, input: { kind: 'audio', audioId } },
    });
    expect(sent.statusCode, sent.body).toBe(202);
    await t.idle();
    const turn = await t.app.inject(`/chat/turns/${sent.json<ChatTurn>().id}`);
    expect(turn.json<ChatTurn>()).toMatchObject({
      inputTranscript: 'actual fixture transcript',
      response: response('Workflow heard the audio'),
    });
    expect(turn.body).not.toContain(t.dataDir);
    t.harness.script([{ finalText: 'Typed text passed through' }]);
    const typed = await send(id, 'Typed after audio');
    expect(typed.statusCode, typed.body).toBe(202);
    await t.idle();
    const typedThread = await t.container.manager.getThread(typed.json<ChatTurn>().runId);
    expect(typedThread?.outputs['chat-normalize']?.value).toEqual({ text: 'Typed after audio' });
    expect(typedThread?.invocation.trigger.payload).toMatchObject({
      history: [
        { role: 'user', text: 'actual fixture transcript' },
        { role: 'assistant', text: 'Workflow heard the audio' },
      ],
    });
    expect(
      (await t.app.inject({ method: 'DELETE', url: `/chat/audio/${audioId}` })).json().code,
    ).toBe('CHAT_AUDIO_CONSUMED');
    const reused = await t.app.inject({
      method: 'POST',
      url: `/chat/conversations/${id}/turns`,
      payload: { requestId: randomUUID(), input: { kind: 'audio', audioId } },
    });
    expect(reused.json().code).toBe('CHAT_AUDIO_CONSUMED');
  });

  it('rejects empty/unsupported/oversized uploads, discards unused files, and reports expired/foreign IDs', async () => {
    t = await createTestApp();
    await audioDefinition();
    for (const type of [
      'application/octet-stream',
      'audio/webm; codecs=evil',
      'audio/webm;evil=x',
    ]) {
      const result = await uploadAudio(Buffer.from('x'), type);
      expect(result.json().code, result.body).toBe('CHAT_MEDIA_UNSUPPORTED');
    }
    const empty = await uploadAudio(Buffer.alloc(0), 'audio/wav');
    expect(empty.json().code).toBe('CHAT_AUDIO_EMPTY');
    const large = await uploadAudio(Buffer.alloc(10 * 1024 * 1024 + 1), 'audio/wav');
    expect(large.json().code).toBe('CHAT_AUDIO_TOO_LARGE');
    const uploaded = await uploadAudio(canonicalWav(), 'audio/x-wav');
    expect(uploaded.statusCode, uploaded.body).toBe(201);
    expect(uploaded.json().mimeType).toBe('audio/wav');
    const audioId = uploaded.json<{ id: string }>().id;
    expect(
      (await t.app.inject({ method: 'DELETE', url: `/chat/audio/${audioId}` })).statusCode,
    ).toBe(204);
    expect(
      (await t.app.inject({ method: 'DELETE', url: `/chat/audio/${audioId}` })).statusCode,
    ).toBe(204);
    expect(
      (await readdir(t.dataDir + '/chat-audio')).filter((name) => name.endsWith('.audio')),
    ).toHaveLength(0);
    const expired = await uploadAudio(Buffer.from('x'), 'audio/ogg');
    expect(expired.statusCode, expired.body).toBe(201);
    t.clock.advance(60 * 60_000 + 1);
    const id = await conversation();
    const sent = await t.app.inject({
      method: 'POST',
      url: `/chat/conversations/${id}/turns`,
      payload: {
        requestId: randomUUID(),
        input: { kind: 'audio', audioId: expired.json().id },
      },
    });
    expect(sent.json().code).toBe('CHAT_AUDIO_EXPIRED');
    const unknown = await t.app.inject({
      method: 'POST',
      url: `/chat/conversations/${id}/turns`,
      payload: {
        requestId: randomUUID(),
        input: { kind: 'audio', audioId: t.container.ports.ids.next() },
      },
    });
    expect(unknown.json().code).toBe('CHAT_NOT_FOUND');
  });

  it('stops malformed normalization before inference and suppresses an assistant response', async () => {
    t = await createTestApp();
    await audioDefinition(true);
    const upload = await uploadAudio(Buffer.from('x'), 'audio/mp4');
    expect(upload.statusCode, upload.body).toBe(201);
    const id = await conversation();
    t.harness.script([{ finalText: 'Must be suppressed' }]);
    const sent = await t.app.inject({
      method: 'POST',
      url: `/chat/conversations/${id}/turns`,
      payload: {
        requestId: randomUUID(),
        input: { kind: 'audio', audioId: upload.json().id },
      },
    });
    expect(sent.statusCode, sent.body).toBe(202);
    await t.idle();
    const turn = (await t.app.inject(`/chat/turns/${sent.json<ChatTurn>().id}`)).json<ChatTurn>();
    expect(turn.runStatus).toBe('failed');
    expect(turn.response).toBeUndefined();
    expect(turn.error?.code).toBe('CHAT_AUDIO_NORMALIZATION_INVALID');
    expect(t.harness.started).toHaveLength(0);
  });

  it('releases upload reservations on storage/stream errors and applies audience limits before reading a body', async () => {
    t = await createTestApp();
    await audioDefinition();
    const write = vi.spyOn(t.container.chatAudio, 'write');
    for (const error of [
      new ChatAudioStoreError('too_large'),
      new ChatAudioStoreError('storage', {
        cause: Object.assign(new Error('PRIVATE_ENOSPC_PATH'), { code: 'ENOSPC' }),
      }),
      new Error('PRIVATE_STREAM_PATH'),
    ]) {
      write.mockRejectedValueOnce(error);
      const upload = await uploadAudio(Buffer.from('x'), 'audio/flac');
      expect(upload.statusCode).toBe(
        error instanceof ChatAudioStoreError ? (error.code === 'too_large' ? 413 : 507) : 500,
      );
      expect(upload.body).not.toMatch(/PRIVATE_ENOSPC_PATH|PRIVATE_STREAM_PATH/);
    }
    for (let i = 0; i < 3; i++)
      expect((await uploadAudio(Buffer.from('x'), 'audio/flac')).statusCode).toBe(201);
    expect((await uploadAudio(Buffer.from('x'), 'audio/flac')).statusCode).toBe(429);
    const unknown = t.container.ports.ids.next();
    for (let i = 0; i < 30; i++) expect((await send(unknown)).statusCode).toBe(404);
    expect((await send(unknown)).statusCode).toBe(429);
  });
});

it('normalizes only documented media metadata and safe configured pairing origins', () => {
  for (const value of [
    'audio/webm',
    'audio/mp4',
    'audio/mpeg',
    'audio/wav',
    'audio/ogg',
    'audio/flac',
    'video/webm',
    'video/mp4',
  ])
    expect(normalizeChatMediaType(value)).toBe(value);
  expect(normalizeChatMediaType('audio/mp4;codecs="mp4a.40.2"')).toBe('audio/mp4');
  for (const value of [
    undefined,
    'audio/nope',
    'audio/webm;codecs=opus;other=true',
    'audio/ogg;codecs=""',
  ])
    expect(() => normalizeChatMediaType(value)).toThrow();
  for (const value of [
    undefined,
    'not a url',
    'http://remote.test',
    'https://user:secret@example.com',
    'https://example.com/?q=1',
    'https://example.com/#x',
  ])
    expect(pairingBaseUrl(value)).toBeUndefined();
  for (const value of [
    'https://example.com/base',
    'http://localhost:4747',
    'http://127.0.0.1:4747',
    'http://[::1]:4747',
  ])
    expect(pairingBaseUrl(value)?.pathname).toBe('/goblin/');
});
