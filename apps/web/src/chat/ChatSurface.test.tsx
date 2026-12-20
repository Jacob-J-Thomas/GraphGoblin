import { webcrypto } from 'node:crypto';
import type {
  ChatPendingInput,
  ChatQueue,
  ChatRequest,
  ChatSession,
  ChatTurn,
  VoiceTranscription,
} from '@graphgoblin/contracts';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RecordingState, RecordingSurface, VoiceSegment } from './recorder.js';
import type * as RecorderModule from './recorder.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { setChatSubmissionUnresolved } from '../pwa/chat-update-guard.js';
import { ChatSurface } from './ChatSurface.js';
import { ChatApiError } from './client.js';
import { COMPOSITION_MODE_STORAGE_KEY, setCompositionMode } from '../lib/composition-mode.js';
import {
  claimMicrophoneCapture,
  MICROPHONE_DEVICE_KEY,
  type MicrophoneCaptureLease,
} from './microphone.js';
import {
  conversation,
  holdToken,
  mockChatClient,
  pendingInput,
  removedInput,
  session,
  turn,
} from './__fixtures__/chat.js';
const media = vi.hoisted(() => {
  const busy = (status: RecordingState['status']) =>
    status === 'requesting' || status === 'recording' || status === 'finalizing';
  // Mirrors ChatRecorder's observable state: level, derived dirty and errorRecovery, a
  // generation that a whole-draft discard advances, and cancel as that same discard.
  class Recorder {
    state: RecordingState = {
      status: 'idle',
      segments: [],
      totalDurationMs: 0,
      level: 0,
      dirty: false,
      permission: 'unknown',
      unsupported: false,
      blob: undefined,
      error: undefined,
    };
    listeners = new Set<() => void>();
    frozen = false;
    failedFinalization = false;
    generation = 0;
    stopPromise: Promise<void> | undefined;
    getSnapshot = () => this.state;
    subscribe = (listener: () => void) => {
      this.listeners.add(listener);
      return () => this.listeners.delete(listener);
    };
    set = (patch: Partial<RecordingState>) => {
      const errorRecovery = Object.hasOwn(patch, 'error')
        ? patch.error
          ? (patch.errorRecovery ?? 'retry')
          : undefined
        : this.state.errorRecovery;
      const next: RecordingState = { ...this.state, ...patch, errorRecovery };
      if (next.status !== 'recording') next.level = 0;
      next.dirty = next.segments.length > 0 || busy(next.status);
      this.state = next;
      this.listeners.forEach((listener) => listener());
    };
    start = vi.fn(() => {
      if (busy(this.state.status) || this.frozen) return Promise.resolve();
      this.failedFinalization = false;
      this.set({ status: 'recording', error: undefined, unsupported: false });
      return Promise.resolve();
    });
    stop = vi.fn((): Promise<void> => {
      if (this.stopPromise) return this.stopPromise;
      if (this.state.status !== 'recording') return Promise.resolve();
      const generation = this.generation;
      this.set({ status: 'finalizing' });
      const work = (async () => {
        if (media.stopGate) await media.stopGate;
        // A whole-draft discard during finalization keeps nothing from this clip.
        if (generation !== this.generation) return;
        if (media.stopFailure) {
          this.failedFinalization = true;
          this.set({
            status: this.state.segments.length ? 'ready' : 'idle',
            error: media.stopFailure,
          });
          return;
        }
        const blob = Object.assign(new Blob(['wav'], { type: 'audio/wav' }), {
          arrayBuffer: () => Promise.resolve(new Uint8Array([1, 2, 3]).buffer),
        });
        const segment: VoiceSegment = {
          id: crypto.randomUUID(),
          blob,
          durationMs: 5000,
          byteLength: 3,
        };
        this.set({
          status: 'ready',
          segments: [...this.state.segments, segment],
          totalDurationMs: this.state.totalDurationMs + 5000,
          error: undefined,
        });
      })();
      this.stopPromise = work;
      void work.then(() => {
        if (this.stopPromise === work) this.stopPromise = undefined;
      });
      return work;
    });
    freeze = vi.fn(async () => {
      const generation = this.generation;
      await this.stop();
      if (generation !== this.generation) return undefined;
      if (this.failedFinalization)
        throw new Error(this.state.error ?? 'The last recording could not be finalized.');
      if (!this.state.segments.length) return undefined;
      this.frozen = true;
      return {
        blob: this.state.segments[0]!.blob,
        segments: this.state.segments,
        durationMs: this.state.totalDurationMs,
      };
    });
    removeSegment = (id: string) => {
      if (this.frozen || busy(this.state.status)) return;
      this.failedFinalization = false;
      const segments = this.state.segments.filter((segment) => segment.id !== id);
      this.set({
        segments,
        status: segments.length ? 'ready' : 'idle',
        totalDurationMs: segments.length * 5000,
        error: undefined,
        blob: undefined,
      });
    };
    discard = vi.fn(() => {
      this.generation++;
      this.frozen = false;
      this.failedFinalization = false;
      this.stopPromise = undefined;
      this.set({
        status: 'idle',
        segments: [],
        totalDurationMs: 0,
        blob: undefined,
        error: undefined,
      });
    });
    // ChatRecorder.cancel is this same whole-draft discard (`cancel = this.discard`).
    cancel = this.discard;
    thaw = vi.fn(() => {
      this.frozen = false;
      this.set({ blob: undefined });
    });
  }
  return {
    Recorder,
    drafts: new Map<string, Recorder>(),
    stopGate: undefined as Promise<void> | undefined,
    stopFailure: undefined as string | undefined,
    updateLocked: false,
  };
});
vi.mock('./recorder.js', () => ({
  getConversationRecorder: (key: string) => {
    if (!media.drafts.has(key)) media.drafts.set(key, new media.Recorder());
    return media.drafts.get(key)!;
  },
  moveConversationRecorder: (from: string, to: string) => {
    const recorder = media.drafts.get(from);
    if (recorder && !media.drafts.get(to)?.state.dirty) {
      media.drafts.set(to, recorder);
      media.drafts.delete(from);
      return true;
    }
    return false;
  },
  anyVoiceDraftDirty: () => [...media.drafts.values()].some((recorder) => recorder.state.dirty),
  subscribeVoiceDrafts: () => () => {},
}));
vi.mock('../pwa/chat-update-guard.js', () => ({
  getChatUpdateLocked: () => media.updateLocked,
  setChatSubmissionUnresolved: vi.fn(),
}));
const key = 'surface-chat';
const audioReady = { ...session, readiness: { text: { ready: true }, audio: { ready: true } } };
async function load(
  client = mockChatClient(),
  props: Partial<Parameters<typeof ChatSurface>[0]> = {},
) {
  const view = render(<ChatSurface client={client} storageKey={key} {...props} />);
  await waitFor(() => expect(client.session).toHaveBeenCalled());
  await act(async () => {
    await Promise.resolve();
  });
  return { client, ...view };
}
const micButton = () =>
  screen.queryByRole('button', { name: /^(Record voice message|Add more voice)$/ });
const sendAction = () => screen.queryByRole('button', { name: 'Send message' });
const doneButton = () => screen.getByRole('button', { name: 'Done recording' });
const messageBox = () => screen.getByRole('textbox', { name: 'Message' });
const follows = (first: Element, second: Element) =>
  Boolean(first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING);
