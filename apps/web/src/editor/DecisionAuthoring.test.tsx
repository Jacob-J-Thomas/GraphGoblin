import { DecisionConfigSchema, type LoopDefinitionInput } from '@graphgoblin/contracts';
import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { setCode } from '../__fixtures__/codemirror.js';
import { FakeApi } from '../__fixtures__/fake-api.js';
import { renderApp } from '../__fixtures__/render.js';
import { pasteInto } from '../__fixtures__/user.js';
import {
  clearActiveLocalDraft,
  loadLocalDraft,
  saveSetAsideDraft,
} from '../drafts/local-drafts.js';
import { LOOP_PANEL_STORAGE_KEY } from './LoopPanel.js';
import { newLoopDefinition, validateDraft } from './model.js';
import { useEditorStore } from './store.js';

const store = () => useEditorStore.getState();
const pick = () => store().definition!.nodes.find((node) => node.id === 'pick')!;
const held = { text: '[ unfinished', message: 'invalid JSON', input: 'unparsed text' as const };
const routes = [
  { id: 'ship', label: 'Ship' },
  { id: 'review', label: 'Review' },
  { id: 'stop', label: 'Stop' },
];
const options = routes.map((route) => ({ ...route, criteria: `Evidence supports ${route.id}` }));

async function setup(config: unknown = { kind: 'expression', jsonata: '"ship"', routes }) {
  const api = new FakeApi();
  const definition: LoopDefinitionInput = newLoopDefinition('Decision authoring');
  definition.nodes.push({
    id: 'pick',
    kind: 'decision',
    label: 'Pick',
    config: DecisionConfigSchema.parse(config),
  });
  definition.edges[0]!.to.node = 'pick';
  for (const route of routes)
    definition.edges.push({
      id: `${route.id}-edge`,
      from: { node: 'pick', port: route.id },
      to: { node: 'done' },
      ui: { route: [200, 300, 400] },
    });
  const loop = api.addLoop(definition);
  const rendered = renderApp(`/loops/${loop.id}/edit`, api);
  await screen.findByRole('heading', { name: 'Decision authoring' });
  act(() => store().openNode('pick'));
  const dialog = await screen.findByRole('dialog', { name: 'Edit decision pick' });
  return { api, loop, dialog, rendered };
}
const confirm = async (user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) =>
  user.click(within(dialog).getByRole('button', { name: 'Confirm change' }));

