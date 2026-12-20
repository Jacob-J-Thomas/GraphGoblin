import type { ChatPendingInput, ChatSendInput, ChatTurn } from '@graphgoblin/contracts';
import {
  Fragment,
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

export interface ChatSurfaceProps {
  client: ChatClient;
  storageKey: string;
  onAuthenticationError?: () => void;
  owner?: boolean;
  headerActions?: ReactNode;
  ownerSummary?: (systemLoopId: string) => ReactNode;
  onSetupVoice?: () => void;
  sessionRefreshKey?: number;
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
      {turn.runStatus === 'succeeded' && turn.response && !turn.error ? (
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
const usesAudio = (input: ChatSendInput, audioId: string | undefined) =>
  input.kind === 'audio' && input.audioId === audioId;
/**
 * A message the gateway holds for this conversation but the chat loop has not received (#707).
 * It has no run: nothing here offers run actions or claims it started. Remove acts on it alone.
 */
function QueuedInput({
  item,
  status,
  busy,
  reason,
  buttonRef,
  onRemove,
}: {
  item: ChatPendingInput;
  status: string;
  busy: boolean;
  reason: string | undefined;
  buttonRef: (element: HTMLButtonElement | null) => void;
  onRemove: () => void;
}) {
  const typed = caption(item.input);
  const preview = typed?.replace(/\s+/g, ' ').trim();
  const statusId = `chat-waiting-${item.requestId}`;
  return (
    <li className="grid gap-2">
      <article className="ml-auto max-w-[min(85%,35rem)] rounded-xl rounded-br-sm border border-dashed border-default bg-surface-raised px-3.5 py-2.5">
        {typed === undefined ? null : (
          <p className={BUBBLE_TEXT}>
            <span className="sr-only">You: </span>
            {typed}
          </p>
        )}
        {item.input.kind === 'audio' ? (
          <p className={typed === undefined ? VOICE_STATUS : `mt-1 ${VOICE_STATUS}`}>
            <span className="sr-only">Your recording: </span>
            Kept on the gateway. Not transcribed yet.
          </p>
        ) : null}
        <p id={statusId} className="mt-1 text-right text-xs text-muted">
          {status}{' '}
          <time dateTime={item.createdAt} className="font-mono text-subtle">
            {time(item.createdAt)}
          </time>
        </p>
      </article>
      {item.error ? (
        <p className="ml-auto max-w-[min(85%,35rem)] text-sm">
          <span className="sr-only">Problem: </span>
          {item.error.message}
        </p>
      ) : null}
      <Button
        ref={buttonRef}
        size="sm"
        variant="ghost"
        className="ml-auto"
        aria-label={
          preview === undefined
            ? 'Remove waiting voice message'
            : `Remove waiting message: ${preview.length > 60 ? `${preview.slice(0, 60)}…` : preview}`
        }
        aria-describedby={reason ? `${statusId} ${reason}` : statusId}
        aria-disabled={busy || Boolean(reason)}
        onClick={() => {
          if (!busy && !reason) onRemove();
        }}
      >
        Remove
      </Button>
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
  // Remove and Continue own their results; the waiting rows and Continue stay outside the notice.
  const queueErrors = useMemo(
    () =>
      createChatNoticeEpisode(
        controller.getSnapshot,
        controller.subscribe,
        (current) => Boolean(current.queueError),
        (current) =>
          !current.queueError && !current.continuing && Object.keys(current.removals).length === 0,
      ),
    [controller],
  );
  const queueErrorOccurrence = useSyncExternalStore(queueErrors.subscribe, queueErrors.getSnapshot);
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
  const [announcementText, setAnnouncementText] = useState('');
  // Bumped only for a newly shown queue hold (below): its words then get a new text node in the
  // one stable live region, so identical words still change the region and are announced.
  const [announcementOccurrence, setAnnouncementOccurrence] = useState(0);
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
  // Continue and each Remove leave with what they act on. Focus that leaves with them goes to the
  // next waiting message's Remove, or the message box, never the page; focus elsewhere stays.
  const continueElementRef = useRef<HTMLButtonElement | null>(null);
  const continueHadFocusRef = useRef(false);
  const continueRef = useCallback((element: HTMLButtonElement | null) => {
    continueHadFocusRef.current = !element && continueElementRef.current === document.activeElement;
    continueElementRef.current = element;
  }, []);
  const [removeButtons] = useState(() => new Map<string, HTMLButtonElement>());
  const [removeRefs] = useState(
    () => new Map<string, (element: HTMLButtonElement | null) => void>(),
  );
  const lostRemoveFocusRef = useRef<string | undefined>(undefined);
  const removeRef = (requestId: string) => {
    let callback = removeRefs.get(requestId);
    if (!callback) {
      callback = (element) => {
        if (element) {
          removeButtons.set(requestId, element);
          return;
        }
        if (removeButtons.get(requestId) === document.activeElement)
          lostRemoveFocusRef.current = requestId;
        removeButtons.delete(requestId);
        removeRefs.delete(requestId);
      };
      removeRefs.set(requestId, callback);
    }
    return callback;
  };
  const focusComposer = useCallback(() => {
    const active = document.activeElement;
    if (active && active !== document.body) return;
    (textareaRef.current ?? doneRef.current)?.focus();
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
      setAnnouncementText(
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
    onInterrupted: () =>
      setAnnouncementText('Dictation stopped. Nothing was added to your message.'),
  });
  const dictationActive = dictation.phase !== 'idle';
  const revealTail = useCallback(
    () => endRef.current?.scrollIntoView({ behavior: 'instant', block: 'end' }),
    [],
  );
  const revealConversationTail = useCallback(() => {
    // Observer/viewport callbacks outlive the render that installed them.
    const current = controller.getSnapshot();
    if (current.turns.length > 0 || current.queue.length > 0 || current.pending) revealTail();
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
      setAnnouncementText(`Reply: ${latest.response!.reply.slice(0, 300)}`);
    lastReplyRef.current = latest?.id;
    restoredRef.current = true;
    forceFollowRef.current = false;
  }, [state.turns, state.queue, state.loading, state.pending, revealConversationTail]);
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
    // Admission or a waiting receipt makes the gateway the owner: retire only the local copy.
    // Server-held audio is never discarded here; admission or Remove consumes it.
    if (
      audioId &&
      (state.turns.some((turn) => usesAudio(turn.input, audioId)) ||
        state.queue.some((item) => usesAudio(item.input, audioId)))
    ) {
      recorder.discard();
      uploadController.clear();
    }
    if (!frozen) return;
    const owned =
      state.turns.some((turn) => turn.requestId === frozen.requestId) ||
      state.queue.some((item) => item.requestId === frozen.requestId);
    if (owned) {
      frozen.recorder.discard();
      uploadController.clear();
      submittedRef.current = undefined;
      const active = document.activeElement;
      if (!active || active === document.body || composerRef.current?.contains(active))
        textareaRef.current?.focus();
    } else if (frozen.requestId && state.removedRequestIds.includes(frozen.requestId)) {
      // Removed before it was sent: keep the local recording for a new message and upload.
      frozen.recorder.thaw();
      uploadController.clear();
      submittedRef.current = undefined;
    } else if (frozen.requestId && !state.pending && !state.sending) {
      frozen.recorder.thaw();
      submittedRef.current = undefined;
    }
  }, [
    state.turns,
    state.queue,
    state.removedRequestIds,
    state.pending,
    state.sending,
    uploadController,
    recorder,
  ]);
  const resetConversationAnnouncement = () => {
    setAnnouncementText('');
    setNewReply(false);
    restoredRef.current = false;
    lastReplyRef.current = undefined;
  };
  const newConversation = () => {
    const current = controller.getSnapshot();
    if (current.pending || current.sending || current.retryBlocked) return;
    resetConversationAnnouncement();
    void controller.newConversation();
  };
  const selectConversation = (conversationId: string) => {
    const current = controller.getSnapshot();
    if (current.pending || current.sending || current.retryBlocked) return;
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
  const send = async () => {
    if (!canSend || busyRef.current) return;
    if (getChatUpdateLocked()) {
      showAudioError('The app is updating. Try sending again in a moment.');
      return;
    }
    setPreparing(true);
    setChatSubmissionUnresolved(storageKey, true);
    busyRef.current = true;
    forceFollowRef.current = true;
    followingRef.current = true;
    setAudioError(undefined);
    dictation.clearError();
    let finalizingRecording = false;
    try {
      if (hasVoice) {
        let upload = uploadState.saved?.audio;
        if (!upload) {
          finalizingRecording = true;
          const frozen = await recordingErrors.run(() => recorder.freeze());
          finalizingRecording = false;
          if (!frozen) return;
          setUploading(true);
          upload = await uploadErrors.run(() => uploadController.upload(frozen.blob, state.draft));
        }
        if (!upload) {
          recorder.thaw();
          return;
        }
        submittedRef.current = { recorder };
        const uploadedAudioId = upload.id;
        await chatErrors.run(() =>
          controller.send(
            {
              kind: 'audio',
              audioId: uploadedAudioId,
              ...(state.draft.trim() ? { caption: state.draft } : {}),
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
        const preparedId = uploadController.getSnapshot().saved?.pending?.request.requestId;
        // A waiting receipt hands the recording to the gateway exactly as admission does.
        const owned =
          snapshot.turns.some((turn) => usesAudio(turn.input, uploadedAudioId)) ||
          snapshot.queue.some((item) => usesAudio(item.input, uploadedAudioId));
        if (owned) {
          recorder.discard();
          uploadController.clear();
          submittedRef.current = undefined;
        } else if (pendingId) submittedRef.current = { recorder, requestId: pendingId };
        else {
          // Removed before it was sent: its upload is spent, so the next Send uploads again.
          if (preparedId && snapshot.removedRequestIds.includes(preparedId))
            uploadController.clear();
          recorder.thaw();
          submittedRef.current = undefined;
        }
      } else await chatErrors.run(() => controller.send({ kind: 'text', text: state.draft }));
      textareaRef.current?.focus();
      revealTail();
    } catch (error) {
      // No replay after ambiguous upload acknowledgement: the operation identity is recovered separately.
      if (error instanceof ChatApiError && error.status === 410)
        await controller.unavailable(error);
      recorder.thaw();
      showAudioError(
        error instanceof Error
          ? error.message
          : 'Couldn’t send this recording. Your draft is kept.',
        // freeze rethrows a recorder failure: its alternate presentation is the same event.
        finalizingRecording && recorder.getSnapshot().error
          ? recordingErrors.getSnapshot()
          : undefined,
      );
    } finally {
      busyRef.current = false;
      setPreparing(false);
      setUploading(false);
      setChatSubmissionUnresolved(storageKey, false);
    }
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
    if (unresolved || dictationActive) return;
    if (uploadController.getSnapshot().saved?.audio && !recorder.getSnapshot().segments.length) {
      setAnnouncementText(serverOnlyReason);
      return;
    }
    if (unavailableVoice) {
      if (owner && voiceOff && onSetupVoice) onSetupVoice();
      else setAnnouncementText(audioReason ?? 'Voice is unavailable.');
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
    if (captureBusy || dictationActive || unresolved) return;
    if (unavailableVoice) {
      if (owner && voiceOff && onSetupVoice) onSetupVoice();
      else setAnnouncementText(audioReason ?? 'Voice is unavailable.');
      return;
    }
    if (dictationBlocked) {
      setAnnouncementText(dictationBlocked);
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
  // Server-owned unsent messages (#707). This client's own unconfirmed request is shown apart.
  const queued = state.queue.filter((item) => item.requestId !== state.pending?.request.requestId);
  // Offline or locked out, a waiting row reflects the last check and its actions can do nothing.
  const queueActionReason =
    !state.online || state.authenticationFailed ? 'chat-send-reason' : undefined;
  const queuedStatus = (item: ChatPendingInput) => {
    const removal = state.removals[item.requestId];
    return removal === 'removing'
      ? 'Removing…'
      : removal === 'unconfirmed'
        ? 'Removal not confirmed yet.'
        : queueActionReason
          ? 'Not sent to the chat loop when last checked.'
          : item.error
            ? 'Not sent to the chat loop.'
            : state.hold
              ? 'Held. Not sent to the chat loop.'
              : 'Waiting. Not sent to the chat loop yet.';
  };
  const removeQueued = (requestId: string) =>
    void queueErrors.run(async () => {
      const outcome = await controller.removeRequest(requestId);
      if (outcome === 'removed') setAnnouncementText('Removed. That message was not sent.');
      else if (outcome === 'admitted')
        setAnnouncementText(
          'That message had already gone to the chat loop, so it was not removed.',
        );
    });
  const showContinue = Boolean(state.hold) && queued.length > 0;
  const holdReason =
    state.hold?.reason === 'stopped'
      ? 'Stopped. Waiting messages stay unsent until you continue. The stopped request won’t restart.'
      : state.hold?.reason === 'failure'
        ? 'The last request failed. Waiting messages stay unsent until you continue. It won’t be retried.'
        : 'A waiting message couldn’t be sent. Fix the problem, then continue.';
  const continueQueue = (holdToken: string) =>
    void queueErrors.run(async () => {
      if (await controller.continueQueue(holdToken)) setAnnouncementText('Queue continued.');
    });
  const queuedIds = queued.map((item) => item.requestId).join(' ');
  const renderedQueueRef = useRef<string[]>([]);
  useLayoutEffect(() => {
    const previous = renderedQueueRef.current;
    const now = queuedIds ? queuedIds.split(' ') : [];
    renderedQueueRef.current = now;
    const lost = lostRemoveFocusRef.current;
    lostRemoveFocusRef.current = undefined;
    if (!lost || now.includes(lost)) return;
    const index = previous.indexOf(lost);
    const next =
      previous.slice(index + 1).find((requestId) => now.includes(requestId)) ??
      previous
        .slice(0, Math.max(index, 0))
        .reverse()
        .find((requestId) => now.includes(requestId));
    const active = document.activeElement;
    if (active && active !== document.body) return;
    const element = next ? removeButtons.get(next) : undefined;
    if (element) element.focus();
    else focusComposer();
  }, [queuedIds, removeButtons, focusComposer]);
  useLayoutEffect(() => {
    if (showContinue || !continueHadFocusRef.current) return;
    continueHadFocusRef.current = false;
    focusComposer();
  }, [showContinue, focusComposer]);
  const heldToken = showContinue ? state.hold?.token : undefined;
  // Each newly shown hold is one status event, even when its words match the current status: a
  // Continue on another client can end in another hold. The token is only compared, never shown
  // or announced. This adjusts state while rendering instead of in an effect; later polls and
  // renders of the same shown hold leave the live region untouched.
  const [shownHold, setShownHold] = useState<string>();
  if (heldToken !== shownHold) {
    setShownHold(heldToken);
    if (heldToken) {
      setAnnouncementText(
        'Waiting messages are held. Nothing more goes to the chat loop until you continue the queue.',
      );
      setAnnouncementOccurrence((occurrence) => occurrence + 1);
    }
  }
  const announcement = <Fragment key={announcementOccurrence}>{announcementText}</Fragment>;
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
      ) : state.turns.length || queued.length ? (
        <ol aria-label="Conversation" className="my-6 grid flex-1 content-start gap-5">
          {state.turns.map((turn) => (
            <Turn
              key={turn.id}
              turn={turn}
              owner={owner}
              retired={state.retiredRequestIds.includes(turn.requestId)}
            />
          ))}
          {queued.map((item) => (
            <QueuedInput
              key={`waiting-${item.requestId}`}
              item={item}
              status={queuedStatus(item)}
              busy={state.removals[item.requestId] === 'removing'}
              reason={queueActionReason}
              buttonRef={removeRef(item.requestId)}
              onRemove={() => removeQueued(item.requestId)}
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
      {state.queueError || showContinue ? (
        <div className="mb-5 grid gap-2">
          {state.queueError && queueErrorOccurrence ? (
            <Notice
              kind="error"
              title="Waiting messages need attention"
              occurrence={queueErrorOccurrence}
            >
              {state.queueError}
            </Notice>
          ) : null}
          {/* The hold and its one action stay in the conversation, outside any closable notice. */}
          {showContinue ? (
            <div className="flex flex-wrap items-center justify-end gap-2 text-sm text-muted">
              <p id="chat-queue-hold" className="min-w-0">
                {holdReason}
              </p>
              <Button
                ref={continueRef}
                size="sm"
                variant="outline"
                aria-describedby={
                  queueActionReason ? `chat-queue-hold ${queueActionReason}` : 'chat-queue-hold'
                }
                aria-disabled={state.continuing || Boolean(queueActionReason)}
                onClick={() => {
                  const token = state.hold?.token;
                  if (token && !state.continuing && !queueActionReason) continueQueue(token);
                }}
              >
                Continue queue
              </Button>
            </div>
          ) : null}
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
                      ? 'Starting…'
                      : 'Working…'}{' '}
              <span className="font-mono">
                {duration(Math.max(0, clock - Date.parse(activeTurn.createdAt)))}
              </span>
            </span>
            {owner ? (
              <a href={`/app/runs/${encodeURIComponent(activeTurn.runId)}`}>Open run</a>
            ) : null}
            {/* Keyed by turn: a confirmation opened for one request never stops the next one. */}
            <ConfirmAction
              key={activeTurn.id}
              action="cancel-request"
              name="this request"
              accessibleName="Cancel request"
              disabled={state.cancellingTurnId === activeTurn.id}
              consequences={
                <p>
                  Stops this request if it’s still running. Anything it already did stays done.
                  {queued.length
                    ? ' Waiting messages stay unsent until you continue the queue.'
                    : null}
                </p>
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
                    unresolved && blocked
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
