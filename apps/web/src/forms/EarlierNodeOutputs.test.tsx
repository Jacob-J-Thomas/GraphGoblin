import type { LoopDefinitionInput, NodeInput } from '@graphgoblin/contracts';
import { evaluateExpression, renderTemplate } from '@graphgoblin/domain';
import { act, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeApi } from '../__fixtures__/fake-api.js';
import { getCode } from '../__fixtures__/codemirror.js';
import { renderApp } from '../__fixtures__/render.js';
import { NoticeAnnouncer } from '../components/ui/index.js';
import { useEditorStore } from '../editor/store.js';
import { CodeField } from './CodeField.js';
import {
  earlierNodes,
  EarlierNodeOutputs,
  NodeOutputsContext,
  outputNote,
  outputReference,
  usesRunThread,
} from './EarlierNodeOutputs.js';
import type { PreviewKind } from './preview.js';

const script = (
  id: string,
  config: Extract<NodeInput, { kind: 'script' }>['config'] = { command: 'node' },
): NodeInput => ({ id, label: `Script ${id}`, kind: 'script', config });
const current = script('current');

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function spoken(politeness: 'polite' | 'assertive'): HTMLElement {
  const channel = document.querySelector<HTMLElement>(`[data-notice-channel="${politeness}"]`);
  if (!channel) throw new Error('The shared notice announcer is not mounted.');
  return channel;
}