it('guides Expression to Classifier setup with field instructions and diagnostic details', async () => {
  const user = userEvent.setup();
  const { dialog } = await setup();
  await user.click(within(dialog).getByRole('radio', { name: 'classifier' }));
  await confirm(user, dialog);
  expect(within(dialog).getByLabelText('Model', { exact: true })).toHaveAccessibleDescription(
    expect.stringContaining('Choose a classifier'),
  );
  expect(within(dialog).getAllByText('Describe this option').length).toBe(3);
  expect(within(dialog).getByRole('button', { name: /Validation details/ })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await user.click(within(dialog).getByRole('button', { name: /Validation details/ }));
  expect(dialog.textContent).toContain('answer.options.0.criteria');
});

it('guides Noul to Score setup without raw bounds errors in the ordinary form', async () => {
  const user = userEvent.setup();
  const { dialog } = await setup({
    kind: 'classifier',
    model: 'jev',
    question: 'Check.',
    answer: {
      type: 'noul',
      true: options[0],
      false: options[1],
    },
  });
  await user.click(within(dialog).getByRole('radio', { name: /Score/ }));
  await confirm(user, dialog);
  expect(within(dialog).getAllByText("Set each band's lower and upper bound").length).toBe(4);
  expect(within(dialog).getByRole('button', { name: /Validation details/ })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await user.click(within(dialog).getByRole('button', { name: /Validation details/ }));
  expect(dialog.textContent).toContain('answer.bands.0.min');
});

describe('decision gates', () => {
  it('surfaces a visit-cap warning and focuses Maximum passes without blocking publication', async () => {
    const { dialog } = await setup({
      kind: 'expression',
      jsonata: '"stop"',
      routes: routes.map((r, i) => ({ ...r, ...(i === 0 ? { repeat: true } : {}) })),
      maxPasses: 11,
    });
    act(() => {
      const edge = store().definition!.edges.find(
        (e) => e.from.node === 'pick' && e.from.port === 'ship',
      )!;
      store().removeEdge(edge.id);
      store().connect({ source: 'pick', sourceHandle: 'ship', target: 'pick' });
      store().connect({ source: 'pick', sourceHandle: 'limit-reached', target: 'done' });
    });
    const result = validateDraft(store().definition!);
    const warning = result.issues.find((i) => i.code === 'GATE_PASSES_ABOVE_VISIT_CAP')!;
    expect(warning).toMatchObject({
      severity: 'warning',
      nodeId: 'pick',
      path: 'config.maxPasses',
    });
    expect(result.issues.filter((i) => i.severity === 'error')).toEqual([]);
    act(() => store().openNode(warning.nodeId!, { field: warning.path! }));
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Maximum passes', { exact: true })).toHaveFocus(),
    );
    expect(
      within(dialog).getByLabelText('Maximum passes', { exact: true }),
    ).toHaveAccessibleDescription(/maxPasses 11, above settings.maxNodeVisits 10/);
  });

  it('previews removed gate limits for Routes JSON and applies cleanup with one undo', async () => {
    const user = userEvent.setup();
    const { dialog } = await setup({
      kind: 'expression',
      jsonata: '"ship"',
      routes: routes.map((r, i) => ({ ...r, ...(i === 0 ? { repeat: true } : {}) })),
      maxPasses: 3,
    });
    act(() => {
      store().connect({ source: 'pick', sourceHandle: 'limit-reached', target: 'done' });
    });
    const before = store().definition;
    await user.click(within(dialog).getByRole('button', { name: 'Edit as JSON: Routes' }));
    setCode('Routes JSON', JSON.stringify(routes));
    await user.click(within(dialog).getByRole('button', { name: 'Apply JSON' }));
    const review = within(dialog).getByRole('group', {
      name: 'Confirm connection and setting removal',
    });
    expect(review).toHaveTextContent('Maximum passes');
    expect(review).toHaveTextContent('limit-reached → done');
    expect(review).not.toHaveTextContent('Maximum run time');
    expect(store().definition).toBe(before);
    await user.click(within(dialog).getByRole('button', { name: 'Confirm Apply JSON' }));
    expect(pick().config).not.toHaveProperty('maxPasses');
    expect(store().definition!.edges.some((e) => e.from.port === 'limit-reached')).toBe(false);
    act(() => store().undo());
    expect(store().definition).toEqual(before);
  });
  it('marks only one repeat route and requires maximum passes with focused validation', async () => {
    const user = userEvent.setup();
    const { dialog } = await setup();
    expect(within(dialog).queryByLabelText('Maximum passes', { exact: true })).toBeNull();
    const switches = within(dialog).getAllByRole('switch', { name: 'Repeat route' });
    await user.click(switches[0]!);
    expect(within(dialog).getByLabelText('Maximum passes', { exact: true })).toHaveAttribute(
      'aria-required',
      'true',
    );
    expect(validateDraft(store().definition!).issues).toContainEqual(
      expect.objectContaining({ nodeId: 'pick', path: 'config.maxPasses' }),
    );
    act(() => store().openNode('pick', { field: 'config.maxPasses' }));
    await waitFor(() =>
      expect(within(dialog).getByLabelText('Maximum passes', { exact: true })).toHaveFocus(),
    );
    await user.type(within(dialog).getByLabelText('Maximum passes', { exact: true }), '3');
    expect(validateDraft(store().definition!).issues).toContainEqual(
      expect.objectContaining({
        nodeId: 'pick',
        code: 'PORT_UNCONNECTED',
        path: 'config.maxPasses',
      }),
    );
    await user.type(
      within(dialog).getByLabelText('Maximum run time (seconds)', { exact: true }),
      '60',
    );
    act(() => {
      store().connect({ source: 'pick', sourceHandle: 'limit-reached', target: 'done' });
    });
    await user.click(switches[1]!);
    expect(
      within(dialog)
        .getAllByRole('switch', { name: 'Repeat route' })
        .map((s) => s.getAttribute('aria-checked')),
    ).toEqual(['false', 'true', 'false']);
    expect(pick().config).toMatchObject({ maxPasses: 3, maxRunTimeSeconds: 60 });
    expect(store().definition!.edges.some((e) => e.from.port === 'limit-reached')).toBe(true);
  });

  it('previews removing repeat settings and the Limit reached edge; cancel and undo preserve all', async () => {
    const user = userEvent.setup();
    const { dialog } = await setup({
      kind: 'expression',
      jsonata: '"ship"',
      routes: routes.map((r, i) => ({ ...r, ...(i === 0 ? { repeat: true } : {}) })),
      maxPasses: 3,
      maxRunTimeSeconds: 60,
    });
    act(() => {
      store().connect({ source: 'pick', sourceHandle: 'limit-reached', target: 'done' });
    });
    act(() => store().setFieldError('node:pick', 'maxRunTimeSeconds', held));
    const before = store().definition,
      steps = store().past.length;
    await user.click(within(dialog).getAllByRole('switch', { name: 'Repeat route' })[0]!);
    const review = within(dialog).getByRole('region', { name: 'Remove repeat route?' });
    expect(review).toHaveTextContent('Maximum passes');
    expect(review).toHaveTextContent('Limit reached → done');
    expect(review).toHaveTextContent('Maximum run time (unfinished text)');
    expect(store().definition).toBe(before);
    await user.click(within(review).getByRole('button', { name: 'Cancel change' }));
    expect(store().definition).toBe(before);
    await user.click(within(dialog).getAllByRole('switch', { name: 'Repeat route' })[0]!);
    await confirm(user, dialog);
    expect(store().past).toHaveLength(steps + 1);
    expect(pick().config).not.toHaveProperty('maxPasses');
    expect(pick().config).not.toHaveProperty('maxRunTimeSeconds');
    expect(store().fieldErrors['node:pick']?.['maxRunTimeSeconds']).toBeUndefined();
    expect(store().definition!.edges.some((e) => e.from.port === 'limit-reached')).toBe(false);
    expect(within(dialog).queryByLabelText('Maximum passes', { exact: true })).toBeNull();
    act(() => store().undo());
    expect(store().definition).toEqual(before);
    expect(store().fieldErrors['node:pick']?.['maxRunTimeSeconds']).toEqual(held);
    act(() => store().redo());
    expect(pick().config).not.toHaveProperty('maxPasses');
  });

  it.each(['choice', 'noul', 'score'] as const)(
    'marks classifier %s repeat routes and retains limits through kind changes',
    async (type) => {
      const user = userEvent.setup();
      const two = options.slice(0, 2);
      const answer =
        type === 'noul'
          ? { type, true: two[0], false: two[1] }
          : type === 'score'
            ? {
                type,
                anchors: ['Low', 'High'],
                bands: two.map(({ id, label }, i) => ({ id, label, min: i / 2, max: (i + 1) / 2 })),
              }
            : { type, options: two };
      const { dialog } = await setup({
        kind: 'classifier',
        model: 'jev',
        question: 'Check.',
        answer,
      });
      await user.click(within(dialog).getAllByRole('switch', { name: 'Repeat route' })[0]!);
      await user.type(within(dialog).getByLabelText('Maximum passes', { exact: true }), '2');
      await user.click(within(dialog).getByRole('radio', { name: 'expression' }));
      await confirm(user, dialog);
      expect(pick().config).toMatchObject({
        kind: 'expression',
        maxPasses: 2,
        routes: [
          expect.objectContaining({ repeat: true }),
          expect.not.objectContaining({ repeat: true }),
        ],
      });
    },
  );

  it('removing the repeat row previews limits and cleans the gate as one undo step', async () => {
    const user = userEvent.setup();
    const { dialog } = await setup({
      kind: 'expression',
      jsonata: '"ship"',
      routes: routes.map((r, i) => ({ ...r, ...(i === 0 ? { repeat: true } : {}) })),
      maxPasses: 3,
    });
    const before = store().definition;
    await user.click(within(dialog).getByRole('button', { name: 'Remove routes 1' }));
    const review = screen.getByRole('alertdialog', { name: 'Remove connected route?' });
    expect(review).toHaveTextContent('Maximum passes');
    await user.click(within(review).getByRole('button', { name: 'Confirm change' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(pick().config).not.toHaveProperty('maxPasses');
    act(() => store().undo());
    expect(store().definition).toEqual(before);
  });
});

describe('decision authoring checkpoint', () => {
  beforeEach(() => localStorage.setItem(LOOP_PANEL_STORAGE_KEY, 'expanded'));

  it.each(['expression', 'llm'])(
    'keeps unfinished %s route fields through classifier conversion, cancel and undo',
    async (kind) => {
      const user = userEvent.setup();
      const { dialog } = await setup(
        kind === 'expression'
          ? undefined
          : {
              kind,
              instructions: 'Choose the route.',
              routes,
              harness: 'codex',
              model: { mode: 'inherit' },
              effort: { mode: 'inherit' },
            },
      );
      act(() => {
        store().setFieldError('node:pick', 'routes.0.id', held);
        store().setFieldError('node:pick', 'routes.1.label', { ...held, text: 'Unfinished name' });
      });
      const before = store().definition;
      const history = store().past.length;
      await user.click(within(dialog).getByRole('radio', { name: 'classifier' }));
      expect(
        within(dialog).getByRole('region', { name: 'Change decision kind?' }),
      ).not.toHaveTextContent('(unfinished text)');
      await user.click(within(dialog).getByRole('button', { name: 'Cancel change' }));
      expect(store().definition).toBe(before);
      expect(store().fieldErrors['node:pick']?.['routes.0.id']).toEqual(held);
      await user.click(within(dialog).getByRole('radio', { name: 'classifier' }));
      await confirm(user, dialog);
      expect(store().past).toHaveLength(history + 1);
      expect(store().definition!.edges).toEqual(before!.edges);
      expect(store().fieldErrors['node:pick']?.['routes.0.id']).toBeUndefined();
      expect(store().fieldErrors['node:pick']?.['answer.options.0.id']).toEqual(held);
      expect(store().fieldErrors['node:pick']?.['answer.options.1.label']?.text).toBe(
        'Unfinished name',
      );
      act(() => store().undo());
      expect(store().definition).toEqual(before);
      expect(store().fieldErrors['node:pick']?.['routes.0.id']).toEqual(held);
      expect(store().fieldErrors['node:pick']?.['answer.options.0.id']).toBeUndefined();
      act(() => store().redo());
      expect(store().fieldErrors['node:pick']?.['answer.options.0.id']).toEqual(held);
    },
  );

  it('names lost held route fields in the preview and moves compatible fields between classifier primitives', async () => {
    const user = userEvent.setup();
    const { dialog } = await setup({
      kind: 'classifier',
      model: 'jev',
      question: 'Choose.',
      answer: { type: 'choice', options },
    });
    act(() => {
      store().setFieldError('node:pick', 'answer.options.0.id', held);
      store().setFieldError('node:pick', 'answer.options.1.criteria', held);
    });
    await user.click(within(dialog).getByRole('radio', { name: 'Score' }));
    const review = within(dialog).getByRole('region', { name: 'Change classifier answer type?' });
    expect(review).toHaveTextContent('Route 2 “Review” criteria (unfinished text)');
    expect(review).not.toHaveTextContent('answer.options');
    expect(review).not.toHaveTextContent('ID (unfinished text)');
    await confirm(user, dialog);
    expect(store().fieldErrors['node:pick']?.['answer.bands.0.id']).toEqual(held);
    expect(store().fieldErrors['node:pick']?.['answer.options.1.criteria']).toBeUndefined();
    act(() => store().undo());
    expect(store().fieldErrors['node:pick']?.['answer.options.1.criteria']).toEqual(held);
  });

  it.each([
    { copy: 'active', unfinished: '' },
    { copy: 'active', unfinished: 'review' },
    { copy: 'set-aside', unfinished: '' },
    { copy: 'set-aside', unfinished: 'review' },
  ])(
    'restores $copy device ownership across reload with unfinished ID "$unfinished"',
    async ({ copy, unfinished }) => {
      const user = userEvent.setup();
      const { api, loop, dialog, rendered } = await setup();
      await user.clear(dialog.querySelector<HTMLInputElement>('[data-field="routes.0.id"] input')!);
      if (unfinished)
        await user.type(
          dialog.querySelector<HTMLInputElement>('[data-field="routes.0.id"] input')!,
          unfinished,
        );
      await waitFor(async () => {
        const local = await loadLocalDraft(loop.id);
        expect(local?.decisionRoutes?.['pick']?.rows[0]?.edgeIds).toContain('ship-edge');
        expect(local?.definition.nodes.find((node) => node.id === 'pick')).toHaveProperty(
          'config.routes.0.id',
          unfinished,
        );
      });
      const stored = (await loadLocalDraft(loop.id))!;
      rendered.unmount();
      if (copy === 'set-aside') {
        await saveSetAsideDraft(stored);
        await clearActiveLocalDraft(loop.id);
      }
      renderApp(`/loops/${loop.id}/edit`, api);
      await screen.findByRole('heading', { name: 'Decision authoring' });
      if (copy === 'set-aside')
        await user.click(
          await screen.findByRole('button', { name: "Use this device's copy instead" }),
        );
      await waitFor(() => expect(pick().config).toHaveProperty('routes.0.id', unfinished));
      act(() => store().openNode('pick'));
      const reopened = await screen.findByRole('dialog', { name: 'Edit decision pick' });
      await user.clear(
        reopened.querySelector<HTMLInputElement>('[data-field="routes.0.id"] input')!,
      );
      await user.type(
        reopened.querySelector<HTMLInputElement>('[data-field="routes.0.id"] input')!,
        'ready',
      );
      expect(store().definition!.edges.find((edge) => edge.id === 'ship-edge')?.from.port).toBe(
        'ready',
      );
      expect(store().definition!.edges.find((edge) => edge.id === 'review-edge')?.from.port).toBe(
        'review',
      );
      setCode('Jsonata', '"ready"');
      await waitFor(() => expect(store().saveState).toBe('saved'), { timeout: 4000 });
      expect(
        api.loops.get(loop.id)!.draft!.definition.edges.find((edge) => edge.id === 'ship-edge')
          ?.from.port,
      ).toBe('ready');
    },
  );

  it('invalidates a connection-removal review when connections change, and keeps compatible held context on kind change', async () => {
    const user = userEvent.setup();
    const context = { messages: 'all', includeLastOutput: false };
    const { dialog } = await setup({
      kind: 'classifier',
      model: 'jev',
      question: 'Which outcome?',
      context,
      answer: { type: 'choice', options },
    });
    await user.click(within(dialog).getByRole('button', { name: 'Remove options 1' }));
    expect(screen.getByRole('alertdialog', { name: 'Remove connected route?' })).toHaveTextContent(
      'ship-edge',
    );
    act(() => store().removeEdge('review-edge'));
    // The stale review closes its modal without writing: no orphaned dialog stays open.
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(
      within(dialog).queryByRole('button', { name: 'Confirm change' }),
    ).not.toBeInTheDocument();
    expect(pick().config).toMatchObject({ answer: { options } });
    act(() => store().setFieldError('node:pick', 'context', held));
    await user.click(within(dialog).getByRole('radio', { name: 'llm' }));
    const review = within(dialog).getByRole('region', { name: 'Change decision kind?' });
    expect(review).not.toHaveTextContent('Provider context selection (unfinished text)');
    await confirm(user, dialog);
    expect(pick().config).toMatchObject({ kind: 'llm', context, routes });
    expect(store().fieldErrors['node:pick']?.['context']?.text).toBe(held.text);
    expect(store().definition!.edges.map((edge) => edge.id)).toContain('ship-edge');
    act(() => store().undo());
    expect(pick().config).toMatchObject({ kind: 'classifier', context });
    expect(store().fieldErrors['node:pick']?.['context']?.text).toBe(held.text);
  });

  it('previews kind losses before writing; cancel preserves held text and confirm plus undo is atomic', async () => {
    const user = userEvent.setup();
    const { dialog } = await setup();
    act(() => store().setFieldError('node:pick', 'jsonata', held));
    const before = store().definition;
    const history = store().past.length;
    await user.click(within(dialog).getByRole('radio', { name: 'llm' }));
    const review = within(dialog).getByRole('region', { name: 'Change decision kind?' });
    expect(review).toHaveFocus();
    expect(review).toHaveTextContent('JSONata source');
    expect(review).toHaveTextContent('JSONata source (unfinished text)');
    expect(store().definition).toBe(before);
    expect(store().past).toHaveLength(history);
    await user.click(within(review).getByRole('button', { name: 'Cancel change' }));
    await waitFor(() =>
      expect(within(dialog).getByRole('radio', { name: 'expression' })).toHaveFocus(),
    );
    expect(store().fieldErrors['node:pick']?.['jsonata']).toEqual(held);
    expect(store().definition).toBe(before);
    await user.click(within(dialog).getByRole('radio', { name: 'llm' }));
    await confirm(user, dialog);
    expect(pick().config).toMatchObject({
      kind: 'llm',
      routes,
      instructions: '',
      model: { mode: 'inherit' },
      effort: { mode: 'inherit' },
    });
    expect(store().definition!.edges).toEqual(before!.edges);
    expect(store().past).toHaveLength(history + 1);
    expect(store().fieldErrors['node:pick']?.['jsonata']).toBeUndefined();
    act(() => store().undo());
    expect(store().definition).toEqual(before);
    expect(store().fieldErrors['node:pick']?.['jsonata']).toEqual(held);
    act(() => store().redo());
    expect(pick().config).toMatchObject({ kind: 'llm' });
  });

  it('leaves new source unsaved, focuses its validation issue, then saves and reloads with edges', async () => {
    const user = userEvent.setup();
    const { api, loop, dialog, rendered } = await setup();
    await user.click(within(dialog).getByRole('radio', { name: 'llm' }));
    await confirm(user, dialog);
    const invalid = validateDraft(store().definition!);
    expect(invalid.schemaValid).toBe(false);
    const issue = invalid.issues.find((issue) => issue.path === 'config.instructions')!;
    expect(issue.nodeId).toBe('pick');
    act(() => store().openNode('pick', { field: issue.path }));
    await waitFor(() =>
      expect(dialog.querySelector('[data-field="instructions"]')).toContainElement(
        document.activeElement as HTMLElement,
      ),
    );
    await waitFor(() => expect(store().saveState).toBe('invalid'));
    expect(
      api.loops.get(loop.id)!.draft!.definition.nodes.find((node) => node.id === 'pick')!.config,
    ).toMatchObject({ kind: 'expression' });
    setCode(
      'Instructions',
      'Choose Ship if the work is complete; otherwise choose Review or Stop.',
    );
    await waitFor(() => expect(store().saveState).toBe('saved'), { timeout: 4000 });
    const saved = structuredClone(api.loops.get(loop.id)!.draft!.definition);
    rendered.unmount();
    act(() => store().reset());
    renderApp(`/loops/${loop.id}/edit`, api);
    await screen.findByRole('heading', { name: 'Decision authoring' });
    // Device-first loading may show the unnormalized warm copy before reconciliation.
    await waitFor(() =>
      expect(pick().config).toEqual(saved.nodes.find((node) => node.id === 'pick')!.config),
    );
    expect(store().definition!.edges).toEqual(saved.edges);
  });

  it('keeps row ownership through invalid ids, reorders and labels, and reviews removal before one undoable edit', async () => {
    const user = userEvent.setup();
    const { dialog } = await setup();
    const field = (path: string) =>
      dialog.querySelector<HTMLInputElement>(`[data-field="${path}"] input`)!;
    await user.clear(field('routes.0.id'));
    await pasteInto(user, field('routes.0.id'), 'review');
    await user.click(within(dialog).getByRole('button', { name: 'Move routes 1 down' }));
    expect(store().definition!.edges.find((edge) => edge.id === 'ship-edge')!.from.port).not.toBe(
      'review',
    );
    await user.clear(field('routes.1.id'));
    await pasteInto(user, field('routes.1.id'), 'ready');
    await user.clear(field('routes.1.label'));
    await pasteInto(user, field('routes.1.label'), 'Ready to ship');
    expect(store().definition!.edges.find((edge) => edge.id === 'ship-edge')!.from.port).toBe(
      'ready',
    );
    expect(store().definition!.edges.find((edge) => edge.id === 'review-edge')!.from.port).toBe(
      'review',
    );
    await user.clear(field('routes.1.id'));
    const before = store().definition;
    const remove = () => within(dialog).getByRole('button', { name: 'Remove routes 2' });
    const removal = () => screen.getByRole('alertdialog', { name: 'Remove connected route?' });
    await user.click(remove());
    const review = removal();
    expect(review).toHaveTextContent('ship-edge');
    expect(review).toHaveTextContent('in one undoable edit');
    // The modal takes focus on its safe choice.
    expect(within(review).getByRole('button', { name: 'Cancel change' })).toHaveFocus();
    expect(store().definition).toBe(before);
    await user.click(within(review).getByRole('button', { name: 'Cancel change' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(store().definition).toBe(before);
    await waitFor(() => expect(remove()).toHaveFocus());
    // Escape cancels the modal only: the card editor stays open and nothing is written.
    await user.click(remove());
    act(() => {
      removal().dispatchEvent(new Event('cancel', { cancelable: true }));
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Edit decision pick' })).toBe(dialog);
    expect(store().definition).toBe(before);
    await waitFor(() => expect(remove()).toHaveFocus());
    await user.click(remove());
    await user.click(within(removal()).getByRole('button', { name: 'Confirm change' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await waitFor(() =>
      expect(document.activeElement?.closest('[data-field="routes"]')).not.toBeNull(),
    );
    expect(store().definition!.edges.map((edge) => edge.id)).not.toContain('ship-edge');
    act(() => store().undo());
    expect(store().definition).toEqual(before);
    act(() => store().redo());
    expect(store().definition!.edges.map((edge) => edge.id)).not.toContain('ship-edge');
  });

  it('refuses a many-route Noul conversion, then preserves ids in an incomplete Score form', async () => {
    const user = userEvent.setup();
    const { dialog } = await setup({
      kind: 'classifier',
      model: 'jev',
      question: 'Which outcome?',
      answer: { type: 'choice', options },
    });
    const before = store().definition;
    await user.click(within(dialog).getByRole('radio', { name: 'Noul' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('exactly two routes');
    expect(
      within(dialog).queryByRole('button', { name: 'Confirm change' }),
    ).not.toBeInTheDocument();
    expect(store().definition).toBe(before);
    await user.click(within(dialog).getByRole('button', { name: 'Cancel change' }));
    await user.click(within(dialog).getByRole('radio', { name: 'Score' }));
    expect(
      within(dialog).getByRole('region', { name: 'Change classifier answer type?' }),
    ).toHaveTextContent('Route criteria');
    await confirm(user, dialog);
    expect(pick().config).toMatchObject({
      answer: { type: 'score', anchors: ['', ''], bands: routes },
    });
    expect(store().definition!.edges).toEqual(before!.edges);
    expect(validateDraft(store().definition!).schemaValid).toBe(false);
    act(() => store().undo());
    expect(store().definition).toEqual(before);
  });

  it('moves held band input with its row and restores it with undo', async () => {
    const user = userEvent.setup();
    const { dialog } = await setup({
      kind: 'classifier',
      model: 'jev',
      question: 'Grade.',
      answer: {
        type: 'score',
        anchors: ['Low', 'High'],
        bands: routes.map((route, index) => ({ ...route, min: index / 3, max: (index + 1) / 3 })),
      },
    });
    act(() =>
      store().setFieldError('node:pick', 'answer.bands.0.min', {
        text: '',
        message: 'Enter a complete number',
      }),
    );
    const edges = store().definition!.edges;
    await user.click(within(dialog).getByRole('button', { name: 'Move bands 1 down' }));
    expect(store().fieldErrors['node:pick']?.['answer.bands.1.min']?.message).toBe(
      'Enter a complete number',
    );
    expect(store().fieldErrors['node:pick']?.['answer.bands.0.min']).toBeUndefined();
    expect(store().definition!.edges).toEqual(edges);
    act(() => store().undo());
    expect(store().fieldErrors['node:pick']?.['answer.bands.0.min']?.message).toBe(
      'Enter a complete number',
    );
  });
});

describe('reorder directions (#629)', () => {
  const rowsOf = (dialog: HTMLElement, path: string) =>
    [...dialog.querySelectorAll<HTMLElement>('[data-row-path]')].filter((row) => {
      const rowPath = row.dataset['rowPath'] ?? '';
      return rowPath.startsWith(`${path}.`) && /^\d+$/.test(rowPath.slice(path.length + 1));
    });
  /** Each row's controls in order: a direction's button by its slot, a spacer as "-", Remove. */
  const controls = (dialog: HTMLElement, path: string) =>
    rowsOf(dialog, path).map((row) =>
      [...row.querySelector('[data-move-slot]')!.parentElement!.children].map((control) =>
        control instanceof HTMLButtonElement
          ? (control.dataset['moveSlot'] ?? control.getAttribute('aria-label'))
          : control.tagName === 'SPAN' && control.getAttribute('aria-hidden') === 'true'
            ? '-'
            : control.outerHTML,
      ),
    );
  const order = (path: string) => {
    let value: unknown = pick().config;
    for (const key of path.split('.')) value = (value as Record<string, unknown>)[key];
    return (value as { id: string }[]).map(({ id }) => id);
  };
  const focusedIn = (row: HTMLElement) =>
    waitFor(() => expect(row).toContainElement(document.activeElement as HTMLElement));
  const frame = () =>
    act(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
  const classifier = (answer: unknown) => ({
    kind: 'classifier',
    model: 'jev',
    question: 'Choose.',
    answer,
  });

  it.each([
    { path: 'routes', noun: 'routes', config: undefined },
    { path: 'answer.options', noun: 'options', config: classifier({ type: 'choice', options }) },
    {
      path: 'answer.bands',
      noun: 'bands',
      config: classifier({
        type: 'score',
        anchors: ['Low', 'High'],
        bands: routes.map((route, index) => ({ ...route, min: index / 3, max: (index + 1) / 3 })),
      }),
    },
  ])(
    '$path shows only valid directions and moves an interior row by pointer and keyboard',
    async ({ path, noun, config }) => {
      const user = userEvent.setup();
      const { dialog } = await setup(config);
      const threeRows = [
        ['-', 'down', `Remove ${noun} 1`],
        ['up', 'down', `Remove ${noun} 2`],
        ['up', '-', `Remove ${noun} 3`],
      ];
      expect(controls(dialog, path)).toEqual(threeRows);
      const moves = within(dialog).getAllByRole('button', {
        name: new RegExp(`^Move ${noun} \\d (up|down)$`),
      });
      expect(moves.map((button) => button.getAttribute('aria-label'))).toEqual([
        `Move ${noun} 1 down`,
        `Move ${noun} 2 up`,
        `Move ${noun} 2 down`,
        `Move ${noun} 3 up`,
      ]);
      for (const button of moves) expect(button).toBeEnabled();
      const edges = store().definition!.edges;
      const interior = rowsOf(dialog, path)[1]!;
      // Pointer: the interior row moves up; focus follows it and the move is announced politely.
      await user.click(within(dialog).getByRole('button', { name: `Move ${noun} 2 up` }));
      expect(order(path)).toEqual(['review', 'ship', 'stop']);
      expect(interior.dataset['rowPath']).toBe(`${path}.0`);
      await focusedIn(interior);
      expect(
        within(dialog).getByText(`Moved ${noun} 2 to 1`).closest('[role="status"]'),
      ).toHaveAttribute('aria-live', 'polite');
      expect(controls(dialog, path)).toEqual(threeRows);
      // Keyboard: the same row, now first, moves back down; its Up was never there to press.
      within(dialog)
        .getByRole('button', { name: `Move ${noun} 1 down` })
        .focus();
      await user.keyboard('{Enter}');
      expect(order(path)).toEqual(['ship', 'review', 'stop']);
      expect(interior.dataset['rowPath']).toBe(`${path}.1`);
      await focusedIn(interior);
      expect(controls(dialog, path)).toEqual(threeRows);
      expect(store().definition!.edges).toEqual(edges);
      act(() => store().undo());
      expect(order(path)).toEqual(['review', 'ship', 'stop']);
      expect(controls(dialog, path)).toEqual(threeRows);
    },
  );

  it('keeps two routes and one route to their valid directions with focus, held text, edges, removal and undo', async () => {
    const user = userEvent.setup();
    const { dialog } = await setup();
    const unfinished = { ...held, text: 'Unfinished name' };
    act(() => store().setFieldError('node:pick', 'routes.0.label', unfinished));
    const before = store().definition;
    // A deliberate removal still reviews its connection before it writes anything.
    await user.click(within(dialog).getByRole('button', { name: 'Remove routes 3' }));
    const stopReview = screen.getByRole('alertdialog', { name: 'Remove connected route?' });
    expect(stopReview).toHaveTextContent('stop-edge');
    expect(store().definition).toBe(before);
    await confirm(user, stopReview);
    await frame();
    const twoRows = [
      ['-', 'down', 'Remove routes 1'],
      ['up', '-', 'Remove routes 2'],
    ];
    expect(controls(dialog, 'routes')).toEqual(twoRows);
    // The keyboard moves the first of two routes down: focus lands on an input of the moved row.
    const ship = rowsOf(dialog, 'routes')[0]!;
    within(dialog).getByRole('button', { name: 'Move routes 1 down' }).focus();
    await user.keyboard('{Enter}');
    expect(order('routes')).toEqual(['review', 'ship']);
    expect(ship.dataset['rowPath']).toBe('routes.1');
    await focusedIn(ship);
    expect(document.activeElement?.tagName).toBe('INPUT');
    expect(controls(dialog, 'routes')).toEqual(twoRows);
    expect(store().fieldErrors['node:pick']?.['routes.1.label']).toEqual(unfinished);
    expect(store().fieldErrors['node:pick']?.['routes.0.label']).toBeUndefined();
    expect(store().definition!.edges.find((edge) => edge.id === 'ship-edge')!.from.port).toBe(
      'ship',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Remove routes 2' }));
    const shipReview = screen.getByRole('alertdialog', { name: 'Remove connected route?' });
    expect(shipReview).toHaveTextContent('ship-edge');
    await confirm(user, shipReview);
    await frame();
    // One route: no directions at all, and its Remove stays available.
    expect(controls(dialog, 'routes')).toEqual([['-', '-', 'Remove routes 1']]);
    expect(within(dialog).queryAllByRole('button', { name: /^Move routes / })).toEqual([]);
    expect(within(dialog).getByRole('button', { name: 'Remove routes 1' })).toBeEnabled();
    expect(store().definition!.edges.map((edge) => edge.id)).not.toContain('ship-edge');
    for (let step = 0; step < 3; step += 1) act(() => store().undo());
    expect(store().definition).toEqual(before);
    expect(store().fieldErrors['node:pick']?.['routes.0.label']).toEqual(unfinished);
    expect(controls(dialog, 'routes')).toHaveLength(3);
  });
});
