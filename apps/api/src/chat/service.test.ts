import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHAT_PROTOCOL,
  LoopDefinitionSchema,
  VOICE_NORMALIZER_COMMAND,
  type ChatLoopInput,
  type VoiceRouteInfo,
  type VoiceTranscription,
} from '@graphgoblin/contracts';
import { createSystemChatDefinition, stableHash } from '@graphgoblin/domain';
import { ChatAdmissionError, EngineRequestError } from '@graphgoblin/engine';
import { ChatRepositoryError, type ChatStoredTurn } from '@graphgoblin/infrastructure/sqlite';
import { createTestApp, voiceProbeSample, type TestApp } from '../testing/test-app.js';
import type { AuthContext } from '../plugins/auth.js';
import { ChatService } from './service.js';
import { ChatError } from './errors.js';

let t: TestApp;
let service: ChatService;
const auth: AuthContext = { ownerId: 'local', actor: { kind: 'user', id: 'local' }, scopes: '*' };
beforeEach(async () => {
  t = await createTestApp();
  service = new ChatService(t.container);
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});
async function freshConversation() {
  return t.container.repos.chat.createConversation({ ownerId: 'local', audienceKey: 'gateway' });
}
async function admitted(): Promise<ChatStoredTurn> {
  const conversation = await freshConversation();
  t.harness.script([{ finalText: 'Actual reply' }]);
  const requestId = randomUUID();
  await service.send(auth, conversation.id, {
    requestId,
    input: { kind: 'text', text: 'User text' },
  });
  await t.idle();
  return (await t.container.repos.chat.findRequest(
    { ownerId: 'local', audienceKey: 'gateway' },
    conversation.id,
    requestId,
  ))!;
}

describe('durable native result projection', () => {
  it('treats tombstones/missing history as gone and rejects noncanonical successful values or missing pins', async () => {
    const stored = await admitted();
    await expect(service.project({ ...stored, historyDeleted: true })).rejects.toMatchObject({
      code: 'CHAT_HISTORY_DELETED',
    });
    const { input: _input, ...missingInput } = stored;
    await expect(service.project(missingInput)).rejects.toMatchObject({
      code: 'CHAT_HISTORY_DELETED',
    });
    const get = vi.spyOn(t.container.repos.runs, 'get');
    get.mockResolvedValueOnce(undefined);
    await expect(service.project(stored)).rejects.toMatchObject({ code: 'CHAT_HISTORY_DELETED' });
    await t.container.repos.runs.update(stored.runId, {
      result: { text: 'must not display arbitrary aliases' },
    });
    expect((await service.project(stored)).error?.code).toBe('CHAT_RESPONSE_INVALID');
    const version = vi.spyOn(t.container.repos.loops, 'getVersion');
    version.mockResolvedValueOnce(undefined);
    expect((await service.project(stored)).error?.code).toBe('CHAT_RESPONSE_INVALID');
    const run = await t.container.repos.runs.get(stored.runId);
    const pinned = await t.container.repos.loops.getVersion(run!.versionId);
    const invalid = structuredClone(pinned!);
    invalid.definition.nodes = [];
    version.mockResolvedValueOnce(invalid);
    expect((await service.project(stored)).error?.code).toBe('CHAT_RESPONSE_INVALID');
    await t.container.repos.runs.update(stored.runId, {
      status: 'failed',
      failure: {
        code: 'SCRIPT_EXIT_CODE',
        message: 'PRIVATE_STDOUT_TOKEN',
        resumable: false,
      },
    });
    const failed = await service.project(stored);
    expect(failed.error?.code).toBe('SCRIPT_EXIT_CODE');
    expect(JSON.stringify(failed)).not.toContain('PRIVATE_STDOUT_TOKEN');
    await t.container.repos.runs.update(stored.runId, { status: 'exhausted', failure: undefined });
    expect((await service.project(stored)).error).toMatchObject({
      code: 'CHAT_RUN_FAILED',
      message: 'the workflow reached its execution limit',
    });
  });

  it('builds most recent whole valid pairs, enforces the character bound, and omits deleted/invalid history', async () => {
    const stored = await admitted();
    const projected = await service.project(stored);
    const project = vi.spyOn(service, 'project');
    project.mockImplementation((row) =>
      Promise.resolve({
        ...projected,
        turn: row.turn,
        input: { kind: 'text', text: `user${row.turn}` },
        response: { protocol: CHAT_PROTOCOL, reply: `reply${row.turn}` },
      }),
    );
    const rows = Array.from({ length: 15 }, (_, index) => ({ ...stored, turn: index + 1 }));
    let history = await service.history(rows);
    expect(history).toHaveLength(24);
    expect(history[0]?.text).toBe('user4');
    project.mockResolvedValue({
      ...projected,
      input: { kind: 'text', text: 'u'.repeat(16_000) },
      response: { protocol: CHAT_PROTOCOL, reply: 'r'.repeat(32_000) },
    });
    history = await service.history(rows);
    expect(history).toHaveLength(2);
    expect(history.reduce((sum, message) => sum + message.text.length, 0)).toBe(48_000);
    project.mockResolvedValueOnce({
      ...projected,
      input: { kind: 'audio', audioId: stored.id },
      inputTranscript: 'real transcript',
    });
    expect((await service.history([stored]))[0]?.text).toBe('real transcript');
    const { response: _response, ...withoutResponse } = projected;
    project.mockResolvedValueOnce({
      ...withoutResponse,
      input: { kind: 'audio', audioId: stored.id },
    });
    expect(await service.history([stored])).toEqual([]);
    expect(await service.history([{ ...stored, historyDeleted: true }])).toEqual([]);
    project.mockRejectedValueOnce(new ChatError('CHAT_HISTORY_DELETED', 410, 'gone'));
    expect(await service.history([stored])).toEqual([]);
    project.mockRejectedValueOnce(new Error('storage unavailable'));
    await expect(service.history([stored])).rejects.toThrow('storage unavailable');
  });
});

