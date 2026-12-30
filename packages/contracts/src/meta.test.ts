import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  ExpressionSchema,
  DecisionConfigSchema,
  ClassifierAnswerConfigSchema,
  DecisionContextSchema,
  ModelSelectionSchema,
  EffortSelectionSchema,
  HarnessModelDefaultsSchema,
  InferenceConfigSchema,
  MutationListSchema,
  NodeConfigSchemas,
  NodeSchema,
  SubloopConfigSchema,
  TemplateSchema,
  field,
  fieldMeta,
  sameSchema,
} from './index.js';

/** The slice of a Zod 4 schema these tests walk. */
interface Walkable {
  _zod: {
    def: {
      type: string;
      innerType?: Walkable;
      in?: Walkable;
      shape?: Record<string, Walkable>;
      options?: Walkable[];
      element?: Walkable;
      valueType?: Walkable;
    };
    parent?: Walkable;
  };
}

/** Every schema reachable from `root`: wrappers, object fields, union options, items, values. */
function* schemasIn(root: Walkable, seen = new Set<Walkable>()): Generator<Walkable> {
  if (seen.has(root)) return;
  seen.add(root);
  yield root;
  const def = root._zod.def;
  const children = [
    def.innerType,
    def.in,
    def.element,
    def.valueType,
    ...Object.values(def.shape ?? {}),
    ...(def.options ?? []),
  ];
  for (const child of children) if (child) yield* schemasIn(child, seen);
}

const shapeOf = (schema: unknown) =>
  (schema as Walkable)._zod.def.shape as Record<string, z.ZodType>;

