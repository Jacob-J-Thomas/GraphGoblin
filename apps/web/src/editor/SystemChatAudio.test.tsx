import {
  LoopDefinitionSchema,
  type LoopDefinitionInput,
  type SystemChatBinding,
} from '@graphgoblin/contracts';
import {
  createSystemChatDefinition,
  enableChatAudio,
  systemChatCapabilities,
  systemChatIssues,
} from '@graphgoblin/domain';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeApi } from '../__fixtures__/fake-api.js';
import { renderWith } from '../__fixtures__/render.js';
import { NoticeAnnouncer, REPORT_NOTICE_MS } from '../components/ui/index.js';
import { SystemChatAudio } from './SystemChatAudio.js';
import { useEditorStore } from './store.js';
import { NodeEditorDialog } from './NodeEditorDialog.js';
import { SystemLoopNotice } from './SystemLoopNotice.js';
const seed = () => createSystemChatDefinition({ name: 'Gateway chat', harness: 'codex' });
const normalizer = {
  id: 'chat-normalize',
  label: 'Normalize',
  kind: 'script' as const,
  config: {
    command: 'normalizer',
    args: [],
    cwd: 'workspace',
    stdin: 'thread' as const,
    stdout: 'last-output' as const,
  },
  ui: { x: 260, y: 160 },
};
function mount(
  definition: LoopDefinitionInput = seed(),
  published: LoopDefinitionInput | undefined = seed(),
) {
  useEditorStore.getState().load('gateway-loop', definition);
  useEditorStore.setState({ systemChat: true });
  const api = new FakeApi();
  function Surface() {
    const current = useEditorStore((state) => state.definition)!;
    return (
      <>
        <SystemChatAudio
          definition={current}
          published={published}
          loopId="gateway-loop"
          version={published ? 3 : undefined}
        />
        <NoticeAnnouncer />
      </>
    );
  }
  return { ...renderWith(<Surface />, '/chat', api), api };
}
/** The shared announcer's live region of one politeness. */
function spoken(politeness: 'polite' | 'assertive'): HTMLElement {
  const region = document.querySelector<HTMLElement>(
    `[data-notice-announcer] [aria-live="${politeness}"]`,
  );
  if (!region) throw new Error('No notice announcer is mounted.');
  return region;
}
/** The one error notice on screen. */
function errorNotice(): HTMLElement {
  expect(document.querySelectorAll('[data-notice="error"]')).toHaveLength(1);
  const error = document.querySelector<HTMLElement>('[data-notice="error"]');
  if (!error) throw new Error('No error notice is shown.');
  return error;
}
/** Let a report's time pass; the test fakes the clock it reads. */
function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}
/** The editor's system loop context for the store's current draft, with the shared announcer. */
function SystemLoopSurface({
  binding,
  published,
}: {
  binding: SystemChatBinding;
  published: LoopDefinitionInput;
}) {
  const current = useEditorStore((state) => state.definition)!;
  return (
    <>
      <SystemLoopNotice
        binding={binding}
        definition={current}
        published={published}
        loopId="gateway-loop"
        version={3}
      />
      <NoticeAnnouncer />
    </>
  );
}
afterEach(() => {
  cleanup();
  useEditorStore.getState().reset();
  vi.useRealTimers();
});
describe('owner voice configuration', () => {
  it('stages a real script, applies once, selects its editor, and removes the full chain through undo', async () => {
    const user = userEvent.setup();
    const definition = seed();
    mount(structuredClone(definition));
    expect(screen.getByText('Voice messages: off.')).toBeVisible();
    expect(screen.getByText('Not in published v3.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Set up voice messages' }));
    const dialog = screen.getByRole('dialog');
    const add = within(dialog).getByRole('button', { name: 'Add voice steps' });
    expect(add).toHaveAttribute('aria-disabled', 'true');
    expect(within(dialog).getByText('Choose Script or Subloop.')).toBeVisible();
    expect(
      within(dialog)
        .getAllByRole('radio')
        .every((radio) => !(radio as HTMLInputElement).checked),
    ).toBe(true);
    await user.click(within(dialog).getByRole('radio', { name: 'Script' }));
    expect(
      within(dialog).getByText('Enter the command that produces the transcript.'),
    ).toBeVisible();
    expect(useEditorStore.getState().definition).toEqual(definition);
    expect(useEditorStore.getState().past).toHaveLength(0);
    await user.type(
      within(dialog).getByRole('textbox', { name: 'Command' }),
      '/usr/local/bin/transcribe',
    );
    expect(add).toHaveAttribute('aria-disabled', 'false');
    await user.click(add);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(useEditorStore.getState()).toMatchObject({
      selectedNodeId: 'chat-normalize',
      nodeDialogOpen: true,
    });
    expect(useEditorStore.getState().past).toHaveLength(1);
    const staged = useEditorStore.getState().definition!;
    expect(staged.nodes.find((node) => node.id === 'chat-normalize')).toMatchObject({
      kind: 'script',
      config: {
        command: '/usr/local/bin/transcribe',
        args: [],
        cwd: 'workspace',
        stdin: 'thread',
        stdout: 'last-output',
      },
    });
    expect(staged.nodes.find((node) => node.id === 'chat-envelope')).toMatchObject({
      kind: 'mutate',
    });
    expect(staged.nodes.find((node) => node.id === 'chat-envelope')).toEqual(
      definition.nodes.find((node) => node.id === 'chat-envelope'),
    );
    expect(
      systemChatCapabilities(LoopDefinitionSchema.parse(useEditorStore.getState().definition))
        .audio,
    ).toBe(true);
    const added = screen.getByRole('group', { name: 'Voice steps added' });
    expect(added).toHaveAttribute('data-notice', 'report');
    expect(added).toHaveTextContent('Undo removes them.');
    expect(within(added).getByRole('button', { name: 'Dismiss notice' })).toBeVisible();
    expect(spoken('polite')).toHaveTextContent('Voice steps added. Undo removes them.');
    act(() => useEditorStore.getState().undo());
    expect(useEditorStore.getState().definition).toEqual(definition);
  });
  it('keeps staged values on helper refusal and never mutates until Add', async () => {
    const user = userEvent.setup();
    const definition = seed();
    definition.edges = [];
    mount(definition);
    await user.click(screen.getByRole('button', { name: 'Set up voice messages' }));
    await user.click(screen.getByRole('radio', { name: 'Script' }));
    await user.type(screen.getByRole('textbox', { name: 'Command' }), 'normalizer');
    await user.click(screen.getByRole('button', { name: 'Add voice steps' }));
    expect(errorNotice()).toHaveTextContent('Couldn’t add voice steps.');
    expect(spoken('assertive')).toHaveTextContent('Couldn’t add voice steps.');
    expect(screen.getByRole('textbox', { name: 'Command' })).toHaveValue('normalizer');
    expect(useEditorStore.getState().definition).toEqual(definition);
    // A refusal that repeats is an error notice of its own, so it is announced again.
    const said = spoken('assertive').firstElementChild;
    await user.click(screen.getByRole('button', { name: 'Add voice steps' }));
    expect(errorNotice()).toHaveTextContent('Couldn’t add voice steps.');
    expect(spoken('assertive').children).toHaveLength(1);
    expect(spoken('assertive').firstElementChild).not.toBe(said);
    // Closing it removes the error only: the staged values, Add and the draft stay as they were.
    await user.click(within(errorNotice()).getByRole('button', { name: 'Dismiss notice' }));
    expect(document.querySelector('[data-notice]')).toBeNull();
    expect(screen.queryByText(/Couldn’t add voice steps|dismissed/i)).toBeNull();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    expect(screen.getByRole('textbox', { name: 'Command' })).toHaveValue('normalizer');
    expect(screen.getByRole('button', { name: 'Add voice steps' })).toHaveAttribute(
      'aria-disabled',
      'false',
    );
    expect(useEditorStore.getState().definition).toEqual(definition);
    expect(useEditorStore.getState().past).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
  });
  it('chooses an ordinary published subloop and preserves its editable input mapping', async () => {
    const user = userEvent.setup();
    const mounted = mount();
    const child = mounted.api.addLoop(seed(), { published: true });
    const system = mounted.api.addLoop(seed(), { published: true });
    const stored = mounted.api.loops.get(system.id)!;
    mounted.api.loops.set(system.id, {
      ...stored,
      loop: {
        ...system,
        system: { kind: 'chat', protocol: 'graphgoblin.chat.v1', audience: { kind: 'gateway' } },
      },
    });
    await user.click(screen.getByRole('button', { name: 'Set up voice messages' }));
    await user.click(screen.getByRole('radio', { name: 'Subloop' }));
    expect(screen.getByText('Choose the loop that produces the transcript.')).toBeVisible();
    const select = await screen.findByRole('combobox', { name: 'Subloop' });
    expect(within(select).getAllByRole('option')).toHaveLength(2);
    await user.selectOptions(select, child.id);
    for (const button of screen.queryAllByRole('button', { name: /^Advanced/ }))
      fireEvent.click(button);
    expect(
      screen.getByText('Result only, to last output (fixed for voice messages).'),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Add voice steps' }));
    expect(
      useEditorStore.getState().definition!.nodes.find((node) => node.id === 'chat-normalize'),
    ).toMatchObject({
      kind: 'subloop',
      config: {
        loopRef: { loopId: child.id },
        input: { trigger: { payload: 'trigger.payload' } },
        output: { mode: 'result-only', resultTo: { lastOutput: true } },
      },
    });
  });
  it('turns off complete voice configuration in one draft edit and leaves custom prompts untouched', async () => {
    const user = userEvent.setup();
    const definition = enableChatAudio(seed(), normalizer);
    const respond = definition.nodes.find((node) => node.id === 'respond')!;
    if (respond.kind !== 'inference') throw new Error('fixture');
    respond.config.prompt.template = 'My custom prompt';
    mount(definition, definition);
    expect(screen.getByText('Configured by loop in published v3.')).toBeVisible();
    expect(
      screen.getByText(/Custom prompts were left unchanged. Check that your workflow reads/),
    ).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Edit normalizer' }));
    expect(useEditorStore.getState().selectedNodeId).toBe('chat-normalize');
    await user.click(screen.getByRole('button', { name: 'Turn off voice messages' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const removed = screen.getByRole('group', { name: 'Voice steps removed' });
    expect(removed).toHaveAttribute('data-notice', 'report');
    expect(removed).toHaveTextContent('Undo restores them.');
    expect(spoken('polite')).toHaveTextContent('Voice steps removed. Undo restores them.');
    expect(screen.getByRole('button', { name: 'Set up voice messages' })).toBeVisible();
    expect(useEditorStore.getState().past).toHaveLength(1);
    expect(
      useEditorStore.getState().definition!.nodes.find((node) => node.id === 'respond'),
    ).toMatchObject({ config: { prompt: { template: 'My custom prompt' } } });
  });
  it('recovers a partial chain through an explicit continuation choice', async () => {
    const user = userEvent.setup();
    const definition = enableChatAudio(seed(), normalizer);
    definition.edges = definition.edges.filter(
      (edge) => !(edge.from.node === 'chat-normalize-check' && edge.from.port === 'valid'),
    );
    mount(definition);
    expect(screen.getByText('Voice setup needs attention.')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Turn off voice messages' }));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Turn off voice messages' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    await user.selectOptions(
      within(dialog).getByRole('combobox', { name: 'Continue with' }),
      'respond',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Turn off voice messages' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
      useEditorStore.getState().definition!.edges.find((edge) => edge.from.node === 'chat-input')
        ?.to.node,
    ).toBe('respond');
  });
  it('does not overwrite a newer draft while configuration is open', async () => {
    const user = userEvent.setup();
    mount(seed(), undefined);
    await user.click(screen.getByRole('button', { name: 'Set up voice messages' }));
    await user.click(screen.getByRole('radio', { name: 'Script' }));
    await user.type(screen.getByRole('textbox', { name: 'Command' }), 'normalizer');
    act(() => useEditorStore.getState().updateMeta({ description: 'newer' }));
    await user.click(screen.getByRole('button', { name: 'Add voice steps' }));
    expect(errorNotice()).toHaveTextContent('The draft changed.');
    expect(spoken('assertive')).toHaveTextContent('The draft changed.');
    expect(useEditorStore.getState().definition!.description).toBe('newer');
  });
  it('keeps protected validation nodes read-only in the ordinary node editor', async () => {
    const definition = enableChatAudio(seed(), normalizer);
    useEditorStore.getState().load('gateway-loop', definition);
    useEditorStore.setState({ systemChat: true });
    const check = definition.nodes.find((node) => node.id === 'chat-normalize-check')!;
    renderWith(
      <NodeEditorDialog
        node={check}
        definition={definition}
        issues={[]}
        loopId="gateway-loop"
        system
      />,
    );
    await waitFor(() =>
      expect(
        screen.getByText('Protected voice check. Turn off voice messages removes it.'),
      ).toBeVisible(),
    );
    expect(screen.getByRole('textbox', { name: 'Node id' })).toHaveAttribute('readonly');
    expect(document.getElementById('node-label')).toHaveAttribute('readonly');
    expect(screen.getByRole('button', { name: 'Delete node' })).toBeDisabled();
  });
  it('retains the protected system trigger picker alongside inference session presentation', async () => {
    const definition = seed();
    useEditorStore.getState().load('gateway-loop', definition);
    useEditorStore.setState({ systemChat: true });
    const trigger = definition.nodes.find((node) => node.id === 'chat-input')!;
    renderWith(
      <NodeEditorDialog
        node={trigger}
        definition={definition}
        issues={[]}
        loopId="gateway-loop"
        system
      />,
    );
    const type = await screen.findByRole('textbox', { name: 'Trigger type' });
    expect(type).toHaveValue('Manual');
    expect(type).toHaveAttribute('readonly');
    expect(screen.queryByRole('combobox', { name: 'Trigger type' })).not.toBeInTheDocument();
    expect(useEditorStore.getState().definition).toEqual(definition);
  });
});

describe('voice setup draft and recovery limits', () => {
  it('holds unfinished normalizer fields until valid and preserves them locally', async () => {
    const user = userEvent.setup();
    mount();
    await user.click(screen.getByRole('button', { name: 'Set up voice messages' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add voice steps' }));
    expect(useEditorStore.getState().past).toHaveLength(0);
    await user.click(screen.getByRole('radio', { name: 'Script' }));
    await user.type(screen.getByRole('textbox', { name: 'Command' }), 'normalizer');
    for (const button of screen.queryAllByRole('button', { name: /^Advanced/ }))
      fireEvent.click(button);
    const timeout = screen.getByRole('spinbutton', { name: 'Timeout seconds' });
    let badInput = true;
    Object.defineProperty(timeout, 'validity', { configurable: true, get: () => ({ badInput }) });
    fireEvent.input(timeout, { target: { value: '' } });
    expect(screen.getByRole('button', { name: 'Add voice steps' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByText('Complete the normalizer configuration.')).toBeVisible();
    badInput = false;
    fireEvent.input(timeout, { target: { value: '30' } });
    expect(screen.getByRole('button', { name: 'Add voice steps' })).toHaveAttribute(
      'aria-disabled',
      'false',
    );
  });
  it('allows cancelling continuation recovery without mutating and refuses a stale continuation choice', async () => {
    const user = userEvent.setup();
    const definition = enableChatAudio(seed(), normalizer);
    definition.edges = definition.edges.filter((edge) => edge.from.port !== 'valid');
    mount(definition);
    await user.click(screen.getByRole('button', { name: 'Turn off voice messages' }));
    const first = screen.getByRole('dialog');
    fireEvent.click(within(first).getByRole('button', { name: 'Turn off voice messages' }));
    expect(useEditorStore.getState().past).toHaveLength(0);
    await user.click(within(first).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Turn off voice messages' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Continue with' }), 'respond');
    act(() => useEditorStore.getState().updateMeta({ description: 'newer' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Turn off voice messages' }),
    );
    expect(errorNotice()).toHaveTextContent('The draft changed.');
  });
  it('reports locked trigger damage honestly instead of claiming a broken setup works', async () => {
    const user = userEvent.setup();
    const definition = enableChatAudio(seed(), normalizer);
    definition.variables['chatResponse'] = { type: 'number' };
    mount(definition);
    await user.click(screen.getByRole('button', { name: 'Turn off voice messages' }));
    const error = errorNotice();
    expect(error).toHaveTextContent('Repair the chat trigger before turning off voice messages.');
    expect(spoken('assertive')).toHaveTextContent(
      'Repair the chat trigger before turning off voice messages.',
    );
    expect(useEditorStore.getState().past).toHaveLength(0);
    // Closing the error removes it only: the voice controls and the draft stay as they were.
    await user.click(within(error).getByRole('button', { name: 'Dismiss notice' }));
    expect(error).not.toBeInTheDocument();
    expect(screen.queryByText(/Repair the chat trigger|dismissed/i)).toBeNull();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(screen.getByRole('button', { name: 'Turn off voice messages' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Edit normalizer' })).toBeVisible();
    expect(useEditorStore.getState().definition).toEqual(definition);
    expect(useEditorStore.getState().past).toHaveLength(0);
  });
});

describe('voice notices and the system loop context (#626)', () => {
  it('clears a voice change report after about six seconds and keeps the voice controls', () => {
    const definition = enableChatAudio(seed(), normalizer);
    mount(definition, definition);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    fireEvent.click(screen.getByRole('button', { name: 'Turn off voice messages' }));
    const removed = screen.getByRole('group', { name: 'Voice steps removed' });
    expect(removed).toHaveAttribute('data-notice', 'report');
    advance(REPORT_NOTICE_MS - 1);
    expect(removed).toBeInTheDocument();
    advance(1);
    expect(removed).not.toBeInTheDocument();
    expect(screen.queryByText(/Voice steps removed|dismissed/i)).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(screen.getByText('Voice messages: off.')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Set up voice messages' })).toBeVisible();
    expect(screen.getByText('Configured by loop in published v3.')).toBeVisible();
    expect(useEditorStore.getState().past).toHaveLength(1);
  });
  it('keeps the context, link and voice controls after the publish warning closes, and never times it away', () => {
    const binding: SystemChatBinding = {
      kind: 'chat',
      protocol: 'graphgoblin.chat.v1',
      audience: { kind: 'gateway' },
    };
    const sound = enableChatAudio(seed(), normalizer);
    const damaged = enableChatAudio(seed(), normalizer);
    damaged.variables['chatResponse'] = { type: 'number' };
    // The fixture's precondition: only the damaged draft has chat contract issues.
    expect(systemChatIssues(LoopDefinitionSchema.parse(sound))).toHaveLength(0);
    expect(systemChatIssues(LoopDefinitionSchema.parse(damaged))).not.toHaveLength(0);
    useEditorStore.getState().load('gateway-loop', damaged);
    useEditorStore.setState({ systemChat: true });
    const published = seed();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    renderWith(
      <SystemLoopSurface binding={binding} published={published} />,
      '/loops/gateway-loop/edit',
      new FakeApi(),
    );
    const context = screen.getByText(/^System chat loop for Chat on this gateway\./);
    expect(context.closest('[data-notice]')).toBeNull();
    const warning = screen.getByRole('group', { name: 'Fix these to publish' });
    expect(warning).toHaveAttribute('data-notice', 'warning');
    expect(within(warning).getByText('Chat keeps using published v3.')).toBeVisible();
    expect(spoken('polite')).toHaveTextContent(
      'Fix these to publish. Chat keeps using published v3.',
    );
    // Only the warning has a ×: the context, the link and the voice controls never close.
    expect(screen.getAllByRole('button', { name: 'Dismiss notice' })).toHaveLength(1);
    advance(10 * REPORT_NOTICE_MS);
    expect(warning).toBeInTheDocument();

    // Closing it removes the warning only, and focus moves on to the voice controls.
    const close = within(warning).getByRole('button', { name: 'Dismiss notice' });
    close.focus();
    fireEvent.click(close);
    expect(warning).not.toBeInTheDocument();
    expect(screen.queryByText(/Fix these to publish|keeps using|dismissed/i)).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(screen.getByRole('button', { name: 'Turn off voice messages' })).toHaveFocus();
    expect(context).toBeVisible();
    expect(context).toHaveTextContent('Published v3 answers until you publish again.');
    expect(screen.getByRole('link', { name: 'Open Chat' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Edit normalizer' })).toBeVisible();
    expect(screen.getByText('Not in published v3.')).toBeVisible();
    expect(useEditorStore.getState().definition).toEqual(damaged);

    // Fixed, the warning goes; issues that come back bring a new warning, announced again.
    act(() => {
      useEditorStore.getState().load('gateway-loop', sound);
    });
    expect(document.querySelector('[data-notice]')).toBeNull();
    act(() => {
      useEditorStore.getState().load('gateway-loop', damaged);
    });
    expect(screen.getByRole('group', { name: 'Fix these to publish' })).toBeVisible();
    expect(spoken('polite')).toHaveTextContent(
      'Fix these to publish. Chat keeps using published v3.',
    );
  });
});