describe('admission uncertainty and counter recovery', () => {
  it('rebuilds a stale snapshot once, then returns the same native admitted identity after lost acknowledgement', async () => {
    const conversation = await freshConversation();
    t.harness.script([{ structured: { protocol: CHAT_PROTOCOL, reply: 'One native reply' } }]);
    const original = t.container.manager.startRun.bind(t.container.manager);
    const start = vi.spyOn(t.container.manager, 'startRun');
    start.mockRejectedValueOnce(new ChatAdmissionError('CHAT_STALE_CONTEXT', 'stale'));
    start.mockImplementationOnce(async (input, check) => {
      await original(input, check);
      throw new Error('commit acknowledgement lost');
    });
    const requestId = randomUUID();
    const turn = await service.send(auth, conversation.id, {
      requestId,
      input: { kind: 'text', text: 'once' },
    });
    expect(start).toHaveBeenCalledTimes(2);
    if ('state' in turn)
      throw new Error('Expected native admission after acknowledgement recovery');
    await t.idle();
    expect((await t.container.repos.runs.list({})).map((run) => run.id)).toEqual([turn.runId]);
    expect(
      (
        await service.send(auth, conversation.id, {
          requestId,
          input: { kind: 'text', text: 'once' },
        })
      ).id,
    ).toBe(turn.id);
  });

  it('stops after a second stale snapshot and never retries an unknown fresh identity', async () => {
    const conversation = await freshConversation();
    const start = vi
      .spyOn(t.container.manager, 'startRun')
      .mockRejectedValue(new ChatAdmissionError('CHAT_STALE_CONTEXT', 'stale'));
    const request = { requestId: randomUUID(), input: { kind: 'text' as const, text: 'once' } };
    await expect(service.send(auth, conversation.id, request)).resolves.toMatchObject({
      state: 'pending',
      error: { code: 'CHAT_STALE_CONTEXT' },
    });
    expect(start).toHaveBeenCalledTimes(2);
    start.mockReset().mockResolvedValue(undefined as never);
    const next = await freshConversation();
    await expect(service.send(auth, next.id, request)).resolves.toMatchObject({
      state: 'pending',
      error: { code: 'CHAT_ADMISSION_UNCERTAIN' },
    });
    expect(await t.container.repos.runs.list({})).toHaveLength(0);
  });

  it('preserves unsent input after shutdown, typed refusal and unknown commit acknowledgement failures', async () => {
    const conversation = await freshConversation();
    const start = vi.spyOn(t.container.manager, 'startRun');
    const request = { requestId: randomUUID(), input: { kind: 'text' as const, text: 'once' } };
    start.mockRejectedValueOnce(new EngineRequestError('SHUTTING_DOWN', 'shutting down'));
    await expect(service.send(auth, conversation.id, request)).resolves.toMatchObject({
      state: 'pending',
    });
    await service.remove(auth, conversation.id, request.requestId);
    start.mockRejectedValueOnce(new ChatRepositoryError('CHAT_AUDIO_EXPIRED', 'audio expired'));
    const second = await freshConversation();
    await expect(service.send(auth, second.id, request)).resolves.toMatchObject({
      state: 'pending',
      error: { code: 'CHAT_AUDIO_EXPIRED' },
    });
    start.mockRejectedValueOnce(new Error('PRIVATE_DATABASE_PARAMETERS'));
    const third = await freshConversation();
    await expect(service.send(auth, third.id, request)).resolves.toMatchObject({
      state: 'pending',
      error: { code: 'CHAT_ADMISSION_UNCERTAIN' },
    });
    expect(await t.container.repos.runs.list({})).toHaveLength(0);
  });

  it('returns no setup identity for an unpublished/corrupt binding and rethrows unexpected storage failures', async () => {
    const binding = vi.spyOn(t.container.repos.chat, 'getBinding').mockResolvedValue(undefined);
    expect((await service.session(auth)).readiness.text.ready).toBe(false);
    expect((await service.session(auth)).systemLoopId).toBeUndefined();
    binding.mockRejectedValue(new Error('storage unavailable'));
    await expect(service.session(auth)).rejects.toThrow('storage unavailable');
  });

  it('recovers a duplicate that commits between its early lookup and the context snapshot', async () => {
    const stored = await admitted();
    const conversation = (await t.container.repos.chat.getConversation(
      { ownerId: 'local', audienceKey: 'gateway' },
      stored.conversationId,
    ))!;
    const lookup = vi.spyOn(t.container.repos.chat, 'findRequest');
    lookup.mockResolvedValueOnce(undefined);
    vi.spyOn(t.container.repos.chat, 'context').mockResolvedValue({
      conversation,
      turns: [],
      active: true,
      continuedThrough: 0,
    });
    expect(
      (
        await service.send(auth, stored.conversationId, {
          requestId: stored.requestId,
          input: stored.input!,
        })
      ).id,
    ).toBe(stored.id);
    lookup.mockResolvedValueOnce(undefined);
    await expect(
      service.send(auth, stored.conversationId, {
        requestId: stored.requestId,
        input: { kind: 'text', text: 'different body' },
      }),
    ).rejects.toMatchObject({ code: 'CHAT_REQUEST_CONFLICT' });
  });

  it('pages past one hundred invalid terminal results to find older valid history', async () => {
    const stored = await admitted();
    const conversation = (await t.container.repos.chat.getConversation(
      { ownerId: 'local', audienceKey: 'gateway' },
      stored.conversationId,
    ))!;
    const valid = await service.project(stored);
    const { response: _response, ...invalid } = valid;
    vi.spyOn(service, 'project').mockImplementation((row) =>
      Promise.resolve(row.turn === 1 ? valid : invalid),
    );
    vi.spyOn(t.container.repos.chat, 'context').mockResolvedValue({
      conversation: { ...conversation, lastTurn: 101 },
      active: false,
      continuedThrough: 101,
      turns: Array.from({ length: 100 }, (_, index) => ({ ...stored, turn: index + 2 })),
    });
    const page = vi.spyOn(t.container.repos.chat, 'contextHistory').mockResolvedValueOnce([stored]);
    const start = vi.spyOn(t.container.manager, 'startRun').mockResolvedValue(undefined as never);
    await expect(
      service.send(auth, conversation.id, {
        requestId: randomUUID(),
        input: { kind: 'text', text: 'next' },
      }),
    ).resolves.toMatchObject({ state: 'pending', error: { code: 'CHAT_ADMISSION_UNCERTAIN' } });
    expect(page).toHaveBeenCalledWith(
      { ownerId: 'local', audienceKey: 'gateway' },
      conversation.id,
      { beforeTurn: 2, limit: 100 },
    );
    expect((start.mock.calls[0]![0].payload as ChatLoopInput).history).toEqual([
      { role: 'user', text: 'User text' },
      { role: 'assistant', text: 'Actual reply' },
    ]);
  });
});