describe('field metadata', () => {
  it('marks JSON sections and typed prose without changing parsing or allowing undeclared shapes', () => {
    expect(fieldMeta(DecisionConfigSchema.options[2].shape.answer).jsonEditor).toBe(true);
    expect(fieldMeta(InferenceConfigSchema.shape.input).jsonEditor).toBe(true);
    expect(fieldMeta(InferenceConfigSchema.shape.capabilities).jsonEditor).toBe(true);
    const option = ClassifierAnswerConfigSchema.options[0].shape.options.element;
    expect(fieldMeta(option.shape.criteria).multiline).toBe(true);
    expect(option.shape.criteria.parse('line one\nline two')).toBe('line one\nline two');
    expect(DecisionContextSchema.shape.vars.parse(['undeclared'])).toEqual(['undeclared']);
    expect(DecisionContextSchema.shape.vars.safeParse(['bad slug!']).success).toBe(false);
    expect(fieldMeta(z.string().meta({ jsonEditor: 'yes', multiline: 1 }))).toEqual({});
  });
  it('registers catalog model and effort controls without changing optional field values', () => {
    const inference = InferenceConfigSchema.shape;
    const defaults = HarnessModelDefaultsSchema.shape;
    for (const fields of [inference, defaults]) {
      expect(fieldMeta(fields.model).control).toBe('model');
      expect(fieldMeta(fields.effort).control).toBe('effort');
      expect(fields.model.parse(undefined)).toBeUndefined();
      expect(fields.model.parse('unknown-model')).toBe('unknown-model');
      expect(fields.effort.parse('max')).toBe('max');
    }
    expect(fieldMeta(ModelSelectionSchema.options[1].shape.value).control).toBe('model');
    expect(fieldMeta(EffortSelectionSchema.options[1].shape.value).control).toBe('effort');
  });
  it('builds metadata from a description and options', () => {
    expect(field('What it is.')).toEqual({ description: 'What it is.' });
    expect(field('What it is.', { advanced: true, group: 'Limits' })).toEqual({
      description: 'What it is.',
      advanced: true,
      group: 'Limits',
    });
  });

  it('reads metadata at any layer of the wrapper chain, the outer layer winning', () => {
    const inner = z
      .string()
      .meta(field('Inner.', { group: 'A', advanced: true }))
      .optional();
    expect(fieldMeta(inner)).toEqual({ description: 'Inner.', group: 'A', advanced: true });
    const outer = z
      .string()
      .meta(field('Inner.', { group: 'A' }))
      .default('x')
      .meta(field('Outer.', { title: 'Shown' }));
    expect(fieldMeta(outer)).toEqual({ description: 'Outer.', group: 'A', title: 'Shown' });
    expect(fieldMeta(z.string().describe('Described.').optional())).toEqual({
      description: 'Described.',
    });
    const piped = z.string().meta(field('Piped.')).pipe(z.string());
    expect(fieldMeta(piped)).toEqual({ description: 'Piped.' });
    expect(fieldMeta(z.number())).toEqual({});
  });

  it('keeps only the keys of FieldMeta, with their types', () => {
    const schema = z.string().meta({
      description: 'Kept.',
      control: 'model',
      collapseItems: true,
      advanced: 'yes',
      group: 3,
      id: 'not-a-field-key',
      examples: ['x'],
    });
    expect(fieldMeta(schema)).toEqual({
      description: 'Kept.',
      control: 'model',
      collapseItems: true,
    });
  });

  it('inherits list metadata through checks: every mutation list collapses its items', () => {
    expect(fieldMeta(MutationListSchema).collapseItems).toBe(true);
    expect(fieldMeta(NodeConfigSchemas.mutate.shape.operations).collapseItems).toBe(true);
    expect(fieldMeta(InferenceConfigSchema.shape.input)).toMatchObject({
      collapseItems: true,
      context: true,
    });
  });

  it('marks the advanced fields and the basic ones of a split object', () => {
    const inference = InferenceConfigSchema.shape;
    expect(fieldMeta(inference.prompt).advanced).toBeUndefined();
    expect(fieldMeta(inference.timeoutSeconds)).toMatchObject({ advanced: true, group: 'Limits' });
    expect(fieldMeta(inference.model).control).toBe('model');
    const harness = shapeOf(inference.harnessOptions._zod.def.innerType);
    expect(fieldMeta(harness['sandbox']!).advanced).toBeUndefined();
    expect(fieldMeta(harness['approval']!).advanced).toBe(true);
    const input = shapeOf(SubloopConfigSchema.shape.input._zod.def.innerType);
    expect(fieldMeta(input['mode']!)).toMatchObject({ title: 'Input mode' });
  });

  it('describes every config field of every node kind', () => {
    for (const [kind, schema] of Object.entries(NodeConfigSchemas)) {
      const def = (schema as unknown as Walkable)._zod.def;
      for (const option of def.options ?? [schema as unknown as Walkable]) {
        const shape = option._zod.def.shape ?? {};
        for (const [key, child] of Object.entries(shape)) {
          if (key === 'type' || key === 'mode') continue; // the variant's tag, named by its table
          expect(fieldMeta(child as unknown as z.ZodType).description, `${kind}.${key}`).toEqual(
            expect.any(String),
          );
        }
      }
    }
  });

  it('only ever copies a schema with its definition: metadata never changes parsing', () => {
    let copies = 0;
    for (const schema of Object.values(NodeConfigSchemas)) {
      for (const node of schemasIn(schema as unknown as Walkable)) {
        if (z.globalRegistry.has(node as unknown as z.ZodType) && node._zod.parent) {
          copies += 1;
          // A copy made by `.meta()` shares its parent's definition; a check (`.min`, `.refine`)
          // would make a new one and is not metadata.
          expect(node._zod.def).toBe(node._zod.parent._zod.def);
        }
      }
    }
    expect(copies).toBeGreaterThan(60);
  });

  it('reaches z.toJSONSchema, so the reference and API documents can show it', () => {
    const json = z.toJSONSchema(NodeConfigSchemas.script, { io: 'input' }) as {
      properties: Record<string, Record<string, unknown>>;
    };
    expect(json.properties['command']).toMatchObject({ description: 'Program to run.' });
    expect(json.properties['env']).toMatchObject({ advanced: true, group: 'Process' });
  });
});

