import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { BrowserHandsFree } from '../chat/hands-free/browser/runtime.js';
import { setChatSubmissionUnresolved } from '../pwa/chat-update-guard.js';
import { createHandsFreePreferences } from './hands-free-preferences.js';

type Snapshot = ReturnType<BrowserHandsFree['getSnapshot']>;
const idle: Snapshot = {
  status: 'muted',
  identity: undefined,
  error: undefined,
  dirty: false,
  active: false,
};

/** Listening is a local device choice. The caller alone owns the existing upload/send path. */
export function useHandsFree({
  deviceId,
  storageKey,
  identity,
  eligible,
  isEligible,
  onReady,
  onStop,
}: {
  deviceId: string | undefined;
  storageKey: string;
  identity: string;
  eligible: boolean;
  isEligible: (identity: string) => boolean;
  onReady: (pcm: ArrayBuffer, identity: string) => Promise<boolean>;
  onStop: () => void;
}) {
  const preferences = useMemo(
    () => (deviceId ? createHandsFreePreferences(deviceId) : undefined),
    [deviceId],
  );
  const prefs = useSyncExternalStore(
    preferences?.subscribe ?? (() => () => {}),
    preferences?.getSnapshot ?? (() => undefined),
  );
  const [snapshot, setSnapshot] = useState<Snapshot>(idle);
  // Stored consent survives relaunch; selecting this tab's conversation and unlocking audio
  // still require its own Enable/Resume gesture. Proven same-page replies may re-arm below.
  const [armed, setArmed] = useState(false);
  const [playbackActive, setPlaybackActive] = useState(false);
  const runtimeRef = useRef<BrowserHandsFree | undefined>(undefined);
  const startedRef = useRef<string | undefined>(undefined);
  const rearmRef = useRef(false);
  const handoffRef = useRef(false);
  const live = useRef({ identity, isEligible, onReady, onStop, prefs, armed });
  live.current = { identity, isEligible, onReady, onStop, prefs, armed };
  const marker = `${storageKey}.hands-free`;
  const allowed = (candidate: string) => {
    const current = live.current;
    return (
      candidate === current.identity &&
      Boolean(
        current.prefs?.enabled &&
        !current.prefs.muted &&
        current.prefs.storageAvailable &&
        current.armed,
      ) &&
      current.isEligible(candidate)
    );
  };
  useEffect(() => {
    // A replacement paired device/runtime cannot inherit a gesture or arming decision from
    // the previous one. Same-device reply rearming does not recreate this effect.
    live.current.armed = false;
    setArmed(false);
    rearmRef.current = false;
    handoffRef.current = false;
    if (!preferences) {
      setSnapshot(idle);
      return;
    }
    const runtime = new BrowserHandsFree({
      isEligible: (candidate) => allowed(candidate),
      onReady: async (pcm, candidate) => {
        // No capture callback survives a pairing/conversation change or deliberate stop.
        if (!allowed(candidate)) return false;
        handoffRef.current = true;
        let admitted = false;
        try {
          admitted = await live.current.onReady(pcm, candidate);
        } finally {
          // A disposed device's late result cannot change the replacement tab's local arm.
          if (runtimeRef.current === runtime) {
            handoffRef.current = false;
            rearmRef.current = admitted;
            if (!admitted) {
              live.current.armed = false;
              setArmed(false);
            }
          }
        }
        return admitted;
      },
      silenceMs: preferences.getSnapshot().silenceMs,
    });
    runtimeRef.current = runtime;
    const changed = () => {
      const next = runtime.getSnapshot();
      if (next.status === 'unavailable') live.current.onStop();
      // Synchronous with the runtime transition: an update cannot pass before React renders it.
      setChatSubmissionUnresolved(marker, next.dirty || next.status === 'sending');
      setSnapshot(next);
    };
    const unsubscribe = runtime.subscribe(changed);
    const stopPreferences = preferences.subscribe((source) => {
      const next = preferences.getSnapshot();
      live.current.prefs = next;
      runtime.setSilenceMs(next.silenceMs);
      // Shared consent is not an instruction to choose this tab's conversation. A peer may
      // stop every tab, but only a local Enable/Resume may start an inactive one.
      if (
        source === 'storage' &&
        (!runtime.getSnapshot().active || !next.enabled || next.muted || !next.storageAvailable)
      ) {
        live.current.armed = false;
        setArmed(false);
        rearmRef.current = false;
      }
      if (!next.enabled || next.muted || !next.storageAvailable) {
        rearmRef.current = false;
        live.current.onStop();
        runtime.mute();
      }
    });
    let playingMedia: HTMLMediaElement[] = [];
    let playbackObserver: MutationObserver | undefined;
    let disposed = false;
    const playback = () => {
      playingMedia = [...document.querySelectorAll('audio, video')].filter(
        (element): element is HTMLMediaElement =>
          element instanceof HTMLMediaElement && !element.paused && !element.ended,
      );
      const playing = playingMedia.length > 0;
      if (playing) {
        playbackObserver ??= new MutationObserver(() => {
          // A detached preview's pause cannot bubble to document. Watch only while playing,
          // and ignore ordinary chat mutations so they cannot repeatedly cancel recognition.
          if (!disposed && playingMedia.some((element) => !element.isConnected)) playback();
        });
        playbackObserver.observe(document, { childList: true, subtree: true });
      } else playbackObserver?.disconnect();
      runtime.setPlaybackActive(playing);
      setPlaybackActive(playing);
    };
    const pagehide = () => live.current.onStop();
    window.addEventListener('pagehide', pagehide);
    document.addEventListener('play', playback, true);
    document.addEventListener('pause', playback, true);
    document.addEventListener('ended', playback, true);
    playback();
    changed();
    return () => {
      disposed = true;
      playbackObserver?.disconnect();
      playingMedia = [];
      unsubscribe();
      stopPreferences();
      runtime.dispose();
      if (runtimeRef.current === runtime) runtimeRef.current = undefined;
      startedRef.current = undefined;
      setChatSubmissionUnresolved(marker, false);
      window.removeEventListener('pagehide', pagehide);
      document.removeEventListener('play', playback, true);
      document.removeEventListener('pause', playback, true);
      document.removeEventListener('ended', playback, true);
    };
  }, [preferences, marker]);
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    // onReady has already released microphone resources. A send may assign its own new
    // conversation while awaiting admission; let that fixed handoff settle before rearming.
    if (!handoffRef.current) runtime.stop();
    rearmRef.current = false;
    startedRef.current = undefined;
  }, [identity]);
  useEffect(() => {
    const runtime = runtimeRef.current;
    if (!runtime || snapshot.active || playbackActive || !allowed(identity)) return;
    // A proven handoff may return to wake standby after its reply. An uncertain result never does.
    const restart = rearmRef.current && snapshot.status === 'muted';
    if (!eligible || (startedRef.current === identity && !restart)) return;
    startedRef.current = identity;
    rearmRef.current = false;
    void runtime.start(identity);
  }, [eligible, identity, prefs, armed, playbackActive, snapshot.status, snapshot.active]);
  const pause = () => {
    live.current.onStop();
    live.current.armed = false;
    setArmed(false);
    rearmRef.current = false;
    runtimeRef.current?.stop();
  };
  const activate = () => {
    if (!preferences?.update({ enabled: true, muted: false })) {
      pause();
      return;
    }
    live.current.prefs = preferences.getSnapshot();
    live.current.armed = true;
    setArmed(true);
    rearmRef.current = false;
    startedRef.current = playbackActive ? undefined : identity;
    // The explicit gesture enters start before any model-loading await.
    void runtimeRef.current?.start(identity);
  };
  return {
    preferences: prefs,
    snapshot,
    paused: !armed,
    playbackActive,
    activate,
    mute: () => {
      pause();
      preferences?.update({ muted: true });
    },
    disable: () => {
      pause();
      preferences?.update({ enabled: false, muted: true });
    },
    setSilenceMs: (silenceMs: number) => {
      if (!preferences?.update({ silenceMs })) pause();
      runtimeRef.current?.setSilenceMs(silenceMs);
    },
    pause,
    manualSend: () => runtimeRef.current?.manualSend(),
    cancel: () => runtimeRef.current?.cancel(),
  };
}