it('reports nested readiness from the exact published reference and handles missing references', async () => {
  const child = await t.container.repos.loops.create(
    'local',
    createSystemChatDefinition({ name: 'Nested', harness: 'codex' }),
  );
  await t.container.repos.loops.publish(child.loop.id);
  const current = await service.published(auth);
  const build = (loopId: string, version: 'latest' | number) =>
    LoopDefinitionSchema.parse({
      ...current.version.definition,
      nodes: current.version.definition.nodes.map((node) =>
        node.id === 'respond'
          ? {
              id: 'respond',
              kind: 'subloop',
              label: 'Nested reply',
              config: { loopRef: { loopId, version } },
            }
          : node,
      ),
    });
  for (const version of ['latest', 1] as const) {
    await t.container.repos.loops.saveDraft(current.loop.id, build(child.loop.id, version));
    await t.container.repos.loops.publish(current.loop.id);
    expect((await service.session(auth)).readiness.text.ready).toBe(true);
  }
  t.harness.preflightResult = {
    state: 'cli-missing',
    ok: false,
    authenticated: false,
    problems: [],
  };
  expect((await service.session(auth)).readiness.text.ready).toBe(false);
  await t.container.repos.loops.saveDraft(
    current.loop.id,
    build(t.container.ports.ids.next(), 'latest'),
  );
  await t.container.repos.loops.publish(current.loop.id);
  expect((await service.session(auth)).readiness.text.ready).toBe(false);
});

