import {
  createContext,
  createElement,
  useContext,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { getApiOutage, subscribeApiOutage, useReachability } from '../../lib/reachability.js';
import { createNoticeOccurrence, type NoticeOccurrence } from '../ui/notice.js';

interface ConnectionNoticeState {
  reason: 'offline' | 'api-unreachable';
  occurrence: NoticeOccurrence;
}

/**
 * One owner for an app visit, above route and editor replacement. Browser events and confirmed
 * API evidence end their respective episodes; claim placement, cache setters, no demand and
 * reconnect grace only hide presentation. No request, recovery callback or timer belongs here.
 */
function createConnectionNoticeOwner() {
  const listeners = new Set<() => void>();
  let browserOccurrence: NoticeOccurrence | null = null;
  let apiEpisode: symbol | null = null;
  let apiOccurrence: NoticeOccurrence | null = null;
  let snapshot: ConnectionNoticeState | null = null;
  const sync = () => {
    const online = navigator.onLine;
    browserOccurrence = online ? null : (browserOccurrence ?? createNoticeOccurrence());
    const episode = getApiOutage();
    if (episode !== apiEpisode) {
      apiEpisode = episode;
      apiOccurrence = episode === null ? null : createNoticeOccurrence();
    }
    const { apiReachable, reconnecting } = useReachability.getState();
    const reason = !online ? 'offline' : apiReachable || reconnecting ? null : 'api-unreachable';
    const occurrence = reason === 'offline' ? browserOccurrence : apiOccurrence;
    const next: ConnectionNoticeState | null = reason && occurrence ? { reason, occurrence } : null;
    if (snapshot?.reason === next?.reason && snapshot?.occurrence === next?.occurrence) return;
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };
  sync();
  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: () => {
      const stopReachability = useReachability.subscribe(sync);
      const stopEvidence = subscribeApiOutage(sync);
      window.addEventListener('online', sync);
      window.addEventListener('offline', sync);
      sync();
      return () => {
        stopReachability();
        stopEvidence();
        window.removeEventListener('online', sync);
        window.removeEventListener('offline', sync);
      };
    },
  };
}

const ConnectionNoticeContext = createContext<ConnectionNoticeState | null>(null);

export function ConnectionNoticeProvider({ children }: { children: ReactNode }) {
  const [owner] = useState(createConnectionNoticeOwner);
  useLayoutEffect(() => owner.start(), [owner]);
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot, owner.getSnapshot);
  return createElement(ConnectionNoticeContext.Provider, { value: state }, children);
}

/** Presentation reads the stable app owner; it never creates an event of its own. */
export function useConnectionNotice(): ConnectionNoticeState | null {
  return useContext(ConnectionNoticeContext);
}

/**
 * Who shows the one connection banner (#208).
 *
 * The app shell shows it under its header, above whichever screen is routed. Above the editor that
 * placement moves the whole editor, Undo and Redo included, down by the banner's height whenever
 * the browser goes offline or the API becomes unreachable. A loaded editor therefore claims the
 * banner for as long as it is mounted and shows it itself, below its own toolbar; the shell hides
 * its copy while a claim is held, so there is never a second visible or announced status.
 *
 * A claim is an object of its own, so overlapping claims (one editor leaving in the commit that
 * another arrives) and a repeated release (React's development remount of effects) cannot leave
 * the count wrong: the banner is claimed while at least one unreleased claim exists.
 */
const claims = new Set<symbol>();
const listeners = new Set<() => void>();

function changed(): void {
  for (const listener of [...listeners]) listener();
}

/** Take the banner until the returned function releases it. Releasing twice does nothing. */
export function claimConnectionBanner(): () => void {
  const claim = Symbol('connection banner claim');
  return holdClaim(claim);
}

function holdClaim(claim: symbol): () => void {
  claims.add(claim);
  changed();
  return () => {
    if (claims.delete(claim)) changed();
  };
}

/** Whether a screen currently shows the connection banner itself. */
export function isConnectionBannerClaimed(): boolean {
  return claims.size > 0;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether the shell must leave the connection banner to a screen that claimed it. */
export function useConnectionBannerClaimed(): boolean {
  return useSyncExternalStore(subscribe, isConnectionBannerClaimed, () => false);
}

/**
 * Claim the connection banner while the calling component is mounted. It is a layout effect so
 * the shell hides its copy before the browser paints the screen's own, and the claim goes with
 * the component however it unmounts: navigation, a failed render caught by the error boundary,
 * or the remount of an effect that React's strict mode replays. Only the first live claimant
 * presents the notice and its durable disclosure, so even overlapping editors show one of each.
 */
export function useConnectionBannerClaim(): boolean {
  const [claim] = useState(() => Symbol('editor connection banner claim'));
  useLayoutEffect(() => holdClaim(claim), [claim]);
  return useSyncExternalStore(
    subscribe,
    () => claims.values().next().value === claim,
    () => false,
  );
}
