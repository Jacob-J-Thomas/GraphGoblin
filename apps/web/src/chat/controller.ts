import {
  ChatSendRequestSchema,
  UlidSchema,
  type ChatConversation,
  type ChatPendingInput,
  type ChatQueue,
  type ChatRequest,
  type ChatSendInput,
  type ChatSendRequest,
  type ChatSession,
  type ChatTurn,
} from '@graphgoblin/contracts';
import { z } from 'zod';
import { randomRequestId, SecureRandomUnavailableError } from '../lib/request-id.js';
import { setChatSubmissionUnresolved } from '../pwa/chat-update-guard.js';
import { ChatApiError, type ChatClient } from './client.js';

export interface PendingChatRequest {
  conversationId: string;
  request: ChatSendRequest;
}
const SavedSchema = z.object({
  conversationId: UlidSchema.optional(),
  draft: z.string().max(16_000),
  pending: z.object({ conversationId: UlidSchema, request: ChatSendRequestSchema }).optional(),
});
export interface ChatState {
  session: ChatSession | undefined;
  conversations: ChatConversation[];
  conversationId: string | undefined;
  turns: ChatTurn[];
  draft: string;
  pending: PendingChatRequest | undefined;
  loading: boolean;
  sending: boolean;
  error: string | undefined;
  authenticationFailed: boolean;
  online: boolean;
  cancellingTurnId: string | undefined;
  recoveryNotice: string | undefined;
  retryBlocked: boolean;
  retiredRequestIds: string[];
  historyPollingStopped: boolean;
  pendingChecked: boolean;
  checking: boolean;
  /**
   * Server-owned unsent messages of the shown conversation in FIFO order (#707). None has a run.
   * `pending` above stays this client's own unacknowledged request, which only a receipt retires.
   */
  queue: ChatPendingInput[];
  /** Set after a failure, Stop or refused admission; only an explicit Continue releases it. */
  hold: NonNullable<ChatQueue['hold']> | undefined;
  /** A removal in flight, or one whose outcome the gateway has not confirmed. */
  removals: Readonly<Record<string, 'removing' | 'unconfirmed'>>;
  /** Removal is final: a stale read can never bring these back as waiting. */
  removedRequestIds: string[];
  continuing: boolean;
  queueError: string | undefined;
}
const emptyQueue = (): Pick<
  ChatState,
  'queue' | 'hold' | 'removals' | 'removedRequestIds' | 'continuing' | 'queueError'
> => ({
  queue: [],
  hold: undefined,
  removals: {},
  removedRequestIds: [],
  continuing: false,
  queueError: undefined,
});
export const isActiveTurn = (turn: ChatTurn): boolean =>
  ['queued', 'running', 'waiting', 'paused'].includes(turn.runStatus);
/** Waiting messages and active turns can still change; removed and finished ones cannot. */
const isUnsettled = (receipt: ChatRequest): boolean =>
  'state' in receipt ? receipt.state === 'pending' : isActiveTurn(receipt);
const withoutRemoval = (removals: ChatState['removals'], requestId: string) =>
  Object.fromEntries(Object.entries(removals).filter(([key]) => key !== requestId));
/** A refusal made before the gateway acted. Anything else may have taken effect. */
const definiteRefusal = (error: unknown): error is ChatApiError =>
  error instanceof ChatApiError &&
  error.status >= 400 &&
  error.status < 500 &&
  ![408, 410].includes(error.status);
type QueueOutcome = 'removed' | 'admitted' | 'pending';
const message = (error: unknown) =>
  error instanceof ChatApiError || error instanceof SecureRandomUnavailableError
    ? error.message
    : 'The gateway could not be reached. Check the connection and try again.';

const isKnownGone = (error: unknown): error is ChatApiError =>
  error instanceof ChatApiError &&
  error.status === 410 &&
  ['CHAT_HISTORY_DELETED', 'CHAT_AUDIO_EXPIRED'].includes(error.code);
type RequestIdentity = Pick<ChatTurn, 'conversationId' | 'requestId'>;
const identityKey = (identity: RequestIdentity) =>
  `${identity.conversationId}/${identity.requestId}`;
const UNACKNOWLEDGED_MESSAGE =
  'The gateway has not acknowledged this message. Check its status or explicitly retry the same request.';

