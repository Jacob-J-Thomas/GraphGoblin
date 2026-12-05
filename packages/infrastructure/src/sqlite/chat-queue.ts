import { createHash, randomUUID } from 'node:crypto';
import {
  ChatLoopResponseSchema,
  type ChatPendingInput,
  type ChatQueue,
  type ChatRemovedInput,
  type ChatSendRequest,
} from '@graphgoblin/contracts';
import { stableStringify } from '@graphgoblin/domain';
import type { Actor, ClockPort, IdPort } from '@graphgoblin/engine';
import { ChatAdmissionError } from '@graphgoblin/engine';
import { and, asc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import type { Database, SqliteTransaction } from './db.js';
import type { ChatScope } from './chat-scope.js';
import {
  apiKeys,
  chatAudio,
  chatBindings,
  chatConversations,
  chatDevices,
  chatPendingInputs,
  chatTurns,
  runs,
} from './schema.js';

export type StoredChatPending = typeof chatPendingInputs.$inferSelect;
const scoped = (scope: ChatScope) =>
  and(
    eq(chatPendingInputs.ownerId, scope.ownerId),
    eq(chatPendingInputs.audienceKey, scope.audienceKey),
  );
export function pendingInputOf(row: StoredChatPending): ChatPendingInput | ChatRemovedInput {
  const identity = {
    id: row.id,
    conversationId: row.conversationId,
    requestId: row.requestId,
    position: row.position,
    createdAt: row.createdAt,
  };
  if (row.state === 'removed') return { ...identity, state: 'removed' };
  if (row.state !== 'pending' || !row.input)
    throw new ChatAdmissionError('CHAT_NOT_FOUND', 'Pending message not found');
  return {
    ...identity,
    state: 'pending',
    input: row.input,
    ...(row.error ? { error: row.error } : {}),
  };
}

/** Called in the SAME transaction as the targeted cancellation/terminal transition. */
export async function holdChatQueueForRun(
  tx: SqliteTransaction,
  runId: string,
  reason: 'failure' | 'stopped',
  successfulResult?: string | null,
): Promise<void> {
  const [turn] = await tx.select().from(chatTurns).where(eq(chatTurns.runId, runId));
  if (!turn) return; // Independent and scheduled runs never participate in conversation admission.
  if (successfulResult !== undefined && validChatResult(successfulResult)) return;
  await tx
    .update(chatConversations)
    .set({ queueHoldToken: randomUUID(), queueHoldReason: reason, queueHeldTurnId: turn.id })
    .where(
      and(
        eq(chatConversations.id, turn.conversationId),
        eq(chatConversations.ownerId, turn.ownerId),
        eq(chatConversations.audienceKey, turn.audienceKey),
        eq(chatConversations.lastTurn, turn.turn),
        sql`(${chatConversations.queueHeldTurnId} IS NULL OR ${chatConversations.queueHeldTurnId} != ${turn.id})`,
      ),
    );
}

function validChatResult(result: string | null): boolean {
  try {
    return ChatLoopResponseSchema.safeParse(result === null ? undefined : JSON.parse(result))
      .success;
  } catch {
    return false;
  }
}

export class SqliteChatQueue {
  constructor(
    private readonly db: Database,
    private readonly clock: ClockPort,
    private readonly ids: IdPort,
  ) {}

  async find(scope: ChatScope, conversationId: string, requestId: string) {
    const [row] = await this.db
      .select()
      .from(chatPendingInputs)
      .where(
        and(
          scoped(scope),
          eq(chatPendingInputs.conversationId, conversationId),
          eq(chatPendingInputs.requestId, requestId),
        ),
      );
    return row;
  }

  async submit(scope: ChatScope, conversationId: string, request: ChatSendRequest, actor: Actor) {
    return this.db.transaction(async (tx) => {
      const [conversation] = await tx
        .select()
        .from(chatConversations)
        .where(
          and(
            eq(chatConversations.id, conversationId),
            eq(chatConversations.ownerId, scope.ownerId),
            eq(chatConversations.audienceKey, scope.audienceKey),
          ),
        );
      const [binding] = await tx
        .select()
        .from(chatBindings)
        .where(
          and(
            eq(chatBindings.ownerId, scope.ownerId),
            eq(chatBindings.audienceKey, scope.audienceKey),
          ),
        );
      if (!conversation || !binding)
        throw new ChatAdmissionError('CHAT_NOT_FOUND', 'Conversation not found');
      await assertQueuedActor(tx, scope, actor);
      const requestHash = createHash('sha256').update(stableStringify(request.input)).digest('hex');
      const [admitted] = await tx
        .select()
        .from(chatTurns)
        .where(
          and(
            eq(chatTurns.conversationId, conversationId),
            eq(chatTurns.requestId, request.requestId),
          ),
        );
      if (admitted)
        throw new ChatAdmissionError(
          admitted.requestHash === requestHash ? 'CHAT_STALE_CONTEXT' : 'CHAT_REQUEST_CONFLICT',
          'Request already has an admitted receipt',
        );
      const [prior] = await tx
        .select()
        .from(chatPendingInputs)
        .where(
          and(
            eq(chatPendingInputs.conversationId, conversationId),
            eq(chatPendingInputs.requestId, request.requestId),
          ),
        );
      if (prior) {
        if (prior.requestHash !== requestHash)
          throw new ChatAdmissionError(
            'CHAT_REQUEST_CONFLICT',
            'Request ID already names different input',
          );
        return prior;
      }
      const audioId = request.input.kind === 'audio' ? request.input.audioId : undefined;
      if (audioId) {
        const [audio] = await tx
          .select()
          .from(chatAudio)
          .where(
            and(
              eq(chatAudio.id, audioId),
              eq(chatAudio.ownerId, scope.ownerId),
              eq(chatAudio.audienceKey, scope.audienceKey),
            ),
          );
        if (!audio) throw new ChatAdmissionError('CHAT_NOT_FOUND', 'Audio upload not found');
        const [reserved] = await tx
          .select({ id: chatPendingInputs.id })
          .from(chatPendingInputs)
          .where(eq(chatPendingInputs.audioId, audioId));
        if (audio.state === 'consumed' || reserved)
          throw new ChatAdmissionError(
            'CHAT_AUDIO_CONSUMED',
            'Audio is already attached to a message',
          );
        if (audio.state !== 'ready' || audio.expiresAt <= this.clock.now().toISOString())
          throw new ChatAdmissionError('CHAT_AUDIO_EXPIRED', 'Audio upload expired');
      }
      if (conversation.lastInput >= Number.MAX_SAFE_INTEGER)
        throw new ChatAdmissionError('CHAT_NOT_READY', 'Conversation message counter is exhausted');
      const row: StoredChatPending = {
        ...scope,
        id: this.ids.next(),
        conversationId,
        requestId: request.requestId,
        requestHash,
        position: conversation.lastInput + 1,
        dispatchGeneration: 0,
        input: request.input,
        actor,
        state: 'pending',
        audioId: audioId ?? null,
        error: null,
        createdAt: this.clock.now().toISOString(),
      };
      await tx.insert(chatPendingInputs).values(row);
      await tx
        .update(chatConversations)
        .set({ lastInput: row.position, updatedAt: row.createdAt })
        .where(eq(chatConversations.id, conversationId));
      return row;
    });
  }

  async state(scope: ChatScope, conversationId: string): Promise<ChatQueue> {
    return this.db.transaction(async (tx) => {
      const [conversation] = await tx
        .select()
        .from(chatConversations)
        .where(
          and(
            eq(chatConversations.id, conversationId),
            eq(chatConversations.ownerId, scope.ownerId),
            eq(chatConversations.audienceKey, scope.audienceKey),
          ),
        );
      if (!conversation) throw new ChatAdmissionError('CHAT_NOT_FOUND', 'Conversation not found');
      const rows = await tx
        .select()
        .from(chatPendingInputs)
        .where(
          and(
            scoped(scope),
            eq(chatPendingInputs.conversationId, conversationId),
            eq(chatPendingInputs.state, 'pending'),
          ),
        )
        .orderBy(asc(chatPendingInputs.position));
      return {
        items: rows.map((row) => pendingInputOf(row) as ChatPendingInput),
        ...(conversation.queueHoldToken && conversation.queueHoldReason
          ? { hold: { token: conversation.queueHoldToken, reason: conversation.queueHoldReason } }
          : {}),
      };
    });
  }

  async head(scope: ChatScope, conversationId: string) {
    const [row] = await this.db
      .select()
      .from(chatPendingInputs)
      .where(
        and(
          scoped(scope),
          eq(chatPendingInputs.conversationId, conversationId),
          eq(chatPendingInputs.state, 'pending'),
        ),
      )
      .orderBy(asc(chatPendingInputs.position))
      .limit(1);
    return row;
  }

  async candidates(after = '', limit = 50) {
    return this.db
      .selectDistinct({
        ownerId: chatPendingInputs.ownerId,
        audienceKey: chatPendingInputs.audienceKey,
        conversationId: chatPendingInputs.conversationId,
      })
      .from(chatPendingInputs)
      .innerJoin(chatConversations, eq(chatConversations.id, chatPendingInputs.conversationId))
      .where(
        and(
          eq(chatPendingInputs.state, 'pending'),
          isNull(chatConversations.queueHoldToken),
          sql`${chatPendingInputs.conversationId} > ${after}`,
        ),
      )
      .orderBy(asc(chatPendingInputs.conversationId))
      .limit(limit);
  }

  async remove(scope: ChatScope, conversationId: string, requestId: string) {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select()
        .from(chatPendingInputs)
        .where(
          and(
            scoped(scope),
            eq(chatPendingInputs.conversationId, conversationId),
            eq(chatPendingInputs.requestId, requestId),
          ),
        );
      if (!row) throw new ChatAdmissionError('CHAT_NOT_FOUND', 'Pending message not found');
      if (row.state !== 'pending') return row;
      await tx
        .update(chatPendingInputs)
        .set({ state: 'removed', input: null, audioId: null, error: null })
        .where(eq(chatPendingInputs.id, row.id));
      if (row.audioId)
        await tx
          .update(chatAudio)
          .set({ state: 'pending-delete' })
          .where(and(eq(chatAudio.id, row.audioId), eq(chatAudio.state, 'ready')));
      return { ...row, state: 'removed' as const, input: null, audioId: null, error: null };
    });
  }

  async continue(scope: ChatScope, conversationId: string, token: string): Promise<void> {
    await this.db.transaction(async (tx) => {
      // Continue cannot clear Stop while its targeted run is still being cancelled.
      const [active] = await tx
        .select({ id: chatTurns.id })
        .from(chatTurns)
        .innerJoin(runs, eq(runs.id, chatTurns.runId))
        .where(
          and(
            eq(chatTurns.conversationId, conversationId),
            inArray(runs.status, ['queued', 'running', 'waiting', 'paused']),
          ),
        )
        .limit(1);
      if (active) return;
      const changed = await tx
        .update(chatConversations)
        .set({
          queueHoldToken: null,
          queueHoldReason: null,
          queueHeldTurnId: null,
          queueContinuedThrough: sql`${chatConversations.lastTurn}`,
        })
        .where(
          and(
            eq(chatConversations.id, conversationId),
            eq(chatConversations.ownerId, scope.ownerId),
            eq(chatConversations.audienceKey, scope.audienceKey),
            eq(chatConversations.queueHoldToken, token),
          ),
        )
        .returning({ id: chatConversations.id });
      if (changed.length) {
        const [exhausted] = await tx
          .select({ id: chatPendingInputs.id })
          .from(chatPendingInputs)
          .where(
            and(
              scoped(scope),
              eq(chatPendingInputs.conversationId, conversationId),
              eq(chatPendingInputs.state, 'pending'),
              gte(chatPendingInputs.dispatchGeneration, Number.MAX_SAFE_INTEGER),
            ),
          )
          .limit(1);
        if (exhausted)
          throw new ChatAdmissionError(
            'CHAT_NOT_READY',
            'Pending dispatch generation is exhausted',
          );
        await tx
          .update(chatPendingInputs)
          .set({
            error: null,
            dispatchGeneration: sql`${chatPendingInputs.dispatchGeneration} + 1`,
          })
          .where(
            and(
              scoped(scope),
              eq(chatPendingInputs.conversationId, conversationId),
              eq(chatPendingInputs.state, 'pending'),
            ),
          );
      }
    });
  }

  async blocked(
    scope: ChatScope,
    row: StoredChatPending,
    error: { code: string; message: string },
  ): Promise<void> {
    await this.db.transaction(async (tx) => {
      const [head] = await tx
        .select({
          id: chatPendingInputs.id,
          requestHash: chatPendingInputs.requestHash,
          generation: chatPendingInputs.dispatchGeneration,
        })
        .from(chatPendingInputs)
        .where(
          and(
            scoped(scope),
            eq(chatPendingInputs.conversationId, row.conversationId),
            eq(chatPendingInputs.state, 'pending'),
          ),
        )
        .orderBy(asc(chatPendingInputs.position))
        .limit(1);
      if (
        head?.id !== row.id ||
        head.requestHash !== row.requestHash ||
        head.generation !== row.dispatchGeneration
      )
        return;
      const [active] = await tx
        .select({ id: chatTurns.id })
        .from(chatTurns)
        .innerJoin(runs, eq(runs.id, chatTurns.runId))
        .where(
          and(
            eq(chatTurns.conversationId, row.conversationId),
            inArray(runs.status, ['queued', 'running', 'waiting', 'paused']),
          ),
        )
        .limit(1);
      if (active) return;
      // A competing dispatch may already have held this head. Claim its hold and diagnostic
      // together: losing writers must not change either the observed token or its message.
      const held = await tx
        .update(chatConversations)
        .set({ queueHoldToken: randomUUID(), queueHoldReason: 'unavailable' })
        .where(
          and(
            eq(chatConversations.id, row.conversationId),
            eq(chatConversations.ownerId, scope.ownerId),
            eq(chatConversations.audienceKey, scope.audienceKey),
            isNull(chatConversations.queueHoldToken),
          ),
        )
        .returning({ id: chatConversations.id });
      if (!held.length) return;
      await tx.update(chatPendingInputs).set({ error }).where(eq(chatPendingInputs.id, row.id));
    });
  }
}

/** Pending credentials are checked again at native admission; no bearer token is persisted. */
export async function assertQueuedActor(
  tx: SqliteTransaction,
  scope: ChatScope,
  actor: Actor,
): Promise<void> {
  if (scope.audienceKey.startsWith('device:')) {
    const [device] = await tx
      .select({ id: chatDevices.id })
      .from(chatDevices)
      .where(
        and(
          eq(chatDevices.id, scope.audienceKey.slice(7)),
          eq(chatDevices.ownerId, scope.ownerId),
          isNull(chatDevices.revokedAt),
        ),
      );
    if (!device)
      throw new ChatAdmissionError('CHAT_DEVICE_REVOKED', 'Device access is unavailable');
  } else if (actor.kind === 'api-key') {
    const [key] = await tx
      .select()
      .from(apiKeys)
      .where(
        and(
          eq(apiKeys.id, actor.id),
          eq(apiKeys.ownerId, scope.ownerId),
          isNull(apiKeys.revokedAt),
        ),
      );
    if (!key || !(key.scopes.includes('*') || key.scopes.includes('chat:write')))
      throw new ChatAdmissionError('CHAT_NOT_FOUND', 'Chat authorization is unavailable');
  }
}
