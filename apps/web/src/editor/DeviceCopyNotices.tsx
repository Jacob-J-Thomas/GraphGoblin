import { CURRENT_DEFINITION_FORMAT } from '@graphgoblin/contracts';
import { useId } from 'react';
import { Button, Notice, type NoticeOccurrence } from '../components/ui/index.js';
import { downloadJson, fileSlug, formatDateTime } from '../lib/utils.js';
import type { DeviceCopy } from './useLoadEditor.js';

const KIND: Record<DeviceCopy['source'], string> = {
  active: 'an unsaved draft',
  'set-aside': 'a set-aside draft',
  archive: 'an archived copy',
};

/** The stored record exactly as IndexedDB holds it, as a JSON download. */
function exportCopy(loopId: string, copy: DeviceCopy, what: string): void {
  const { source: _source, ...stored } = copy;
  downloadJson(`${fileSlug(loopId)}-${what}.json`, stored);
}

type Discard = (copy: DeviceCopy) => Promise<void>;

/**
 * A device copy written by an older build (ADR-0042). It is never converted, loaded or
 * overwritten; the notice says which copy of which loop a discard removes, and that only this
 * browser's copy goes.
 *
 * Like each notice in this file it is a decision (#626): Export and Discard are the only way to
 * settle the copy, so it has no × and stays until a discard removes the copy. Exporting keeps the
 * copy and the notice. What the notice says of the copy is also its Discard action's description.
 */
export function UnsupportedDeviceDraft({
  loopId,
  copy,
  onDiscard,
  occurrence,
}: {
  loopId: string;
  copy: DeviceCopy;
  onDiscard: Discard;
  occurrence: NoticeOccurrence | undefined;
}) {
  const id = useId();
  // The stored record comes from an older build: its definition may be missing, null or any
  // other value, and is read only through checks, so the notice and both actions always render.
  const definition: unknown = copy.definition;
  const record = typeof definition === 'object' && definition !== null ? definition : {};
  const version = 'schemaVersion' in record ? record.schemaVersion : undefined;
  const loopName = 'name' in record ? record.name : undefined;
  const format = typeof version === 'number' ? `format ${String(version)}` : 'an unknown format';
  const name = typeof loopName === 'string' && loopName !== '' ? `“${loopName}”` : 'this loop';
  return (
    <Notice
      {...(occurrence ? { occurrence } : {})}
      kind="decision"
      tone="warn"
      title={`Unsupported device draft (${format})`}
      actions={
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() => exportCopy(loopId, copy, 'unsupported-device-draft')}
          >
            Export this device draft
          </Button>
          <Button
            size="sm"
            variant="outline"
            aria-describedby={id}
            onClick={() => void onDiscard(copy)}
          >
            Discard this device draft
          </Button>
        </>
      }
    >
      <span id={id}>
        This browser holds {KIND[copy.source]} of {name} (loop {copy.loopId}), saved{' '}
        {formatDateTime(copy.savedAt)}, in {format}. This build opens only format{' '}
        {CURRENT_DEFINITION_FORMAT} drafts and does not convert older ones. Discarding removes only
        this copy from this browser; the loop on the server and drafts in other browsers stay as
        they are.
        {copy.source !== 'archive'
          ? ' Editing and autosave stay paused until this unsupported copy is explicitly discarded. Exporting keeps it and does not resume editing.'
          : ''}
      </span>
    </Notice>
  );
}

/**
 * A current-format device copy archived before a newer copy replaced it. It is a decision like the
 * others here (#626): it has no ×, and it stays until a discard removes the backup.
 */
export function DeviceBackup({
  loopId,
  copy,
  onDiscard,
  occurrence,
}: {
  loopId: string;
  copy: DeviceCopy;
  onDiscard: Discard;
  occurrence: NoticeOccurrence | undefined;
}) {
  return (
    <Notice
      {...(occurrence ? { occurrence } : {})}
      kind="decision"
      tone="warn"
      title="Saved device backup"
      actions={
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() => exportCopy(loopId, copy, 'device-backup')}
          >
            Export device backup
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void onDiscard(copy)}>
            Discard this device copy
          </Button>
        </>
      }
    >
      This saved device draft from {formatDateTime(copy.savedAt)} is kept as a backup. Export it
      before discarding it if you need to recover it later.
      <p>
        This browser holds {KIND[copy.source]} of loop {copy.loopId}, in format{' '}
        {CURRENT_DEFINITION_FORMAT}. Exporting keeps the copy; discarding removes only this device
        copy.
      </p>
    </Notice>
  );
}

/**
 * A device copy that must be archived and read back before it can be replaced, but was not. It is
 * a decision like the others here (#626): it has no ×, and it stays until a discard removes it.
 */
export function UnpreservedDeviceCopy({
  loopId,
  copy,
  onDiscard,
  occurrence,
}: {
  loopId: string;
  copy: DeviceCopy;
  onDiscard: Discard;
  occurrence: NoticeOccurrence | undefined;
}) {
  return (
    <Notice
      {...(occurrence ? { occurrence } : {})}
      kind="decision"
      tone="warn"
      title="This device copy could not be preserved"
      actions={
        <>
          <Button
            size="sm"
            variant="outline"
            onClick={() => exportCopy(loopId, copy, 'original-device-copy')}
          >
            Export original device copy
          </Button>
          <Button size="sm" variant="ghost" onClick={() => void onDiscard(copy)}>
            Discard this device copy
          </Button>
        </>
      }
    >
      The copy from {formatDateTime(copy.savedAt)} must be archived and read back before it can be
      replaced. It is unchanged on this device.
      <p>
        Editing and autosave stay paused. This browser holds {KIND[copy.source]} of loop{' '}
        {copy.loopId}. Export it to keep its exact contents, or discard this blocked copy to
        continue. Exporting alone does not discard it or resume editing.
      </p>
    </Notice>
  );
}
