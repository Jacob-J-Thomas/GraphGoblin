import type { VoiceTranscription } from '@graphgoblin/contracts';
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { createNoticeOccurrence, type NoticeOccurrence } from '../components/ui/index.js';
import { ChatApiError, type ChatClient } from './client.js';
import {
  getConversationRecorder,
  type FrozenVoiceDraft,
  type RecordingState,
  type RecordingSurface,
} from './recorder.js';

/**
 * Dictation (#623, ADR-0094). One recording from the shared bounded recorder is transcribed by
 * GraphGoblin's configured voice route outside any chat turn, and the text goes into the message
 * box for the user to edit. Dictation never uploads, creates a conversation or turn, or sends:
 * only the user's explicit Send admits the edited text, as an ordinary text turn. Each Done makes
 * exactly one transcription request, with no automatic retry and no fallback to another route or
 * to a voice message. Discarding, or any change of the composer's context, aborts the attempt, and
 * a result that arrives afterwards is dropped.
 */
export type DictationPhase = 'idle' | 'recording' | 'finishing' | 'transcribing';
export interface DictationProblem {
  message: string;
  /** A new event, even with the same words, so the shared Notice presents it again. */
  occurrence: NoticeOccurrence;
}
export interface DictationState {
  phase: DictationPhase;
  error: DictationProblem | undefined;
}
type Recorder = ReturnType<typeof getConversationRecorder>;
interface DictationHandlers {
  /** The composer an attempt belongs to. A result for another one is never inserted. */
  context(): string;
  /** Puts the transcript into the draft, or returns why it could not. Nothing is sent. */
  insert(transcription: VoiceTranscription): string | undefined;
  /** 401 or 403: the credential's owner decides by reading the session again. */
  accessRefused(): void;
}
interface Attempt {
  context: string;
  abort: AbortController | undefined;
}
const PROBLEM_MAX = 500;
const UNREACHABLE =
  'The gateway could not be reached. Nothing was added to your message. Check the connection, then dictate again.';
const MOVED_ON =
  'The conversation changed before the transcript arrived. Nothing was added to your message.';

