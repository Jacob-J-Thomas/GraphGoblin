import type { ChatSendInput, ChatTurn } from '@graphgoblin/contracts';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react';
import { Icon } from '../components/icons/index.js';
import { GoblinMark } from '../components/icons/Logo.js';
import {
  GoblinChatNavigation,
  type GoblinChatNavigationProps,
} from '../goblin/GoblinChatNavigation.js';
import { PageHeader } from '../components/layout/index.js';
import {
  Button,
  ConfirmAction,
  createNoticeOccurrence,
  FieldGroup,
  Label,
  Notice,
  Select,
  type NoticeOccurrence,
} from '../components/ui/index.js';
import { ChatApiError, type ChatClient } from './client.js';
import { ChatController, isActiveTurn } from './controller.js';
import { getChatUpdateLocked, setChatSubmissionUnresolved } from '../pwa/chat-update-guard.js';
import { AudioDraftUpload } from './audio-draft-upload.js';
import { ChatMarkdown, CopyReply } from './ChatMarkdown.js';
import {
  getConversationRecorder,
  moveConversationRecorder,
  type RecordingSurface,
  type VoiceSegment,
} from './recorder.js';
import { currentCompositionMode, useCompositionMode } from '../lib/composition-mode.js';
import { useDictation } from './useDictation.js';
import { useSpokenReplies } from './useSpokenReplies.js';
import { useHandsFree } from '../goblin/useHandsFree.js';
import { HandsFreeControls } from '../goblin/HandsFreeControls.js';
import { randomRequestId } from '../lib/request-id.js';

export interface ChatSurfaceProps {
  client: ChatClient;
  storageKey: string;
  onAuthenticationError?: () => void;
  owner?: boolean;
  headerActions?: ReactNode;
  ownerSummary?: (systemLoopId: string) => ReactNode;
  onSetupVoice?: () => void;
  sessionRefreshKey?: number;
  /** Actual paired device identity. Owner Chat never enables hands-free. */
  deviceId?: string;
}
/** Keep approved composer/status JSX owned by ChatSurface while choosing its audience layout. */
function ChatSurfaceFrame({
  owner,
  children,
  ...navigation
}: GoblinChatNavigationProps & { owner: boolean }) {
  return owner ? (
    <section
      aria-label="Chat"
      className="mx-auto flex w-full max-w-[calc(47.5rem+2*var(--space-page))] min-w-0 flex-1 flex-col px-page pt-page"
    >
      {children}
    </section>
  ) : (
    <section aria-label="Goblin chat" className="flex w-full min-w-0 flex-1 flex-col">
      <GoblinChatNavigation {...navigation}>{children}</GoblinChatNavigation>
    </section>
  );
}
const time = (value: string) =>
  new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const duration = (milliseconds: number) =>
  `${Math.floor(milliseconds / 60_000)}:${String(Math.floor(milliseconds / 1000) % 60).padStart(2, '0')}`;
const nearBottom = () =>
  document.documentElement.scrollHeight - window.scrollY - window.innerHeight < 120;

interface ChatNoticeEpisode {
  getSnapshot(this: void): NoticeOccurrence | undefined;
  subscribe(this: void, listener: () => void): () => void;
  run<T>(operation: () => Promise<T>, confirmationOwnsResult?: boolean): Promise<T>;
}

/**
 * Presentation ownership beside a frozen domain store. Only a proven recovery ends an episode;
 * checking/loading, new snapshot objects and changed words do not. An explicit operation owns a
 * fresh result, including a repeated failure with the same words. No content is an identity.
 * Background same-text failures without a recovery edge remain one episode: these stores expose
 * no error-event identity, so the surface cannot safely infer another one.
 */
function createChatNoticeEpisode<State>(
  read: () => State,
  subscribe: (listener: () => void) => () => void,
  present: (state: State) => boolean,
  recovered: (state: State) => boolean,
  identity?: (state: State) => string | undefined,
): ChatNoticeEpisode {
  let occurrence: NoticeOccurrence | undefined;
  let ownerIdentity = identity?.(read());
  let running = false;
  let confirmationOwnsResult = false;
  const listeners = new Set<() => void>();
  const publish = () => listeners.forEach((listener) => listener());
  const sync = () => {
    if (running) return;
    const state = read();
    const nextIdentity = identity?.(state);
    if (nextIdentity !== ownerIdentity || recovered(state)) {
      occurrence = undefined;
      confirmationOwnsResult = false;
    }
    ownerIdentity = nextIdentity;
    if (present(state) && !confirmationOwnsResult) occurrence ??= createNoticeOccurrence();
  };
  sync();
  return {
    getSnapshot: () => (running ? undefined : occurrence),
    subscribe: (listener) => {
      listeners.add(listener);
      const stop = subscribe(() => {
        sync();
        publish();
      });
      sync();
      return () => {
        listeners.delete(listener);
        stop();
      };
    },
    run: async (operation, ownedByConfirmation = false) => {
      // A coalesced check is still the in-flight attempt, not another result.
      if (running) return operation();
      running = true;
      publish();
      try {
        return await operation();
      } finally {
        running = false;
        occurrence = undefined;
        confirmationOwnsResult = ownedByConfirmation;
        sync();
        publish();
      }
    },
  };
}

const caption = (input: ChatSendInput) => (input.kind === 'text' ? input.text : input.caption);
/** How the preset normalizer joins a typed caption to its transcript. */
const CAPTION_SEPARATOR = '\n\n';
/** The documented code for missing or invalid normalizer output (09, Audio). */
const TRANSCRIPTION_FAILED = 'CHAT_AUDIO_NORMALIZATION_INVALID';
const BUBBLE_TEXT = 'text-[15px] leading-normal whitespace-pre-wrap wrap-anywhere';
const VOICE_STATUS = 'text-sm text-muted';
/**
 * The recorded transcript a voice bubble shows after its caption (#679), exactly as captured. A
 * transcript equal to the caption, or starting with the preset's composition of it, already holds
 * that caption: only the rest is shown, and a blank rest adds nothing.
 */
function spokenText(typed: string | undefined, transcript: string | undefined) {
  if (transcript === undefined || typed === undefined) return transcript;
  if (transcript === typed) return undefined;
  const composed = `${typed}${CAPTION_SEPARATOR}`;
  if (!transcript.startsWith(composed)) return transcript;
  const rest = transcript.slice(composed.length);
  return rest.trim() ? rest : undefined;
}
/**
 * One short state for a voice bubble without a transcript, from contract fields only (#679). An
 * admitted, active turn has none yet; the documented normalizer code is a transcription failure;
 * any other outcome, a successful custom loop included, has none, never endless progress.
 */
function voiceStatus(turn: ChatTurn, retired: boolean): string {
  if (turn.error?.code === TRANSCRIPTION_FAILED) return 'Transcription failed.';
  return isActiveTurn(turn) && !retired ? 'No transcript yet.' : 'No transcript available.';
}
const terminalNotice = (turn: ChatTurn): string => {
  if (turn.error) return `The chat loop failed: ${turn.error.message}`;
  if (turn.runStatus === 'cancelled')
    return 'Cancelled. Anything the chat loop already did stays done.';
  if (turn.runStatus === 'exhausted') return 'The chat loop hit a limit before replying.';
  return 'The chat loop finished without a usable reply.';
};
const repliedTurn = (
  turn: ChatTurn,
): turn is ChatTurn & { response: NonNullable<ChatTurn['response']> } =>
  turn.runStatus === 'succeeded' && Boolean(turn.response) && !turn.error;
