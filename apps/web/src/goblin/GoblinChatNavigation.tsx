import type { ChatConversation } from '@graphgoblin/contracts';
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { Icon } from '../components/icons/index.js';
import { Button, Dialog } from '../components/ui/index.js';

const DESKTOP = '(min-width: 64rem)';

export interface GoblinChatNavigationProps {
  conversations: readonly ChatConversation[];
  selectedConversationId: string | undefined;
  showNewChat: boolean;
  newChatDisabled: boolean;
  selectionDisabled: boolean;
  onNewChat: () => void;
  onSelectConversation: (id: string) => void;
  children: ReactNode;
}

/** Presentation only: conversation identity, drafts and recovery stay with ChatSurface. */
export function GoblinChatNavigation({
  conversations,
  selectedConversationId,
  showNewChat,
  newChatDisabled,
  selectionDisabled,
  onNewChat,
  onSelectConversation,
  children,
}: GoblinChatNavigationProps) {
  const [desktop, setDesktop] = useState(
    () => window.matchMedia?.(DESKTOP).matches ?? window.innerWidth >= 1024,
  );
  const [expanded, setExpanded] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const navigationId = useId();
  const recentId = useId();
  const navigationRef = useRef<HTMLElement>(null);
  const layoutRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const restoreOnResizeRef = useRef(false);
  const returnFocus = useCallback(() => openerRef.current ?? toggleRef.current, []);

  useEffect(() => {
    const media = window.matchMedia?.(DESKTOP);
    if (!media) return;
    const change = () => {
      const active = document.activeElement;
      // Resizing must not strand focus in navigation that is about to disappear. It must also
      // leave deliberate composer/transcript focus alone when the drawer was not open.
      restoreOnResizeRef.current = Boolean(
        active === openerRef.current ||
        active === toggleRef.current ||
        (active && navigationRef.current?.contains(active)) ||
        (navigationRef.current && active?.closest('dialog')?.contains(navigationRef.current)),
      );
      setDrawerOpen(false);
      setDesktop(media.matches);
    };
    media.addEventListener('change', change);
    return () => media.removeEventListener('change', change);
  }, []);

  useLayoutEffect(() => {
    if (!restoreOnResizeRef.current) return;
    restoreOnResizeRef.current = false;
    returnFocus()?.focus();
  }, [desktop, returnFocus]);

  useLayoutEffect(() => {
    if (!desktop) return;
    // The shell's header sticks, while its notices consume normal-flow space above this row.
    // Bound the scrolling sidebar by both, without forcing that height onto the chat column.
    const section = layoutRef.current?.closest('section');
    const header = section?.parentElement?.querySelector(':scope > header');
    if (!(header instanceof HTMLElement) || getComputedStyle(header).position !== 'sticky') return;
    const measure = () => {
      const layout = layoutRef.current;
      if (!layout) return;
      const headerHeight = header.getBoundingClientRect().height;
      const top = `${headerHeight}px`;
      const start = `${Math.max(headerHeight, layout.getBoundingClientRect().top)}px`;
      if (layout.style.getPropertyValue('--goblin-navigation-top') !== top) {
        layout.style.setProperty('--goblin-navigation-top', top);
      }
      if (layout.style.getPropertyValue('--goblin-navigation-start') !== start) {
        layout.style.setProperty('--goblin-navigation-start', start);
      }
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    for (const element of section?.parentElement?.children ?? []) {
      if (element === section) break;
      observer?.observe(element);
    }
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  }, [desktop]);

  const recent = (
    <nav ref={navigationRef} id={navigationId} aria-label="Conversations" className="min-w-0">
      <div className="mb-3 flex min-w-0 flex-wrap items-center gap-2">
        <h3 id={recentId} className="min-w-0 text-sm font-semibold text-muted wrap-anywhere">
          Recent chats
        </h3>
        {showNewChat ? (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto text-accent-on-subtle"
            disabled={newChatDisabled}
            onClick={() => {
              onNewChat();
              setDrawerOpen(false);
            }}
          >
            New chat
          </Button>
        ) : null}
      </div>
      {conversations.length ? (
        <ul aria-labelledby={recentId} className="grid min-w-0 gap-1">
          {conversations.map((conversation) => (
            <li key={conversation.id} className="min-w-0">
              <Button
                variant="ghost"
                className={`h-auto! min-h-11 w-full justify-start! px-3 py-2 text-left ${
                  conversation.id === selectedConversationId
                    ? 'border-selection-border! bg-selection-bg! text-selection-fg'
                    : ''
                }`}
                aria-label={`${conversation.title ?? 'Conversation'} · ${new Date(conversation.createdAt).toLocaleDateString()}`}
                aria-current={conversation.id === selectedConversationId ? 'page' : undefined}
                disabled={selectionDisabled}
                onClick={() => {
                  onSelectConversation(conversation.id);
                  setDrawerOpen(false);
                }}
              >
                <span className="grid min-w-0 gap-1 whitespace-normal wrap-anywhere">
                  <span className="text-sm leading-normal">
                    {conversation.title ?? 'Conversation'}
                  </span>
                  <time
                    dateTime={conversation.createdAt}
                    className="text-xs leading-normal text-muted"
                  >
                    {new Date(conversation.createdAt).toLocaleDateString()}
                  </time>
                </span>
              </Button>
            </li>
          ))}
        </ul>
      ) : null}
    </nav>
  );
  const title = selectedConversationId
    ? (conversations.find((conversation) => conversation.id === selectedConversationId)?.title ??
      'Conversation')
    : 'New chat';

  return (
    <div ref={layoutRef} className="flex min-w-0 flex-1">
      {desktop ? (
        <div
          className={`shrink-0 border-r border-default bg-surface-raised ${expanded ? 'w-[min(18rem,30vw)]' : 'w-14'}`}
        >
          <aside
            aria-label="Chats"
            style={{
              top: 'var(--goblin-navigation-top, 0px)',
              maxHeight: 'max(5rem, calc(100dvh - var(--goblin-navigation-start, 0px)))',
            }}
            className="sticky flex flex-col"
          >
            <div
              className={`flex min-w-0 shrink-0 flex-wrap items-center gap-2 ${expanded ? 'p-2' : 'p-1'}`}
            >
              {expanded ? (
                <h2 className="min-w-0 flex-1 px-1 text-lg font-semibold">Chats</h2>
              ) : null}
              <Button
                ref={toggleRef}
                size="icon"
                variant="ghost"
                className="min-h-11 min-w-11"
                aria-label={expanded ? 'Hide chats' : 'Show chats'}
                aria-expanded={expanded}
                aria-controls={navigationId}
                onClick={() => setExpanded((value) => !value)}
              >
                <Icon name="panel" />
              </Button>
            </div>
            {/* Keep the controlled element mounted when collapsed, without hidden tab stops. */}
            <div hidden={!expanded} className="min-h-0 overflow-y-auto px-3 pb-3">
              {recent}
            </div>
          </aside>
        </div>
      ) : null}
      <div className="mx-auto flex w-full max-w-[calc(47.5rem+2*var(--space-page))] min-w-0 flex-1 flex-col px-page pt-page">
        <div className="flex min-w-0 flex-wrap items-start gap-2">
          {!desktop ? (
            <Button
              ref={openerRef}
              size="icon"
              variant="ghost"
              className="min-h-11 min-w-11"
              aria-label="Open chats"
              aria-haspopup="dialog"
              aria-expanded={drawerOpen}
              aria-controls={navigationId}
              onClick={() => setDrawerOpen(true)}
            >
              <Icon name="menu" />
            </Button>
          ) : null}
          <h2
            data-goblin-conversation-title
            className="min-w-0 flex-1 text-lg font-semibold leading-normal text-heading wrap-anywhere"
          >
            {title}
          </h2>
        </div>
        {children}
      </div>
      {!desktop ? (
        <Dialog
          open={drawerOpen}
          onClose={() => setDrawerOpen(false)}
          title="Chats"
          closeLabel="Close chats"
          returnFocus={returnFocus}
          className="m-0! h-dvh! max-h-dvh! w-[min(22rem,100vw)]! rounded-none! border-y-0! border-l-0!"
        >
          {recent}
        </Dialog>
      ) : null}
    </div>
  );
}
