import { useEffect, useId, useRef, useState } from 'react';
import { Button, Dialog, Label, Select, Switch } from '../components/ui/index.js';
import type { useSpokenReplies } from '../chat/useSpokenReplies.js';
import type { useHandsFree } from './useHandsFree.js';

type Controls = ReturnType<typeof useHandsFree>;
const states: Record<Controls['snapshot']['status'], string> = {
  paused: 'Paused during playback',
  muted: 'Muted',
  loading: 'Loading local speech recognition…',
  standby: 'Waiting for “Hey Goblin”',
  'waiting-speech': 'Wake phrase heard. Waiting for your request…',
  recording: 'Recording your request…',
  'pending-send': 'Silence detected. Sending shortly…',
  finalizing: 'Finishing your recording…',
  sending: 'Sending your request…',
  unavailable: 'Unavailable',
};
const errors: Record<string, string> = {
  unsupported: 'This browser cannot run local hands-free recognition. Use manual recording.',
  busy: 'Another tab or microphone control is using the microphone. Finish there, then resume here.',
  microphone:
    'Check this site’s microphone permission and the selected microphone in Settings, then resume.',
  engine: 'Local speech recognition could not load. Reconnect to load its files, then resume.',
  overloaded:
    'This device could not keep up with local speech recognition. Close other apps, then resume.',
  handoff:
    'This request was not confirmed. Resolve its draft or delivery status before resuming. Nothing is automatically retried.',
  interrupted:
    'Listening stopped after a device or audio interruption. Check the microphone, then resume.',
  identity: 'Listening stopped because this chat changed. Resume when the chat is ready.',
  timeout: 'Listening stopped while waiting for the microphone. Check access, then resume.',
  audio: 'This recording could not be completed. Nothing was sent. Resume to try a new request.',
};