async function recordClip(user: ReturnType<typeof userEvent.setup>) {
  await user.click(micButton()!);
  await user.click(doneButton());
  await waitFor(() => expect(messageBox()).toHaveFocus());
}
function layoutCallbacks() {
  const observers: TestResizeObserver[] = [];
  class TestResizeObserver implements ResizeObserver {
    callback: ResizeObserverCallback;
    observe = vi.fn<ResizeObserver['observe']>();
    unobserve = vi.fn<ResizeObserver['unobserve']>();
    disconnect = vi.fn<ResizeObserver['disconnect']>();
    constructor(callback: ResizeObserverCallback) {
      this.callback = callback;
      observers.push(this);
    }
  }
  const viewport = new EventTarget();
  vi.stubGlobal('ResizeObserver', TestResizeObserver);
  vi.stubGlobal('visualViewport', viewport);
  const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
  return {
    scroll,
    observers,
    measure: () => act(() => observers.forEach((observer) => observer.callback([], observer))),
    resize: () =>
      act(() => {
        viewport.dispatchEvent(new Event('resize'));
      }),
  };
}
beforeEach(() => {
  media.drafts.clear();
  media.stopGate = undefined;
  media.stopFailure = undefined;
  media.updateLocked = false;
  vi.stubGlobal('crypto', webcrypto);
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    value: vi.fn(() => 'blob:preview'),
  });
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: vi.fn() });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
describe('configured dictation', () => {
  const guided = {
    ready: true,
    route: 'local',
    cloudFallbackAllowed: false,
    message: 'Synthetic: voice transcribes on this gateway.',
  } as NonNullable<ChatSession['voice']>;
  const dictationReady = { ...audioReady, voice: guided } as ChatSession;
  const dictationClient = () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(dictationReady);
    return client;
  };
  const pendingTranscript = (client: ReturnType<typeof dictationClient>) => {
    let resolve: (value: VoiceTranscription) => void = () => undefined;
    client.transcribe.mockImplementation(
      () =>
        new Promise<VoiceTranscription>((done) => {
          resolve = done;
        }),
    );
    return (value: VoiceTranscription) => resolve(value);
  };
  const dictateButton = () => screen.getByRole('button', { name: 'Dictate message' });
  const doneDictating = () => screen.getByRole('button', { name: 'Done dictating' });
  beforeEach(() => {
    window.sessionStorage.clear();
    setCompositionMode('dictation');
  });
  afterEach(() => {
    window.localStorage.removeItem(COMPOSITION_MODE_STORAGE_KEY);
    window.sessionStorage.clear();
  });
  it('keeps Voice message as the default when no choice is stored', async () => {
    window.localStorage.removeItem(COMPOSITION_MODE_STORAGE_KEY);
    const client = dictationClient();
    await load(client);
    expect(screen.queryByRole('button', { name: 'Dictate message' })).not.toBeInTheDocument();
    await recordClip(userEvent.setup());
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(1);
    expect(client.transcribe).not.toHaveBeenCalled();
  });
  it('Done transcribes once into the editable draft and only an explicit Send submits text', async () => {
    const client = dictationClient();
    client.transcribe.mockResolvedValue({ text: ' Synthetic dictated words ', route: 'local' });
    await load(client);
    const user = userEvent.setup();
    expect(sendAction()).not.toBeInTheDocument();
    await user.click(dictateButton());
    await waitFor(() => expect(doneDictating()).toHaveFocus());
    // Dictating with nothing else to send: Done, and no Send beside it.
    expect(sendAction()).not.toBeInTheDocument();
    expect(media.drafts.get(`${key}/dictation`)!.start).toHaveBeenCalledOnce();
    await user.click(doneDictating());
    await waitFor(() => expect(messageBox()).toHaveValue('Synthetic dictated words'));
    await waitFor(() => expect(messageBox()).toHaveFocus());
    expect(sendAction()).toHaveAttribute('aria-disabled', 'false');
    expect(client.transcribe).toHaveBeenCalledOnce();
    expect(client.transcribe.mock.calls[0]![0]).toBeInstanceOf(Blob);
    expect(client.transcribe.mock.calls[0]![1]?.aborted).toBe(false);
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
    expect(client.createConversation).not.toHaveBeenCalled();
    expect(screen.queryByRole('list', { name: 'Voice recordings' })).not.toBeInTheDocument();
    expect(
      screen.getByText('Dictated text added to your message. Transcribed on this gateway.'),
    ).toBeInTheDocument();
    fireEvent.change(messageBox(), { target: { value: 'Synthetic dictated words, edited' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    expect(client.send.mock.calls[0]![1].input).toEqual({
      kind: 'text',
      text: 'Synthetic dictated words, edited',
    });
    expect(client.transcribe).toHaveBeenCalledOnce();
    expect(client.upload).not.toHaveBeenCalled();
  });
  it('reports a refused transcription once, keeps the draft and never retries or sends', async () => {
    const client = dictationClient();
    client.transcribe.mockRejectedValue(
      new ChatApiError(429, 'CHAT_AUDIO_BUSY', 'Synthetic busy: another transcription is running.'),
    );
    await load(client);
    const user = userEvent.setup();
    await user.click(dictateButton());
    await user.click(doneDictating());
    expect(
      await screen.findByText('Synthetic busy: another transcription is running.'),
    ).toBeVisible();
    const recovery = screen.getByRole('group', { name: 'Dictation recovery' });
    await waitFor(() => expect(recovery).toHaveFocus());
    expect(recovery).toHaveTextContent('Nothing was sent.');
    expect(within(recovery).queryByRole('button')).not.toBeInTheDocument();
    expect(messageBox()).toHaveValue('');
    expect(client.transcribe).toHaveBeenCalledOnce();
    expect(client.send).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
    expect(media.drafts.get(`${key}/dictation`)!.state.segments).toHaveLength(0);
  });
  it('aborts on a conversation change and never puts the late transcript in either draft', async () => {
    const client = dictationClient();
    const other = { ...conversation, id: turn.id, lastTurn: 1, title: 'Other conversation' };
    client.conversations.mockResolvedValue([
      { ...conversation, lastTurn: 1, title: 'First conversation' },
      other,
    ]);
    const deliver = pendingTranscript(client);
    await load(client, { owner: true });
    const user = userEvent.setup();
    await user.click(dictateButton());
    await user.click(doneDictating());
    await waitFor(() => expect(client.transcribe).toHaveBeenCalledOnce());
    expect(await screen.findByText('Transcribing your dictation…')).toBeVisible();
    const signal = client.transcribe.mock.calls[0]![1]!;
    fireEvent.change(screen.getByRole('combobox', { name: 'Conversation' }), {
      target: { value: other.id },
    });
    expect(signal.aborted).toBe(true);
    await act(async () => {
      deliver({ text: 'Too late', route: 'local' });
      await Promise.resolve();
    });
    await waitFor(() => expect(messageBox()).toHaveValue(''));
    expect(screen.queryByDisplayValue('Too late')).not.toBeInTheDocument();
    expect(
      screen.getByText('Dictation stopped. Nothing was added to your message.'),
    ).toBeInTheDocument();
    expect(client.send).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
  });
  it('switching modes keeps the voice draft and text; × discards only the dictation', async () => {
    setCompositionMode('voice-message');
    const client = dictationClient();
    await load(client);
    const user = userEvent.setup();
    await recordClip(user);
    fireEvent.change(messageBox(), { target: { value: 'Caption' } });
    act(() => {
      setCompositionMode('dictation');
    });
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(1);
    expect(messageBox()).toHaveValue('Caption');
    fireEvent.change(messageBox(), { target: { value: '' } });
    await user.click(dictateButton());
    expect(doneDictating()).toBeVisible();
    // A kept voice clip would otherwise be sendable: no Send while dictating.
    const sendButton = screen.getByRole('button', { name: 'Send message' });
    expect(sendButton).toHaveAttribute('aria-disabled', 'true');
    expect(sendButton).toHaveAttribute('aria-describedby', 'chat-dictation-status');
    fireEvent.click(sendButton);
    fireEvent.click(screen.getByRole('button', { name: 'Discard dictation' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm delete dictation',
      }),
    );
    await waitFor(() => expect(messageBox()).toHaveFocus());
    expect(client.transcribe).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(1);
    act(() => {
      setCompositionMode('voice-message');
    });
    expect(screen.getByRole('button', { name: 'Add more voice' })).toBeVisible();
  });
  it('× while transcribing aborts the request and drops the late text', async () => {
    const client = dictationClient();
    const deliver = pendingTranscript(client);
    await load(client);
    const user = userEvent.setup();
    await user.click(dictateButton());
    await user.click(doneDictating());
    await waitFor(() => expect(client.transcribe).toHaveBeenCalledOnce());
    expect(await screen.findByText('Transcribing your dictation…')).toBeVisible();
    expect(doneDictating()).toHaveAttribute('aria-disabled', 'true');
    const signal = client.transcribe.mock.calls[0]![1]!;
    fireEvent.click(screen.getByRole('button', { name: 'Discard dictation' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm delete dictation',
      }),
    );
    await waitFor(() => expect(signal.aborted).toBe(true));
    await act(async () => {
      deliver({ text: 'Too late', route: 'cloud', cloudProvider: 'OpenAI' });
      await Promise.resolve();
    });
    expect(messageBox()).toHaveValue('');
    expect(client.transcribe).toHaveBeenCalledOnce();
    expect(client.send).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Dictation recovery' })).not.toBeInTheDocument();
  });
  it('refuses dictation where the chat loop has no guided voice, with no voice-message fallback', async () => {
    const client = dictationClient();
    const custom: Partial<ChatSession> = { ...dictationReady };
    delete custom.voice;
    client.session.mockResolvedValue(custom as ChatSession);
    await load(client);
    const mic = dictateButton();
    expect(mic).toHaveAttribute('aria-disabled', 'true');
    expect(mic).toHaveAttribute('aria-describedby', 'chat-dictation-reason');
    expect(document.getElementById('chat-dictation-reason')).toHaveTextContent(
      'Choose Voice message in Settings',
    );
    fireEvent.click(mic);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Dictation isn’t available for this device’s chat loop.',
    );
    for (const recorder of media.drafts.values()) expect(recorder.start).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Dictation' })).not.toBeInTheDocument();
    expect(client.transcribe).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
  });
  it.each([
    { owner: true, surface: 'owner' },
    { owner: false, surface: 'goblin' },
  ] as const)(
    'starts $surface dictation on that surface while a saved Goblin microphone is unavailable',
    async ({ owner, surface }) => {
      const { ChatRecorder } = await vi.importActual<typeof RecorderModule>('./recorder.js');
      const scope = globalThis as unknown as Record<string, unknown>;
      const saved = (['AudioContext', 'AudioWorkletNode'] as const).map(
        (name) => [name, Object.getOwnPropertyDescriptor(scope, name)] as const,
      );
      const capture: { abandon?: (reason: unknown) => void; starting?: Promise<void> } = {};
      // Like a browser, the fake refuses an exact constraint for a disconnected device. Otherwise
      // it leaves the permission request open, so nothing is captured or transcribed.
      const getUserMedia = vi.fn((constraints: MediaStreamConstraints) =>
        typeof constraints.audio === 'object' && constraints.audio.deviceId
          ? Promise.reject(new DOMException('deviceId', 'OverconstrainedError'))
          : new Promise<MediaStream>((_resolve, reject) => {
              capture.abandon = reject;
            }),
      );
      scope.AudioContext = class {
        sampleRate = 16_000;
        state = 'running';
        audioWorklet = { addModule: () => Promise.resolve() };
        resume = () => Promise.resolve();
        close = () => Promise.resolve();
      };
      scope.AudioWorkletNode = class {};
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia },
      });
      localStorage.setItem(MICROPHONE_DEVICE_KEY, 'unplugged-headset');
      const real = new ChatRecorder();
      let unbridge: (() => void) | undefined;
      try {
        const client = dictationClient();
        await load(client, { owner });
        // Mounted dictation drives a real recorder: the fake receives its actual constraints.
        const recorder = media.drafts.get(`${key}/dictation`)!;
        unbridge = real.subscribe(() => recorder.set(real.getSnapshot()));
        recorder.start.mockImplementation((...args: unknown[]) => {
          capture.starting = real.start(args[0] as RecordingSurface);
          return capture.starting;
        });
        fireEvent.click(dictateButton());
        if (owner) {
          // No picker in owner Chat: the system default opens and Goblin's choice is left alone.
          expect(await screen.findByText('Opening microphone…')).toBeVisible();
          expect(getUserMedia).toHaveBeenCalledWith({
            audio: { channelCount: 1, sampleRate: 16_000 },
            video: false,
          });
          expect(
            screen.queryByText(/selected microphone|choose a microphone|microphone check/i),
          ).not.toBeInTheDocument();
          expect(localStorage.getItem(MICROPHONE_DEVICE_KEY)).toBe('unplugged-headset');
        } else {
          // Goblin asks for its saved microphone exactly, and says why that capture cannot start.
          expect(
            await screen.findByRole('group', { name: 'Dictation needs attention' }),
          ).toHaveTextContent('The selected microphone is unavailable.');
          expect(JSON.stringify(getUserMedia.mock.calls[0]![0])).toContain('unplugged-headset');
          expect(messageBox()).toHaveValue('');
          expect(dictateButton()).toBeVisible();
        }
        expect(recorder.start).toHaveBeenCalledOnce();
        expect(recorder.start).toHaveBeenCalledWith(surface);
        expect(getUserMedia).toHaveBeenCalledOnce();
        // Dictation never falls back to the voice-message recorder.
        for (const [name, draft] of media.drafts)
          if (name !== `${key}/dictation`) expect(draft.start).not.toHaveBeenCalled();
        expect(client.transcribe).not.toHaveBeenCalled();
        expect(client.upload).not.toHaveBeenCalled();
        expect(client.send).not.toHaveBeenCalled();
      } finally {
        await act(async () => {
          real.discard();
          capture.abandon?.(new DOMException('dismissed', 'AbortError'));
          await capture.starting;
          await new Promise((resolve) => setTimeout(resolve, 0));
        });
        unbridge?.();
        Reflect.deleteProperty(navigator, 'mediaDevices');
        for (const [name, descriptor] of saved)
          if (descriptor) Object.defineProperty(scope, name, descriptor);
          else Reflect.deleteProperty(scope, name);
        localStorage.removeItem(MICROPHONE_DEVICE_KEY);
      }
    },
  );
});
describe('shared composer', () => {
  it('removes attachments, sends text on coarse-pointer Enter, preserves Shift Enter and IME', async () => {
    const { client } = await load();
    expect(screen.queryByRole('button', { name: 'Attach audio' })).not.toBeInTheDocument();
    const textarea = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(textarea, { target: { value: 'Hello' } });
    fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true });
    fireEvent.keyDown(textarea, { key: 'Enter', isComposing: true });
    expect(client.send).not.toHaveBeenCalled();
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(await screen.findByText(turn.response!.reply)).toBeVisible();
    expect(client.send).toHaveBeenCalledOnce();
    expect(textarea).toHaveValue('');
    expect(screen.queryByRole('link', { name: 'Open run' })).not.toBeInTheDocument();
  });
  it('owner unconfigured Mic opens the guided setup while device shows quiet audience copy', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue({
      ...session,
      readiness: {
        text: { ready: true },
        audio: { ready: false, code: 'CHAT_AUDIO_UNAVAILABLE', message: 'chat-normalize missing' },
      },
    });
    const setup = vi.fn();
    const view = await load(client, { owner: true, onSetupVoice: setup });
    fireEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
    expect(setup).toHaveBeenCalledOnce();
    expect(screen.queryByText(/chat-normalize/)).not.toBeInTheDocument();
    view.unmount();
    await load(client);
    fireEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
    expect(screen.getByRole('status')).toHaveTextContent('Voice messages are off for this device.');
  });
  it('retains Done, appends another segment, and sends a caption typed afterwards plus all finalized recording once', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    await waitFor(() => expect(doneButton()).toHaveFocus());
    await userEvent.setup().click(doneButton());
    expect(client.upload).not.toHaveBeenCalled();
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(1);
    expect(screen.getByText(/reloading or closing loses them/)).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add more voice' }));
    let finish!: () => void;
    media.stopGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    fireEvent.click(doneButton());
    expect(await screen.findByText('Finalizing recording…')).toBeVisible();
    expect(client.upload).not.toHaveBeenCalled();
    act(() => finish());
    await waitFor(() =>
      expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(2),
    );
    const textarea = messageBox();
    await waitFor(() => expect(textarea).toHaveFocus());
    fireEvent.change(textarea, { target: { value: 'Caption' } });
    expect(micButton()).not.toBeInTheDocument();
    fireEvent.keyDown(textarea, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    const recorder = media.drafts.get(`${key}/${conversation.id}`)!;
    expect(recorder.freeze).toHaveBeenCalledOnce();
    await expect(recorder.freeze.mock.results[0]!.value).resolves.toHaveProperty(
      'segments.length',
      2,
    );
    expect(client.send.mock.calls[0]![1].input).toMatchObject({
      kind: 'audio',
      caption: 'Caption',
    });
    expect(client.upload).toHaveBeenCalledOnce();
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Voice recordings' })).not.toBeInTheDocument(),
    );
    expect(textarea).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Record voice message' })).toBeVisible();
  });
  it('removal and whole draft discard require explicit confirmation and preserve typed caption', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    await userEvent.setup().click(doneButton());
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add more voice' }));
    await userEvent.setup().click(doneButton());
    const textarea = messageBox();
    fireEvent.change(textarea, { target: { value: 'Keep this' } });
    fireEvent.click(screen.getByRole('button', { name: 'Remove recording 1' }));
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(2);
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm delete recording 1',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Discard voice' }));
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(1);
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm delete voice draft',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Voice recordings' })).not.toBeInTheDocument(),
    );
    expect(textarea).toHaveValue('Keep this');
    expect(micButton()).not.toBeInTheDocument();
    fireEvent.change(textarea, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Record voice message' })).toBeVisible();
  });
  it('keeps Send available to queue behind an active request and explains Stop consequences', async () => {
    const client = mockChatClient();
    const active = { ...turn, runStatus: 'running' as const, response: undefined };
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    client.turns.mockResolvedValue([active]);
    client.request.mockResolvedValue(active);
    await load(client, { owner: true });
    expect(screen.getByText('Working…')).toBeVisible();
    // Nothing typed: no Send, and the microphone keeps only its own voice reason (#707).
    expect(sendAction()).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record voice message' })).toHaveAttribute(
      'aria-describedby',
      'chat-audio-reason',
    );
    expect(document.getElementById('chat-send-reason')).toBeNull();
    fireEvent.change(messageBox(), { target: { value: 'Something else' } });
    const send = sendAction()!;
    // An active request no longer blocks Send: the next message waits behind it instead.
    expect(send).toHaveAttribute('aria-disabled', 'false');
    expect(send).not.toHaveAttribute('aria-describedby');
    expect(client.send).not.toHaveBeenCalled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }));
    expect(
      within(screen.getByRole('alertdialog')).getByText(
        'Stops this request if it’s still running. Anything it already did stays done.',
      ),
    ).toBeVisible();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Keep running' }),
    );
    expect(client.cancel).not.toHaveBeenCalled();
  });
  it('lost upload acknowledgement checks status and never admits automatically', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.upload.mockRejectedValue(new Error('lost'));
    client.audioStatus.mockResolvedValue({
      state: 'ready',
      audio: { id: turn.id, bytes: 3, mimeType: 'audio/wav', expiresAt: turn.createdAt },
    });
    await load(client);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Done recording' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByText(/Your recording reached the gateway/)).toBeVisible();
    expect(client.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    expect(client.upload).toHaveBeenCalledOnce();
  });
  it('keeps a rejected caption and voice draft, but clears an admitted failed workflow', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.send
      .mockRejectedValueOnce(new ChatApiError(413, 'TOO_LONG', 'Shorten the caption.'))
      .mockImplementation((_id, request) =>
        Promise.resolve({
          ...turn,
          input: request.input,
          requestId: request.requestId,
          runStatus: 'failed',
          response: undefined,
          error: { code: 'FAILED', message: 'Transcription failed.' },
        }),
      );
    await load(client);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Done recording' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Caption' },
    });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByText('Shorten the caption.')).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Caption');
    expect(screen.getByRole('list', { name: 'Voice recordings' })).toBeVisible();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByText(/The chat loop failed: Transcription failed/)).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('');
    expect(client.send.mock.calls[0]![1].requestId).toEqual(
      client.send.mock.calls[1]![1].requestId,
    );
  });
  it('refreshes readiness from Check connection props and retains per-conversation voice drafts', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    const other = { ...conversation, id: turn.id, lastTurn: 1, title: 'Other conversation' };
    client.conversations.mockResolvedValue([
      { ...conversation, lastTurn: 1, title: 'First conversation' },
      other,
    ]);
    const view = await load(client);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Done recording' }));
    fireEvent.click(screen.getByRole('button', { name: /^Other conversation / }));
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Voice recordings' })).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: /^First conversation / }));
    expect(await screen.findByRole('list', { name: 'Voice recordings' })).toBeVisible();
    const before = client.session.mock.calls.length;
    view.rerender(<ChatSurface client={client} storageKey={key} sessionRefreshKey={1} />);
    await waitFor(() => expect(client.session.mock.calls.length).toBeGreaterThan(before));
  });
});

describe('H1 remaining-space layout and automatic tail reveal', () => {
  it.each([false, true])(
    'leaves empty %s-owner chat at the top through layout, initial measure, observer and viewport changes',
    async (owner) => {
      const layout = layoutCallbacks();
      await load(mockChatClient(), { owner });
      const surface = screen.getByRole('region', { name: owner ? 'Chat' : 'Goblin chat' });
      expect(surface).toHaveClass('flex-1', 'flex-col');
      expect(surface.className).not.toContain('calc(100dvh');
      expect(layout.scroll).not.toHaveBeenCalled();
      const textarea = screen.getByRole('textbox', { name: 'Message' });
      textarea.focus();
      const composer = textarea.closest('form')!;
      vi.spyOn(composer, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 360, 200));
      layout.measure();
      expect(surface.querySelector('[data-chat-tail]')).toHaveStyle({
        scrollMarginBottom: '216px',
      });
      layout.resize();
      fireEvent(window, new Event('offline'));
      layout.measure();
      layout.resize();
      fireEvent(window, new Event('online'));
      layout.measure();
      layout.resize();
      expect(layout.scroll).not.toHaveBeenCalled();
      expect(textarea).toHaveFocus();
    },
  );
  it('uses current pending state in callbacks installed while the conversation was empty', async () => {
    const layout = layoutCallbacks();
    const client = mockChatClient();
    client.send.mockImplementation(() => new Promise(() => {}));
    await load(client);
    expect(layout.scroll).not.toHaveBeenCalled();
    const textarea = screen.getByRole('textbox', { name: 'Message' });
    textarea.focus();
    fireEvent.change(textarea, { target: { value: 'First pending request' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    expect(layout.scroll).toHaveBeenCalled();
    layout.scroll.mockClear();
    layout.measure();
    layout.resize();
    expect(layout.scroll).toHaveBeenCalledTimes(2);
    expect(textarea).toHaveFocus();
  });
  it('reveals the first reply and follows later composer measurements using current turns', async () => {
    const layout = layoutCallbacks();
    const { client } = await load();
    expect(layout.scroll).not.toHaveBeenCalled();
    const textarea = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(textarea, { target: { value: 'First message' } });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(await screen.findByText(turn.response!.reply)).toBeVisible();
    expect(layout.scroll).toHaveBeenCalled();
    await waitFor(() => expect(textarea).toHaveFocus());
    layout.scroll.mockClear();
    layout.measure();
    layout.resize();
    expect(layout.scroll).toHaveBeenCalledTimes(2);
    expect(client.send).toHaveBeenCalledOnce();
    layout.scroll.mockClear();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(await screen.findByRole('heading', { name: 'What’s the move?' })).toBeVisible();
    layout.measure();
    layout.resize();
    expect(layout.scroll).not.toHaveBeenCalled();
  });
  it('reveals restored history and follows its composer only while the reader stays at the bottom', async () => {
    const layout = layoutCallbacks();
    const client = mockChatClient();
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    client.turns.mockResolvedValue([turn]);
    const { unmount } = await load(client);
    expect(screen.getByText(turn.response!.reply)).toBeVisible();
    expect(layout.scroll).toHaveBeenCalled();
    layout.scroll.mockClear();
    layout.measure();
    layout.resize();
    expect(layout.scroll).toHaveBeenCalledTimes(2);
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 5000,
    });
    fireEvent.scroll(window);
    layout.scroll.mockClear();
    layout.measure();
    layout.resize();
    expect(layout.scroll).not.toHaveBeenCalled();
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 0,
    });
    fireEvent.scroll(window);
    layout.measure();
    expect(layout.scroll).toHaveBeenCalledOnce();
    unmount();
    expect(layout.observers.every((observer) => observer.disconnect.mock.calls.length === 1)).toBe(
      true,
    );
    layout.scroll.mockClear();
    layout.resize();
    expect(layout.scroll).not.toHaveBeenCalled();
  });
  it('reveals restored pending recovery without replaying its request', async () => {
    const layout = layoutCallbacks();
    sessionStorage.setItem(
      key,
      JSON.stringify({
        draft: '',
        pending: {
          conversationId: conversation.id,
          request: { requestId: turn.requestId, input: turn.input },
        },
      }),
    );
    const client = mockChatClient();
    client.request.mockImplementation(() => new Promise(() => {}));
    await load(client);
    expect(layout.scroll).toHaveBeenCalled();
    layout.scroll.mockClear();
    layout.measure();
    layout.resize();
    expect(layout.scroll).toHaveBeenCalledTimes(2);
    expect(client.request).toHaveBeenCalledOnce();
    expect(client.send).not.toHaveBeenCalled();
  });
});

