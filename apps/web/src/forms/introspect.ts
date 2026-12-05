/**
 * Zod 4 schema introspection for the schema-driven form renderer. It reads `schema._zod.def`, the
 * structural definition Zod keeps on every schema, and reduces it to the handful of field shapes the
 * renderer knows. Refinements (`superRefine`, `refine`) are not introspected; they surface as
 * validation messages through the resolver instead, as does the side of an intersection that only
 * refines (`shapedSide`). Introspection reads definitions and never parses, so none of them runs.
 */
import {
  ExpressionSchema,
  fieldMeta,
  JsonSchemaSchema,
  sameSchema,
  TemplateSchema,
} from '@graphgoblin/contracts';
import type { z } from 'zod';
import { UNSET } from './unset.js';

export type Schema = z.ZodType;

interface Def {
  type: string;
  innerType?: Schema;
  defaultValue?: unknown;
  shape?: Record<string, Schema>;
  element?: Schema;
  keyType?: Schema;
  valueType?: Schema;
  options?: Schema[];
  discriminator?: string;
  entries?: Record<string, string | number>;
  values?: unknown[];
  in?: Schema;
  left?: Schema;
  right?: Schema;
  checks?: { _zod: { def: CheckDef } }[];
}

interface CheckDef {
  check: string;
  format?: string;
  value?: number;
  inclusive?: boolean;
  minimum?: number;
  maximum?: number;
}

export function defOf(schema: Schema): Def {
  return schema._zod.def;
}

const WRAPPERS = new Set([
  'optional',
  'nullable',
  'readonly',
  'nonoptional',
  'catch',
  'default',
  'prefault',
]);

export interface Unwrapped {
  /** The schema under optional, default, prefault, and similar wrappers. */
  base: Schema;
  /** `undefined` is accepted: optional, or a default or prefault fills it in. */
  optional: boolean;
  /** The output default (`default`) or input default (`prefault`), when present. */
  defaultValue?: unknown;
  hasDefault: boolean;
}

export function unwrap(schema: Schema): Unwrapped {
  let current = schema;
  let optional = false;
  let hasDefault = false;
  let defaultValue: unknown;
  for (;;) {
    const def = defOf(current);
    if (def.type === 'pipe' && def.in) {
      current = def.in;
      continue;
    }
    if (!WRAPPERS.has(def.type) || !def.innerType) break;
    if (def.type === 'optional' || def.type === 'nullable') optional = true;
    if ((def.type === 'default' || def.type === 'prefault') && !hasDefault) {
      hasDefault = true;
      optional = true;
      defaultValue = structuredClone(def.defaultValue);
    }
    current = def.innerType;
  }
  return { base: current, optional, hasDefault, ...(hasDefault ? { defaultValue } : {}) };
}

/**
 * A schema's `.describe()` text: the outermost one along its wrapper chain (optional, default,
 * pipe input, and the like, down to the base), since `.describe()` may sit at any layer, as in
 * `z.string().default('').describe('Help').optional()`. Undefined when no layer has one.
 */
export function descriptionOf(schema: Schema): string | undefined {
  let current = schema;
  for (;;) {
    if (current.description !== undefined) return current.description;
    const def = defOf(current);
    if (def.type === 'pipe' && def.in) current = def.in;
    else if (WRAPPERS.has(def.type) && def.innerType) current = def.innerType;
    else return undefined;
  }
}

export type StringFormat = 'text' | 'template' | 'expression';

export type FieldShape =
  | { kind: 'string'; format: StringFormat; minLength?: number }
  | { kind: 'number'; integer: boolean; min?: number; max?: number; step?: number }
  | { kind: 'boolean' }
  | { kind: 'enum'; options: string[] }
  | { kind: 'literal'; value: unknown }
  | { kind: 'object'; shape: Record<string, Schema> }
  | { kind: 'array'; element: Schema; min?: number; max?: number }
  | { kind: 'record'; key: Schema; value: Schema }
  | { kind: 'union'; options: Schema[]; discriminator?: string }
  | { kind: 'json' };

