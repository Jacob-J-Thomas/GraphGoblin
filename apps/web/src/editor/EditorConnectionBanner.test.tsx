import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState, type ReactNode } from 'react';
import { MemoryRouter, Route, Routes, useNavigate, useParams } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { ErrorBoundary } from '../components/ErrorBoundary.js';
import {
  ConnectionNoticeProvider,
  isConnectionBannerClaimed,
  OfflineBanner,
  useConnectionBannerClaimed,
} from '../components/layout/index.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { markApiReachable, markApiUnreachable, useReachability } from '../lib/reachability.js';
import { EditorConnectionBanner } from './EditorConnectionBanner.js';

const OFFLINE = 'You are offline';
const UNREACHABLE = 'Cannot reach the GraphGoblin API';

/** Visible connection groups, excluding the shared announcement channel. */
const banners = () =>
  screen
    .queryAllByRole('group')
    .filter(
      (element) =>
        element.textContent?.includes(OFFLINE) || element.textContent?.includes(UNREACHABLE),
    );

function renderConnection(ui: ReactNode) {
  return render(
    <ConnectionNoticeProvider>
      {ui}
      <NoticeAnnouncer />
    </ConnectionNoticeProvider>,
  );
}

let onLine: MockInstance<() => boolean>;
function browserOffline(offline: boolean) {
  onLine.mockReturnValue(!offline);
  act(() => {
    window.dispatchEvent(new Event(offline ? 'offline' : 'online'));
  });
}

beforeEach(() => {
  onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  useReachability.setState({ apiReachable: true, reconnecting: false });
  // The claim is module state: no test may leave it held.
  expect(isConnectionBannerClaimed()).toBe(false);
});

