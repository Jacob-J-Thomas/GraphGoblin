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

afterEach(() => vi.unstubAllGlobals());

describe('Goblin conversation navigation', () => {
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
