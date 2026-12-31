import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChatInputControl } from '../chat/ChatInputSection.js';
import { ChatSurface } from '../chat/ChatSurface.js';
import { ChatApiError, createChatClient } from '../chat/client.js';
import { GoblinMark, Icon } from '../components/icons/index.js';
import {
  Button,
  ConfirmAction,
  createNoticeOccurrence,
  Dialog,
  HelpText,
  Notice,
  type NoticeOccurrence,
} from '../components/ui/index.js';
import { useOnline } from '../lib/online.js';
import {
  DEVICE_CREDENTIAL_KEY,
  CredentialStorageError,
  GOBLIN_CHAT_STORAGE_KEY,
  forgetDevice,
  readDeviceRecord,
  type DeviceRecord,
} from './credentials.js';
import { PairScreen, type GoblinNoticeEvent } from './PairScreen.js';
import { installationGuidance, useInstall } from './useInstall.js';
import { capturePairingCode } from './connection.js';
import { MicrophoneSetup } from './MicrophoneSetup.js';

type Connection = 'checking' | 'connected' | 'unreachable';

const storageHelp =
  'Pairing needs site storage. Enable it for this site or leave private browsing to continue.';
const installHelp = 'Use your browser’s install option to install Goblin.';

/** Called for a real result, never for a render, a presentation move or a poll. */
function resultNotice(
  kind: GoblinNoticeEvent['kind'],
  text: string,
  help?: string,
): GoblinNoticeEvent {
  return {
    ...(kind === 'report' ? { kind, tone: 'info' as const } : { kind }),
    text,
    occurrence: createNoticeOccurrence(),
    ...(help ? { help } : {}),
  };
}

/** The same result can move; the shared Notice owns its dismissal, clock and announcement. */
function GoblinResult({
  event,
  name = 'Device notice',
  focusId,
}: {
  event: GoblinNoticeEvent;
  name?: string;
  focusId: string;
}) {
  const contentRef = useRef<HTMLSpanElement>(null);
  return (
    <>
      <Notice
        {...event}
        aria-label={name}
        onClose={() => {
          const content = contentRef.current;
          if (!content?.closest('[data-notice]')?.contains(document.activeElement)) return;
          // A notice inside Settings stays inside that modal; neither target performs an action.
          const heading = content.closest('dialog')?.querySelector<HTMLElement>('h2');
          (heading ?? document.getElementById(focusId))?.focus();
        }}
      >
        <span ref={contentRef}>{event.text}</span>
      </Notice>
      {event.help ? <HelpText>{event.help}</HelpText> : null}
    </>
  );
}