/** A plain union of objects still has a useful tag when each option shares one literal field. */
function sharedLiteralDiscriminator(options: Schema[]): string | undefined {
  const first = options[0] ? shapeOf(options[0]) : undefined;
  if (!first || first.kind !== 'object') return undefined;
  for (const [key, candidate] of Object.entries(first.shape)) {
    if (shapeOf(candidate).kind !== 'literal') continue;
    if (
      options.every((option) => {
        const shape = shapeOf(option);
        if (shape.kind !== 'object') return false;
        const field = shape.shape[key];
        return field !== undefined && shapeOf(field).kind === 'literal';
      })
    )
      return key;
  }
  return undefined;
}

function checks(def: Def): CheckDef[] {
  return (def.checks ?? []).map((c) => c._zod.def);
}

/**
 * Whether a schema can only add issues: a bare `unknown` whose checks are all refinements
 * (`refine`, `superRefine`), so it accepts any value unchanged. An `overwrite` check or a
 * transform (a pipe) changes the value; any other type, or a wrapper, is not taken as refining.
 */
function onlyRefines(schema: Schema): boolean {
  const def = defOf(schema);
  return def.type === 'unknown' && checks(def).every((check) => check.check === 'custom');
}

/**
 * The side that shapes an intersection whose other side only refines (`onlyRefines`). Both sides
 * parse the same input, so contracts use one to check input as authored where the shaped side's
 * parse would change it: the Codex override keys (#429) are checked including a `__proto__` key
 * that the record's parse drops. Only the shape is taken from the shaped side; whether the field
 * is optional or has a default stays with the wrappers around the intersection, since Zod cannot
 * merge a default the shaped side fills in with the refining side's `undefined`. Any other
 * intersection has no side to draw, so its field stays JSON.
 */
function shapedSide(left: Schema, right: Schema): Schema | undefined {
  if (onlyRefines(right)) return left;
  if (onlyRefines(left)) return right;
  return undefined;
}

/**
 * Reduce a (base) schema to the field shape the renderer draws. Unknown shapes become JSON. The
 * shared Liquid, JSONata, and JSON Schema schemas are recognised through a field's own metadata
 * (`sameSchema`: `.meta()` copies a schema with the same definition).
 */
export function shapeOf(schema: Schema): FieldShape {
  const { base } = unwrap(schema);
  if (sameSchema(base, TemplateSchema)) return { kind: 'string', format: 'template' };
  if (sameSchema(base, ExpressionSchema)) {
    return { kind: 'string', format: 'expression', minLength: 1 };
  }
  if (sameSchema(base, JsonSchemaSchema)) return { kind: 'json' };
  const def = defOf(base);
  switch (def.type) {
    case 'string': {
      const min = checks(def).find((c) => c.check === 'min_length')?.minimum;
      return { kind: 'string', format: 'text', ...(min !== undefined ? { minLength: min } : {}) };
    }
    case 'number': {
      let min: number | undefined;
      let max: number | undefined;
      const integer = checks(def).some(
        (c) => c.check === 'number_format' && (c.format === 'safeint' || c.format === 'int32'),
      );
      let step: number | undefined;
      for (const c of checks(def)) {
        if (c.check === 'multiple_of') step = c.value;
        if (c.check === 'greater_than' && c.value !== undefined)
          min = c.inclusive ? c.value : c.value + (integer ? 1 : Number.EPSILON);
        if (c.check === 'less_than' && c.value !== undefined)
          max = c.inclusive ? c.value : c.value - (integer ? 1 : Number.EPSILON);
      }
      return {
        kind: 'number',
        integer,
        ...(step !== undefined ? { step } : {}),
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
      };
    }
    case 'boolean':
      return { kind: 'boolean' };
    case 'enum':
      return { kind: 'enum', options: Object.values(def.entries ?? {}).map(String) };
    case 'literal': {
      const values = def.values ?? [];
      if (values.length === 1) return { kind: 'literal', value: values[0] };
      return { kind: 'enum', options: values.map(String) };
    }
    case 'object':
      return { kind: 'object', shape: def.shape ?? {} };
    case 'array': {
      let min: number | undefined;
      let max: number | undefined;
      for (const c of checks(def)) {
        if (c.check === 'min_length') min = c.minimum;
        if (c.check === 'max_length') max = c.maximum;
      }
      return {
        kind: 'array',
        element: def.element as Schema,
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
      };
    }
    case 'record':
      return { kind: 'record', key: def.keyType as Schema, value: def.valueType as Schema };
    case 'intersection': {
      const shaped = shapedSide(def.left as Schema, def.right as Schema);
      return shaped ? shapeOf(shaped) : { kind: 'json' };
    }
    case 'union': {
      const discriminator = def.discriminator ?? sharedLiteralDiscriminator(def.options ?? []);
      return {
        kind: 'union',
        options: def.options ?? [],
        ...(discriminator ? { discriminator } : {}),
      };
    }
    default:
      return { kind: 'json' };
  }
}

