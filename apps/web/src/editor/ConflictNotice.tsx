import { Button, Notice, type NoticeOccurrence } from '../components/ui/index.js';
import type { DeviceCopy } from './save-status.js';
import type { useResolveConflict } from './useResolveConflict.js';

const KEPT: Record<DeviceCopy, string> = {
  device: 'are kept on this device',
  memory: 'are kept in this window only (device storage is unavailable)',
  writing: 'are kept in this editor',
};

/**
 * "The draft changed on the server" with its two answers. The editor shows it in one place: above
 * the canvas, or inside the node dialog while it is open (the rest of the page is inert then). It
 * says where the unsaved changes are, as far as the device copy is known to hold them.
 *
 * It is a decision (#626): its two answers are the only way it goes, so it has no ×. It stays
 * until the editor removes it, once an answer has settled the conflict. An answer that fails is
 * an error notice of its own beside it, which stays until its × closes it; closing it removes the
 * failure only, and the conflict and both answers stay. No failure shows while an answer is under
 * way, so the next attempt's failure appears, and is announced, afresh. The decision and each
 * accepted attempt own separate occurrences that survive page/dialog movement.
 */
export function ConflictNotice({
  resolve,
  device,
  occurrence,
}: {
  resolve: ReturnType<typeof useResolveConflict>;
  device: DeviceCopy;
  occurrence: NoticeOccurrence | undefined;
}) {
  const failure = resolve.busy || !resolve.errorOccurrence ? undefined : resolve.error;
  return (
    <>
      <Notice
        {...(occurrence ? { occurrence } : {})}
        kind="decision"
        tone="warn"
        title="The draft changed on the server"
        actions={
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={resolve.busy}
              onClick={() => void resolve.reload()}
            >
              Reload server draft
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={resolve.busy}
              onClick={() => void resolve.overwrite()}
            >
              Overwrite with this copy
            </Button>
          </>
        }
      >
        The server now holds a different draft from the one this editor’s changes are based on. Your
        changes {KEPT[device]} and nothing was overwritten.
      </Notice>
      {failure ? (
        <Notice
          kind="error"
          {...(resolve.errorOccurrence ? { occurrence: resolve.errorOccurrence } : {})}
        >
          {failure}
        </Notice>
      ) : null}
    </>
  );
}
