import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { conversation } from '../chat/__fixtures__/chat.js';
import { GoblinChatNavigation, type GoblinChatNavigationProps } from './GoblinChatNavigation.js';

function viewport(initial: boolean) {
  let desktop = initial;
  const listeners = new Set<() => void>();
  const media = {
    get matches() {
      return desktop;
    },
    addEventListener: (_event: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_event: string, listener: () => void) => listeners.delete(listener),
  };
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => media),
  );
  return (next: boolean) =>
    act(() => {
      desktop = next;
      listeners.forEach((listener) => listener());
    });
}

const longTitle = 'A long conversation title about the goblin market field trip plan';
const conversations = [
  { ...conversation, title: longTitle },
  { ...conversation, id: '01J00000000000000000000002', title: 'Second chat' },
];
function props(overrides: Partial<GoblinChatNavigationProps> = {}): GoblinChatNavigationProps {
  return {
    conversations,
    selectedConversationId: conversation.id,
    showNewChat: true,
    newChatDisabled: false,
    selectionDisabled: false,
    onNewChat: vi.fn(),
    onSelectConversation: vi.fn(),
    children: <textarea aria-label="Message" defaultValue="Kept draft" />,
    ...overrides,
  };
}

function stickyNavigation(resizeObserver = true) {
  const resize = viewport(true);
  const geometry = { headerHeight: 60, layoutTop: 60 };
  const observers: {
    observe: ReturnType<typeof vi.fn<ResizeObserver['observe']>>;
    disconnect: ReturnType<typeof vi.fn>;
    notify: () => void;
  }[] = [];
  class Observer implements ResizeObserver {
    observe = vi.fn<ResizeObserver['observe']>();
    unobserve = vi.fn();
    disconnect = vi.fn();

    constructor(callback: ResizeObserverCallback) {
      observers.push({
        observe: this.observe,
        disconnect: this.disconnect,
        notify: () => act(() => callback([], this)),
      });
    }
  }
  vi.stubGlobal('ResizeObserver', resizeObserver ? Observer : undefined);
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset['testid'] === 'navigation-header') {
      return new DOMRect(0, 0, 1280, geometry.headerHeight);
    }
    if (this.parentElement?.hasAttribute('data-navigation-section')) {
      return new DOMRect(0, geometry.layoutTop, 1280, 1000);
    }
    return new DOMRect();
  });
  const input = props({ selectedConversationId: conversations[1]!.id });
  const shell = (notice?: string) => (
    <div>
      <header data-testid="navigation-header" style={{ position: 'sticky' }}>
        Gateway
      </header>
      <div data-testid="navigation-notices">{notice}</div>
      <section data-navigation-section="">
        <GoblinChatNavigation {...input} />
      </section>
    </div>
  );
  const view = render(shell());
  const aside = screen.getByRole('complementary', { name: 'Chats' });
  const layout = aside.parentElement!.parentElement!;
  return {
    ...view,
    resize,
    geometry,
    observers,
    layout,
    header: screen.getByTestId('navigation-header'),
    notices: screen.getByTestId('navigation-notices'),
    showNotice: (notice?: string) => view.rerender(shell(notice)),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Goblin conversation navigation', () => {
  it('retains navigation state as observed notices appear, resize and scroll away', () => {
    const { geometry, observers, layout, header, notices, showNotice } = stickyNavigation();
    const observer = observers[0]!;
    expect(notices).toBeEmptyDOMElement();
    expect(observer.observe.mock.calls.map(([element]) => element)).toEqual([header, notices]);
    expect(layout.style.getPropertyValue('--goblin-navigation-top')).toBe('60px');
    expect(layout.style.getPropertyValue('--goblin-navigation-start')).toBe('60px');

    const nav = screen.getByRole('navigation', { name: 'Conversations' });
    const selected = within(nav).getByRole('button', { name: /^Second chat/ });
    const list = nav.parentElement!;
    const composer = screen.getByRole('textbox', { name: 'Message' });
    list.scrollTop = 120;
    selected.focus();
    const retained = () => {
      expect(screen.getByRole('navigation', { name: 'Conversations' })).toBe(nav);
      expect(within(nav).getByRole('button', { name: /^Second chat/ })).toBe(selected);
      expect(selected).toHaveAttribute('aria-current', 'page');
      expect(selected).toHaveFocus();
      expect(list.scrollTop).toBe(120);
      expect(screen.getByRole('textbox', { name: 'Message' })).toBe(composer);
      expect(composer).toHaveValue('Kept draft');
    };

    geometry.layoutTop = 116;
    showNotice('Devices notice');
    expect(screen.getByTestId('navigation-notices')).toBe(notices);
    observer.notify();
    expect(layout.style.getPropertyValue('--goblin-navigation-start')).toBe('116px');
    retained();

    geometry.layoutTop = 172;
    showNotice('Devices notice with additional details');
    observer.notify();
    expect(layout.style.getPropertyValue('--goblin-navigation-start')).toBe('172px');
    retained();

    vi.stubGlobal('scrollY', 620);
    geometry.layoutTop = -448;
    fireEvent.scroll(window);
    expect(layout.style.getPropertyValue('--goblin-navigation-start')).toBe('60px');
    retained();

    geometry.headerHeight = 72;
    geometry.layoutTop = -436;
    fireEvent.resize(window);
    expect(layout.style.getPropertyValue('--goblin-navigation-top')).toBe('72px');
    expect(layout.style.getPropertyValue('--goblin-navigation-start')).toBe('72px');
    retained();

    vi.stubGlobal('scrollY', 0);
    geometry.layoutTop = 72;
    showNotice();
    observer.notify();
    expect(notices).toBeEmptyDOMElement();
    expect(layout.style.getPropertyValue('--goblin-navigation-start')).toBe('72px');
    retained();

    const writes = vi.spyOn(layout.style, 'setProperty');
    observer.notify();
    fireEvent.scroll(window);
    fireEvent.resize(window);
    expect(writes).not.toHaveBeenCalled();
  });

  it('cleans up desktop measurements on breakpoint changes and unmount', () => {
    const addListener = vi.spyOn(window, 'addEventListener');
    const removeListener = vi.spyOn(window, 'removeEventListener');
    const { resize, observers, layout, unmount } = stickyNavigation();
    expect(addListener).toHaveBeenCalledWith('scroll', expect.any(Function), { passive: true });
    expect(addListener).toHaveBeenCalledWith('resize', expect.any(Function));
    const measure = vi.spyOn(layout, 'getBoundingClientRect');

    resize(false);
    expect(observers[0]!.disconnect).toHaveBeenCalledOnce();
    measure.mockClear();
    fireEvent.scroll(window);
    fireEvent.resize(window);
    expect(measure).not.toHaveBeenCalled();

    resize(true);
    expect(observers).toHaveLength(2);
    expect(addListener.mock.calls.filter(([event]) => event === 'scroll')).toHaveLength(2);
    expect(addListener.mock.calls.filter(([event]) => event === 'resize')).toHaveLength(2);
    unmount();
    expect(observers[1]!.disconnect).toHaveBeenCalledOnce();
    measure.mockClear();
    fireEvent.scroll(window);
    fireEvent.resize(window);
    expect(measure).not.toHaveBeenCalled();
    for (const [event, listener] of addListener.mock.calls) {
      if (event === 'scroll' || event === 'resize') {
        expect(removeListener).toHaveBeenCalledWith(event, listener);
      }
    }
  });

  it('refreshes desktop bounds on scroll and resize without ResizeObserver', () => {
    const { geometry, observers, layout } = stickyNavigation(false);
    expect(observers).toHaveLength(0);
    geometry.layoutTop = 116;
    fireEvent.resize(window);
    expect(layout.style.getPropertyValue('--goblin-navigation-start')).toBe('116px');
    vi.stubGlobal('scrollY', 620);
    geometry.layoutTop = -504;
    fireEvent.scroll(window);
    expect(layout.style.getPropertyValue('--goblin-navigation-start')).toBe('60px');
  });

  it('renders real titles, selected identity and a persistent desktop collapse/reopen control', async () => {
    viewport(true);
    const input = props();
    render(<GoblinChatNavigation {...input} />);
    const user = userEvent.setup();
    const nav = screen.getByRole('navigation', { name: 'Conversations' });
    const selected = within(nav).getByRole('button', { name: new RegExp(`^${longTitle}`) });
    expect(selected).toHaveAccessibleName(
      `${longTitle} · ${new Date(conversation.createdAt).toLocaleDateString()}`,
    );
    expect(selected).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('heading', { name: longTitle })).toBeVisible();
    await user.click(within(nav).getByRole('button', { name: /^Second chat/ }));
    expect(input.onSelectConversation).toHaveBeenCalledExactlyOnceWith(conversations[1]!.id);
    const toggle = screen.getByRole('button', { name: 'Hide chats' });
    await user.click(toggle);
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
    expect(toggle).toHaveAccessibleName('Show chats');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('Kept draft');
    await user.keyboard('{Enter}');
    expect(screen.getByRole('navigation')).toBeVisible();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await user.click(screen.getByRole('button', { name: 'New chat' }));
    expect(input.onNewChat).toHaveBeenCalledOnce();
  });

  it('opens a narrow drawer by keyboard, traps Tab, closes with Escape and returns focus', async () => {
    viewport(false);
    render(<GoblinChatNavigation {...props()} />);
    const user = userEvent.setup();
    const opener = screen.getByRole('button', { name: 'Open chats' });
    opener.focus();
    await user.keyboard('{Enter}');
    const drawer = screen.getByRole('dialog', { name: 'Chats' });
    expect(drawer).toHaveAttribute('aria-modal', 'true');
    expect(within(drawer).getByRole('heading', { name: 'Chats' })).toHaveFocus();
    expect(opener).toHaveAttribute('aria-expanded', 'true');
    await user.tab({ shift: true });
    expect(within(drawer).getByRole('button', { name: /^Second chat/ })).toHaveFocus();
    await user.tab();
    expect(within(drawer).getByRole('button', { name: 'Close chats' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    expect(opener).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes after selecting by ID or starting a new chat and keeps the composer mounted', async () => {
    viewport(false);
    const input = props();
    const { rerender } = render(<GoblinChatNavigation {...input} />);
    const user = userEvent.setup();
    const composer = screen.getByRole('textbox', { name: 'Message' });
    const opener = screen.getByRole('button', { name: 'Open chats' });
    await user.click(opener);
    await user.click(screen.getByRole('button', { name: /^Second chat/ }));
    expect(input.onSelectConversation).toHaveBeenCalledExactlyOnceWith(conversations[1]!.id);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
    rerender(<GoblinChatNavigation {...input} selectedConversationId={conversations[1]!.id} />);
    expect(screen.getByRole('heading', { name: 'Second chat' })).toBeVisible();
    expect(composer).toBeInTheDocument();
    expect(composer).toHaveValue('Kept draft');
    await user.click(opener);
    expect(screen.getByRole('button', { name: /^Second chat/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await user.click(screen.getByRole('button', { name: 'New chat' }));
    expect(input.onNewChat).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it.each([false, true])(
    'preserves hidden New chat and unavailable actions (desktop=%s)',
    async (desktop) => {
      viewport(desktop);
      const input = props({
        showNewChat: false,
        conversations: [],
        selectedConversationId: undefined,
      });
      const { rerender } = render(<GoblinChatNavigation {...input} />);
      if (!desktop) fireEvent.click(screen.getByRole('button', { name: 'Open chats' }));
      expect(screen.queryByRole('button', { name: 'New chat' })).not.toBeInTheDocument();
      expect(screen.queryByRole('list')).not.toBeInTheDocument();
      rerender(
        <GoblinChatNavigation
          {...input}
          conversations={conversations}
          showNewChat
          newChatDisabled
          selectionDisabled
        />,
      );
      const newChat = screen.getByRole('button', { name: 'New chat' });
      const select = screen.getByRole('button', { name: /^Second chat/ });
      expect(newChat).toBeDisabled();
      expect(select).toBeDisabled();
      fireEvent.click(newChat);
      fireEvent.click(select);
      expect(input.onNewChat).not.toHaveBeenCalled();
      expect(input.onSelectConversation).not.toHaveBeenCalled();
      if (!desktop) {
        expect(screen.getByRole('button', { name: 'Close chats' })).toBeEnabled();
        await userEvent.setup().keyboard('{Escape}');
        expect(screen.getByRole('button', { name: 'Open chats' })).toHaveFocus();
      }
    },
  );

  it('moves focus to a surviving navigation control on breakpoint changes, preserving collapse preference', async () => {
    const resize = viewport(true);
    render(<GoblinChatNavigation {...props()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Hide chats' }));
    resize(false);
    const opener = screen.getByRole('button', { name: 'Open chats' });
    expect(opener).toHaveFocus();
    await user.click(opener);
    expect(screen.getByRole('dialog')).toBeVisible();
    resize(true);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show chats' })).toHaveFocus();
    const composer = screen.getByRole('textbox', { name: 'Message' });
    composer.focus();
    resize(false);
    expect(composer).toHaveFocus();
  });

  it('uses identity when titles are identical and has a truthful title for an unlisted selection', () => {
    viewport(true);
    const input = props({
      conversations: conversations.map((item) => ({ ...item, title: 'Same title' })),
    });
    const { rerender } = render(<GoblinChatNavigation {...input} />);
    const choices = screen.getAllByRole('button', { name: /^Same title/ });
    fireEvent.click(choices[1]!);
    expect(input.onSelectConversation).toHaveBeenCalledWith(conversations[1]!.id);
    expect(choices[0]).toHaveAttribute('aria-current', 'page');
    expect(choices[1]).not.toHaveAttribute('aria-current');
    rerender(<GoblinChatNavigation {...input} conversations={[conversation]} />);
    expect(
      screen.getByRole('button', {
        name: `Conversation · ${new Date(conversation.createdAt).toLocaleDateString()}`,
      }),
    ).toHaveAttribute('aria-current', 'page');
    rerender(<GoblinChatNavigation {...input} selectedConversationId="unlisted" />);
    expect(screen.getByRole('heading', { name: 'Conversation' })).toBeVisible();
  });
});
