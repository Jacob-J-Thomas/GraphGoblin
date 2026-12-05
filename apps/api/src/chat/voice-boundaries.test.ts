import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CHAT_MAX_AUDIO_BYTES,
  JsonValueSchema,
  VOICE_CONFIG_KEY,
  VOICE_NORMALIZER_COMMAND,
} from '@graphgoblin/contracts';
import type { ChatQueue, ChatRequest, ContextThread } from '@graphgoblin/contracts';
import type { ScriptRunRequest, ScriptRunResult } from '@graphgoblin/engine';
import { VoiceProviderError } from '@graphgoblin/infrastructure/process';
import {
  stableHash,
  SYSTEM_CHAT_SCRIPT_PROMPT,
  SYSTEM_CHAT_TEXT_PROMPT,
} from '@graphgoblin/domain';
import { ChatError } from './errors.js';
import { ChatService } from './service.js';
import { VoiceService, VoiceScripts } from './voice-service.js';
import { voiceProbeSample } from './voice-sample.js';
import { createTestApp, type TestApp } from '../testing/test-app.js';

let t: TestApp;
const cloud = {
  provider: 'openai' as const,
  model: 'gpt-transcribe' as const,
  secretName: 'voice.openai.transcription',
};
const sampleText = 'My fellow Americans ask what your country can do';
beforeEach(async () => {
  t = await createTestApp();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await t.close();
});

function fakeCloud() {
  const runner = { run: vi.fn() };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ text: sampleText }))));
  const voice = new VoiceService(t.container, runner, fetcher);
  t.container.voice = voice;
  t.container.ports.scripts = new VoiceScripts(runner, voice);
  return { voice, fetcher, runner };
}
async function configureCloud(voice: VoiceService) {
  await t.container.repos.secretsFor('local').set(cloud.secretName, 'PRIVATE_TRANSCRIPTION_KEY');
  await voice.update('local', {
    expectedRevision: 0,
    enabled: true,
    mode: 'cloud',
    cloudFallbackAllowed: false,
    cloud,
  });
  await voice.probe('local', 'cloud', 1, true);
}
async function publishPreset(voice = t.container.voice, revision = 0) {
  const [item] = await voice.loops('local');
  if (!item) throw new Error('Missing gateway fixture');
  const preview = await voice.preview('local', item.loopId, item.definitionHash, revision);
  await t.container.repos.loops.saveDraft(item.loopId, preview.definition);
  await t.container.repos.loops.publish(item.loopId, preview.definition);
  return preview;
}
function uploadHeaders(wav: Buffer, authorization?: string) {
  return {
    'content-type': 'audio/wav',
    'idempotency-key': randomUUID(),
    'x-content-sha256': createHash('sha256').update(wav).digest('hex'),
    ...(authorization ? { authorization } : {}),
  };
}

