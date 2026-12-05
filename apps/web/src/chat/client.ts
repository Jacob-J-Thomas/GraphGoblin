import {
  ChatAudioUploadSchema,
  ChatAudioUploadStatusSchema,
  ChatConversationSchema,
  ChatDeviceSchema,
  ChatPairingCreatedSchema,
  ChatPairingReadinessSchema,
  ChatQueueSchema,
  ChatRequestSchema,
  ChatSessionSchema,
  ChatTurnSchema,
  VoiceTranscriptionSchema,
  type ChatAudioUpload,
  type ChatAudioUploadStatus,
  type ChatConversation,
  type ChatDevice,
  type ChatPairingCreated,
  type ChatPairingReadiness,
  type ChatQueue,
  type ChatRequest,
  type ChatSendRequest,
  type ChatSession,
  type ChatTurn,
  type VoiceTranscription,
} from '@graphgoblin/contracts';
import { z } from 'zod';

export class ChatApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ChatApiError';
  }
}

/** The shared surface receives only this explicit, audience-scoped transport. */
export interface ChatClient {
  session(signal?: AbortSignal): Promise<ChatSession>;
  conversations(signal?: AbortSignal): Promise<ChatConversation[]>;
  createConversation(signal?: AbortSignal): Promise<ChatConversation>;
  turns(conversationId: string, signal?: AbortSignal): Promise<ChatTurn[]>;
  /** A waiting, admitted or (on an identical retry) removed receipt for this request identity. */
  send(
    conversationId: string,
    request: ChatSendRequest,
    signal?: AbortSignal,
  ): Promise<ChatRequest>;
  /** Read-only lookup of one receipt. It never replays, admits or removes anything. */
  request(conversationId: string, requestId: string, signal?: AbortSignal): Promise<ChatRequest>;
  /** The conversation's unsent messages in FIFO order, and its hold if any. */
  queue(conversationId: string, signal?: AbortSignal): Promise<ChatQueue>;
  /** Compare-and-set release of exactly this hold; a stale token releases nothing. */
  continueQueue(
    conversationId: string,
    holdToken: string,
    signal?: AbortSignal,
  ): Promise<ChatQueue>;
  /** Removed if removal wins, the real turn if admission wins. It never cancels a run. */
  removeRequest(
    conversationId: string,
    requestId: string,
    signal?: AbortSignal,
  ): Promise<ChatRequest>;
  /** Targeted Stop of exactly this turn. */
  cancel(turnId: string, signal?: AbortSignal): Promise<ChatTurn>;
  upload(
    audio: Blob,
    identity: { uploadId: string; sha256: string },
    signal?: AbortSignal,
  ): Promise<ChatAudioUpload>;
  audioStatus(uploadId: string, signal?: AbortSignal): Promise<ChatAudioUploadStatus>;
  /**
   * Dictation (ADR-0094): one canonical WAV transcribed outside any chat turn. It uploads nothing,
   * has no idempotency identity and is never retried here: a retry is a new, possibly billed request.
   */
  transcribe(audio: Blob, signal?: AbortSignal): Promise<VoiceTranscription>;
  discardAudio(audioId: string, signal?: AbortSignal): Promise<void>;
  devices(signal?: AbortSignal): Promise<ChatDevice[]>;
  pairingReadiness(signal?: AbortSignal): Promise<ChatPairingReadiness>;
  createPairing(signal?: AbortSignal): Promise<ChatPairingCreated>;
  renameDevice(deviceId: string, label: string, signal?: AbortSignal): Promise<ChatDevice>;
  revokeDevice(deviceId: string, signal?: AbortSignal): Promise<ChatDevice>;
}

