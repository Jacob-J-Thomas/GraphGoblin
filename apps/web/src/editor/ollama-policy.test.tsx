import { InferenceConfigSchema, LoopDefinitionSchema } from '@graphgoblin/contracts';
import { minimalLoop } from '@graphgoblin/contracts/testing';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { FakeApi } from '../__fixtures__/fake-api.js';
import { renderWith } from '../__fixtures__/render.js';
import { renderNodeEditor } from '../__fixtures__/node-editor.js';
import { openAdvanced } from '../__fixtures__/advanced.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { SchemaForm } from '../forms/SchemaForm.js';
import { NODE_FIELD_CONTROLS } from './field-controls.js';
import { INFERENCE_FIELD_OVERRIDES } from './HarnessField.js';
import { ollamaPolicyProblems, withOllamaLimits } from './ollama-policy.js';
import { useEditorStore } from './store.js';
import { UNSET } from '../forms/unset.js';

const incompatible = {
  harness: 'ollama',
  model: 'kept-model',
  effort: 'high',
  prompt: { template: 'Keep this prompt.' },
  session: { policy: 'resume-own', resetAfterVisits: 5 },
  harnessOptions: {
    sandbox: 'workspace-write',
    approval: 'on-request',
    networkAccess: true,
    webSearch: true,
    configOverrides: { region: 'kept' },
  },
  tools: { mcpServers: ['files'] },
  contextFiles: [{ path: 'context.txt', template: 'Keep in undo.' }],
  output: {
    toMessages: 'final',
    transforms: [],
    schema: { jsonSchema: { type: 'object' }, repair: { enabled: true, maxAttempts: 2 } },
  },
};

function form(value: Record<string, unknown>) {
  const api = new FakeApi();
  const change = vi.fn();
  const { queryClient } = renderWith(
    <SchemaForm
      schema={InferenceConfigSchema}
      value={value}
      label="Inference"
      controls={NODE_FIELD_CONTROLS}
      fieldOverrides={INFERENCE_FIELD_OVERRIDES}
      onChange={change}
    />,
    '/',
    api,
  );
  return { change, user: userEvent.setup(), api, queryClient };
}

const CORRECTED = 'Changed 9 settings for Ollama. Undo restores them.';

/** The shared report presenting the correction result, while it is shown. */
function correctionReport(): HTMLElement | null {
  for (const text of screen.queryAllByText(CORRECTED)) {
    const notice = text.closest<HTMLElement>('[data-notice="report"]');
    if (notice) return notice;
  }
  return null;
}

function getCorrectionReport(): HTMLElement {
  const notice = correctionReport();
  if (!notice) throw new Error('The correction report is not shown.');
  return notice;
}

/** Words published into the one shared announcer's channels: not proof of native AT speech. */
function announcements(): HTMLParagraphElement[] {
  return Array.from(document.querySelectorAll<HTMLParagraphElement>('[data-notice-channel] > p'));
}

function announced(): HTMLParagraphElement[] {
  return announcements().filter((node) => node.textContent === CORRECTED);
}