export class DictationSession {
  private state: DictationState = { phase: 'idle', error: undefined };
  private listeners = new Set<() => void>();
  private attempt: Attempt | undefined;
  private unwatch: (() => void) | undefined;
  constructor(
    private readonly client: ChatClient,
    readonly recorder: Recorder,
    private readonly handlers: DictationHandlers,
  ) {}
  getSnapshot = (): DictationState => this.state;
  /** The recorder is watched only while something presents this dictation. */
  subscribe = (listener: () => void): (() => void) => {
    if (!this.listeners.size) this.unwatch = this.recorder.subscribe(this.watch);
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size) return;
      this.unwatch?.();
      this.unwatch = undefined;
    };
  };
  private set(patch: Partial<DictationState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }
  /** Ends the attempt and keeps nothing it recorded. A problem is a new notice event. */
  private end(problem?: string): void {
    this.attempt = undefined;
    this.recorder.discard();
    this.set({
      phase: 'idle',
      ...(problem
        ? {
            error: {
              message: problem.slice(0, PROBLEM_MAX),
              occurrence: createNoticeOccurrence(),
            },
          }
        : {}),
    });
  }
  /** A capture refused or failed before Done kept nothing to transcribe: say why and stand down. */
  private watch = (): void => {
    const attempt = this.attempt;
    if (!attempt || this.state.phase !== 'recording') return;
    const recording = this.recorder.getSnapshot();
    if (recording.status !== 'idle') return;
    const reason = recording.error;
    // After the recorder's own notification, so every listener sees one consistent state.
    queueMicrotask(() => {
      if (this.attempt !== attempt || this.state.phase !== 'recording') return;
      if (this.recorder.getSnapshot().status === 'idle') this.end(reason);
    });
  };
  /** Starts on the caller's surface (#672): only Goblin applies its saved microphone. */
  start = async (surface: RecordingSurface): Promise<void> => {
    if (this.attempt) return;
    // Every dictation starts empty: no earlier audio is transcribed again.
    this.recorder.discard();
    const attempt: Attempt = { context: this.handlers.context(), abort: undefined };
    this.attempt = attempt;
    this.set({ phase: 'recording', error: undefined });
    await this.recorder.start(surface);
    if (this.attempt === attempt) this.watch();
  };
  finish = async (): Promise<void> => {
    const attempt = this.attempt;
    if (!attempt || this.state.phase !== 'recording') return;
    this.set({ phase: 'finishing' });
    let frozen: FrozenVoiceDraft | undefined;
    try {
      frozen = await this.recorder.freeze();
    } catch (error) {
      if (this.attempt === attempt)
        this.end(
          error instanceof Error
            ? error.message
            : 'The recording could not be finished. Dictate again.',
        );
      return;
    }
    if (this.attempt !== attempt) return;
    if (!frozen) {
      this.end(this.recorder.getSnapshot().error);
      return;
    }
    const abort = new AbortController();
    attempt.abort = abort;
    this.set({ phase: 'transcribing' });
    let problem: string | undefined;
    try {
      // Exactly one request per Done. A failed or lost response is reported, never retried here.
      const transcription = await this.client.transcribe(frozen.blob, abort.signal);
      if (this.attempt !== attempt) return;
      problem =
        attempt.context === this.handlers.context()
          ? this.handlers.insert(transcription)
          : MOVED_ON;
    } catch (error) {
      if (this.attempt !== attempt) return;
      if (error instanceof ChatApiError && (error.status === 401 || error.status === 403))
        this.handlers.accessRefused();
      problem = error instanceof ChatApiError ? error.message : UNREACHABLE;
    }
    this.end(problem);
  };
  /** Discard: aborts any request and keeps nothing. Returns whether an attempt was under way. */
  cancel = (): boolean => {
    const attempt = this.attempt;
    if (!attempt) return false;
    attempt.abort?.abort();
    this.end();
    return true;
  };
  clearError = (): void => {
    if (this.state.error) this.set({ error: undefined });
  };
}

export interface DictationOptions {
  client: ChatClient;
  storageKey: string;
  maxAudioBytes: number;
  /** Identifies the composer; when it changes, an attempt is aborted and its result dropped. */
  context: string;
  insert: (transcription: VoiceTranscription) => string | undefined;
  onAccessRefused?: () => void;
  /** An attempt ended because the context changed or the composer left. */
  onInterrupted?: () => void;
}
export interface Dictation extends DictationState {
  recording: RecordingState;
  start: (surface: RecordingSurface) => Promise<void>;
  finish: () => Promise<void>;
  cancel: () => boolean;
  clearError: () => void;
}

/** ChatSurface's dictation: one session per client and composer, ended with its context. */
export function useDictation(options: DictationOptions): Dictation {
  const latest = useRef(options);
  latest.current = options;
  const { client, storageKey, maxAudioBytes, context } = options;
  // Its own bounded recorder: dictation never adds to, or takes from, a voice-message draft.
  const recorder = useMemo(
    () => getConversationRecorder(`${storageKey}/dictation`, maxAudioBytes),
    [storageKey, maxAudioBytes],
  );
  const session = useMemo(
    () =>
      new DictationSession(client, recorder, {
        context: () => latest.current.context,
        insert: (transcription) => latest.current.insert(transcription),
        accessRefused: () => latest.current.onAccessRefused?.(),
      }),
    [client, recorder],
  );
  const state = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const recording = useSyncExternalStore(recorder.subscribe, recorder.getSnapshot);
  useEffect(() => {
    const interrupted = () => latest.current.onInterrupted?.();
    return () => {
      // Another conversation, chat or credential state: nothing from this attempt lands there.
      if (session.cancel()) interrupted();
      session.clearError();
    };
  }, [session, context]);
  return useMemo(
    () => ({
      ...state,
      recording,
      start: session.start,
      finish: session.finish,
      cancel: session.cancel,
      clearError: session.clearError,
    }),
    [state, recording, session],
  );
}
