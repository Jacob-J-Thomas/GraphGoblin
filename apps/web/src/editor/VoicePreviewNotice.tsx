import { VoicePreviewSchema } from '@graphgoblin/contracts';
import { stableHash } from '@graphgoblin/domain';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useApi } from '../api/context.js';
import { keys } from '../api/queries.js';
import { Button, Notice } from '../components/ui/index.js';
import { voiceErrorMessage, voiceSetup } from '../settings/voice-client.js';
import { useEditorStore, type EditorState } from './store.js';
import { serializeSave } from './useAutosave.js';

function sameSnapshot(left: EditorState, right: EditorState): boolean {
  return (
    left.loopId === right.loopId &&
    left.definition === right.definition &&
    left.generation === right.generation &&
    left.revision === right.revision &&
    left.savedRevision === right.savedRevision &&
    left.baseToken === right.baseToken &&
    left.historyEpoch === right.historyEpoch &&
    left.fieldErrors === right.fieldErrors
  );
}

function cleanSnapshot(state: EditorState): boolean {
  return (
    state.revision === state.savedRevision &&
    !state.conflict &&
    !Object.values(state.fieldErrors).some((scope) => Object.keys(scope).length > 0)
  );
}

/**
 * A route preview is read-only until the owner requests the backend's atomic stage operation.
 *
 * It shows the standard notice (#626): the review is a warning that stays until its × closes it,
 * an applied draft is a report that clears itself, and a failed Apply is an error notice of its
 * own beside the review. Closing only hides a notice. It never stages, cancels, saves or
 * publishes, and no other words take its place; a review closed during an Apply leaves that Apply
 * to settle, and its outcome still appears. A new preview after a close needs a new element (key).
 */