function Turn({ turn, owner, retired }: { turn: ChatTurn; owner: boolean; retired: boolean }) {
  const input = turn.input;
  const typed = caption(input);
  const spoken =
    input.kind === 'audio' ? spokenText(input.caption, turn.inputTranscript) : undefined;
  return (
    <li className="grid gap-5">
      <article className="ml-auto max-w-[min(85%,35rem)] rounded-xl rounded-br-sm border border-default bg-surface-raised px-3.5 py-2.5">
        {typed === undefined ? null : (
          <p className={BUBBLE_TEXT}>
            <span className="sr-only">You: </span>
            {typed}
          </p>
        )}
        {spoken === undefined ? null : (
          <p className={typed === undefined ? BUBBLE_TEXT : `mt-2 ${BUBBLE_TEXT}`}>
            {typed === undefined ? <span className="sr-only">You: </span> : null}
            {spoken}
          </p>
        )}
        {input.kind === 'text' ? null : turn.inputTranscript === undefined ? (
          // Conversation context, not progress or an optional notice: never announced or closed.
          <p className={typed === undefined ? VOICE_STATUS : `mt-1 ${VOICE_STATUS}`}>
            <span className="sr-only">Your recording: </span>
            {voiceStatus(turn, retired)}
          </p>
        ) : turn.voice?.route ? (
          <p className="mt-2 font-mono text-xs text-subtle">
            {turn.voice.route === 'local'
              ? 'Transcribed on this gateway'
              : `Transcribed by ${turn.voice.cloudProvider ?? 'the configured cloud provider'}`}
          </p>
        ) : null}
        <p className="mt-1 text-right font-mono text-xs text-subtle">
          <time dateTime={turn.createdAt}>{time(turn.createdAt)}</time>
        </p>
      </article>
      {repliedTurn(turn) ? (
        <article
          tabIndex={-1}
          data-chat-reply
          className="group max-w-[40rem] border-l-2 border-default pl-3.5"
        >
          <span className="sr-only">Reply: </span>
          <CopyReply text={turn.response.reply}>
            <ChatMarkdown text={turn.response.reply} />
          </CopyReply>
          <div className="mt-1 flex items-center gap-3">
            <time
              dateTime={turn.createdAt}
              className="font-mono text-xs text-subtle opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
            >
              {time(turn.createdAt)}
            </time>
            {owner ? (
              <a
                className="text-xs text-subtle"
                href={`/app/runs/${encodeURIComponent(turn.runId)}`}
              >
                Open run
              </a>
            ) : null}
          </div>
        </article>
      ) : isActiveTurn(turn) || retired ? null : (
        <div className="flex flex-wrap items-start gap-2 text-sm">
          <Icon name="alert" className="text-status-warn-fg" />
          <p>
            <span className="sr-only">Problem: </span>
            {terminalNotice(turn)}
            {owner ? (
              <>
                {' '}
                <a href={`/app/runs/${encodeURIComponent(turn.runId)}`}>Open run</a>
              </>
            ) : null}
          </p>
        </div>
      )}
      {turn.context && turn.context.omittedHistoryPairs > 0 ? (
        <p className="max-w-[40rem] text-xs text-subtle">
          {turn.context.omittedHistoryPairs} earlier{' '}
          {turn.context.omittedHistoryPairs === 1 ? 'pair' : 'pairs'} omitted from the recent
          context to fit this model.
        </p>
      ) : null}
    </li>
  );
}
function Segment({
  segment,
  index,
  disabled,
  onRemove,
}: {
  segment: VoiceSegment;
  index: number;
  disabled: boolean;
  onRemove: () => void;
}) {
  const url = useMemo(() => URL.createObjectURL?.(segment.blob), [segment.blob]);
  useEffect(
    () => () => {
      if (url) URL.revokeObjectURL?.(url);
    },
    [url],
  );
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg border border-default bg-surface-raised px-2 py-1.5">
      <span className="text-xs whitespace-nowrap">
        Voice {index + 1} · {duration(segment.durationMs)}
      </span>
      {url ? (
        <audio
          controls
          preload="none"
          src={url}
          aria-label={`Play recording ${index + 1}`}
          className="h-8 w-40 max-w-full"
        />
      ) : null}
      <ConfirmAction
        name={`recording ${index + 1}`}
        accessibleName={`Remove recording ${index + 1}`}
        triggerLabel="Remove"
        disabled={disabled}
        consequences={<p>This removes only this recording from your voice draft.</p>}
        onConfirm={() => {
          onRemove();
          return Promise.resolve();
        }}
        returnFocusTo="chat-message"
      />
    </li>
  );
}
/** Shared owner/device experience; credentials and owner setup remain in the composition root. */
export function ChatSurface({
  client,
  storageKey,
  onAuthenticationError,
  owner = false,
  headerActions,
  ownerSummary,
  onSetupVoice,
  sessionRefreshKey,
  deviceId,
}: ChatSurfaceProps) {
  const authRef = useRef(onAuthenticationError);
  authRef.current = onAuthenticationError;
  const controller = useMemo(
    () => new ChatController(client, storageKey, () => authRef.current?.()),
    [client, storageKey],
  );
  const followingRef = useRef(true);
  const forceFollowRef = useRef(false);
  const subscribe = useMemo(
    () => (listener: () => void) =>
      controller.subscribe(() => {
        // The DOM still contains the previous list at this point, before React grows it.
        followingRef.current = forceFollowRef.current || nearBottom();
        listener();
      }),
    [controller],
  );
  const state = useSyncExternalStore(subscribe, controller.getSnapshot);
  const chatErrors = useMemo(
    () =>
      createChatNoticeEpisode(
        controller.getSnapshot,
        controller.subscribe,
        (current) => Boolean(current.error),
        (current) =>
          !current.error &&
          !current.loading &&
          !current.checking &&
          !current.sending &&
          !current.pending &&
          !current.retryBlocked,
      ),
    [controller],
  );
  const chatErrorOccurrence = useSyncExternalStore(chatErrors.subscribe, chatErrors.getSnapshot);
  const refreshChat = () => {
    const current = controller.getSnapshot();
    return current.online && !current.authenticationFailed
      ? chatErrors.run(() => controller.refresh())
      : controller.refresh();
  };
  const recorder = useMemo(() => {
    const key = `${storageKey}/${state.conversationId ?? 'new'}`;
    if (state.conversationId && state.sending) moveConversationRecorder(`${storageKey}/new`, key);
    return getConversationRecorder(key, state.session?.limits.maxAudioBytes ?? 10 * 1024 * 1024);
  }, [storageKey, state.conversationId, state.sending, state.session?.limits.maxAudioBytes]);
  const recording = useSyncExternalStore(recorder.subscribe, recorder.getSnapshot);
  // Recorder identity is the actual per-conversation domain owner, not a snapshot or audio blob.
  const [recorderEpisodes] = useState(() => new WeakMap<typeof recorder, ChatNoticeEpisode>());
  const recordingErrors = useMemo(() => {
    let episode = recorderEpisodes.get(recorder);
    if (!episode) {
      episode = createChatNoticeEpisode(
        recorder.getSnapshot,
        recorder.subscribe,
        (current) => Boolean(current.error),
        (current) => !current.error && !['requesting', 'finalizing'].includes(current.status),
      );
      recorderEpisodes.set(recorder, episode);
    }
    return episode;
  }, [recorder, recorderEpisodes]);
  const recordingErrorOccurrence = useSyncExternalStore(
    recordingErrors.subscribe,
    recordingErrors.getSnapshot,
  );
  const uploadController = useMemo(
    () => new AudioDraftUpload(client, `${storageKey}.voice-upload`),
    [client, storageKey],
  );
  const uploadState = useSyncExternalStore(
    uploadController.subscribe,
    uploadController.getSnapshot,
  );
  const uploadErrors = useMemo(() => {
    let uploadId: string | undefined;
    let outcome: string | undefined;
    return createChatNoticeEpisode(
      uploadController.getSnapshot,
      uploadController.subscribe,
      (current) => Boolean(current.error && current.error !== 'Checking what happened…'),
      (current) => current.phase === 'idle' || current.phase === 'ready',
      (current) => {
        if (uploadId !== current.saved?.uploadId) outcome = undefined;
        uploadId = current.saved?.uploadId;
        // Checking temporarily clears error prose; only an observed outcome changes identity.
        if (current.error && current.error !== 'Checking what happened…') outcome = current.phase;
        return `${uploadId ?? 'none'}/${outcome ?? 'pending'}`;
      },
    );
  }, [uploadController]);
  const uploadErrorOccurrence = useSyncExternalStore(
    uploadErrors.subscribe,
    uploadErrors.getSnapshot,
  );
  useEffect(() => {
    if (uploadController.getSnapshot().saved)
      void uploadController.check(recorder.getSnapshot().segments.length > 0);
  }, [uploadController, recorder]);
  const [audioError, setAudioError] = useState<{
    message: string;
    occurrence: NoticeOccurrence;
  }>();
  const showAudioError = (message: string, occurrence = createNoticeOccurrence()) =>
    setAudioError({ message, occurrence });
  const [uploading, setUploading] = useState(false);
  const [preparing, setPreparing] = useState(false);
  const [newReply, setNewReply] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [clock, setClock] = useState(() => Date.now());
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLFormElement>(null);
  const audioProblemRef = useRef<HTMLDivElement>(null);
  const dictationProblemRef = useRef<HTMLDivElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const sendElementRef = useRef<HTMLButtonElement | null>(null);
  const sendHadFocusRef = useRef(false);
  // React detaches this ref while Send is still in the document, so a Send removed with its
  // content can report whether it held focus and hand that focus on (see the effect below).
  const sendRef = useCallback((element: HTMLButtonElement | null) => {
    sendHadFocusRef.current = !element && sendElementRef.current === document.activeElement;
    sendElementRef.current = element;
  }, []);
  const capturingRef = useRef(false);
  const restoredRef = useRef(false);
  const lastReplyRef = useRef<string | undefined>(undefined);
  const busyRef = useRef(false);
  const submittedRef = useRef<{ recorder: typeof recorder; requestId?: string } | undefined>(
    undefined,
  );
  // The Settings choice decides only what the microphone starts (lib/composition-mode.ts).
  const [compositionMode] = useCompositionMode();
  const dictating = compositionMode === 'dictation';
  const dictation = useDictation({
    client,
    storageKey,
    maxAudioBytes: state.session?.limits.maxAudioBytes ?? 10 * 1024 * 1024,
    // Another conversation, chat or credential state ends an attempt and drops a later result.
    context: `${storageKey}/${state.conversationId ?? 'new'}/${state.authenticationFailed ? 'locked' : 'open'}`,
    insert: (transcription) => {
      const current = controller.getSnapshot();
      const words = transcription.text.trim();
      if (!words) return 'No speech was recognized. Nothing was added to your message.';
      const next =
        !current.draft || /\s$/.test(current.draft)
          ? `${current.draft}${words}`
          : `${current.draft} ${words}`;
      // Refuse rather than cut words off: the draft must stay within what Chat accepts and saves.
      const limit = Math.min(current.session?.limits.maxTextCharacters ?? 16_000, 16_000);
      if (next.length > limit)
        return `The dictated text would make your message longer than ${limit} characters. Nothing was added to it.`;
      // Editable text only. Nothing is sent: only the user's own Send admits it as a text turn.
      controller.setDraft(next);
      setAnnouncement(
        `Dictated text added to your message. ${
          transcription.route === 'local'
            ? 'Transcribed on this gateway.'
            : `Transcribed by ${transcription.cloudProvider}.`
        }`,
      );
      return undefined;
    },
    // The controller's own session read decides whether access was lost; dictation never does.
    onAccessRefused: () => void controller.refresh(),
    onInterrupted: () => setAnnouncement('Dictation stopped. Nothing was added to your message.'),
  });
  const dictationActive = dictation.phase !== 'idle';
  const dictationRef = useRef(dictation);
  dictationRef.current = dictation;
  // This captures actual domain owners and the credential-bound client, never credential text.
  const captureContext = useMemo(
    () => ({
      identity: randomRequestId(),
      client,
      storageKey,
      deviceId,
      controller,
      recorder,
      uploadController,
      conversationId: state.conversationId,
    }),
    [client, storageKey, deviceId, controller, recorder, uploadController, state.conversationId],
  );
  const currentContextRef = useRef(captureContext);
  currentContextRef.current = captureContext;
  const handsFreeReadyRef = useRef<(pcm: ArrayBuffer, identity: string) => Promise<boolean>>(() =>
    Promise.resolve(false),
  );
  const handsFreeWaitersRef = useRef(new Set<() => void>());
  const handsFreeStopGenerationRef = useRef(0);
  const [handsFreeWaitingReply, setHandsFreeWaitingReply] = useState(false);
  useEffect(() => {
    for (const check of handsFreeWaitersRef.current) check();
  }, [captureContext]);
  const handsFreeMountedRef = useRef(true);
  useEffect(() => {
    handsFreeMountedRef.current = true;
    const waiters = handsFreeWaitersRef.current;
    return () => {
      handsFreeMountedRef.current = false;
      for (const check of waiters) check();
    };
  }, []);
  const revealTail = useCallback(
    () => endRef.current?.scrollIntoView({ behavior: 'instant', block: 'end' }),
    [],
  );
  const revealConversationTail = useCallback(() => {
    // Observer/viewport callbacks outlive the render that installed them.
    const current = controller.getSnapshot();
    if (current.turns.length > 0 || current.pending) revealTail();
  }, [controller, revealTail]);
  useEffect(() => {
    controller.start();
    return controller.stop;
  }, [controller]);
  useEffect(() => {
    if (sessionRefreshKey !== undefined) void chatErrors.run(() => controller.refresh());
  }, [controller, sessionRefreshKey, chatErrors]);
  useEffect(
    () => () => {
      void recorder.stop().catch(() => undefined);
    },
    [recorder],
  );
  useEffect(() => {
    const hidden = () => {
      if (document.hidden) void recorder.stop().catch(() => undefined);
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, [recorder]);
  useEffect(() => {
    const scroll = () => {
      followingRef.current = nearBottom();
      if (followingRef.current) setNewReply(false);
    };
    const resize = () => {
      if (followingRef.current) revealConversationTail();
    };
    window.addEventListener('scroll', scroll, { passive: true });
    window.visualViewport?.addEventListener('resize', resize);
    const element = composerRef.current;
    const measure = () => {
      if (element && endRef.current)
        endRef.current.style.scrollMarginBottom = `${element.getBoundingClientRect().height + 16}px`;
      if (followingRef.current) revealConversationTail();
    };
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    if (element) observer?.observe(element);
    measure();
    return () => {
      window.removeEventListener('scroll', scroll);
      window.visualViewport?.removeEventListener('resize', resize);
      observer?.disconnect();
    };
  }, [revealConversationTail]);
  useLayoutEffect(() => {
    if (state.loading) return;
    const latest = state.turns
      .filter((turn) => turn.response && !turn.error && turn.runStatus === 'succeeded')
      .at(-1);
    if (!restoredRef.current || forceFollowRef.current || followingRef.current) {
      revealConversationTail();
      setNewReply(false);
    } else if (latest && latest.id !== lastReplyRef.current) setNewReply(true);
    if (restoredRef.current && latest && latest.id !== lastReplyRef.current)
      setAnnouncement(`Reply: ${latest.response!.reply.slice(0, 300)}`);
    lastReplyRef.current = latest?.id;
    restoredRef.current = true;
    forceFollowRef.current = false;
  }, [state.turns, state.loading, state.pending, revealConversationTail]);
  useEffect(() => {
    const element = textareaRef.current;
    if (element) {
      element.style.height = 'auto';
      element.style.height = `${element.scrollHeight}px`;
    }
  }, [state.draft, recording.status, dictation.phase]);
  const activeTurn = state.turns.find(
    (turn) => isActiveTurn(turn) && !state.retiredRequestIds.includes(turn.requestId),
  );
  useEffect(() => {
    if (!activeTurn && recording.status !== 'recording') return;
    const timer = setInterval(() => setClock(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [activeTurn, recording.status]);
  useEffect(() => {
    const frozen = submittedRef.current;
    const audioId = uploadController.getSnapshot().saved?.audio?.id;
    if (
      audioId &&
      state.turns.some((turn) => turn.input.kind === 'audio' && turn.input.audioId === audioId)
    ) {
      recorder.discard();
      uploadController.clear();
    }
    if (!frozen) return;
    const admitted = state.turns.find((turn) => turn.requestId === frozen.requestId);
    if (admitted) {
      frozen.recorder.discard();
      uploadController.clear();
      submittedRef.current = undefined;
      textareaRef.current?.focus();
    } else if (frozen.requestId && !state.pending && !state.sending) {
      frozen.recorder.thaw();
      submittedRef.current = undefined;
    }
  }, [state.turns, state.pending, state.sending, uploadController, recorder]);
  const resetConversationAnnouncement = () => {
    setAnnouncement('');
    setNewReply(false);
    restoredRef.current = false;
    lastReplyRef.current = undefined;
  };
  const newConversation = () => {
    const current = controller.getSnapshot();
    if (current.pending || current.sending || current.retryBlocked) return;
    handsFree.pause();
    resetConversationAnnouncement();
    void controller.newConversation();
  };
  const selectConversation = (conversationId: string) => {
    const current = controller.getSnapshot();
    if (current.pending || current.sending || current.retryBlocked) return;
    handsFree.pause();
    resetConversationAnnouncement();
    void chatErrors.run(() => controller.selectConversation(conversationId));
  };
  const captureBusy = ['requesting', 'recording', 'finalizing'].includes(recording.status);
  const uploadUncertain = ['checking', 'uncertain'].includes(uploadState.phase);
  const unresolved =
    Boolean(state.pending) || preparing || uploading || state.sending || uploadUncertain;
  const submissionUncertain = Boolean(state.pending && !state.sending) || uploadUncertain;
  const submissionStatus = submissionUncertain
    ? 'Checking what happened…'
    : preparing || uploading || state.sending
      ? 'Sending…'
      : undefined;
  const hasVoice =
    recording.segments.length > 0 || captureBusy || Boolean(uploadState.saved?.audio);
  const blocked = state.authenticationFailed
    ? owner
      ? 'Enter an API key to use Chat.'
      : 'This device needs to pair with the gateway again.'
    : !state.online
      ? 'You’re offline. Reconnect to send.'
      : submissionStatus
        ? submissionStatus
        : activeTurn
          ? 'Waiting for the current reply. Cancel it to send something else.'
          : !(hasVoice ? state.session?.readiness.audio.ready : state.session?.readiness.text.ready)
            ? ((hasVoice
                ? state.session?.readiness.audio.message
                : state.session?.readiness.text.message) ??
              (state.loading ? 'Checking Gateway chat…' : 'Chat isn’t ready yet.'))
            : undefined;
  const unavailableVoice = !state.session?.readiness.audio.ready;
  const voiceOff =
    state.session?.readiness.audio.code === 'CHAT_AUDIO_UNAVAILABLE' ||
    /normaliz|voice.*set up/i.test(state.session?.readiness.audio.message ?? '');
  const audioReason = unavailableVoice
    ? voiceOff
      ? owner
        ? 'Voice isn’t set up yet.'
        : 'Voice messages are off for this device. The gateway owner can set them up.'
      : (state.session?.readiness.audio.message ?? 'Checking voice availability…')
    : undefined;
  /**
   * Dictation uses the guided voice route (ADR-0094). A chat loop with a custom voice step has no
   * off-turn equivalent, so dictation is refused there with a reason, never replaced by recording.
   */
  const guidedVoice = state.session?.voice;
  const dictationReason =
    unavailableVoice || !state.session
      ? undefined
      : !guidedVoice
        ? owner
          ? 'Dictation uses Chat’s guided voice setup, and this chat loop has a custom voice step. Choose Voice message in Settings to send recordings instead.'
          : 'Dictation isn’t available for this device’s chat loop. Choose Voice message in Settings to send recordings instead.'
        : guidedVoice.ready
          ? undefined
          : (guidedVoice.message ?? 'Dictation is available once voice is ready.');
  const dictationBlocked =
    dictationReason ??
    (!state.session || state.session.readiness.text.ready
      ? undefined
      : (state.session.readiness.text.message ?? 'Chat isn’t ready yet.'));
  /**
   * Send exists only for sendable content: text beyond whitespace, or voice (kept clips, a capture
   * in progress or an uploaded recording). With nothing to send there is no Send at all, never an
   * unexplained disabled one (#680, #629). Sendable content that cannot go yet keeps a present,
   * aria-disabled Send described by its reason (sendReason).
   */
  const sendable = hasVoice || state.draft.trim().length > 0;
  const canSend =
    !blocked &&
    !dictationActive &&
    uploadState.phase !== 'retired' &&
    recording.status !== 'requesting' &&
    !preparing &&
    sendable;
  const handsFreeEligible = (identity: string) => {
    const context = currentContextRef.current;
    if (
      owner ||
      !deviceId ||
      identity !== context.identity ||
      context !== captureContext ||
      busyRef.current ||
      getChatUpdateLocked()
    )
      return false;
    const current = context.controller.getSnapshot();
    const voice = context.recorder.getSnapshot();
    const upload = context.uploadController.getSnapshot();
    const dictationRecording = getConversationRecorder(
      `${storageKey}/dictation`,
      current.session?.limits.maxAudioBytes ?? 10 * 1024 * 1024,
    ).getSnapshot();
    return (
      current.conversationId === context.conversationId &&
      current.online &&
      !current.authenticationFailed &&
      !current.loading &&
      !current.checking &&
      !current.sending &&
      !current.pending &&
      !current.retryBlocked &&
      Boolean(current.session?.readiness.audio.ready) &&
      !current.draft.trim() &&
      !current.turns.some(
        (turn) => isActiveTurn(turn) && !current.retiredRequestIds.includes(turn.requestId),
      ) &&
      !voice.dirty &&
      voice.status === 'idle' &&
      !upload.saved &&
      upload.phase === 'idle' &&
      dictationRef.current.phase === 'idle' &&
      !dictationRecording.dirty
    );
  };
  const spokenReplies = useSpokenReplies({
    client,
    deviceId: owner ? undefined : deviceId,
    onProblem: showAudioError,
  });
  /** A voice message sent by hand whose reply is still to be spoken. Typed messages never are. */
  const speakRequestRef = useRef<string | undefined>(undefined);
  const { speak } = spokenReplies;
  const speakRequested = useCallback(
    (turns: ChatTurn[]) => {
      const turn = turns.find((item) => item.requestId === speakRequestRef.current);
      if (!turn || isActiveTurn(turn)) return;
      speakRequestRef.current = undefined;
      if (repliedTurn(turn)) void speak(turn.id);
    },
    [speak],
  );
  useEffect(() => speakRequested(state.turns), [state.turns, speakRequested]);
  const handsFree = useHandsFree({
    deviceId: owner ? undefined : deviceId,
    storageKey,
    identity: captureContext.identity,
    eligible: handsFreeEligible(captureContext.identity),
    isEligible: handsFreeEligible,
    onReady: (pcm, identity) => handsFreeReadyRef.current(pcm, identity),
    onStop: () => {
      handsFreeStopGenerationRef.current++;
      // Mute, a manual recording and another conversation also end speech.
      speakRequestRef.current = undefined;
      spokenReplies.stop();
      for (const check of handsFreeWaitersRef.current) check();
    },
  });
  const send = async (
    expected?: typeof captureContext,
  ): Promise<boolean | Pick<ChatTurn, 'requestId' | 'conversationId'>> => {
    // Asynchronous capture callbacks must never use a previous render's hasVoice/canSend.
    const current = controller.getSnapshot();
    const voice = recorder.getSnapshot();
    const uploadAtStart = uploadController.getSnapshot();
    const voiceBusy = ['requesting', 'recording', 'finalizing'].includes(voice.status);
    const withVoice = voice.segments.length > 0 || voiceBusy || Boolean(uploadAtStart.saved?.audio);
    const fixed = currentContextRef.current;
    if (
      busyRef.current ||
      fixed.controller !== controller ||
      fixed.recorder !== recorder ||
      (expected && (fixed !== expected || current.conversationId !== expected.conversationId)) ||
      !current.online ||
      current.authenticationFailed ||
      current.loading ||
      current.checking ||
      current.pending ||
      current.sending ||
      current.retryBlocked ||
      current.turns.some(
        (turn) => isActiveTurn(turn) && !current.retiredRequestIds.includes(turn.requestId),
      ) ||
      dictationRef.current.phase !== 'idle' ||
      voice.status === 'requesting' ||
      ['uploading', 'checking', 'uncertain', 'retired'].includes(uploadAtStart.phase) ||
      !(withVoice
        ? current.session?.readiness.audio.ready
        : current.session?.readiness.text.ready) ||
      !(withVoice || current.draft.trim())
    )
      return false;
    if (getChatUpdateLocked()) {
      showAudioError('The app is updating. Try sending again in a moment.');
      return false;
    }
    // Manual text/voice Send takes local microphone ownership before finalizing its own draft.
    if (!expected) handsFree.pause();
    const captionAtSend = current.draft;
    const stopGeneration = handsFreeStopGenerationRef.current;
    const stillOwned = () => {
      const latest = controller.getSnapshot();
      return (
        currentContextRef.current === fixed &&
        latest.conversationId === fixed.conversationId &&
        latest.online &&
        !latest.authenticationFailed &&
        !latest.retryBlocked &&
        !latest.pending &&
        !latest.sending &&
        Boolean(latest.session?.readiness.audio.ready) &&
        !getChatUpdateLocked() &&
        !latest.turns.some(
          (turn) => isActiveTurn(turn) && !latest.retiredRequestIds.includes(turn.requestId),
        ) &&
        (!expected ||
          (latest.draft === captionAtSend && handsFreeStopGenerationRef.current === stopGeneration))
      );
    };
    setPreparing(true);
    setChatSubmissionUnresolved(storageKey, true);
    busyRef.current = true;
    forceFollowRef.current = true;
    followingRef.current = true;
    setAudioError(undefined);
    dictation.clearError();
    let finalizingRecording = false;
    try {
      if (withVoice) {
        let upload = uploadAtStart.saved?.audio;
        if (!upload) {
          finalizingRecording = true;
          const frozen = await recordingErrors.run(() => recorder.freeze());
          finalizingRecording = false;
          if (!frozen) return false;
          if (!stillOwned()) {
            recorder.thaw();
            return false;
          }
          setUploading(true);
          upload = await uploadErrors.run(() =>
            uploadController.upload(frozen.blob, captionAtSend),
          );
        }
        if (!upload || !stillOwned()) {
          recorder.thaw();
          return false;
        }
        submittedRef.current = { recorder };
        const uploadedAudioId = upload.id;
        await chatErrors.run(() =>
          controller.send(
            {
              kind: 'audio',
              audioId: uploadedAudioId,
              ...(captionAtSend.trim() ? { caption: captionAtSend } : {}),
            },
            {
              ...(uploadController.getSnapshot().saved?.pending
                ? { prepared: uploadController.getSnapshot().saved!.pending! }
                : {}),
              onPrepared: uploadController.prepareRequest,
            },
          ),
        );
        const snapshot = controller.getSnapshot();
        const pendingId = snapshot.pending?.request.requestId;
        const admitted = snapshot.turns.find(
          (turn) => turn.input.kind === 'audio' && turn.input.audioId === uploadedAudioId,
        );
        if (admitted) {
          // The send may itself assign a new conversation. Retire its captured recorder, not a
          // newly selected owner's content, and never treat that assignment as cancellation.
          recorder.discard();
          uploadController.clear();
          submittedRef.current = undefined;
          textareaRef.current?.focus();
          revealTail();
          if (!expected) {
            speakRequestRef.current = admitted.requestId;
            // Its reply may already be here.
            speakRequested(snapshot.turns);
          }
          return expected
            ? { requestId: admitted.requestId, conversationId: admitted.conversationId }
            : true;
        } else if (pendingId) {
          submittedRef.current = { recorder, requestId: pendingId };
          // Polling may still find this request; its reply is then spoken like any other.
          if (!expected) speakRequestRef.current = pendingId;
        } else {
          recorder.thaw();
          submittedRef.current = undefined;
        }
        return false;
      }
      await chatErrors.run(() => controller.send({ kind: 'text', text: captionAtSend }));
      textareaRef.current?.focus();
      revealTail();
      return true;
    } catch (error) {
      // No replay after ambiguous upload acknowledgement: recover its existing identity by GET.
      if (error instanceof ChatApiError && error.status === 410)
        await controller.unavailable(error);
      recorder.thaw();
      showAudioError(
        error instanceof Error
          ? error.message
          : 'Couldn’t send this recording. Your draft is kept.',
        finalizingRecording && recorder.getSnapshot().error
          ? recordingErrors.getSnapshot()
          : undefined,
      );
      return false;
    } finally {
      busyRef.current = false;
      setPreparing(false);
      setUploading(false);
      setChatSubmissionUnresolved(storageKey, false);
    }
  };
  handsFreeReadyRef.current = async (pcm, identity) => {
    // Validate immediately before synchronous import, which marks the draft dirty for updates.
    const expected = currentContextRef.current;
    if (identity !== expected.identity || !handsFreeEligible(identity)) return false;
    const stopGeneration = handsFreeStopGenerationRef.current;
    try {
      expected.recorder.importPcm(pcm);
    } catch (error) {
      recordingFailed(error);
      return false;
    } finally {
      new Uint8Array(pcm).fill(0);
    }
    const admitted = await send(expected);
    if (!admitted || typeof admitted === 'boolean') return false;
    // Admission alone is insufficient to arm another request. Wait through the existing
    // controller's read-only polling for this exact turn's successful reply, never replay it.
    setHandsFreeWaitingReply(true);
    const replied = await new Promise<ChatTurn | undefined>((resolve) => {
      let unsubscribe = () => {};
      const finish = (reply?: ChatTurn) => {
        unsubscribe();
        handsFreeWaitersRef.current.delete(check);
        resolve(reply);
      };
      const check = () => {
        const context = currentContextRef.current;
        const current = expected.controller.getSnapshot();
        if (
          !handsFreeMountedRef.current ||
          handsFreeStopGenerationRef.current !== stopGeneration ||
          context.client !== expected.client ||
          context.controller !== expected.controller ||
          context.storageKey !== expected.storageKey ||
          context.deviceId !== expected.deviceId ||
          current.authenticationFailed ||
          current.retiredRequestIds.includes(admitted.requestId) ||
          current.conversationId !== admitted.conversationId
        ) {
          finish();
          return;
        }
        const result = current.turns.find((turn) => turn.requestId === admitted.requestId);
        if (result && !isActiveTurn(result)) finish(repliedTurn(result) ? result : undefined);
      };
      handsFreeWaitersRef.current.add(check);
      unsubscribe = expected.controller.subscribe(check);
      check();
    }).finally(() => setHandsFreeWaitingReply(false));
    if (!replied) return false;
    // Listening starts again only after the reply was heard. A reply that could not be spoken is
    // still a reply, so only a stop meanwhile keeps the microphone off.
    await speak(replied.id);
    return handsFreeStopGenerationRef.current === stopGeneration;
  };
  const invalidateUploadedDraft = () => {
    const audio = uploadController.getSnapshot().saved?.audio;
    if (audio) void client.discardAudio(audio.id).catch(() => undefined);
    uploadController.clear();
  };
  const serverOnlyVoice = Boolean(uploadState.saved?.audio) && !recording.segments.length;
  const serverOnlyReason =
    uploadState.phase === 'retired'
      ? 'Discard the expired upload before recording again.'
      : 'Send or discard the uploaded recording before recording more.';
  // Only Goblin has the microphone picker and setup check; owner Chat records from the system
  // default (#672). Voice messages and dictation both start the microphone on this one surface.
  const recordingSurface: RecordingSurface = owner ? 'owner' : 'goblin';
  const toggleRecording = async () => {
    handsFree.pause();
    if (captureBusy) {
      setAudioError(undefined);
      await recordingErrors.run(() => recorder.stop());
      textareaRef.current?.focus();
      return;
    }
    if (getChatUpdateLocked()) {
      showAudioError('The app is updating. Try recording again in a moment.');
      return;
    }
    if (activeTurn || unresolved || dictationActive) return;
    if (uploadController.getSnapshot().saved?.audio && !recorder.getSnapshot().segments.length) {
      setAnnouncement(serverOnlyReason);
      return;
    }
    if (unavailableVoice) {
      if (owner && voiceOff && onSetupVoice) onSetupVoice();
      else setAnnouncement(audioReason ?? 'Voice is unavailable.');
      return;
    }
    setAudioError(undefined);
    dictation.clearError();
    invalidateUploadedDraft();
    recorder.thaw();
    await recordingErrors.run(() => recorder.start(recordingSurface));
    textareaRef.current?.focus();
  };
  const recordingFailed = (error: unknown) =>
    showAudioError(
      error instanceof Error ? error.message : 'Recording failed. Your draft is kept.',
    );
  /** Dictation's microphone: recording's guards, plus its own guided-voice and readiness reason. */
  const startDictation = async () => {
    handsFree.pause();
    if (captureBusy || dictationActive || activeTurn || unresolved) return;
    if (unavailableVoice) {
      if (owner && voiceOff && onSetupVoice) onSetupVoice();
      else setAnnouncement(audioReason ?? 'Voice is unavailable.');
      return;
    }
    if (dictationBlocked) {
      setAnnouncement(dictationBlocked);
      return;
    }
    setAudioError(undefined);
    await dictation.start(recordingSurface);
  };
  // The choice in force as the microphone starts decides what it does; nothing falls back.
  const startMicrophone = () =>
    void (currentCompositionMode() === 'dictation' ? startDictation() : toggleRecording()).catch(
      recordingFailed,
    );
  // Recording replaces the microphone and the message box with its own controls. Focus left on a
  // control that this swap removed moves to the control that replaced it: Done while recording,
  // the message box after it. Focus anywhere else (Send, an error action) stays where it is.
  const composerSwapped = captureBusy || dictationActive;
  useEffect(() => {
    if (capturingRef.current === composerSwapped) return;
    capturingRef.current = composerSwapped;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    if (composerSwapped) doneRef.current?.focus();
    else {
      const element = textareaRef.current;
      if (element) {
        element.focus();
        // Dictated words end the message: typing continues after them.
        element.setSelectionRange(element.value.length, element.value.length);
      }
    }
  }, [composerSwapped]);
  // A Send that held focus and leaves with its content (a successful send, or a draft emptied)
  // hands focus to the message box, never to the page. Focus anywhere else stays where it is.
  useLayoutEffect(() => {
    if (sendable || !sendHadFocusRef.current) return;
    sendHadFocusRef.current = false;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const element = textareaRef.current;
    if (element) {
      element.focus();
      element.setSelectionRange(element.value.length, element.value.length);
    } else doneRef.current?.focus();
  }, [sendable]);
  // Escape in the composer finishes the recording, as Done does. Escape inside the × discard
  // confirmation only closes that confirmation: it never finishes or discards the recording.
  const dictationRecording = dictation.phase === 'recording';
  const finishDictation = dictation.finish;
  useEffect(() => {
    if (!captureBusy && !dictationRecording) return;
    const finish = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      const target = event.target;
      if (!(target instanceof Element) || !composerRef.current?.contains(target)) return;
      if (target.closest('dialog')) return;
      event.preventDefault();
      if (!captureBusy) {
        // Escape is Done for dictation too: it transcribes into the message box, never sends.
        void finishDictation();
        return;
      }
      setAudioError(undefined);
      void recorder.stop().catch(() => undefined);
    };
    document.addEventListener('keydown', finish);
    return () => document.removeEventListener('keydown', finish);
  }, [captureBusy, recorder, dictationRecording, finishDictation]);
  // The recorder's level is a linear peak; its square root lets ordinary speech move the bars a
  // little, with no new timer, stream or audio node.
  const voiceLevel = Math.round(Math.sqrt(recording.level) * 100) / 100;
  // recorder.cancel is the whole-draft discard, so the confirmation says everything it removes.
  const discardRecordingConsequence = recording.segments.length
    ? `This stops recording and removes every recording in this draft, including ${
        recording.segments.length === 1
          ? 'the one you made earlier'
          : `the ${recording.segments.length} you made earlier`
      }. It does not submit a message.`
    : 'This stops recording and keeps nothing from it. It does not submit a message.';
  useEffect(() => {
    if (recording.error && recording.errorRecovery !== 'retry' && !audioError && !uploadState.error)
      return;
    if (audioError || recording.error || uploadState.error) {
      const element = audioProblemRef.current;
      const active = document.activeElement;
      // An asynchronous result must not take deliberate focus outside the composer (or a modal).
      if (active && active !== document.body && !composerRef.current?.contains(active)) return;
      if (active?.closest('dialog[open]')) return;
      (element?.querySelector<HTMLElement>(':scope > button:not([disabled])') ?? element)?.focus();
    }
  }, [audioError, recording.error, recording.errorRecovery, uploadState.error]);
  // A dictation problem takes focus as a recording problem does, never from outside the composer.
  useEffect(() => {
    if (!dictation.error) return;
    const active = document.activeElement;
    if (active && active !== document.body && !composerRef.current?.contains(active)) return;
    if (active?.closest('dialog[open]')) return;
    dictationProblemRef.current?.focus();
  }, [dictation.error]);
  const uploadFailure =
    uploadState.error === 'Checking what happened…' ? undefined : uploadState.error;
  const audioRecovery =
    uploadState.phase === 'retired' && recording.segments.length
      ? 'The expired upload cannot be sent. Confirm Use kept recording before sending it as a new message.'
      : uploadUncertain
        ? 'Keep this recording while you check its upload status before deciding what to do next.'
        : recording.errorRecovery === 'other-draft'
          ? 'Send or discard a voice draft in another conversation before recording here.'
          : recording.errorRecovery === 'wait'
            ? 'Wait for the current recording or voice processing to finish before recording again.'
            : recording.errorRecovery === 'send-or-remove'
              ? 'Send the kept recordings, or remove a recording using the voice draft controls.'
              : recording.errorRecovery === 'unsupported'
                ? 'Text messages remain available. Voice needs a supported browser and a secure connection.'
                : 'Your typed message and any kept recordings remain available in the composer.';
  const busyState = recording.status === 'finalizing' ? 'Finalizing recording…' : undefined;
  const audioNoticeClosed = () => {
    const active = document.activeElement;
    if (!active?.closest('[data-notice]') || !composerRef.current?.contains(active)) return;
    const recovery = audioProblemRef.current;
    (recovery?.querySelector<HTMLElement>(':scope > button:not([disabled])') ?? recovery)?.focus();
  };
  const dictationNoticeClosed = () => {
    const active = document.activeElement;
    if (!active?.closest('[data-notice]') || !composerRef.current?.contains(active)) return;
    dictationProblemRef.current?.focus();
  };
  // The voice message's level indicator, fed by the dictation recorder.
  const dictationLevel = Math.round(Math.sqrt(dictation.recording.level) * 100) / 100;
  const dictationStatus =
    dictation.phase === 'transcribing'
      ? 'Transcribing your dictation…'
      : dictation.phase === 'finishing' || dictation.recording.status === 'finalizing'
        ? 'Finishing your dictation…'
        : dictation.recording.status === 'requesting'
          ? 'Opening microphone…'
          : dictation.recording.status === 'recording'
            ? `Dictating ${duration(dictation.recording.totalDurationMs)} / 2:00`
            : `Dictation paused at ${duration(dictation.recording.totalDurationMs)}. Press Done to transcribe it, or discard it.`;
  const voiceRecoveryShown = Boolean(audioError || recording.error || uploadFailure);
  // A present but unavailable Send is described by the reason shown beside it.
  const sendReason = blocked
    ? 'chat-send-reason'
    : dictationActive
      ? 'chat-dictation-status'
      : recording.status === 'requesting'
        ? 'chat-recording-status'
        : uploadState.phase !== 'retired'
          ? undefined
          : recording.segments.length
            ? voiceRecoveryShown
              ? 'chat-voice-recovery-reason'
              : undefined
            : uploadState.saved
              ? 'chat-voice-upload-state'
              : undefined;
  const pendingText = state.pending ? caption(state.pending.request.input) : undefined;
  return (
    <ChatSurfaceFrame
      owner={owner}
      conversations={state.conversations}
      selectedConversationId={state.conversationId}
      showNewChat={state.turns.length > 0}
      newChatDisabled={
        Boolean(activeTurn) || unresolved || Boolean(uploadState.saved) || state.retryBlocked
      }
      selectionDisabled={unresolved || Boolean(uploadState.saved) || state.retryBlocked}
      onNewChat={newConversation}
      onSelectConversation={selectConversation}
    >
      {owner ? (
        <PageHeader
          title="Chat"
          titleId="chat-heading"
          actions={
            <>
              {headerActions}
              {state.turns.length || state.conversationId ? (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  disabled={Boolean(activeTurn) || unresolved || Boolean(uploadState.saved)}
                  onClick={newConversation}
                >
                  New chat
                </Button>
              ) : null}
            </>
          }
        />
      ) : headerActions ? (
        <div className="flex justify-end gap-2">{headerActions}</div>
      ) : null}
      {owner ? (
        <p className="mt-2 text-sm text-muted">
          {state.session?.systemLoopId ? (
            <>
              Answered by{' '}
              <a href={`/app/loops/${encodeURIComponent(state.session.systemLoopId)}/edit`}>
                Gateway chat
              </a>{' '}
              ·{' '}
              {ownerSummary ? (
                ownerSummary(state.session.systemLoopId)
              ) : (
                <a href={`/app/loops/${encodeURIComponent(state.session.systemLoopId)}/edit`}>
                  View model and workflow
                </a>
              )}
            </>
          ) : (
            'Checking Gateway chat…'
          )}
        </p>
      ) : null}
      {/* Owner Chat retains its full-width selector below the header (#677). */}
      {owner ? (
        <div className="mt-4 flex flex-wrap items-end gap-2">
          {state.conversations.length > 1 ||
          (state.conversations.length > 0 && !state.conversationId) ? (
            <FieldGroup className="grow basis-40">
              <Label htmlFor="chat-conversation" className="sr-only">
                Conversation
              </Label>
              <Select
                id="chat-conversation"
                value={state.conversationId ?? ''}
                disabled={unresolved || Boolean(uploadState.saved)}
                onChange={(event) => {
                  selectConversation(event.target.value);
                }}
              >
                {!state.conversationId ? <option value="">New chat</option> : null}
                {state.conversations.map((conversation) => (
                  <option key={conversation.id} value={conversation.id}>
                    {conversation.title ?? 'Conversation'} ·{' '}
                    {new Date(conversation.createdAt).toLocaleDateString()}
                  </option>
                ))}
              </Select>
            </FieldGroup>
          ) : null}
        </div>
      ) : null}
      {!state.session && !state.loading ? (
        <p className="my-auto py-16 text-center text-sm text-muted">
          Your conversation loads when {owner ? 'GraphGoblin' : 'Goblin'} can reach the gateway.
        </p>
      ) : state.turns.length ? (
        <ol aria-label="Conversation" className="my-6 grid flex-1 content-start gap-5">
          {state.turns.map((turn) => (
            <Turn
              key={turn.id}
              turn={turn}
              owner={owner}
              retired={state.retiredRequestIds.includes(turn.requestId)}
            />
          ))}
        </ol>
      ) : (
        <div className="my-auto grid justify-items-center gap-3 py-16 text-center">
          <GoblinMark className="size-12" />
          <h2 className="text-xl font-semibold text-heading">What’s the move?</h2>
          {state.session?.readiness.text.ready ? (
            <p className="max-w-80 text-sm text-muted">
              {state.session.readiness.audio.ready
                ? 'Type it or say it. The goblin doesn’t bite. Much.'
                : 'Type it and send it. The goblin doesn’t bite. Much.'}
            </p>
          ) : null}
        </div>
      )}
      {state.pending ? (
        <div className="mb-5 grid gap-3">
          <article className="ml-auto max-w-[85%] rounded-xl rounded-br-sm border border-default bg-surface-raised px-3.5 py-2.5">
            {pendingText === undefined ? null : (
              <p className="whitespace-pre-wrap wrap-anywhere">{pendingText}</p>
            )}
            {state.pending.request.input.kind === 'audio' ? (
              // Unconfirmed: no proof the gateway received or transcribed the recording.
              <p className={pendingText === undefined ? VOICE_STATUS : `mt-1 ${VOICE_STATUS}`}>
                Recording not confirmed yet.
              </p>
            ) : null}
          </article>
          <p className="text-sm text-muted">
            This message has not been confirmed. Check its status before explicitly retrying the
            same message.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={state.sending || state.checking || !state.online}
              onClick={() => void refreshChat()}
            >
              Check status
            </Button>
            {state.pendingChecked ? (
              <Button
                variant="outline"
                size="sm"
                disabled={
                  state.sending || !state.online || state.authenticationFailed || state.retryBlocked
                }
                onClick={() => void chatErrors.run(() => controller.retryPending())}
              >
                Retry same message
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
      {uploadState.phase !== 'idle' && !state.pending ? (
        <div className="mb-3 text-sm text-muted">
          {uploadState.phase === 'ready' ? (
            <p>Your recording reached the gateway. Press Send to submit this message.</p>
          ) : uploadUncertain ? (
            <p>Keep this voice draft while you check what happened to the upload.</p>
          ) : null}
          {uploadUncertain ? (
            <Button
              size="sm"
              variant="outline"
              disabled={uploadState.phase === 'checking' || !state.online}
              onClick={() =>
                void uploadErrors.run(() =>
                  uploadController.check(recorder.getSnapshot().segments.length > 0),
                )
              }
            >
              Check upload status
            </Button>
          ) : null}
        </div>
      ) : null}
      {state.recoveryNotice ? (
        // A retired request's outcome is conversation data, not optional notification prose.
        <p className="mb-5 text-sm">
          <span className="sr-only">Problem: </span>
          {state.recoveryNotice}
        </p>
      ) : null}
      {state.error ? (
        <div className="mb-3 grid gap-2">
          {chatErrorOccurrence ? (
            <Notice kind="error" title="Chat needs attention" occurrence={chatErrorOccurrence}>
              {state.error}
            </Notice>
          ) : null}
          {/* Recovery belongs to the operation and remains after its optional notice closes. */}
          {state.pending ? null : state.retryBlocked ? (
            <div className="text-sm">
              <p>Resolve the previous request before sending another message.</p>
              <Button variant="ghost" size="sm" onClick={() => void refreshChat()}>
                Check status
              </Button>
            </div>
          ) : (
            <div className="text-sm">
              <p>Your draft is kept. You can edit it and try again when Chat is ready.</p>
              <Button variant="ghost" size="sm" disabled={!canSend} onClick={() => void send()}>
                Try again
              </Button>
            </div>
          )}
        </div>
      ) : null}
      <div ref={endRef} data-chat-tail />
      <form
        ref={composerRef}
        className="sticky bottom-0 z-10 -mx-page bg-surface-app px-page pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        {newReply ? (
          <Button
            size="sm"
            variant="outline"
            className="mx-auto mb-2 flex"
            onClick={() => {
              followingRef.current = true;
              revealTail();
              const replies = document.querySelectorAll<HTMLElement>('[data-chat-reply]');
              replies.item(replies.length - 1)?.focus({ preventScroll: true });
              setNewReply(false);
            }}
          >
            <Icon name="chevron" />
            New reply
          </Button>
        ) : null}
        {activeTurn ? (
          <div
            className="mb-2 flex flex-wrap items-center gap-3 text-sm text-muted"
            aria-busy="true"
          >
            <GoblinMark className="size-5 animate-pulse" />
            <span>
              {state.cancellingTurnId === activeTurn.id
                ? 'Cancelling'
                : activeTurn.runStatus === 'paused'
                  ? 'Paused on the gateway.'
                  : activeTurn.runStatus === 'waiting'
                    ? 'Waiting on the gateway.'
                    : activeTurn.runStatus === 'queued'
                      ? 'Queued'
                      : 'Working…'}{' '}
              <span className="font-mono">
                {duration(Math.max(0, clock - Date.parse(activeTurn.createdAt)))}
              </span>
            </span>
            {owner ? (
              <a href={`/app/runs/${encodeURIComponent(activeTurn.runId)}`}>Open run</a>
            ) : null}
            <ConfirmAction
              action="cancel-request"
              name="this request"
              accessibleName="Cancel request"
              disabled={state.cancellingTurnId === activeTurn.id}
              consequences={
                <p>Stops this request if it’s still running. Anything it already did stays done.</p>
              }
              onConfirm={async () => {
                // ConfirmAction owns this failure, including after its optional prose closes.
                // The controller keeps recovery state; do not publish a second copy behind it.
                await chatErrors.run(() => controller.cancel(activeTurn.id), true);
                const error = controller.getSnapshot().error;
                if (error) throw new Error(`Couldn’t cancel: ${error}`);
              }}
            />
          </div>
        ) : null}
        {!owner && deviceId ? (
          <HandsFreeControls
            controls={handsFree}
            waitingForReply={handsFreeWaitingReply}
            spokenReplies={spokenReplies}
            onStatus={setAnnouncement}
            reason={
              state.authenticationFailed
                ? 'Pair this device again to use hands-free.'
                : !state.online
                  ? 'Reconnect before resuming hands-free.'
                  : unavailableVoice
                    ? audioReason
                    : !handsFree.snapshot.active &&
                        !handsFreeEligible(captureContext.identity) &&
                        !handsFree.snapshot.dirty
                      ? 'Finish or discard the current draft or request before resuming hands-free.'
                      : undefined
            }
          />
        ) : null}
        {blocked ? (
          <div
            id="chat-send-reason"
            className="mb-2 text-sm text-muted"
            role={submissionStatus ? 'status' : undefined}
          >
            {blocked}
            {!activeTurn && !unresolved && !state.authenticationFailed ? (
              <Button variant="ghost" size="sm" onClick={() => void refreshChat()}>
                Check connection
              </Button>
            ) : null}
          </div>
        ) : null}
        {!recording.segments.length && uploadState.saved && !state.pending ? (
          <div className="mb-2 flex items-center gap-2 text-sm">
            <p id="chat-voice-upload-state">
              {uploadState.phase === 'retired'
                ? 'This uploaded recording expired.'
                : uploadState.saved.audio
                  ? 'Voice recording ready on the gateway.'
                  : 'The local recording is unavailable after this app reloaded.'}
            </p>
            <ConfirmAction
              name="voice draft"
              accessibleName="Discard voice"
              triggerLabel="Discard voice"
              disabled={unresolved || state.retryBlocked}
              consequences={<p>This forgets this voice draft. It does not submit a message.</p>}
              onConfirm={() => {
                invalidateUploadedDraft();
                return Promise.resolve();
              }}
              returnFocusTo="chat-message"
            />
          </div>
        ) : null}
        {recording.segments.length ? (
          <div className="mb-2 grid gap-2">
            <ol aria-label="Voice recordings" className="flex flex-wrap gap-2">
              {recording.segments.map((segment, index) => (
                <Segment
                  key={segment.id}
                  segment={segment}
                  index={index}
                  disabled={captureBusy || unresolved}
                  onRemove={() => {
                    recorder.thaw();
                    invalidateUploadedDraft();
                    recorder.removeSegment(segment.id);
                  }}
                />
              ))}
            </ol>
            <div className="flex items-center gap-2">
              <span className="font-mono text-xs text-subtle">
                {duration(recording.totalDurationMs)} / 2:00
              </span>
              {captureBusy ? null : (
                <ConfirmAction
                  name="voice draft"
                  accessibleName="Discard voice"
                  triggerLabel="Discard voice"
                  disabled={unresolved}
                  consequences={
                    <p>This removes all recordings in this draft. Your typed caption stays.</p>
                  }
                  onConfirm={async () => {
                    recorder.discard();
                    if (uploadState.saved?.audio)
                      await client.discardAudio(uploadState.saved.audio.id);
                    uploadController.clear();
                  }}
                  returnFocusTo="chat-message"
                />
              )}
            </div>
          </div>
        ) : null}
        <div className="flex items-end gap-1 rounded-2xl border border-strong bg-surface-field p-1 hover:border-field-hover focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus">
          {captureBusy ? (
            <div
              role="group"
              aria-label="Voice recording"
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2"
            >
              {/* The settled ×: the shared confirmation's icon-only opener, named by what it
                  discards. recorder.cancel drops the whole draft, clips made earlier included. */}
              <ConfirmAction
                name={recording.segments.length ? 'voice draft' : 'recording'}
                accessibleName={
                  recording.segments.length ? 'Discard voice draft' : 'Discard recording'
                }
                iconTrigger="close"
                disabled={unresolved}
                consequences={<p>{discardRecordingConsequence}</p>}
                onConfirm={() => {
                  if (busyRef.current) throw new Error('Wait until this message finishes sending.');
                  recorder.cancel();
                  invalidateUploadedDraft();
                  return Promise.resolve();
                }}
                returnFocusTo="chat-message"
              />
              <span className="flex min-w-0 flex-1 justify-center">
                <span
                  aria-hidden="true"
                  className="voice-level text-danger-on-subtle"
                  style={{ '--voice-level': voiceLevel } as CSSProperties}
                >
                  <span />
                  <span />
                  <span />
                  <span />
                  <span />
                </span>
              </span>
              <Button
                ref={doneRef}
                size="sm"
                variant="outline"
                aria-label="Done recording"
                aria-disabled={recording.status === 'finalizing'}
                onClick={() => void toggleRecording().catch(recordingFailed)}
              >
                <Icon name="check" />
                Done
              </Button>
            </div>
          ) : dictationActive ? (
            <div
              role="group"
              aria-label="Dictation"
              className="flex min-h-11 min-w-0 flex-1 items-center gap-2"
            >
              {/* × keeps nothing from this dictation. The message and any voice draft stay. */}
              <ConfirmAction
                name="dictation"
                accessibleName="Discard dictation"
                iconTrigger="close"
                disabled={false}
                consequences={
                  <p>
                    {dictation.phase === 'transcribing'
                      ? 'This stops transcribing and keeps nothing from this dictation.'
                      : 'This stops dictating and keeps nothing from it.'}{' '}
                    Your message and any voice recordings stay. Nothing is sent.
                  </p>
                }
                onConfirm={() => {
                  dictation.cancel();
                  return Promise.resolve();
                }}
                returnFocusTo="chat-message"
              />
              <span className="flex min-w-0 flex-1 justify-center">
                {dictation.phase === 'transcribing' ? (
                  <span aria-hidden="true" className="text-sm text-muted">
                    Transcribing…
                  </span>
                ) : (
                  <span
                    aria-hidden="true"
                    className="voice-level text-danger-on-subtle"
                    style={{ '--voice-level': dictationLevel } as CSSProperties}
                  >
                    <span />
                    <span />
                    <span />
                    <span />
                    <span />
                  </span>
                )}
              </span>
              <Button
                ref={doneRef}
                size="sm"
                variant="outline"
                aria-label="Done dictating"
                aria-describedby="chat-dictation-status"
                aria-disabled={dictation.phase !== 'recording'}
                onClick={() => void dictation.finish()}
              >
                <Icon name="check" />
                Done
              </Button>
            </div>
          ) : (
            <>
              {state.draft ? null : (
                <button
                  type="button"
                  className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-strong bg-transparent text-default hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus aria-disabled:opacity-45"
                  aria-disabled={
                    Boolean(activeTurn) ||
                    unresolved ||
                    (dictating ? Boolean(dictationBlocked) : serverOnlyVoice) ||
                    (unavailableVoice && !(owner && voiceOff))
                  }
                  aria-label={
                    dictating
                      ? 'Dictate message'
                      : recording.segments.length
                        ? 'Add more voice'
                        : 'Record voice message'
                  }
                  aria-describedby={
                    activeTurn
                      ? 'chat-send-reason'
                      : !dictating && serverOnlyVoice
                        ? 'chat-voice-draft-reason'
                        : audioReason
                          ? 'chat-audio-reason'
                          : dictating && dictationReason
                            ? 'chat-dictation-reason'
                            : dictating && dictationBlocked && blocked
                              ? 'chat-send-reason'
                              : undefined
                  }
                  onClick={startMicrophone}
                >
                  <Icon name="mic" />
                </button>
              )}
              <label htmlFor="chat-message" className="sr-only">
                Message
              </label>
              <textarea
                id="chat-message"
                ref={textareaRef}
                rows={1}
                enterKeyHint="send"
                maxLength={state.session?.limits.maxTextCharacters ?? 16_000}
                value={state.draft}
                placeholder="Tell the goblin…"
                className="min-h-11 max-h-[min(10rem,30dvh)] min-w-0 flex-1 resize-none bg-transparent px-2 py-[11px] text-lg leading-[1.375rem] outline-none placeholder:text-subtle"
                onChange={(event) => controller.setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    event.key === 'Enter' &&
                    !event.nativeEvent.isComposing &&
                    event.nativeEvent.keyCode !== 229 &&
                    !event.shiftKey
                  ) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
            </>
          )}
          {/* Send keeps the rightmost place: its arrival or removal only resizes the message box,
              so no other action moves under a repeated click or key press. */}
          {sendable ? (
            <button
              ref={sendRef}
              type="submit"
              className="inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-accent-strong bg-accent text-on-accent hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus aria-disabled:opacity-45"
              aria-label="Send message"
              aria-disabled={!canSend}
              aria-describedby={sendReason}
            >
              <Icon name="send" />
            </button>
          ) : null}
        </div>
        {serverOnlyVoice ? (
          <p id="chat-voice-draft-reason" className="mt-2 text-xs text-muted">
            {serverOnlyReason}
          </p>
        ) : null}
        {captureBusy || busyState ? (
          <p id="chat-recording-status" className="mt-2 text-sm text-muted" role="status">
            {busyState ??
              (recording.status === 'requesting'
                ? 'Opening microphone…'
                : `Recording ${duration(recording.totalDurationMs)} / 2:00`)}
          </p>
        ) : null}
        {dictationActive ? (
          <p id="chat-dictation-status" className="mt-2 text-sm text-muted" role="status">
            {dictationStatus}
          </p>
        ) : null}
        {audioReason ? (
          <p id="chat-audio-reason" className="mt-2 text-xs text-muted">
            {audioReason}
            {owner && voiceOff ? (
              <>
                {' '}
                <button type="button" className="underline" onClick={onSetupVoice}>
                  Set up voice
                </button>
              </>
            ) : null}
          </p>
        ) : null}
        {dictating && dictationReason ? (
          <p id="chat-dictation-reason" className="mt-2 text-xs text-muted">
            {dictationReason}
          </p>
        ) : null}
        {(hasVoice || dictationActive) && state.session?.voice ? (
          <p className="mt-2 text-xs text-muted">
            {state.session.voice.message}
            {state.session.voice.route === 'cloud'
              ? ' This sends your recording to the cloud provider; its billing applies.'
              : state.session.voice.cloudFallbackAllowed
                ? ' Cloud fallback is allowed by your gateway settings.'
                : null}
          </p>
        ) : null}
        {hasVoice &&
        !state.session?.voice &&
        state.session?.readiness.audio.ready &&
        state.session.readiness.audio.message ? (
          <p className="mt-2 text-xs text-muted">{state.session.readiness.audio.message}</p>
        ) : null}
        {owner && !unavailableVoice ? (
          <button
            type="button"
            className="mt-2 text-xs text-subtle underline"
            onClick={onSetupVoice}
          >
            Voice settings
          </button>
        ) : null}
        {recording.dirty ? (
          <p className="mt-2 text-xs text-subtle">
            Voice drafts stay in this open app; reloading or closing loses them.
          </p>
        ) : null}
        {voiceRecoveryShown ? (
          <div className="mt-2 grid gap-2">
            {audioError ? (
              <Notice
                kind="error"
                aria-label="Voice needs attention"
                occurrence={audioError.occurrence}
                onClose={audioNoticeClosed}
              >
                {audioError.message}
              </Notice>
            ) : recording.error && recordingErrorOccurrence ? (
              <Notice
                kind="error"
                aria-label="Voice needs attention"
                occurrence={recordingErrorOccurrence}
                onClose={audioNoticeClosed}
              >
                {recording.error}
              </Notice>
            ) : null}
            {uploadFailure && uploadErrorOccurrence ? (
              <Notice
                kind="error"
                aria-label="Voice upload needs attention"
                occurrence={uploadErrorOccurrence}
                onClose={audioNoticeClosed}
              >
                {uploadFailure}
              </Notice>
            ) : null}
            <div
              ref={audioProblemRef}
              role="group"
              aria-label="Voice recovery"
              tabIndex={-1}
              className="text-sm text-muted"
            >
              <p id="chat-voice-recovery-reason">{audioRecovery}</p>
              {uploadState.phase === 'retired' && recording.segments.length ? (
                <ConfirmAction
                  name="expired upload"
                  accessibleName="Use kept recording"
                  triggerLabel="Use kept recording"
                  disabled={unresolved || state.retryBlocked}
                  consequences={
                    <p>
                      This forgets the expired upload and keeps your local recording and caption.
                      Your next Send is a new message with a new upload. Nothing is submitted now.
                    </p>
                  }
                  onConfirm={() => {
                    const current = controller.getSnapshot();
                    if (current.pending || current.retryBlocked)
                      throw new Error(
                        'Check what happened to the previous message before replacing this upload.',
                      );
                    recorder.thaw();
                    invalidateUploadedDraft();
                    return Promise.resolve();
                  }}
                  returnFocusTo="chat-message"
                />
              ) : recording.error && recording.errorRecovery === 'retry' && !serverOnlyVoice ? (
                <Button size="sm" variant="ghost" onClick={() => void toggleRecording()}>
                  Record again
                </Button>
              ) : canSend ? (
                <Button size="sm" variant="ghost" onClick={() => void send()}>
                  Try again
                </Button>
              ) : null}
            </div>
          </div>
        ) : null}
        {dictation.error ? (
          <div className="mt-2 grid gap-2">
            <Notice
              kind="error"
              aria-label="Dictation needs attention"
              occurrence={dictation.error.occurrence}
              onClose={dictationNoticeClosed}
            >
              {dictation.error.message}
            </Notice>
            {/* Recovery stays after the notice closes. No Try again: nothing is resent or sent. */}
            <div
              ref={dictationProblemRef}
              role="group"
              aria-label="Dictation recovery"
              tabIndex={-1}
              className="text-sm text-muted"
            >
              <p>
                Nothing was sent. Your message and any voice recordings are kept. Dictate again when
                you’re ready.
              </p>
            </div>
          </div>
        ) : null}
      </form>
      {/* Reply arrival and attempted disabled-control feedback are conversation/control status. */}
      <p className="sr-only" role="status" aria-live="polite">
        {announcement}
      </p>
    </ChatSurfaceFrame>
  );
}
