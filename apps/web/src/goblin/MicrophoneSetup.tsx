import { useId, useRef, useState, useSyncExternalStore } from 'react';
import { MicrophoneController, type MicrophoneState } from '../chat/microphone.js';
import {
  Button,
  createNoticeOccurrence,
  FieldGroup,
  HelpText,
  Label,
  Notice,
  Select,
  type NoticeOccurrence,
} from '../components/ui/index.js';

const permissionText: Record<MicrophoneState['permission'], string> = {
  unknown: 'Permission is unknown. This browser has not provided a permission status.',
  prompt: 'Permission has not been granted. Check microphone to request access.',
  granted: 'Browser permission is granted. A local check is still needed to inspect input.',
  denied: 'Browser permission reports denied. Review access settings, then retry.',
};

function captureText(state: MicrophoneState): string {
  if (state.error) return state.error.message;
  if (state.status === 'checking')
    return 'Opening the microphone. Respond to any browser permission prompt.';
  if (state.status === 'active') return 'Local check is active for up to 30 seconds.';
  if (state.stoppedReason === 'selection')
    return 'Selection changed. Check microphone to use this input.';
  if (state.stoppedReason === 'hidden' || state.stoppedReason === 'pagehide')
    return 'Check stopped when this view was hidden. Start another check when ready.';
  if (state.stoppedReason === 'limit') return 'The 30-second local check has ended.';
  if (state.status === 'stopped') return 'Local check stopped.';
  return 'Microphone is not being checked.';
}

interface MicrophoneFeedback {
  text: string;
  failed: boolean;
  occurrence: NoticeOccurrence;
}
interface MicrophoneView {
  controller: MicrophoneController;
  state: MicrophoneState;
  feedback: MicrophoneFeedback | undefined;
}

/** Construction is resource-free. The committed view's subscription owns the controller. */
function createMicrophoneView() {
  const listeners = new Set<() => void>();
  let snapshot: MicrophoneView | undefined;
  let unsubscribe: (() => void) | undefined;

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      if (!snapshot) {
        const controller = new MicrophoneController();
        snapshot = { controller, state: controller.getSnapshot(), feedback: undefined };
        unsubscribe = controller.subscribe(() => {
          if (snapshot?.controller !== controller) return;
          const state = controller.getSnapshot();
          const previous = snapshot.state;
          let feedback = snapshot.feedback;
          // Meter samples and passive observations preserve dismissal, speech and report time.
          if (
            state.status !== previous.status ||
            state.error !== previous.error ||
            state.stoppedReason !== previous.stoppedReason
          ) {
            feedback =
              state.status === 'error' || state.status === 'active' || state.status === 'stopped'
                ? {
                    text: captureText(state),
                    failed: state.status === 'error',
                    occurrence: createNoticeOccurrence(),
                  }
                : undefined;
          }
          snapshot = { controller, state, feedback };
          for (const changed of listeners) changed();
        });
        void controller.refresh();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        unsubscribe?.();
        unsubscribe = undefined;
        const controller = snapshot?.controller;
        snapshot = undefined;
        controller?.dispose();
      };
    },
  };
}

/** Strict Mode replay releases the old subscription and acquires a fresh controller. */
export function MicrophoneSetup() {
  const [view] = useState(createMicrophoneView);
  const snapshot = useSyncExternalStore(view.subscribe, view.getSnapshot);
  return snapshot ? <MicrophoneControls view={snapshot} /> : null;
}

