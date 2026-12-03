import { useId } from 'react';
import { Page, PageHeader } from '../components/layout/index.js';
import { Card, HelpText, SegmentedControl } from '../components/ui/index.js';
import {
  COMPOSITION_MODES,
  useCompositionMode,
  type CompositionMode,
} from '../lib/composition-mode.js';
import { ApiKeysSection, BrowserKeySection } from './sections/ApiKeysSection.js';
import { AppearanceSection } from './sections/AppearanceSection.js';
import { ClassifierModelsSection } from './sections/ClassifierModelsSection.js';
import { ExecutionDefaultsSection } from './sections/ExecutionDefaultsSection.js';
import { DefaultsSection } from './sections/DefaultsSection.js';
import { ModelCatalogSection } from './sections/ModelCatalogSection.js';
import { InstallSection, PreflightSection } from './sections/PreflightSection.js';
import { SecretsSection } from './sections/SecretsSection.js';
import { VoiceSection } from './sections/VoiceSection.js';

const COMPOSITION_LABELS: Record<CompositionMode, string> = {
  'voice-message': 'Voice message',
  dictation: 'Dictation',
};
const COMPOSITION_OPTIONS = COMPOSITION_MODES.map((mode) => ({
  value: mode,
  label: COMPOSITION_LABELS[mode],
}));

/**
 * How the Chat microphone composes a message in this browser (#623), on the theme's shared
 * segmented control: Voice message (the default, today's behaviour) or Dictation. It is a client
 * preference kept in this browser (lib/composition-mode.ts), not voice setup: it sends nothing to
 * the gateway and reads no API. Voice setup and provider routing belong to the gateway owner in
 * VoiceSection, so this is a card of its own.
 */
function ChatInputSection() {
  const [mode, setMode] = useCompositionMode();
  const helpId = useId();
  return (
    <Card title="Chat input">
      <div className="grid gap-1.5">
        <SegmentedControl
          legend="Microphone"
          name="composition-mode"
          options={COMPOSITION_OPTIONS}
          value={mode}
          onChange={setMode}
          describedBy={helpId}
        />
        <HelpText id={helpId}>
          Voice message is the default: the recording is sent, and the Chat loop’s audio settings
          transcribe it. Dictation transcribes with the Voice setup below and puts the text in the
          message box for you to edit before sending. The choice applies at once and is remembered
          in this browser.
        </HelpText>
      </div>
    </Card>
  );
}

/**
 * Settings: appearance, chat input, model connections, voice, defaults, classifier models,
 * secrets, API keys, harness preflight, install.
 */
export function SettingsPage() {
  return (
    <Page>
      <PageHeader title="Settings" />
      <AppearanceSection />
      <ChatInputSection />
      <ModelCatalogSection />
      <VoiceSection />
      <DefaultsSection />
      <ClassifierModelsSection />
      <ExecutionDefaultsSection />
      <SecretsSection />
      <ApiKeysSection />
      <BrowserKeySection />
      <PreflightSection />
      <InstallSection />
    </Page>
  );
}
