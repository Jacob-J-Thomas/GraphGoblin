import { field, JsonSchemaSchema, NodeConfigSchemas, TemplateSchema } from '@graphgoblin/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { itemSummary } from './fields.js';
import { discriminatorValue, shapeOf, type Schema } from './introspect.js';
import {
  formLayout,
  contextLayout,
  isCustomized,
  isOwned,
  orderedShape,
  placementsOf,
  type FormLayout,
  type LayoutItem,
} from './layout.js';
import { UNSET } from './unset.js';

const names = (items: readonly LayoutItem[]) => placementsOf(items).map((p) => p.name);
const shape = (schema: Schema) => {
  const s = shapeOf(schema);
  if (s.kind !== 'object') throw new Error('not an object');
  return s.shape;
};
const sections = (layout: FormLayout) =>
  layout.advanced.map((section) => [section.heading, names(section.items)]);

describe('formLayout', () => {
  it('keeps every field in schema order when nothing is advanced', () => {
    const layout = formLayout(shape(NodeConfigSchemas.heartbeat));
    expect(names(layout.basic)).toEqual([
      'intervalSeconds',
      'probe',
      'until',
      'maxBeats',
      'deadline',
      'onExhausted',
      'record',
    ]);
    expect(layout.advanced).toEqual([]);
  });

  it('places inference fields: basic first, a split object, groups by first appearance', () => {
    const layout = formLayout(shape(NodeConfigSchemas.inference), '', undefined, true);
    expect(names(layout.basic)).toEqual(['harness', 'model', 'effort', 'harnessOptions.sandbox']);
    expect(sections(layout)).toEqual([
      [
        'Harness options',
        [
          'harnessOptions.approval',
          'harnessOptions.networkAccess',
          'harnessOptions.webSearch',
          'harnessOptions.configOverrides',
        ],
      ],
      ['Tool access', ['tools']],
      ['Harness fallback', ['fallback']],
      [
        'Output',
        [
          'output.capture',
          'output.captureTranscript',
          'output.toMessages',
          'output.transforms',
          'output.schema',
        ],
      ],
      ['Limits', ['timeoutSeconds']],
    ]);
    // A split object's blocks: the basic one shows its own message, the advanced one does not.
    const sandbox = layout.basic.find(isOwned);
    expect(sandbox).toMatchObject({ owner: 'harnessOptions', showsError: true });
    const harness = layout.advanced[0]!.items.find(isOwned);
    expect(harness).toMatchObject({ owner: 'harnessOptions', showsError: false });
    // All of `output` is advanced: its first block shows its message.
    expect(layout.advanced[3]!.items[0]).toMatchObject({ owner: 'output', showsError: true });
    // Context holds prompt and session whole, outside Advanced; schema order without a display order.
    const context = contextLayout(NodeConfigSchemas.inference, {});
    expect(names(context.basic)).toEqual(['session', 'prompt', 'input']);
    expect(sections(context)).toEqual([
      ['Files', ['contextFiles']],
      ['Instructions', ['instructions']],
    ]);
    expect(context.basic.some(isOwned)).toBe(false);
  });

  it('orders inference Context by the display order the editor gives, as on Settings', () => {
    const order = ['prompt', 'session', 'input', 'contextFiles'];
    const context = contextLayout(NodeConfigSchemas.inference, {}, '', order);
    expect(names(context.basic)).toEqual(['prompt', 'session', 'input']);
    expect(sections(context)).toEqual([
      ['Files', ['contextFiles']],
      ['Instructions', ['instructions']],
    ]);
    // Settings keeps its own fields and order; the reordered context fields stay off it.
    const settings = formLayout(
      orderedShape(shape(NodeConfigSchemas.inference), order),
      '',
      undefined,
      true,
    );
    expect(names(settings.basic)).toEqual(['harness', 'model', 'effort', 'harnessOptions.sandbox']);
    expect(sections(settings).map(([heading]) => heading)).toEqual([
      'Harness options',
      'Tool access',
      'Harness fallback',
      'Output',
      'Limits',
    ]);
    // A selected decision variant takes the order through the union; nested objects keep theirs.
    const decision = contextLayout(NodeConfigSchemas.decision, { kind: 'classifier' }, '', [
      'context',
      'question',
    ]);
    expect(names(decision.basic)).toEqual(['context']);
  });

  it('reorders only the listed top-level keys and ignores unknown ones', () => {
    const shaped = { a: z.string(), b: z.string(), c: z.string() };
    expect(Object.keys(orderedShape(shaped, ['c', 'missing', 'a']))).toEqual(['c', 'a', 'b']);
    expect(orderedShape(shaped, undefined)).toBe(shaped);
    expect(orderedShape(shaped, [])).toBe(shaped);
  });

  it.each(['expression', 'classifier', 'llm'] as const)(
    'places every %s evaluator field by metadata',
    (kind) => {
      const schema = NodeConfigSchemas.decision.options.find(
        (option) => discriminatorValue(option, 'kind') === kind,
      )!;
      const layout = formLayout(shape(schema), '', 'kind', true);
      expect(names(layout.basic)).toEqual(
        kind === 'expression'
          ? ['jsonata', 'maxPasses', 'maxRunTimeSeconds', 'routes']
          : kind === 'classifier'
            ? ['model', 'question', 'maxPasses', 'maxRunTimeSeconds', 'answer']
            : [
                'instructions',
                'harness',
                'model',
                'effort',
                'maxPasses',
                'maxRunTimeSeconds',
                'routes',
              ],
      );
      expect(sections(layout)).toEqual(
        kind === 'classifier'
          ? [
              ['Acceptance', ['minConfidence', 'truthThreshold']],
              ['Recording', ['recordAlternatives']],
            ]
          : [],
      );
      const context = contextLayout(NodeConfigSchemas.decision, { kind });
      expect(names(context.basic)).toEqual(kind === 'expression' ? [] : ['context']);
      expect(sections(context)).toEqual([]);
      if (kind !== 'expression') {
        const provider = formLayout(shape(placementsOf(context.basic)[0]!.schema), 'context');
        expect(names(provider.basic)).toEqual(['context.messages', 'context.includeLastOutput']);
        expect(sections(provider)).toEqual([['Provider context', ['context.vars']]]);
      }
    },
  );

  it('does not move a required authored field into Advanced even if metadata asks for it', () => {
    const schema = z.object({ required: z.string().meta(field('Required.', { advanced: true })) });
    expect(names(formLayout(shape(schema)).basic)).toEqual(['required']);
  });

  it('reads context tags inside a defaulted object, and merges equal Context groups', () => {
    const tagged = z
      .string()
      .optional()
      .meta(field('Context.', { context: true, advanced: true, group: 'Selection' }));
    const schema = z.object({
      options: z
        .object({ main: z.string().default('x'), first: tagged, second: tagged })
        .prefault({}),
      absent: z.object({ context: tagged }).optional(),
    });
    expect(names(formLayout(shape(schema), '', undefined, true).basic)).toEqual([
      'options.main',
      'absent',
    ]);
    expect(sections(contextLayout(schema, {}))).toEqual([
      ['Selection', ['options.first', 'options.second']],
    ]);
  });

  it('labels split subloop modes by their titles, and nests paths under a base', () => {
    const layout = formLayout(shape(NodeConfigSchemas.subloop), 'config');
    expect(placementsOf(layout.basic).map((p) => [p.name, p.label])).toEqual([
      ['config.loopRef', 'Loop ref'],
      ['config.input.mode', 'Input mode'],
      ['config.output.mode', 'Output mode'],
    ]);
    expect(sections(layout).map(([heading]) => heading)).toEqual([
      'Input mapping',
      'Output mapping',
      'Limits',
    ]);
  });

  it('leaves out a skipped key, places optional objects whole, and groups split fields', () => {
    const schema = z.object({
      kind: z.literal('a'),
      // Optional without a default: drawn with Add and Remove, so never split.
      extra: z
        .object({ a: z.string().meta(field('A.', { advanced: true })) })
        .optional()
        .meta(field('Extra.', { advanced: true, group: 'More' })),
      // Fields of their own groups, and one that falls back to the object's label.
      opts: z
        .object({
          x: z
            .string()
            .optional()
            .meta(field('X.', { advanced: true, group: 'Xs' })),
          y: z
            .string()
            .optional()
            .meta(field('Y.', { advanced: true })),
          z: z
            .string()
            .optional()
            .meta(field('Z.', { advanced: false })),
        })
        .prefault({}),
      plain: z
        .string()
        .optional()
        .meta(field('Plain.', { advanced: true })),
    });
    const layout = formLayout(shape(schema), '', 'kind');
    expect(names(layout.basic)).toEqual(['opts.z']);
    expect(sections(layout)).toEqual([
      ['More', ['extra']],
      ['Xs', ['opts.x']],
      ['Opts', ['opts.y']],
      [undefined, ['plain']],
    ]);
    expect(layout.basic[0]).toMatchObject({ owner: 'opts', showsError: true });
  });

  it('reads labels from titles', () => {
    const layout = formLayout({
      maxIterations: z.number(),
      mode: z.string().meta(field('M.', { title: 'Input mode' })),
    });
    expect(placementsOf(layout.basic).map(({ name, label }) => ({ name, label }))).toEqual([
      { name: 'maxIterations', label: 'Max iterations' },
      { name: 'mode', label: 'Input mode' },
    ]);
  });
});