function MicrophoneControls({ view }: { view: MicrophoneView }) {
  const { controller, state, feedback } = view;
  const id = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const noticeContentRef = useRef<HTMLSpanElement>(null);
  const running = state.status === 'checking' || state.status === 'active';
  const retained =
    state.selectedDeviceId &&
    !state.devices.some((device) => device.deviceId === state.selectedDeviceId);
  const blocked = state.permission === 'denied' || state.error?.kind === 'blocked';
  const closeNotice = () => {
    if (noticeContentRef.current?.closest('[data-notice]')?.contains(document.activeElement))
      headingRef.current?.focus();
  };

  return (
    <section aria-labelledby={`${id}-heading`} className="grid min-w-0 gap-3">
      <h3
        id={`${id}-heading`}
        ref={headingRef}
        tabIndex={-1}
        className="font-semibold text-heading"
      >
        Microphone on this device
      </h3>
      <p className="text-sm text-muted">
        This optional check stays on this device. It saves and sends no audio, sends no message, and
        starts no loop. Text chat works without it.
      </p>
      <p className="text-sm text-muted">
        Local microphone access is separate from gateway voice availability. You can check input
        here even when gateway voice is unavailable. This does not enable hands-free listening or
        change mute.
      </p>
      <FieldGroup>
        <Label htmlFor={`${id}-device`}>Microphone</Label>
        <Select
          id={`${id}-device`}
          value={state.selectedDeviceId}
          onChange={(event) => controller.selectDevice(event.target.value)}
          aria-describedby={`${id}-selection`}
        >
          {state.devices.map((device) => (
            <option key={device.deviceId} value={device.deviceId}>
              {device.label}
            </option>
          ))}
          {retained ? (
            <option value={state.selectedDeviceId}>
              {state.selectionAvailable === false
                ? 'Saved microphone (unavailable)'
                : 'Saved microphone (not yet identified)'}
            </option>
          ) : null}
        </Select>
        <HelpText id={`${id}-selection`}>
          {state.selectionAvailable === false
            ? 'The selected input is unavailable. Reconnect it or select another microphone, then check again. Your choice is retained.'
            : !state.devicesKnown
              ? 'Device names or availability may remain hidden until access is granted. Selecting an input never starts capture.'
              : 'This choice is used by the next check or recording. Changing it stops this check. It does not start another.'}
        </HelpText>
      </FieldGroup>
      <p className="text-sm" data-testid="microphone-permission">
        {permissionText[state.permission]}
      </p>
      <p className="text-sm" data-testid="microphone-capture">
        {captureText(state)}
      </p>
      {blocked ? (
        <div className="grid gap-2 text-sm wrap-anywhere">
          <p>
            Review microphone permission for <strong>{window.location.origin}</strong> in this
            browser’s site settings, then select Retry microphone.
          </p>
          <p>
            In Chrome: Settings → Privacy and security → Site settings → Microphone. In Edge:
            Settings → site permissions → Microphone.
          </p>
          <p>
            If access remains blocked on Windows 11, review Settings → Privacy &amp; security →
            Microphone, including applicable app and desktop access. Browser policy may also
            restrict access. Goblin cannot tell which layer blocked this request or inspect those
            settings.
          </p>
        </div>
      ) : null}
      <div className="grid gap-1">
        <Label htmlFor={`${id}-level`}>Local input level</Label>
        <meter
          id={`${id}-level`}
          min={0}
          max={1}
          value={state.level}
          aria-describedby={`${id}-level-help`}
          className="h-5 w-full"
        />
        <HelpText id={`${id}-level-help`}>
          Speak during a check and watch for movement. Zero can mean silence. Permission or meter
          movement alone does not prove useful speech or gateway readiness. No sound is played back.
        </HelpText>
      </div>
      <div className="flex flex-wrap gap-2">
        {running ? (
          <Button variant="outline" onClick={controller.stop}>
            Stop check
          </Button>
        ) : state.supported ? (
          <Button
            onClick={() => {
              void controller.start();
            }}
          >
            {state.error || blocked ? 'Retry microphone' : 'Check microphone'}
          </Button>
        ) : null}
      </div>
      {feedback ? (
        <Notice
          {...(feedback.failed
            ? { kind: 'error' as const }
            : { kind: 'report' as const, tone: 'info' as const })}
          occurrence={feedback.occurrence}
          aria-label="Microphone notice"
          onClose={closeNotice}
        >
          <span ref={noticeContentRef}>{feedback.text}</span>
        </Notice>
      ) : null}
    </section>
  );
}