describe('thread recovery and reading intent', () => {
  it.each([
    ['cancelled', 'Cancelled. Anything the chat loop already did stays done.'],
    ['exhausted', 'The chat loop hit a limit before replying.'],
    ['succeeded', 'The chat loop finished without a usable reply.'],
  ] as const)('shows truthful %s terminal status', async (runStatus, notice) => {
    const client = mockChatClient();
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    client.turns.mockResolvedValue([{ ...turn, runStatus, response: undefined }]);
    await load(client, { owner: true });
    expect(screen.getByText(notice)).toBeVisible();
    expect(screen.getByRole('link', { name: 'Open run' })).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(await screen.findByRole('heading', { name: 'What’s the move?' })).toBeVisible();
    expect(client.createConversation).not.toHaveBeenCalled();
  });
  it.each(['queued', 'waiting', 'paused'] as const)(
    'shows %s without owner diagnostics to a device',
    async (runStatus) => {
      const client = mockChatClient();
      client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
      client.turns.mockResolvedValue([{ ...turn, runStatus, response: undefined }]);
      await load(client, { headerActions: <span>Device header</span> });
      expect(screen.queryByRole('link', { name: 'Open run' })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
      expect(media.drafts.get(`${key}/${conversation.id}`)?.start).not.toHaveBeenCalled();
    },
  );
  it('shows a caption and voice-only transcript without duplicating the canonical caption', async () => {
    const client = mockChatClient();
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    client.turns.mockResolvedValue([
      {
        ...turn,
        input: { kind: 'audio', audioId: turn.id, caption: 'Caption' },
        inputTranscript: 'Caption\n\nSpoken words',
      },
    ]);
    await load(client);
    expect(screen.getByText('Caption')).toBeVisible();
    expect(screen.getByText('Spoken words')).toBeVisible();
    expect(screen.queryByText('Caption\n\nSpoken words')).not.toBeInTheDocument();
    // #679: shown without a click; no disclosure or title remains.
    expect(screen.queryByText(/^(Transcript|Voice message)$/)).not.toBeInTheDocument();
  });
  it('does GET-only recovery before an explicit retry and keeps newer text intact', async () => {
    sessionStorage.setItem(
      key,
      JSON.stringify({
        draft: 'Next draft',
        pending: {
          conversationId: conversation.id,
          request: { requestId: turn.requestId, input: turn.input },
        },
      }),
    );
    const client = mockChatClient();
    client.request.mockRejectedValue(new ChatApiError(404, 'NOT_FOUND', 'Not admitted.'));
    await load(client);
    expect(client.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
    await waitFor(() => expect(client.request).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole('button', { name: 'Retry same message' }));
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Next draft');
  });
  it('clears unavailable pending recovery without repeating a command', async () => {
    sessionStorage.setItem(
      key,
      JSON.stringify({
        draft: 'Next draft',
        pending: {
          conversationId: conversation.id,
          request: { requestId: turn.requestId, input: turn.input },
        },
      }),
    );
    const client = mockChatClient();
    client.request.mockRejectedValue(new ChatApiError(410, 'CHAT_HISTORY_DELETED', 'Gone.'));
    await load(client);
    expect(
      screen.getByText(
        'This request was deleted on the gateway. The rest of this conversation is still here.',
      ),
    ).toBeVisible();
    expect(client.send).not.toHaveBeenCalled();
  });
  it('keeps older reading position on an incoming reply, then reveals the relevant tail on request', async () => {
    const client = mockChatClient();
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    client.turns.mockResolvedValue([turn]);
    await load(client);
    const scroll = vi.spyOn(HTMLElement.prototype, 'scrollIntoView');
    scroll.mockClear();
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 5000,
    });
    fireEvent.scroll(window);
    client.turns.mockResolvedValue([
      turn,
      {
        ...turn,
        id: turn.runId,
        turn: 2,
        response: { protocol: 'graphgoblin.chat.v1', reply: 'Incoming reply' },
      },
    ]);
    fireEvent.focus(window);
    expect(await screen.findByRole('button', { name: 'New reply' })).toBeVisible();
    expect(scroll).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'New reply' }));
    expect(screen.getByText('Incoming reply').closest('article')).toHaveFocus();
    expect(scroll).toHaveBeenCalled();
    Object.defineProperty(document.documentElement, 'scrollHeight', {
      configurable: true,
      value: 0,
    });
    fireEvent.scroll(window);
  });
  it('cancellation failure retains its dialog and an asynchronous accepted cancellation shows Cancelling', async () => {
    const client = mockChatClient();
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    client.turns.mockResolvedValue([{ ...turn, runStatus: 'running', response: undefined }]);
    client.cancel
      .mockRejectedValueOnce(new ChatApiError(503, 'BUSY', 'Try later.'))
      .mockResolvedValue({ ...turn, runStatus: 'running', response: undefined });
    await load(client);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel request' }),
    );
    expect(await screen.findByText(/Couldn’t cancel: Try later/)).toBeVisible();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel request' }),
    );
    expect(await screen.findByText('Cancelling')).toBeVisible();
  });
  it('pauses capture on Escape and backgrounding, and surfaces finalization failures without upload', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    fireEvent.keyDown(doneButton(), { key: 'Escape' });
    expect(await screen.findByRole('list', { name: 'Voice recordings' })).toBeVisible();
    await waitFor(() => expect(messageBox()).toHaveFocus());
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add more voice' }));
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() =>
      expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(2),
    );
    const recorder = media.drafts.get(`${key}/new`)!;
    recorder.freeze.mockRejectedValueOnce(
      new Error('Final words could not be saved. Record again.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByRole('group', { name: 'Voice needs attention' })).toHaveTextContent(
      'Final words could not be saved.',
    );
    const retry = screen.getByRole('button', { name: 'Try again' });
    await waitFor(() => expect(retry).toHaveFocus());
    expect(client.upload).not.toHaveBeenCalled();
  });
  it('unavailable owner credentials and offline readiness use audience-specific actionable copy', async () => {
    const client = mockChatClient();
    client.session.mockRejectedValue(new ChatApiError(401, 'UNAUTHORIZED', 'API key needed.'));
    const view = await load(client, { owner: true });
    expect(screen.getByText('Enter an API key to use Chat.')).toBeVisible();
    view.unmount();
    const online = mockChatClient();
    await load(online);
    fireEvent(window, new Event('offline'));
    expect(screen.getByText('You’re offline. Reconnect to send.')).toBeVisible();
    // The reason stands alone while there is nothing to send; a draft gets an explained Send.
    expect(sendAction()).not.toBeInTheDocument();
    fireEvent.change(messageBox(), { target: { value: 'Offline draft' } });
    const send = sendAction()!;
    expect(send).toHaveAttribute('aria-disabled', 'true');
    expect(send).toHaveAttribute('aria-describedby', 'chat-send-reason');
    fireEvent.click(send);
    fireEvent.click(screen.getByRole('button', { name: 'Check connection' }));
    expect(online.send).not.toHaveBeenCalled();
  });
});

describe('safe per-turn context and transcription disclosure', () => {
  it.each([undefined, 0, 1, 3])(
    'discloses only actual recent-context omission (%s pairs)',
    async (omittedHistoryPairs) => {
      const client = mockChatClient();
      client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
      client.turns.mockResolvedValue([
        {
          ...turn,
          ...(omittedHistoryPairs === undefined
            ? {}
            : { context: { retainedHistoryPairs: 2, omittedHistoryPairs, contextTokens: 4096 } }),
        },
      ]);
      await load(client);
      if (omittedHistoryPairs) {
        expect(
          screen.getByText(
            `${omittedHistoryPairs} earlier ${omittedHistoryPairs === 1 ? 'pair' : 'pairs'} omitted from the recent context to fit this model.`,
          ),
        ).toBeVisible();
      } else expect(screen.queryByText(/omitted from the recent context/)).not.toBeInTheDocument();
      expect(screen.queryByText(/all history|total recall|4096/)).not.toBeInTheDocument();
    },
  );
  it.each(['local', 'cloud'] as const)(
    'labels the %s route pinned to the transcript rather than today’s setting',
    async (route) => {
      const client = mockChatClient();
      client.session.mockResolvedValue({
        ...audioReady,
        voice: {
          ready: true,
          route: route === 'local' ? 'cloud' : 'local',
          cloudFallbackAllowed: false,
          message: 'Current setting differs.',
        },
      });
      client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
      client.turns.mockResolvedValue([
        {
          ...turn,
          input: { kind: 'audio', audioId: turn.id },
          inputTranscript: 'Spoken words',
          voice: {
            ready: true,
            route,
            ...(route === 'cloud' ? { cloudProvider: 'OpenAI' as const } : {}),
            cloudFallbackAllowed: false,
            message: 'Pinned route.',
          },
        },
      ]);
      await load(client);
      expect(
        screen.getByText(
          route === 'local' ? 'Transcribed on this gateway' : 'Transcribed by OpenAI',
        ),
      ).toBeVisible();
    },
  );
});

describe('Fable review regressions', () => {
  it('F1 sends once when a keyboard submit and Send arrive after Done entered finalizing', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    let finish!: () => void;
    media.stopGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    fireEvent.click(doneButton());
    expect(await screen.findByText('Finalizing recording…')).toBeVisible();
    expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument();
    const send = screen.getByRole('button', { name: 'Send message' });
    fireEvent.submit(send.closest('form')!);
    fireEvent.click(send);
    fireEvent.click(doneButton());
    expect(client.send).not.toHaveBeenCalled();
    act(() => finish());
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    expect(client.upload).toHaveBeenCalledOnce();
  });
  it('F2 preserves a route back to the only saved conversation after New chat', async () => {
    const client = mockChatClient();
    client.conversations.mockResolvedValue([
      { ...conversation, lastTurn: 1, title: 'My only conversation' },
    ]);
    client.turns.mockResolvedValue([turn]);
    await load(client, { owner: true });
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    const selector = await screen.findByRole('combobox', { name: 'Conversation' });
    expect(
      within(selector).getByRole('option', { name: /My only conversation/ }),
    ).toBeInTheDocument();
    fireEvent.change(selector, { target: { value: conversation.id } });
    expect(await screen.findByText(turn.response!.reply)).toBeVisible();
    expect(client.createConversation).not.toHaveBeenCalled();
  });
  it('F3 removes a retained frozen segment after an out-of-band retry is definitively refused', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.send
      .mockRejectedValueOnce(new Error('Lost acknowledgement'))
      .mockRejectedValueOnce(new ChatApiError(413, 'REFUSED', 'Not admitted.'));
    client.request.mockRejectedValue(new ChatApiError(404, 'NOT_FOUND', 'Not admitted.'));
    await load(client);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Done recording' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    fireEvent.click(await screen.findByRole('button', { name: 'Check status' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Retry same message' }));
    expect(await screen.findByText('Not admitted.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Remove recording 1' }));
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm delete recording 1',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Voice recordings' })).not.toBeInTheDocument(),
    );
  });
  it('F5 explains an explicit Send held by an app update without upload or admission', async () => {
    const { client } = await load();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Keep me' },
    });
    media.updateLocked = true;
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByRole('group', { name: 'Voice needs attention' })).toHaveTextContent(
      'The app is updating. Try sending again in a moment.',
    );
    expect(client.send).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Keep me');
  });
  it('F6 keeps reload-recovered server audio until explicit Send or confirmed discard', async () => {
    sessionStorage.setItem(
      `${key}.voice-upload`,
      JSON.stringify({
        uploadId: turn.requestId,
        sha256: 'a'.repeat(64),
        caption: 'Kept',
        audio: { id: turn.id, bytes: 50, mimeType: 'audio/wav', expiresAt: turn.createdAt },
      }),
    );
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.audioStatus.mockResolvedValue({
      state: 'ready',
      audio: { id: turn.id, bytes: 50, mimeType: 'audio/wav', expiresAt: turn.createdAt },
    });
    await load(client);
    expect(await screen.findByText('Voice recording ready on the gateway.')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
    expect(client.discardAudio).not.toHaveBeenCalled();
    expect(document.getElementById('chat-voice-draft-reason')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Record voice message' })).toHaveAttribute(
      'aria-describedby',
      'chat-voice-draft-reason',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Discard voice' }));
    expect(client.discardAudio).not.toHaveBeenCalled();
    fireEvent.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm delete voice draft',
      }),
    );
    await waitFor(() => expect(client.discardAudio).toHaveBeenCalledOnce());
    expect(screen.queryByText('Voice recording ready on the gateway.')).not.toBeInTheDocument();
  });
});

it.each(['send-or-remove', 'other-draft', 'wait'] as const)(
  'F4 keeps composer focus and avoids a dead-end Record again for %s',
  async (errorRecovery) => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    if (errorRecovery === 'send-or-remove') {
      await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
      await userEvent.setup().click(doneButton());
    }
    // The message box is replaced while recording, so it is read after capture ends.
    const textarea = messageBox();
    textarea.focus();
    const recorder = media.drafts.get(`${key}/new`)!;
    act(() =>
      recorder.set({
        error: 'Capacity is unavailable. Send it, or remove a recording.',
        errorRecovery,
      }),
    );
    expect(screen.queryByRole('button', { name: 'Record again' })).not.toBeInTheDocument();
    expect(textarea).toHaveFocus();
    if (errorRecovery === 'send-or-remove') {
      fireEvent.keyDown(textarea, { key: 'Enter' });
      await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    }
  },
);
it('H3 leaves WebKit IME keyCode229 confirmation in the composer', async () => {
  const { client } = await load();
  const textarea = screen.getByRole('textbox', { name: 'Message' });
  fireEvent.change(textarea, { target: { value: '候補' } });
  fireEvent.keyDown(textarea, { key: 'Enter', keyCode: 229, isComposing: false });
  expect(client.send).not.toHaveBeenCalled();
  expect(textarea).toHaveValue('候補');
  expect(textarea).toHaveAttribute('enterkeyhint', 'send');
});
it('H6 replaces a known retired upload only after confirmation and a later explicit Send', async () => {
  const client = mockChatClient();
  client.session.mockResolvedValue(audioReady);
  client.upload
    .mockRejectedValueOnce(new Error('Lost upload acknowledgement'))
    .mockResolvedValue({ id: turn.id, bytes: 3, mimeType: 'audio/wav', expiresAt: turn.createdAt });
  client.audioStatus.mockResolvedValue({ state: 'retired' });
  await load(client);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
  await userEvent.setup().click(screen.getByRole('button', { name: 'Done recording' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
    target: { value: 'Caption' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  expect(await screen.findByRole('button', { name: 'Use kept recording' })).toBeVisible();
  // Kept voice is still content: Send stays, unavailable and described by the actual recovery.
  const retiredSend = screen.getByRole('button', { name: 'Send message' });
  expect(retiredSend).toHaveAttribute('aria-disabled', 'true');
  expect(retiredSend).toHaveAttribute('aria-describedby', 'chat-voice-recovery-reason');
  expect(document.getElementById('chat-voice-recovery-reason')).toHaveTextContent(
    'Confirm Use kept recording before sending it as a new message.',
  );
  fireEvent.click(retiredSend);
  expect(client.upload).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Use kept recording' }));
  expect(client.upload).toHaveBeenCalledOnce();
  fireEvent.click(
    within(screen.getByRole('alertdialog')).getByRole('button', {
      name: 'Confirm delete expired upload',
    }),
  );
  await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  expect(screen.getByRole('list', { name: 'Voice recordings' })).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Caption');
  expect(client.send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
  expect(client.upload.mock.calls[0]![1].uploadId).not.toBe(
    client.upload.mock.calls[1]![1].uploadId,
  );
});

it('sends a reload-recovered ready recording explicitly without recapturing or uploading it again', async () => {
  const audio = { id: turn.id, bytes: 50, mimeType: 'audio/wav', expiresAt: turn.createdAt };
  sessionStorage.setItem(key, JSON.stringify({ draft: 'Kept caption' }));
  sessionStorage.setItem(
    `${key}.voice-upload`,
    JSON.stringify({
      uploadId: turn.requestId,
      sha256: 'a'.repeat(64),
      caption: 'Kept caption',
      audio,
    }),
  );
  const client = mockChatClient();
  client.session.mockResolvedValue(audioReady);
  client.audioStatus.mockResolvedValue({ state: 'ready', audio });
  await load(client);
  expect(await screen.findByText('Voice recording ready on the gateway.')).toBeVisible();
  expect(client.send).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
  await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
  expect(client.send.mock.calls[0]![1].input).toEqual({
    kind: 'audio',
    audioId: audio.id,
    caption: 'Kept caption',
  });
  expect(client.upload).not.toHaveBeenCalled();
  expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('');
});

describe('root browser review regressions', () => {
  it('R1 never invokes owner model observation in a peripheral Chat surface', async () => {
    const ownerSummary = vi.fn(() => <span>Owner-only published model</span>);
    await load(mockChatClient(), { ownerSummary });
    expect(ownerSummary).not.toHaveBeenCalled();
    expect(screen.queryByText('Owner-only published model')).not.toBeInTheDocument();
  });
  it('R2 clears the previous reply live announcement on intentional New chat and conversation selection', async () => {
    const client = mockChatClient();
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1, title: 'Saved chat' }]);
    await load(client, { owner: true });
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Hello' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByText(turn.response!.reply)).toBeVisible();
    const newChat = await waitFor(() => {
      const button = screen.getByRole('button', { name: 'New chat' });
      expect(button).toBeEnabled();
      return button;
    });
    const replyStatus = screen.getByText(`Reply: ${turn.response!.reply}`, {
      selector: '[role="status"][aria-live="polite"]',
    });
    expect(screen.getAllByRole('status')).toContain(replyStatus);
    fireEvent.click(newChat);
    expect(await screen.findByRole('heading', { name: 'What’s the move?' })).toBeVisible();
    expect(replyStatus).toBeInTheDocument();
    expect(replyStatus).toBeEmptyDOMElement();
    client.turns.mockResolvedValue([turn]);
    fireEvent.change(screen.getByRole('combobox', { name: 'Conversation' }), {
      target: { value: conversation.id },
    });
    expect(await screen.findByText(turn.response!.reply)).toBeVisible();
    expect(replyStatus).toBeInTheDocument();
    expect(replyStatus).toBeEmptyDOMElement();
  });
  it('R2 keeps uncertain admission recovery intact when New chat is blocked', async () => {
    sessionStorage.setItem(
      key,
      JSON.stringify({
        draft: 'Next draft',
        pending: {
          conversationId: conversation.id,
          request: { requestId: turn.requestId, input: turn.input },
        },
      }),
    );
    const client = mockChatClient();
    client.request.mockRejectedValue(new ChatApiError(404, 'NOT_FOUND', 'Not admitted.'));
    await load(client, { owner: true });
    const newChat = screen.getByRole('button', { name: 'New chat' });
    expect(newChat).toBeDisabled();
    fireEvent.click(newChat);
    expect(screen.getByRole('button', { name: 'Check status' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Next draft');
    expect(client.send).not.toHaveBeenCalled();
    expect(client.createConversation).not.toHaveBeenCalled();
  });
  it('R3 shows one Sending status during a normal held POST and no uncertain-ack wording', async () => {
    const client = mockChatClient();
    let finish!: () => void;
    client.send.mockImplementation(
      (conversationId, request) =>
        new Promise((resolve) => {
          finish = () =>
            resolve({
              ...turn,
              conversationId,
              requestId: request.requestId,
              input: request.input,
            });
        }),
    );
    await load(client);
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Hello' },
    });
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Message' }), { key: 'Enter' });
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    expect(screen.getAllByText('Sending…')).toHaveLength(1);
    expect(screen.queryByText('Checking what happened…')).not.toBeInTheDocument();
    act(() => finish());
    expect(await screen.findByText(turn.response!.reply)).toBeVisible();
    expect(screen.queryByText('Sending…')).not.toBeInTheDocument();
  });
  it('R3 reserves one Checking status for a lost acknowledgement', async () => {
    const client = mockChatClient();
    client.send.mockRejectedValue(new Error('Lost acknowledgement'));
    client.request.mockRejectedValue(new ChatApiError(404, 'NOT_FOUND', 'Not admitted.'));
    await load(client);
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Hello' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    expect(await screen.findByText('Checking what happened…')).toBeVisible();
    expect(screen.getAllByText('Checking what happened…')).toHaveLength(1);
    expect(screen.queryByText('Sending…')).not.toBeInTheDocument();
    expect(client.send).toHaveBeenCalledOnce();
  });
});

describe('final Fable source follow-ups', () => {
  it('N2 keeps Done and a queueing Send available when a focus refresh brings in an active turn during capture', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    await load(client);
    const recorder = media.drafts.get(`${key}/${conversation.id}`)!;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    const active = { ...turn, runStatus: 'running' as const, response: undefined };
    client.turns.mockResolvedValue([active]);
    client.request.mockResolvedValue(active);
    fireEvent.focus(window);
    await screen.findByRole('button', { name: 'Cancel request' });
    const stop = doneButton();
    expect(stop).toHaveAttribute('aria-disabled', 'false');
    expect(stop).not.toHaveAttribute('aria-describedby');
    expect(screen.getByRole('button', { name: 'Discard recording' })).toBeEnabled();
    // An active request no longer blocks this capture: Send would queue it behind that request.
    const send = screen.getByRole('button', { name: 'Send message' });
    expect(send).toHaveAttribute('aria-disabled', 'false');
    expect(send).not.toHaveAttribute('aria-describedby');
    fireEvent.click(stop);
    expect(await screen.findByRole('list', { name: 'Voice recordings' })).toBeVisible();
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus();
    const mic = screen.getByRole('button', { name: 'Add more voice' });
    expect(mic).toHaveAttribute('aria-disabled', 'false');
    expect(mic).not.toHaveAttribute('aria-describedby');
    expect(sendAction()).toHaveAttribute('aria-disabled', 'false');
    expect(recorder.start).toHaveBeenCalledOnce();
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
  });
  it('N2 keeps finalizing Stop idempotent after an incoming active turn', async () => {
    let finish!: () => void;
    media.stopGate = new Promise((resolve) => {
      finish = resolve;
    });
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    await load(client);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    fireEvent.click(doneButton());
    await screen.findByText('Finalizing recording…');
    client.turns.mockResolvedValue([{ ...turn, runStatus: 'running', response: undefined }]);
    fireEvent.focus(window);
    await screen.findByRole('button', { name: 'Cancel request' });
    const stop = doneButton();
    // Done reports finalizing as aria-disabled; it stays clickable and idempotent.
    expect(stop).toHaveAttribute('aria-disabled', 'true');
    expect(stop).not.toHaveAttribute('aria-describedby');
    expect(screen.getByRole('button', { name: 'Discard recording' })).toBeEnabled();
    fireEvent.click(stop);
    await act(async () => {
      finish();
      await Promise.resolve();
    });
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(1);
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
  });
  it('N4 gives discard-and-record guidance after reload when a missing upload has no local audio', async () => {
    sessionStorage.setItem(
      `${key}.voice-upload`,
      JSON.stringify({ uploadId: turn.requestId, sha256: 'a'.repeat(64), caption: 'Kept caption' }),
    );
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.audioStatus.mockRejectedValue(new ChatApiError(404, 'NOT_FOUND', 'No upload.'));
    await load(client);
    expect(
      screen.getByText('The local recording is unavailable after this app reloaded.'),
    ).toBeVisible();
    expect(screen.getByRole('group', { name: 'Voice upload needs attention' })).toHaveTextContent(
      'The gateway did not accept this upload. Discard this voice draft, then record again.',
    );
    expect(screen.queryByText(/Send again while your recording/)).not.toBeInTheDocument();
    expect(client.audioStatus).toHaveBeenCalledOnce();
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem(`${key}.voice-upload`)!)).toMatchObject({
      uploadId: turn.requestId,
      caption: 'Kept caption',
    });
  });
  it('N4 keeps explicit Send-again guidance when the missing upload still has retained local audio', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.upload.mockRejectedValue(new Error('lost acknowledgement'));
    client.audioStatus.mockRejectedValue(new ChatApiError(404, 'NOT_FOUND', 'No upload.'));
    await load(client);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Done recording' }));
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() =>
      expect(screen.getByRole('group', { name: 'Voice upload needs attention' })).toHaveTextContent(
        'The gateway did not accept this upload. Send again while your recording is still in this open app.',
      ),
    );
    expect(screen.getByRole('list', { name: 'Voice recordings' })).toBeVisible();
    expect(
      screen.queryByText('The local recording is unavailable after this app reloaded.'),
    ).not.toBeInTheDocument();
    expect(client.upload).toHaveBeenCalledOnce();
    expect(client.send).not.toHaveBeenCalled();
  });
});