describe('script timeout', () => {
  const script = { id: 'task', kind: 'script', label: 'Task', config: { command: 'node' } };
  const inputSchema = (schema: z.ZodType) =>
    z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' });

  it('script node timeoutSeconds help states seconds and that expiry fails the run', () => {
    expect(inputSchema(NodeConfigSchemas.script).properties?.timeoutSeconds).toHaveProperty(
      'description',
      'Optional timeout in seconds. If it expires, the run fails.',
    );
  });

  it('script node timeoutSeconds remains optional', () => {
    expect(NodeSchema.parse(script).config).not.toHaveProperty('timeoutSeconds');
    const config = NodeConfigSchemas.script.parse({ ...script.config, timeoutSeconds: undefined });
    expect(config.timeoutSeconds).toBeUndefined();
    const input = inputSchema(NodeConfigSchemas.script);
    expect(input.required).not.toContain('timeoutSeconds');
    expect(input.properties?.timeoutSeconds).toMatchObject({
      type: 'integer',
      advanced: true,
      group: 'Process',
    });
    expect(input.properties?.timeoutSeconds).not.toHaveProperty('default');
  });

  it('script timeoutSeconds schema limits are unchanged', () => {
    for (const timeoutSeconds of [1, 86_400]) {
      const config = NodeConfigSchemas.script.parse({ ...script.config, timeoutSeconds });
      expect(config.timeoutSeconds).toBe(timeoutSeconds);
    }
    for (const timeoutSeconds of [0, -1, 1.5, 86_401]) {
      const result = NodeConfigSchemas.script.safeParse({ ...script.config, timeoutSeconds });
      expect(result.success, String(timeoutSeconds)).toBe(false);
    }
  });

  it('a script node rejects 86401 seconds at config.timeoutSeconds', () => {
    const result = NodeSchema.safeParse({
      ...script,
      config: { ...script.config, timeoutSeconds: 86_401 },
    });
    expect(result.error?.issues).toMatchObject([{ path: ['config', 'timeoutSeconds'] }]);
  });

  it('other node kinds keep their existing help text', () => {
    const { trigger, decision, inference, mutate, subloop, wait, heartbeat, exit } =
      NodeConfigSchemas;
    expect(inputSchema(inference).properties).toMatchObject({
      timeoutSeconds: { description: 'Optional watchdog; a timeout fails the run.' },
      harness: { description: 'Harness that runs the session.' },
    });
    const waits = inputSchema(wait).oneOf ?? [];
    for (const variant of waits) {
      expect(variant.properties?.timeoutSeconds).toMatchObject({
        description: 'Give up after this long.',
      });
    }
    const duration = waits.find((variant) => variant.properties?.seconds);
    expect(duration?.properties).toMatchObject({
      mode: { const: 'duration' },
      seconds: { description: 'How long to wait.' },
    });
    const manual = inputSchema(trigger).anyOf?.find((variant) => variant.properties?.inputSchema);
    expect(manual?.properties).toMatchObject({
      type: { const: 'manual' },
      inputSchema: { description: 'JSON Schema the manual input must satisfy.' },
    });
    const classifier = inputSchema(decision).oneOf?.find((variant) => variant.properties?.answer);
    expect(classifier?.properties).toMatchObject({
      kind: { const: 'classifier' },
      answer: { description: 'Classifier answer and stable ports.' },
    });
    expect(inputSchema(mutate).properties?.operations).toMatchObject({
      description:
        'Operations applied in order: set, delete, append-message, inject, truncate, drop, replace, redact, coerce.',
    });
    expect(inputSchema(subloop).properties?.output).toMatchObject({
      description: 'How the child result flows back into the parent thread.',
    });
    expect(inputSchema(heartbeat).properties?.maxBeats).toMatchObject({
      description: 'Stop after this many beats.',
    });
    expect(inputSchema(exit).properties?.outcome).toMatchObject({
      description:
        'Terminal outcome; Exhausted produces run status exhausted and preserves the return value.',
    });
  });

  it('no non-script node configuration exposes the new script timeout help', () => {
    for (const [kind, schema] of Object.entries(NodeConfigSchemas)) {
      if (kind === 'script') continue;
      const input = inputSchema(schema);
      expect(JSON.stringify(input), kind).not.toContain('If it expires, the run fails.');
    }
  });
});

describe('sameSchema', () => {
  it('sees through metadata copies, and only through them', () => {
    expect(sameSchema(TemplateSchema, TemplateSchema)).toBe(true);
    expect(sameSchema(TemplateSchema.meta(field('A template.')), TemplateSchema)).toBe(true);
    expect(sameSchema(TemplateSchema.describe('A template.'), TemplateSchema)).toBe(true);
    expect(sameSchema(TemplateSchema.max(10), TemplateSchema)).toBe(false);
    expect(sameSchema(TemplateSchema.optional(), TemplateSchema)).toBe(false);
    expect(sameSchema(ExpressionSchema, TemplateSchema)).toBe(false);
  });
});