it('qualifies selected Ollama context metadata during readiness without starting inference', async () => {
  const { FakeHarness } = await import('@graphgoblin/engine/testing');
  const ollama = Object.assign(new FakeHarness([], 'ollama'), {
    contextWindow: vi.fn().mockRejectedValue(
      Object.assign(new Error('private unqualified metadata'), {
        code: 'HARNESS_CONTEXT_UNSUPPORTED',
      }),
    ),
  });
  t.container.ports.harnesses.ollama = ollama;
  const catalog = await t.container.repos.catalog.list();
  vi.spyOn(t.container.repos.catalog, 'list').mockResolvedValue([
    ...catalog,
    {
      harness: 'ollama',
      source: 'harness',
      model: 'fixture',
      displayName: 'Fixture',
      efforts: ['none'],
      defaultEffort: 'none',
      enabled: true,
    },
  ]);
  const definition = createSystemChatDefinition({ name: 'Gateway', harness: 'ollama' });
  const respond = definition.nodes.find((node) => node.id === 'respond');
  if (respond?.kind === 'inference') {
    respond.config.model = 'fixture';
    respond.config.effort = 'none';
  }
  const binding = await t.container.repos.chat.getBinding({
    ownerId: 'local',
    audienceKey: 'gateway',
  });
  await t.container.repos.loops.saveDraft(binding!.loopId, definition);
  await t.container.repos.loops.publish(binding!.loopId, definition);
  expect((await service.readiness(auth)).readiness.text).toMatchObject({
    ready: false,
    message: expect.stringContaining('not been qualified'),
  });
  expect(ollama.started).toHaveLength(0);
  expect(ollama.contextWindow.mock.calls[0]?.[0]).toMatchObject({
    model: 'fixture',
    turn: { prompt: '' },
  });
  ollama.contextWindow.mockRejectedValueOnce(new DOMException('private timeout', 'AbortError'));
  expect((await service.readiness(auth)).readiness.text).toMatchObject({
    ready: false,
    message: expect.stringContaining('connection could not be checked'),
  });
  ollama.contextWindow.mockResolvedValue({
    contextTokens: 4096,
    outputReserveTokens: 768,
    profile: 'fixture',
    fits: () => true,
  });
  expect((await service.readiness(auth)).readiness.text.ready).toBe(true);
  expect(ollama.started).toHaveLength(0);
});

it('derives a bounded title from the first text without another model call', async () => {
  const stored = await admitted();
  const conversation = await t.container.repos.chat.getConversation(
    { ownerId: 'local', audienceKey: 'gateway' },
    stored.conversationId,
  );
  const before = t.harness.started.length;
  expect((await service.conversation(auth, conversation!)).title).toBe('User text');
  expect(t.harness.started.length).toBe(before);
});

it('projects an actionable safe output limit without raw provider diagnostics', async () => {
  const stored = await admitted();
  await t.container.repos.runs.update(stored.runId, {
    status: 'failed',
    failure: {
      code: 'HARNESS_OUTPUT_LIMIT',
      nodeId: 'respond',
      message: 'PRIVATE_PROVIDER',
      resumable: false,
    },
  });
  expect((await service.project(stored)).error).toMatchObject({
    code: 'HARNESS_OUTPUT_LIMIT',
    message: expect.stringContaining('reply reached the model output limit'),
  });
  expect(JSON.stringify(await service.project(stored))).not.toContain('PRIVATE_PROVIDER');
});

it('projects fixed voice errors only from the pinned built-in normalizer and prioritizes native safety', async () => {
  const stored = await admitted();
  const run = await t.container.repos.runs.get(stored.runId);
  const pinned = await t.container.repos.loops.getVersion(run!.versionId);
  const preview = await t.container.voice.preview(
    'local',
    run!.loopId,
    stableHash(pinned!.definition),
    0,
  );
  const built = { ...pinned!, definition: preview.definition };
  const get = vi.spyOn(t.container.repos.loops, 'getVersion');
  const audio = {
    ...stored,
    input: { kind: 'audio' as const, audioId: t.container.ports.ids.next() },
  };
  await t.container.repos.runs.update(run!.id, {
    status: 'failed',
    failure: {
      code: 'SCRIPT_EXIT_CODE',
      nodeId: 'chat-normalize',
      message: 'PRIVATE',
      resumable: true,
      details: { stderr: 'VOICE_CLOUD_RATE_LIMITED' },
    },
  });
  get.mockResolvedValueOnce(built);
  expect((await service.project(audio)).error).toMatchObject({
    code: 'VOICE_CLOUD_RATE_LIMITED',
    message: expect.stringContaining('rate limited'),
  });
  const custom = structuredClone(built);
  const node = custom.definition.nodes.find((value) => value.id === 'chat-normalize');
  if (node?.kind === 'script') node.config.command = 'authored-command';
  get.mockResolvedValueOnce(custom);
  expect((await service.project(audio)).error?.code).toBe('CHAT_AUDIO_NORMALIZATION_INVALID');
  await t.container.repos.runs.update(run!.id, {
    failure: {
      code: 'SCRIPT_EXIT_CODE',
      nodeId: 'chat-normalize',
      message: 'PRIVATE',
      resumable: true,
      details: { stderr: 'VOICE_NO_SPEECH\nPRIVATE' },
    },
  });
  get.mockResolvedValueOnce(built);
  expect((await service.project(audio)).error?.code).toBe('CHAT_AUDIO_NORMALIZATION_INVALID');
  await t.container.repos.runs.update(run!.id, {
    failure: {
      code: 'SCRIPT_TERMINATION_UNCONFIRMED',
      nodeId: 'chat-normalize',
      message: 'PRIVATE',
      resumable: false,
      details: { stderr: 'VOICE_LOCAL_FAILED' },
    },
  });
  get.mockResolvedValueOnce(built);
  expect((await service.project(audio)).error).toMatchObject({
    code: 'SCRIPT_TERMINATION_UNCONFIRMED',
    message: expect.stringContaining('stop it before restarting'),
  });
});