describe('isCustomized', () => {
  const object = z.object({
    on: z.boolean().default(true),
    name: z.string().optional(),
    list: z.array(z.string()).optional(),
    items: z.array(z.string()).default([]),
    channels: z.array(z.string()).default(['caller']),
  });

  it('counts a value of its own, not unset, a default, or an empty collection', () => {
    expect(isCustomized(z.string().optional(), undefined)).toBe(false);
    expect(isCustomized(z.string().optional(), UNSET)).toBe(false);
    expect(isCustomized(z.string().optional(), 'x')).toBe(true);
    expect(isCustomized(z.string().optional(), '')).toBe(true);
    expect(isCustomized(z.number().optional(), 0)).toBe(true);
    expect(isCustomized(z.boolean().default(true), true)).toBe(false);
    expect(isCustomized(z.boolean().default(true), false)).toBe(true);
    expect(isCustomized(TemplateSchema, '')).toBe(true);
  });

  it('looks inside objects and collections', () => {
    const prefaulted = object.prefault({});
    expect(isCustomized(prefaulted, {})).toBe(false);
    expect(isCustomized(prefaulted, { on: true, name: UNSET, list: [], items: [] })).toBe(false);
    expect(isCustomized(prefaulted, { on: false })).toBe(true);
    expect(isCustomized(prefaulted, { name: 'n' })).toBe(true);
    expect(isCustomized(prefaulted, { list: ['a'] })).toBe(true);
    // A collection emptied below its non-empty default differs from it.
    expect(isCustomized(prefaulted, { channels: [] })).toBe(true);
    expect(isCustomized(prefaulted, { channels: ['caller'] })).toBe(false);
    // An unknown key holds a value too.
    expect(isCustomized(prefaulted, { unknown: 1 })).toBe(true);
    expect(isCustomized(z.record(z.string(), z.string()).optional(), {})).toBe(false);
    expect(isCustomized(z.record(z.string(), z.string()).optional(), { a: '' })).toBe(true);
    expect(isCustomized(z.unknown(), null)).toBe(true);
    // An opaque JSON value counts once supplied, even `{}`: an empty JSON Schema is a choice.
    expect(isCustomized(JsonSchemaSchema.optional(), {})).toBe(true);
    expect(isCustomized(z.unknown(), {})).toBe(true);
    expect(isCustomized(z.json().optional(), [])).toBe(true);
    const schema = shape(NodeConfigSchemas.inference.shape.output)['schema']!;
    expect(isCustomized(schema, { jsonSchema: {} })).toBe(true);
    expect(isCustomized(schema, {})).toBe(false);
    expect(isCustomized(z.object({ a: z.array(z.number()) }), { a: [1, { b: 2 }] })).toBe(true);
  });

  it('compares defaults deeply', () => {
    const session = NodeConfigSchemas.inference.shape.session;
    expect(isCustomized(session, { policy: 'fresh' })).toBe(false);
    expect(isCustomized(session, { policy: 'resume-previous' })).toBe(true);
    const nested = z.object({ a: z.array(z.object({ b: z.number() })) }).default({ a: [{ b: 1 }] });
    expect(isCustomized(nested, { a: [{ b: 1 }] })).toBe(false);
    expect(isCustomized(nested, { a: [{ b: 2 }] })).toBe(true);
    expect(isCustomized(nested, { a: [{ b: 1 }, { b: 1 }] })).toBe(true);
    expect(isCustomized(nested, { a: [{ b: 1, c: 1 }] })).toBe(true);
    expect(isCustomized(nested, { a: { 0: { b: 1 } } })).toBe(true);
  });
});

describe('itemSummary', () => {
  const element = NodeConfigSchemas.mutate.shape.operations.element;

  it('names an item by its kind and its first short text or number, its path', () => {
    expect(itemSummary(element, { op: 'set', path: '/vars/a', value: {} })).toEqual({
      kind: 'set',
      detail: '/vars/a',
    });
    expect(itemSummary(element, { op: 'inject', position: 0, messages: [] })).toEqual({
      kind: 'inject',
      detail: '0',
    });
    expect(itemSummary(element, { op: 'set', path: '  ' })).toEqual({
      kind: 'set',
      detail: undefined,
    });
  });

  it('has nothing to say for anything but a tagged item', () => {
    expect(itemSummary(element, null)).toBeUndefined();
    expect(itemSummary(element, { path: '/x' })).toBeUndefined();
    expect(itemSummary(z.string(), 'x')).toBeUndefined();
    expect(itemSummary(z.union([z.string(), z.number()]), { a: 1 })).toBeUndefined();
    const literals = z.discriminatedUnion('kind', [z.object({ kind: z.literal('a') })]);
    expect(itemSummary(literals, { kind: 'a' })).toEqual({ kind: 'a', detail: undefined });
  });
});
