import { loops } from '@graphgoblin/api-client';
import { HarnessDefaultsSchema, type LoopDefinitionInput } from '@graphgoblin/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ReactFlowProvider } from '@xyflow/react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { useApi } from '../api/context.js';
import {
  cachedCatalogFingerprint,
  catalogFingerprint,
  draftContentKey,
  isValidationKey,
  keys,
  useClassifierModels,
  useModelCatalog,
  usePreflight,
  useProcessModelDefaults,
  useSettings,
} from '../api/queries.js';
import { ErrorState } from '../components/status.js';
import {
  Button,
  createNoticeOccurrence,
  Notice,
  useSidePanelState,
  type NoticeOccurrence,
} from '../components/ui/index.js';
import { focusById } from '../components/loop-name-conflict.js';
import { HeldInputContext, useHeldInputRegistry } from '../forms/fields/shared.js';
import { focusFallback } from '../lib/focus.js';
import { sameLoopName } from '../lib/loop-names.js';
import { errorMessage, formatDateTime, isOfflineError, problemIssues } from '../lib/utils.js';
import { Canvas } from './Canvas.js';
import { ConflictNotice } from './ConflictNotice.js';
import { NameConflictNotice } from './NameConflictNotice.js';
import {
  DeviceBackup,
  UnpreservedDeviceCopy,
  UnsupportedDeviceDraft,
} from './DeviceCopyNotices.js';
import { EditorConnectionBanner } from './EditorConnectionBanner.js';
import { EditorToolbar } from './EditorToolbar.js';
import { refusedEffortIssues, unsupportedEffortIssues } from './effort-issues.js';
import {
  fieldErrorIssues,
  issueKey,
  mergeIssues,
  validateDraft,
  type EditorIssue,
} from './model.js';
import { NodeEditorDialog } from './NodeEditorDialog.js';
import {
  deviceCopyOf,
  deviceNotice,
  HELD_INPUT_LABEL,
  hasHeldInput,
  saveNotice,
  useDeviceStorageProblem,
} from './save-status.js';
import { LOOP_PANEL_STORAGE_KEY, LoopPanel, loopPanelDefault } from './LoopPanel.js';
import { PALETTE_STORAGE_KEY, Palette, palettePanelDefault } from './Palette.js';
import { RenameNotice } from './RenameNotice.js';
import { useEditorStore } from './store.js';
import { AUTOSAVE_DELAY_MS, useAutosave } from './useAutosave.js';
import { useLoadEditor } from './useLoadEditor.js';
import { CONFLICT_REFUSAL, NAME_REFUSAL, publishNotice, usePublish } from './usePublish.js';
import { useResolveConflict } from './useResolveConflict.js';
import { useUndoShortcuts } from './useUndoShortcuts.js';
import { SystemLoopNotice } from './SystemLoopNotice.js';
import { ValidationIndicator } from './ValidationIndicator.js';
import { VoiceCustomReviewNotice, VoicePreviewNotice } from './VoicePreviewNotice.js';

/** Whether `element` is drawn: displayed, with every element around it, and visible. */
function displayed(element: HTMLElement): boolean {
  const { visibility } = getComputedStyle(element);
  if (visibility === 'hidden' || visibility === 'collapse') return false;
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (getComputedStyle(node).display === 'none') return false;
  }
  return true;
}

/**
 * The × to take focus from the editor notice `closing` as it goes: among the notices still shown
 * in the editor's notice `region`, the first × after `closing`, else the nearest before it. Never
 * one inside `closing`, nor one that is disabled, hidden, inert or not drawn.
 */