describe('#623 default voice-message composer', () => {
  it('keeps the microphone left of the message box, hidden for any text including whitespace and restored when empty', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    const user = userEvent.setup();
    const textarea = messageBox();
    const record = screen.getByRole('button', { name: 'Record voice message' });
    expect(record.parentElement).toBe(textarea.parentElement);
    expect(follows(record, textarea)).toBe(true);
    // Nothing to send yet: no Send at all, and the message box ends the row.
    expect(sendAction()).not.toBeInTheDocument();
    expect(textarea.parentElement!.lastElementChild).toBe(textarea);
    await user.type(textarea, ' ');
    expect(micButton()).not.toBeInTheDocument();
    expect(sendAction()).not.toBeInTheDocument();
    expect(textarea).toHaveFocus();
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea).toHaveValue(' ');
    await user.clear(textarea);
    const restored = screen.getByRole('button', { name: 'Record voice message' });
    expect(follows(restored, textarea)).toBe(true);
    expect(textarea).toHaveFocus();
    for (const value of ['\n', '\t', ' \n\t ', 'Hi']) {
      fireEvent.change(textarea, { target: { value } });
      expect(micButton()).not.toBeInTheDocument();
      // Only text beyond whitespace is sendable.
      if (value.trim()) expect(sendAction()).toHaveAttribute('aria-disabled', 'false');
      else expect(sendAction()).not.toBeInTheDocument();
      fireEvent.change(textarea, { target: { value: '' } });
      expect(sendAction()).not.toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Record voice message' })).toBeVisible();
    }
    expect(client.send).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
  });
  it('shows Send after the message box only for real text, keeping the box and its focus while typing and erasing', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    const user = userEvent.setup();
    const textarea = messageBox();
    const row = textarea.parentElement!;
    await user.click(textarea);
    await user.keyboard('Hi');
    const send = sendAction()!;
    expect(send).toBeVisible();
    expect(send).toHaveAttribute('aria-disabled', 'false');
    expect(send).not.toHaveAttribute('aria-describedby');
    expect(row.lastElementChild).toBe(send);
    expect(follows(textarea, send)).toBe(true);
    expect(micButton()).not.toBeInTheDocument();
    expect(messageBox()).toBe(textarea);
    expect(textarea).toHaveFocus();
    await user.keyboard('{Backspace}');
    expect(sendAction()).toBe(send);
    await user.keyboard('{Backspace}');
    // Erasing removes Send and restores the microphone; the same message box keeps focus and no
    // other action takes Send's place at the end of the row.
    expect(sendAction()).not.toBeInTheDocument();
    expect(row.firstElementChild).toBe(
      screen.getByRole('button', { name: 'Record voice message' }),
    );
    expect(row.lastElementChild).toBe(textarea);
    expect(messageBox()).toBe(textarea);
    expect(textarea).toHaveFocus();
    await user.keyboard('Hi');
    await user.tab();
    expect(sendAction()).toHaveFocus();
    expect(client.send).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
  });
  it('hands focus to the message box when a keyboard-activated successful Send leaves with its text', async () => {
    const { client } = await load();
    const user = userEvent.setup();
    await user.click(messageBox());
    await user.keyboard('Hello');
    await user.tab();
    const send = sendAction()!;
    expect(send).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByText(turn.response!.reply)).toBeVisible();
    expect(client.send).toHaveBeenCalledOnce();
    await waitFor(() => expect(sendAction()).not.toBeInTheDocument());
    await waitFor(() => expect(messageBox()).toHaveFocus());
    expect(messageBox()).toHaveValue('');
    // A repeated Enter lands in the empty message box: nothing else took Send's place.
    await user.keyboard('{Enter}');
    expect(client.send).toHaveBeenCalledOnce();
    expect(messageBox()).toHaveValue('');
    expect(messageBox().parentElement!.lastElementChild).toBe(messageBox());
  });
  it('keeps an explained Send while a voice message is in flight, then removes it and returns focus to the message box', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    let uploaded!: () => void;
    client.upload.mockImplementation(
      () =>
        new Promise((resolve) => {
          uploaded = () =>
            resolve({ id: turn.id, bytes: 3, mimeType: 'audio/wav', expiresAt: turn.createdAt });
        }),
    );
    await load(client);
    const user = userEvent.setup();
    expect(sendAction()).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Record voice message' }));
    // A capture in progress is sendable: Send waits, ready, to the right of Done.
    expect(sendAction()).toHaveAttribute('aria-disabled', 'false');
    expect(follows(doneButton(), sendAction()!)).toBe(true);
    await user.click(doneButton());
    await waitFor(() => expect(messageBox()).toHaveFocus());
    const send = sendAction()!;
    expect(send).toHaveAttribute('aria-disabled', 'false');
    send.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(client.upload).toHaveBeenCalledOnce());
    expect(sendAction()).toBe(send);
    expect(send).toHaveFocus();
    expect(send).toHaveAttribute('aria-disabled', 'true');
    expect(send).toHaveAttribute('aria-describedby', 'chat-send-reason');
    expect(document.getElementById('chat-send-reason')).toHaveTextContent('Sending…');
    // Repeated activation while in flight neither sends again nor moves focus.
    await user.keyboard('{Enter}');
    expect(client.upload).toHaveBeenCalledOnce();
    expect(send).toHaveFocus();
    await act(async () => {
      uploaded();
      await Promise.resolve();
    });
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    await waitFor(() => expect(sendAction()).not.toBeInTheDocument());
    await waitFor(() => expect(messageBox()).toHaveFocus());
    expect(screen.queryByRole('list', { name: 'Voice recordings' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Record voice message' })).toBeVisible();
    expect(client.upload).toHaveBeenCalledOnce();
  });
  it('replaces the microphone and message box with the × opener, the existing level and Done', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    const recorder = media.drafts.get(`${key}/new`)!;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    const group = screen.getByRole('group', { name: 'Voice recording' });
    const discard = within(group).getByRole('button', { name: 'Discard recording' });
    const done = within(group).getByRole('button', { name: 'Done recording' });
    await waitFor(() => expect(done).toHaveFocus());
    expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument();
    expect(micButton()).not.toBeInTheDocument();
    expect(discard.textContent).toBe('');
    expect(discard).toHaveAttribute('aria-haspopup', 'dialog');
    expect(discard).toBeEnabled();
    expect(done).toHaveAttribute('aria-disabled', 'false');
    expect(follows(discard, done)).toBe(true);
    expect(follows(group, screen.getByRole('button', { name: 'Send message' }))).toBe(true);
    expect(screen.getByText('Recording 0:00 / 2:00')).toHaveAttribute('role', 'status');
    const level = group.querySelector<HTMLElement>('.voice-level')!;
    expect(level).toHaveAttribute('aria-hidden', 'true');
    expect(level.style.getPropertyValue('--voice-level')).toBe('0');
    act(() => recorder.set({ level: 0.25 }));
    expect(level.style.getPropertyValue('--voice-level')).toBe('0.5');
    act(() => recorder.set({ level: 0.64 }));
    expect(level.style.getPropertyValue('--voice-level')).toBe('0.8');
    expect(screen.queryByText(/0\.8/)).not.toBeInTheDocument();
    let finish!: () => void;
    media.stopGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    fireEvent.click(done);
    expect(await screen.findByText('Finalizing recording…')).toBeVisible();
    expect(level.style.getPropertyValue('--voice-level')).toBe('0');
    expect(done).toHaveAttribute('aria-disabled', 'true');
    await act(async () => {
      finish();
      await media.stopGate;
    });
    expect(screen.queryByRole('group', { name: 'Voice recording' })).not.toBeInTheDocument();
    await waitFor(() => expect(messageBox()).toHaveFocus());
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Add more voice' })).toBeVisible();
    expect(recorder.discard).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
  });
  it.each([
    [0, 'Discard recording', 'recording', 'This stops recording and keeps nothing from it.'],
    [
      1,
      'Discard voice draft',
      'voice draft',
      'This stops recording and removes every recording in this draft, including the one you made earlier.',
    ],
    [
      3,
      'Discard voice draft',
      'voice draft',
      'This stops recording and removes every recording in this draft, including the 3 you made earlier.',
    ],
  ] as const)(
    'names %i earlier clips in the × confirmation, and Keep loses none of them',
    async (clips, opener, name, consequence) => {
      const client = mockChatClient();
      client.session.mockResolvedValue(audioReady);
      await load(client);
      const recorder = media.drafts.get(`${key}/new`)!;
      const user = userEvent.setup();
      for (let clip = 0; clip < clips; clip++) await recordClip(user);
      await user.click(micButton()!);
      recorder.stop.mockClear();
      await user.click(screen.getByRole('button', { name: opener }));
      const dialog = screen.getByRole('alertdialog', { name: `Delete “${name}”?` });
      expect(dialog).toHaveTextContent(`${consequence} It does not submit a message.`);
      expect(dialog).toHaveTextContent('This cannot be undone.');
      const keep = within(dialog).getByRole('button', { name: 'Keep' });
      expect(keep).toHaveFocus();
      await user.click(keep);
      expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
      expect(recorder.stop).not.toHaveBeenCalled();
      expect(recorder.discard).not.toHaveBeenCalled();
      expect(recorder.getSnapshot()).toMatchObject({ status: 'recording' });
      expect(recorder.getSnapshot().segments).toHaveLength(clips);
      await user.click(doneButton());
      expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(
        clips + 1,
      );
      expect(client.upload).not.toHaveBeenCalled();
      expect(client.send).not.toHaveBeenCalled();
    },
  );
  it('closes the × confirmation on Escape without finishing capture, and discards the whole draft only once confirmed', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    const recorder = media.drafts.get(`${key}/new`)!;
    const user = userEvent.setup();
    await recordClip(user);
    await recordClip(user);
    fireEvent.change(messageBox(), { target: { value: 'Caption' } });
    expect(micButton()).not.toBeInTheDocument();
    fireEvent.change(messageBox(), { target: { value: '' } });
    await user.click(screen.getByRole('button', { name: 'Add more voice' }));
    recorder.stop.mockClear();
    await user.click(screen.getByRole('button', { name: 'Discard voice draft' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete “voice draft”?' });
    expect(dialog).toHaveTextContent('including the 2 you made earlier');
    const escape = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    fireEvent(within(dialog).getByRole('button', { name: 'Keep' }), escape);
    expect(escape.defaultPrevented).toBe(false);
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(recorder.stop).not.toHaveBeenCalled();
    expect(recorder.discard).not.toHaveBeenCalled();
    expect(doneButton()).toBeInTheDocument();
    expect(recorder.getSnapshot().segments).toHaveLength(2);
    await user.click(screen.getByRole('button', { name: 'Discard voice draft' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm delete voice draft',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(recorder.cancel).toBe(recorder.discard);
    expect(recorder.discard).toHaveBeenCalledOnce();
    expect(recorder.stop).not.toHaveBeenCalled();
    expect(screen.queryByRole('group', { name: 'Voice recording' })).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Voice recordings' })).not.toBeInTheDocument();
    expect(screen.queryByText(/reloading or closing loses them/)).not.toBeInTheDocument();
    await waitFor(() => expect(messageBox()).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Record voice message' })).toBeVisible();
    expect(sendAction()).not.toBeInTheDocument();
    fireEvent.keyDown(messageBox(), { key: 'Enter' });
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
    expect(client.discardAudio).not.toHaveBeenCalled();
  });
  it('drops a clip still finalizing when × is confirmed and never sends the discarded capture', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    const recorder = media.drafts.get(`${key}/new`)!;
    const user = userEvent.setup();
    await recordClip(user);
    await user.click(screen.getByRole('button', { name: 'Add more voice' }));
    let finish!: () => void;
    media.stopGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    fireEvent.click(doneButton());
    expect(await screen.findByText('Finalizing recording…')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Discard voice draft' }));
    await user.click(
      within(screen.getByRole('alertdialog')).getByRole('button', {
        name: 'Confirm delete voice draft',
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole('group', { name: 'Voice recording' })).not.toBeInTheDocument(),
    );
    await act(async () => {
      finish();
      await media.stopGate;
    });
    expect(recorder.getSnapshot()).toMatchObject({ status: 'idle', segments: [] });
    expect(screen.queryByRole('list', { name: 'Voice recordings' })).not.toBeInTheDocument();
    // Nothing is left to send, so there is no Send to activate.
    expect(sendAction()).not.toBeInTheDocument();
    fireEvent.keyDown(messageBox(), { key: 'Enter' });
    expect(recorder.freeze).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
  });
  it('finishes capture on Escape inside the active composer only', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    const recorder = media.drafts.get(`${key}/new`)!;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    fireEvent.keyDown(document.body, { key: 'Escape' });
    fireEvent.keyDown(doneButton(), { key: 'Escape', isComposing: true });
    expect(recorder.stop).not.toHaveBeenCalled();
    expect(screen.getByRole('group', { name: 'Voice recording' })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Send message' }), { key: 'Escape' });
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(await screen.findByRole('list', { name: 'Voice recordings' })).toBeVisible();
    await waitFor(() => expect(messageBox()).toHaveFocus());
    fireEvent.keyDown(messageBox(), { key: 'Escape' });
    expect(recorder.stop).toHaveBeenCalledOnce();
    expect(recorder.discard).not.toHaveBeenCalled();
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(1);
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
  });
  it('moves focus only away from controls the swap removed', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    const user = userEvent.setup();
    screen.getByRole('button', { name: 'Record voice message' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(doneButton()).toHaveFocus());
    await user.keyboard('{Enter}');
    await waitFor(() => expect(messageBox()).toHaveFocus());
    screen.getByRole('button', { name: 'Add more voice' }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(doneButton()).toHaveFocus());
    const send = screen.getByRole('button', { name: 'Send message' });
    send.focus();
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() =>
      expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(2),
    );
    expect(send).toHaveFocus();
    expect(messageBox()).not.toHaveFocus();
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
  });
  it('locks × while Send finalizes the active clip, then sends every clip once', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    const recorder = media.drafts.get(`${key}/new`)!;
    const user = userEvent.setup();
    await recordClip(user);
    await user.click(screen.getByRole('button', { name: 'Add more voice' }));
    let finish!: () => void;
    media.stopGate = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const send = screen.getByRole('button', { name: 'Send message' });
    fireEvent.click(send);
    fireEvent.click(send);
    expect(await screen.findByText('Finalizing recording…')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Discard voice draft' })).toBeDisabled();
    expect(doneButton()).toHaveAttribute('aria-disabled', 'true');
    expect(recorder.freeze).toHaveBeenCalledOnce();
    expect(client.upload).not.toHaveBeenCalled();
    act(() => finish());
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    expect(client.upload).toHaveBeenCalledOnce();
    await expect(recorder.freeze.mock.results[0]!.value).resolves.toHaveProperty(
      'segments.length',
      2,
    );
    expect(client.send.mock.calls[0]![1].input).toMatchObject({ kind: 'audio' });
    expect(client.send.mock.calls[0]![1].input).not.toHaveProperty('caption');
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Voice recordings' })).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(messageBox()).toHaveFocus());
  });
  it('keeps earlier clips and focus in the composer when Done cannot finalize, then records again', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    await load(client);
    const user = userEvent.setup();
    await recordClip(user);
    await user.click(screen.getByRole('button', { name: 'Add more voice' }));
    media.stopFailure =
      'The microphone did not confirm the final words. The last recording was not saved. Record again.';
    await user.click(doneButton());
    const notice = await screen.findByRole('group', { name: 'Voice needs attention' });
    expect(notice).toHaveTextContent('The last recording was not saved.');
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(1);
    const composer = screen.getByRole('button', { name: 'Send message' }).closest('form')!;
    await waitFor(() => expect(composer).toContainElement(document.activeElement as HTMLElement));
    expect(client.upload).not.toHaveBeenCalled();
    media.stopFailure = undefined;
    await user.click(within(composer).getByRole('button', { name: 'Record again' }));
    expect(screen.queryByRole('group', { name: 'Voice needs attention' })).not.toBeInTheDocument();
    await user.click(doneButton());
    expect(screen.getByRole('list', { name: 'Voice recordings' }).children).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    expect(client.upload).toHaveBeenCalledOnce();
  });
});

describe('custom-loop voice caption guidance', () => {
  it.each([true, false])(
    'shows audience-safe configured-by-loop responsibility only beside a voice draft (owner=%s)',
    async (owner) => {
      const message = owner
        ? 'Configured by a custom loop. Its normalizer controls how transcripts and typed captions are combined.'
        : 'Configured by the gateway loop. Ask the owner whether its normalizer combines typed captions with audio.';
      const client = mockChatClient();
      client.session.mockResolvedValue({
        ...audioReady,
        readiness: { text: { ready: true }, audio: { ready: true, message } },
      });
      await load(client, { owner });
      expect(screen.queryByText(message)).not.toBeInTheDocument();
      await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
      await userEvent.setup().click(screen.getByRole('button', { name: 'Done recording' }));
      expect(screen.getByText(message)).toBeVisible();
      expect(screen.getByRole('textbox', { name: 'Message' })).toBeEnabled();
    },
  );
  it.each(['local', 'cloud'] as const)(
    'does not add custom-normalizer guidance to a built-in %s route',
    async (route) => {
      const message = 'Custom normalizer responsibility text';
      const client = mockChatClient();
      client.session.mockResolvedValue({
        ...audioReady,
        readiness: { text: { ready: true }, audio: { ready: true, message } },
        voice: {
          ready: true,
          route,
          ...(route === 'cloud' ? { cloudProvider: 'OpenAI' as const } : {}),
          cloudFallbackAllowed: false,
          message: 'Configured built-in voice route.',
        },
      });
      await load(client);
      await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
      await userEvent.setup().click(screen.getByRole('button', { name: 'Done recording' }));
      expect(screen.queryByText(message)).not.toBeInTheDocument();
      expect(screen.getByText(/Configured built-in voice route/)).toBeVisible();
    },
  );
});

describe('shared notice ownership in Chat', () => {
  function channel(politeness: 'polite' | 'assertive') {
    const element = document.querySelector<HTMLElement>(
      `[data-notice-announcer] [data-notice-channel="${politeness}"]`,
    );
    if (!element) throw new Error('No shared notice announcer.');
    return element;
  }

  it('closes only rejected-send prose, retains recovery and the draft, and shows a fresh same-text result', async () => {
    const client = mockChatClient();
    client.send.mockRejectedValue(new ChatApiError(413, 'REFUSED', 'Shorten this message.'));
    const view = await load(client);
    render(
      <>
        <NoticeAnnouncer />
        <NoticeAnnouncer />
      </>,
    );
    const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
    fireEvent.change(textarea, { target: { value: 'Private command caption' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    const notice = await screen.findByRole('group', { name: 'Chat needs attention' });
    await waitFor(() => expect(channel('assertive')).toHaveTextContent('Shorten this message.'));
    expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
    expect(channel('assertive').children).toHaveLength(1);
    expect(channel('assertive')).not.toHaveTextContent('Private command caption');
    expect(notice).not.toHaveAttribute('aria-live');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    const firstAnnouncement = channel('assertive').firstElementChild;
    await waitFor(() => expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled());
    const saved = sessionStorage.getItem(key);
    const guardCalls = vi.mocked(setChatSubmissionUnresolved).mock.calls.length;
    const reads = client.session.mock.calls.length;
    textarea.focus();
    textarea.setSelectionRange(2, 8);
    fireEvent.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: 'Chat needs attention' })).not.toBeInTheDocument();
    expect(channel('assertive')).toBeEmptyDOMElement();
    expect(channel('polite')).toBeEmptyDOMElement();
    expect(textarea).toHaveFocus();
    expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([2, 8]);
    expect(textarea).toHaveValue('Private command caption');
    expect(sessionStorage.getItem(key)).toBe(saved);
    expect(vi.mocked(setChatSubmissionUnresolved).mock.calls).toHaveLength(guardCalls);
    expect(client.session).toHaveBeenCalledTimes(reads);
    expect(client.send).toHaveBeenCalledOnce();
    expect(client.request).not.toHaveBeenCalled();
    expect(client.cancel).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.discardAudio).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeEnabled();
    expect(
      screen.getByText('Your draft is kept. You can edit it and try again when Chat is ready.'),
    ).toBeVisible();
    view.rerender(
      <ChatSurface client={client} storageKey={key} headerActions={<span>Same chat</span>} />,
    );
    expect(screen.queryByRole('group', { name: 'Chat needs attention' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('group', { name: 'Chat needs attention' })).toBeVisible();
    await waitFor(() => expect(channel('assertive').firstElementChild).not.toBe(firstAnnouncement));
    expect(channel('assertive').children).toHaveLength(1);
    expect(client.send).toHaveBeenCalledTimes(2);
    expect(client.send.mock.calls[1]![1].requestId).toBe(client.send.mock.calls[0]![1].requestId);
    expect(screen.queryByText(/notice dismissed|suggestion dismissed/i)).not.toBeInTheDocument();
  });

  it('keeps pending command recovery after dismissal and background checking, without replay or new identity', async () => {
    sessionStorage.setItem(
      key,
      JSON.stringify({
        draft: 'Next private draft',
        pending: {
          conversationId: conversation.id,
          request: { requestId: turn.requestId, input: turn.input },
        },
      }),
    );
    const client = mockChatClient();
    client.request.mockRejectedValue(new ChatApiError(404, 'NOT_FOUND', 'Not admitted.'));
    const view = await load(client);
    const notice = screen.getByRole('group', { name: 'Chat needs attention' });
    const persisted = sessionStorage.getItem(key);
    fireEvent.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.getByRole('button', { name: 'Check status' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Retry same message' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Send message' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByText(/This message has not been confirmed/)).toBeVisible();
    expect(sessionStorage.getItem(key)).toBe(persisted);
    const reads = client.request.mock.calls.length;
    view.rerender(
      <ChatSurface client={client} storageKey={key} headerActions={<span>Same recovery</span>} />,
    );
    fireEvent.focus(window);
    await waitFor(() => expect(client.request).toHaveBeenCalledTimes(reads + 1));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check status' })).toBeEnabled());
    expect(screen.queryByRole('group', { name: 'Chat needs attention' })).not.toBeInTheDocument();
    expect(client.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
    const checked = await screen.findByRole('group', { name: 'Chat needs attention' });
    fireEvent.click(within(checked).getByRole('button', { name: 'Dismiss notice' }));
    expect(client.send).not.toHaveBeenCalled();
    // The composition root increments this key for an explicit Check connection action.
    view.rerender(<ChatSurface client={client} storageKey={key} sessionRefreshKey={1} />);
    const ownerChecked = await screen.findByRole('group', { name: 'Chat needs attention' });
    fireEvent.click(within(ownerChecked).getByRole('button', { name: 'Dismiss notice' }));
    expect(client.send).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry same message' }));
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    expect(client.send.mock.calls[0]).toEqual([
      conversation.id,
      { requestId: turn.requestId, input: turn.input },
    ]);
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Next private draft');
  });

  it('retains a dismissed outage through failed passive reads and admits a new episode only after recovery', async () => {
    const client = mockChatClient();
    const failure = new ChatApiError(503, 'BUSY', 'Gateway unavailable.');
    client.session.mockRejectedValue(failure);
    await load(client);
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Chat needs attention' })).getByRole('button', {
        name: 'Dismiss notice',
      }),
    );
    fireEvent.focus(window);
    await waitFor(() => expect(client.session).toHaveBeenCalledTimes(2));
    await act(() => Promise.resolve());
    expect(screen.queryByRole('group', { name: 'Chat needs attention' })).not.toBeInTheDocument();
    client.session.mockResolvedValue(session);
    fireEvent.focus(window);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument(),
    );
    client.session.mockRejectedValue(failure);
    fireEvent.focus(window);
    expect(await screen.findByRole('group', { name: 'Chat needs attention' })).toHaveTextContent(
      'Gateway unavailable.',
    );
    expect(client.send).not.toHaveBeenCalled();
    expect(client.createConversation).not.toHaveBeenCalled();
  });

  it('keeps a recorder episode dismissed across fresh snapshots and conversation redisplay, then shows a new explicit failure', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    const other = { ...conversation, id: turn.id, lastTurn: 1, title: 'Other' };
    client.conversations.mockResolvedValue([
      { ...conversation, lastTurn: 1, title: 'First' },
      other,
    ]);
    await load(client);
    const recorder = media.drafts.get(`${key}/${conversation.id}`)!;
    const textarea = screen.getByRole('textbox', { name: 'Message' });
    textarea.focus();
    act(() => recorder.set({ error: 'No microphone found.', errorRecovery: 'retry' }));
    const notice = screen.getByRole('group', { name: 'Voice needs attention' });
    const retry = screen.getByRole('button', { name: 'Record again' });
    expect(retry).toHaveFocus();
    const close = within(notice).getByRole('button', { name: 'Dismiss notice' });
    close.focus();
    fireEvent.click(close);
    expect(retry).toHaveFocus();
    expect(screen.getByRole('group', { name: 'Voice recovery' })).toBeVisible();
    act(() => recorder.set({ totalDurationMs: 1000 }));
    expect(screen.queryByRole('group', { name: 'Voice needs attention' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^Other / }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Record again' })).not.toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole('button', { name: /^First / }));
    expect(await screen.findByRole('button', { name: 'Record again' })).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Voice needs attention' })).not.toBeInTheDocument();
    recorder.start.mockImplementationOnce(() => {
      recorder.set({ error: 'No microphone found.', errorRecovery: 'retry' });
      return Promise.resolve();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Record again' }));
    expect(await screen.findByRole('group', { name: 'Voice needs attention' })).toHaveTextContent(
      'No microphone found.',
    );
    expect(recorder.start).toHaveBeenCalledOnce();
    expect(recorder.discard).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
    expect(client.upload).not.toHaveBeenCalled();
  });

  it('closes the one upload warning without replacing, discarding or thawing its kept command', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.upload.mockRejectedValue(new Error('Acknowledgement lost'));
    client.audioStatus.mockResolvedValue({ state: 'retired' });
    await load(client);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Done recording' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Secret caption stays local' },
    });
    const recorder = media.drafts.get(`${key}/new`)!;
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    const notice = await screen.findByRole('group', { name: 'Voice upload needs attention' });
    expect(screen.getAllByText('This uploaded recording expired. Record again.')).toHaveLength(1);
    render(<NoticeAnnouncer />);
    await waitFor(() => expect(channel('assertive').children).toHaveLength(1));
    expect(channel('assertive')).not.toHaveTextContent('Secret caption stays local');
    expect(channel('assertive')).not.toHaveTextContent('blob:preview');
    expect(channel('assertive')).not.toHaveTextContent(client.upload.mock.calls[0]![1].sha256);
    expect(channel('assertive')).not.toHaveTextContent(client.upload.mock.calls[0]![1].uploadId);
    const saved = sessionStorage.getItem(`${key}.voice-upload`);
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Use kept recording' })).toBeEnabled(),
    );
    const thawCalls = recorder.thaw.mock.calls.length;
    const stopCalls = recorder.stop.mock.calls.length;
    const guardCalls = vi.mocked(setChatSubmissionUnresolved).mock.calls.length;
    const close = within(notice).getByRole('button', { name: 'Dismiss notice' });
    close.focus();
    fireEvent.click(close);
    expect(
      screen.queryByRole('group', { name: 'Voice upload needs attention' }),
    ).not.toBeInTheDocument();
    expect(channel('assertive')).toBeEmptyDOMElement();
    expect(screen.getByRole('button', { name: 'Use kept recording' })).toHaveFocus();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Voice recordings' })).toBeVisible();
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue(
      'Secret caption stays local',
    );
    expect(sessionStorage.getItem(`${key}.voice-upload`)).toBe(saved);
    expect(recorder.thaw).toHaveBeenCalledTimes(thawCalls);
    expect(recorder.stop).toHaveBeenCalledTimes(stopCalls);
    expect(recorder.start).toHaveBeenCalledOnce();
    expect(recorder.discard).not.toHaveBeenCalled();
    expect(vi.mocked(setChatSubmissionUnresolved).mock.calls).toHaveLength(guardCalls);
    expect(client.upload).toHaveBeenCalledOnce();
    expect(client.audioStatus).toHaveBeenCalledOnce();
    expect(client.send).not.toHaveBeenCalled();
    expect(client.discardAudio).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Use kept recording' }));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(
      'Your next Send is a new message with a new upload. Nothing is submitted now.',
    );
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Keep' }));
    expect(sessionStorage.getItem(`${key}.voice-upload`)).toBe(saved);
    expect(client.upload).toHaveBeenCalledOnce();
    expect(client.send).not.toHaveBeenCalled();
  });

  it('records mounted owner Chat from the system default while a saved Goblin microphone is unavailable', async () => {
    const { ChatRecorder } = await vi.importActual<typeof RecorderModule>('./recorder.js');
    const scope = globalThis as unknown as Record<string, unknown>;
    const saved = (['AudioContext', 'AudioWorkletNode'] as const).map(
      (name) => [name, Object.getOwnPropertyDescriptor(scope, name)] as const,
    );
    const capture: { abandon?: (reason: unknown) => void; starting?: Promise<void> } = {};
    // Like a browser, the fake refuses an exact constraint for a disconnected device. Otherwise it
    // leaves the permission request open, so nothing is captured.
    const getUserMedia = vi.fn((constraints: MediaStreamConstraints) =>
      typeof constraints.audio === 'object' && constraints.audio.deviceId
        ? Promise.reject(new DOMException('deviceId', 'OverconstrainedError'))
        : new Promise<MediaStream>((_resolve, reject) => {
            capture.abandon = reject;
          }),
    );
    scope.AudioContext = class {
      sampleRate = 16_000;
      state = 'running';
      audioWorklet = { addModule: () => Promise.resolve() };
      resume = () => Promise.resolve();
      close = () => Promise.resolve();
    };
    scope.AudioWorkletNode = class {};
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia },
    });
    localStorage.setItem(MICROPHONE_DEVICE_KEY, 'unplugged-headset');
    const real = new ChatRecorder();
    let unbridge: (() => void) | undefined;
    let blocker: MicrophoneCaptureLease | undefined;
    try {
      const client = mockChatClient();
      client.session.mockResolvedValue(audioReady);
      await load(client, { owner: true });
      // The mounted surface drives a real recorder, so the fake receives its actual constraints.
      const recorder = media.drafts.get(`${key}/new`)!;
      unbridge = real.subscribe(() => recorder.set(real.getSnapshot()));
      recorder.start.mockImplementation((...args: unknown[]) => {
        capture.starting = real.start(args[0] as RecordingSurface);
        return capture.starting;
      });
      blocker = claimMicrophoneCapture();
      fireEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
      const busy = await screen.findByRole('group', { name: 'Voice needs attention' });
      expect(busy).toHaveTextContent(
        'Finish the other recording first. An unanswered microphone request may still be pending.',
      );
      expect(getUserMedia).not.toHaveBeenCalled();
      blocker?.release();
      fireEvent.click(screen.getByRole('button', { name: 'Record voice message' }));
      expect(await screen.findByText('Opening microphone…')).toBeVisible();
      expect(recorder.start).toHaveBeenCalledWith('owner');
      expect(getUserMedia).toHaveBeenCalledOnce();
      expect(getUserMedia).toHaveBeenCalledWith({
        audio: { channelCount: 1, sampleRate: 16_000 },
        video: false,
      });
      expect(
        screen.queryByText(/selected microphone|choose a microphone|microphone check/i),
      ).not.toBeInTheDocument();
      expect(localStorage.getItem(MICROPHONE_DEVICE_KEY)).toBe('unplugged-headset');
      expect(client.upload).not.toHaveBeenCalled();
      expect(client.send).not.toHaveBeenCalled();
    } finally {
      blocker?.release();
      await act(async () => {
        real.discard();
        capture.abandon?.(new DOMException('dismissed', 'AbortError'));
        await capture.starting;
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      unbridge?.();
      Reflect.deleteProperty(navigator, 'mediaDevices');
      for (const [name, descriptor] of saved)
        if (descriptor) Object.defineProperty(scope, name, descriptor);
        else Reflect.deleteProperty(scope, name);
      localStorage.removeItem(MICROPHONE_DEVICE_KEY);
    }
  });

  it('preserves independent Chat and recording warnings and keeps deliberately external focus', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.send.mockRejectedValue(new ChatApiError(413, 'REFUSED', 'Shorten the text.'));
    await load(client, { headerActions: <button type="button">External control</button> });
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Kept draft' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    const chat = await screen.findByRole('group', { name: 'Chat needs attention' });
    const recorder = media.drafts.get(`${key}/${conversation.id}`)!;
    const external = screen.getByRole('button', { name: 'External control' });
    external.focus();
    act(() => recorder.set({ error: 'No microphone found.', errorRecovery: 'retry' }));
    const audio = screen.getByRole('group', { name: 'Voice needs attention' });
    expect(external).toHaveFocus();
    fireEvent.click(within(audio).getByRole('button', { name: 'Dismiss notice' }));
    expect(external).toHaveFocus();
    expect(chat).toBeVisible();
    expect(screen.getByRole('button', { name: 'Record again' })).toBeVisible();
    expect(recorder.start).not.toHaveBeenCalled();
    expect(recorder.discard).not.toHaveBeenCalled();
    expect(client.send).toHaveBeenCalledOnce();
    fireEvent.click(within(chat).getByRole('button', { name: 'Dismiss notice' }));
    expect(external).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Kept draft');
  });

  it('keeps terminal outcomes, Open run and omitted-history context outside optional notices', async () => {
    const client = mockChatClient();
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    client.turns.mockResolvedValue([
      {
        ...turn,
        runStatus: 'failed',
        response: undefined,
        error: { code: 'FAILED', message: 'Command failed.' },
        context: { retainedHistoryPairs: 1, omittedHistoryPairs: 2, contextTokens: 100 },
      },
    ]);
    await load(client, { owner: true });
    client.session.mockRejectedValue(new ChatApiError(503, 'BUSY', 'Gateway unavailable.'));
    fireEvent.focus(window);
    const notice = await screen.findByRole('group', { name: 'Chat needs attention' });
    fireEvent.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
    const outcome = screen.getByText(/The chat loop failed: Command failed/);
    expect(outcome).toBeVisible();
    expect(outcome.closest('[data-notice], [aria-live], [role="alert"]')).toBeNull();
    expect(screen.getByRole('link', { name: 'Open run' })).toHaveAttribute(
      'href',
      `/app/runs/${turn.runId}`,
    );
    expect(screen.getByText(/2 earlier pairs omitted/)).toBeVisible();
    expect(client.send).not.toHaveBeenCalled();
    expect(client.cancel).not.toHaveBeenCalled();
  });

  it('keeps errors beyond report time and preserves update-lock refusal after closing', async () => {
    const { client } = await load();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'Keep me' },
    });
    media.updateLocked = true;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
      const notice = screen.getByRole('group', { name: 'Voice needs attention' });
      act(() => {
        vi.advanceTimersByTime(12_000);
      });
      expect(notice).toBeVisible();
      fireEvent.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
      expect(notice).not.toBeInTheDocument();
      expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Keep me');
      expect(media.updateLocked).toBe(true);
      fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
      expect(screen.getByRole('group', { name: 'Voice needs attention' })).toHaveTextContent(
        'The app is updating. Try sending again in a moment.',
      );
      expect(client.send).not.toHaveBeenCalled();
      expect(client.upload).not.toHaveBeenCalled();
      expect(
        [...media.drafts.values()].every((recorder) => recorder.start.mock.calls.length === 0),
      ).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a cancellation failure with its confirmation owner and keeps the choice after notice close', async () => {
    const client = mockChatClient();
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    client.turns.mockResolvedValue([{ ...turn, runStatus: 'running', response: undefined }]);
    client.cancel.mockRejectedValue(new ChatApiError(503, 'BUSY', 'Try later.'));
    await load(client);
    render(<NoticeAnnouncer />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel request' }));
    const dialog = screen.getByRole('alertdialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' }));
    const failure = await within(dialog).findByRole('group', {
      name: 'Could not cancel-request “this request”.',
    });
    expect(screen.queryByRole('group', { name: 'Chat needs attention' })).not.toBeInTheDocument();
    expect(document.querySelectorAll('[data-notice="error"]')).toHaveLength(1);
    expect(channel('assertive').children).toHaveLength(1);
    const close = within(failure).getByRole('button', { name: 'Dismiss notice' });
    close.focus();
    fireEvent.click(close);
    expect(dialog).toBeVisible();
    expect(within(dialog).getByRole('button', { name: 'Keep running' })).toHaveFocus();
    expect(within(dialog).getByRole('button', { name: 'Cancel request' })).toBeEnabled();
    expect(channel('assertive')).toBeEmptyDOMElement();
    expect(client.cancel).toHaveBeenCalledOnce();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Keep running' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(screen.queryByRole('group', { name: 'Chat needs attention' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel request' })).toBeVisible();
    expect(client.cancel).toHaveBeenCalledOnce();
    expect(client.send).not.toHaveBeenCalled();
  });
});

