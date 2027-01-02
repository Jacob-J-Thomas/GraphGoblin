import { useCallback, useEffect, useRef, useState } from 'react';
import { ChatApiError, type ChatClient } from './client.js';

export const spokenRepliesKey = (deviceId: string) =>
  `graphgoblin.goblin.spoken-replies.v1/${encodeURIComponent(deviceId)}`;

/** Longer than the gateway gives its engine, so only a lost or very slow connection reaches it. */
const SPEECH_DEADLINE_MS = 75_000;
/** Mono PCM16 at 22 050 Hz. A clip that plays this much longer than it lasts has stalled. */
const SPEECH_BYTES_PER_MS = 44.1;
const STALL_MS = 15_000;

const UNAVAILABLE = ['SPEECH_UNAVAILABLE', 'SPEECH_EMPTY', 'SPEECH_CANCELLED'];

/** On unless turned off. A choice that cannot be read stays quiet. */
function readChoice(deviceId: string | undefined): boolean {
  if (!deviceId) return false;
  try {
    return localStorage.getItem(spokenRepliesKey(deviceId)) !== 'off';
  } catch {
    return false;
  }
}

/**
 * Reads the reply to a voice request aloud on a paired device (#722). The audio lives only while it
 * plays. The text is always the reply; speech that fails is reported beside it and changes nothing.
 */
export function useSpokenReplies({
  client,
  deviceId,
  onProblem,
}: {
  client: ChatClient;
  /** Absent in owner Chat, which stays silent. */
  deviceId: string | undefined;
  onProblem: (message: string) => void;
}) {
  const [enabled, setEnabledState] = useState(() => readChoice(deviceId));
  const [speaking, setSpeaking] = useState(false);
  const [unavailable, setUnavailable] = useState<string>();
  const stopRef = useRef<(() => void) | undefined>(undefined);
  const live = useRef({ client, enabled, onProblem });
  live.current = { client, enabled, onProblem };

  const stop = useCallback(() => stopRef.current?.(), []);
  useEffect(() => {
    setEnabledState(readChoice(deviceId));
    setUnavailable(undefined);
    // Another device or credential never inherits speech in progress.
    return stop;
  }, [client, deviceId, stop]);

  const setEnabled = (next: boolean) => {
    if (!deviceId) return;
    live.current.enabled = next;
    setEnabledState(next);
    if (!next) stop();
    try {
      if (next) localStorage.removeItem(spokenRepliesKey(deviceId));
      else localStorage.setItem(spokenRepliesKey(deviceId), 'off');
    } catch {
      /* The choice still applies until this page closes. */
    }
  };

  /** Settles when the reply has been heard, stopped or could not be spoken. Never rejects. */
  const speak = useCallback(
    async (turnId: string): Promise<void> => {
      stop();
      if (!live.current.enabled) return;
      const controller = new AbortController();
      const { signal } = controller;
      const cancel = () => controller.abort();
      let late = false;
      const deadline = setTimeout(() => {
        late = true;
        cancel();
      }, SPEECH_DEADLINE_MS);
      stopRef.current = cancel;
      setSpeaking(true);
      try {
        const audio = await live.current.client.speech(turnId, signal);
        clearTimeout(deadline);
        if (!signal.aborted) await play(audio, signal);
        setUnavailable(undefined);
      } catch (error) {
        if (signal.aborted && !late) return;
        if (error instanceof ChatApiError && UNAVAILABLE.includes(error.code)) {
          // Nothing went wrong with this reply, so there is no notice; the option explains it.
          if (error.code === 'SPEECH_UNAVAILABLE') setUnavailable(error.message);
        } else
          live.current.onProblem(
            error instanceof DOMException && error.name === 'NotAllowedError'
              ? 'This browser blocked the spoken reply. The text is above. Allow sound for this site to hear replies.'
              : 'The reply couldn’t be spoken. The text is above.',
          );
      } finally {
        clearTimeout(deadline);
        if (stopRef.current === cancel) {
          stopRef.current = undefined;
          setSpeaking(false);
        }
      }
    },
    [stop],
  );
  return { enabled, setEnabled, speaking, unavailable, speak, stop };
}

/**
 * Plays from an element in the page, because hands-free finds playing media there and stops
 * listening, so Goblin never answers its own voice.
 */
async function play(blob: Blob, signal: AbortSignal): Promise<void> {
  const url = URL.createObjectURL(blob);
  const audio = document.createElement('audio');
  audio.hidden = true;
  audio.src = url;
  document.body.append(audio);
  let settled = () => {};
  let stall: ReturnType<typeof setTimeout> | undefined;
  try {
    const finished = new Promise<void>((resolve, reject) => {
      settled = resolve;
      signal.addEventListener('abort', settled);
      audio.addEventListener('ended', settled);
      // A headset or system control paused it. Nothing here resumes it, so it is over.
      audio.addEventListener('pause', settled);
      const failed = () => reject(new Error('playback failed'));
      audio.addEventListener('error', failed);
      stall = setTimeout(failed, blob.size / SPEECH_BYTES_PER_MS + STALL_MS);
    });
    await Promise.race([finished, audio.play().then(() => finished)]);
  } finally {
    clearTimeout(stall);
    signal.removeEventListener('abort', settled);
    audio.pause();
    audio.remove();
    URL.revokeObjectURL(url);
  }
}