function nextNoticeClose(
  region: HTMLElement | null,
  closing: HTMLElement,
): HTMLElement | undefined {
  if (!region) return undefined;
  const closes = region.querySelectorAll<HTMLElement>('[data-notice] [data-notice-close]');
  const remaining = Array.from(closes).filter(
    (close) =>
      !closing.contains(close) &&
      !close.matches(':disabled, [aria-disabled="true"]') &&
      !close.closest('[hidden], [inert], [aria-hidden="true"]') &&
      displayed(close),
  );
  const after = remaining.find(
    (close) => (closing.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0,
  );
  return after ?? remaining[remaining.length - 1];
}

/**
 * Hand focus on from the editor notice holding `content` as its × closes it with focus inside, as
 * the editor's notices did before #626: to the × of the next notice still shown in the notice
 * `region`, else to the save status. It runs as the notice closes, before its box leaves. A close
 * that finds focus elsewhere moves nothing: a report whose time ran out (focus inside would have
 * held that time) leaves focus where the user has it.
 */
function handOffNoticeFocus(
  content: HTMLElement | null,
  region: HTMLElement | null,
  saveStatus: HTMLElement | null,
): void {
  const closing = content?.closest<HTMLElement>('[data-notice]');
  if (!closing?.contains(document.activeElement)) return;
  const next = nextNoticeClose(region, closing);
  next?.focus();
  if (!next || document.activeElement !== next) focusFallback(saveStatus);
}

/**
 * Part of the editor held still while it stages a voice preview (#626): inert and busy, so
 * nothing in it can edit, save or publish, and its notices are not presented meanwhile. It takes
 * no box of its own, so the layout is the same either way. The Apply operation's own review
 * stays outside it, mounted and exposed with Apply's progress.
 */
function FrozenWhileStaging({ staging, children }: { staging: boolean; children: ReactNode }) {
  return (
    <div data-voice-frozen="" className="contents" inert={staging} aria-busy={staging}>
      {children}
    </div>
  );
}

/**
 * The loop editor: the toolbar (with the validation indicator beside Publish), notices about the
 * draft (restored, set aside, conflicting, unsaved, published), the palette, the canvas (each node
 * with its issue badge), the collapsible loop panel (loop settings), and the node editor dialog for
 * the node opened on the canvas. Loading and conflict resolution live in useLoadEditor and
 * useResolveConflict. Runs start from Runs.
 */
export function EditorPage() {
  const { loopId = '' } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const routeState: unknown = location.state;
  const voicePreview =
    routeState && typeof routeState === 'object' && 'voicePreview' in routeState
      ? routeState.voicePreview
      : undefined;
  const voiceReview =
    routeState &&
    typeof routeState === 'object' &&
    'voiceReview' in routeState &&
    routeState.voiceReview === true;
  const [voiceStaging, setVoiceStaging] = useState(false);
  const [appliedVoice, setAppliedVoice] = useState<{
    loopId: string;
    generation: number;
    revision: number;
    /** The location whose preview was applied: that preview is not shown again. */
    from: string;
    occurrence: NoticeOccurrence;
  }>();
  const client = useApi();
  const queryClient = useQueryClient();
  const {
    query,
    restoredGeneration,
    restoredOccurrence,
    setAsideOccurrence,
    recoveryOccurrence,
    deviceReadOccurrence,
    storageOccurrence,
    unsupportedOccurrence,
    preservationOccurrence,
    copyOccurrence,
    ready,
    deviceWritable,
    deviceReadError,
    retryDeviceRead,
    serverReconciled,
    setAside,
    setAsideIsLate,
    unsupportedCopies,
    unsupportedBlocked,
    backups,
    preservationFailures,
    preservationBlocked,
    recoveryError,
    restoreSetAside,
    discardSetAside,
    discardDeviceCopy,
  } = useLoadEditor(loopId);
  const definition = useEditorStore((s) => s.definition);
  const saveState = useEditorStore((s) => s.saveState);
  const saveMessage = useEditorStore((s) => s.saveMessage);
  const generation = useEditorStore((s) => s.generation);
  const connectionError = useEditorStore((s) => s.connectionError);
  const connectionOccurrence = useEditorStore((s) => s.connectionOccurrence);
  const saveOccurrence = useEditorStore((s) => s.saveOccurrence);
  const saveRefusal = useEditorStore((s) => s.saveRefusal);
  const selectedNodeId = useEditorStore((s) => s.selectedNodeId);
  const nodeDialogOpen = useEditorStore((s) => s.nodeDialogOpen);
  const nodeDialogSession = useEditorStore((s) => s.nodeDialogSession);
  const [panelExpanded, setPanelExpanded] = useSidePanelState(
    LOOP_PANEL_STORAGE_KEY,
    loopPanelDefault,
  );
  const [paletteExpanded, setPaletteExpanded] = useSidePanelState(
    PALETTE_STORAGE_KEY,
    palettePanelDefault,
  );
  const system = query.data?.loop.system;
  useEffect(() => {
    useEditorStore.setState({ systemChat: Boolean(system) });
  }, [system, generation]);
  const flush = useAutosave(client, AUTOSAVE_DELAY_MS, {
    enabled: ready && !preservationBlocked && !unsupportedBlocked && !voiceStaging,
    deviceReady: deviceWritable,
    serverReconciled,
    system: Boolean(system),
  });
  useUndoShortcuts();
  const conflict = useEditorStore((s) => s.conflict);
  const resolve = useResolveConflict(loopId, flush);
  const nameConflict = useEditorStore((s) => s.nameConflict);
  const conflictOccurrence = useEditorStore((s) => s.conflictOccurrence);
  const nameConflictOccurrence = useEditorStore((s) => s.nameConflictOccurrence);
  const savedRevision = useEditorStore((s) => s.savedRevision);
  const revision = useEditorStore((s) => s.revision);
  const baseToken = useEditorStore((s) => s.baseToken);
  const fieldErrors = useEditorStore((s) => s.fieldErrors);
  // Input a field holds apart from the draft, kept in this window only (#526): unparsed or
  // unapplied text in `fieldErrors`, or a record Key's refused rename, which the Key keeps in its
  // own state and reports through `HeldInputContext` while it shows (#666). The indicator shows
  // it beside the draft's own state; a polite announcement says so once, as it begins, in the open
  // node dialog (the modal leaves the page behind it inert) or else on the page. A move between
  // them, typing while it lasts, and its end announce nothing.
  const heldFields = useHeldInputRegistry();
  const heldInput = hasHeldInput(fieldErrors, heldFields.held);
  const announcePlace = nodeDialogOpen ? `dialog ${String(nodeDialogSession)}` : 'page';
  const [heldSeen, setHeldSeen] = useState({ held: heldInput, place: announcePlace });
  const [heldAnnouncedIn, setHeldAnnouncedIn] = useState<string>();
  if (heldSeen.held !== heldInput || heldSeen.place !== announcePlace) {
    setHeldSeen({ held: heldInput, place: announcePlace });
    setHeldAnnouncedIn(heldInput && !heldSeen.held ? announcePlace : undefined);
  }
  const local = useMemo(
    () =>
      definition ? validateDraft(definition, Boolean(system)) : { issues: [], schemaValid: false },
    [definition, system],
  );
  // The catalog checks read the model catalog, the classifier catalog, and the classifiers'
  // secrets, which change without a draft edit: the API's checks run again when what they read of
  // them changes. Loading the model catalog here also has it ready before a node dialog or the
  // loop settings form needs it, and its refetch (on focus, say) finds another tab's change.
  const models = useModelCatalog();
  // Start the first no-turn check and defaults load before an inference dialog is opened.
  usePreflight();
  const settings = useSettings();
  const processDefaults = useProcessModelDefaults();
  // An inherited model is known only once both defaults levels have been read, as in the pickers.
  const knownDefaults = useMemo(() => {
    const owner = HarnessDefaultsSchema.safeParse(settings.data?.['defaults'] ?? {});
    return settings.data !== undefined &&
      processDefaults.data !== undefined &&
      !settings.isError &&
      !processDefaults.isError &&
      owner.success
      ? { owner: owner.data, process: processDefaults.data }
      : undefined;
  }, [settings.data, settings.isError, processDefaults.data, processDefaults.isError]);
  // A kept effort the node's model does not offer: the API refuses to save the draft, so its own
  // check never sees it. Name the node and field here as soon as the model or effort changes.
  const effortIssues = useMemo(
    () => (definition ? unsupportedEffortIssues(definition, models.data, knownDefaults) : []),
    [definition, models.data, knownDefaults],
  );
  const classifiers = useClassifierModels();
  const catalogsResolved = models.data !== undefined && classifiers.data !== undefined;
  // A failed refresh leaves cached choices available, but cannot certify publication readiness.
  const catalogFailure = models.isError || classifiers.isError;
  const catalogFailureReason = catalogFailure
    ? 'A model catalog could not be loaded. Retry its lookup before publishing.'
    : undefined;
  const catalogState = useMemo(
    () => catalogFingerprint(models.data, classifiers.data),
    [models.data, classifiers.data],
  );
  // The draft the API's checks validate: the server's copy, named by its draft token (which every
  // save and every reload of the server draft changes), else by its content. Only a copy the
  // server holds is checked (no unsaved edits), so the key always names what was checked.
  const saved = revision === savedRevision;
  const draftKey = useMemo(
    () => baseToken ?? (definition ? draftContentKey(definition) : ''),
    [baseToken, definition],
  );
  // The API's own checks (cron syntax, subloop references, the catalogs) of the saved draft. They
  // wait for the classifier catalog's first answer, success or not, so opening the editor does not
  // run them twice. They do not wait for the model catalog: its pickers stay usable (read-only)
  // while it loads, and an issue found meanwhile can be followed to them; a model catalog that
  // arrives after the first check is a change of state (unknown to known) and runs them once more.
  const serverCheck = useQuery({
    queryKey: keys.validation(loopId, draftKey, catalogState),
    enabled:
      serverReconciled &&
      !conflict &&
      Boolean(definition) &&
      saved &&
      local.schemaValid &&
      !classifiers.isPending,
    // Unknown catalogs cannot certify freshness, even if this request found no issues. Keep its
    // badges available, but check again on reopening or recovery instead of trusting that answer.
    staleTime: catalogsResolved ? Infinity : 0,
    retry: false,
    queryFn: async () => {
      const checked = definition as LoopDefinitionInput;
      const result = await loops.validate(client, loopId, checked);
      // A catalog changed while the check ran, so its answer may describe either state: drop it
      // rather than store it under this state's key. The new state's own check runs.
      if (cachedCatalogFingerprint(queryClient) !== catalogState)
        throw new Error('A catalog changed during the check; checking again.');
      const known = new Set(validateDraft(checked, Boolean(system)).issues.map(issueKey));
      return result.issues
        .map(({ nodeId, edgeId, ...rest }): EditorIssue => ({
          ...rest,
          ...(nodeId ? { nodeId } : {}),
          ...(edgeId ? { edgeId } : {}),
        }))
        .filter((issue) => !known.has(issueKey(issue)));
    },
  });
  // When a catalog changes (a write here, or another tab's seen on a refresh), checks keyed by any
  // other catalog state are no longer trusted: one still running is cancelled, so its answer is
  // not kept, and each is marked stale, so going back to that state checks again.
  useEffect(() => {
    const others = {
      predicate: ({ queryKey }: { queryKey: readonly unknown[] }) =>
        isValidationKey(queryKey) && queryKey[1] === loopId && queryKey[4] !== catalogState,
    };
    void queryClient
      .cancelQueries(others)
      .then(() => queryClient.invalidateQueries({ ...others, refetchType: 'none' }));
  }, [queryClient, loopId, catalogState]);
  const validation = useMemo(
    () => ({
      issues: mergeIssues(
        { ...local, issues: [...local.issues, ...effortIssues] },
        // The API's report of the same node's unsupported effort says less than the editor's.
        serverCheck.data?.filter(
          (issue) =>
            !effortIssues.some((own) => own.code === issue.code && own.nodeId === issue.nodeId),
        ),
        fieldErrorIssues(fieldErrors),
      ),
    }),
    [local, effortIssues, serverCheck.data, fieldErrors],
  );

  const publish = usePublish(loopId, flush);
  // Where the edits are besides the server: on this device once the mirror write of this revision
  // succeeded, in this window only when device storage refused it (`save-status.ts`).
  const reportedStorageProblem = useDeviceStorageProblem();
  const storageProblem = deviceReadError
    ? { kind: 'failed' as const, message: deviceReadError }
    : reportedStorageProblem;
  const deviceRevision = useEditorStore((s) => s.deviceRevision);
  const device = deviceCopyOf(revision, deviceRevision, storageProblem);
  const notice = saveNotice(saveState, saveMessage, device);
  const saveStatusRef = useRef<HTMLSpanElement>(null);
  // The editor's notice region, where a closed notice's × hands focus on (handOffNoticeFocus).
  const noticeRegionRef = useRef<HTMLDivElement>(null);
  // Inside the restore report and the save notice: as either closes, whether it held focus.
  const restoredRef = useRef<HTMLSpanElement>(null);
  const saveNoticeRef = useRef<HTMLSpanElement>(null);
  const deviceCopyNotices = [
    ...preservationFailures.map((copy, index) => (
      <UnpreservedDeviceCopy
        key={`unpreserved-${copy.source}-${copy.savedAt}-${String(index)}`}
        loopId={loopId}
        copy={copy}
        occurrence={copyOccurrence(copy)}
        onDiscard={discardDeviceCopy}
      />
    )),
    ...unsupportedCopies.map((copy, index) => (
      <UnsupportedDeviceDraft
        key={`unsupported-${copy.source}-${copy.savedAt}-${String(index)}`}
        loopId={loopId}
        copy={copy}
        occurrence={copyOccurrence(copy)}
        onDiscard={discardDeviceCopy}
      />
    )),
    ...backups.map((copy, index) => (
      <DeviceBackup
        key={`backup-${copy.savedAt}-${String(index)}`}
        loopId={loopId}
        copy={copy}
        occurrence={copyOccurrence(copy)}
        onDiscard={discardDeviceCopy}
      />
    )),
  ];
  const recoveryNotice = recoveryError ? (
    <div key="recovery-error" className="grid gap-2">
      <Notice kind="warning" {...(recoveryOccurrence ? { occurrence: recoveryOccurrence } : {})}>
        {recoveryError}
      </Notice>
      <p className="text-sm">
        Device recovery is incomplete. The saved copy and its available recovery controls are
        retained below. Retry the intended action when device storage is available.
      </p>
    </div>
  ) : null;

  if (unsupportedBlocked) {
    return (
      <main className="grid gap-3 p-page">
        <Notice
          kind="warning"
          title="This browser holds a device draft this build cannot open"
          {...(unsupportedOccurrence ? { occurrence: unsupportedOccurrence } : {})}
        >
          Editing and autosave are paused so that draft is not overwritten. GraphGoblin does not
          convert device drafts from older formats. Export it if you want to keep its contents, then
          discard it to open the editor.
        </Notice>
        {recoveryNotice}
        {deviceCopyNotices}
      </main>
    );
  }
  if (!ready) {
    if (query.isError && !isOfflineError(query.error))
      return <ErrorState error={query.error} what="Loop" />;
    if (query.isError) return <ErrorState error={query.error} what="The editor" />;
    return <p className="p-page text-sm text-muted">Loading loop…</p>;
  }
  if (preservationBlocked) {
    return (
      <main className="grid gap-3 p-page">
        <Notice
          kind="error"
          title="Device copy preservation failed"
          {...(preservationOccurrence ? { occurrence: preservationOccurrence } : {})}
        >
          Editing and autosave are paused because the original device copy could not be safely
          archived. Export it or discard the blocked copy to continue editing.
        </Notice>
        {recoveryNotice}
        {deviceCopyNotices}
      </main>
    );
  }
  if (!definition) {
    return (
      <main className="grid gap-3 p-page">
        {recoveryNotice}
        {deviceCopyNotices.length > 0 ? (
          deviceCopyNotices
        ) : (
          <p className="text-sm text-muted">No loop definition is available to edit.</p>
        )}
      </main>
    );
  }
  const def = definition;
  const published = query.data?.current?.definition;
  const errors = validation.issues.filter((i) => i.severity === 'error').length;
  const editing = nodeDialogOpen ? def.nodes.find((n) => n.id === selectedNodeId) : undefined;
  const showRestoredNotice = restoredGeneration === generation;
  const deviceProblem = reportedStorageProblem ? deviceNotice(reportedStorageProblem) : undefined;
  // A failed save is an error notice; an offline or invalid draft, a warning.
  const saveKind =
    saveState === 'error' ? ({ kind: 'error' } as const) : ({ kind: 'warning' } as const);
  // A save the API refused over kept efforts the editor finds itself (#621): the save notice names
  // each step with its Effort field's own explanation, and opens that field. Any other refusal, or
  // one of an earlier revision, keeps the server's words (`saveNotice`).
  const notSaved = 'The draft was not saved.';
  const refusedEfforts = (
    saveState === 'error'
      ? refusedEffortIssues(saveRefusal, revision, validation.issues, effortIssues)
      : []
  ).map((issue) => {
    const step = def.nodes.find((node) => node.id === issue.nodeId)?.label || issue.nodeId || '';
    return { issue, step, text: `${step}: ${issue.message}` };
  });
  const saveText = refusedEfforts.length
    ? [notSaved, ...refusedEfforts.map(({ text }) => text)].join(' ')
    : notice;
  // Keep the outcome available after its optional notice closes (#237/#627). Current warning
  // details and unresolved-request guidance are independent of notice presentation.
  const publishText =
    publish.outcome && publish.notices
      ? publishNotice(
          publish.outcome,
          { definition: def, fieldErrors, revision, conflict },
          query.data?.current,
        )
      : undefined;
  // The name refusal applies while the draft still has the refused name (#209).
  const showNameConflict =
    nameConflict !== undefined && !conflict && sameLoopName(def.name, nameConflict.name);
  // A draft conflict or a name refusal keeps this draft from the server: Publish refuses it and
  // the API's checks cannot run on it, so an earlier check of the server's copy (cached under its
  // token) never reads as ready beside Publish (#237).
  const heldReason = conflict ? CONFLICT_REFUSAL : showNameConflict ? NAME_REFUSAL : undefined;
  /** Take the API's suggestion as an ordinary, undoable rename; autosave then tries it. */
  const applySuggestedName = (name: string, inDialog: boolean) => {
    // A step of its own, so Undo returns to the refused text rather than past the typing too.
    useEditorStore.getState().closeStep();
    useEditorStore.getState().updateMeta({ name });
    useEditorStore.getState().closeStep();
    // The notice leaves with the refused name. The save status reports the new attempt; inside
    // the modal node dialog (the page behind is inert) focus stays in the dialog, on its title.
    window.requestAnimationFrame(() => {
      const dialog = inDialog ? document.querySelector('dialog[open]') : null;
      const title = dialog?.getAttribute('aria-labelledby');
      focusFallback(title ? document.getElementById(title) : saveStatusRef.current);
    });
  };
  const editName = () => {
    setPanelExpanded(true);
    focusById('loop-name', true);
  };
  /**
   * Send the refused name once more, for when the other loop has since been renamed. The
   * permission goes with this one save only (`NameRetry`): ordinary autosaves keep holding the
   * name, and a save that cannot send (invalid input, say) ends the attempt without sending.
   */
  const retryName = () => {
    const state = useEditorStore.getState();
    if (!state.loopId || !state.nameConflict || state.nameConflict.retrying) return;
    const refusal = { ...state.nameConflict, retrying: true, retried: false };
    state.setNameConflict(refusal, true);
    state.setSaveState('pending');
    void flush({ loopId: state.loopId, generation: state.generation, refusal });
  };
  /**
   * A polite region for the held-input announcement, mounted with the page or the node dialog so
   * its text is a change it reads; it holds the text only where held input began (`heldAnnouncedIn`).
   */
  const heldInputAnnouncement = (place: string) => (
    <span
      aria-live="polite"
      aria-atomic="true"
      className="sr-only"
      data-testid={`held-input-announcement-${place === 'page' ? 'page' : 'dialog'}`}
    >
      {heldAnnouncedIn === place ? HELD_INPUT_LABEL : ''}
    </span>
  );
  const nameConflictNotice = (inDialog: boolean) =>
    showNameConflict ? (
      <NameConflictNotice
        key="name-conflict"
        conflict={nameConflict}
        currentName={def.name}
        device={device}
        inDialog={inDialog}
        onUseSuggestion={(name) => applySuggestedName(name, inDialog)}
        onEditName={editName}
        onRetry={retryName}
        occurrence={nameConflictOccurrence}
      />
    ) : null;
  // The draft conflict, its failed answer closed apart. It and the name refusal each show in one
  // place: in the open node dialog (the modal leaves the page behind it inert), else on the page.
  const conflictNotice = conflict ? (
    <ConflictNotice
      key="conflict"
      resolve={resolve}
      device={device}
      occurrence={conflictOccurrence}
    />
  ) : null;

  const voiceReviewNotice = voiceReview ? (
    <VoiceCustomReviewNotice key={`voice-review-${location.key}`} loopId={loopId} />
  ) : null;
  // The operation behind Apply (#626). While it stages, the editor around it is held still
  // (FrozenWhileStaging), its storage retry included; its review, with Apply's progress, stays
  // mounted and exposed. An applied preview's one report is the editor's below, which outlives
  // its route state.
  const voiceApply =
    voicePreview !== undefined && appliedVoice?.from !== location.key ? (
      <VoicePreviewNotice
        key={`voice-${location.key}`}
        value={voicePreview}
        loopId={loopId}
        ready={serverReconciled && deviceWritable}
        restored={restoredGeneration === generation}
        onStagingChange={setVoiceStaging}
        storageUnavailableReason={
          !deviceWritable && (deviceReadError || storageProblem || serverReconciled)
            ? 'This device’s draft storage is unavailable, so Apply is paused. Close older GraphGoblin tabs or windows, then retry device draft storage. Your current draft is kept.'
            : undefined
        }
        onRetryStorage={voiceStaging ? undefined : retryDeviceRead}
        onApplied={() => {
          const applied = useEditorStore.getState();
          setAppliedVoice({
            loopId,
            generation: applied.generation,
            revision: applied.revision,
            from: location.key,
            occurrence: createNoticeOccurrence(),
          });
          const nextState =
            routeState && typeof routeState === 'object'
              ? Object.fromEntries(
                  Object.entries(routeState).filter(([key]) => key !== 'voicePreview'),
                )
              : null;
          void navigate(`${location.pathname}${location.search}${location.hash}`, {
            replace: true,
            state: nextState,
            preventScrollReset: true,
          });
        }}
      />
    ) : null;
  const notices = [
    appliedVoice?.loopId === loopId &&
    appliedVoice.generation === generation &&
    appliedVoice.revision === revision ? (
      <Notice
        key="voice-applied"
        occurrence={appliedVoice.occurrence}
        kind="report"
        tone="good"
        title="Voice draft applied"
      >
        Saved as a draft. Undo restores the previous draft. Publish when you are ready to use it.
      </Notice>
    ) : null,
    ...deviceCopyNotices,
    deviceReadError ? (
      <div key="device-read" className="grid gap-2">
        <Notice
          kind="warning"
          title="Device drafts could not be read"
          {...(deviceReadOccurrence ? { occurrence: deviceReadOccurrence } : {})}
        >
          {deviceReadError}
        </Notice>
        <p className="text-sm">
          Device mirrors are unavailable until device storage can be read. This window keeps a copy
          in memory; the save indicator says whether the server holds the current draft.
        </p>
        <span className="mt-2 flex gap-2">
          <Button size="sm" variant="outline" onClick={retryDeviceRead}>
            Retry device read
          </Button>
        </span>
      </div>
    ) : null,
    !serverReconciled && !query.isError && !deviceReadError ? (
      <p key="reconciling" role="status" className="text-sm text-muted">
        The editor is available. Checking the server and this device before saving changes.
      </p>
    ) : null,
    recoveryNotice,
    showRestoredNotice ? (
      <Notice
        key="restored"
        {...(restoredOccurrence ? { occurrence: restoredOccurrence } : {})}
        kind="report"
        tone="info"
        onClose={() => {
          // Closed by its × while that holds focus, it hands focus to the next editor notice's ×,
          // else to the save status, as the editor's notices did before #626. When its time runs
          // out (focus inside would have held it), focus stays where it is. Either way only the
          // report goes; the restored draft stays as is.
          handOffNoticeFocus(restoredRef.current, noticeRegionRef.current, saveStatusRef.current);
        }}
      >
        <span ref={restoredRef}>Restored unsaved changes from this device.</span>
      </Notice>
    ) : null,
    setAside ? (
      <Notice
        key="set-aside"
        {...(setAsideOccurrence ? { occurrence: setAsideOccurrence } : {})}
        kind="decision"
        tone="warn"
        title={setAsideIsLate ? 'Another device copy is available' : 'The server has a newer draft'}
        actions={
          <>
            <Button size="sm" variant="outline" onClick={() => void restoreSetAside()}>
              Use this device&apos;s copy instead
            </Button>
            <Button size="sm" variant="ghost" onClick={() => void discardSetAside()}>
              Discard it
            </Button>
          </>
        }
      >
        {setAsideIsLate
          ? `A different copy from ${formatDateTime(setAside.savedAt)} was found on this device after editing opened. Your current work is kept; choose whether to use that saved copy instead.`
          : `This device has unsaved changes from ${formatDateTime(setAside.savedAt)}, older than the draft saved on the server since, which is shown.`}
      </Notice>
    ) : null,
    editing ? null : conflictNotice,
    editing ? null : nameConflictNotice(false),
    // Closed by its × while that holds focus, the save notice hands focus on as the restore
    // report does; the save status goes on saying where the draft is.
    saveText ? (
      <Notice
        key="save"
        {...(saveOccurrence ? { occurrence: saveOccurrence } : {})}
        {...saveKind}
        onClose={() =>
          handOffNoticeFocus(saveNoticeRef.current, noticeRegionRef.current, saveStatusRef.current)
        }
      >
        {refusedEfforts.length ? (
          <span ref={saveNoticeRef} className="grid gap-1">
            <span>{notSaved}</span>
            {refusedEfforts.map(({ issue, step, text }) => (
              <span key={issue.nodeId} className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>{text}</span>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (issue.nodeId)
                      useEditorStore.getState().openNode(issue.nodeId, { field: issue.path });
                  }}
                >
                  {`Open Effort in ${step}`}
                </Button>
              </span>
            ))}
          </span>
        ) : (
          <span ref={saveNoticeRef}>{saveText}</span>
        )}
      </Notice>
    ) : null,
    // Device storage's own notice, apart from the save state: a server save still counts as one.
    deviceProblem ? (
      <Notice
        key="device"
        {...(storageOccurrence ? { occurrence: storageOccurrence } : {})}
        kind="warning"
        title={deviceProblem.title}
      >
        {deviceProblem.body}
      </Notice>
    ) : null,
    deviceProblem ? (
      <section key="device-recovery" aria-label="Device storage recovery" className="text-sm">
        <p>
          Device draft storage is unavailable.
          {reportedStorageProblem?.kind === 'blocked'
            ? ' Close GraphGoblin windows using an older version to allow device storage to open.'
            : ' Close other GraphGoblin tabs and windows; reload if device storage continues to fail.'}
          {device === 'device'
            ? ' This revision has a confirmed device copy; later edits still need a successful mirror.'
            : ' Edits without a confirmed server or device copy remain in this window only.'}{' '}
          The save indicator continues to describe the server copy separately.
        </p>
      </section>
    ) : null,
    // While the node dialog is open it shows the rename's one notice (the page behind is inert).
    !editing ? (
      <RenameNotice
        key="rename"
        definition={def}
        onChoose={(issue) => {
          if (issue.nodeId) useEditorStore.getState().openNode(issue.nodeId, { field: issue.path });
        }}
        onDismissed={() => focusFallback(saveStatusRef.current)}
      />
    ) : null,
    // A Publish outcome's tone is good or warn (PublishNoticeText): an outcome to check is a
    // warning, kept until its ×, and a plain confirmation a report.
    publishText ? (
      <Notice
        key="published"
        {...(publish.notices
          ? {
              occurrence:
                publishText.tone === 'warn' ? publish.notices.warning : publish.notices.report,
            }
          : {})}
        {...(publishText.tone === 'warn'
          ? ({ kind: 'warning' } as const)
          : ({ kind: 'report', tone: publishText.tone } as const))}
        {...(publishText.title ? { title: publishText.title } : {})}
      >
        {publishText.text}
      </Notice>
    ) : null,
    publishText?.tone === 'warn' ? (
      <details key="publish-recovery" className="text-sm">
        <summary>Publish status and recovery</summary>
        <p>{publishText.text}</p>
      </details>
    ) : null,
    publish.unresolved && (!publishText || publish.outcome?.kind !== 'unknown') ? (
      <p key="publish-unresolved" className="text-sm">
        An earlier Publish request still has no confirmed outcome. Publishing again checks the
        server before sending another request.
        {query.data?.current
          ? ` The latest loop read shows version ${String(query.data.current.version)}; it does not establish the earlier request’s outcome.`
          : ' No published version is available from the latest loop read.'}
      </p>
    ) : null,
    publish.error && publish.notices ? (
      <Notice
        key="publish-failed"
        {...(publish.notices ? { occurrence: publish.notices.failure } : {})}
        kind="error"
        title="Publish failed"
      >
        {errorMessage(publish.error)}
        <ul className="list-disc pl-4">
          {problemIssues(publish.error).map((issue, i) => (
            <li key={i}>{issue}</li>
          ))}
        </ul>
      </Notice>
    ) : null,
    connectionError ? (
      <Notice
        key="connection"
        {...(connectionOccurrence ? { occurrence: connectionOccurrence } : {})}
        kind="report"
        tone="warn"
      >
        Connection refused: {connectionError}
      </Notice>
    ) : null,
  ].filter(Boolean);

  return (
    <div className="flex h-[calc(100dvh-3.5rem)] min-h-80 flex-col">
      <FrozenWhileStaging staging={voiceStaging}>
        <EditorToolbar
          loopId={loopId}
          system={system}
          name={def.name}
          published={Boolean(published)}
          version={query.data?.current?.version}
          saveState={saveState}
          device={device}
          heldInput={heldInput}
          saveMessage={saveText ?? saveMessage}
          errors={errors}
          validation={
            <ValidationIndicator
              issues={validation.issues}
              definition={def}
              check={
                serverCheck.isError || catalogFailure || heldReason !== undefined
                  ? 'error'
                  : !catalogsResolved || serverCheck.isPending || serverCheck.isFetching
                    ? 'pending'
                    : 'done'
              }
              unavailableReason={catalogFailureReason ?? heldReason}
            />
          }
          publishing={publish.pending}
          publishBlockedReason={
            system && !local.schemaValid
              ? 'Restore the chat contract before publishing.'
              : catalogFailureReason
          }
          onPublish={publish.start}
          saveStatusRef={saveStatusRef}
        />
        {/* While the draft stages a voice preview the editor around its review is inert, which
            hides this banner from assistive technology: the shell shows the connection status
            then (#208). */}
        {voiceStaging ? null : <EditorConnectionBanner />}
        {system ? (
          <SystemLoopNotice
            binding={system}
            version={query.data?.current?.version}
            definition={def}
            published={query.data?.current?.definition}
            loopId={loopId}
          />
        ) : null}
      </FrozenWhileStaging>
      {/* Its notices may close themselves or by their ×: with none shown it takes no room, nor
          with only held parts that show nothing. Apply's operation keeps its place among them,
          outside the freeze: its review and progress stay exposed while it stages (#626). */}
      {voiceReviewNotice !== null || voiceApply !== null || notices.length > 0 ? (
        <div
          ref={noticeRegionRef}
          className="grid shrink-0 gap-2 border-b border-default bg-surface-raised px-4 py-3 [&:not(:has(>:not([data-voice-frozen]:empty)))]:hidden"
        >
          <FrozenWhileStaging staging={voiceStaging}>{voiceReviewNotice}</FrozenWhileStaging>
          {voiceApply}
          <FrozenWhileStaging staging={voiceStaging}>{notices}</FrozenWhileStaging>
        </div>
      ) : null}
      <FrozenWhileStaging staging={voiceStaging}>
        {heldInputAnnouncement('page')}
        {/* Record Keys in the panel and the node dialog report refused renames here (#666). */}
        <HeldInputContext value={heldFields.report}>
          <ReactFlowProvider>
            <div className="relative flex min-h-0 flex-1">
              <Palette expanded={paletteExpanded} onExpandedChange={setPaletteExpanded} />
              <main className="min-w-0 flex-1">
                <Canvas definition={def} issues={validation.issues} />
              </main>
              <LoopPanel
                definition={def}
                system={Boolean(system)}
                issues={validation.issues}
                expanded={panelExpanded}
                onExpandedChange={setPanelExpanded}
              />
            </div>
          </ReactFlowProvider>
          {/* Outside the canvas, so keys pressed in the dialog never reach the canvas handlers. */}
          {editing ? (
            <NodeEditorDialog
              key={nodeDialogSession}
              system={Boolean(system)}
              node={editing}
              definition={def}
              issues={validation.issues}
              loopId={loopId}
              notice={
                <>
                  {heldInputAnnouncement(`dialog ${String(nodeDialogSession)}`)}
                  {conflictNotice ?? nameConflictNotice(true)}
                </>
              }
            />
          ) : null}
        </HeldInputContext>
      </FrozenWhileStaging>
    </div>
  );
}