describe('the loaded editor’s connection banner', () => {
  it('claims the banner while mounted and draws nothing while the connection is fine', () => {
    const view = renderConnection(<EditorConnectionBanner />);
    expect(isConnectionBannerClaimed()).toBe(true);
    expect(banners()).toHaveLength(0);
    view.unmount();
    expect(isConnectionBannerClaimed()).toBe(false);
  });

  it('says exactly what the shell banner says, for browser offline and for an unreachable API', () => {
    renderConnection(<EditorConnectionBanner />);
    browserOffline(true);
    const [offline] = banners();
    expect(banners()).toHaveLength(1);
    expect(offline).toHaveTextContent(
      'You are offline' +
        'The app keeps working with what it has; saving, running, and live updates resume when you reconnect.',
    );
    // Both placements use the same shared warning contract; generated accessible IDs differ.
    const shell = renderConnection(<OfflineBanner />);
    const shellOffline = within(shell.container).getByRole('group', { name: OFFLINE });
    expect(shellOffline).toHaveTextContent(offline!.textContent);
    expect(shellOffline.className).toBe(offline!.className);
    expect(shellOffline).toHaveAttribute('data-notice', 'warning');
    expect(within(shellOffline).getByRole('button', { name: 'Dismiss notice' })).toBeEnabled();
    shell.unmount();

    // The browser is online again but the API cannot be reached: the other wording, one banner.
    browserOffline(false);
    act(() => markApiUnreachable());
    const [unreachable] = banners();
    expect(banners()).toHaveLength(1);
    expect(unreachable).toHaveTextContent(
      'Cannot reach the GraphGoblin API' +
        'The app keeps working with what it has; saving, running, and live updates resume when the API is reachable again.',
    );
    const shellApi = renderConnection(<OfflineBanner />);
    const shellUnreachable = within(shellApi.container).getByRole('group', { name: UNREACHABLE });
    expect(shellUnreachable).toHaveTextContent(unreachable!.textContent);
    expect(shellUnreachable.className).toBe(unreachable!.className);
    expect(shellUnreachable).toHaveAttribute('data-notice', 'warning');
    expect(within(shellUnreachable).getByRole('button', { name: 'Dismiss notice' })).toBeEnabled();
    shellApi.unmount();
  });

  it('reports the browser offline before the API unreachable, and clears on recovery', () => {
    renderConnection(<EditorConnectionBanner />);
    act(() => markApiUnreachable());
    browserOffline(true);
    expect(banners()).toHaveLength(1);
    expect(banners()[0]).toHaveTextContent(OFFLINE);
    expect(screen.queryByText(UNREACHABLE)).not.toBeInTheDocument();
    browserOffline(false);
    expect(banners()[0]).toHaveTextContent(UNREACHABLE);
    act(() => markApiReachable());
    expect(banners()).toHaveLength(0);
    // The claim does not depend on there being something to say.
    expect(isConnectionBannerClaimed()).toBe(true);
  });

  it('releases the claim when it unmounts with a banner showing', () => {
    browserOffline(true);
    const view = renderConnection(<EditorConnectionBanner />);
    expect(banners()).toHaveLength(1);
    expect(isConnectionBannerClaimed()).toBe(true);
    view.unmount();
    expect(banners()).toHaveLength(0);
    expect(isConnectionBannerClaimed()).toBe(false);
  });

  it('draws one banner and leaves one claim under strict mode', () => {
    browserOffline(true);
    const view = renderConnection(
      <StrictMode>
        <EditorConnectionBanner />
      </StrictMode>,
    );
    expect(banners()).toHaveLength(1);
    expect(isConnectionBannerClaimed()).toBe(true);
    view.unmount();
    expect(isConnectionBannerClaimed()).toBe(false);
  });

  it('keeps the warning until X, retains useful context and closes silently without changing connectivity', async () => {
    vi.useFakeTimers();
    browserOffline(true);
    renderConnection(<EditorConnectionBanner />);
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(banners()).toHaveLength(1);
    const state = useReachability.getState();
    const notice = banners()[0]!;
    const close = within(notice).getByRole('button', { name: 'Dismiss notice' });
    close.focus();
    act(() => close.click());
    expect(banners()).toHaveLength(0);
    expect(document.querySelector('[data-notice-channel="polite"]')).toBeEmptyDOMElement();
    expect(useReachability.getState()).toBe(state);
    expect(navigator.onLine).toBe(false);
    const details = screen.getByText('Connection details');
    expect(details).toHaveFocus();
    act(() => details.click());
    expect(details.parentElement).toHaveAttribute('open');
    expect(details.parentElement).toHaveTextContent('The browser is offline.');
    expect(details.parentElement).toHaveTextContent(
      'saving, running, and live updates resume when you reconnect.',
    );
    expect(screen.queryByText(/notice dismissed/i)).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('shares dismissal across overlapping claimants and strict-mode replay', () => {
    browserOffline(true);
    const view = render(
      <StrictMode>
        <ConnectionNoticeProvider>
          <EditorConnectionBanner key="a" />
          <EditorConnectionBanner key="b" />
          <NoticeAnnouncer />
        </ConnectionNoticeProvider>
      </StrictMode>,
    );
    expect(banners()).toHaveLength(1);
    expect(document.querySelectorAll('[data-notice-channel="polite"] > p')).toHaveLength(1);
    expect(screen.getAllByText('Connection details')).toHaveLength(1);
    act(() => within(banners()[0]!).getByRole('button', { name: 'Dismiss notice' }).click());
    expect(banners()).toHaveLength(0);
    view.rerender(
      <StrictMode>
        <ConnectionNoticeProvider>
          <EditorConnectionBanner key="b" />
          <NoticeAnnouncer />
        </ConnectionNoticeProvider>
      </StrictMode>,
    );
    expect(isConnectionBannerClaimed()).toBe(true);
    expect(banners()).toHaveLength(0);
    expect(screen.getAllByText('Connection details')).toHaveLength(1);
    view.unmount();
    expect(isConnectionBannerClaimed()).toBe(false);
  });

  it('keeps API and browser episodes distinct and does not mistake store setters for recovery', () => {
    renderConnection(<EditorConnectionBanner />);
    act(() => markApiUnreachable());
    act(() => within(banners()[0]!).getByRole('button', { name: 'Dismiss notice' }).click());
    browserOffline(true);
    expect(banners()).toHaveLength(1);
    expect(banners()[0]).toHaveTextContent(OFFLINE);
    act(() => within(banners()[0]!).getByRole('button', { name: 'Dismiss notice' }).click());
    browserOffline(false);
    expect(banners()).toHaveLength(0);
    act(() => useReachability.setState({ apiReachable: true }));
    act(() => useReachability.setState({ apiReachable: false }));
    expect(banners()).toHaveLength(0);
    act(() => markApiReachable());
    act(() => markApiUnreachable());
    expect(banners()).toHaveLength(1);
    expect(banners()[0]).toHaveTextContent(UNREACHABLE);
  });

  it('keeps a dismissed outage closed when an editor error returns placement to the shell', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    browserOffline(true);
    function Bomb({ armed }: { armed: boolean }) {
      if (armed) throw new Error('canvas failed');
      return null;
    }
    function Frame() {
      const claimed = useConnectionBannerClaimed();
      const [armed, setArmed] = useState(false);
      return (
        <>
          {claimed ? null : <OfflineBanner />}
          <button onClick={() => setArmed(true)}>break</button>
          <ErrorBoundary>
            <EditorConnectionBanner />
            <Bomb armed={armed} />
          </ErrorBoundary>
        </>
      );
    }
    renderConnection(<Frame />);
    act(() => within(banners()[0]!).getByRole('button', { name: 'Dismiss notice' }).click());
    act(() => screen.getByRole('button', { name: 'break' }).click());
    expect(screen.getByText('This screen failed to render')).toBeInTheDocument();
    expect(isConnectionBannerClaimed()).toBe(false);
    expect(banners()).toHaveLength(0);
    expect(screen.getByText('Connection details')).toBeInTheDocument();
  });

  it('releases the claim when a failed render is caught by the screen’s error boundary', () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    browserOffline(true);
    function Bomb({ armed }: { armed: boolean }) {
      if (armed) throw new Error('canvas failed');
      return null;
    }
    function Screen() {
      const [armed, setArmed] = useState(false);
      return (
        <ErrorBoundary>
          <button onClick={() => setArmed(true)}>break</button>
          <EditorConnectionBanner />
          <Bomb armed={armed} />
        </ErrorBoundary>
      );
    }
    const seen: boolean[] = [];
    function Shell() {
      const claimed = useConnectionBannerClaimed();
      seen.push(claimed);
      // What the app shell does: it shows its own banner when no screen holds the claim.
      return claimed ? null : <OfflineBanner />;
    }
    renderConnection(
      <>
        <Shell />
        <Screen />
      </>,
    );
    expect(banners()).toHaveLength(1);
    expect(isConnectionBannerClaimed()).toBe(true);
    act(() => screen.getByRole('button', { name: 'break' }).click());
    expect(screen.getByText('This screen failed to render')).toBeInTheDocument();
    // The failed screen no longer holds the claim, so the status is not lost: the shell shows it.
    expect(isConnectionBannerClaimed()).toBe(false);
    expect(banners()).toHaveLength(1);
    expect(banners()[0]).toHaveTextContent(OFFLINE);
  });
});