export function GoblinApp({ initialCode }: { initialCode: string }) {
  const [initial] = useState(() => {
    try {
      return { record: readDeviceRecord(), notice: undefined };
    } catch {
      return {
        record: undefined,
        notice: resultNotice('error', new CredentialStorageError().message, storageHelp),
      };
    }
  });
  const [record, setRecord] = useState<DeviceRecord | undefined>(initial.record);
  const [linkCode, setLinkCode] = useState(initialCode);
  const [pairLink, setPairLink] = useState(Boolean(initialCode));
  const [notice, setNotice] = useState<GoblinNoticeEvent | undefined>(initial.notice);
  const [lostAccess, setLostAccess] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [microphoneOffer, setMicrophoneOffer] = useState(false);
  const dialogOpen = sheet || microphoneOffer;
  const [sheetNotice, setSheetNotice] = useState<GoblinNoticeEvent>();
  const explicitCheckRef = useRef(false);
  const [connection, setConnection] = useState<Connection>('checking');
  const [checked, setChecked] = useState<Date>();
  const [checkCount, setCheckCount] = useState(0);
  const [sessionLabel, setSessionLabel] = useState('');
  const online = useOnline();
  const [offlineOccurrence, setOfflineOccurrence] = useState<NoticeOccurrence | undefined>(() =>
    online ? undefined : createNoticeOccurrence(),
  );
  // Only actual browser connectivity retires an outage. Screen and dialog state do not.
  if (online && offlineOccurrence) setOfflineOccurrence(undefined);
  if (!online && !offlineOccurrence) setOfflineOccurrence(createNoticeOccurrence());
  const install = useInstall();
  const device = record?.kind === 'device' ? record : undefined;
  const client = useMemo(
    () =>
      createChatClient({
        getToken: () => device?.deviceToken,
        fetch: (url, init) =>
          globalThis.fetch(url, {
            ...init,
            credentials: 'omit',
            referrerPolicy: 'no-referrer',
          }),
      }),
    [device?.deviceToken],
  );
  useEffect(() => {
    if (device && !pairLink && !document.querySelector('dialog[open]'))
      document.getElementById('goblin-heading')?.focus();
  }, [device, pairLink]);

  useEffect(() => {
    const load = () => {
      try {
        setRecord(readDeviceRecord());
      } catch {
        setRecord(undefined);
        setNotice(resultNotice('error', new CredentialStorageError().message, storageHelp));
      }
    };
    const changed = (event: StorageEvent) => {
      if (event.key !== null && event.key !== DEVICE_CREDENTIAL_KEY) return;
      setNotice(undefined);
      setSheet(false);
      setMicrophoneOffer(false);
      setSheetNotice(undefined);
      setSessionLabel('');
      // Each tab owns its sessionStorage. Sign-out in a different tab also clears this draft.
      try {
        sessionStorage.removeItem(GOBLIN_CHAT_STORAGE_KEY);
      } catch {
        setNotice(resultNotice('error', new CredentialStorageError().message, storageHelp));
      }
      load();
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);

  useEffect(() => {
    const capture = () => {
      const code = capturePairingCode();
      if (!code) return;
      setLinkCode(code);
      setSheet(false);
      setMicrophoneOffer(false);
      setPairLink(true);
      setLostAccess(false);
    };
    window.addEventListener('hashchange', capture);
    return () => window.removeEventListener('hashchange', capture);
  }, []);

  const loseAccess = useCallback(() => {
    setNotice(undefined);
    setSheetNotice(undefined);
    setSessionLabel('');
    setConnection('checking');
    try {
      forgetDevice();
    } catch {
      setNotice(resultNotice('error', new CredentialStorageError().message, storageHelp));
    }
    setRecord(undefined);
    setSheet(false);
    setMicrophoneOffer(false);
    setLostAccess(true);
  }, []);

  useEffect(() => {
    if (!device || !online || pairLink) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let delay = 2_000;
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const session = await client.session(controller.signal);
        if (controller.signal.aborted) return;
        if (session.audience.kind !== 'device') {
          loseAccess();
          return;
        }
        setSessionLabel(session.label);
        setConnection('connected');
        setChecked(new Date());
        if (explicitCheckRef.current) {
          setSheetNotice(resultNotice('report', 'Connected.'));
          explicitCheckRef.current = false;
        }
        delay = 30_000;
      } catch (cause) {
        if (controller.signal.aborted) return;
        if (cause instanceof ChatApiError && cause.status === 401) {
          loseAccess();
          return;
        }
        setConnection('unreachable');
        if (explicitCheckRef.current) {
          setSheetNotice(resultNotice('warning', 'Can’t reach the gateway.'));
          explicitCheckRef.current = false;
        }
        delay = Math.min(delay * 2, 30_000);
      }
      timer = setTimeout(() => {
        void check();
      }, delay);
    };
    const visible = () => {
      clearTimeout(timer);
      if (document.visibilityState === 'visible') void check();
    };
    void check();
    document.addEventListener('visibilitychange', visible);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [client, device, online, pairLink, checkCount, loseAccess]);

  function signOut(): Promise<void> {
    forgetDevice();
    setRecord(undefined);
    setSheet(false);
    setMicrophoneOffer(false);
    setSheetNotice(undefined);
    setSessionLabel('');
    setNotice(resultNotice('report', 'Signed out on this device.'));
    return Promise.resolve();
  }
  const signOutConsequences = (
    <p>
      This browser forgets its pairing, unsent draft and the conversation shown here. The gateway
      keeps this device’s record, history and any requests already sent. To remove its access,
      revoke it on the gateway’s Devices page. A request in progress keeps running on the gateway.
    </p>
  );

  const outage: GoblinNoticeEvent | undefined = offlineOccurrence
    ? { kind: 'warning', text: 'You’re offline.', occurrence: offlineOccurrence }
    : undefined;

  if (lostAccess)
    return (
      <main className="mx-auto grid min-h-[100dvh] max-w-[29rem] content-center justify-items-center gap-4 px-page text-center">
        <GoblinMark className="size-12 opacity-60" />
        <h1
          id="goblin-access-heading"
          autoFocus
          tabIndex={-1}
          className="text-2xl font-semibold text-heading"
        >
          This device no longer has access
        </h1>
        <p className="text-sm text-muted">
          Its pairing isn’t accepted anymore, and unsent text here was cleared. To keep chatting,
          pair it again with a new link from the gateway.
        </p>
        {notice ? <GoblinResult event={notice} focusId="goblin-access-heading" /> : null}
        {outage ? (
          <GoblinResult event={outage} name="Device connection" focusId="goblin-access-heading" />
        ) : null}
        <Button
          className="h-11 w-full"
          onClick={() => {
            setLostAccess(false);
            setNotice(undefined);
          }}
        >
          Pair again
        </Button>
      </main>
    );
  if (device && pairLink)
    return (
      <main className="mx-auto grid min-h-[100dvh] max-w-[29rem] content-center justify-items-center gap-4 px-page text-center">
        <GoblinMark className="size-12" />
        <h1
          id="goblin-existing-heading"
          tabIndex={-1}
          autoFocus
          className="text-2xl font-semibold text-heading"
        >
          This device is already paired
        </h1>
        <p className="text-sm text-muted">
          It’s paired as {device.label} with {window.location.host}. To use the new link, sign out
          on this device first.
        </p>
        {notice ? <GoblinResult event={notice} focusId="goblin-existing-heading" /> : null}
        {outage ? (
          <GoblinResult event={outage} name="Device connection" focusId="goblin-existing-heading" />
        ) : null}
        <Button variant="outline" onClick={() => setPairLink(false)}>
          Keep current pairing
        </Button>
        <ConfirmAction
          action="sign-out"
          name={device.label}
          accessibleName="Sign out and pair"
          triggerLabel="Sign out and pair"
          consequences={signOutConsequences}
          onConfirm={() => {
            forgetDevice();
            setRecord(undefined);
            setSheetNotice(undefined);
            setSessionLabel('');
            setNotice(resultNotice('report', 'Signed out on this device.'));
            return Promise.resolve();
          }}
        />
      </main>
    );
  if (!device || pairLink)
    return (
      <PairScreen
        key={`${record?.kind ?? 'empty'}:${pairLink ? linkCode : ''}`}
        initialCode={pairLink ? linkCode : ''}
        {...(record?.kind === 'pending' ? { pending: record } : {})}
        online={online}
        offlineOccurrence={offlineOccurrence}
        notice={notice}
        install={install}
        onPaired={(paired) => {
          setRecord(paired);
          setMicrophoneOffer(true);
          setNotice(resultNotice('report', `Paired as ${paired.label}.`));
          setPairLink(false);
        }}
      />
    );

  const status = !online
    ? 'Offline'
    : connection === 'checking'
      ? 'Connecting…'
      : connection === 'connected'
        ? 'Connected'
        : 'Can’t reach gateway';
  const dot =
    !online || connection === 'unreachable'
      ? 'bg-status-bad-border'
      : connection === 'checking'
        ? 'bg-status-warn-border'
        : 'bg-accent';
  return (
    <div className="@container flex min-h-dvh w-full flex-col">
      {/* The header sticks wherever it stays a slim bar: at every supported width with ordinary
          text (320 CSS px is 20rem; 18rem leaves room for a classic scrollbar) and at every
          desktop width, where the chat sidebar measures its offset below it. Narrower in rem (a
          container query, so rem follows the root text size), enlarged text stacks the mark,
          status and Settings; stuck above the shared sticky composer, that stack would cover the
          transcript, so there it scrolls with the page instead. */}
      <header className="hairline-accent relative top-0 z-20 flex min-h-14 flex-wrap items-center gap-2 border-b border-inverse bg-surface-inverse px-[max(1rem,env(safe-area-inset-left))] py-2 text-inverse min-[64rem]:sticky @min-[18rem]:sticky">
        <h1 id="goblin-heading" tabIndex={-1} className="sr-only">
          Goblin
        </h1>
        <a
          href="./"
          className="inline-flex items-center gap-2 font-display text-lg font-semibold text-inverse no-underline"
        >
          <GoblinMark className="size-7" />
          Goblin
        </a>
        <span
          data-testid="goblin-status"
          className="ml-1 flex min-w-0 flex-auto flex-wrap items-center gap-2 font-mono text-xs text-inverse-muted"
        >
          <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${dot}`} />
          <span className="min-w-0 wrap-anywhere">{status}</span>
        </span>
        <Button
          variant="ghost"
          size="icon"
          className="size-11 text-inverse"
          id="goblin-settings"
          aria-label="Settings"
          aria-haspopup="dialog"
          onClick={() => setSheet(true)}
        >
          <Icon name="sliders" />
        </Button>
      </header>
      <div
        role="group"
        aria-label="Goblin notices"
        className="mx-auto grid w-full max-w-[47.5rem] gap-3 px-page pt-3 empty:hidden"
      >
        {!dialogOpen ? (
          <>
            {notice ? <GoblinResult event={notice} focusId="goblin-heading" /> : null}
            {sheetNotice ? (
              <GoblinResult event={sheetNotice} name="Gateway notice" focusId="goblin-heading" />
            ) : null}
            {outage ? (
              <GoblinResult event={outage} name="Device connection" focusId="goblin-heading" />
            ) : null}
          </>
        ) : null}
      </div>
      <ChatSurface
        client={client}
        storageKey={GOBLIN_CHAT_STORAGE_KEY}
        deviceId={device.deviceId}
        onAuthenticationError={loseAccess}
        sessionRefreshKey={checkCount}
      />
      <Dialog
        open={dialogOpen}
        onClose={() => {
          setSheet(false);
          setMicrophoneOffer(false);
        }}
        returnFocus={() => document.getElementById('goblin-settings')}
        title={microphoneOffer ? 'Set up your microphone' : 'Settings'}
        description={
          microphoneOffer
            ? 'Optional local setup. You can return to it in Settings.'
            : 'This device and its gateway.'
        }
        footer={
          microphoneOffer ? (
            <>
              <Button variant="outline" onClick={() => setMicrophoneOffer(false)}>
                Not now
              </Button>
              <Button onClick={() => setMicrophoneOffer(false)}>Done</Button>
            </>
          ) : undefined
        }
      >
        {dialogOpen ? (
          <div className="mb-4 grid gap-3 empty:hidden">
            {notice ? <GoblinResult event={notice} focusId="goblin-heading" /> : null}
            {sheetNotice ? (
              <GoblinResult event={sheetNotice} name="Gateway notice" focusId="goblin-heading" />
            ) : null}
            {outage ? (
              <GoblinResult event={outage} name="Device connection" focusId="goblin-heading" />
            ) : null}
          </div>
        ) : null}
        {dialogOpen && !microphoneOffer ? (
          <section
            aria-labelledby="goblin-device-heading"
            className="mb-5 grid justify-items-start gap-2 border-b border-default pb-5 text-sm"
          >
            <h3 id="goblin-device-heading" className="font-semibold text-heading">
              This device
            </h3>
            <p className="font-medium wrap-anywhere">{sessionLabel || device.label}</p>
            <p id="goblin-loop-help" className="text-xs text-muted">
              Its chats run through its own chat loop on the gateway. The link opens this device’s
              row on the gateway’s Devices page in a new tab, so this chat stays open. The gateway
              asks for an owner key if it needs one. Rename the device there.
            </p>
            {/* Same origin and a separate browsing context with no opener, referrer or state:
                the owner page asks for its own key, and this tab keeps its chat and draft. */}
            {online ? (
              <a
                href={`/app/chat/devices#device-${encodeURIComponent(device.deviceId)}`}
                target="_blank"
                rel="noopener noreferrer"
                aria-describedby="goblin-loop-help"
                className="inline-flex min-h-11 max-w-full items-center font-semibold wrap-anywhere text-link underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              >
                Find this device’s chat loop on the gateway
              </a>
            ) : (
              <p className="text-xs text-muted">Reconnect to open the gateway’s Devices page.</p>
            )}
          </section>
        ) : null}
        {dialogOpen ? <MicrophoneSetup /> : null}
        {dialogOpen && !microphoneOffer ? (
          <section
            aria-labelledby="goblin-chat-input-heading"
            className="mt-5 border-t border-default pt-5"
          >
            <h3 id="goblin-chat-input-heading" className="mb-3 font-semibold text-heading">
              Chat input
            </h3>
            <ChatInputControl audience="device" />
          </section>
        ) : null}
        {!microphoneOffer ? (
          <section
            aria-labelledby="goblin-gateway-heading"
            className="mt-5 border-t border-default pt-5"
          >
            <h3 id="goblin-gateway-heading" className="mb-3 font-semibold text-heading">
              Gateway
            </h3>
            <dl className="grid gap-4 text-sm">
              <div>
                <dt className="font-medium text-muted">Status</dt>
                <dd className="mt-1 flex flex-wrap items-center gap-3">
                  {status}
                  {checked && online && connection === 'connected'
                    ? ` · checked ${checked.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
                    : ''}
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!online}
                    onClick={() => {
                      explicitCheckRef.current = true;
                      setConnection('checking');
                      setCheckCount((count) => count + 1);
                    }}
                  >
                    Check connection
                  </Button>
                </dd>
              </div>
              <div>
                <dt className="font-medium text-muted">Address</dt>
                <dd className="mt-1 flex flex-wrap items-center gap-3 font-mono wrap-anywhere">
                  <span className="select-all">{window.location.origin}</span>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      void navigator.clipboard?.writeText(window.location.origin).then(
                        () => setSheetNotice(resultNotice('report', 'Address copied.')),
                        () =>
                          setSheetNotice(
                            resultNotice(
                              'warning',
                              'Couldn’t copy the address. Select it and copy it yourself.',
                            ),
                          ),
                      );
                      if (!navigator.clipboard)
                        setSheetNotice(
                          resultNotice(
                            'warning',
                            'Couldn’t copy the address. Select it and copy it yourself.',
                          ),
                        );
                    }}
                  >
                    Copy address
                  </Button>
                  <HelpText className="basis-full font-sans">
                    Select the address to copy it manually if needed.
                  </HelpText>
                </dd>
              </div>
            </dl>
            <div className="mt-5 grid gap-4 border-t border-default pt-5">
              {install ? (
                <Button
                  variant="outline"
                  onClick={() => {
                    void install().catch(() => setNotice(resultNotice('warning', installHelp)));
                  }}
                >
                  Install Goblin
                </Button>
              ) : (
                <p className="text-xs text-muted">{installationGuidance()}</p>
              )}
              <p className="text-xs text-muted">
                Loops, models and keys stay on the gateway. This device can only chat.
              </p>
              <ConfirmAction
                action="sign-out"
                name={device.label}
                accessibleName="Sign out on this device"
                consequences={signOutConsequences}
                onConfirm={signOut}
              />
            </div>
          </section>
        ) : null}
      </Dialog>
    </div>
  );
}