describe('#679 voice transcripts in sent bubbles', () => {
  const voice = (text?: string): ChatTurn['input'] => ({
    kind: 'audio',
    audioId: turn.id,
    ...(text === undefined ? {} : { caption: text }),
  });
  function sentBubble() {
    const bubble = screen
      .getByRole('list', { name: 'Conversation' })
      .querySelector<HTMLElement>('li > article');
    if (!bubble) throw new Error('No sent bubble.');
    return bubble;
  }
  async function show(shown: ChatTurn) {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    client.turns.mockResolvedValue([shown]);
    // An active turn is also read directly; that read returns the same projection.
    client.request.mockResolvedValue(shown);
    await load(client);
    return client;
  }

  it.each([
    ['voice-only', undefined, 'Spoken words', ['Spoken words']],
    ['preset-composed', 'Caption', 'Caption\n\nSpoken words', ['Caption', 'Spoken words']],
    ['separately captioned', 'Caption', 'Spoken words', ['Caption', 'Spoken words']],
    ['caption-only', 'Same words', 'Same words', ['Same words']],
    ['caption plus a blank rest', 'Caption', 'Caption\n\n  ', ['Caption']],
  ] as const)(
    'shows a %s transcript without a click, once, with no title or disclosure',
    async (_, text, inputTranscript, shown) => {
      await show({ ...turn, input: voice(text), inputTranscript });
      const bubble = sentBubble();
      for (const words of shown) expect(within(bubble).getByText(words)).toBeVisible();
      const first = within(bubble).getByText(shown[0]);
      expect(first.querySelector('.sr-only')).toHaveTextContent('You:');
      if (text) expect(bubble.textContent?.split(text)).toHaveLength(2);
      expect(bubble.querySelector('details, summary, audio')).toBeNull();
      expect(within(bubble).queryByText(/^(Transcript|Voice message)$/)).not.toBeInTheDocument();
      expect(
        within(bubble).queryByText(/No transcript|Transcription failed/),
      ).not.toBeInTheDocument();
    },
  );

  it('keeps a multiline transcript as literal plain text with its exact whitespace', async () => {
    const spoken = '  First line\n\n\tSecond <b>not bold</b> & **not strong** `not code`  \nLast  ';
    await show({ ...turn, input: voice(), inputTranscript: spoken });
    const bubble = sentBubble();
    const paragraph = bubble.querySelector('p');
    expect(paragraph).toBeVisible();
    expect(paragraph?.textContent).toBe(`You: ${spoken}`);
    expect(paragraph).toHaveClass('whitespace-pre-wrap', 'wrap-anywhere');
    expect(bubble.querySelector('b, strong, em, code, a')).toBeNull();
  });

  it.each(['queued', 'running', 'waiting', 'paused'] as const)(
    'gives an admitted %s voice turn one short state, not an empty bubble',
    async (runStatus) => {
      await show({ ...turn, input: voice('Caption'), runStatus, response: undefined });
      const bubble = sentBubble();
      expect(within(bubble).getByText('Caption')).toBeVisible();
      const status = within(bubble).getByText('No transcript yet.');
      expect(status).toBeVisible();
      // Conversation context: neither a live region nor a closable notice.
      expect(status.closest('[role], [aria-live], [data-notice]')).toBeNull();
      expect(within(bubble).queryByRole('button')).not.toBeInTheDocument();
      expect(within(bubble).queryByText(/Voice message|available|failed/)).not.toBeInTheDocument();
    },
  );

  it.each<{ name: string; outcome: Partial<ChatTurn>; state: string; loop?: RegExp }>([
    {
      name: 'a successful custom loop',
      outcome: { runStatus: 'succeeded' },
      state: 'No transcript available.',
    },
    {
      name: 'a cancelled turn',
      outcome: { runStatus: 'cancelled', response: undefined },
      state: 'No transcript available.',
      loop: /^Cancelled\./,
    },
    {
      name: 'an exhausted turn',
      outcome: { runStatus: 'exhausted', response: undefined },
      state: 'No transcript available.',
      loop: /hit a limit before replying/,
    },
    {
      name: 'an unrelated loop failure',
      outcome: {
        runStatus: 'failed',
        response: undefined,
        error: { code: 'HARNESS_FAILED', message: 'Provider unavailable.' },
      },
      state: 'No transcript available.',
      loop: /The chat loop failed: Provider unavailable\./,
    },
    {
      name: 'a known transcription failure',
      outcome: {
        runStatus: 'failed',
        response: undefined,
        error: { code: 'CHAT_AUDIO_NORMALIZATION_INVALID', message: 'No valid transcript.' },
      },
      state: 'Transcription failed.',
      loop: /The chat loop failed: No valid transcript\./,
    },
  ])('states $name truthfully, without endless progress', async ({ outcome, state, loop }) => {
    await show({ ...turn, input: voice(), ...outcome });
    const bubble = sentBubble();
    expect(within(bubble).getByText(state)).toBeVisible();
    expect(within(bubble).queryByText('No transcript yet.')).not.toBeInTheDocument();
    expect(screen.queryByText(/^(Working…|Queued|Waiting on|Paused on)/)).not.toBeInTheDocument();
    if (loop) {
      const line = screen.getByText(loop);
      expect(line).toBeVisible();
      expect(bubble).not.toContainElement(line);
    } else expect(screen.getByText(turn.response!.reply)).toBeVisible();
  });

  it.each([undefined, 'Kept caption'])(
    'says an unconfirmed voice send is unconfirmed, never transcribing (caption %s)',
    async (text) => {
      sessionStorage.setItem(
        key,
        JSON.stringify({
          draft: '',
          pending: {
            conversationId: conversation.id,
            request: { requestId: turn.requestId, input: voice(text) },
          },
        }),
      );
      const client = mockChatClient();
      client.request.mockRejectedValue(new ChatApiError(404, 'NOT_FOUND', 'Not admitted.'));
      await load(client);
      const status = screen.getByText('Recording not confirmed yet.');
      expect(status).toBeVisible();
      // Its own unconfirmed bubble: the caption, if any, then one state and nothing else.
      const bubble = status.closest('article');
      if (!bubble) throw new Error('No unconfirmed bubble.');
      expect(bubble.textContent).toBe(`${text ?? ''}Recording not confirmed yet.`);
      if (text) expect(within(bubble).getByText(text)).toBeVisible();
      expect(bubble.querySelector('details, summary, audio')).toBeNull();
      expect(
        within(bubble).queryByText(/No transcript|Transcription failed|Voice message/),
      ).not.toBeInTheDocument();
      // No admitted bubble anywhere claims a transcript state for it.
      expect(screen.queryByText(/No transcript|Transcription failed/)).not.toBeInTheDocument();
      // The device's voice eligibility guidance stays in the composer, outside the bubble.
      const guidance = screen.getByText(
        'Voice messages are off for this device. The gateway owner can set them up.',
      );
      expect(bubble).not.toContainElement(guidance);
      expect(client.send).not.toHaveBeenCalled();
      expect(client.upload).not.toHaveBeenCalled();
    },
  );

  it('shows a transcript that a later read brings, then the reply', async () => {
    const active: ChatTurn = {
      ...turn,
      input: voice(),
      runStatus: 'running',
      response: undefined,
    };
    const client = await show(active);
    expect(within(sentBubble()).getByText('No transcript yet.')).toBeVisible();
    expect(screen.getByText('Working…')).toBeVisible();
    const transcribed: ChatTurn = { ...active, inputTranscript: 'Words that arrived later' };
    client.request.mockResolvedValue(transcribed);
    client.turns.mockResolvedValue([transcribed]);
    fireEvent.focus(window);
    expect(await within(sentBubble()).findByText('Words that arrived later')).toBeVisible();
    expect(screen.queryByText('No transcript yet.')).not.toBeInTheDocument();
    // A transcript can precede the reply; ongoing work stays in the composer, not the bubble.
    expect(screen.getByText('Working…')).toBeVisible();
    const finished: ChatTurn = {
      ...transcribed,
      runStatus: 'succeeded',
      response: turn.response,
    };
    client.request.mockResolvedValue(finished);
    client.turns.mockResolvedValue([finished]);
    fireEvent.focus(window);
    expect(await screen.findByText(turn.response!.reply)).toBeVisible();
    expect(screen.queryByText('Working…')).not.toBeInTheDocument();
    expect(within(sentBubble()).getByText('Words that arrived later')).toBeVisible();
    expect(client.send).not.toHaveBeenCalled();
  });

  it('keeps draft playback and invents no player for a sent voice bubble', async () => {
    const client = await show({ ...turn, input: voice(), inputTranscript: 'Sent words' });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Record voice message' }));
    await userEvent.setup().click(screen.getByRole('button', { name: 'Done recording' }));
    expect(screen.getByLabelText('Play recording 1')).toHaveAttribute('src', 'blob:preview');
    expect(within(sentBubble()).getByText('Sent words')).toBeVisible();
    expect(sentBubble().querySelector('audio')).toBeNull();
    expect(client.upload).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
  });
});