export function VoicePreviewNotice({
  value,
  loopId,
  ready,
  restored,
  onStagingChange,
  storageUnavailableReason,
  onRetryStorage,
  onApplied,
}: {
  value: unknown;
  loopId: string;
  ready: boolean;
  restored: boolean;
  onStagingChange: (staging: boolean) => void;
  storageUnavailableReason?: string | undefined;
  onRetryStorage?: (() => void) | undefined;
  onApplied?: (() => void) | undefined;
}) {
  const client = useApi();
  const queryClient = useQueryClient();
  const parsed = useMemo(() => VoicePreviewSchema.safeParse(value), [value]);
  const state = useEditorStore();
  const [dismissed, setDismissed] = useState(false);
  const [appliedDismissed, setAppliedDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [applied, setApplied] = useState(false);
  const [error, setError] = useState('');
  const busyRef = useRef(false);
  const aliveRef = useRef(true);
  const reasonId = useId();
  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
      if (busyRef.current) onStagingChange(false);
    };
  }, [onStagingChange]);
  if (!parsed.success)
    return dismissed ? null : (
      <Notice
        kind="warning"
        title="Voice preview could not be opened"
        onClose={() => setDismissed(true)}
      >
        Return to Voice settings and create a new preview for this loop.
      </Notice>
    );
  const preview = parsed.data;
  const blocked =
    stableHash(preview.definition) !== preview.previewHash
      ? 'This preview does not match its reviewed draft. Create a new voice preview from Voice settings.'
      : preview.loopId !== loopId || state.loopId !== loopId
        ? 'This preview belongs to another loop. Open Voice settings and choose this loop.'
        : !ready
          ? (storageUnavailableReason ??
            'Wait for the server and this device’s draft to finish loading.')
          : restored
            ? 'A restored device draft is open. Your work is kept; save or reconcile it, then create a new voice preview from Voice settings.'
            : !cleanSnapshot(state)
              ? 'Your draft has local changes or unfinished fields. Save or reconcile them, then create a new voice preview from Voice settings.'
              : !state.definition ||
                  state.baseToken !== preview.baseHash ||
                  stableHash(state.definition) !== preview.baseHash
                ? 'This draft changed after the preview. Your work is kept; create a new voice preview from Voice settings.'
                : undefined;
  const apply = async () => {
    if (busyRef.current || blocked || applied || !state.definition) return;
    const expected = useEditorStore.getState();
    const source = expected.definition;
    if (!source) return;
    busyRef.current = true;
    setBusy(true);
    setError('');
    onStagingChange(true);
    try {
      await serializeSave(loopId, async () => {
        const now = useEditorStore.getState();
        if (!aliveRef.current || !sameSnapshot(now, expected) || !cleanSnapshot(now))
          throw new Error('VOICE_EDITOR_CHANGED');
        const result = await voiceSetup.stage(client, {
          loopId,
          expectedDraftHash: preview.baseHash,
          expectedConfigRevision: preview.configRevision,
          expectedPreviewHash: preview.previewHash,
        });
        if (!aliveRef.current) return;
        if (result.loopId !== loopId || result.draftHash !== preview.previewHash) {
          setError(
            'The gateway returned a different staged draft. Your local work is kept. Reopen the loop to review its server draft.',
          );
          return;
        }
        const issue = useEditorStore
          .getState()
          .applyStagedVoicePreview(source, preview.definition, expected, result.draftHash);
        if (issue) {
          setError(issue);
          return;
        }
        setApplied(true);
        void queryClient.invalidateQueries({ queryKey: keys.loop(loopId) });
        void queryClient.invalidateQueries({ queryKey: keys.loops });
        onApplied?.();
      });
    } catch (cause) {
      if (aliveRef.current)
        setError(
          cause instanceof Error && cause.message === 'VOICE_EDITOR_CHANGED'
            ? 'The editor changed before applying. Your work is kept; create a new voice preview.'
            : voiceErrorMessage(cause),
        );
    } finally {
      busyRef.current = false;
      if (aliveRef.current) {
        setBusy(false);
        onStagingChange(false);
      }
    }
  };
  const normalizer = preview.definition.nodes.find((node) => node.id === 'chat-normalize');
  if (applied)
    return appliedDismissed ? null : (
      <Notice
        kind="report"
        tone="good"
        title="Voice draft applied"
        onClose={() => setAppliedDismissed(true)}
      >
        Saved as a draft. Undo restores the previous draft. Publish when you are ready to use it.
      </Notice>
    );
  return (
    <>
      {dismissed ? null : (
        <Notice kind="warning" title="Review the voice draft" onClose={() => setDismissed(true)}>
          <div className="grid gap-3">
            <p>{preview.message}</p>
            <p className="text-sm">
              This preview changes only this loop. Applying saves a draft; publishing remains a
              separate action.
            </p>
            <details>
              <summary className="cursor-pointer font-semibold">Proposed voice step</summary>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-surface-sunken p-3 text-xs">
                {JSON.stringify(normalizer ?? preview.definition, null, 2)}
              </pre>
            </details>
            <details>
              <summary className="cursor-pointer font-semibold">Full proposed draft</summary>
              <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-surface-sunken p-3 text-xs">
                {JSON.stringify(preview.definition, null, 2)}
              </pre>
            </details>
            {blocked ? (
              <p id={reasonId} className="text-sm">
                {blocked}
              </p>
            ) : null}
            {!ready && storageUnavailableReason && onRetryStorage ? (
              <Button size="sm" variant="outline" onClick={onRetryStorage}>
                Retry device draft storage
              </Button>
            ) : null}
            <Button
              size="sm"
              disabled={Boolean(blocked) || busy}
              aria-busy={busy}
              aria-describedby={blocked ? reasonId : undefined}
              onClick={() => void apply()}
            >
              {busy ? 'Applying voice draft…' : 'Apply reviewed voice draft'}
            </Button>
          </div>
        </Notice>
      )}
      {error ? (
        <Notice kind="error" onClose={() => setError('')}>
          {error}
        </Notice>
      ) : null}
    </>
  );
}

/**
 * A custom normalizer is reviewed in place; the managed preset never replaces it. It is a warning
 * notice: it stays until its × closes it, and closing only hides it.
 */
export function VoiceCustomReviewNotice({ loopId }: { loopId: string }) {
  const state = useEditorStore();
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  const normalizer =
    state.loopId === loopId && state.definition?.nodes.find((node) => node.id === 'chat-normalize');
  return (
    <Notice
      kind="warning"
      title="Review this loop’s custom voice step"
      onClose={() => setDismissed(true)}
    >
      <div className="grid gap-3">
        <p>
          This loop has a custom normalizer. Review its existing step and how it handles typed text
          and recordings. Your authored steps and any local draft are kept; the managed voice preset
          cannot replace this step.
        </p>
        {normalizer ? (
          <Button size="sm" onClick={() => useEditorStore.getState().openNode('chat-normalize')}>
            Review existing normalizer
          </Button>
        ) : (
          <p>
            The current draft has no chat-normalize step. Use this loop’s voice controls to review
            its configuration.
          </p>
        )}
        <p className="text-sm">Changes follow the editor’s normal save and Publish actions.</p>
      </div>
    </Notice>
  );
}