/** A lost acknowledgement is recovered only by GET. POST is always an explicit user action. */
export class ChatController {
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readinessTimer: ReturnType<typeof setTimeout> | undefined;
  private sessionRead: Promise<void> | undefined;
  private abort: AbortController | undefined;
  private generation = 0;
  private failures = 0;
  private readSequence = 0;
  private draftRevision = 0;
  private drafts = new Map<string, string>();
  private refusedRequest: PendingChatRequest | undefined;
  private keepNewDraft = false;
  private pendingDraftRevision:
    { conversationId: string; requestId: string; revision: number } | undefined;
  private pollOffset = 0;
  private pausedPolls = new Set<string>();
  private fullRead:
    | {
        generation: number;
        sequence: number;
        conversationId: string | undefined;
        promise: Promise<void>;
      }
    | undefined;
  private storage: Storage;
  private state: ChatState;
  constructor(
    private readonly client: ChatClient,
    private readonly storageKey: string,
    private readonly onAuthenticationError?: () => void,
    storage: Storage = sessionStorage,
  ) {
    this.storage = storage;
    let saved: z.infer<typeof SavedSchema> = { draft: '' };
    try {
      const parsed = SavedSchema.safeParse(JSON.parse(storage.getItem(storageKey) ?? 'null'));
      if (parsed.success) saved = parsed.data;
    } catch {
      /* Storage can be unavailable; persistence is required before an actual send. */
    }
    setChatSubmissionUnresolved(`${storageKey}:turn`, Boolean(saved.pending));
    this.state = {
      session: undefined,
      conversations: [],
      conversationId: saved.pending?.conversationId ?? saved.conversationId,
      turns: [],
      draft: saved.draft,
      pending: saved.pending,
      loading: true,
      sending: false,
      error: undefined,
      authenticationFailed: false,
      online: navigator.onLine,
      cancellingTurnId: undefined,
      recoveryNotice: undefined,
      retryBlocked: false,
      retiredRequestIds: [],
      historyPollingStopped: false,
      pendingChecked: false,
      checking: false,
      ...emptyQueue(),
    };
    if (
      saved.pending &&
      (!saved.draft ||
        (saved.pending.request.input.kind === 'text' &&
          saved.pending.request.input.text === saved.draft) ||
        (saved.pending.request.input.kind === 'audio' &&
          saved.pending.request.input.caption === saved.draft))
    )
      this.pendingDraftRevision = {
        conversationId: saved.pending.conversationId,
        requestId: saved.pending.request.requestId,
        revision: this.draftRevision,
      };
  }
  getSnapshot = (): ChatState => this.state;
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  private set(patch: Partial<ChatState>): void {
    this.state = { ...this.state, ...patch };
    setChatSubmissionUnresolved(
      `${this.storageKey}:turn`,
      Boolean(this.state.pending) || this.state.sending,
    );
    for (const listener of this.listeners) listener();
  }
  private persist(state: ChatState = this.state): void {
    this.storage.setItem(
      this.storageKey,
      JSON.stringify({
        draft: state.draft,
        ...(state.conversationId ? { conversationId: state.conversationId } : {}),
        ...(state.pending ? { pending: state.pending } : {}),
      }),
    );
  }
  setDraft = (draft: string): void => {
    this.draftRevision++;
    this.set({ draft });
    try {
      this.persist();
    } catch {
      /* Keep the draft in this window. */
    }
  };
  private retireRequest(error: ChatApiError, requestId?: string): void {
    const notice =
      error.code === 'CHAT_HISTORY_DELETED'
        ? 'This request was deleted on the gateway. The rest of this conversation is still here.'
        : error.code === 'CHAT_AUDIO_EXPIRED'
          ? `This voice message expired on the gateway.${this.state.session?.readiness.audio.ready ? ' Record a new one or attach the file again.' : ''}`
          : `The gateway no longer has this request.${error.message ? ` ${error.message.slice(0, 500)}` : ''}`;
    const retiredRequestIds = [
      ...new Set([...this.state.retiredRequestIds, ...(requestId ? [requestId] : [])]),
    ];
    for (const key of this.pausedPolls)
      if (requestId && key.endsWith(`/${requestId}`)) this.pausedPolls.delete(key);
    const remainingPending =
      requestId && this.state.pending?.request.requestId === requestId
        ? undefined
        : this.state.pending;
    if (!remainingPending) this.pendingDraftRevision = undefined;
    this.set({
      retryBlocked:
        this.pausedPolls.size > 0 || Boolean(remainingPending && this.state.retryBlocked),
      pending: remainingPending,
      retiredRequestIds,
      recoveryNotice: notice,
      cancellingTurnId: undefined,
      error: this.pausedPolls.size ? this.state.error : undefined,
      ...(requestId
        ? {
            queue: this.state.queue.filter((item) => item.requestId !== requestId),
            removals: withoutRemoval(this.state.removals, requestId),
          }
        : {}),
    });
    clearTimeout(this.timer);
    try {
      this.persist();
    } catch {
      /* A repeated recovery remains read-only. */
    }
  }
  /** Upload refusal has no admitted turn, but follows the same one-read recovery policy. */
  unavailable = async (error: ChatApiError): Promise<void> => {
    if (!isKnownGone(error)) {
      this.fail(error);
      return;
    }
    this.retireRequest(error);
    await this.refresh();
  };
  private hasActiveTurn(): boolean {
    return this.state.turns.some(
      (turn) => isActiveTurn(turn) && !this.state.retiredRequestIds.includes(turn.requestId),
    );
  }
  private fail(error: unknown): void {
    if (error instanceof ChatApiError && error.status === 410) {
      this.set({
        error: `The gateway could not resolve this request. ${error.message.slice(0, 500)}`,
        retryBlocked: Boolean(this.state.pending) || this.pausedPolls.size > 0,
      });
      try {
        this.persist();
      } catch {
        /* Keep uncertainty in this window. */
      }
      return;
    }
    const auth = error instanceof ChatApiError && (error.status === 401 || error.status === 403);
    this.set({ error: message(error), ...(auth ? { authenticationFailed: true } : {}) });
    if (auth) {
      clearTimeout(this.timer);
      this.onAuthenticationError?.();
    }
  }
  start = (): void => {
    this.abort = new AbortController();
    const generation = ++this.generation;
    void this.refresh(generation);
    window.addEventListener('online', this.reconnect);
    window.addEventListener('offline', this.disconnect);
    window.addEventListener('focus', this.focus);
    document.addEventListener('visibilitychange', this.visibility);
    window.addEventListener('graphgoblin:chat-readiness-changed', this.focus);
  };
  stop = (): void => {
    ++this.generation;
    this.abort?.abort();
    clearTimeout(this.timer);
    clearTimeout(this.readinessTimer);
    window.removeEventListener('online', this.reconnect);
    window.removeEventListener('offline', this.disconnect);
    window.removeEventListener('focus', this.focus);
    document.removeEventListener('visibilitychange', this.visibility);
    window.removeEventListener('graphgoblin:chat-readiness-changed', this.focus);
  };
  private focus = (): void => {
    void this.refresh(this.generation);
  };
  private visibility = (): void => {
    if (!document.hidden) this.focus();
  };
  private reconnect = (): void => {
    this.set({ online: true });
    void this.refresh(this.generation);
  };
  private disconnect = (): void => {
    this.set({ online: false });
    clearTimeout(this.timer);
    clearTimeout(this.readinessTimer);
  };
  private schedule(generation: number): void {
    clearTimeout(this.timer);
    if (generation !== this.generation || !this.state.online || this.state.authenticationFailed)
      return;
    this.scheduleReadiness(generation);
    const active = this.pollTargets(false).length > 0;
    // A held queue changes only by explicit action, possibly on another client: watch it slowly.
    if (active || this.watchesQueue())
      this.timer = setTimeout(
        () => void this.poll(generation),
        Math.min((active || !this.state.hold ? 1000 : 5000) * 2 ** this.failures, 15_000),
      );
  }
  /** Waiting messages dispatch on the gateway without any client; keep the shown queue current. */
  private watchesQueue(): boolean {
    return (
      Boolean(this.state.conversationId) &&
      !this.state.historyPollingStopped &&
      (this.state.queue.length > 0 || this.hasActiveTurn())
    );
  }
  /** One authoritative read. Admission and removal are final, so a stale row never returns. */
  private applyQueue(conversationId: string, queue: ChatQueue): void {
    if (this.state.conversationId !== conversationId) return;
    const pending = this.state.pending;
    // The gateway already owns a request whose acknowledgement this client lost.
    const owned =
      pending?.conversationId === conversationId
        ? queue.items.find((item) => item.requestId === pending.request.requestId)
        : undefined;
    if (owned) this.accept(owned, false);
    const admitted = new Set(this.state.turns.map((turn) => turn.requestId));
    const items = queue.items
      .filter(
        (item) =>
          item.conversationId === conversationId &&
          !admitted.has(item.requestId) &&
          !this.state.removedRequestIds.includes(item.requestId),
      )
      .sort((a, b) => a.position - b.position);
    this.set({
      queue: items,
      hold: queue.hold,
      removals: Object.fromEntries(
        Object.entries(this.state.removals).filter(
          ([requestId, phase]) =>
            phase === 'removing' || items.some((item) => item.requestId === requestId),
        ),
      ),
    });
  }
  private scheduleReadiness(generation: number): void {
    clearTimeout(this.readinessTimer);
    const readiness = this.state.session?.readiness;
    const blocked =
      readiness &&
      (!readiness.text.ready ||
        (!readiness.audio.ready &&
          readiness.audio.code !== 'CHAT_AUDIO_UNAVAILABLE' &&
          !/normaliz|set up/i.test(readiness.audio.message ?? '')));
    if (!blocked || document.hidden || !this.state.online || this.state.authenticationFailed)
      return;
    this.readinessTimer = setTimeout(() => {
      if (this.sessionRead || generation !== this.generation) return;
      this.sessionRead = this.client
        .session(this.abort?.signal)
        .then((session) => {
          if (generation === this.generation) this.set({ session });
        })
        .catch((error: unknown) => {
          if (generation === this.generation) this.fail(error);
        })
        .finally(() => {
          this.sessionRead = undefined;
          if (generation === this.generation) this.scheduleReadiness(generation);
        });
    }, 4000);
  }
  private pollTargets(includePaused: boolean): RequestIdentity[] {
    const candidates: RequestIdentity[] = [
      ...(this.state.pending
        ? [
            {
              conversationId: this.state.pending.conversationId,
              requestId: this.state.pending.request.requestId,
            },
          ]
        : []),
      ...this.state.turns.filter(
        (turn) => isActiveTurn(turn) && !this.state.retiredRequestIds.includes(turn.requestId),
      ),
    ];
    return [...new Map(candidates.map((target) => [identityKey(target), target])).values()].filter(
      (target) => includePaused || !this.pausedPolls.has(identityKey(target)),
    );
  }
  private holdUncertain(target: RequestIdentity, error: ChatApiError): void {
    this.pausedPolls.add(identityKey(target));
    this.set({ retryBlocked: true });
    this.fail(error);
  }
  private poll = async (generation: number): Promise<void> => {
    if (generation !== this.generation || !this.state.online || this.state.authenticationFailed)
      return;
    const available = this.pollTargets(false);
    const pendingKey = this.state.pending
      ? `${this.state.pending.conversationId}/${this.state.pending.request.requestId}`
      : undefined;
    const pending = available.find((target) => identityKey(target) === pendingKey);
    const ordinary = available.filter((target) => target !== pending);
    const count = Math.min(8 - Number(Boolean(pending)), ordinary.length);
    const selected = Array.from(
      { length: count },
      (_, index) => ordinary[(this.pollOffset + index) % ordinary.length]!,
    );
    if (ordinary.length) this.pollOffset = (this.pollOffset + count) % ordinary.length;
    const targets = pending ? [pending, ...selected] : selected;
    const queueConversationId = this.watchesQueue() ? this.state.conversationId : undefined;
    if (!targets.length && !queueConversationId) return;
    const sequence = ++this.readSequence;
    const current = () => generation === this.generation && sequence === this.readSequence;
    let transition = false;
    let failure: unknown;
    let transient = false;
    let unacknowledged = false;
    for (let offset = 0; offset < targets.length; offset += 4) {
      const batch = targets.slice(offset, offset + 4);
      const results = await Promise.allSettled(
        batch.map((target) =>
          this.client.request(target.conversationId, target.requestId, this.abort?.signal),
        ),
      );
      if (!current()) return;
      for (let index = 0; index < results.length; index++) {
        const target = batch[index]!;
        const result = results[index]!;
        if (result.status === 'fulfilled') {
          const previous = this.state.turns.find(
            (turn) => identityKey(turn) === identityKey(target),
          );
          const wasPending = this.state.pending?.request.requestId === target.requestId;
          transition ||=
            !isUnsettled(result.value) &&
            (Boolean(previous && isActiveTurn(previous)) || wasPending);
          this.accept(result.value, false);
        } else if (isKnownGone(result.reason)) {
          this.retireRequest(result.reason, target.requestId);
          transition = true;
        } else if (
          result.reason instanceof ChatApiError &&
          result.reason.status === 404 &&
          this.state.pending?.conversationId === target.conversationId &&
          this.state.pending.request.requestId === target.requestId
        ) {
          unacknowledged = true;
          this.set({ pendingChecked: true });
        } else {
          failure = result.reason;
          if (result.reason instanceof ChatApiError && result.reason.status === 410)
            this.holdUncertain(target, result.reason);
          else {
            transient = true;
            if (
              result.reason instanceof ChatApiError &&
              result.reason.status === 404 &&
              this.state.turns.some((turn) => identityKey(turn) === identityKey(target))
            )
              this.holdUncertain(target, result.reason);
            else this.fail(result.reason);
          }
          if (this.state.authenticationFailed) return;
        }
      }
    }
    if (queueConversationId && this.state.conversationId === queueConversationId) {
      try {
        const queue = await this.client.queue(queueConversationId, this.abort?.signal);
        if (!current()) return;
        // A message that left the queue was admitted or removed; only a full read shows which.
        if (
          this.state.queue.some(
            (item) => !queue.items.some((next) => next.requestId === item.requestId),
          )
        )
          transition = true;
        else this.applyQueue(queueConversationId, queue);
      } catch (error) {
        if (!current()) return;
        if (error instanceof ChatApiError && error.status === 410) transition = true;
        else {
          failure = error;
          transient = true;
          this.fail(error);
          if (this.state.authenticationFailed) return;
        }
      }
    }
    this.failures = transient ? this.failures + 1 : 0;
    if (failure) this.fail(failure);
    else if (
      unacknowledged &&
      this.state.pending &&
      `${this.state.pending.conversationId}/${this.state.pending.request.requestId}` === pendingKey
    )
      this.set({ error: UNACKNOWLEDGED_MESSAGE });
    if (this.failures >= 5 && this.hasActiveTurn())
      this.set({ error: 'Lost touch with the gateway. This request may still finish there.' });
    if (transition) {
      await this.refresh(generation);
      return;
    }
    this.schedule(generation);
  };
  refresh = (generation = this.generation): Promise<void> => {
    const conversationId = this.state.pending?.conversationId ?? this.state.conversationId;
    if (
      this.fullRead?.generation === generation &&
      this.fullRead.sequence === this.readSequence &&
      this.fullRead.conversationId === conversationId
    )
      return this.fullRead.promise;
    const sequence = ++this.readSequence;
    this.set({ checking: Boolean(this.state.pending) });
    const promise = this.readFull(generation, sequence).finally(() => {
      this.set({ checking: false });
      if (this.fullRead?.sequence === sequence) this.fullRead = undefined;
    });
    this.fullRead = { generation, sequence, conversationId, promise };
    return promise;
  };
  private readFull = async (generation: number, sequence: number): Promise<void> => {
    clearTimeout(this.timer);
    if (!this.state.online || this.state.authenticationFailed) {
      this.set({ loading: false });
      return;
    }
    const current = () => generation === this.generation && sequence === this.readSequence;
    try {
      const [session, conversations] = await Promise.all([
        this.client.session(this.abort?.signal),
        this.client.conversations(this.abort?.signal),
      ]);
      if (!current()) return;
      const conversationId =
        this.state.pending?.conversationId ??
        this.state.conversationId ??
        (this.keepNewDraft
          ? undefined
          : (conversations.find((item) => item.lastTurn > 0)?.id ?? conversations[0]?.id));
      if (this.fullRead?.sequence === sequence) this.fullRead.conversationId = conversationId;
      const visible = conversations.filter(
        (item) => item.lastTurn > 0 || item.id === this.state.pending?.conversationId,
      );
      this.set({ session, conversations: visible, conversationId });
      const pendingKey = this.state.pending
        ? `${this.state.pending.conversationId}/${this.state.pending.request.requestId}`
        : undefined;
      const recoveryTargets = this.pollTargets(true).filter(
        (target) => identityKey(target) === pendingKey || this.pausedPolls.has(identityKey(target)),
      );
      for (const target of recoveryTargets) {
        try {
          const turn = await this.client.request(
            target.conversationId,
            target.requestId,
            this.abort?.signal,
          );
          if (!current()) return;
          this.accept(turn, false);
        } catch (error) {
          if (!current()) return;
          if (isKnownGone(error)) this.retireRequest(error, target.requestId);
          else if (error instanceof ChatApiError && error.status === 410)
            this.holdUncertain(target, error);
          else if (error instanceof ChatApiError && error.status === 404) {
            if (identityKey(target) !== pendingKey) this.holdUncertain(target, error);
            else
              this.set({
                error: UNACKNOWLEDGED_MESSAGE,
                pendingChecked: true,
              });
          } else throw error;
        }
      }
      if (conversationId) {
        // Queue before turns: an admission between the two reads shows as a turn, never vanishes.
        const queue = await this.client.queue(conversationId, this.abort?.signal);
        if (!current()) return;
        const turns = await this.client.turns(conversationId, this.abort?.signal);
        if (!current()) return;
        const knownUncertain = this.state.turns.filter((turn) =>
          this.pausedPolls.has(identityKey(turn)),
        );
        const merged = new Map(turns.map((turn) => [turn.id, turn]));
        for (const turn of knownUncertain) merged.set(turn.id, turn);
        this.set({
          turns: [...merged.values()].sort((a, b) => a.turn - b.turn),
          historyPollingStopped: false,
          ...(this.state.cancellingTurnId &&
          !turns.some((turn) => turn.id === this.state.cancellingTurnId && isActiveTurn(turn))
            ? { cancellingTurnId: undefined }
            : {}),
        });
        this.applyQueue(conversationId, queue);
      } else this.set(emptyQueue());
      this.failures = 0;
      this.set({
        loading: false,
        ...(this.state.pending || this.state.retryBlocked ? {} : { error: undefined }),
      });
      try {
        this.persist();
      } catch {
        /* Read-only recovery still works without writable storage. */
      }
    } catch (error) {
      if (!current()) return;
      this.set({ loading: false });
      if (error instanceof ChatApiError && error.status === 410) {
        if (!this.state.recoveryNotice) this.fail(error);
        this.set({ historyPollingStopped: true });
        this.failures = 0;
        this.schedule(generation);
        return;
      }
      this.failures++;
      this.fail(error);
      if (this.failures >= 5 && this.hasActiveTurn() && !this.state.authenticationFailed)
        this.set({ error: 'Lost touch with the gateway. This request may still finish there.' });
    }
    this.schedule(generation);
  };
  selectConversation = async (conversationId: string): Promise<void> => {
    if (this.state.pending || this.state.sending || this.state.retryBlocked) return;
    this.drafts.set(this.state.conversationId ?? 'new', this.state.draft);
    this.keepNewDraft = false;
    this.draftRevision++;
    this.set({
      draft: this.drafts.get(conversationId) ?? '',
      conversationId,
      turns: [],
      loading: true,
      error: undefined,
      recoveryNotice: undefined,
      retiredRequestIds: [],
      historyPollingStopped: false,
      ...emptyQueue(),
    });
    try {
      this.persist();
    } catch {
      /* Sending will require durable pending storage. */
    }
    await this.refresh();
  };
  newConversation = (): Promise<void> => {
    if (this.state.pending || this.state.sending || this.state.retryBlocked)
      return Promise.resolve();
    this.drafts.set(this.state.conversationId ?? 'new', this.state.draft);
    this.draftRevision++;
    this.refusedRequest = undefined;
    this.keepNewDraft = true;
    // A server conversation is created only when its first message is submitted.
    this.set({
      conversationId: undefined,
      turns: [],
      draft: '',
      recoveryNotice: undefined,
      error: undefined,
      retiredRequestIds: [],
      historyPollingStopped: false,
      ...emptyQueue(),
    });
    try {
      this.persist();
    } catch {
      /* Keep the empty draft in memory. */
    }
    return Promise.resolve();
  };
  /**
   * One receipt for one identity. A waiting receipt makes the gateway the owner of the content
   * (the frozen draft retires) without inventing a run; an admitted turn replaces its waiting row;
   * a removed tombstone drops only that row. Late receipts for another conversation never land.
   */
  private accept(receipt: ChatRequest, invalidateRead = true): void {
    if (invalidateRead) ++this.readSequence;
    const phase = 'state' in receipt ? receipt.state : undefined;
    const unsettled = isUnsettled(receipt);
    if (!phase && this.state.cancellingTurnId === receipt.id && !unsettled)
      this.set({ cancellingTurnId: undefined });
    const matchesPending =
      this.state.pending?.conversationId === receipt.conversationId &&
      this.state.pending.request.requestId === receipt.requestId;
    const retainPending = matchesPending && !phase && this.state.retryBlocked && unsettled;
    const clearDraft =
      matchesPending &&
      !retainPending &&
      phase !== 'removed' &&
      this.pendingDraftRevision?.revision === this.draftRevision;
    if (matchesPending && !retainPending) {
      this.pendingDraftRevision = undefined;
      this.refusedRequest = undefined;
    }
    if (phase || !unsettled) this.pausedPolls.delete(identityKey(receipt));
    const shown = receipt.conversationId === this.state.conversationId;
    const removedRequestIds =
      phase === 'removed' && !this.state.removedRequestIds.includes(receipt.requestId)
        ? [...this.state.removedRequestIds, receipt.requestId]
        : this.state.removedRequestIds;
    const turns =
      'state' in receipt || !shown
        ? this.state.turns
        : [...this.state.turns.filter((item) => item.id !== receipt.id), receipt].sort(
            (a, b) => a.turn - b.turn,
          );
    const queue = this.state.queue.filter((item) => item.requestId !== receipt.requestId);
    if (
      'state' in receipt &&
      receipt.state === 'pending' &&
      shown &&
      !turns.some((turn) => turn.requestId === receipt.requestId) &&
      !removedRequestIds.includes(receipt.requestId)
    )
      queue.push(receipt);
    this.set({
      retryBlocked:
        this.pausedPolls.size > 0 ||
        Boolean(
          this.state.retryBlocked && this.state.pending && (!matchesPending || retainPending),
        ),
      pending: matchesPending && !retainPending ? undefined : this.state.pending,
      ...(clearDraft ? { draft: '' } : {}),
      ...(matchesPending ? { pendingChecked: false } : {}),
      ...(matchesPending && phase === 'removed'
        ? {
            recoveryNotice:
              'This message was removed before it reached the chat loop. It was not sent.',
          }
        : {}),
      turns,
      queue: queue.sort((a, b) => a.position - b.position),
      removals:
        phase === 'pending'
          ? this.state.removals
          : withoutRemoval(this.state.removals, receipt.requestId),
      removedRequestIds,
      // A queue receipt says nothing about an unrelated failure; keep that until it resolves.
      error:
        (phase && !matchesPending) || this.pausedPolls.size > 0 || retainPending
          ? this.state.error
          : undefined,
    });
    try {
      this.persist();
    } catch {
      /* A stale persisted request will be recovered with GET next time. */
    }
  }
  send = async (
    input: ChatSendInput,
    options?: {
      prepared?: PendingChatRequest;
      onPrepared?: (pending: PendingChatRequest) => void;
    },
  ): Promise<void> => {
    if (
      !this.state.online ||
      this.state.retryBlocked ||
      this.state.sending ||
      this.state.pending ||
      this.state.authenticationFailed
    )
      return;
    const ready =
      input.kind === 'text'
        ? this.state.session?.readiness.text.ready
        : this.state.session?.readiness.audio.ready;
    if (!ready) return;
    const draftRevision = this.draftRevision;
    this.set({
      sending: true,
      error: undefined,
      recoveryNotice: undefined,
      historyPollingStopped: false,
    });
    try {
      this.keepNewDraft = false;
      let conversationId = options?.prepared?.conversationId ?? this.state.conversationId;
      if (!conversationId) {
        const conversation = await this.client.createConversation();
        conversationId = conversation.id;
        this.set({ conversationId, conversations: [conversation, ...this.state.conversations] });
      }
      // The request ID is this send's idempotency identity, not a credential; the client's own
      // authentication carries that. It is drawn without randomUUID where an origin withholds it.
      const previous = options?.prepared ?? this.refusedRequest;
      const request =
        previous?.conversationId === conversationId &&
        JSON.stringify(previous.request.input) === JSON.stringify(input)
          ? previous.request
          : ChatSendRequestSchema.parse({ requestId: randomRequestId(), input });
      const pending = { conversationId, request };
      options?.onPrepared?.(pending);
      const draft = this.state.draft;
      // Persist before any turn mutation: a reload must never invent a new request identity.
      try {
        this.persist({ ...this.state, pending, draft });
      } catch {
        throw new ChatApiError(
          0,
          'CHAT_STORAGE_UNAVAILABLE',
          'This browser cannot save the request for recovery. Enable browser storage before sending.',
        );
      }
      this.pendingDraftRevision =
        this.draftRevision === draftRevision &&
        this.state.draft === (input.kind === 'text' ? input.text : (input.caption ?? ''))
          ? { conversationId, requestId: request.requestId, revision: draftRevision }
          : undefined;
      this.set({ pending, draft, pendingChecked: false });
      await this.post(pending);
    } catch (error) {
      if (error instanceof ChatApiError && [401, 403].includes(error.status)) this.fail(error);
      else
        this.set({
          error:
            error instanceof Error && error.name === 'QuotaExceededError'
              ? 'This browser cannot save the request for recovery. Free browser storage before sending.'
              : message(error),
        });
    } finally {
      this.set({ sending: false });
    }
  };
  private async post(pending: PendingChatRequest): Promise<void> {
    try {
      this.accept(await this.client.send(pending.conversationId, pending.request));
      this.schedule(this.generation);
    } catch (error) {
      // A definite refusal cannot have admitted a turn. Transport/5xx uncertainty retains identity.
      if (
        error instanceof ChatApiError &&
        error.status >= 400 &&
        error.status < 500 &&
        error.status !== 410 &&
        this.state.pending?.conversationId === pending.conversationId &&
        this.state.pending.request.requestId === pending.request.requestId
      ) {
        this.refusedRequest = pending;
        const draft =
          this.state.conversationId === pending.conversationId &&
          pending.request.input.kind === 'text' &&
          this.state.draft === '' &&
          this.pendingDraftRevision?.conversationId === pending.conversationId &&
          this.pendingDraftRevision.requestId === pending.request.requestId &&
          this.pendingDraftRevision.revision === this.draftRevision
            ? pending.request.input.text
            : this.state.draft;
        this.set({ pending: undefined, draft });
        this.pendingDraftRevision = undefined;
        try {
          this.persist();
        } catch {
          /* Recovery of an old identity remains GET-only. */
        }
      }
      if (isKnownGone(error)) {
        this.retireRequest(error, pending.request.requestId);
        await this.refresh();
      } else if (error instanceof ChatApiError && error.status === 410)
        this.holdUncertain(
          { conversationId: pending.conversationId, requestId: pending.request.requestId },
          error,
        );
      else this.fail(error);
      if (this.state.pending && !this.state.retryBlocked)
        this.set({
          error: 'Acknowledgement is unknown. Checking what happened…',
        });
      this.schedule(this.generation);
    }
  }
  retryPending = async (): Promise<void> => {
    const pending = this.state.pending;
    if (
      !pending ||
      !this.state.online ||
      this.state.sending ||
      this.state.authenticationFailed ||
      this.state.retryBlocked
    )
      return;
    if (!this.state.pendingChecked) {
      await this.refresh();
      if (!this.state.pending || !this.state.pendingChecked || this.state.retryBlocked) return;
    }
    this.set({ sending: true, pendingChecked: false });
    await this.post(pending);
    this.set({ sending: false });
  };
  cancel = async (turnId: string): Promise<void> => {
    if (!this.state.online || this.state.authenticationFailed) return;
    const previous = this.state.turns.find((turn) => turn.id === turnId);
    if (previous && this.pausedPolls.has(identityKey(previous))) return;
    // Stop targets exactly this turn; one already known to have finished is never sent.
    if (previous && !isActiveTurn(previous)) return;
    if (this.state.cancellingTurnId) return;
    this.set({ cancellingTurnId: turnId, error: undefined });
    try {
      const turn = await this.client.cancel(turnId);
      this.accept(turn);
      if (previous && isActiveTurn(previous) && !isActiveTurn(turn)) await this.refresh();
      else this.schedule(this.generation);
    } catch (error) {
      this.set({ cancellingTurnId: undefined });
      if (isKnownGone(error)) {
        this.retireRequest(error, this.state.turns.find((turn) => turn.id === turnId)?.requestId);
        await this.refresh();
      } else if (error instanceof ChatApiError && error.status === 410) {
        const turn = this.state.turns.find((item) => item.id === turnId);
        if (turn) this.holdUncertain(turn, error);
        else this.fail(error);
        await this.refresh();
      } else this.fail(error);
    }
  };
  private async settleRemoval(receipt: ChatRequest): Promise<QueueOutcome> {
    this.accept(receipt);
    if ('state' in receipt && receipt.state === 'pending') {
      // Neither removed nor sent: say so rather than guess.
      this.set({
        removals: withoutRemoval(this.state.removals, receipt.requestId),
        queueError: 'This message wasn’t removed. It is still waiting and has not been sent.',
      });
      this.schedule(this.generation);
      return 'pending';
    }
    this.set({ queueError: undefined });
    if ('state' in receipt) {
      this.schedule(this.generation);
      return 'removed';
    }
    await this.refresh();
    return 'admitted';
  }
  /**
   * Inline Remove of one waiting message. The gateway serializes it with admission: removed drops
   * only that row (order and any hold stay); an admitted turn stays running with Stop and is never
   * cancelled here. An unconfirmed outcome is recovered by GET only, never assumed.
   */
  removeRequest = async (requestId: string): Promise<QueueOutcome | undefined> => {
    const conversationId = this.state.conversationId;
    if (
      !conversationId ||
      !this.state.online ||
      this.state.authenticationFailed ||
      this.state.removals[requestId] === 'removing' ||
      !this.state.queue.some((item) => item.requestId === requestId)
    )
      return undefined;
    const generation = this.generation;
    const current = () =>
      generation === this.generation && this.state.conversationId === conversationId;
    this.set({
      removals: { ...this.state.removals, [requestId]: 'removing' },
      queueError: undefined,
    });
    try {
      const receipt = await this.client.removeRequest(
        conversationId,
        requestId,
        this.abort?.signal,
      );
      if (!current()) return undefined;
      return await this.settleRemoval(receipt);
    } catch (error) {
      if (!current()) return undefined;
      const settled = () => this.set({ removals: withoutRemoval(this.state.removals, requestId) });
      if (error instanceof ChatApiError && [401, 403].includes(error.status)) {
        settled();
        this.fail(error);
        return undefined;
      }
      if (isKnownGone(error)) {
        settled();
        this.retireRequest(error, requestId);
        await this.refresh();
        return undefined;
      }
      if (definiteRefusal(error)) {
        settled();
        this.set({ queueError: `Couldn’t remove this message. ${error.message.slice(0, 500)}` });
        this.schedule(this.generation);
        return undefined;
      }
      // The removal may have landed. Keep the row and its content; ask the gateway what happened.
      this.set({
        removals: { ...this.state.removals, [requestId]: 'unconfirmed' },
        queueError: 'The gateway didn’t confirm removing this message. Checking what happened…',
      });
      try {
        const receipt = await this.client.request(conversationId, requestId, this.abort?.signal);
        if (!current()) return undefined;
        return await this.settleRemoval(receipt);
      } catch (recovery) {
        if (!current()) return undefined;
        if (recovery instanceof ChatApiError && [401, 403].includes(recovery.status))
          this.fail(recovery);
        else if (isKnownGone(recovery)) {
          this.retireRequest(recovery, requestId);
          await this.refresh();
          return undefined;
        } else
          this.set({
            queueError:
              'Couldn’t confirm whether this message was removed. It stays here until the gateway says what happened.',
          });
        this.schedule(this.generation);
        return undefined;
      }
    }
  };
  /**
   * Explicit Continue for the hold this client showed. The token is compare-and-set, so a stale or
   * repeated Continue releases nothing later. It never retries or resumes the terminal request.
   */
  continueQueue = async (holdToken: string): Promise<boolean> => {
    const conversationId = this.state.conversationId;
    if (
      !conversationId ||
      this.state.hold?.token !== holdToken ||
      !this.state.queue.length ||
      this.state.continuing ||
      !this.state.online ||
      this.state.authenticationFailed
    )
      return false;
    const generation = this.generation;
    const current = () =>
      generation === this.generation && this.state.conversationId === conversationId;
    this.set({ continuing: true, queueError: undefined });
    try {
      const queue = await this.client.continueQueue(conversationId, holdToken, this.abort?.signal);
      if (!current()) return false;
      // A read that started before this answer may still show the released hold.
      ++this.readSequence;
      this.set({ continuing: false });
      if (
        this.state.queue.some(
          (item) => !queue.items.some((next) => next.requestId === item.requestId),
        )
      )
        this.set({ hold: queue.hold });
      else this.applyQueue(conversationId, queue);
      await this.refresh();
      return queue.hold?.token !== holdToken;
    } catch (error) {
      if (!current()) return false;
      this.set({ continuing: false });
      if (error instanceof ChatApiError && [401, 403].includes(error.status)) {
        this.fail(error);
        return false;
      }
      if (isKnownGone(error)) {
        this.retireRequest(error);
        await this.refresh();
        return false;
      }
      if (definiteRefusal(error)) {
        this.set({ queueError: `Couldn’t continue the queue. ${error.message.slice(0, 500)}` });
        ++this.readSequence;
        await this.refresh();
        return false;
      }
      this.set({
        queueError: 'The gateway didn’t confirm continuing the queue. Checking what happened…',
      });
      ++this.readSequence;
      await this.refresh();
      if (!current()) return false;
      if (this.state.hold?.token !== holdToken) {
        this.set({ queueError: undefined });
        return true;
      }
      this.set({
        queueError:
          'Couldn’t confirm that the queue continued. Your waiting messages are kept; continue again when you’re ready.',
      });
      return false;
    }
  };
}