describe('Goblin navigation through the shared controller', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn(() => ({
        matches: true,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    );
  });

  it('returns to the only saved chat after New chat without creating a conversation or losing its draft', async () => {
    const client = mockChatClient();
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1, title: 'Saved chat' }]);
    client.turns.mockResolvedValue([turn]);
    await load(client);
    const message = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(message, { target: { value: 'Keep this draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    expect(await screen.findByRole('heading', { name: 'What’s the move?' })).toBeVisible();
    expect(message).toHaveValue('');
    expect(screen.queryByRole('button', { name: 'New chat' })).not.toBeInTheDocument();
    const saved = screen.getByRole('button', { name: /^Saved chat/ });
    expect(saved).not.toHaveAttribute('aria-current');
    fireEvent.click(saved);
    expect(await screen.findByText(turn.response!.reply)).toBeVisible();
    expect(message).toHaveValue('Keep this draft');
    expect(saved).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { name: 'Saved chat' })).toBeVisible();
    expect(client.createConversation).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
  });

  it('selects the actual conversation, restores each draft and sends using the selected ID', async () => {
    const client = mockChatClient();
    const other = { ...conversation, id: turn.id, lastTurn: 1, title: 'Second' };
    client.conversations.mockResolvedValue([
      { ...conversation, lastTurn: 1, title: 'First' },
      other,
    ]);
    client.turns.mockImplementation((id) =>
      Promise.resolve([
        {
          ...turn,
          conversationId: id,
          response: {
            protocol: 'graphgoblin.chat.v1',
            reply: id === other.id ? 'Second reply' : 'First reply',
          },
        },
      ]),
    );
    await load(client);
    const message = screen.getByRole('textbox', { name: 'Message' });
    fireEvent.change(message, { target: { value: 'First draft' } });
    fireEvent.click(screen.getByRole('button', { name: /^Second / }));
    expect(await screen.findByText('Second reply')).toBeVisible();
    expect(message).toHaveValue('');
    fireEvent.change(message, { target: { value: 'Second draft' } });
    fireEvent.click(screen.getByRole('button', { name: /^First / }));
    expect(await screen.findByText('First reply')).toBeVisible();
    expect(message).toHaveValue('First draft');
    fireEvent.click(screen.getByRole('button', { name: /^Second / }));
    expect(await screen.findByText('Second reply')).toBeVisible();
    expect(message).toHaveValue('Second draft');
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    expect(client.send.mock.calls[0]![0]).toBe(other.id);
    expect(client.send.mock.calls[0]![1].input).toEqual({ kind: 'text', text: 'Second draft' });
  });

  it('allows selection during an active turn while keeping New chat unavailable', async () => {
    const client = mockChatClient();
    const other = { ...conversation, id: turn.id, lastTurn: 1, title: 'Second' };
    client.conversations.mockResolvedValue([
      { ...conversation, lastTurn: 1, title: 'First' },
      other,
    ]);
    const active = { ...turn, runStatus: 'running' as const, response: undefined };
    client.turns.mockImplementation((id) =>
      Promise.resolve(id === conversation.id ? [active] : []),
    );
    client.request.mockResolvedValue(active);
    await load(client);
    expect(screen.getByRole('button', { name: 'New chat' })).toBeDisabled();
    const next = screen.getByRole('button', { name: /^Second / });
    expect(next).toBeEnabled();
    fireEvent.click(next);
    await waitFor(() => expect(next).toHaveAttribute('aria-current', 'page'));
    expect(screen.getByRole('heading', { name: 'Second' })).toBeVisible();
    expect(client.cancel).not.toHaveBeenCalled();
    expect(client.createConversation).not.toHaveBeenCalled();
  });

  it.each([404, 410])(
    'keeps pending identity, input and recovery controls when navigation is blocked (%s)',
    async (status) => {
      const pending = {
        conversationId: conversation.id,
        request: {
          requestId: '745ec2dc-143f-45b6-893d-80a657ad811b',
          input: { kind: 'text', text: 'Unacknowledged' },
        },
      };
      sessionStorage.setItem(
        key,
        JSON.stringify({ conversationId: conversation.id, draft: 'Keep next draft', pending }),
      );
      const client = mockChatClient();
      client.conversations.mockResolvedValue([
        { ...conversation, lastTurn: 1, title: 'First' },
        { ...conversation, id: turn.id, lastTurn: 1, title: 'Second' },
      ]);
      client.turns.mockResolvedValue([turn]);
      client.request.mockRejectedValue(
        new ChatApiError(status, 'UNCONFIRMED', 'Outcome is uncertain.'),
      );
      await load(client);
      const next = screen.getByRole('button', { name: /^Second / });
      const fresh = screen.getByRole('button', { name: 'New chat' });
      expect(next).toBeDisabled();
      expect(fresh).toBeDisabled();
      fireEvent.click(next);
      fireEvent.click(fresh);
      expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Keep next draft');
      expect(screen.getByRole('heading', { name: 'First' })).toBeVisible();
      expect(screen.getByRole('button', { name: 'Check status' })).toBeVisible();
      expect(JSON.parse(sessionStorage.getItem(key)!)).toMatchObject({ pending });
      expect(client.createConversation).not.toHaveBeenCalled();
      expect(client.send).not.toHaveBeenCalled();
    },
  );

  it('keeps a recovered upload attached to its current conversation until explicit resolution', async () => {
    const audio = { id: turn.id, bytes: 50, mimeType: 'audio/wav', expiresAt: turn.createdAt };
    sessionStorage.setItem(
      `${key}.voice-upload`,
      JSON.stringify({
        uploadId: turn.requestId,
        sha256: 'a'.repeat(64),
        caption: 'Kept',
        audio,
      }),
    );
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    client.audioStatus.mockResolvedValue({ state: 'ready', audio });
    client.conversations.mockResolvedValue([
      { ...conversation, lastTurn: 1, title: 'First' },
      { ...conversation, id: turn.id, lastTurn: 1, title: 'Second' },
    ]);
    client.turns.mockResolvedValue([turn]);
    await load(client);
    expect(await screen.findByText('Voice recording ready on the gateway.')).toBeVisible();
    expect(screen.getByRole('button', { name: /^Second / })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'New chat' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Discard voice' })).toBeEnabled();
    expect(client.discardAudio).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
    expect(JSON.parse(sessionStorage.getItem(`${key}.voice-upload`)!)).toMatchObject({ audio });
  });
});

