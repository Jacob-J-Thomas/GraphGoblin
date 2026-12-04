import { describe, expect, it, vi } from 'vitest';
import { ChatApiError, createChatClient } from './client.js';
import {
  conversation,
  device,
  holdToken,
  pendingInput,
  removedInput,
  session,
  turn,
} from './__fixtures__/chat.js';
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const make = () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  return { fetch, client: createChatClient({ fetch, getToken: () => 'ggd_device-only' }) };
};
describe('chat audience transport', () => {
  it('uses only same-origin chat routes, explicit credentials, no cache and no redirects', async () => {
    const { client, fetch } = make();
    fetch.mockResolvedValue(json(session));
    expect(await client.session()).toEqual(session);
    expect(fetch).toHaveBeenCalledWith(
      '/chat/session',
      expect.objectContaining({
        method: 'GET',
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
      }),
    );
    const init = fetch.mock.calls[0]![1]!;
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer ggd_device-only');
    fetch.mockResolvedValue(json(session));
    await createChatClient({ fetch, getToken: () => undefined }).session();
    expect(new Headers(fetch.mock.calls[1]![1]!.headers).has('authorization')).toBe(false);
  });
  it('encodes resource IDs and sends only the frozen canonical bodies', async () => {
    const { client, fetch } = make();
    const signal = new AbortController().signal;
    fetch.mockResolvedValue(json(conversation));
    await client.createConversation(signal);
    expect(fetch).toHaveBeenLastCalledWith(
      '/chat/conversations',
      expect.objectContaining({ method: 'POST', body: '{}', signal }),
    );
    fetch.mockResolvedValue(json(turn));
    await client.send('a/b', { requestId: turn.requestId, input: turn.input });
    expect(fetch).toHaveBeenLastCalledWith(
      '/chat/conversations/a%2Fb/turns',
      expect.objectContaining({
        body: JSON.stringify({ requestId: turn.requestId, input: turn.input }),
      }),
    );
    fetch.mockResolvedValue(json(turn));
    await client.request('a/b', 'c/d');
    expect(fetch.mock.calls.at(-1)![0]).toBe('/chat/conversations/a%2Fb/requests/c%2Fd');
    fetch.mockResolvedValue(json(turn));
    await client.cancel('x/y');
    expect(fetch.mock.calls.at(-1)![0]).toBe('/chat/turns/x%2Fy/cancel');
    fetch.mockResolvedValue(json({ items: [conversation] }));
    expect(await client.conversations()).toEqual([conversation]);
  });
  it('reads all bounded turn pages and rejects a stuck cursor', async () => {
    const { client, fetch } = make();
    const items = Array.from({ length: 50 }, (_, index) => ({ ...turn, turn: index + 1 }));
    fetch
      .mockResolvedValueOnce(json({ items }))
      .mockResolvedValueOnce(json({ items: [{ ...turn, turn: 51 }] }));
    expect(await client.turns(conversation.id)).toHaveLength(51);
    expect(fetch.mock.calls[1]![0]).toContain('after=50&limit=50');
    fetch.mockResolvedValue(json({ items }));
    await expect(client.turns(conversation.id)).rejects.toMatchObject({
      code: 'CHAT_RESPONSE_INVALID',
    });
  });
  it('uploads raw bytes and treats delete as an empty response', async () => {
    const { client, fetch } = make();
    const blob = new Blob(['bytes'], { type: 'audio/wav' });
    fetch.mockResolvedValue(
      json(
        { id: device.id, mimeType: blob.type, bytes: 5, expiresAt: conversation.createdAt },
        201,
      ),
    );
    await client.upload(blob, { uploadId: turn.requestId, sha256: 'a'.repeat(64) });
    expect(new Headers(fetch.mock.calls[0]![1]!.headers).get('Idempotency-Key')).toBe(
      turn.requestId,
    );
    expect(new Headers(fetch.mock.calls[0]![1]!.headers).get('X-Content-SHA256')).toBe(
      'a'.repeat(64),
    );
    expect(fetch.mock.calls[0]![1]!.body).toBe(blob);
    expect(new Headers(fetch.mock.calls[0]![1]!.headers).get('content-type')).toBe('audio/wav');
    fetch.mockResolvedValue(new Response(null, { status: 204 }));
    await expect(client.discardAudio('a/b')).resolves.toBeUndefined();
    expect(fetch.mock.calls[1]![0]).toBe('/chat/audio/a%2Fb');
  });
  it('has explicit owner device operations without importing owner credential state', async () => {
    const { client, fetch } = make();
    fetch.mockResolvedValue(json({ items: [device] }));
    expect(await client.devices()).toEqual([device]);
    fetch.mockResolvedValue(
      json({ id: device.id, code: 'A'.repeat(43), expiresAt: conversation.createdAt }),
    );
    await client.createPairing();
    expect(fetch.mock.calls.at(-1)![0]).toBe('/chat/pairings');
    fetch.mockResolvedValue(json(device));
    await client.renameDevice(device.id, 'New name');
    expect(fetch.mock.calls.at(-1)![1]!.body).toBe('{"label":"New name"}');
    fetch.mockResolvedValue(json(device));
    await client.revokeDevice(device.id);
    expect(fetch.mock.calls.at(-1)![0]).toBe(`/chat/devices/${device.id}/revoke`);
  });
  it('rejects malformed successful DTOs and bounds non-json gateway errors', async () => {
    const { client, fetch } = make();
    fetch.mockResolvedValue(json({ reply: 'fake' }));
    await expect(client.session()).rejects.toMatchObject({
      status: 502,
      code: 'CHAT_RESPONSE_INVALID',
    });
    fetch.mockResolvedValue(json({ code: 'CHAT_BUSY', detail: 'Wait for the reply.' }, 409));
    await expect(client.session()).rejects.toEqual(
      new ChatApiError(409, 'CHAT_BUSY', 'Wait for the reply.'),
    );
    fetch.mockResolvedValue(json({ message: 'Denied' }, 403));
    await expect(client.session()).rejects.toMatchObject({ message: 'Denied' });
    fetch.mockResolvedValue(new Response('bad html', { status: 500 }));
    await expect(client.session()).rejects.toMatchObject({ message: 'The chat request failed.' });
    fetch.mockResolvedValue(json({}, 400));
    await expect(client.session()).rejects.toMatchObject({ message: 'The chat request failed.' });
  });
  it('resolves the default fetch at call time', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(json(session));
    vi.stubGlobal('fetch', fetch);
    try {
      await createChatClient({ getToken: () => undefined }).session();
      expect(fetch).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it('reads audience-safe pairing readiness and upload operation status with GET', async () => {
  const { client, fetch } = make();
  fetch
    .mockResolvedValueOnce(
      json({ ready: true, mode: 'network', url: 'https://example.com/goblin/' }),
    )
    .mockResolvedValueOnce(json({ state: 'receiving' }));
  expect(await client.pairingReadiness()).toMatchObject({ ready: true });
  expect(await client.audioStatus(turn.requestId)).toEqual({ state: 'receiving' });
  expect(fetch.mock.calls[0]![0]).toBe('/chat/pairings/readiness');
  expect(fetch.mock.calls[1]![0]).toBe(`/chat/audio/requests/${turn.requestId}`);
  expect(fetch.mock.calls.every((call) => call[1]?.method === 'GET')).toBe(true);
});

it('transcribes dictation audio with one typed off-turn POST and no upload identity', async () => {
  const { client, fetch } = make();
  const blob = new Blob(['synthetic'], { type: 'audio/wav' });
  const signal = new AbortController().signal;
  fetch.mockResolvedValueOnce(json({ text: 'Synthetic words', route: 'local' }));
  expect(await client.transcribe(blob, signal)).toEqual({
    text: 'Synthetic words',
    route: 'local',
  });
  const [path, init] = fetch.mock.calls[0]!;
  expect(path).toBe('/chat/audio/transcribe');
  expect(init).toMatchObject({
    method: 'POST',
    signal,
    cache: 'no-store',
    credentials: 'same-origin',
    redirect: 'error',
  });
  expect(init!.body).toBe(blob);
  const headers = new Headers(init!.headers);
  expect(headers.get('content-type')).toBe('audio/wav');
  expect(headers.get('authorization')).toBe('Bearer ggd_device-only');
  expect(headers.has('Idempotency-Key')).toBe(false);
  expect(headers.has('X-Content-SHA256')).toBe(false);
  fetch.mockResolvedValueOnce(
    json({ text: 'Synthetic words', route: 'cloud', cloudProvider: 'OpenAI' }),
  );
  expect(await client.transcribe(blob)).toEqual({
    text: 'Synthetic words',
    route: 'cloud',
    cloudProvider: 'OpenAI',
  });
  for (const invalid of [
    { text: 'Synthetic words', route: 'cloud' },
    { text: 'Synthetic words', route: 'local', audio: 'synthetic-bytes' },
    { text: 'Synthetic words', route: 'browser' },
    { route: 'local' },
  ]) {
    fetch.mockResolvedValueOnce(json(invalid));
    await expect(client.transcribe(blob)).rejects.toMatchObject({
      status: 502,
      code: 'CHAT_RESPONSE_INVALID',
    });
  }
  fetch.mockResolvedValueOnce(
    json(
      { code: 'CHAT_DICTATION_UNAVAILABLE', detail: 'Synthetic: dictation is unavailable.' },
      409,
    ),
  );
  await expect(client.transcribe(blob)).rejects.toEqual(
    new ChatApiError(409, 'CHAT_DICTATION_UNAVAILABLE', 'Synthetic: dictation is unavailable.'),
  );
  expect(fetch).toHaveBeenCalledTimes(7);
  expect(fetch.mock.calls.every((call) => call[0] === '/chat/audio/transcribe')).toBe(true);
});

describe('#707 queued request transport', () => {
  const signal = new AbortController().signal;
  const route = `/chat/conversations/${conversation.id}`;
  const invalidResponse = { status: 502, code: 'CHAT_RESPONSE_INVALID' };
  it('parses waiting, admitted and removed receipts from send and the read-only lookup', async () => {
    const { client, fetch } = make();
    const receipts = [pendingInput, turn, removedInput];
    for (const receipt of receipts) {
      fetch.mockResolvedValueOnce(json(receipt, 202));
      expect(
        await client.send(
          conversation.id,
          { requestId: receipt.requestId, input: turn.input },
          signal,
        ),
      ).toEqual(receipt);
      fetch.mockResolvedValueOnce(json(receipt));
      expect(await client.request(conversation.id, receipt.requestId, signal)).toEqual(receipt);
    }
    expect(fetch.mock.calls.map(([path, init]) => [init!.method, path, init!.body])).toEqual(
      receipts.flatMap((receipt) => [
        [
          'POST',
          `${route}/turns`,
          JSON.stringify({ requestId: receipt.requestId, input: turn.input }),
        ],
        ['GET', `${route}/requests/${receipt.requestId}`, undefined],
      ]),
    );
    expect(fetch.mock.calls.every(([, init]) => init!.signal === signal)).toBe(true);
  });
  it('rejects a waiting receipt that claims a run or turn and a tombstone that keeps content', async () => {
    const { client, fetch } = make();
    const invalid = [
      { ...pendingInput, runId: turn.runId },
      { ...pendingInput, turn: 1 },
      { ...pendingInput, runStatus: 'queued' },
      { ...pendingInput, position: 0 },
      { ...pendingInput, state: 'sent' },
      { ...removedInput, input: pendingInput.input },
      { ...turn, state: 'pending' },
    ];
    for (const receipt of invalid) {
      fetch.mockResolvedValueOnce(json(receipt, 202));
      await expect(
        client.send(conversation.id, { requestId: receipt.requestId, input: turn.input }),
      ).rejects.toMatchObject(invalidResponse);
      fetch.mockResolvedValueOnce(json(receipt));
      await expect(client.request(conversation.id, receipt.requestId)).rejects.toMatchObject(
        invalidResponse,
      );
    }
    expect(fetch).toHaveBeenCalledTimes(invalid.length * 2);
  });
  it('reads the FIFO queue and its hold with GET and rejects queues that are not waiting input', async () => {
    const { client, fetch } = make();
    const second = { ...pendingInput, id: turn.runId, requestId: turn.requestId, position: 2 };
    const queue = { items: [pendingInput, second], hold: { token: holdToken, reason: 'failure' } };
    fetch.mockResolvedValueOnce(json(queue));
    expect(await client.queue('a/b', signal)).toEqual(queue);
    expect(fetch).toHaveBeenLastCalledWith(
      '/chat/conversations/a%2Fb/queue',
      expect.objectContaining({
        method: 'GET',
        signal,
        cache: 'no-store',
        credentials: 'same-origin',
        redirect: 'error',
      }),
    );
    expect(fetch.mock.calls[0]![1]!.body).toBeUndefined();
    const invalid = [
      { items: [turn] },
      { items: [removedInput] },
      { items: [], hold: { token: holdToken, reason: 'cancelled' } },
      { items: [], hold: { token: 'stale', reason: 'stopped' } },
      { items: [], hold: { token: holdToken, reason: 'stopped', requestId: turn.requestId } },
      { items: [], hold: null },
      { items: [], hold: { token: holdToken, reason: 'failure' }, next: pendingInput },
    ];
    for (const value of invalid) {
      fetch.mockResolvedValueOnce(json(value));
      await expect(client.queue(conversation.id)).rejects.toMatchObject(invalidResponse);
    }
    expect(fetch).toHaveBeenCalledTimes(invalid.length + 1);
  });
  it('continues withexactly the shown hold token and removes one request with a bodiless DELETE', async () => {
    const { client, fetch } = make();
    fetch.mockResolvedValueOnce(json({ items: [pendingInput] }));
    expect(await client.continueQueue('a/b', holdToken, signal)).toEqual({ items: [pendingInput] });
    const [path, init] = fetch.mock.calls[0]!;
    expect(path).toBe('/chat/conversations/a%2Fb/queue/continue');
    expect(init).toMatchObject({ method: 'POST', signal, body: JSON.stringify({ holdToken }) });
    const headers = new Headers(init!.headers);
    expect(headers.get('content-type')).toBe('application/json');
    expect(headers.get('authorization')).toBe('Bearer ggd_device-only');
    const running = { ...turn, runStatus: 'running' as const, response: undefined };
    for (const receipt of [removedInput, running, pendingInput]) {
      fetch.mockResolvedValueOnce(json(receipt));
      expect(await client.removeRequest('a/b', 'c/d', signal)).toEqual(receipt);
    }
    for (const [removePath, removeInit] of fetch.mock.calls.slice(1)) {
      expect(removePath).toBe('/chat/conversations/a%2Fb/requests/c%2Fd');
      expect(removeInit).toMatchObject({ method: 'DELETE', signal, redirect: 'error' });
      expect(removeInit!.body).toBeUndefined();
      expect(new Headers(removeInit!.headers).has('content-type')).toBe(false);
    }
    fetch.mockResolvedValueOnce(json({ ...removedInput, input: pendingInput.input }));
    await expect(
      client.removeRequest(conversation.id, pendingInput.requestId),
    ).rejects.toMatchObject(invalidResponse);
    fetch.mockResolvedValueOnce(json(pendingInput));
    await expect(client.continueQueue(conversation.id, holdToken)).rejects.toMatchObject(
      invalidResponse,
    );
    fetch.mockResolvedValueOnce(json({ code: 'CHAT_REFUSED', detail: 'Synthetic refusal.' }, 409));
    await expect(client.continueQueue(conversation.id, holdToken)).rejects.toEqual(
      new ChatApiError(409, 'CHAT_REFUSED', 'Synthetic refusal.'),
    );
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await expect(
      client.removeRequest(conversation.id, pendingInput.requestId),
    ).rejects.toMatchObject({ status: 503, code: 'CHAT_REQUEST_FAILED' });
    expect(fetch).toHaveBeenCalledTimes(8);
  });
});
