import { useId } from 'react';
import { Card, HelpText, SegmentedControl } from '../components/ui/index.js';
import {
  COMPOSITION_MODES,
  useCompositionMode,
  type CompositionMode,
} from '../lib/composition-mode.js';

const COMPOSITION_LABELS: Record<CompositionMode, string> = {
  'voice-message': 'Voice message',
  dictation: 'Dictation',
};
const COMPOSITION_OPTIONS = COMPOSITION_MODES.map((mode) => ({
  value: mode,
  label: COMPOSITION_LABELS[mode],
}));
/** The same choice, described for where it is offered. */
const HELP = {
  owner:
    'Voice message is the default: the recording is sent, and the Chat loop’s audio settings transcribe it. Dictation transcribes with the Voice setup below and puts the text in the message box for you to edit before sending. The choice applies at once and is remembered in this browser.',
  device:
    'Voice message is the default: the recording is sent, and this device’s chat loop transcribes it. Dictation transcribes with the gateway’s voice setup and puts the text in the message box for you to edit before sending. The choice applies at once and is remembered in this browser.',
} as const;

/**
 * How the Chat microphone composes a message in this browser (#623), on the theme's shared
 * segmented control: Voice message (the default, today's behaviour) or Dictation. It is a client
 * preference kept in this browser (lib/composition-mode.ts), not voice setup: it sends nothing to
 * the gateway and reads no API. Voice setup and provider routing belong to the gateway owner, so
 * the gateway's Settings page and the paired Goblin settings sheet both present this one control.
 */
export function ChatInputControl({ audience }: { audience: 'owner' | 'device' }) {
  const [mode, setMode] = useCompositionMode();
  const helpId = useId();
  return (
    <div className="grid gap-1.5">
      <SegmentedControl
        legend="Microphone"
        name="composition-mode"
        options={COMPOSITION_OPTIONS}
        value={mode}
        onChange={setMode}
        describedBy={helpId}
      />
      <HelpText id={helpId}>{HELP[audience]}</HelpText>
    </div>
  );
}

/** The gateway Settings card: a card of its own, apart from VoiceSection's owner setup. */
export function ChatInputSection() {
  return (
    <Card title="Chat input">
      <ChatInputControl audience="owner" />
    </Card>
  );
}