describe('claims across routes', () => {
  function EditorScreen() {
    const { loopId } = useParams();
    return (
      <section aria-label={`editor ${loopId}`}>
        <EditorConnectionBanner key={loopId} />
      </section>
    );
  }
  function Links() {
    const navigate = useNavigate();
    return (
      <>
        <button onClick={() => void navigate('/loops/a/edit')}>editor a</button>
        <button onClick={() => void navigate('/loops/b/edit')}>editor b</button>
        <button onClick={() => void navigate('/loops')}>loops</button>
      </>
    );
  }
  function App() {
    const claimed = useConnectionBannerClaimed();
    return (
      <>
        <output data-testid="claimed">{String(claimed)}</output>
        {/* The shell shows the banner exactly when no screen has claimed it. */}
        {claimed ? null : <OfflineBanner />}
        <Links />
        <Routes>
          <Route path="/loops/:loopId/edit" element={<EditorScreen />} />
          <Route path="*" element={<p>other screen</p>} />
        </Routes>
      </>
    );
  }

  it('moves the one banner between the shell and the editor as the route enters and leaves it', async () => {
    const user = userEvent.setup();
    browserOffline(true);
    renderConnection(
      <MemoryRouter initialEntries={['/loops']}>
        <App />
      </MemoryRouter>,
    );
    // Another route: the shell owns it.
    expect(screen.getByTestId('claimed')).toHaveTextContent('false');
    expect(banners()).toHaveLength(1);
    expect(banners()[0]!.closest('section')).toBeNull();

    // Entering a loaded editor: the editor owns it, still exactly one.
    await user.click(screen.getByRole('button', { name: 'editor a' }));
    expect(screen.getByTestId('claimed')).toHaveTextContent('true');
    expect(banners()).toHaveLength(1);
    expect(banners()[0]!.closest('section')).toHaveAccessibleName('editor a');

    // Another loop's editor replaces the first: the claim never lapses between them.
    await user.click(screen.getByRole('button', { name: 'editor b' }));
    expect(screen.getByTestId('claimed')).toHaveTextContent('true');
    expect(banners()).toHaveLength(1);
    expect(banners()[0]!.closest('section')).toHaveAccessibleName('editor b');

    // Leaving it: back to the shell, and again on re-entry.
    await user.click(screen.getByRole('button', { name: 'loops' }));
    expect(screen.getByTestId('claimed')).toHaveTextContent('false');
    expect(banners()).toHaveLength(1);
    expect(banners()[0]!.closest('section')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'editor a' }));
    expect(screen.getByTestId('claimed')).toHaveTextContent('true');
    expect(banners()).toHaveLength(1);
    expect(banners()[0]!.closest('section')).toHaveAccessibleName('editor a');
    cleanup();
    expect(isConnectionBannerClaimed()).toBe(false);
  });

  it('preserves announcement identity and dismissal across routes, then admits a new browser outage', async () => {
    const user = userEvent.setup();
    browserOffline(true);
    renderConnection(
      <MemoryRouter initialEntries={['/loops']}>
        <App />
      </MemoryRouter>,
    );
    const announcement = document.querySelector('[data-notice-channel="polite"] > p');
    expect(announcement).toHaveTextContent(OFFLINE);
    await user.click(screen.getByRole('button', { name: 'editor a' }));
    await waitFor(() =>
      expect(document.querySelector('[data-notice-channel="polite"] > p')).toBe(announcement),
    );
    expect(banners()).toHaveLength(1);
    await user.click(within(banners()[0]!).getByRole('button', { name: 'Dismiss notice' }));
    for (const route of ['editor b', 'loops', 'editor a']) {
      await user.click(screen.getByRole('button', { name: route }));
      expect(banners()).toHaveLength(0);
      expect(document.querySelector('[data-notice-channel="polite"]')).toBeEmptyDOMElement();
      expect(screen.getByText('Connection details')).toBeInTheDocument();
    }
    browserOffline(false);
    expect(screen.queryByText('Connection details')).not.toBeInTheDocument();
    browserOffline(true);
    expect(banners()).toHaveLength(1);
    await waitFor(() =>
      expect(document.querySelector('[data-notice-channel="polite"] > p')).toHaveTextContent(
        OFFLINE,
      ),
    );
    expect(document.querySelector('[data-notice-channel="polite"] > p')).not.toBe(announcement);
  });
});