describe('cloud voice admission and pinned execution', () => {
  it.each([
    { change: 'credential', audience: 'gateway' },
    { change: 'configuration', audience: 'gateway' },
    { change: 'credential', audience: 'device' },
    { change: 'configuration', audience: 'device' },
    { change: 'publication', audience: 'gateway' },
    { change: 'publication', audience: 'device' },
    { change: 'commit-configuration', audience: 'gateway' },
    { change: 'commit-configuration', audience: 'device' },
  ] as const)(
    'retains queued $audience audio when its $change changes before admission, then Continues once',
    async ({ change, audience }) => {
      const { voice, fetcher, runner } = fakeCloud();
      await configureCloud(voice);
      await publishPreset(voice, 1);
      let audienceKey = 'gateway';
      let headers: Record<string, string> = {};
      if (audience === 'device') {
        const token = `ggd_${'B'.repeat(43)}`;
        const codeHash = 'b'.repeat(64);
        await t.container.repos.chat.createPairing(
          'local',
          codeHash,
          new Date(t.clock.now().getTime() + 600_000).toISOString(),
        );
        const device = await t.container.repos.chat.claimPairing({
          codeHash,
          claimId: randomUUID(),
          tokenHash: createHash('sha256').update(token).digest('hex'),
          label: 'Queued voice phone',
        });
        audienceKey = `device:${device.id}`;
        headers = { authorization: `Bearer ${token}` };
      }
      const scope = { ownerId: 'local', audienceKey };
      const conversation = await t.container.repos.chat.createConversation(scope);
      const base = `/chat/conversations/${conversation.id}`;
      const queue = async () =>
        (await t.app.inject({ url: `${base}/queue`, headers })).json<ChatQueue>();
      const recover = async (requestId: string) =>
        (await t.app.inject({ url: `${base}/requests/${requestId}`, headers })).json<ChatRequest>();
      const advance = async () => {
        await new ChatService(t.container).advanceQueues();
        await t.idle();
      };
      const wav = voiceProbeSample();
      const upload = await t.app.inject({
        method: 'POST',
        url: '/chat/audio',
        headers: uploadHeaders(wav, headers.authorization),
        payload: wav,
      });
      expect(upload.statusCode, upload.body).toBe(201);
      const audioId = upload.json<{ id: string }>().id;
      const originalAudio = await t.container.repos.chat.getAudio(scope, audioId);
      expect(originalAudio).toMatchObject({ state: 'ready' });
      const normalization = vi.spyOn(voice, 'normalize');
      t.harness.script([{ finalText: 'first reply' }, { finalText: 'heard retained audio' }]);
      // Hold an actual native text run without a timing-dependent sleep or provider call.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const start = t.harness.start.bind(t.harness);
      vi.spyOn(t.harness, 'start').mockImplementationOnce((request, signal) => {
        const session = start(request, signal);
        return { ...session, result: gate.then(() => session.result) };
      });
      const request = {
        requestId: randomUUID(),
        input: { kind: 'audio' as const, audioId, caption: 'Keep this caption' },
      };
      const publishCurrent = async (revision: number) => {
        for (const item of await voice.loops('local')) {
          const preview = await voice.preview('local', item.loopId, item.definitionHash, revision);
          await t.container.repos.loops.saveDraft(item.loopId, preview.definition);
          await t.container.repos.loops.publish(item.loopId, preview.definition);
        }
      };
      const changeConfiguration = async () => {
        await voice.update('local', {
          expectedRevision: 1,
          enabled: true,
          mode: 'cloud',
          cloud,
          cloudFallbackAllowed: true,
        });
      };
      let accepted: ChatRequest;
      let publicationTask: ReturnType<typeof t.harness.preflight> | undefined;
      let publicationHold: Promise<void> | undefined;
      let restorePublication: (() => void) | undefined;
      try {
        const first = await t.app.inject({
          method: 'POST',
          url: `${base}/turns`,
          headers,
          payload: { requestId: randomUUID(), input: { kind: 'text', text: 'hold the queue' } },
        });
        expect(first.statusCode, first.body).toBe(202);
        await vi.waitFor(() => expect(t.harness.started).toHaveLength(1));
        const waiting = await t.app.inject({
          method: 'POST',
          url: `${base}/turns`,
          headers,
          payload: request,
        });
        expect(waiting.statusCode, waiting.body).toBe(202);
        accepted = waiting.json<ChatRequest>();
        expect(accepted).toMatchObject({ state: 'pending', input: request.input });
        expect(accepted).not.toHaveProperty('runId');
        if (change === 'credential') {
          await t.container.repos.secretsFor('local').delete(cloud.secretName);
        } else if (change === 'publication') {
          // Isolate this exact pinned plan from pollers that could observe half-updated setup.
          // Competing dispatch and Continue races remain exercised by their separate controls.
          let claimed = false;
          const head = t.container.repos.chat.queue.head.bind(t.container.repos.chat.queue);
          const headSpy = vi
            .spyOn(t.container.repos.chat.queue, 'head')
            .mockImplementation(async (...args) => {
              const row = await head(...args);
              if (row?.requestId === request.requestId) {
                if (claimed) return undefined;
                claimed = true;
              }
              return row;
            });
          const blocked = t.container.repos.chat.queue.blocked.bind(t.container.repos.chat.queue);
          const blockedSpy = vi
            .spyOn(t.container.repos.chat.queue, 'blocked')
            .mockImplementation((scope, row, error) => {
              const task = blocked(scope, row, error);
              if (row.requestId === request.requestId) publicationHold ??= task;
              return task;
            });
          const preflight = t.harness.preflight.bind(t.harness);
          const preflightSpy = vi.spyOn(t.harness, 'preflight').mockImplementationOnce(() => {
            publicationTask = (async () => {
              const result = await preflight();
              await changeConfiguration();
              await voice.probe('local', 'cloud', 2, true);
              await publishCurrent(2);
              return result;
            })();
            return publicationTask;
          });
          restorePublication = () => {
            headSpy.mockRestore();
            blockedSpy.mockRestore();
            preflightSpy.mockRestore();
          };
        } else if (change === 'commit-configuration') {
          const create = t.container.ports.admission.create.bind(t.container.ports.admission);
          vi.spyOn(t.container.ports.admission, 'create').mockImplementationOnce(async (input) => {
            await changeConfiguration();
            return create(input);
          });
        } else await changeConfiguration();
      } finally {
        release();
      }
      await t.idle();
      try {
        await advance();
        if (change === 'publication') {
          // idle() covers admitted execution, not an asynchronous pre-admission policy owned
          // by another poller. Join both the real mutation and its first durable refusal.
          await vi.waitFor(() => expect(publicationTask).toBeDefined());
          await publicationTask;
          await vi.waitFor(() => expect(publicationHold).toBeDefined());
          await publicationHold;
        }
      } finally {
        restorePublication?.();
      }
      const held = await queue();
      expect({
        hold: held.hold?.reason,
        receipt: await recover(request.requestId),
        audio: await t.container.repos.chat.getAudio(scope, audioId),
        runs: (await t.container.repos.runs.list({})).length,
        normalizations: normalization.mock.calls.length,
        providerCalls: fetcher.mock.calls.length,
      }).toMatchObject({
        hold: 'unavailable',
        receipt: { id: accepted.id, state: 'pending', input: request.input },
        audio: { state: 'ready' },
        runs: 1,
        normalizations: 1,
        providerCalls: change === 'publication' ? 2 : 1,
      });
      expect(held.items).toHaveLength(1);
      expect(held.items[0]).toMatchObject({
        id: accepted.id,
        requestId: request.requestId,
        input: request.input,
        error: {
          code: ['publication', 'commit-configuration'].includes(change)
            ? 'CHAT_NOT_READY'
            : 'CHAT_AUDIO_UNAVAILABLE',
        },
      });
      expect(held.items[0]).not.toHaveProperty('runId');
      expect(await t.container.repos.runs.list({})).toHaveLength(1);
      expect(await t.container.repos.chat.getAudio(scope, audioId)).toEqual(originalAudio);
      expect(await readFile(originalAudio!.path)).toEqual(wav);
      expect(fetcher).toHaveBeenCalledTimes(change === 'publication' ? 2 : 1); // Explicit probes only.
      expect(normalization).toHaveBeenCalledOnce(); // The first text run, no audio invocation.
      expect(runner.run).not.toHaveBeenCalled();
      const duplicate = await t.app.inject({
        method: 'POST',
        url: `${base}/turns`,
        headers,
        payload: request,
      });
      expect(duplicate.statusCode, duplicate.body).toBe(202);
      expect(duplicate.json<ChatRequest>()).toEqual(held.items[0]);
      if (audience === 'device') {
        expect((await t.app.inject(`${base}/requests/${request.requestId}`)).statusCode).toBe(404);
      }
      if (change === 'credential') {
        await t.container.repos
          .secretsFor('local')
          .set(cloud.secretName, 'PRIVATE_TRANSCRIPTION_KEY');
      }
      if (change !== 'publication') {
        const revision = change === 'credential' ? 1 : 2;
        await voice.probe('local', 'cloud', revision, true);
        if (change !== 'credential') await publishCurrent(revision);
      }
      await advance();
      expect((await queue()).hold).toEqual(held.hold);
      expect(await recover(request.requestId)).toEqual(held.items[0]);
      const continued = await Promise.all(
        Array.from({ length: 3 }, () =>
          t.app.inject({
            method: 'POST',
            url: `${base}/queue/continue`,
            headers,
            payload: { holdToken: held.hold!.token },
          }),
        ),
      );
      expect(continued.map((result) => result.statusCode)).toEqual([200, 200, 200]);
      await t.idle();
      await advance();
      expect(await recover(request.requestId)).toMatchObject({
        id: accepted.id,
        requestId: request.requestId,
        turn: 2,
        runStatus: 'succeeded',
        input: request.input,
        inputTranscript: `Keep this caption\n\n${sampleText}`,
        response: { reply: 'heard retained audio' },
      });
      expect(await t.container.repos.chat.getAudio(scope, audioId)).toMatchObject({
        state: 'consumed',
        consumedTurnId: accepted.id,
      });
      expect(await queue()).toEqual({ items: [] });
      expect(await t.container.repos.runs.list({})).toHaveLength(2);
      expect(t.harness.started).toHaveLength(2);
      expect(t.harness.started[1]!.turn.prompt).toContain(`Keep this caption\n\n${sampleText}`);
      expect(fetcher).toHaveBeenCalledTimes(3); // Two explicit probes and one admitted transcription.
      expect(normalization).toHaveBeenCalledTimes(2);
      expect(runner.run).not.toHaveBeenCalled();
    },
  );

  it('binds paired-device cloud execution to admitted audio and refuses a credential revoked after route selection', async () => {
    const { voice, fetcher, runner } = fakeCloud();
    await configureCloud(voice);
    await publishPreset(voice, 1);
    const token = `ggd_${'A'.repeat(43)}`;
    const authorization = `Bearer ${token}`;
    const codeHash = 'a'.repeat(64);
    await t.container.repos.chat.createPairing(
      'local',
      codeHash,
      new Date(t.clock.now().getTime() + 600_000).toISOString(),
    );
    const device = await t.container.repos.chat.claimPairing({
      codeHash,
      claimId: randomUUID(),
      tokenHash: createHash('sha256').update(token).digest('hex'),
      label: 'Voice phone',
    });
    const conversation = await t.container.repos.chat.createConversation({
      ownerId: 'local',
      audienceKey: `device:${device.id}`,
    });
    const wav = voiceProbeSample();
    const upload = await t.app.inject({
      method: 'POST',
      url: '/chat/audio',
      headers: uploadHeaders(wav, authorization),
      payload: wav,
    });
    expect(upload.statusCode, upload.body).toBe(201);
    fetcher.mockImplementationOnce(() =>
      Promise.resolve(new Response(JSON.stringify({ text: 'Device transcript' }))),
    );
    t.harness.script([{ finalText: 'Heard on the phone' }]);
    const send = async (audioId: string) =>
      t.app.inject({
        method: 'POST',
        url: `/chat/conversations/${conversation.id}/turns`,
        headers: { authorization },
        payload: { requestId: randomUUID(), input: { kind: 'audio', audioId } },
      });
    const accepted = await send(upload.json().id);
    expect(accepted.statusCode, accepted.body).toBe(202);
    await t.idle();
    const turn = (
      await t.app.inject({ url: `/chat/turns/${accepted.json().id}`, headers: { authorization } })
    ).json();
    expect(turn).toMatchObject({
      runStatus: 'succeeded',
      inputTranscript: 'Device transcript',
      voice: { route: 'cloud', cloudProvider: 'OpenAI' },
      response: { reply: 'Heard on the phone' },
    });
    expect(JSON.stringify(turn)).not.toContain('PRIVATE_TRANSCRIPTION_KEY');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(runner.run).not.toHaveBeenCalled();

    // Recheck the actual pinned helper against file/metadata tampering after successful admission.
    const thread = await t.container.repos.runs.getInitialThread(turn.runId);
    const version = await t.container.repos.loops.getVersion(thread!.run.versionId);
    const helper = version!.definition.nodes.find((node) => node.id === 'chat-normalize');
    if (helper?.kind !== 'script') throw new Error('Missing fixture helper');
    const request: ScriptRunRequest = {
      command: VOICE_NORMALIZER_COMMAND,
      args: [],
      cwd: t.dataDir,
      env: { GG_VOICE_CONFIG: helper.config.env!.GG_VOICE_CONFIG! },
      stdin: JSON.stringify(thread),
      signal: new AbortController().signal,
    };
    const audio = await t.container.repos.chat.getAudio(
      { ownerId: 'local', audienceKey: `device:${device.id}` },
      upload.json().id,
    );
    if (!audio) throw new Error('Missing admitted audio');
    const audioRead = vi.spyOn(t.container.repos.chat, 'getAudio');
    for (const metadata of [
      undefined,
      { ...audio, path: join(t.dataDir, 'unadmitted-file.wav') },
      { ...audio, bytes: audio.bytes + 2 },
      { ...audio, mimeType: 'audio/mpeg' },
      { ...audio, state: 'ready' as const },
    ]) {
      audioRead.mockResolvedValueOnce(metadata);
      expect(await voice.normalize(request)).toMatchObject({ stderr: 'VOICE_AUDIO_UNAVAILABLE' });
    }
    audioRead.mockRestore();
    const altered = Buffer.from(wav);
    altered[altered.length - 1] = altered[altered.length - 1]! ^ 1;
    await writeFile(audio.path, altered);
    expect(await voice.normalize(request)).toMatchObject({ stderr: 'VOICE_AUDIO_CHANGED' });
    await writeFile(audio.path, wav);
    const unavailableRoute = vi.spyOn(voice, 'route').mockResolvedValueOnce({
      ready: false,
      cloudFallbackAllowed: false,
      message: 'Retest voice.',
    });
    expect(await voice.normalize(request)).toMatchObject({ stderr: 'VOICE_NOT_READY' });
    unavailableRoute.mockRestore();
    const configured = await voice.config('local');
    await t.container.repos.settings.set(
      'local',
      VOICE_CONFIG_KEY,
      JsonValueSchema.parse({ ...configured, enabled: false }),
    );
    expect(await voice.normalize(request)).toMatchObject({ stderr: 'VOICE_CONFIG_CHANGED' });
    await t.container.repos.settings.set(
      'local',
      VOICE_CONFIG_KEY,
      JsonValueSchema.parse(configured),
    );
    expect(fetcher).toHaveBeenCalledTimes(2);

    const nextUpload = await t.app.inject({
      method: 'POST',
      url: '/chat/audio',
      headers: uploadHeaders(wav, authorization),
      payload: wav,
    });
    expect(nextUpload.statusCode).toBe(201);
    const route = voice.route.bind(voice);
    const normalize = voice.normalize.bind(voice);
    const normalization = vi.spyOn(voice, 'normalize').mockImplementationOnce(async (request) => {
      // Admission also checks readiness. Race the pinned normalizer's route selection specifically,
      // after that check, so this still exercises credential revocation before provider dispatch.
      const selection = vi.spyOn(voice, 'route').mockImplementationOnce(async (...args) => {
        const selected = await route(...args);
        await t.container.repos.secretsFor('local').delete(cloud.secretName);
        return selected;
      });
      try {
        return await normalize(request);
      } finally {
        selection.mockRestore();
      }
    });
    const revoked = await send(nextUpload.json().id);
    expect(revoked.statusCode, revoked.body).toBe(202);
    await t.idle();
    expect(
      (
        await t.app.inject({ url: `/chat/turns/${revoked.json().id}`, headers: { authorization } })
      ).json(),
    ).toMatchObject({
      runStatus: 'failed',
      voice: { route: 'cloud' },
      error: { code: 'VOICE_SECRET_MISSING' },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(t.harness.started).toHaveLength(1);
    expect(normalization).toHaveBeenCalledOnce();
  });

  it('requires explicit permission for automatic cloud routing and fresh qualification after each policy change', async () => {
    const { voice } = fakeCloud();
    await t.container.repos.secretsFor('local').set(cloud.secretName, 'test-key');
    for (const [index, policy] of [
      { mode: 'auto' as const, cloudFallbackAllowed: false, ready: false },
      { mode: 'auto' as const, cloudFallbackAllowed: true, ready: true },
      { mode: 'local' as const, cloudFallbackAllowed: true, ready: false },
    ].entries()) {
      await voice.update('local', {
        expectedRevision: index,
        enabled: true,
        cloud,
        mode: policy.mode,
        cloudFallbackAllowed: policy.cloudFallbackAllowed,
      });
      expect((await voice.route('local')).ready).toBe(false);
      await voice.probe('local', 'cloud', index + 1, true);
      expect((await voice.route('local')).ready).toBe(policy.ready);
    }
  });

  it('does not cache a cloud qualification if the credential changes during the sample', async () => {
    const { voice, fetcher } = fakeCloud();
    await t.container.repos.secretsFor('local').set(cloud.secretName, 'before');
    await voice.update('local', {
      expectedRevision: 0,
      enabled: true,
      mode: 'cloud',
      cloudFallbackAllowed: false,
      cloud,
    });
    fetcher.mockImplementationOnce(async () => {
      await t.container.repos.secretsFor('local').set(cloud.secretName, 'after');
      return new Response(JSON.stringify({ text: sampleText }));
    });
    await expect(voice.probe('local', 'cloud', 1, true)).rejects.toMatchObject({
      code: 'VOICE_PROBE_STALE',
    });
    expect(await voice.probes('local')).toEqual([]);
    expect((await voice.route('local')).ready).toBe(false);
  });
});

describe('guided setup failures and acknowledgement recovery', () => {
  it('rejects relative local paths and admits only one concurrent configuration revision', async () => {
    const voice = t.container.voice;
    for (const local of [
      { executable: 'whisper-cli', modelPath: '/models/tiny.bin' },
      { executable: '/bin/whisper-cli', modelPath: 'tiny.bin' },
    ]) {
      await expect(
        voice.update('local', {
          expectedRevision: 0,
          enabled: true,
          mode: 'local',
          cloudFallbackAllowed: false,
          local,
        }),
      ).rejects.toMatchObject({ code: 'VOICE_LOCAL_PATH_INVALID' });
    }
    const value = {
      expectedRevision: 0,
      enabled: true,
      mode: 'cloud' as const,
      cloudFallbackAllowed: false,
      cloud,
    };
    const results = await Promise.allSettled([
      voice.update('local', value),
      voice.update('local', value),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect(rejected?.status === 'rejected' ? rejected.reason : undefined).toMatchObject({
      code: 'VOICE_CONFIG_STALE',
    });
    expect((await voice.config('local')).revision).toBe(1);
  });

  it('keeps missing connections unavailable and never dispatches their sample to another route', async () => {
    const { voice, fetcher, runner } = fakeCloud();
    await expect(voice.probe('local', 'cloud', 1, true)).rejects.toMatchObject({
      code: 'VOICE_CONFIG_STALE',
    });
    await expect(voice.probe('local', 'cloud', 0)).rejects.toMatchObject({
      code: 'VOICE_CLOUD_DISCLOSURE_REQUIRED',
    });
    for (const route of ['local', 'cloud'] as const) {
      const probe = await voice.probe('local', route, 0, true);
      expect(probe).toMatchObject({
        suitable: false,
        message: expect.stringContaining('Check its configuration'),
      });
      expect(probe).not.toHaveProperty('transcript');
    }
    await voice.update('local', {
      expectedRevision: 0,
      enabled: true,
      mode: 'cloud',
      cloudFallbackAllowed: false,
      cloud,
    });
    expect((await voice.probe('local', 'cloud', 1, true)).suitable).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('offers model download for a qualified runtime but refuses an unverified selected model', async () => {
    const executable = join(t.dataDir, 'fixture-runtime');
    await writeFile(executable, 'fixture', { mode: 0o700 });
    const runner = { run: vi.fn() };
    const voice = new VoiceService(t.container, runner, vi.fn(), {
      inspectModel: () =>
        Promise.resolve({
          qualified: false,
          message: 'Select an allowlisted voice model.',
        }),
    });
    vi.spyOn(voice.installer, 'inspect').mockResolvedValue({
      qualified: true,
      message: 'Reviewed fixture',
    });
    const setup = await voice.update('local', {
      expectedRevision: 0,
      enabled: true,
      mode: 'local',
      cloudFallbackAllowed: false,
      local: { executable, modelPath: join(t.dataDir, 'missing-model') },
    });
    expect(setup.local).toMatchObject({
      available: false,
      installSupported: true,
      message: expect.stringContaining('Download'),
    });
    await expect(voice.probe('local', 'local', 1)).rejects.toMatchObject({
      code: 'VOICE_MODEL_UNSUPPORTED',
    });
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('does not qualify an installed model with an unreviewed or changed runtime', async () => {
    const executable = join(t.dataDir, 'unreviewed-runtime');
    const modelPath = join(t.dataDir, 'fixture-model');
    await writeFile(executable, 'fixture', { mode: 0o700 });
    await writeFile(modelPath, 'fixture model');
    const runner = { run: vi.fn() };
    const voice = new VoiceService(t.container, runner, vi.fn(), {
      inspectModel: () =>
        Promise.resolve({ qualified: true, message: 'Allowlisted fixture model' }),
    });
    vi.spyOn(voice.installer, 'inspect').mockResolvedValue({
      qualified: false,
      message: 'Runtime identity changed. Review it before testing.',
    });
    const setup = await voice.update('local', {
      expectedRevision: 0,
      enabled: true,
      mode: 'local',
      cloudFallbackAllowed: false,
      local: { executable, modelPath },
    });
    expect(setup.local).toMatchObject({ available: false, installSupported: false });
    expect(setup.route.ready).toBe(false);
    await expect(voice.probe('local', 'local', 1)).rejects.toMatchObject({
      code: 'VOICE_RUNTIME_UNSUPPORTED',
    });
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('retains a sanitized failed operation without replaying a provider or an unexpected exception', async () => {
    const voice = t.container.voice;
    const probe = vi.spyOn(voice, 'probe');
    for (const [error, code] of [
      [new Error('PRIVATE_INTERNAL_DIAGNOSTIC'), 'VOICE_OPERATION_FAILED'],
      [
        new VoiceProviderError('VOICE_RUNTIME_UNSUPPORTED', 'PRIVATE_NATIVE_DIAGNOSTIC'),
        'VOICE_RUNTIME_UNSUPPORTED',
      ],
    ] as const) {
      probe.mockRejectedValueOnce(error);
      const body = {
        operationId: randomUUID(),
        route: 'local' as const,
        expectedConfigRevision: 0,
      };
      expect(
        (await t.app.inject({ method: 'POST', url: '/chat/voice/probe', payload: body }))
          .statusCode,
      ).toBe(202);
      await vi.waitFor(async () =>
        expect(await voice.operation('local', body.operationId, 'probe')).toMatchObject({
          state: 'failed',
          code,
        }),
      );
      const recovered = await t.app.inject({ url: `/chat/voice/probes/${body.operationId}` });
      expect(recovered.body).not.toContain('PRIVATE_');
      expect(
        (await t.app.inject({ method: 'POST', url: '/chat/voice/probe', payload: body })).json(),
      ).toMatchObject({ state: 'failed', code });
    }
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it('returns a bounded admission error when setup identity capacity is exhausted', async () => {
    vi.spyOn(t.container.repos.settings, 'beginVoiceOperation').mockResolvedValue('capacity');
    const probe = vi.spyOn(t.container.voice, 'probe');
    const response = await t.app.inject({
      method: 'POST',
      url: '/chat/voice/probe',
      payload: {
        operationId: randomUUID(),
        route: 'local',
        expectedConfigRevision: 0,
      },
    });
    expect(response.statusCode).toBe(429);
    expect(response.json()).toMatchObject({
      code: 'VOICE_OPERATION_CAPACITY',
      detail: expect.stringContaining('Existing operation checks remain available'),
    });
    expect(probe).not.toHaveBeenCalled();
  });

  it('does not install after configuration changes during setup, and preserves failed installation identity', async () => {
    const voice = t.container.voice;
    await expect(
      voice.startInstall('local', {
        operationId: randomUUID(),
        expectedConfigRevision: 1,
        modelId: 'tiny.en',
      }),
    ).rejects.toMatchObject({ code: 'VOICE_CONFIG_STALE' });
    const snapshot = await voice.setup('local');
    vi.spyOn(voice, 'setup').mockImplementationOnce(async () => {
      await t.container.repos.settings.set(
        'local',
        VOICE_CONFIG_KEY,
        JsonValueSchema.parse({ ...snapshot.config, revision: 1 }),
      );
      return snapshot;
    });
    const install = vi.spyOn(voice.installer, 'start').mockImplementation(() => {
      voice.installer.progress = { state: 'failed', phase: 'Download refused', downloadedBytes: 0 };
      return Promise.resolve();
    });
    const first = {
      operationId: randomUUID(),
      expectedConfigRevision: 0,
      modelId: 'tiny.en' as const,
    };
    await voice.startInstall('local', first);
    await vi.waitFor(async () =>
      expect(await voice.operation('local', first.operationId, 'install')).toMatchObject({
        state: 'failed',
        code: 'VOICE_CONFIG_STALE',
      }),
    );
    expect(install).not.toHaveBeenCalled();
    const second = { ...first, operationId: randomUUID(), expectedConfigRevision: 1 };
    await voice.startInstall('local', second);
    await vi.waitFor(async () =>
      expect(await voice.operation('local', second.operationId, 'install')).toMatchObject({
        state: 'failed',
        code: 'VOICE_INSTALL_FAILED',
      }),
    );
    await voice.startInstall('local', second);
    expect(install).toHaveBeenCalledTimes(1);
  });
});

it('refreshes an existing preset precisely and refuses stale or foreign editor previews', async () => {
  const voice = t.container.voice;
  const first = await publishPreset(voice);
  expect((await voice.loops('local'))[0]).toMatchObject({
    classification: 'current',
    published: true,
  });
  const definition = structuredClone(first.definition);
  const helper = definition.nodes.find((node) => node.id === 'chat-normalize');
  const respond = definition.nodes.find((node) => node.id === 'respond');
  if (helper?.kind !== 'script' || respond?.kind !== 'inference')
    throw new Error('Missing preset fixture nodes');
  helper.label = 'Keep my label';
  helper.config.env = { ...helper.config.env, AUTHORED_NONSECRET: 'keep' };
  respond.config.prompt.template = SYSTEM_CHAT_TEXT_PROMPT;
  await t.container.repos.loops.saveDraft(first.loopId, definition);
  const hash = stableHash(definition);
  await voice.update('local', {
    expectedRevision: 0,
    enabled: false,
    mode: 'auto',
    cloudFallbackAllowed: false,
  });
  expect((await voice.loops('local'))[0]?.classification).toBe('customized');
  await expect(voice.preview('local', first.loopId, hash, 0)).rejects.toMatchObject({
    code: 'VOICE_CONFIG_STALE',
  });
  await expect(voice.preview('another-owner', first.loopId, hash, 0)).rejects.toMatchObject({
    code: 'CHAT_NOT_FOUND',
  });
  await expect(voice.preview('local', first.loopId, '0'.repeat(16), 1)).rejects.toMatchObject({
    code: 'VOICE_DRAFT_STALE',
  });
  const refreshed = await voice.preview('local', first.loopId, hash, 1);
  const refreshedHelper = refreshed.definition.nodes.find((node) => node.id === 'chat-normalize');
  const refreshedRespond = refreshed.definition.nodes.find((node) => node.id === 'respond');
  expect(refreshedHelper).toMatchObject({
    label: 'Keep my label',
    config: {
      env: {
        AUTHORED_NONSECRET: 'keep',
        GG_VOICE_CONFIG: JSON.stringify(await voice.config('local')),
      },
    },
  });
  expect(
    refreshedRespond?.kind === 'inference' ? refreshedRespond.config.prompt.template : undefined,
  ).toBe(SYSTEM_CHAT_SCRIPT_PROMPT);
  // A preview is pure even when it updates the canonical prompt and configuration snapshot.
  const loop = await t.container.repos.loops.getLoop(first.loopId);
  expect((await t.container.repos.loops.getVersion(loop!.draftVersionId!))!.definition).toEqual(
    definition,
  );
});

describe('protected normalizer input', () => {
  it('accepts admitted text while rejecting forged run, helper, input and caller authority before any provider work', async () => {
    const { voice, runner, fetcher } = fakeCloud();
    const preview = await publishPreset(voice);
    const conversation = await t.container.repos.chat.createConversation({
      ownerId: 'local',
      audienceKey: 'gateway',
    });
    t.harness.script([{ finalText: 'Ordinary text reply' }]);
    const accepted = await t.app.inject({
      method: 'POST',
      url: `/chat/conversations/${conversation.id}/turns`,
      payload: {
        requestId: randomUUID(),
        input: { kind: 'text', text: 'Admitted text' },
      },
    });
    expect(accepted.statusCode).toBe(202);
    await t.idle();
    const turn = (await t.app.inject({ url: `/chat/turns/${accepted.json().id}` })).json();
    const thread = await t.container.repos.runs.getInitialThread(turn.runId);
    if (!thread) throw new Error('Missing admitted thread');
    const helper = preview.definition.nodes.find((node) => node.id === 'chat-normalize');
    if (helper?.kind !== 'script') throw new Error('Missing fixture normalizer');
    const request: ScriptRunRequest = {
      command: VOICE_NORMALIZER_COMMAND,
      args: [],
      cwd: t.dataDir,
      env: { GG_VOICE_CONFIG: helper.config.env!.GG_VOICE_CONFIG! },
      stdin: JSON.stringify(thread),
      signal: new AbortController().signal,
    };
    expect(await voice.normalize(request)).toMatchObject({
      exitCode: 0,
      stdout: JSON.stringify({ text: 'Admitted text' }),
    });
    const forged = async (edit: (value: ContextThread) => void, code: string) => {
      const next = structuredClone(thread);
      edit(next);
      expect(await voice.normalize({ ...request, stdin: JSON.stringify(next) })).toMatchObject({
        exitCode: 1,
        stderr: code,
        stdout: '',
      });
    };
    await forged((value) => {
      value.run.id = t.container.ports.ids.next();
    }, 'VOICE_RUN_INVALID');
    await forged((value) => {
      value.run.versionId = t.container.ports.ids.next();
    }, 'VOICE_RUN_INVALID');
    await forged((value) => {
      value.run.loopId = t.container.ports.ids.next();
    }, 'VOICE_RUN_INVALID');
    await forged((value) => {
      value.invocation.trigger.payload = {
        ...(value.invocation.trigger.payload as object),
        history: [{ role: 'user', text: 'Forged earlier instruction' }],
      };
    }, 'VOICE_INPUT_CHANGED');
    await forged((value) => {
      value.invocation.caller = { kind: 'system', id: 'chat-device:forged' };
    }, 'VOICE_INPUT_CHANGED');
    expect(await voice.normalize({ ...request, args: ['untrusted'] })).toMatchObject({
      stderr: 'VOICE_HELPER_INVALID',
    });
    expect(await voice.normalize({ ...request, env: { GG_VOICE_CONFIG: '{}' } })).toMatchObject({
      stderr: 'VOICE_HELPER_INVALID',
    });
    const { stdin: _stdin, ...withoutThread } = request;
    expect(await voice.normalize(withoutThread)).toMatchObject({
      stderr: 'VOICE_NORMALIZATION_FAILED',
    });
    expect(runner.run).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(t.harness.started).toHaveLength(1);
  });
});

/** Off-turn dictation (#623) through the actual route, ChatService and VoiceService. */
const dictationDir = () => join(t.dataDir, 'voice', 'transcriptions');
async function dictationFiles(): Promise<string[]> {
  try {
    return await readdir(dictationDir());
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}
function dictate(payload: Buffer, headers: Record<string, string> = {}) {
  return t.app.inject({
    method: 'POST',
    url: '/chat/audio/transcribe',
    headers: { 'content-type': 'audio/wav', ...headers },
    payload,
  });
}
const live = () => new AbortController().signal;
async function rejection(pending: Promise<unknown>): Promise<ChatError> {
  const error = await pending.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  if (!(error instanceof ChatError)) throw new Error('Expected a bounded ChatError');
  return error;
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
/** A provider request that stays open until its cancellation signal aborts, as fetch does. */
function heldProviderRequest() {
  const dispatched = deferred<AbortSignal | undefined>();
  const request: typeof fetch = (_input, init) =>
    new Promise<Response>((_resolve, reject) => {
      const signal = init?.signal ?? undefined;
      dispatched.resolve(signal);
      const abort = () => reject(new DOMException('PRIVATE_SOCKET_DETAIL', 'AbortError'));
      if (!signal) reject(new Error('The provider request carried no cancellation signal'));
      else if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
  return { request, dispatched: dispatched.promise };
}
function localResult(stdout: string, exitCode = 0, stderr = ''): ScriptRunResult {
  return {
    state: 'completed',
    exitCode,
    stdout,
    stderr,
    stdoutBytes: Buffer.byteLength(stdout),
    stderrBytes: Buffer.byteLength(stderr),
    timedOut: false,
    stdoutOverflow: false,
    stderrOverflow: false,
  };
}
/** An owner whose auto routing prefers a qualified local runtime to a qualified cloud. */
async function fakeAuto(cloudFallbackAllowed: boolean) {
  const executable = join(t.dataDir, 'fixture-whisper');
  const modelPath = join(t.dataDir, 'fixture-model.bin');
  await writeFile(executable, 'fixture', { mode: 0o700 });
  await writeFile(modelPath, 'fixture model');
  const runner = { run: vi.fn().mockResolvedValue(localResult(sampleText)) };
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ text: sampleText }))));
  const voice = new VoiceService(t.container, runner, fetcher, {
    inspectModel: () => Promise.resolve({ qualified: true, message: 'Allowlisted model' }),
  });
  vi.spyOn(voice.installer, 'inspect').mockResolvedValue({
    qualified: true,
    message: 'Reviewed fixture runtime',
  });
  t.container.voice = voice;
  t.container.ports.scripts = new VoiceScripts(runner, voice);
  await t.container.repos.secretsFor('local').set(cloud.secretName, 'PRIVATE_TRANSCRIPTION_KEY');
  await voice.update('local', {
    expectedRevision: 0,
    enabled: true,
    mode: 'auto',
    cloudFallbackAllowed,
    local: { executable, modelPath },
    cloud,
  });
  expect((await voice.probe('local', 'local', 1)).suitable).toBe(true);
  expect((await voice.probe('local', 'cloud', 1, true)).suitable).toBe(true);
  expect(await voice.route('local')).toMatchObject({ ready: true, route: 'local' });
  runner.run.mockClear();
  fetcher.mockClear();
  return { voice, runner, fetcher };
}

describe('off-turn dictation boundary', () => {
  it('returns a paired device only text from its pinned cloud route and stores no conversation, turn, run, upload or route', async () => {
    const { voice, fetcher, runner } = fakeCloud();
    await configureCloud(voice);
    await publishPreset(voice, 1);
    const token = `ggd_${'D'.repeat(43)}`;
    const authorization = `Bearer ${token}`;
    const codeHash = 'd'.repeat(64);
    await t.container.repos.chat.createPairing(
      'local',
      codeHash,
      new Date(t.clock.now().getTime() + 600_000).toISOString(),
    );
    await t.container.repos.chat.claimPairing({
      codeHash,
      claimId: randomUUID(),
      tokenHash: createHash('sha256').update(token).digest('hex'),
      label: 'Dictation phone',
    });
    fetcher.mockClear();
    const startRun = vi.spyOn(t.container.manager, 'startRun');
    const beginUpload = vi.spyOn(t.container.repos.chat, 'beginUpload');
    const reserveAudio = vi.spyOn(t.container.repos.chat, 'reserveAudio');
    const settingsWrite = vi.spyOn(t.container.repos.settings, 'set');
    fetcher.mockImplementationOnce(() =>
      Promise.resolve(new Response(JSON.stringify({ text: 'Draft dictated on the phone' }))),
    );
    const dictated = await dictate(voiceProbeSample(), { authorization });
    expect(dictated.statusCode, dictated.body).toBe(200);
    expect(dictated.headers['cache-control']).toBe('no-store');
    expect(dictated.json()).toEqual({
      text: 'Draft dictated on the phone',
      route: 'cloud',
      cloudProvider: 'OpenAI',
    });
    fetcher.mockImplementationOnce(() =>
      Promise.resolve(new Response('PRIVATE_PROVIDER_BODY', { status: 500 })),
    );
    const failed = await dictate(voiceProbeSample(), { authorization });
    expect(failed.statusCode, failed.body).toBe(502);
    expect(failed.json()).toMatchObject({ code: expect.stringMatching(/^VOICE_[A-Z_]+$/) });
    expect(failed.json()).not.toHaveProperty('text');
    for (const response of [dictated, failed]) {
      expect(response.body).not.toContain('PRIVATE_');
      expect(response.body).not.toContain(cloud.secretName);
    }
    // One provider request per explicit dictation: a failure is neither retried nor sent locally.
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(runner.run).not.toHaveBeenCalled();
    expect(startRun).not.toHaveBeenCalled();
    expect(t.harness.started).toHaveLength(0);
    expect(beginUpload).not.toHaveBeenCalled();
    expect(reserveAudio).not.toHaveBeenCalled();
    expect(
      settingsWrite.mock.calls.filter(([, key]) => String(key).startsWith('chat.voice.route.')),
    ).toEqual([]);
    const conversations = await t.app.inject({
      url: '/chat/conversations',
      headers: { authorization },
    });
    expect(conversations.json()).toEqual({ items: [] });
    expect(await dictationFiles()).toEqual([]);
    expect(await voice.route('local')).toMatchObject({ ready: true, route: 'cloud' });
  });

  it('pins auto routing to the qualified local runtime with the admitted bytes and never replays its failure to cloud', async () => {
    const { voice, runner, fetcher } = await fakeAuto(true);
    await publishPreset(voice, 1);
    const wav = voiceProbeSample();
    const staged: { names: string[]; bytes: Buffer[] } = { names: [], bytes: [] };
    runner.run.mockImplementationOnce(async () => {
      const names = await readdir(dictationDir());
      staged.names = names;
      staged.bytes = await Promise.all(names.map((name) => readFile(join(dictationDir(), name))));
      return localResult('Dictated draft to edit');
    });
    const local = await dictate(wav);
    expect(local.statusCode, local.body).toBe(200);
    expect(local.json()).toEqual({ text: 'Dictated draft to edit', route: 'local' });
    expect(staged.names).toEqual([expect.stringMatching(/^dictation-[^/\\]+\.wav$/)]);
    expect(staged.bytes[0]?.equals(wav)).toBe(true);
    expect(await dictationFiles()).toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();

    runner.run.mockResolvedValueOnce(localResult('', 1, 'PRIVATE_NATIVE_STDERR'));
    const failed = await dictate(wav);
    expect(failed.statusCode, failed.body).toBe(502);
    expect(failed.json()).toMatchObject({ code: 'VOICE_LOCAL_FAILED' });
    expect(failed.body).not.toContain('PRIVATE_');
    expect(failed.body).not.toContain('dictation-');
    expect(runner.run).toHaveBeenCalledTimes(2);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await dictationFiles()).toEqual([]);

    // The failed local qualification is quarantined. Only a new explicit request may use the
    // owner-permitted cloud fallback; the failed recording was not replayed there.
    const session = await t.app.inject({ url: '/chat/session' });
    expect(session.json().voice).toMatchObject({ ready: true, route: 'cloud' });
    const fallback = await dictate(wav);
    expect(fallback.statusCode, fallback.body).toBe(200);
    expect(fallback.json()).toEqual({
      text: sampleText,
      route: 'cloud',
      cloudProvider: 'OpenAI',
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(runner.run).toHaveBeenCalledTimes(2);
    expect(t.harness.started).toHaveLength(0);
  });

  it('never sends a dictation to cloud without fallback permission, even after the pinned local runtime fails', async () => {
    const { voice, runner, fetcher } = await fakeAuto(false);
    await publishPreset(voice, 1);
    runner.run.mockResolvedValueOnce(localResult('', 1));
    const failed = await dictate(voiceProbeSample());
    expect(failed.statusCode, failed.body).toBe(502);
    expect(failed.json()).toMatchObject({ code: 'VOICE_LOCAL_FAILED' });
    const refused = await dictate(voiceProbeSample());
    expect(refused.statusCode, refused.body).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'CHAT_AUDIO_UNAVAILABLE' });
    const direct = await rejection(voice.transcribe('local', voiceProbeSample(), live()));
    expect(direct).toMatchObject({ code: 'VOICE_NOT_READY', status: 409 });
    // The cloud connection stays qualified; only the owner's routing policy refuses it.
    const cloudProbe = (await voice.probes('local')).find((probe) => probe.route === 'cloud');
    expect(cloudProbe?.suitable).toBe(true);
    expect(runner.run).toHaveBeenCalledTimes(1);
    expect(fetcher).not.toHaveBeenCalled();
    expect(await dictationFiles()).toEqual([]);
  });

  it('refuses non-canonical, oversized, overlong and unusable dictation once each and stores nothing', async () => {
    const { voice, fetcher, runner } = fakeCloud();
    await configureCloud(voice);
    await publishPreset(voice, 1);
    fetcher.mockClear();
    const good = voiceProbeSample();
    const stereo = Buffer.from(good);
    stereo.writeUInt16LE(2, 22);
    const tooLong = Buffer.alloc(44 + 32000 * 120 + 2);
    good.copy(tooLong, 0, 0, 44);
    tooLong.writeUInt32LE(tooLong.length - 8, 4);
    tooLong.writeUInt32LE(tooLong.length - 44, 40);
    for (const [contentType, payload, status, code] of [
      ['audio/mpeg', good, 415, 'CHAT_MEDIA_UNSUPPORTED'],
      ['audio/wav', Buffer.alloc(CHAT_MAX_AUDIO_BYTES + 1), 413, 'CHAT_AUDIO_TOO_LARGE'],
      ['audio/wav', stereo, 400, 'CHAT_AUDIO_INVALID_WAV'],
      ['audio/wav', tooLong, 413, 'CHAT_AUDIO_TOO_LONG'],
    ] as const) {
      const response = await dictate(payload, { 'content-type': contentType });
      expect(response.statusCode, response.body).toBe(status);
      expect(response.json()).toMatchObject({ code });
    }
    expect(fetcher).not.toHaveBeenCalled();
    // A transcript that cannot become editable chat text fails; it is never truncated or echoed.
    for (const transcript of ['   ', 'x'.repeat(16_001)]) {
      fetcher.mockImplementationOnce(() =>
        Promise.resolve(new Response(JSON.stringify({ text: transcript }))),
      );
      const response = await dictate(good);
      expect(response.statusCode, response.body).toBe(502);
      expect(response.json()).not.toHaveProperty('text');
      expect(response.body).not.toContain('x'.repeat(64));
    }
    expect(fetcher).toHaveBeenCalledTimes(2);
    const accepted = await dictate(good, { 'content-type': 'audio/x-wav' });
    expect(accepted.statusCode, accepted.body).toBe(200);
    expect(accepted.json()).toEqual({
      text: sampleText,
      route: 'cloud',
      cloudProvider: 'OpenAI',
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(runner.run).not.toHaveBeenCalled();
    expect(t.harness.started).toHaveLength(0);
  });

  it('propagates caller cancellation into the pinned cloud request and before dispatch, then admits new work', async () => {
    const { voice, fetcher, runner } = fakeCloud();
    await configureCloud(voice);
    fetcher.mockClear();
    const held = heldProviderRequest();
    fetcher.mockImplementationOnce(held.request);
    const caller = new AbortController();
    const pending = rejection(voice.transcribe('local', voiceProbeSample(), caller.signal));
    const providerSignal = await held.dispatched;
    expect(providerSignal?.aborted).toBe(false);
    caller.abort();
    expect(providerSignal?.aborted).toBe(true);
    const cancelled = await pending;
    expect(cancelled).toMatchObject({ code: 'VOICE_TRANSCRIPTION_CANCELLED', status: 499 });
    expect(cancelled.message).not.toContain('PRIVATE_');

    const late = new AbortController();
    const route = voice.route.bind(voice);
    vi.spyOn(voice, 'route').mockImplementationOnce(async (...args) => {
      const selected = await route(...args);
      // The caller leaves after the route is pinned but before any provider receives audio.
      late.abort();
      return selected;
    });
    const abandoned = await rejection(voice.transcribe('local', voiceProbeSample(), late.signal));
    expect(abandoned).toMatchObject({ code: 'VOICE_TRANSCRIPTION_CANCELLED', status: 499 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    await expect(voice.transcribe('local', voiceProbeSample(), live())).resolves.toEqual({
      text: sampleText,
      route: 'cloud',
      cloudProvider: 'OpenAI',
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(runner.run).not.toHaveBeenCalled();
    expect(await voice.route('local')).toMatchObject({ ready: true, route: 'cloud' });
  });

  it('refuses a cloud dictation whose credential is deleted after route selection without contacting the provider', async () => {
    const { voice, fetcher, runner } = fakeCloud();
    await configureCloud(voice);
    fetcher.mockClear();
    const route = voice.route.bind(voice);
    const selection = vi.spyOn(voice, 'route').mockImplementationOnce(async (...args) => {
      const selected = await route(...args);
      // A real secret deletion, timed by the fixture between route selection and dispatch.
      await t.container.repos.secretsFor('local').delete(cloud.secretName);
      return selected;
    });
    const revoked = await rejection(voice.transcribe('local', voiceProbeSample(), live()));
    expect(revoked).toMatchObject({ code: 'VOICE_SECRET_MISSING', status: 409 });
    expect(revoked.message).not.toContain(cloud.secretName);
    expect(selection).toHaveBeenCalledTimes(1);
    const later = await rejection(voice.transcribe('local', voiceProbeSample(), live()));
    expect(later).toMatchObject({ code: 'VOICE_NOT_READY', status: 409 });
    expect(fetcher).not.toHaveBeenCalled();
    expect(runner.run).not.toHaveBeenCalled();
  });

  it('aborts an in-flight cloud dictation on close, waits for it and refuses later work before dispatch', async () => {
    const { voice, fetcher } = fakeCloud();
    await configureCloud(voice);
    fetcher.mockClear();
    const held = heldProviderRequest();
    fetcher.mockImplementationOnce(held.request);
    const outcome = rejection(voice.transcribe('local', voiceProbeSample(), live()));
    const providerSignal = await held.dispatched;
    const closing = voice.close();
    expect(providerSignal?.aborted).toBe(true);
    await closing;
    // Settled before close resolved: the owner's single dictation slot is free rather than busy.
    const refused = await rejection(voice.transcribe('local', voiceProbeSample(), live()));
    expect(refused).toMatchObject({ code: 'VOICE_NOT_READY', status: 409 });
    const stopped = await outcome;
    // Shutdown is not the caller's cancellation; it is a bounded failure of this dispatch only.
    expect(stopped.status).toBe(502);
    expect(stopped.code).not.toBe('VOICE_TRANSCRIPTION_CANCELLED');
    expect(`${stopped.code} ${stopped.message}`).not.toContain('PRIVATE_');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
