import { OfflineBanner, useConnectionBannerClaim } from '../components/layout/index.js';

/**
 * The connection banner of a loaded editor (#208), shown straight under its toolbar.
 *
 * In the shell the banner sits above the routed screen, so it pushes the whole editor, Undo and
 * Redo included, down while a history session is under way. Mounting this component claims the
 * banner from the shell (`useConnectionBannerClaim`), which then hides its copy; unmounting it,
 * whatever the reason, releases the claim and the shell shows the banner again. The editor
 * renders it only for the frame it shows loaded and not inert: loading, error, blocked and voice
 * staging states leave no claim, and the shell's banner stays the only status.
 *
 * Its presentation uses the app's stable occurrence, shared with the shell. Moving or hiding it
 * does not reopen a dismissed outage or create a fresh announcement.
 */
export function EditorConnectionBanner() {
  const presenting = useConnectionBannerClaim();
  return presenting ? <OfflineBanner /> : null;
}