function advance(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

/** RTL's default async wrapper waits on a timer that only its Jest bridge advances. */
function timedUser() {
  const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
  const interact = async (action: () => Promise<void>) => {
    const config = getConfig();
    configure({
      ...config,
      asyncWrapper: async (callback: () => Promise<unknown>) => {
        let result: unknown;
        await act(async () => {
          result = await callback();
        });
        return result;
      },
    });
    try {
      await action();
    } finally {
      configure(config);
    }
  };
  return {
    click: (target: Element) => interact(() => user.click(target)),
    keyboard: (input: string) => interact(() => user.keyboard(input)),
  };
}

function graph(
  pairs: [string, string][],
  nodes: NodeInput[] = [script('a'), script('b'), script('c'), current],
): LoopDefinitionInput {
  return {
    schemaVersion: 4,
    name: 'references',
    nodes,
    edges: pairs.map(([from, to], i) => ({
      id: `e${i}`,
      from: { node: from, port: 'out' },
      to: { node: to },
    })),
  };
}
const ids = (definition: LoopDefinitionInput) =>
  earlierNodes(definition, 'current').map((node) => node.id);

describe('earlier paths', () => {
  it('orders a branch and merge by shortest distance, then id; excludes disconnected successors', () => {
    expect(
      ids(
        graph(
          [
            ['a', 'b'],
            ['a', 'c'],
            ['c', 'current'],
            ['b', 'current'],
            ['current', 'later'],
          ],
          [script('later'), current, script('c'), script('b'), script('a'), script('unrelated')],
        ),
      ),
    ).toEqual(['b', 'c', 'a']);
  });
  it('includes this node only on a nonempty cycle', () => {
    expect(
      ids(
        graph([
          ['a', 'current'],
          ['current', 'b'],
          ['b', 'current'],
        ]),
      ),
    ).toEqual(['a', 'b', 'current']);
    expect(ids(graph([['current', 'current']]))).toEqual(['current']);
  });
  it('terminates on an earlier cycle without including the current node', () => {
    expect(
      ids(
        graph([
          ['a', 'b'],
          ['b', 'a'],
          ['b', 'current'],
        ]),
      ),
    ).toEqual(['b', 'a']);
    expect(ids(graph([]))).toEqual([]);
  });
});

describe('references use the real run engines', () => {
  it.each(['producer', 'with_underscore', 'old-id', 'a-b-c', 'true', 'false', 'null', 'and'])(
    'renders %s in Liquid and JSONata',
    async (id) => {
      const view = { outputs: { [id]: { value: 42 } } };
      const template = outputReference(id, 'template');
      const expression = outputReference(id, 'expression');
      expect(await renderTemplate(template, view)).toBe('42');
      expect(await evaluateExpression(expression, view)).toBe(42);
      expect(template).toBe(
        id.includes('-') ? `{{ outputs["${id}"].value }}` : `{{ outputs.${id}.value }}`,
      );
      expect(expression).toBe(
        id.includes('-') || ['true', 'false', 'null'].includes(id)
          ? `outputs."${id}".value`
          : `outputs.${id}.value`,
      );
    },
  );
});

describe('handler-derived notes', () => {
  it.each<[NodeInput, string | undefined]>([
    [
      { id: 't', label: 'Trigger', kind: 'trigger', config: { type: 'manual' } },
      'The trigger payload.',
    ],
    [
      { id: 'i', label: 'Inference', kind: 'inference', config: { prompt: { template: 'hello' } } },
      'With an output schema, the structured result; otherwise the final reply text, parsed as JSON when possible. Output transforms may change it.',
    ],
    [
      script('s'),
      'Standard output itself, parsed as JSON when possible; otherwise text (no stdout wrapper).',
    ],
    [
      script('s', { command: 'node', stdout: 'last-output' }),
      'Standard output itself, parsed as JSON when possible; otherwise text (no stdout wrapper).',
    ],
    [script('s', { command: 'node', stdout: 'patch' }), undefined],
    [script('s', { command: 'node', stdout: 'ignore' }), undefined],
    [
      {
        id: 'd',
        label: 'Decision',
        kind: 'decision',
        config: {
          kind: 'expression',
          jsonata: '"yes"',
          routes: [
            { id: 'yes', label: 'Yes' },
            { id: 'no', label: 'No' },
          ],
        },
      },
      'Decision evidence: observation, provenance and portId, plus gate details for a repeat gate.',
    ],
    [{ id: 'm', label: 'Mutate', kind: 'mutate', config: { operations: [] } }, undefined],
    [
      {
        id: 's',
        label: 'Subloop',
        kind: 'subloop',
        config: { loopRef: { loopId: '01K00000000000000000000000' } },
      },
      'Child summary: status, outcome, result and childRunId.',
    ],
    [
      {
        id: 's',
        label: 'Subloop',
        kind: 'subloop',
        config: {
          loopRef: { loopId: '01K00000000000000000000000' },
          output: { mode: 'merge', resultTo: { lastOutput: true } },
        },
      },
      'Child summary: status, outcome, result and childRunId.',
    ],
    [
      {
        id: 's',
        label: 'Subloop',
        kind: 'subloop',
        config: {
          loopRef: { loopId: '01K00000000000000000000000' },
          output: { resultTo: { lastOutput: false } },
        },
      },
      undefined,
    ],
    [
      {
        id: 's',
        label: 'Subloop',
        kind: 'subloop',
        config: {
          loopRef: { loopId: '01K00000000000000000000000' },
          output: { mode: 'custom', custom: { patch: '[]' } },
        },
      },
      undefined,
    ],
    [
      { id: 'w', label: 'Wait', kind: 'wait', config: { mode: 'duration', seconds: 1 } },
      'Input or signal payload; timer wake {wokeAt, reason}; continuing timeout {timedOut: true}.',
    ],
    [
      {
        id: 'h',
        label: 'Heartbeat',
        kind: 'heartbeat',
        config: { intervalSeconds: 5, maxBeats: 1 },
      },
      'Completion summary: beat, probe and satisfied: true or exhausted: true.',
    ],
    [{ id: 'e', label: 'Exit', kind: 'exit', config: {} }, undefined],
  ])('$0.kind: output note respects configuration', (node, note) => {
    expect(outputNote(node)).toBe(note);
  });
});

const nodeOfKind = (kind: NodeInput['kind']): NodeInput =>
  ({ ...current, kind, config: {} }) as NodeInput;
const scopeCases: [NodeInput['kind'], string, PreviewKind, boolean][] = [
  ['script', 'args.0', 'template', true],
  ['inference', 'prompt.template', 'template', true],
  ['inference', 'contextFiles.0.template', 'template', true],
  ['inference', 'input.0.value.jsonata', 'expression', true],
  ['inference', 'output.schema.repair.prompt', 'template', true],
  ['inference', 'input.0.where', 'expression', false],
  ['inference', 'output.transforms.0.where', 'expression', false],
  ['decision', 'jsonata', 'expression', true],
  ['decision', 'instructions', 'template', true],
  ['decision', 'question', 'template', true],
  ['decision', 'context.messages.where', 'expression', false],
  ['mutate', 'operations.0.value.template', 'template', true],
  ['mutate', 'operations.0.where', 'expression', false],
  ['wait', 'prompt', 'template', true],
  ['wait', 'timestamp', 'template', true],
  ['wait', 'filter', 'expression', false],
  ['heartbeat', 'until', 'expression', false],
  ['heartbeat', 'deadline', 'template', true],
  ['heartbeat', 'probe.url', 'template', true],
  ['heartbeat', 'probe.headers.where', 'template', true],
  ['subloop', 'input.vars.where', 'expression', true],
  ['subloop', 'input.trigger.payload', 'expression', true],
  ['subloop', 'input.inject.0.content', 'template', true],
  ['subloop', 'input.messages.where', 'expression', false],
  ['subloop', 'input.artifacts.where', 'expression', false],
  ['subloop', 'output.vars.map.answer', 'expression', false],
  ['subloop', 'output.custom.patch', 'expression', false],
  ['subloop', 'output.messages.where', 'expression', false],
  ['exit', 'returns', 'expression', true],
  ['trigger', 'dedupeKey', 'expression', false],
  ['trigger', 'probe.url', 'template', false],
  ['trigger', 'fireWhen', 'expression', false],
  ['trigger', 'items.select', 'expression', false],
  ['trigger', 'items.dedupeKey', 'expression', false],
];

function field(
  node = current,
  path: string | undefined = 'args.0',
  kind: PreviewKind = 'template',
  definition = graph([['a', 'current']]),
) {
  return (
    <NodeOutputsContext value={{ node, definition }}>
      <CodeField
        id="field"
        label="Source"
        kind={kind}
        path={path}
        value=""
        optional
        onChange={vi.fn()}
      />
    </NodeOutputsContext>
  );
}

describe('field rendering and clipboard', () => {
  it.each(scopeCases)('%s %s (%s) shows list: %s', (kind, path, syntax, visible) => {
    const node = nodeOfKind(kind);
    expect(usesRunThread(node, path, syntax)).toBe(visible);
    render(field(node, path, syntax));
    expect(screen.queryByRole('button', { name: 'Earlier node outputs (1)' }) !== null).toBe(
      visible,
    );
  });
  it('renders nothing without a node context or a field path, or without earlier outputs', () => {
    const view = render(
      <CodeField id="settings" label="Settings" kind="template" value="" onChange={vi.fn()} />,
    );
    expect(screen.queryByText(/Earlier node outputs/)).not.toBeInTheDocument();
    // Direct CodeFields without the form's path cannot opt into run-thread help.
    view.rerender(
      <NodeOutputsContext value={{ node: current, definition: graph([['a', 'current']]) }}>
        <CodeField id="direct" label="Direct" kind="template" value="" onChange={vi.fn()} />
      </NodeOutputsContext>,
    );
    expect(screen.queryByText(/Earlier node outputs/)).not.toBeInTheDocument();
    view.rerender(field(current, 'args.0', 'template', graph([])));
    expect(screen.queryByText(/Earlier node outputs/)).not.toBeInTheDocument();
    view.rerender(
      field(
        current,
        'args.0',
        'template',
        graph(
          [['a', 'current']],
          [{ id: 'a', kind: 'mutate', label: 'Mutate', config: { operations: [] } }, current],
        ),
      ),
    );
    expect(screen.queryByText(/Earlier node outputs/)).not.toBeInTheDocument();
  });
  it.each(['template', 'expression'] as const)(
    'starts collapsed, supports keyboard expansion and copies exact %s reference',
    async (kind) => {
      const user = userEvent.setup();
      render(<NoticeAnnouncer />);
      render(
        field(
          current,
          'args.0',
          kind,
          graph(
            [
              ['old-id', 'current'],
              ['current', 'current'],
            ],
            [script('old-id'), current],
          ),
        ),
      );
      const toggle = screen.getByRole('button', { name: 'Earlier node outputs (2)' });
      expect(toggle).toHaveAttribute('aria-expanded', 'false');
      expect(screen.queryByRole('button', { name: /Copy reference/ })).not.toBeInTheDocument();
      toggle.focus();
      await user.keyboard('{Enter}');
      expect(toggle).toHaveAttribute('aria-expanded', 'true');
      expect(screen.getByText(/previous visit$/)).toBeVisible();
      await user.click(
        screen.getByRole('button', { name: 'Copy reference for Script old-id (old-id)' }),
      );
      expect(await navigator.clipboard.readText()).toBe(outputReference('old-id', kind));
      const notice = screen.getByRole('group', { name: 'Reference copy result' });
      expect(notice).toHaveTextContent(`Copied ${outputReference('old-id', kind)}`);
      expect(notice).toHaveAttribute('data-notice', 'report');
      expect(notice).not.toHaveAttribute('aria-live');
      expect(spoken('polite')).toHaveAttribute('aria-live', 'polite');
      expect(spoken('polite').textContent).toBe(`Copied ${outputReference('old-id', kind)}`);
      expect(spoken('polite').children).toHaveLength(1);
      expect(spoken('assertive')).toBeEmptyDOMElement();
      expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
      const first = spoken('polite').firstElementChild;
      // A second row re-announces with its own reference.
      await user.click(screen.getByRole('button', { name: /^Copy reference for .*\(current\)$/ }));
      expect(await navigator.clipboard.readText()).toBe(outputReference('current', kind));
      expect(screen.getByRole('group', { name: 'Reference copy result' })).toHaveTextContent(
        `Copied ${outputReference('current', kind)}`,
      );
      expect(spoken('polite').textContent).toBe(`Copied ${outputReference('current', kind)}`);
      expect(spoken('polite').firstElementChild).not.toBe(first);
      expect(spoken('polite').children).toHaveLength(1);
    },
  );
  it('announces clipboard failure and leaves the full reference selectable', async () => {
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValueOnce(new Error('denied'));
    render(<NoticeAnnouncer />);
    render(field());
    await user.click(screen.getByRole('button', { name: 'Earlier node outputs (1)' }));
    await user.click(screen.getByRole('button', { name: /Copy reference/ }));
    const notice = screen.getByRole('group', { name: 'Reference copy result' });
    expect(notice).toHaveTextContent('Copy failed. Select the reference and copy it manually.');
    expect(notice).toHaveAttribute('data-notice', 'error');
    expect(notice).not.toHaveAttribute('aria-live');
    expect(spoken('assertive')).toHaveAttribute('aria-live', 'assertive');
    expect(spoken('assertive').textContent).toBe(
      'Copy failed. Select the reference and copy it manually.',
    );
    expect(spoken('assertive').children).toHaveLength(1);
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(screen.getByText('{{ outputs.a.value }}')).toHaveClass('select-text');
  });
  it('counts only exposed report time and keeps a dismissed result closed across disclosure toggles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const user = timedUser();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    const definition = graph([['a', 'current']]);
    const original = structuredClone(definition);
    render(<NoticeAnnouncer />);
    const view = render(field(current, 'args.0', 'template', definition));
    const toggle = screen.getByRole('button', { name: 'Earlier node outputs (1)' });
    await user.click(toggle);
    const copy = screen.getByRole('button', { name: /Copy reference/ });
    await user.click(copy);
    const first = spoken('polite').firstElementChild;
    expect(first).toHaveTextContent('Copied {{ outputs.a.value }}');
    advance(2_000);
    await user.click(toggle);
    await act(() => Promise.resolve());
    expect(screen.queryByRole('group', { name: 'Reference copy result' })).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
    advance(20_000);
    await user.click(toggle);
    await act(() => Promise.resolve());
    expect(screen.getByRole('group', { name: 'Reference copy result' })).toBeVisible();
    expect(spoken('polite').firstElementChild).toBe(first);
    advance(3_999);
    expect(screen.getByRole('group', { name: 'Reference copy result' })).toBeVisible();
    advance(1);
    expect(screen.queryByRole('group', { name: 'Reference copy result' })).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('{{ outputs.a.value }}')).toHaveClass('select-text');
    expect(screen.getByText(/You can also select a reference and copy it manually/)).toBeVisible();
    expect(getCode('Source')).toBe('');
    expect(definition).toEqual(original);
    expect(write).toHaveBeenCalledExactlyOnceWith('{{ outputs.a.value }}');

    await user.click(copy);
    const second = spoken('polite').firstElementChild;
    expect(second).not.toBe(first);
    expect(spoken('polite').textContent).toBe('Copied {{ outputs.a.value }}');
    const notice = screen.getByRole('group', { name: 'Reference copy result' });
    const close = within(notice).getByRole('button', { name: 'Dismiss notice' });
    expect(notice.lastElementChild).toBe(close);
    close.focus();
    await user.keyboard('{Enter}');
    expect(copy).toHaveFocus();
    expect(screen.queryByRole('group', { name: 'Reference copy result' })).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('{{ outputs.a.value }}')).toBeVisible();
    expect(document.body.textContent).not.toMatch(/dismissed/i);
    await user.click(toggle);
    await user.click(toggle);
    view.rerender(field(current, 'args.0', 'template', structuredClone(definition)));
    expect(screen.queryByRole('group', { name: 'Reference copy result' })).toBeNull();
    expect(spoken('polite')).toBeEmptyDOMElement();
    expect(write).toHaveBeenCalledTimes(2);
    expect(getCode('Source')).toBe('');
    expect(definition).toEqual(original);
    await user.click(copy);
    expect(screen.getByRole('group', { name: 'Reference copy result' })).toBeVisible();
    expect(spoken('polite').firstElementChild).not.toBe(second);
    expect(spoken('polite').children).toHaveLength(1);
    expect(write.mock.calls).toEqual([
      ['{{ outputs.a.value }}'],
      ['{{ outputs.a.value }}'],
      ['{{ outputs.a.value }}'],
    ]);
  });
  it('keeps required-field and manual-copy guidance after persistent failures are dismissed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const user = timedUser();
    const write = vi
      .spyOn(navigator.clipboard, 'writeText')
      .mockRejectedValueOnce(new Error('private clipboard detail'))
      .mockRejectedValueOnce(new Error('private clipboard detail'))
      .mockResolvedValue(undefined);
    const changed = vi.fn();
    const definition = graph([['a', 'current']]);
    const original = structuredClone(definition);
    render(
      <>
        <NodeOutputsContext value={{ node: current, definition }}>
          <CodeField
            id="required-source"
            label="Source"
            kind="expression"
            path="args.0"
            value=""
            onChange={changed}
          />
        </NodeOutputsContext>
        <NoticeAnnouncer />
      </>,
    );
    const source = screen.getByRole('textbox', { name: 'Source' });
    const toggle = screen.getByRole('button', { name: 'Earlier node outputs (1)' });
    await user.click(toggle);
    const copy = screen.getByRole('button', { name: /Copy reference/ });
    await user.click(copy);
    const first = spoken('assertive').firstElementChild;
    advance(60_000);
    const notice = screen.getByRole('group', { name: 'Reference copy result' });
    expect(notice).toHaveAttribute('data-notice', 'error');
    await user.click(within(notice).getByRole('button', { name: 'Dismiss notice' }));
    expect(screen.queryByRole('group', { name: 'Reference copy result' })).toBeNull();
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(copy).toHaveFocus();
    expect(source).toHaveAttribute('aria-invalid', 'true');
    expect(source).toHaveAttribute('aria-required', 'true');
    expect(source).toHaveAccessibleDescription('Required');
    expect(screen.getByText('Required')).toBeVisible();
    expect(screen.getByText('outputs.a.value')).toHaveClass('select-text');
    expect(screen.getByText(/You can also select a reference and copy it manually/)).toBeVisible();
    expect(screen.getByText(/Standard output itself/)).toBeVisible();
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(getCode('Source')).toBe('');
    expect(changed).not.toHaveBeenCalled();
    expect(definition).toEqual(original);
    expect(write).toHaveBeenCalledExactlyOnceWith('outputs.a.value');
    expect(document.body.textContent).not.toContain('private clipboard detail');

    await user.click(copy);
    expect(spoken('assertive').firstElementChild).not.toBe(first);
    expect(spoken('assertive').children).toHaveLength(1);
    expect(screen.getByRole('group', { name: 'Reference copy result' })).toHaveAttribute(
      'data-notice',
      'error',
    );
    await user.click(screen.getByRole('button', { name: 'Dismiss notice' }));
    await user.click(copy);
    expect(screen.getByRole('group', { name: 'Reference copy result' })).toHaveAttribute(
      'data-notice',
      'report',
    );
    expect(spoken('assertive')).toBeEmptyDOMElement();
    expect(spoken('polite').textContent).toBe('Copied outputs.a.value');
    expect(write.mock.calls).toEqual([
      ['outputs.a.value'],
      ['outputs.a.value'],
      ['outputs.a.value'],
    ]);
    expect(source).toHaveAccessibleDescription('Required');
    expect(getCode('Source')).toBe('');
    expect(changed).not.toHaveBeenCalled();
    expect(definition).toEqual(original);
  });
  it('uses the live store definition in the node dialog when edges and ids change', async () => {
    const user = userEvent.setup();
    const api = new FakeApi();
    const definition = graph([['a', 'current']], [script('a'), current]);
    const loop = api.addLoop(definition);
    render(<NoticeAnnouncer />);
    renderApp(`/loops/${loop.id}/edit`, api);
    await screen.findByRole('heading', { name: 'references' });
    act(() => useEditorStore.getState().openNode('current'));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Add args' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('textbox', { name: 'Args 1' })).toHaveFocus(),
    );
    await user.click(within(dialog).getByRole('button', { name: 'Earlier node outputs (1)' }));
    expect(within(dialog).getByText('{{ outputs.a.value }}')).toBeVisible();
    const beforeCopy = useEditorStore.getState();
    await user.click(within(dialog).getByRole('button', { name: /Copy reference/ }));
    expect(await navigator.clipboard.readText()).toBe('{{ outputs.a.value }}');
    const copyNotice = within(dialog).getByRole('group', { name: 'Reference copy result' });
    await user.click(within(copyNotice).getByRole('button', { name: 'Dismiss notice' }));
    expect(within(dialog).queryByRole('group', { name: 'Reference copy result' })).toBeNull();
    expect(within(dialog).getByText('{{ outputs.a.value }}')).toBeVisible();
    expect(useEditorStore.getState().definition).toBe(beforeCopy.definition);
    expect(useEditorStore.getState().past).toBe(beforeCopy.past);
    expect(useEditorStore.getState().future).toBe(beforeCopy.future);
    expect(useEditorStore.getState().historyEpoch).toBe(beforeCopy.historyEpoch);
    expect(useEditorStore.getState().revision).toBe(beforeCopy.revision);
    expect(useEditorStore.getState().fieldErrors).toBe(beforeCopy.fieldErrors);
    expect(useEditorStore.getState().nodeDialogOpen).toBe(true);
    expect(getCode('Args 1')).toBe('');
    expect(screen.getByTestId('location')).toHaveTextContent(`/loops/${loop.id}/edit`);
    act(() => {
      useEditorStore.getState().renameNode('a', 'renamed-id');
    });
    expect(within(dialog).getByText('{{ outputs["renamed-id"].value }}')).toBeVisible();
    act(() => useEditorStore.getState().removeEdge('e0'));
    expect(within(dialog).queryByText(/Earlier node outputs/)).not.toBeInTheDocument();
    act(() => {
      useEditorStore
        .getState()
        .connect({ source: 'renamed-id', sourceHandle: 'out', target: 'current' });
    });
    expect(
      within(dialog).getByRole('button', { name: 'Earlier node outputs (1)' }),
    ).toBeInTheDocument();
  });

  it('owns identical reference results separately in different fields', async () => {
    const user = userEvent.setup();
    const write = vi.spyOn(navigator.clipboard, 'writeText');
    render(
      <>
        <NodeOutputsContext value={{ node: current, definition: graph([['a', 'current']]) }}>
          <section aria-label="First field">
            <EarlierNodeOutputs kind="template" path="args.0" />
          </section>
          <section aria-label="Second field">
            <EarlierNodeOutputs kind="template" path="args.1" />
          </section>
        </NodeOutputsContext>
        <NoticeAnnouncer />
      </>,
    );
    const first = screen.getByRole('region', { name: 'First field' });
    const second = screen.getByRole('region', { name: 'Second field' });
    for (const field of [first, second]) {
      await user.click(within(field).getByRole('button', { name: 'Earlier node outputs (1)' }));
      await user.click(within(field).getByRole('button', { name: /Copy reference/ }));
    }
    expect(screen.getAllByRole('group', { name: 'Reference copy result' })).toHaveLength(2);
    expect(document.querySelectorAll('[data-notice-announcer]')).toHaveLength(1);
    expect(spoken('polite').children).toHaveLength(2);
    const secondWords = spoken('polite').lastElementChild;
    const firstNotice = within(first).getByRole('group', { name: 'Reference copy result' });
    await user.click(within(firstNotice).getByRole('button', { name: 'Dismiss notice' }));
    expect(within(first).queryByRole('group', { name: 'Reference copy result' })).toBeNull();
    expect(within(second).getByRole('group', { name: 'Reference copy result' })).toBeVisible();
    expect(spoken('polite').children).toHaveLength(1);
    expect(spoken('polite').firstElementChild).toBe(secondWords);
    expect(within(first).getByText('{{ outputs.a.value }}')).toBeVisible();
    expect(within(second).getByText('{{ outputs.a.value }}')).toBeVisible();
    expect(write.mock.calls).toEqual([['{{ outputs.a.value }}'], ['{{ outputs.a.value }}']]);
    await user.click(within(first).getByRole('button', { name: /Copy reference/ }));
    expect(screen.getAllByRole('group', { name: 'Reference copy result' })).toHaveLength(2);
    expect(spoken('polite').children).toHaveLength(2);
    expect(spoken('polite').firstElementChild).toBe(secondWords);
    expect(write).toHaveBeenCalledTimes(3);
  });
});