const id = encodeURIComponent;
export function createChatClient(options: {
  getToken: () => string | undefined;
  fetch?: typeof globalThis.fetch;
}): ChatClient {
  const fetch =
    options.fetch ?? ((...args: Parameters<typeof globalThis.fetch>) => globalThis.fetch(...args));
  async function call<T>(
    method: string,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown,
    signal?: AbortSignal,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    const token = options.getToken();
    const headers = new Headers({ accept: 'application/json', ...extraHeaders });
    if (token) headers.set('authorization', `Bearer ${token}`);
    const binary = body instanceof Blob;
    if (body !== undefined) headers.set('content-type', binary ? body.type : 'application/json');
    const response = await fetch(`/chat${path}`, {
      method,
      headers,
      cache: 'no-store',
      credentials: 'same-origin',
      redirect: 'error',
      ...(signal ? { signal } : {}),
      ...(body !== undefined ? { body: binary ? body : JSON.stringify(body) } : {}),
    });
    const value: unknown =
      response.status === 204 ? undefined : await response.json().catch(() => undefined);
    if (!response.ok) {
      const problem = z
        .object({
          code: z.string().optional(),
          detail: z.string().optional(),
          message: z.string().optional(),
        })
        .safeParse(value);
      throw new ChatApiError(
        response.status,
        problem.success ? (problem.data.code ?? 'CHAT_REQUEST_FAILED') : 'CHAT_REQUEST_FAILED',
        problem.success
          ? (problem.data.detail ?? problem.data.message ?? 'The chat request failed.')
          : 'The chat request failed.',
      );
    }
    const parsed = schema.safeParse(value);
    if (!parsed.success)
      throw new ChatApiError(
        502,
        'CHAT_RESPONSE_INVALID',
        'The gateway returned an invalid chat response.',
      );
    return parsed.data;
  }
  const list = <T>(schema: z.ZodType<T>) => z.object({ items: z.array(schema) });
  return {
    session: (signal) => call('GET', '/session', ChatSessionSchema, undefined, signal),
    conversations: async (signal) =>
      (
        await call(
          'GET',
          '/conversations?limit=50',
          list(ChatConversationSchema),
          undefined,
          signal,
        )
      ).items,
    createConversation: (signal) =>
      call('POST', '/conversations', ChatConversationSchema, {}, signal),
    turns: async (conversationId, signal) => {
      const turns: ChatTurn[] = [];
      let after = 0;
      for (;;) {
        const page = await call(
          'GET',
          `/conversations/${id(conversationId)}/turns?after=${after}&limit=50`,
          list(ChatTurnSchema),
          undefined,
          signal,
        );
        turns.push(...page.items);
        if (page.items.length < 50) return turns;
        const next = page.items.at(-1)!.turn;
        if (next <= after)
          throw new ChatApiError(
            502,
            'CHAT_RESPONSE_INVALID',
            'The gateway returned an invalid turn sequence.',
          );
        after = next;
      }
    },
    send: (conversationId, request, signal) =>
      call(
        'POST',
        `/conversations/${id(conversationId)}/turns`,
        ChatRequestSchema,
        request,
        signal,
      ),
    request: (conversationId, requestId, signal) =>
      call(
        'GET',
        `/conversations/${id(conversationId)}/requests/${id(requestId)}`,
        ChatRequestSchema,
        undefined,
        signal,
      ),
    queue: (conversationId, signal) =>
      call('GET', `/conversations/${id(conversationId)}/queue`, ChatQueueSchema, undefined, signal),
    continueQueue: (conversationId, holdToken, signal) =>
      call(
        'POST',
        `/conversations/${id(conversationId)}/queue/continue`,
        ChatQueueSchema,
        { holdToken },
        signal,
      ),
    removeRequest: (conversationId, requestId, signal) =>
      call(
        'DELETE',
        `/conversations/${id(conversationId)}/requests/${id(requestId)}`,
        ChatRequestSchema,
        undefined,
        signal,
      ),
    cancel: (turnId, signal) =>
      call('POST', `/turns/${id(turnId)}/cancel`, ChatTurnSchema, {}, signal),
    upload: (audio, identity, signal) =>
      call('POST', '/audio', ChatAudioUploadSchema, audio, signal, {
        'Idempotency-Key': identity.uploadId,
        'X-Content-SHA256': identity.sha256,
      }),
    audioStatus: (uploadId, signal) =>
      call(
        'GET',
        `/audio/requests/${id(uploadId)}`,
        ChatAudioUploadStatusSchema,
        undefined,
        signal,
      ),
    discardAudio: (audioId, signal) =>
      call('DELETE', `/audio/${id(audioId)}`, z.undefined(), undefined, signal),
    transcribe: (audio, signal) =>
      call('POST', '/audio/transcribe', VoiceTranscriptionSchema, audio, signal),
    devices: async (signal) =>
      (await call('GET', '/devices', list(ChatDeviceSchema), undefined, signal)).items,
    pairingReadiness: (signal) =>
      call('GET', '/pairings/readiness', ChatPairingReadinessSchema, undefined, signal),
    createPairing: (signal) => call('POST', '/pairings', ChatPairingCreatedSchema, {}, signal),
    renameDevice: (deviceId, label, signal) =>
      call('PATCH', `/devices/${id(deviceId)}`, ChatDeviceSchema, { label }, signal),
    revokeDevice: (deviceId, signal) =>
      call('POST', `/devices/${id(deviceId)}/revoke`, ChatDeviceSchema, {}, signal),
  };
}