/** A fresh value that satisfies the schema's shape as far as introspection allows. */
export function initialValue(schema: Schema): unknown {
  const unwrapped = unwrap(schema);
  if (unwrapped.hasDefault) return unwrapped.defaultValue;
  if (unwrapped.optional) return undefined;
  const shape = shapeOf(unwrapped.base);
  switch (shape.kind) {
    case 'string':
      return shape.format === 'expression' ? 'true' : '';
    case 'number':
      return shape.min !== undefined
        ? Math.max(shape.min, shape.integer ? 1 : 0)
        : shape.integer
          ? 1
          : 0;
    case 'boolean':
      return false;
    case 'enum':
      return shape.options[0];
    case 'literal':
      return shape.value;
    case 'object': {
      const out: Record<string, unknown> = {};
      for (const [key, field] of Object.entries(shape.shape)) {
        const unwrappedField = unwrap(field);
        if (!unwrappedField.optional) out[key] = initialValue(field);
      }
      return out;
    }
    case 'array':
      return Array.from({ length: shape.min ?? 0 }, () => initialValue(shape.element));
    case 'record':
      return {};
    case 'union':
      return shape.options[0] ? initialValue(shape.options[0]) : null;
    case 'json':
      return null;
  }
}

/** Bind a replacement without letting RHF resurrect omitted fields from the previous variant.
 * Opaque JSON and records stay authored; sentinels belong only to schema-bound object fields.
 */
export function withUnsetFields(schema: Schema, value: unknown): unknown {
  if (value === undefined) return UNSET;
  const shape = shapeOf(schema);
  if (shape.kind === 'union')
    return withUnsetFields(
      shape.options[matchOption(shape.options, value, shape.discriminator)]!,
      value,
    );
  if (shape.kind === 'array' && Array.isArray(value))
    return value.map((item) => withUnsetFields(shape.element, item));
  if (
    shape.kind !== 'object' ||
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  )
    return value;
  const record = value as Record<string, unknown>;
  return {
    ...record,
    ...Object.fromEntries(
      Object.entries(shape.shape).map(([key, child]) => [key, withUnsetFields(child, record[key])]),
    ),
  };
}

/** The discriminator value a discriminated-union option carries. */
export function discriminatorValue(option: Schema, discriminator: string): string {
  const shape = shapeOf(option);
  if (shape.kind !== 'object') return '';
  const field = shape.shape[discriminator];
  if (!field) return '';
  const fieldShape = shapeOf(field);
  return fieldShape.kind === 'literal' ? String(fieldShape.value) : '';
}

/** A short label for a union option, used in the variant picker. */
export function optionLabel(option: Schema, discriminator?: string): string {
  const title = fieldMeta(option).title;
  if (title) return title;
  if (discriminator) return discriminatorValue(option, discriminator);
  const shape = shapeOf(option);
  switch (shape.kind) {
    case 'literal':
      return String(shape.value);
    case 'string':
      return shape.format === 'text' ? 'text' : shape.format;
    case 'object':
      return Object.keys(shape.shape).join(', ') || 'object';
    default:
      return shape.kind;
  }
}