describe('Ollama inference capability presentation', () => {
  it('keeps invalid authored controls visible and fixes all policy settings in one edit', async () => {
    const { change, user } = form(incompatible);
    openAdvanced();
    expect(screen.getByText('9 settings here don’t work with Ollama.')).toBeInTheDocument();
    expect(
      screen.getByText('Ollama can’t resume a session. Choose Fresh, or switch harness.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Turn off same-session repair for Ollama.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit as JSON: Tools' })).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /^Context/ }));
    expect(
      screen.getByText('Ollama can’t use context files. Remove it, or switch harness.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /^Settings/ }));
    change.mockClear();
    await user.click(screen.getByRole('button', { name: 'Use Ollama limits' }));
    expect(change).toHaveBeenCalledTimes(1);
    const [values, edit] = change.mock.calls[0]!;
    expect(values).toMatchObject({
      model: 'kept-model',
      effort: 'high',
      prompt: incompatible.prompt,
      session: { policy: 'fresh' },
      harnessOptions: { sandbox: 'read-only', approval: 'never' },
      output: { schema: { repair: { enabled: false, maxAttempts: 2 } } },
    });
    expect(values).not.toHaveProperty('contextFiles');
    expect(values).not.toHaveProperty('tools');
    expect(edit).toMatchObject({ path: 'harness', kind: 'commit' });
    expect(
      screen.getByText('Changed 9 settings for Ollama. Undo restores them.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Use Ollama limits' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit as JSON: Tools' })).not.toBeInTheDocument();
    expect(screen.getByText('Session: fresh (required for Ollama)')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Ollama doesn’t repair invalid structured output in the same session; an invalid result fails this step.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Ollama' })).toHaveFocus();
  });

  it('suppresses unsupported valid controls and keeps Context mutations available', async () => {
    const { change, user } = form(withOllamaLimits(incompatible));
    openAdvanced();
    expect(screen.queryByLabelText('Network access')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit as JSON: Tools' })).not.toBeInTheDocument();
    expect(screen.getByText(/Ollama starts every run fresh/)).toBeInTheDocument();
    await user.click(screen.getByRole('tab', { name: /^Context/ }));
    expect(screen.getByRole('button', { name: 'Edit as JSON: Input' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit as JSON: Files' })).not.toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
  });

  it('switches to Ollama without choosing a discovered or configured model', async () => {
    const { change, user } = form({ ...incompatible, harness: 'codex' });
    await user.click(screen.getByRole('radio', { name: 'Ollama' }));
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Ollama' })).toBeChecked());
    expect(change.mock.calls.at(-1)?.[0]).toMatchObject({
      harness: 'ollama',
      model: 'kept-model',
      effort: 'high',
    });
    expect(screen.getByRole('button', { name: 'Use Ollama limits' })).toBeInTheDocument();
  });

  it('leaves other providers’ structured and JSON controls available', () => {
    form({ ...incompatible, harness: 'codex' });
    openAdvanced();
    expect(screen.getByRole('button', { name: 'Edit as JSON: Tools' })).toBeInTheDocument();
    expect(screen.getByText('Config overrides')).toBeInTheDocument();
    expect(screen.queryByText(/Ollama starts every run fresh/)).not.toBeInTheDocument();
  });

  it('restores all policy settings with one native undo while retaining the selected provider', async () => {
    const api = new FakeApi();
    const base = minimalLoop();
    const definition = LoopDefinitionSchema.parse({
      ...base,
      nodes: [
        base.nodes[0],
        {
          id: 'infer',
          kind: 'inference',
          label: 'Infer',
          config: { ...incompatible, harness: 'codex' },
        },
        base.nodes[1],
      ],
      edges: [
        { id: 'a', from: { node: 'start', port: 'out' }, to: { node: 'infer' } },
        { id: 'b', from: { node: 'infer', port: 'out' }, to: { node: 'done' } },
      ],
    });
    const loop = api.addLoop(definition);
    renderNodeEditor(loop.id, definition, 'infer', api);
    fireEvent.click(screen.getByRole('radio', { name: 'Ollama' }));
    await screen.findByRole('button', { name: 'Use Ollama limits' });
    const before = useEditorStore.getState().definition?.nodes.find((node) => node.id === 'infer');
    const dialog = within(screen.getByRole('dialog'));
    fireEvent.click(dialog.getByRole('tab', { name: /^Context/ }));
    expect(dialog.getByRole('combobox', { name: 'Conversation' })).toHaveDisplayValue(
      "Resume this node's conversation",
    );
    expect(useEditorStore.getState().definition?.nodes.find((node) => node.id === 'infer')).toEqual(
      before,
    );
    fireEvent.click(dialog.getByRole('tab', { name: /^Settings/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Use Ollama limits' }));
    expect(
      useEditorStore.getState().definition?.nodes.find((node) => node.id === 'infer'),
    ).not.toEqual(before);
    fireEvent.click(dialog.getByRole('tab', { name: /^Context/ }));
    expect(dialog.queryByRole('combobox', { name: 'Conversation' })).not.toBeInTheDocument();
    expect(dialog.getByText('Session: fresh (required for Ollama)')).toBeVisible();
    act(() => useEditorStore.getState().undo());
    expect(useEditorStore.getState().definition?.nodes.find((node) => node.id === 'infer')).toEqual(
      before,
    );
    fireEvent.click(dialog.getByRole('tab', { name: /^Context/ }));
    expect(dialog.getByRole('combobox', { name: 'Conversation' })).toHaveDisplayValue(
      "Resume this node's conversation",
    );
  });
});

describe('Ollama policy correction', () => {
  it('handles absent, empty and irrelevant values without changing model or effort', () => {
    expect(ollamaPolicyProblems({})).toEqual(['harnessOptions.sandbox']);
    expect(
      ollamaPolicyProblems({ session: UNSET, harnessOptions: { sandbox: 'read-only' } }),
    ).toEqual([]);
    expect(
      ollamaPolicyProblems({
        session: null,
        harnessOptions: [],
        tools: { wrong: false },
        contextFiles: false,
        output: { schema: null },
      }),
    ).toEqual(['session', 'harnessOptions.sandbox']);
    expect(
      ollamaPolicyProblems({
        session: { policy: 'fresh' },
        harnessOptions: {
          sandbox: 'read-only',
          approval: 'never',
          configOverrides: {},
          webSearch: false,
          networkAccess: false,
        },
        tools: { mcpServers: [], configured: UNSET },
        instructions: UNSET,
        contextFiles: [],
        output: { schema: { jsonSchema: {}, repair: { enabled: false } } },
      }),
    ).toEqual([]);
    expect(
      ollamaPolicyProblems({
        harnessOptions: { sandbox: 'read-only' },
        output: { schema: { jsonSchema: {} } },
      }),
    ).toEqual(['output.schema.repair']);
    expect(
      ollamaPolicyProblems({
        harnessOptions: { sandbox: 'read-only' },
        tools: { configured: 'isolated' },
        instructions: { template: 'Be brief.' },
      }),
    ).toEqual(['tools', 'instructions']);
    expect(
      withOllamaLimits({
        tools: { configured: 'inherit' },
        instructions: { template: 'Be brief.' },
      }),
    ).not.toHaveProperty('instructions');
    expect(
      withOllamaLimits({ model: 'exact:model', effort: 'none', prompt: { template: 'Keep' } }),
    ).toEqual({
      model: 'exact:model',
      effort: 'none',
      prompt: { template: 'Keep' },
      session: { policy: 'fresh' },
      harnessOptions: { sandbox: 'read-only', approval: 'never' },
    });
    expect(ollamaPolicyProblems(withOllamaLimits(incompatible))).toEqual([]);
    expect(incompatible.contextFiles).toHaveLength(1);
  });
});

describe('Ollama limits result report', () => {
  function inferenceLoop(api: FakeApi) {
    const base = minimalLoop();
    const definition = LoopDefinitionSchema.parse({
      ...base,
      nodes: [
        base.nodes[0],
        {
          id: 'infer',
          kind: 'inference',
          label: 'Infer',
          config: { ...incompatible, harness: 'codex' },
        },
        base.nodes[1],
      ],
      edges: [
        { id: 'a', from: { node: 'start', port: 'out' }, to: { node: 'infer' } },
        { id: 'b', from: { node: 'infer', port: 'out' }, to: { node: 'done' } },
      ],
    });
    return { definition, loop: api.addLoop(definition) };
  }

  it('reports one explicit correction through the shared announcer; its × only removes it', async () => {
    render(<NoticeAnnouncer />);
    const { change, user, api, queryClient } = form(incompatible);
    change.mockClear();
    await user.click(screen.getByRole('button', { name: 'Use Ollama limits' }));
    expect(change).toHaveBeenCalledTimes(1);
    const notice = getCorrectionReport();
    expect(within(notice).getByText(CORRECTED)).toBeVisible();
    const close = within(notice).getByRole('button', { name: 'Dismiss notice' });
    // DOM order only (jsdom has no layout): the × is the shared notice's last, right-hand cell.
    expect(notice.lastElementChild?.contains(close)).toBe(true);
    expect(screen.getByRole('radio', { name: 'Ollama' })).toHaveFocus();
    await waitFor(() => expect(announced()).toHaveLength(1));
    expect(announced()[0]?.closest('[data-notice-channel]')).toHaveAttribute(
      'data-notice-channel',
      'polite',
    );
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    const others = announcements().filter((node) => node.textContent !== CORRECTED);
    const requests = api.calls.length;
    change.mockClear();
    await user.click(close);
    expect(correctionReport()).toBeNull();
    expect(announcements()).toEqual(others);
    expect(screen.queryByText(/dismissed/i)).not.toBeInTheDocument();
    expect(change).not.toHaveBeenCalled();
    expect(api.calls).toHaveLength(requests);
    expect(screen.getByTestId('location').textContent).toBe('/');
    expect(screen.getByRole('radio', { name: 'Ollama' })).toBeChecked();
    expect(screen.queryByRole('button', { name: 'Use Ollama limits' })).not.toBeInTheDocument();
  });

  it('clears the report after six unheld seconds, pausing for hover and focus, changing nothing', () => {
    vi.useFakeTimers();
    try {
      const advance = (ms: number) => {
        act(() => {
          vi.advanceTimersByTime(ms);
        });
      };
      render(<NoticeAnnouncer />);
      const { change, api } = form(incompatible);
      fireEvent.click(screen.getByRole('button', { name: 'Use Ollama limits' }));
      expect(change).toHaveBeenCalledTimes(1);
      change.mockClear();
      const radio = screen.getByRole('radio', { name: 'Ollama' });
      expect(radio).toHaveFocus();
      const notice = getCorrectionReport();
      advance(3_000);
      expect(correctionReport()).toBe(notice);
      fireEvent.mouseEnter(notice);
      advance(60_000);
      expect(correctionReport()).toBe(notice);
      fireEvent.mouseLeave(notice);
      advance(2_000);
      expect(correctionReport()).toBe(notice);
      act(() => within(notice).getByRole('button', { name: 'Dismiss notice' }).focus());
      advance(60_000);
      expect(correctionReport()).toBe(notice);
      act(() => radio.focus());
      advance(999);
      expect(correctionReport()).toBe(notice);
      advance(1);
      expect(correctionReport()).toBeNull();
      expect(announced()).toEqual([]);
      expect(screen.queryByText(/dismissed/i)).not.toBeInTheDocument();
      expect(change).not.toHaveBeenCalled();
      expect(api.calls.filter((call) => call.method !== 'GET')).toEqual([]);
      expect(screen.getByTestId('location').textContent).toBe('/');
      expect(radio).toHaveFocus();
      expect(radio).toBeChecked();
      expect(screen.queryByRole('button', { name: 'Use Ollama limits' })).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the same report and its one announcement while another field edit rerenders it', async () => {
    render(<NoticeAnnouncer />);
    const { change, user } = form(incompatible);
    openAdvanced();
    await waitFor(() =>
      expect(screen.getByLabelText('Model', { exact: true })).not.toHaveAttribute('aria-readonly'),
    );
    await user.click(screen.getByRole('button', { name: 'Use Ollama limits' }));
    await waitFor(() => expect(announced()).toHaveLength(1));
    const [first] = announced();
    const notice = getCorrectionReport();
    change.mockClear();
    await user.selectOptions(screen.getByLabelText('Model', { exact: true }), '');
    expect(change).toHaveBeenCalled();
    expect(change.mock.calls.at(-1)?.[0]).not.toHaveProperty('model');
    expect(getCorrectionReport()).toBe(notice);
    expect(announced()).toHaveLength(1);
    expect(announced()[0]).toBe(first);
  });

  it('announces a repeated correction after native Undo as a new event, and Undo outlives ×', async () => {
    const api = new FakeApi();
    const { definition, loop } = inferenceLoop(api);
    render(<NoticeAnnouncer />);
    renderNodeEditor(loop.id, definition, 'infer', api);
    const dialog = within(screen.getByRole('dialog'));
    const node = () =>
      useEditorStore.getState().definition?.nodes.find((entry) => entry.id === 'infer');
    fireEvent.click(dialog.getByRole('radio', { name: 'Ollama' }));
    await dialog.findByRole('button', { name: 'Use Ollama limits' });
    const before = node();
    fireEvent.click(dialog.getByRole('button', { name: 'Use Ollama limits' }));
    await waitFor(() => expect(announced()).toHaveLength(1));
    const [first] = announced();
    expect(getCorrectionReport()).toBeVisible();
    act(() => useEditorStore.getState().undo());
    expect(node()).toEqual(before);
    expect(correctionReport()).toBeNull();
    expect(announced()).toEqual([]);
    fireEvent.click(dialog.getByRole('button', { name: 'Use Ollama limits' }));
    const corrected = node();
    expect(corrected).not.toEqual(before);
    await waitFor(() => expect(announced()).toHaveLength(1));
    expect(announced()[0]).not.toBe(first);
    const writes = api.calls.filter((call) => call.method !== 'GET').length;
    fireEvent.click(within(getCorrectionReport()).getByRole('button', { name: 'Dismiss notice' }));
    expect(correctionReport()).toBeNull();
    expect(announced()).toEqual([]);
    expect(node()).toEqual(corrected);
    expect(api.calls.filter((call) => call.method !== 'GET')).toHaveLength(writes);
    act(() => useEditorStore.getState().undo());
    expect(node()).toEqual(before);
  });
});