describe('#707 waiting messages in the shared surface', () => {
  const ulid = (n: number) => `01J${String(100 + n).padStart(23, '0')}`;
  const running: ChatTurn = { ...turn, runStatus: 'running', response: undefined };
  const failed: ChatTurn = {
    ...turn,
    runStatus: 'failed',
    response: undefined,
    error: { code: 'HARNESS_FAILED', message: 'Provider unavailable.' },
  };
  const waiting = (n: number, input: ChatPendingInput['input']): ChatPendingInput => ({
    ...pendingInput,
    id: ulid(n),
    requestId: `6f1c2b0a-8d3e-4b5f-9a7c-${String(n).padStart(12, '0')}`,
    position: n,
    input,
  });
  const removeButtons = () => screen.queryAllByRole('button', { name: /^Remove waiting/ });
  const removeNames = () => removeButtons().map((button) => button.getAttribute('aria-label'));
  /**
   * One conversation's gateway. Every read reflects what Send, Remove, Continue and Stop did, so
   * background polling never contradicts a step, and nothing here admits on its own.
   */
  function gateway(
    client: ReturnType<typeof mockChatClient>,
    initial: { turns?: ChatTurn[]; items?: ChatPendingInput[]; hold?: ChatQueue['hold'] } = {},
  ) {
    const state: { turns: ChatTurn[]; items: ChatPendingInput[]; hold: ChatQueue['hold'] } = {
      turns: [...(initial.turns ?? [running])],
      items: [...(initial.items ?? [])],
      hold: initial.hold,
    };
    let position = Math.max(0, ...state.items.map((item) => item.position));
    client.conversations.mockResolvedValue([{ ...conversation, lastTurn: 1 }]);
    client.turns.mockImplementation(() => Promise.resolve([...state.turns]));
    client.queue.mockImplementation(() =>
      Promise.resolve({ items: [...state.items], ...(state.hold ? { hold: state.hold } : {}) }),
    );
    client.request.mockImplementation((_conversationId, requestId) => {
      const known: ChatRequest | undefined =
        state.turns.find((item) => item.requestId === requestId) ??
        state.items.find((item) => item.requestId === requestId);
      return known
        ? Promise.resolve(known)
        : Promise.reject(new ChatApiError(404, 'NOT_FOUND', 'Not admitted.'));
    });
    client.send.mockImplementation((conversationId, request) => {
      position++;
      const item: ChatPendingInput = {
        ...pendingInput,
        id: ulid(position),
        conversationId,
        requestId: request.requestId,
        position,
        input: request.input,
      };
      state.items.push(item);
      return Promise.resolve(item);
    });
    client.removeRequest.mockImplementation((conversationId, requestId) => {
      const item = state.items.find((entry) => entry.requestId === requestId);
      if (!item) return Promise.reject(new ChatApiError(404, 'NOT_FOUND', 'Not waiting.'));
      state.items = state.items.filter((entry) => entry !== item);
      return Promise.resolve({
        ...removedInput,
        id: item.id,
        conversationId,
        requestId,
        position: item.position,
        createdAt: item.createdAt,
      });
    });
    /** The gateway's own admission of the head message once nothing runs and no hold stands. */
    const admitHead = (ended: Partial<ChatTurn>): ChatTurn => {
      const [head, ...rest] = state.items;
      if (!head) throw new Error('Nothing is waiting.');
      const next: ChatTurn = {
        ...turn,
        id: ulid(50 + state.turns.length),
        runId: ulid(80 + state.turns.length),
        turn: state.turns.length + 1,
        requestId: head.requestId,
        input: head.input,
        createdAt: head.createdAt,
        runStatus: 'running',
        response: undefined,
      };
      state.turns = [
        ...state.turns.map((item) => (item.runStatus === 'running' ? { ...item, ...ended } : item)),
        next,
      ];
      state.items = rest;
      state.hold = undefined;
      return next;
    };
    return { state, admitHead };
  }
  beforeEach(() => {
    sessionStorage.clear();
  });

  it.each([
    { owner: true, surface: 'owner' },
    { owner: false, surface: 'Goblin' },
  ] as const)(
    'queues an Enter from $surface Chat behind the running request and shows it unsent until admitted',
    async ({ owner }) => {
      const client = mockChatClient();
      const gate = gateway(client);
      await load(client, { owner });
      expect(await screen.findByText('Working…')).toBeVisible();
      const user = userEvent.setup();
      await user.click(messageBox());
      await user.keyboard('Second{Shift>}{Enter}{/Shift}line');
      expect(messageBox()).toHaveValue('Second\nline');
      expect(client.send).not.toHaveBeenCalled();
      await user.keyboard('{Enter}');
      const remove = await screen.findByRole('button', {
        name: 'Remove waiting message: Second line',
      });
      expect(client.send).toHaveBeenCalledOnce();
      expect(client.send.mock.calls[0]!.slice(0, 2)).toEqual([
        conversation.id,
        { requestId: expect.any(String), input: { kind: 'text', text: 'Second\nline' } },
      ]);
      // The receipt hands the text to the gateway: the composer empties and keeps focus.
      expect(messageBox()).toHaveValue('');
      await waitFor(() => expect(messageBox()).toHaveFocus());
      expect(remove).toHaveAttribute('aria-disabled', 'false');
      expect(remove).toHaveAccessibleDescription(/^Waiting\. Not sent to the chat loop yet\./);
      const row = remove.closest('li')!;
      expect(within(row).getByText('Second line')).toBeVisible();
      // Waiting is not running: no run link or progress, and no claimed transcript state.
      expect(within(row).queryByRole('link')).not.toBeInTheDocument();
      expect(within(row).queryByText(/Working|Starting|No transcript/)).not.toBeInTheDocument();
      expect(screen.queryAllByRole('link', { name: 'Open run' })).toHaveLength(owner ? 1 : 0);
      expect(screen.getByRole('button', { name: 'Cancel request' })).toBeVisible();
      // Only the gateway admits it, after the running request ends; the row becomes that turn.
      gate.admitHead({ runStatus: 'succeeded', response: turn.response });
      fireEvent.focus(window);
      await waitFor(() => expect(removeButtons()).toHaveLength(0));
      expect(screen.getAllByText('Second line')).toHaveLength(1);
      expect(screen.getByText(turn.response!.reply)).toBeVisible();
      expect(screen.getByText('Working…')).toBeVisible();
      expect(screen.queryAllByRole('link', { name: 'Open run' })).toHaveLength(owner ? 2 : 0);
      expect(messageBox()).toHaveFocus();
      expect(client.send).toHaveBeenCalledOnce();
      expect(client.cancel).not.toHaveBeenCalled();
    },
  );

  it('hands a finalized voice message to the gateway as waiting and keeps its server audio', async () => {
    const client = mockChatClient();
    client.session.mockResolvedValue(audioReady);
    gateway(client);
    await load(client);
    expect(await screen.findByText('Working…')).toBeVisible();
    const recorder = media.drafts.get(`${key}/${conversation.id}`)!;
    const user = userEvent.setup();
    await recordClip(user);
    fireEvent.change(messageBox(), { target: { value: 'Spoken while busy' } });
    await user.click(screen.getByRole('button', { name: 'Send message' }));
    const remove = await screen.findByRole('button', {
      name: 'Remove waiting message: Spoken while busy',
    });
    expect(client.upload).toHaveBeenCalledOnce();
    expect(client.send).toHaveBeenCalledOnce();
    expect(client.send.mock.calls[0]![1].input).toEqual({
      kind: 'audio',
      audioId: '01J00000000000000000000006',
      caption: 'Spoken while busy',
    });
    const row = remove.closest('li')!;
    expect(within(row).getByText('Spoken while busy')).toBeVisible();
    expect(within(row).getByText('Kept on the gateway. Not transcribed yet.')).toBeVisible();
    expect(
      within(row).queryByText(/No transcript|Transcription failed|Recording not confirmed/),
    ).not.toBeInTheDocument();
    // The gateway owns the content now: only the local draft retires, never the server audio.
    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Voice recordings' })).not.toBeInTheDocument(),
    );
    expect(recorder.discard).toHaveBeenCalled();
    expect(client.discardAudio).not.toHaveBeenCalled();
    expect(messageBox()).toHaveValue('');
    await waitFor(() => expect(messageBox()).toHaveFocus());
    expect(screen.getByRole('button', { name: 'Record voice message' })).toBeVisible();
    expect(screen.getByText('Working…')).toBeVisible();
  });

  it('removes middle, last and head waiting messages inline, keeping order, the hold and keyboard focus', async () => {
    const client = mockChatClient();
    const alpha = waiting(1, { kind: 'text', text: 'Alpha' });
    const spoken = waiting(2, { kind: 'audio', audioId: ulid(9) });
    const gamma = waiting(3, { kind: 'text', text: 'Gamma' });
    gateway(client, {
      turns: [failed],
      items: [alpha, spoken, gamma],
      hold: { token: holdToken, reason: 'failure' },
    });
    await load(client);
    const proceed = await screen.findByRole('button', { name: 'Continue queue' });
    expect(proceed).toHaveAccessibleDescription(
      'The last request failed. Waiting messages stay unsent until you continue. It won’t be retried.',
    );
    expect(removeNames()).toEqual([
      'Remove waiting message: Alpha',
      'Remove waiting voice message',
      'Remove waiting message: Gamma',
    ]);
    for (const button of removeButtons())
      expect(button).toHaveAccessibleDescription(/^Held\. Not sent to the chat loop\./);
    const user = userEvent.setup();
    screen.getByRole('button', { name: 'Remove waiting voice message' }).focus();
    await user.keyboard('{Enter}');
    const gammaRemove = screen.getByRole('button', { name: 'Remove waiting message: Gamma' });
    await waitFor(() => expect(gammaRemove).toHaveFocus());
    expect(removeNames()).toEqual([
      'Remove waiting message: Alpha',
      'Remove waiting message: Gamma',
    ]);
    expect(screen.getByText('Removed. That message was not sent.')).toHaveAttribute(
      'role',
      'status',
    );
    // The hold stays: removing one message never releases the rest.
    expect(screen.getByRole('button', { name: 'Continue queue' })).toBe(proceed);
    for (const button of removeButtons())
      expect(button).toHaveAccessibleDescription(/^Held\. Not sent to the chat loop\./);
    await user.keyboard('{Enter}');
    const alphaRemove = screen.getByRole('button', { name: 'Remove waiting message: Alpha' });
    await waitFor(() => expect(alphaRemove).toHaveFocus());
    expect(removeNames()).toEqual(['Remove waiting message: Alpha']);
    await user.keyboard('{Enter}');
    await waitFor(() => expect(removeButtons()).toHaveLength(0));
    await waitFor(() => expect(messageBox()).toHaveFocus());
    expect(screen.queryByRole('button', { name: 'Continue queue' })).not.toBeInTheDocument();
    expect(
      client.removeRequest.mock.calls.map(([conversationId, requestId]) => [
        conversationId,
        requestId,
      ]),
    ).toEqual([
      [conversation.id, spoken.requestId],
      [conversation.id, gamma.requestId],
      [conversation.id, alpha.requestId],
    ]);
    expect(screen.getByText(/The chat loop failed: Provider unavailable/)).toBeVisible();
    expect(client.continueQueue).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
    expect(client.cancel).not.toHaveBeenCalled();
  });

  it('keeps a removal in flight truthful, ignores repeats and shows Stop when admission wins', async () => {
    const client = mockChatClient();
    const gate = gateway(client, {
      items: [waiting(1, { kind: 'text', text: 'Maybe remove me' })],
    });
    let answer!: (receipt: ChatRequest) => void;
    client.removeRequest.mockImplementation(
      () =>
        new Promise<ChatRequest>((resolve) => {
          answer = resolve;
        }),
    );
    await load(client, { owner: true });
    const remove = await screen.findByRole('button', {
      name: 'Remove waiting message: Maybe remove me',
    });
    const user = userEvent.setup();
    await user.click(remove);
    await waitFor(() => expect(remove).toHaveAttribute('aria-disabled', 'true'));
    expect(remove).toHaveAccessibleDescription(/^Removing…/);
    await user.click(remove);
    expect(client.removeRequest).toHaveBeenCalledOnce();
    // Until the gateway answers, the content stays and nothing claims it was removed or sent.
    expect(screen.getByText('Maybe remove me')).toBeVisible();
    expect(screen.queryByText('Removed. That message was not sent.')).not.toBeInTheDocument();
    const admitted = gate.admitHead({ runStatus: 'succeeded', response: turn.response });
    await act(async () => {
      answer(admitted);
      await Promise.resolve();
    });
    expect(
      await screen.findByText(
        'That message had already gone to the chat loop, so it was not removed.',
      ),
    ).toHaveAttribute('role', 'status');
    expect(removeButtons()).toHaveLength(0);
    expect(screen.getAllByText('Maybe remove me')).toHaveLength(1);
    expect(screen.getByText('Working…')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel request' })).toBeVisible();
    expect(client.cancel).not.toHaveBeenCalled();
    expect(client.send).not.toHaveBeenCalled();
  });

  it('continues the shown hold once from the keyboard, returns focus to the message box and never retries the failed request', async () => {
    const client = mockChatClient();
    const gate = gateway(client, {
      turns: [failed],
      items: [waiting(1, { kind: 'text', text: 'Next after failure' })],
      hold: { token: holdToken, reason: 'failure' },
    });
    let answer!: (queue: ChatQueue) => void;
    client.continueQueue.mockImplementation(
      () =>
        new Promise<ChatQueue>((resolve) => {
          answer = resolve;
        }),
    );
    await load(client);
    const proceed = await screen.findByRole('button', { name: 'Continue queue' });
    const remove = screen.getByRole('button', {
      name: 'Remove waiting message: Next after failure',
    });
    expect(remove).toHaveAccessibleDescription(/^Held\. Not sent to the chat loop\./);
    expect(proceed).toHaveAttribute('aria-disabled', 'false');
    const user = userEvent.setup();
    proceed.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(proceed).toHaveAttribute('aria-disabled', 'true'));
    await user.keyboard('{Enter}');
    expect(client.continueQueue).toHaveBeenCalledOnce();
    expect(client.continueQueue.mock.calls[0]!.slice(0, 2)).toEqual([conversation.id, holdToken]);
    expect(remove).toHaveAccessibleDescription(/^Held\. Not sent to the chat loop\./);
    gate.admitHead({});
    await act(async () => {
      answer({ items: [] });
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Continue queue' })).not.toBeInTheDocument(),
    );
    await waitFor(() => expect(messageBox()).toHaveFocus());
    await waitFor(() => expect(removeButtons()).toHaveLength(0));
    expect(screen.getByText('Next after failure')).toBeVisible();
    expect(screen.getByText('Working…')).toBeVisible();
    expect(screen.getByText(/The chat loop failed: Provider unavailable/)).toBeVisible();
    expect(await screen.findByText('Queue continued.')).toHaveAttribute('role', 'status');
    expect(client.continueQueue).toHaveBeenCalledOnce();
    expect(client.send).not.toHaveBeenCalled();
    expect(client.cancel).not.toHaveBeenCalled();
  });

  it('Stop names the waiting consequence, stops only the running request and holds the rest', async () => {
    const client = mockChatClient();
    const gate = gateway(client, {
      items: [waiting(1, { kind: 'text', text: 'Waits behind Stop' })],
    });
    client.cancel.mockImplementation((turnId) => {
      gate.state.turns = gate.state.turns.map((item) =>
        item.id === turnId ? { ...item, runStatus: 'cancelled' as const } : item,
      );
      gate.state.hold = { token: holdToken, reason: 'stopped' };
      return Promise.resolve(gate.state.turns.find((item) => item.id === turnId)!);
    });
    await load(client);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel request' }));
    const dialog = screen.getByRole('alertdialog');
    expect(
      within(dialog).getByText(
        'Stops this request if it’s still running. Anything it already did stays done. Waiting messages stay unsent until you continue the queue.',
      ),
    ).toBeVisible();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel request' }));
    expect(
      await screen.findByText('Cancelled. Anything the chat loop already did stays done.'),
    ).toBeVisible();
    const proceed = await screen.findByRole('button', { name: 'Continue queue' });
    expect(proceed).toHaveAccessibleDescription(
      'Stopped. Waiting messages stay unsent until you continue. The stopped request won’t restart.',
    );
    expect(
      screen.getByRole('button', { name: 'Remove waiting message: Waits behind Stop' }),
    ).toHaveAccessibleDescription(/^Held\. Not sent to the chat loop\./);
    expect(client.cancel).toHaveBeenCalledOnce();
    expect(client.cancel.mock.calls[0]![0]).toBe(turn.id);
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Cancel request' })).not.toBeInTheDocument(),
    );
    expect(client.continueQueue).not.toHaveBeenCalled();
    expect(client.removeRequest).not.toHaveBeenCalled();
  });

  it('closes a Stop confirmation whose request ended, so it can never stop the admitted next one', async () => {
    const client = mockChatClient();
    const gate = gateway(client, { items: [waiting(1, { kind: 'text', text: 'Admitted next' })] });
    await load(client);
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel request' }));
    expect(screen.getByRole('alertdialog')).toBeVisible();
    gate.admitHead({ runStatus: 'succeeded', response: turn.response });
    fireEvent.focus(window);
    expect(await screen.findByText(turn.response!.reply)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(removeButtons()).toHaveLength(0);
    expect(screen.getByText('Admitted next')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Cancel request' })).toBeVisible();
    expect(client.cancel).not.toHaveBeenCalled();
  });

  it('keeps an unacknowledged send apart from waiting rows until a read proves the gateway holds it', async () => {
    const client = mockChatClient();
    gateway(client);
    const record = client.send.getMockImplementation()!;
    client.send.mockImplementationOnce(async (conversationId, request) => {
      await record(conversationId, request);
      throw new Error('Lost acknowledgement');
    });
    await load(client);
    expect(await screen.findByText('Working…')).toBeVisible();
    fireEvent.change(messageBox(), { target: { value: 'Did it arrive?' } });
    fireEvent.keyDown(messageBox(), { key: 'Enter' });
    expect(await screen.findByRole('button', { name: 'Check status' })).toBeVisible();
    expect(screen.getByText(/This message has not been confirmed/)).toBeVisible();
    // Uncertain is not waiting: no inline Remove and no Waiting status until the gateway says so.
    expect(removeButtons()).toHaveLength(0);
    expect(screen.queryByText(/Not sent to the chat loop/)).not.toBeInTheDocument();
    expect(sendAction()).toHaveAttribute('aria-disabled', 'true');
    expect(messageBox()).toHaveValue('Did it arrive?');
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }));
    const remove = await screen.findByRole('button', {
      name: 'Remove waiting message: Did it arrive?',
    });
    expect(remove).toHaveAccessibleDescription(/^Waiting\. Not sent to the chat loop yet\./);
    expect(screen.queryByRole('button', { name: 'Check status' })).not.toBeInTheDocument();
    expect(screen.queryByText(/This message has not been confirmed/)).not.toBeInTheDocument();
    expect(screen.getAllByText('Did it arrive?')).toHaveLength(1);
    expect(messageBox()).toHaveValue('');
    expect(client.send).toHaveBeenCalledOnce();
    expect(client.request).toHaveBeenCalledWith(
      conversation.id,
      client.send.mock.calls[0]![1].requestId,
      expect.anything(),
    );
  });

  it('keeps refused, held and disconnected waiting rows distinct and explains unavailable actions', async () => {
    const client = mockChatClient();
    const refused: ChatPendingInput = {
      ...waiting(1, { kind: 'text', text: 'Refused first' }),
      error: {
        code: 'CHAT_ALLOWANCE_EXHAUSTED',
        message: 'The provider allowance is used up. Nothing was sent.',
      },
    };
    gateway(client, {
      turns: [{ ...turn }],
      items: [refused, waiting(2, { kind: 'text', text: 'Held second' })],
      hold: { token: holdToken, reason: 'unavailable' },
    });
    await load(client);
    const proceed = await screen.findByRole('button', { name: 'Continue queue' });
    const first = screen.getByRole('button', { name: 'Remove waiting message: Refused first' });
    const second = screen.getByRole('button', { name: 'Remove waiting message: Held second' });
    expect(first).toHaveAccessibleDescription(/^Not sent to the chat loop\./);
    expect(screen.getByText('The provider allowance is used up. Nothing was sent.')).toBeVisible();
    expect(second).toHaveAccessibleDescription(/^Held\. Not sent to the chat loop\./);
    expect(proceed).toHaveAccessibleDescription(
      'A waiting message couldn’t be sent. Fix the problem, then continue.',
    );
    expect(proceed).toHaveAttribute('aria-disabled', 'false');
    fireEvent(window, new Event('offline'));
    for (const button of [first, second]) {
      expect(button).toHaveAttribute('aria-disabled', 'true');
      expect(button).toHaveAccessibleDescription(
        /^Not sent to the chat loop when last checked\..*You’re offline\. Reconnect to send\./,
      );
    }
    expect(proceed).toHaveAttribute('aria-disabled', 'true');
    expect(proceed).toHaveAccessibleDescription(
      /^A waiting message couldn’t be sent\. Fix the problem, then continue\. You’re offline\. Reconnect to send\./,
    );
    fireEvent.click(first);
    fireEvent.click(proceed);
    expect(client.removeRequest).not.toHaveBeenCalled();
    expect(client.continueQueue).not.toHaveBeenCalled();
    expect(screen.getByText('Refused first')).toBeVisible();
    expect(screen.getByText('Held second')).toBeVisible();
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(first).toHaveAccessibleDescription(/^Not sent to the chat loop\./));
    expect(second).toHaveAccessibleDescription(/^Held\. Not sent to the chat loop\./);
    expect(proceed).toHaveAttribute('aria-disabled', 'false');
    expect(client.send).not.toHaveBeenCalled();
  });

  it('refuses a new message on confirmed allowance exhaustion while busy, keeping the draft and adding nothing waiting', async () => {
    const client = mockChatClient();
    gateway(client);
    client.send.mockRejectedValue(
      new ChatApiError(429, 'CHAT_ALLOWANCE_EXHAUSTED', 'The provider allowance is used up.'),
    );
    await load(client);
    expect(await screen.findByText('Working…')).toBeVisible();
    fireEvent.change(messageBox(), { target: { value: 'Over the allowance' } });
    fireEvent.keyDown(messageBox(), { key: 'Enter' });
    expect(await screen.findByRole('group', { name: 'Chat needs attention' })).toHaveTextContent(
      'The provider allowance is used up.',
    );
    expect(messageBox()).toHaveValue('Over the allowance');
    await waitFor(() => expect(messageBox()).toHaveFocus());
    expect(removeButtons()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Check status' })).not.toBeInTheDocument();
    expect(screen.getByText('Working…')).toBeVisible();
    expect(client.send).toHaveBeenCalledOnce();
  });

  it('keeps waiting messages with their conversation and drops a removal answer that arrives after switching', async () => {
    const client = mockChatClient();
    const other = { ...conversation, id: ulid(40), lastTurn: 1, title: 'Second' };
    const queued = waiting(1, { kind: 'text', text: 'Stays with First' });
    let firstItems = [queued];
    client.conversations.mockResolvedValue([
      { ...conversation, lastTurn: 1, title: 'First' },
      other,
    ]);
    client.turns.mockImplementation((id) => Promise.resolve([{ ...turn, conversationId: id }]));
    client.queue.mockImplementation((id) =>
      Promise.resolve({ items: id === conversation.id ? [...firstItems] : [] }),
    );
    let answer!: (receipt: ChatRequest) => void;
    client.removeRequest.mockImplementation(
      () =>
        new Promise<ChatRequest>((resolve) => {
          answer = resolve;
        }),
    );
    await load(client);
    fireEvent.click(
      await screen.findByRole('button', { name: 'Remove waiting message: Stays with First' }),
    );
    expect(client.removeRequest.mock.calls[0]!.slice(0, 2)).toEqual([
      conversation.id,
      queued.requestId,
    ]);
    fireEvent.click(screen.getByRole('button', { name: /^Second / }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^Second / })).toHaveAttribute(
        'aria-current',
        'page',
      ),
    );
    await waitFor(() => expect(screen.queryByText('Stays with First')).not.toBeInTheDocument());
    expect(removeButtons()).toHaveLength(0);
    firstItems = [];
    await act(async () => {
      answer({ ...removedInput, id: queued.id, requestId: queued.requestId });
      await Promise.resolve();
    });
    expect(screen.queryByText('Removed. That message was not sent.')).not.toBeInTheDocument();
    expect(removeButtons()).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: /^First / }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: /^First / })).toHaveAttribute(
        'aria-current',
        'page',
      ),
    );
    await waitFor(() =>
      expect(client.queue).toHaveBeenLastCalledWith(conversation.id, expect.anything()),
    );
    expect(screen.queryByText('Stays with First')).not.toBeInTheDocument();
    expect(client.removeRequest).toHaveBeenCalledOnce();
    expect(client.send).not.toHaveBeenCalled();
  });

  it('retires only the frozen sent text when its waiting receipt arrives, never newer typing', async () => {
    const client = mockChatClient();
    gateway(client);
    const record = client.send.getMockImplementation()!;
    let deliver!: () => void;
    client.send.mockImplementationOnce(
      (conversationId, request) =>
        new Promise<ChatRequest>((resolve) => {
          deliver = () => resolve(record(conversationId, request));
        }),
    );
    await load(client);
    expect(await screen.findByText('Working…')).toBeVisible();
    fireEvent.change(messageBox(), { target: { value: 'Frozen words' } });
    fireEvent.keyDown(messageBox(), { key: 'Enter' });
    await waitFor(() => expect(client.send).toHaveBeenCalledOnce());
    // No optimistic waiting row: only the gateway's receipt makes it waiting.
    expect(removeButtons()).toHaveLength(0);
    fireEvent.change(messageBox(), { target: { value: 'Newer words' } });
    await act(async () => {
      deliver();
      await Promise.resolve();
    });
    expect(
      await screen.findByRole('button', { name: 'Remove waiting message: Frozen words' }),
    ).toBeVisible();
    expect(messageBox()).toHaveValue('Newer words');
    expect(JSON.parse(sessionStorage.getItem(key)!)).toEqual({
      draft: 'Newer words',
      conversationId: conversation.id,
    });
    expect(client.send).toHaveBeenCalledOnce();
  });

  it.each([
    { owner: true, surface: 'owner' },
    { owner: false, surface: 'Goblin' },
  ] as const)(
    'gives each newly shown $surface hold one status event with the same words, and none for polls or renders of it',
    async ({ owner }) => {
      const held =
        'Waiting messages are held. Nothing more goes to the chat loop until you continue the queue.';
      // Holds after Continue on another client: identities only, never shown or announced.
      const second = '1c9e7a52-3b4d-4f6e-8a0b-2c4d6e8f0a1b';
      const third = '5d7f9b13-6c8e-4a2b-9d4f-7e1a3c5b7d9f';
      const alpha = waiting(1, { kind: 'text', text: 'Alpha' });
      const beta = waiting(2, { kind: 'text', text: 'Beta' });
      const gamma = waiting(3, { kind: 'text', text: 'Gamma' });
      const client = mockChatClient();
      const gate = gateway(client, {
        turns: [failed],
        items: [alpha, beta, gamma],
        hold: { token: holdToken, reason: 'failure' },
      });
      /** The gateway ends this admitted request in failure and holds the rest under a new token. */
      const failWithHold = (requestId: string, token: string) => {
        gate.state.turns = gate.state.turns.map((item) =>
          item.requestId === requestId
            ? { ...item, runStatus: 'failed' as const, error: failed.error }
            : item,
        );
        gate.state.hold = { token, reason: 'failure' };
      };
      const live = (text: string) =>
        screen.getByText(text, { selector: '[role="status"][aria-live="polite"]' });
      const additions = (records: MutationRecord[]) =>
        records.flatMap((record) => [...record.addedNodes].map((node) => node.textContent));
      const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
      const view = await load(client, { owner });
      expect(await screen.findByRole('button', { name: 'Continue queue' })).toBeVisible();
      const region = live(held);
      const textarea = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
      fireEvent.change(textarea, { target: { value: 'Draft stays' } });
      textarea.focus();
      textarea.setSelectionRange(2, 7);
      const delivered: MutationRecord[] = [];
      const observer = new MutationObserver((records) => delivered.push(...records));
      // jsdom delivers mutations while the async gateway read settles. Preserve delivered and
      // not-yet-delivered records so the assertion observes the whole interval exactly once.
      const takeRecords = () => [...delivered.splice(0), ...observer.takeRecords()];
      observer.observe(region, { childList: true, characterData: true, subtree: true });
      try {
        const first = region.firstChild;
        // Another client continues; its next request fails at once and a new hold stands. This
        // client goes straight from one hold to the next, with the very same words.
        gate.admitHead({});
        failWithHold(alpha.requestId, second);
        fireEvent.focus(window);
        await waitFor(() =>
          expect(removeNames()).toEqual([
            'Remove waiting message: Beta',
            'Remove waiting message: Gamma',
          ]),
        );
        expect(live(held)).toBe(region);
        expect(region.textContent).toBe(held);
        expect(region.firstChild).not.toBe(first);
        expect(additions(takeRecords())).toEqual([held]);
        const shown = region.firstChild;
        const proceed = screen.getByRole('button', { name: 'Continue queue' });
        expect(proceed).toHaveAccessibleDescription(
          'The last request failed. Waiting messages stay unsent until you continue. It won’t be retried.',
        );
        for (const token of [holdToken, second, third])
          expect(document.body.textContent).not.toContain(token);
        expect(textarea).toHaveFocus();
        expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([2, 7]);
        expect(textarea).toHaveValue('Draft stays');
        // Polls and renders of that same hold change nothing in the live region.
        const turnReads = client.turns.mock.calls.length;
        fireEvent.focus(window);
        await waitFor(() => expect(client.turns.mock.calls.length).toBeGreaterThan(turnReads));
        await settle();
        view.rerender(
          <ChatSurface
            client={client}
            storageKey={key}
            owner={owner}
            headerActions={<span>Same hold</span>}
          />,
        );
        await settle();
        expect(takeRecords()).toEqual([]);
        expect(region.firstChild).toBe(shown);
        expect(live(held)).toBe(region);
        // That hold is released on another client: the release itself announces nothing.
        gate.admitHead({});
        fireEvent.focus(window);
        expect(await screen.findByText('Working…')).toBeVisible();
        await waitFor(() =>
          expect(screen.queryByRole('button', { name: 'Continue queue' })).not.toBeInTheDocument(),
        );
        expect(removeNames()).toEqual(['Remove waiting message: Gamma']);
        expect(takeRecords()).toEqual([]);
        expect(region.firstChild).toBe(shown);
        // A later failure holds again with identical words: one more event, exactly once.
        failWithHold(beta.requestId, third);
        fireEvent.focus(window);
        expect(await screen.findByRole('button', { name: 'Continue queue' })).toBeVisible();
        expect(live(held)).toBe(region);
        expect(region.textContent).toBe(held);
        expect(additions(takeRecords())).toEqual([held]);
        expect(region.firstChild).not.toBe(shown);
        const reshown = region.firstChild;
        const pollReads = client.turns.mock.calls.length;
        fireEvent.focus(window);
        await waitFor(() => expect(client.turns.mock.calls.length).toBeGreaterThan(pollReads));
        await settle();
        expect(takeRecords()).toEqual([]);
        expect(region.firstChild).toBe(reshown);
        for (const token of [holdToken, second, third])
          expect(document.body.textContent).not.toContain(token);
        expect(textarea).toHaveFocus();
        expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([2, 7]);
        expect(textarea).toHaveValue('Draft stays');
        // Other statuses still update the same node in place; emptying the held queue repeats
        // nothing about the hold.
        await userEvent
          .setup()
          .click(screen.getByRole('button', { name: 'Remove waiting message: Gamma' }));
        expect(await screen.findByText('Removed. That message was not sent.')).toBe(region);
        expect(takeRecords().map((record) => record.type)).toEqual(['characterData']);
        expect(region.firstChild).toBe(reshown);
        await waitFor(() => expect(textarea).toHaveFocus());
        expect(textarea).toHaveValue('Draft stays');
        expect(removeButtons()).toHaveLength(0);
        expect(client.removeRequest).toHaveBeenCalledOnce();
        expect(client.continueQueue).not.toHaveBeenCalled();
        expect(client.send).not.toHaveBeenCalled();
        expect(client.cancel).not.toHaveBeenCalled();
      } finally {
        observer.disconnect();
      }
    },
  );
});