/** The mute and capture state stay visible while the recipe remains in the conversation. */
export function HandsFreeControls({
  controls,
  reason,
  onStatus,
  waitingForReply,
  spokenReplies,
}: {
  controls: Controls;
  reason?: string | undefined;
  waitingForReply: boolean;
  spokenReplies: ReturnType<typeof useSpokenReplies>;
  onStatus: (status: string) => void;
}) {
  const id = useId();
  const optionsRef = useRef<HTMLButtonElement>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const prefs = controls.preferences;
  const state = !prefs
    ? 'Off'
    : !prefs.storageAvailable
      ? 'Unavailable: device preferences cannot be saved.'
      : !prefs.enabled
        ? 'Off'
        : prefs.muted
          ? 'Muted'
          : controls.paused
            ? 'Paused'
            : spokenReplies.speaking
              ? 'Speaking the reply…'
              : controls.playbackActive
                ? 'Paused during playback'
                : waitingForReply && controls.snapshot.status === 'sending'
                  ? 'Waiting for your reply…'
                  : states[controls.snapshot.status];
  const lastStateRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (lastStateRef.current === state) return;
    const initialOff = lastStateRef.current === undefined && state === 'Off';
    lastStateRef.current = state;
    // ChatSurface owns the existing polite control-status region; no independent live region.
    if (!initialOff) onStatus(`Hands-free: ${state}`);
  }, [state, onStatus]);
  if (!prefs) return null;
  const canResume =
    prefs.storageAvailable &&
    !controls.playbackActive &&
    (!prefs.enabled ||
      prefs.muted ||
      controls.paused ||
      ['muted', 'unavailable'].includes(controls.snapshot.status));
  const capture = ['recording', 'pending-send'].includes(controls.snapshot.status);
  return (
    <section aria-label="Hands-free" className="mb-3 grid gap-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <p id={`${id}-state`} className="w-full min-w-0 text-muted">
          <span className="font-medium text-default">Hands-free:</span> {state}
        </p>
        {canResume && !reason ? (
          <Button
            size="sm"
            variant="outline"
            aria-describedby={prefs.enabled ? `${id}-state` : `${id}-privacy ${id}-state`}
            onClick={controls.activate}
          >
            {prefs.enabled ? 'Resume hands-free' : 'Enable hands-free'}
          </Button>
        ) : null}
        {prefs.enabled && !prefs.muted && !controls.paused ? (
          <Button size="sm" variant="outline" onClick={controls.mute}>
            Mute hands-free
          </Button>
        ) : null}
        {spokenReplies.speaking ? (
          <Button size="sm" variant="outline" onClick={spokenReplies.stop}>
            Stop speaking
          </Button>
        ) : null}
        {capture ? (
          <>
            <Button size="sm" onClick={controls.manualSend}>
              Send request now
            </Button>
            <Button size="sm" variant="ghost" onClick={controls.cancel}>
              Cancel request recording
            </Button>
          </>
        ) : null}
        <Button
          ref={optionsRef}
          size="sm"
          variant="ghost"
          aria-haspopup="dialog"
          onClick={() => setOptionsOpen(true)}
        >
          Hands-free options
        </Button>
      </div>
      {!prefs.enabled && canResume && !reason ? (
        <p id={`${id}-privacy`} className="text-xs text-muted">
          Wake detection is local. Only your request is sent.
        </p>
      ) : null}
      {prefs.enabled && !prefs.muted && controls.paused ? (
        <p className="text-xs text-muted">Resume starts listening in this tab.</p>
      ) : null}
      {controls.snapshot.error || !prefs.storageAvailable ? (
        <p className="text-xs text-muted">Open Hands-free options for recovery.</p>
      ) : null}
      <Dialog
        open={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        returnFocus={() => optionsRef.current}
        title="Hands-free options"
        description="Local listening and request sending for this paired device."
      >
        <div className="grid gap-3 text-sm">
          {reason ? (
            <p id={`${id}-reason`} className="text-muted">
              {reason}
            </p>
          ) : null}
          {prefs.enabled && !prefs.muted && controls.paused ? (
            <p className="text-muted">
              Choose Resume to start listening in this tab. Opening or reloading Goblin keeps your
              settings and waits for this action.
            </p>
          ) : null}
          {controls.snapshot.error ? (
            <p className="text-muted">{errors[controls.snapshot.error]}</p>
          ) : null}
          {!prefs.storageAvailable ? (
            <p className="text-muted">
              Enable storage for this site before enabling hands-free again. Listening stays
              stopped.
            </p>
          ) : null}
          <p id={`${id}-privacy-detail`} className="text-muted">
            Wake detection stays on this device. Only your request after “Hey Goblin” is uploaded
            through this chat’s voice route. A wake phrase alone sends nothing.
          </p>
          <div className="flex items-center gap-3">
            <Label htmlFor={`${id}-enabled`}>Allow hands-free on this paired device</Label>
            <Switch
              id={`${id}-enabled`}
              checked={prefs.enabled}
              aria-describedby={`${id}-privacy-detail`}
              onCheckedChange={(enabled) => (enabled ? controls.activate() : controls.disable())}
            />
          </div>
          <div className="grid max-w-xs gap-1">
            <Label htmlFor={`${id}-silence`}>Silence before Send</Label>
            <Select
              id={`${id}-silence`}
              value={prefs.silenceMs}
              onChange={(event) => controls.setSilenceMs(Number(event.target.value))}
            >
              {[1000, 1500, 2000, 2500, 3000, 3500, 4000, 5000].map((value) => (
                <option key={value} value={value}>
                  {value / 1000} seconds{value === 2500 ? ' (default)' : ''}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid gap-1">
            <div className="flex items-center gap-3">
              <Label htmlFor={`${id}-spoken`}>Speak replies to voice requests</Label>
              <Switch
                id={`${id}-spoken`}
                checked={spokenReplies.enabled}
                aria-describedby={`${id}-spoken-detail`}
                onCheckedChange={spokenReplies.setEnabled}
              />
            </div>
            <p id={`${id}-spoken-detail`} className="text-xs text-muted">
              {spokenReplies.unavailable ??
                'Replies use the built-in voice of a Mac gateway; other gateways have none. Typed messages get text only.'}
            </p>
          </div>
          <p className="text-xs text-muted">
            Resuming speech before Send continues the same request. Mute stops the microphone and
            stays muted after restart. Listening may stop if the browser or device suspends audio;
            use Resume after an interruption.
          </p>
        </div>
      </Dialog>
    </section>
  );
}