/**
 * Literal fields are the useful discriminator for a partially authored object union. Compare only
 * values that are present, so an incomplete branch stays selected while required text is edited.
 * `undefined` means a present literal contradicts this option.
 */
function partialLiteralScore(schema: Schema, value: unknown): number | undefined {
  const shape = shapeOf(schema);
  if (shape.kind === 'literal') return Object.is(shape.value, value) ? 1 : undefined;
  if (shape.kind === 'union') {
    const scores = shape.options
      .map((option) => partialLiteralScore(option, value))
      .filter((score): score is number => score !== undefined);
    return scores.length > 0 ? Math.max(...scores) : undefined;
  }
  if (
    shape.kind !== 'object' ||
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value)
  )
    return 0;

  let score = 0;
  for (const [key, child] of Object.entries(shape.shape)) {
    if (!Object.hasOwn(value, key)) continue;
    const childShape = shapeOf(child);
    if (
      childShape.kind !== 'literal' &&
      childShape.kind !== 'object' &&
      childShape.kind !== 'union'
    )
      continue;
    const childScore = partialLiteralScore(child, (value as Record<string, unknown>)[key]);
    if (childScore === undefined) return undefined;
    score += childScore;
  }
  return score;
}

/** A partial branch still needs its required literal selectors, such as enabled: false. */
function hasLiteralSelectors(schema: Schema, value: object): boolean {
  const shape = shapeOf(schema);
  if (shape.kind !== 'object') return true;
  return Object.entries(shape.shape).every(([key, child]) => {
    if (shapeOf(child).kind !== 'literal') return true;
    if (!Object.hasOwn(value, key)) return unwrap(child).optional;
    return partialLiteralScore(child, (value as Record<string, unknown>)[key]) !== undefined;
  });
}

/** Which option of a union the current value belongs to. Defaults to the first. */
export function matchOption(options: Schema[], value: unknown, discriminator?: string): number {
  if (discriminator) {
    const tag =
      typeof value === 'object' && value !== null
        ? (value as Record<string, unknown>)[discriminator]
        : undefined;
    const tagged = options
      .map((option, index) => ({ option, index }))
      .filter(({ option }) => discriminatorValue(option, discriminator) === tag);
    const exact = tagged.find(({ option }) => option.safeParse(value).success);
    if (exact) return exact.index;
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      const selected = tagged.filter(({ option }) => hasLiteralSelectors(option, value));
      const partial = selected
        .map(({ option, index }) => ({ index, score: partialLiteralScore(option, value) }))
        .filter(({ score }) => score !== undefined && score > 0)
        .sort((a, b) => b.score! - a.score!);
      if (partial[0]) return partial[0].index;
      if (selected[0]) return selected[0].index;
    }
    return tagged[0]?.index ?? 0;
  }
  const exact = options.findIndex((o) => o.safeParse(value).success);
  if (exact >= 0) return exact;
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const partial = options
      .map((option, index) => ({ option, index }))
      .filter(({ option }) => hasLiteralSelectors(option, value))
      .map(({ option, index }) => ({ index, score: partialLiteralScore(option, value) }))
      .filter(({ score }) => score !== undefined && score > 0)
      .sort((a, b) => b.score! - a.score!);
    if (partial[0]) return partial[0].index;
  }
  // Loose match by JavaScript type, so a half-typed value keeps its variant.
  const loose = options.findIndex((o) => {
    const shape = shapeOf(o);
    if (shape.kind === 'literal') return false;
    if (shape.kind === 'object') return typeof value === 'object' && value !== null;
    if (shape.kind === 'number') return typeof value === 'number';
    return shape.kind === 'string' && typeof value === 'string';
  });
  return Math.max(loose, 0);
}

/** "maxNodeVisits" to "Max node visits". */
export function humanize(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}