it('addresses publication recovery to device users through the owner', async () => {
  const current = await service.published(auth);
  const preview = await t.container.voice.preview(
    'local',
    current.loop.id,
    stableHash(current.version.definition),
    0,
  );
  await t.container.repos.loops.saveDraft(current.loop.id, preview.definition);
  await t.container.repos.loops.publish(current.loop.id, preview.definition);
  await t.container.voice.update('local', {
    expectedRevision: 0,
    enabled: false,
    mode: 'cloud',
    cloudFallbackAllowed: false,
  });
  const published = await service.published(auth);
  vi.spyOn(service, 'published').mockResolvedValue(published);
  const state = await service.readiness({ ...auth, deviceId: t.container.ports.ids.next() });
  expect(state.readiness.audio).toMatchObject({
    ready: false,
    code: 'VOICE_PUBLISH_REQUIRED',
    message: expect.stringContaining('Ask the owner'),
  });
});

describe('off-turn dictation admission and owner dispatch (#623)', () => {
  const gateway = { ownerId: 'local', audienceKey: 'gateway' };
  const stranger: AuthContext = {
    ownerId: 'other-owner',
    actor: { kind: 'user', id: 'other-owner' },
    scopes: '*',
  };
  /** The local route that VoiceService.route reports as ready after a passing sample test. */
  const READY_LOCAL: VoiceRouteInfo = {
    ready: true,
    route: 'local',
    cloudFallbackAllowed: false,
    message: 'Local transcription on the gateway; audio stays here.',
  };
  const device = (): AuthContext => {
    const deviceId = t.container.ports.ids.next();
    return {
      ownerId: 'local',
      actor: { kind: 'system', id: `chat-device:${deviceId}` },
      scopes: [],
      deviceId,
    };
  };
  const invalidWav = () => {
    const wav = Buffer.from(voiceProbeSample());
    wav.writeUInt32LE(48_000, 24);
    return wav;
  };
  /** Enables owner voice and stages the guided preset as a draft of the gateway chat loop. */
  async function stageGuidedVoice() {
    await t.container.voice.update('local', {
      expectedRevision: 0,
      enabled: true,
      mode: 'local',
      cloudFallbackAllowed: false,
    });
    const current = await service.published(auth);
    const preview = await t.container.voice.preview(
      'local',
      current.loop.id,
      stableHash(current.version.definition),
      1,
    );
    const normalizer = preview.definition.nodes.find((node) => node.id === 'chat-normalize');
    expect(normalizer?.kind === 'script' ? normalizer.config.command : undefined).toBe(
      VOICE_NORMALIZER_COMMAND,
    );
    await t.container.repos.loops.saveDraft(current.loop.id, preview.definition);
    return {
      loopId: current.loop.id,
      text: current.version.definition,
      voice: preview.definition,
    };
  }
  async function publishGuidedVoice() {
    const staged = await stageGuidedVoice();
    await t.container.repos.loops.publish(staged.loopId, staged.voice);
    return staged;
  }
  /** Admission, as 'admitted' or its 409 refusal code, must agree with session.voice.ready. */
  async function expectAdmission(who: AuthContext, expected: string) {
    const outcome = await service.assertDictationReady(who).then(
      () => 'admitted',
      (error: unknown) => (error instanceof ChatError && error.status === 409 ? error.code : error),
    );
    expect(outcome).toBe(expected);
    expect((await service.session(who)).voice?.ready === true).toBe(expected === 'admitted');
  }

  it('admits only the currently published guided preset, never its draft or a later text-only version', async () => {
    vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    // A ready owner route admits nothing by itself: the standard text loop has no normalizer.
    await expect(service.assertDictationReady(auth)).rejects.toMatchObject({
      code: 'CHAT_AUDIO_UNAVAILABLE',
      status: 409,
      message: 'configure chat-normalize in the published system loop to enable audio',
    });
    expect((await service.session(auth)).voice).toBeUndefined();
    const staged = await stageGuidedVoice();
    await expectAdmission(auth, 'CHAT_AUDIO_UNAVAILABLE');
    await t.container.repos.loops.publish(staged.loopId, staged.voice);
    await expectAdmission(auth, 'admitted');
    expect((await service.session(auth)).voice).toMatchObject({ ready: true, route: 'local' });
    await t.container.repos.loops.saveDraft(staged.loopId, staged.text);
    await t.container.repos.loops.publish(staged.loopId, staged.text);
    await expectAdmission(auth, 'CHAT_AUDIO_UNAVAILABLE');
  });

  it('refuses a published preset whose owner route is not ready or whose voice settings changed', async () => {
    await publishGuidedVoice();
    // The actual owner route is enabled without a qualified local or cloud connection.
    await expect(service.assertDictationReady(auth)).rejects.toMatchObject({
      code: 'CHAT_AUDIO_UNAVAILABLE',
      status: 409,
      message: expect.stringContaining('connection test'),
    });
    expect((await service.readiness(auth)).readiness.audio).toMatchObject({
      ready: false,
      code: 'VOICE_NOT_READY',
    });
    expect((await service.session(auth)).voice?.ready).toBe(false);
    vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    await expectAdmission(auth, 'admitted');
    // Settings saved after publication are not the settings this chat loop carries.
    await t.container.voice.update('local', {
      expectedRevision: 1,
      enabled: true,
      mode: 'auto',
      cloudFallbackAllowed: false,
    });
    await expectAdmission(auth, 'CHAT_AUDIO_UNAVAILABLE');
    expect((await service.readiness(auth)).readiness.audio).toMatchObject({
      ready: false,
      code: 'VOICE_PUBLISH_REQUIRED',
    });
  });

  it('refuses dictation, as it refuses voice messages, while the published chat loop is not ready', async () => {
    await publishGuidedVoice();
    vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    await expectAdmission(auth, 'admitted');
    t.harness.preflightResult = {
      state: 'cli-missing',
      ok: false,
      authenticated: false,
      problems: [],
    };
    await expectAdmission(auth, 'CHAT_AUDIO_UNAVAILABLE');
    expect((await service.readiness(auth)).readiness.audio).toMatchObject({
      ready: false,
      code: 'CHAT_NOT_READY',
    });
  });

  it('refuses dictation for a custom normalizer that still accepts voice messages', async () => {
    const { loopId, voice } = await stageGuidedVoice();
    const custom = structuredClone(voice);
    const normalizer = custom.nodes.find((node) => node.id === 'chat-normalize');
    if (normalizer?.kind !== 'script')
      throw new Error('the guided preset stages a script normalizer');
    normalizer.config.command = 'authored-normalizer';
    await t.container.repos.loops.saveDraft(loopId, custom);
    await t.container.repos.loops.publish(loopId, custom);
    // The configured owner route is ready, but a custom normalizer has no off-turn equivalent.
    vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    const state = await service.readiness(auth);
    expect(state.readiness.audio).toMatchObject({
      ready: true,
      message: expect.stringContaining('custom loop'),
    });
    expect(state.voice).toBeUndefined();
    await expect(service.assertDictationReady(auth)).rejects.toMatchObject({
      code: 'CHAT_DICTATION_UNAVAILABLE',
      status: 409,
      message: expect.stringContaining('Send a voice message or text instead'),
    });
    expect((await service.session(auth)).voice).toBeUndefined();
  });

  it('refuses the built-in normalizer with authored arguments wherever voice readiness is read, then admits it without them', async () => {
    const { loopId, voice } = await stageGuidedVoice();
    const withArguments = structuredClone(voice);
    const normalizer = withArguments.nodes.find((node) => node.id === 'chat-normalize');
    if (normalizer?.kind !== 'script')
      throw new Error('the guided preset stages a script normalizer');
    expect(normalizer.config.args).toEqual([]);
    normalizer.config.args = ['--private-argument'];
    await t.container.repos.loops.saveDraft(loopId, withArguments);
    await t.container.repos.loops.publish(loopId, withArguments);
    // Earlier refusals keep their precedence: the actual owner route is not qualified yet.
    expect((await service.readiness(auth)).readiness.audio).toMatchObject({
      ready: false,
      code: 'VOICE_NOT_READY',
    });
    // With the qualified route substituted, only the published helper itself can refuse.
    vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    const draft: VoiceTranscription = { text: 'Draft to edit before Send', route: 'local' };
    const transcribe = vi.spyOn(t.container.voice, 'transcribe').mockResolvedValue(draft);
    const signal = new AbortController().signal;
    // The HTTP route admits before it dispatches (C1/B2); its source is outside this suite.
    const admitThenDispatch = async (who: AuthContext) => {
      await service.assertDictationReady(who);
      return service.transcribe(who, voiceProbeSample(), signal);
    };
    const state = await service.readiness(auth);
    expect(state.readiness.audio).toMatchObject({
      ready: false,
      code: 'CHAT_AUDIO_UNAVAILABLE',
      message: expect.stringContaining('takes no arguments'),
    });
    expect(state.voice).toMatchObject({
      ready: false,
      route: 'local',
      message: state.readiness.audio.message,
    });
    await expectAdmission(auth, 'CHAT_AUDIO_UNAVAILABLE');
    await expect(admitThenDispatch(auth)).rejects.toMatchObject({
      code: 'CHAT_AUDIO_UNAVAILABLE',
      status: 409,
      message: state.readiness.audio.message,
    });
    expect(JSON.stringify(await service.session(auth))).not.toContain('--private-argument');
    // A paired device is refused through the same published loop with owner-directed wording.
    const published = await service.published(auth);
    const pairedBinding = vi.spyOn(service, 'published').mockResolvedValue(published);
    const paired = device();
    await expectAdmission(paired, 'CHAT_AUDIO_UNAVAILABLE');
    const session = await service.session(paired);
    expect(session.readiness.audio).toMatchObject({
      ready: false,
      code: 'CHAT_AUDIO_UNAVAILABLE',
      message: expect.stringContaining('Ask the owner'),
    });
    expect(session.voice).toMatchObject({
      ready: false,
      message: session.readiness.audio.message,
    });
    expect(JSON.stringify(session)).not.toContain('--private-argument');
    await expect(admitThenDispatch(paired)).rejects.toMatchObject({
      code: 'CHAT_AUDIO_UNAVAILABLE',
      status: 409,
    });
    expect(transcribe).not.toHaveBeenCalled();
    pairedBinding.mockRestore();
    // Republishing the preset without arguments restores admission and its one dispatch.
    await t.container.repos.loops.saveDraft(loopId, voice);
    await t.container.repos.loops.publish(loopId, voice);
    await expectAdmission(auth, 'admitted');
    await expect(admitThenDispatch(auth)).resolves.toBe(draft);
    expect(transcribe.mock.calls.map(([owner]) => owner)).toEqual(['local']);
  });

  it('anchors the refusal in the actual voice-message helper: the built-in normalizer runs only without arguments', async () => {
    const { loopId, voice } = await publishGuidedVoice();
    const sendText = async (text: string) => {
      const conversation = await freshConversation();
      const requestId = randomUUID();
      await service.send(auth, conversation.id, { requestId, input: { kind: 'text', text } });
      await t.idle();
      const stored = (await t.container.repos.chat.findRequest(
        gateway,
        conversation.id,
        requestId,
      ))!;
      return {
        run: await t.container.repos.runs.get(stored.runId),
        turn: await service.project(stored),
      };
    };
    // Empty arguments: VoiceService.normalize hands this text turn on to the reply.
    t.harness.script([{ finalText: 'Preset reply' }]);
    const accepted = await sendText('Through the guided preset');
    expect(accepted.run?.status).toBe('succeeded');
    expect(accepted.turn.response?.reply).toBe('Preset reply');
    const withArguments = structuredClone(voice);
    const normalizer = withArguments.nodes.find((node) => node.id === 'chat-normalize');
    if (normalizer?.kind !== 'script')
      throw new Error('the guided preset stages a script normalizer');
    normalizer.config.args = ['--private-argument'];
    await t.container.repos.loops.saveDraft(loopId, withArguments);
    await t.container.repos.loops.publish(loopId, withArguments);
    // Authored arguments: the same helper refuses every turn, text included, before model work.
    const started = t.harness.started.length;
    const refused = await sendText('Through authored arguments');
    expect(refused.run).toMatchObject({
      status: 'failed',
      failure: {
        code: 'SCRIPT_EXIT_CODE',
        nodeId: 'chat-normalize',
        details: { stderr: 'VOICE_HELPER_INVALID' },
      },
    });
    expect(refused.turn.error?.code).toBe('SCRIPT_EXIT_CODE');
    expect(JSON.stringify(refused.turn)).not.toContain('--private-argument');
    expect(t.harness.started.length).toBe(started);
  });

  it('binds admission to the requesting audience and owner rather than the ready gateway preset', async () => {
    await publishGuidedVoice();
    vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    await expectAdmission(auth, 'admitted');
    // A device audience without its own published binding is not admitted by the gateway binding.
    const unpaired = device();
    expect((await service.readiness(unpaired)).readiness.audio).toMatchObject({
      ready: false,
      code: 'CHAT_NOT_READY',
    });
    await expectAdmission(unpaired, 'CHAT_AUDIO_UNAVAILABLE');
    // Another owner has no binding here, and a corrupt binding never lends it this owner's loop.
    await expectAdmission(stranger, 'CHAT_AUDIO_UNAVAILABLE');
    const binding = await t.container.repos.chat.getBinding(gateway);
    vi.spyOn(t.container.repos.chat, 'getBinding').mockResolvedValue(binding);
    await expect(service.published(stranger)).rejects.toMatchObject({ code: 'CHAT_NOT_READY' });
    await expectAdmission(stranger, 'CHAT_AUDIO_UNAVAILABLE');
    await expectAdmission(auth, 'admitted');
  });

  it('admits a device through its own published guided preset with owner-directed refusals', async () => {
    await publishGuidedVoice();
    // Pairing is outside this fixture: the device binding is substituted by this published preset.
    const published = await service.published(auth);
    vi.spyOn(service, 'published').mockResolvedValue(published);
    const paired = device();
    await expect(service.assertDictationReady(paired)).rejects.toMatchObject({
      code: 'CHAT_AUDIO_UNAVAILABLE',
      status: 409,
      message: expect.stringContaining('Ask the owner'),
    });
    vi.spyOn(t.container.voice, 'route').mockResolvedValue(READY_LOCAL);
    await expectAdmission(paired, 'admitted');
    expect((await service.session(paired)).voice).toMatchObject({ ready: true, route: 'local' });
  });

  it('dispatches to the configured voice service as the caller owner with the exact bytes, signal and outcome', async () => {
    // No admission or credential check is repeated here; the HTTP route owns both (C1/B2).
    const result: VoiceTranscription = { text: 'Editable before Send', route: 'local' };
    const transcribe = vi.spyOn(t.container.voice, 'transcribe').mockResolvedValue(result);
    const audio = voiceProbeSample();
    const controller = new AbortController();
    await expect(service.transcribe(auth, audio, controller.signal)).resolves.toBe(result);
    // A device or API key dispatches as its owner; neither the device nor the actor names a route.
    await service.transcribe({ ...device(), ownerId: 'owner-b' }, audio, controller.signal);
    await service.transcribe(
      { ownerId: 'owner-c', actor: { kind: 'api-key', id: 'key-c' }, scopes: ['chat:write'] },
      audio,
      controller.signal,
    );
    expect(transcribe.mock.calls.map(([owner]) => owner)).toEqual(['local', 'owner-b', 'owner-c']);
    for (const [, bytes, signal] of transcribe.mock.calls) {
      expect(bytes).toBe(audio);
      expect(signal).toBe(controller.signal);
    }
    const refusal = new ChatError(
      'VOICE_SECRET_MISSING',
      409,
      'Voice transcription is not ready on this gateway.',
    );
    transcribe.mockRejectedValueOnce(refusal);
    await expect(service.transcribe(auth, audio, controller.signal)).rejects.toBe(refusal);
    // Caller cancellation reaches a dispatch that is already waiting on its provider.
    const cancelled = new ChatError(
      'VOICE_TRANSCRIPTION_CANCELLED',
      499,
      'Transcription was cancelled.',
    );
    transcribe.mockImplementationOnce(
      (_owner, _audio, signal) =>
        new Promise<VoiceTranscription>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(cancelled), { once: true });
        }),
    );
    const pending = service.transcribe(auth, audio, controller.signal);
    controller.abort();
    await expect(pending).rejects.toBe(cancelled);
  });

  it('stores no conversation, turn, run or model work around refused or completed dictation', async () => {
    const stored = await admitted();
    const snapshot = async () => ({
      conversations: await t.container.repos.chat.listConversations(gateway, {}),
      turns: (await t.container.repos.chat.listTurns(gateway, stored.conversationId, {})).map(
        (turn) => turn.id,
      ),
      runs: (await t.container.repos.runs.list({})).map((run) => run.id),
      started: t.harness.started.length,
    });
    const before = await snapshot();
    expect(before.turns).toEqual([stored.id]);
    expect(before.runs).toEqual([stored.runId]);
    const live = new AbortController().signal;
    // The actual configured voice service refuses: owner voice is off, so no route is ready.
    await expect(service.transcribe(auth, voiceProbeSample(), live)).rejects.toMatchObject({
      code: 'VOICE_NOT_READY',
      status: 409,
    });
    await expect(service.transcribe(auth, invalidWav(), live)).rejects.toMatchObject({
      code: 'CHAT_AUDIO_INVALID_WAV',
      status: 400,
    });
    const left = new AbortController();
    left.abort();
    await expect(service.transcribe(auth, voiceProbeSample(), left.signal)).rejects.toMatchObject({
      code: 'VOICE_TRANSCRIPTION_CANCELLED',
      status: 499,
    });
    // A completed transcript is returned to its caller only.
    const draft: VoiceTranscription = { text: 'Draft to edit before Send', route: 'local' };
    vi.spyOn(t.container.voice, 'transcribe').mockResolvedValue(draft);
    expect(await service.transcribe(auth, voiceProbeSample(), live)).toBe(draft);
    expect(await snapshot()).toEqual(before);
  });

  it('holds one configured dispatch per owner and cancels before dispatch when its caller leaves', async () => {
    let release!: (route: VoiceRouteInfo) => void;
    const pinning = new Promise<VoiceRouteInfo>((resolve) => {
      release = resolve;
    });
    const unset: VoiceRouteInfo = {
      ready: false,
      cloudFallbackAllowed: false,
      message: 'Set up voice in gateway settings.',
    };
    const route = vi
      .spyOn(t.container.voice, 'route')
      .mockImplementation((ownerId) => (ownerId === 'local' ? pinning : Promise.resolve(unset)));
    const caller = new AbortController();
    const first = service.transcribe(auth, voiceProbeSample(), caller.signal);
    const live = new AbortController().signal;
    await expect(service.transcribe(auth, voiceProbeSample(), live)).rejects.toMatchObject({
      code: 'CHAT_AUDIO_BUSY',
      status: 429,
    });
    // Another owner is neither blocked by nor routed through this owner's dispatch.
    await expect(service.transcribe(stranger, voiceProbeSample(), live)).rejects.toMatchObject({
      code: 'VOICE_NOT_READY',
      status: 409,
    });
    // The caller leaves while the route is pinned. A dispatch would instead have created the
    // private dictation directory and reported this owner's missing local configuration.
    caller.abort();
    release(READY_LOCAL);
    await expect(first).rejects.toMatchObject({
      code: 'VOICE_TRANSCRIPTION_CANCELLED',
      status: 499,
    });
    expect(existsSync(join(t.dataDir, 'voice', 'transcriptions'))).toBe(false);
    const routed = route.mock.calls.map(([ownerId]) => ownerId);
    expect(routed.toSorted()).toEqual(['local', 'other-owner']);
    // The settled dispatch releases this owner: its next recording is judged on its own bytes.
    await expect(service.transcribe(auth, invalidWav(), live)).rejects.toMatchObject({
      code: 'CHAT_AUDIO_INVALID_WAV',
      status: 400,
    });
  });
});
