/**
 * The dispatcher and the structural fields (objects, arrays, records, unions). They render `Field`
 * for their children, so they live in one module with it: the field families they draw on are
 * imported, never the other way round.
 */
import {
  createElement,
  use,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';
import { useWatch } from 'react-hook-form';
import { Icon } from '../../components/icons/index.js';
import {
  Button,
  CHECKBOX_LABEL,
  Checkbox,
  Disclosure,
  Fieldset,
  FieldGroup,
  HelpText,
  Input,
  Label,
  Legend,
  RequiredMarker,
  Select,
} from '../../components/ui/index.js';
import { buttonStyles } from '../../components/ui/button.js';
import { cn } from '../../lib/utils.js';
import { useFormChange } from '../changes.js';
import { useCollectionIdentities, useDisclosureState, useDisclosureStore } from '../disclosures.js';
import { formLayout, sameJson } from '../layout.js';
import { ContextPanelContext, LayoutFields, ProblemBadge } from '../sections.js';
import { repathParseErrors, useParseErrors } from '../parse-errors.js';
import {
  discriminatorValue,
  humanize,
  initialValue,
  matchOption,
  optionLabel,
  shapeOf,
  unwrap,
  withUnsetFields,
  type FieldShape,
  type Schema,
} from '../introspect.js';
import { BooleanField, EnumField, LiteralField, NOT_SET } from './choice.js';
import { useCollectionFocus } from './collection.js';
import { JsonControl, JsonField, JsonSection } from './json.js';
import {
  FieldControlsContext,
  FieldIssueListContext,
  FieldOverridesContext,
  FieldLabelsContext,
  RecordValueIssueContext,
  UnionPickersContext,
  FieldError,
  FieldHelp,
  fieldMeta,
  joinPath,
  recordEntryIssues,
  useCollectionField,
  useField,
  useFieldControl,
  useFieldErrorMessage,
  useProblemCount,
  useReportHeldInput,
  type FieldControl,
  type FieldControls,
  type FieldOverrides,
  type FieldProps,
} from './shared.js';
import { NumberField, StringControl, StringField } from './text.js';
import { stripUnset } from '../unset.js';
import { FormEditReviewContext, ReorderablePathsContext } from '../edit-review.js';

/**
 * A field: the control registered under its metadata's `control` name (SchemaForm's `controls`),
 * else the default renderer for its shape.
 */
export function Field(props: FieldProps) {
  const controls = use(FieldControlsContext);
  const overrides = use(FieldOverridesContext);
  const labels = use(FieldLabelsContext);
  const label = Object.hasOwn(labels, props.name) ? labels[props.name] : undefined;
  const displayed = label === undefined ? props : { ...props, label };
  const Override = fieldOverrideFor(props.name, overrides);
  const name = fieldMeta(props.schema).control;
  // Only the registry's own entries: a name such as `toString` is not a registered control.
  const Control = name !== undefined && Object.hasOwn(controls, name) ? controls[name] : undefined;
  const content = createElement(Override ?? Control ?? DefaultField, displayed);
  return fieldMeta(props.schema).jsonEditor && !Override?.ownsJsonSection ? (
    <JsonSection {...displayed}>{content}</JsonSection>
  ) : (
    content
  );
}

function fieldOverrideFor(name: string, overrides: FieldOverrides): FieldControl | undefined {
  if (Object.hasOwn(overrides, name)) return overrides[name];
  const path = name.split('.');
  return Object.entries(overrides)
    .filter(([pattern]) => {
      const parts = pattern.split('.');
      return (
        parts.length === path.length &&
        parts.every((part, index) => part === '*' || part === path[index])
      );
    })
    .sort(([left], [right]) => {
      const fixed = (pattern: string) => pattern.split('.').filter((part) => part !== '*').length;
      return fixed(right) - fixed(left);
    })[0]?.[1];
}

/** The control registered under the field's metadata `control` name, if any (as `Field` finds it). */
function controlFor(controls: FieldControls, schema: Schema): FieldControl | undefined {
  const name = fieldMeta(schema).control;
  return name !== undefined && Object.hasOwn(controls, name) ? controls[name] : undefined;
}

/** The default renderer: dispatch on the schema's shape. */
export function DefaultField({ schema, name, label, bare }: FieldProps) {
  const shape = shapeOf(schema);
  switch (shape.kind) {
    case 'string':
      return <StringField schema={schema} name={name} label={label} shape={shape} />;
    case 'number':
      return <NumberField schema={schema} name={name} label={label} shape={shape} />;
    case 'boolean':
      return <BooleanField schema={schema} name={name} label={label} />;
    case 'enum':
      return <EnumField schema={schema} name={name} label={label} options={shape.options} />;
    case 'literal':
      return <LiteralField name={name} label={label} value={shape.value} />;
    case 'object':
      return (
        <ObjectField schema={schema} name={name} label={label} shape={shape.shape} bare={bare} />
      );
    case 'array':
      return <ArrayField schema={schema} name={name} label={label} shape={shape} />;
    case 'record':
      return <RecordField schema={schema} name={name} label={label} shape={shape} />;
    case 'union':
      return <UnionField schema={schema} name={name} label={label} shape={shape} bare={bare} />;
    case 'json':
      return <JsonField schema={schema} name={name} label={label} />;
  }
}

function ObjectBody({
  shape,
  name,
  skip,
  only,
  absentParent,
}: {
  shape: Record<string, Schema>;
  name: string;
  skip?: string | undefined;
  /** Draw only these keys (the object is absent and they are drawn without it). */
  only?: readonly string[] | undefined;
  absentParent?: FieldProps['absentParent'];
}) {
  const omitContext = use(ContextPanelContext);
  const fields =
    only === undefined
      ? shape
      : Object.fromEntries(Object.entries(shape).filter(([key]) => only.includes(key)));
  return (
    <LayoutFields
      layout={formLayout(fields, name, skip, omitContext)}
      keyPrefix={name}
      absentParent={absentParent}
      Field={Field}
    />
  );
}

/**
 * A group's frame: a bordered fieldset named by its legend, or, `bare` inside a frame that already
 * names it (a collapsible list item), a borderless one whose legend only assistive technology reads.
 */
function GroupFrame({
  name,
  label,
  bare,
  helpId,
  help,
  children,
}: {
  name: string;
  label: string;
  bare?: boolean | undefined;
  helpId?: string | undefined;
  help?: string | undefined;
  children: ReactNode;
}) {
  return (
    <Fieldset
      data-field={name}
      className={bare ? 'border-0 p-0' : undefined}
      aria-describedby={help !== undefined ? helpId : undefined}
    >
      <Legend className={bare ? 'sr-only' : undefined}>{label}</Legend>
      {helpId !== undefined ? <FieldHelp id={helpId} help={help} /> : null}
      {children}
    </Fieldset>
  );
}

function ObjectField({
  schema,
  name,
  label,
  shape,
  bare,
}: FieldProps & { shape: Record<string, Schema> }) {
  const field = useField(name, 'commit');
  const helpId = `${useId()}-help`;
  const controls = use(FieldControlsContext);
  const { optional, hasDefault, base } = unwrap(schema);
  const { help } = fieldMeta(schema);
  const removable = optional && !hasDefault;
  const missing = removable && (field.value === undefined || field.value === null);
  // Fields whose registered control is drawn even while this object is absent (#43's classifier).
  const standalone = removable
    ? Object.keys(shape).filter((key) => controlFor(controls, shape[key]!)?.drawsWithoutParent)
    : [];
  const parseErrors = useParseErrors();
  const change = useFormChange();
  if (missing && standalone.length === 0) {
    return (
      <div data-field={name}>
        <AddButton onClick={() => field.onChange(initialValue(base))}>
          Add {label.toLowerCase()}
        </AddButton>
      </div>
    );
  }
  // Absent with standalone fields: the same frame shows them and an Add for the rest, so adding
  // the object (by Add, or by choosing in such a field) keeps those fields' elements and focus.
  return (
    <GroupFrame name={name} label={label} bare={bare} helpId={helpId} help={help}>
      {removable && !missing ? (
        <div>
          <Button
            size="sm"
            variant="ghost"
            onClick={() =>
              // One step: the object and the unparsed text inside it go together.
              change({ path: name, kind: 'commit' }, () => {
                repathParseErrors(parseErrors, [{ from: name }]);
                field.onChange(undefined);
              })
            }
          >
            <Icon name="close" />
            Remove {label.toLowerCase()}
          </Button>
        </div>
      ) : null}
      <ObjectBody
        shape={shape}
        name={name}
        only={missing ? standalone : undefined}
        absentParent={
          missing ? { name, initial: initialValue(base) as Record<string, unknown> } : undefined
        }
      />
      {missing ? (
        <div>
          <AddButton onClick={() => field.onChange(initialValue(base))}>
            Add {label.toLowerCase()} options
          </AddButton>
        </div>
      ) : (
        <FieldError name={name} />
      )}
    </GroupFrame>
  );
}

/** Adds an item, an entry, or an optional group: a secondary button with a plus. */
function AddButton({ children, ...props }: ComponentProps<typeof Button>) {
  return (
    <Button size="sm" variant="secondary" {...props}>
      <Icon name="plus" />
      {children}
    </Button>
  );
}

/**
 * Removes one row of a collection: an icon button named for the row ("Remove args 2"), beside the
 * row's controls, so Tab reaches it after them, as it reads.
 */
function RemoveButton(props: { 'aria-label': string; onClick: () => void }) {
  return (
    <Button size="icon" variant="ghost" {...props}>
      <Icon name="close" />
    </Button>
  );
}

/**
 * One direction of a reorderable row (#629): its button where the row can move that way. At the
 * list's boundary it is a spacer of the button's own size that no pointer, key or screen reader
 * reaches, so a direction that disappears after a move leaves its place empty: Remove and the
 * row's other controls stay where they were and never slide under the pointer.
 */
function MoveSlot({
  direction,
  item,
  available,
  onMove,
}: {
  direction: 'up' | 'down';
  /** The row as its name reads: "routes 2". */
  item: string;
  /** Whether the row can move this way: not the first row up, nor the last row down. */
  available: boolean;
  onMove: () => void;
}) {
  const glyph = direction === 'up' ? '↑' : '↓';
  return available ? (
    <Button
      size="sm"
      variant="ghost"
      aria-label={`Move ${item} ${direction}`}
      data-move-slot={direction}
      onClick={onMove}
    >
      {glyph}
    </Button>
  ) : (
    <span
      aria-hidden="true"
      data-move-slot={direction}
      className={buttonStyles({ variant: 'ghost', size: 'sm', className: 'invisible' })}
    >
      {glyph}
    </span>
  );
}

/** One row of a collection, on a left rail: the row's fields, then its Remove button. */
const COLLECTION_ROW =
  'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-start gap-x-2 gap-y-1.5 border-l-2 border-default pl-3';

/** One collapsible row of a list (`collapseItems`), on the same rail; its header holds Remove. */
const COLLAPSIBLE_ROW = 'grid min-w-0 border-l-2 border-default pl-2';

function ArrayField({
  schema,
  name,
  label,
  shape,
}: FieldProps & { shape: Extract<FieldShape, { kind: 'array' }> }) {
  const field = useCollectionField(name);
  const { defaultValue } = unwrap(schema);
  const itemsOf = (value: unknown): unknown[] =>
    Array.isArray(value) ? value : Array.isArray(defaultValue) ? defaultValue : [];
  const items = itemsOf(field.value);
  const element = shapeOf(shape.element);
  const parseErrors = useParseErrors();
  const change = useFormChange();
  const reviewEdit = use(FormEditReviewContext);
  const focus = useCollectionFocus();
  const identities = useCollectionIdentities();
  const rowIds = identities.get(name, items.length);
  const reorderable = use(ReorderablePathsContext).includes(name);
  const move = (from: number, to: number) => {
    const current = itemsOf(field.read());
    const order = current.map((_, index) => index);
    order.splice(to, 0, order.splice(from, 1)[0]!);
    change({ path: name, kind: 'commit', collection: { type: 'move', from, to } }, () => {
      identities.move(name, from, to);
      repathParseErrors(
        parseErrors,
        current.map((_, index) => ({
          from: joinPath(name, index),
          to: joinPath(name, order.indexOf(index)),
        })),
      );
      field.onChange(order.map((index) => current[index]));
    });
    focus.announce(`Moved ${label.toLowerCase()} ${from + 1} to ${to + 1}`, to);
  };
  const [openedWith] = useState(() => new Set(rowIds));
  const { required, help, collapseItems } = fieldMeta(schema);
  const collapsible = collapseItems === true && element.kind === 'union';
  const disclosures = useDisclosureStore();
  const remove = (index: number) => {
    const current = itemsOf(field.read());
    // The row goes; the rows after it move up one, with their unparsed text and open state.
    const moves = current.slice(index).map((_, offset) => ({
      from: joinPath(name, index + offset),
      ...(offset === 0 ? {} : { to: joinPath(name, index + offset - 1) }),
    }));
    // One step: the row, and the unparsed text of the rows after it.
    reviewEdit(
      { type: 'remove', path: name, index, value: current.filter((_, i) => i !== index) },
      () => {
        change({ path: name, kind: 'commit', collection: { type: 'remove', index } }, () => {
          identities.remove(name, index);
          repathParseErrors(parseErrors, moves);
          field.onChange(current.filter((_, i) => i !== index));
        });
        focus.announce(`Removed ${label.toLowerCase()} ${index + 1}`);
      },
    );
  };
  const add = () => {
    const current = itemsOf(field.read());
    identities.add(name);
    field.onChange([...current, initialValue(shape.element)]);
    // An added item starts open, and stays open when the form remounts (an undo elsewhere).
    if (collapsible) disclosures.open(joinPath(name, current.length));
    focus.announce(`Added ${label.toLowerCase()} ${current.length + 1}`, current.length);
  };
  const rule =
    element.kind === 'enum'
      ? choicesRule(shape.min, shape.max, element.options.length)
      : itemsRule(shape.min, shape.max, items.length);
  const group = useGroupDescription(name, help, rule);

  if (element.kind === 'enum') {
    const toggle = (option: string, on: boolean) => {
      const current = itemsOf(field.read());
      const next = on ? [...current, option] : current.filter((v) => v !== option);
      field.onChange(next);
    };
    return (
      <EnumSetField
        name={name}
        label={label}
        required={required}
        help={help}
        rule={rule}
        group={group}
        options={element.options}
        chosen={items}
        toggle={toggle}
      />
    );
  }

  if (!Array.isArray(field.value) && Array.isArray(defaultValue) && defaultValue.length > 0) {
    // Item fields bind to paths inside the value; drawing them over a default the value does not
    // hold yet would make them validate `undefined`. Show the default and copy it on request.
    // The help still says what the list is for, as it does once the list is customized.
    return (
      <Fieldset
        data-field={name}
        aria-describedby={help !== undefined ? group.ids.help : undefined}
      >
        <Legend>{label}</Legend>
        <FieldHelp id={group.ids.help} help={help} />
        <p className="text-xs text-muted">
          Default: <code className="text-default">{JSON.stringify(defaultValue)}</code>
        </p>
        <div>
          <Button
            size="sm"
            variant="secondary"
            onClick={() => field.onChange(structuredClone(defaultValue))}
          >
            <Icon name="edit" />
            Customize {label.toLowerCase()}
          </Button>
        </div>
      </Fieldset>
    );
  }
  const canAdd = shape.max === undefined || items.length < shape.max;
  // A row holding a group of fields keeps Remove at its foot, after them; a row holding one
  // control keeps Remove beside that control (below the row's label).
  const compound = ['object', 'array', 'record', 'union'].includes(element.kind);
  return (
    <Fieldset ref={focus.ref} tabIndex={-1} data-field={name} aria-describedby={group.describedBy}>
      <GroupLegend label={label} required={required} />
      <GroupText group={group} help={help} rule={rule} />
      {items.map((_, index) => {
        const removeButton = (
          <RemoveButton
            aria-label={`Remove ${label.toLowerCase()} ${index + 1}`}
            onClick={() => remove(index)}
          />
        );
        return collapsible ? (
          <div
            key={rowIds[index]}
            data-collection-row={index}
            data-row-id={rowIds[index]}
            data-row-path={joinPath(name, index)}
            className={COLLAPSIBLE_ROW}
          >
            <CollapsibleItem
              element={shape.element}
              name={joinPath(name, index)}
              label={`${label} ${index + 1}`}
              defaultOpen={!openedWith.has(rowIds[index]!)}
              remove={removeButton}
            />
          </div>
        ) : (
          <div
            key={rowIds[index]}
            data-collection-row={index}
            data-row-id={rowIds[index]}
            data-row-path={joinPath(name, index)}
            className={COLLECTION_ROW}
          >
            <Field
              schema={shape.element}
              name={joinPath(name, index)}
              label={`${label} ${index + 1}`}
            />
            <div className={compound ? 'self-end grid gap-1' : 'mt-6'}>
              {reorderable ? (
                <>
                  <MoveSlot
                    direction="up"
                    item={`${label.toLowerCase()} ${index + 1}`}
                    available={index > 0}
                    onMove={() => move(index, index - 1)}
                  />
                  <MoveSlot
                    direction="down"
                    item={`${label.toLowerCase()} ${index + 1}`}
                    available={index < items.length - 1}
                    onMove={() => move(index, index + 1)}
                  />
                </>
              ) : null}
              {removeButton}
            </div>
          </div>
        );
      })}
      <div>
        <AddButton
          ref={focus.addRef}
          disabled={!canAdd}
          // At its maximum the group's rule says why, and what makes room (#629).
          aria-describedby={canAdd ? undefined : group.ids.rule}
          onClick={add}
        >
          Add {label.toLowerCase()}
        </AddButton>
      </div>
      <FieldError name={name} id={group.ids.error} />
      {focus.status}
    </Fieldset>
  );
}

/**
 * How many items a list needs, when it needs any: "At least 2 items." At or past its maximum
 * (#629) it also says why Add is unavailable and what makes room: "At most 3 items. Remove one to
 * add another." Below the maximum the limit adds no text.
 */
function itemsRule(
  min: number | undefined,
  max: number | undefined,
  count: number,
): string | undefined {
  const amount = (n: number) => `${n} ${n === 1 ? 'item' : 'items'}`;
  const parts = min !== undefined && min >= 1 ? [`At least ${amount(min)}.`] : [];
  if (max !== undefined && count >= max) {
    parts.push(`At most ${amount(max)}.`);
    // A list past its maximum (authored as JSON, say) keeps its items; Add needs this many fewer.
    const excess = count - max + 1;
    if (max >= 1) parts.push(`Remove ${excess === 1 ? 'one' : excess} to add another.`);
  }
  return parts.length === 0 ? undefined : parts.join(' ');
}

/**
 * How many members of an enum a set takes, when that limits the choice: "Choose at least 1.",
 * "Choose at most 2.", or both. A maximum of every member limits nothing.
 */
function choicesRule(min: number | undefined, max: number | undefined, count: number) {
  const parts = [
    ...(min !== undefined && min >= 1 ? [`at least ${min}`] : []),
    ...(max !== undefined && max < count ? [`at most ${max}`] : []),
  ];
  return parts.length === 0 ? undefined : `Choose ${parts.join(' and ')}.`;
}

/**
 * Ids for a group's (an array's, a record's, a set of choices') help, rule, and error text, and the
 * description that links them to the group. A group takes no `aria-required` (it is no form
 * control); its legend shows the marker and the rule says what it needs.
 */
function useGroupDescription(name: string, help: string | undefined, rule: string | undefined) {
  const id = useId();
  const message = useFieldErrorMessage(name);
  const ids = { help: `${id}-help`, rule: `${id}-rule`, error: `${id}-error` };
  const describedBy =
    cn(rule !== undefined && ids.rule, help !== undefined && ids.help, message && ids.error) ||
    undefined;
  return { ids, describedBy };
}

type GroupDescription = ReturnType<typeof useGroupDescription>;

/** A group's legend with the required marker after it (outside its accessible name). */
function GroupLegend({
  label,
  required,
  variant = 'group',
}: {
  label: string;
  required: boolean;
  variant?: 'group' | 'label';
}) {
  return (
    <Legend variant={variant}>
      {label}
      {required ? (
        <>
          {' '}
          <RequiredMarker />
        </>
      ) : null}
    </Legend>
  );
}

/** A group's rule ("At least 2 items.") and help, under its legend. */
function GroupText({
  group,
  help,
  rule,
}: {
  group: GroupDescription;
  help: string | undefined;
  rule: string | undefined;
}) {
  return (
    <>
      {rule === undefined ? null : <HelpText id={group.ids.rule}>{rule}</HelpText>}
      <FieldHelp id={group.ids.help} help={help} />
    </>
  );
}

/**
 * An array of enum members as a group of checkboxes, one per member, named by its legend and
 * described by its rule, help, and error text. The group, not each checkbox, is marked required.
 */
function EnumSetField({
  name,
  label,
  required,
  help,
  rule,
  group,
  options,
  chosen,
  toggle,
}: {
  name: string;
  label: string;
  required: boolean;
  help: string | undefined;
  rule: string | undefined;
  group: GroupDescription;
  options: string[];
  chosen: unknown[];
  toggle: (option: string, on: boolean) => void;
}) {
  return (
    <fieldset
      className="grid min-w-0 gap-1.5"
      data-field={name}
      aria-describedby={group.describedBy}
    >
      <GroupLegend label={label} required={required} variant="label" />
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        {options.map((option) => (
          <label key={option} className={cn(CHECKBOX_LABEL, 'font-mono text-sm font-medium')}>
            <Checkbox
              checked={chosen.includes(option)}
              onChange={(e) => toggle(option, e.target.checked)}
            />
            {option}
          </label>
        ))}
      </div>
      <GroupText group={group} help={help} rule={rule} />
      <FieldError name={name} id={group.ids.error} />
    </fieldset>
  );
}

function RecordField({
  schema,
  name,
  label,
  shape,
}: FieldProps & { shape: Extract<FieldShape, { kind: 'record' }> }) {
  const field = useCollectionField(name);
  const { optional } = unwrap(schema);
  const recordOf = (value: unknown): Record<string, unknown> =>
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  const record = recordOf(field.value);
  const entries = Object.entries(record);
  const currentEntries = () => Object.entries(recordOf(field.read()));
  const valueShape = shapeOf(shape.value);
  const parseErrors = useParseErrors();
  const change = useFormChange();
  const focus = useCollectionFocus();
  const [rowIds, setRowIds] = useState(() => new Map(entries.map(([key], i) => [key, i])));
  const nextIdRef = useRef(entries.length);
  const commit = (next: [string, unknown][]) =>
    field.onChange(next.length === 0 && optional ? undefined : Object.fromEntries(next));
  const rename = (oldKey: string, key: string): boolean => {
    if (key === UNHELD_RECORD_KEY) return false;
    const current = currentEntries();
    if (current.some(([existing]) => existing === key && existing !== oldKey)) return false;
    // Typing in the row's key input: the key changes with each keystroke, so the row names it.
    change({ path: `${name}#key${rowIds.get(oldKey)}`, kind: 'typing' }, () => {
      repathParseErrors(parseErrors, [
        { from: joinPath(name, oldKey), to: joinPath(name, key), exact: true },
      ]);
      commit(current.map((entry) => (entry[0] === oldKey ? [key, entry[1]] : entry)));
    });
    setRowIds((ids) => {
      const next = new Map(ids);
      const id = next.get(oldKey)!;
      next.delete(oldKey);
      next.set(key, id);
      return next;
    });
    return true;
  };
  // Typing in an entry's value: a field of its own, at `<record>.<key>`.
  const setValue = (index: number, key: string, value: unknown) =>
    change({ path: joinPath(name, key), kind: 'typing' }, () =>
      commit(currentEntries().map((entry, i) => (i === index ? [entry[0], value] : entry))),
    );
  const add = () => {
    const current = recordOf(field.read());
    const currentRows = Object.entries(current);
    let n = currentRows.length + 1;
    while (`key${n}` in current) n += 1;
    const key = `key${n}`;
    const id = nextIdRef.current++;
    setRowIds((ids) => new Map(ids).set(key, id));
    commit([...currentRows, [key, valueShape.kind === 'string' ? '' : initialValue(shape.value)]]);
    focus.announce(`Added ${label.toLowerCase()} ${key}`, currentRows.length);
  };
  const remove = (key: string) => {
    // One step: the entry and its unparsed text.
    change({ path: name, kind: 'commit' }, () => {
      repathParseErrors(parseErrors, [{ from: joinPath(name, key), exact: true }]);
      commit(currentEntries().filter(([existing]) => existing !== key));
    });
    setRowIds((ids) => {
      const next = new Map(ids);
      next.delete(key);
      return next;
    });
    focus.announce(`Removed ${label.toLowerCase()} ${key}`);
  };
  const { required, help } = fieldMeta(schema);
  const group = useGroupDescription(name, help, undefined);
  const issues = use(FieldIssueListContext);
  return (
    <Fieldset ref={focus.ref} tabIndex={-1} data-field={name} aria-describedby={group.describedBy}>
      <GroupLegend label={label} required={required} />
      <GroupText group={group} help={help} rule={undefined} />
      {entries.map(([key, value], index) => {
        const path = joinPath(name, key);
        // The entry's issues by raw segments: a sibling key "a.b" never takes member b of "a".
        const owned = recordEntryIssues(issues, name, key);
        const keyIssue = entryKeyIssue(shape, key, value, owned.exact);
        // Issues inside a value drawn as JSON are the value's: it shows the first (#521).
        const nested = recordValueKind(shape.value, path) === 'json' ? owned.nested : [];
        const valueIssue =
          keyIssue === undefined && owned.exact !== undefined
            ? owned.exact
            : nested[0] && `${nested[0].relative}: ${nested[0].message}`;
        return (
          <div key={rowIds.get(key)} data-collection-row={index} className={COLLECTION_ROW}>
            <RecordKey
              label={`${label} key ${index + 1}`}
              path={path}
              value={key}
              issue={keyIssue}
              rename={(next) => rename(key, next)}
              otherKeys={entries.filter(([other]) => other !== key).map(([other]) => other)}
              announce={(message) => focus.announce(message, undefined, false)}
            />
            {/* Beside the key, and before the value in the reading and Tab order. */}
            <div className="col-start-2 row-start-1 mt-6">
              <RemoveButton
                aria-label={`Remove ${label.toLowerCase()} ${key}`}
                onClick={() => remove(key)}
              />
            </div>
            {/* The value is a field of its own at `<record>.<key>`: its marker, help, error, and
                unparsed JSON all follow that path, so a rename or removal moves them with the row.
                An issue there about the key is the key's, not the value's. The issues inside a
                JSON value are listed, as data, for an issue's link to find its owner
                (`focusIssuePath`). */}
            <div
              className="col-span-2 col-start-1 row-start-2 min-w-0"
              data-value-issues={
                nested.length > 0 ? JSON.stringify(nested.map((issue) => issue.path)) : undefined
              }
            >
              <RecordValueIssueContext value={{ name: path, message: valueIssue }}>
                <RecordValue
                  schema={shape.value}
                  name={path}
                  label={`${label} value ${index + 1}`}
                  value={value}
                  onChange={(next) => setValue(index, key, next)}
                  validateValue={(next) => entryValueRefusal(schema, shape, key, next)}
                />
              </RecordValueIssueContext>
            </div>
          </div>
        );
      })}
      <div>
        <AddButton ref={focus.addRef} onClick={add}>
          Add entry
        </AddButton>
      </div>
      <FieldError name={name} id={group.ids.error} />
      {focus.status}
    </Fieldset>
  );
}

/**
 * One record entry's value, drawn by the same field renderers as any other field over the value
 * the record hands it: a string as an input or a template or expression editor, anything else as
 * JSON, which holds a parsed value `validateValue` refuses (`entryValueRefusal`). Its visible
 * caption is "Value"; its accessible name says which record and row.
 */
function RecordValue({
  schema,
  name,
  label,
  value,
  onChange,
  validateValue,
}: {
  schema: Schema;
  name: string;
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  validateValue: (value: unknown) => string | undefined;
}) {
  const shape = shapeOf(schema);
  const kind = recordValueKind(schema, name);
  return shape.kind === 'string' ? (
    <StringControl
      schema={schema}
      shape={shape}
      name={name}
      label={label}
      caption="Value"
      value={value}
      onChange={onChange}
    />
  ) : kind === 'object' ? (
    <Field schema={schema} name={name} label={label} />
  ) : (
    <JsonControl
      schema={schema}
      name={name}
      label={label}
      caption="Value"
      value={value}
      onChange={onChange}
      validateValue={validateValue}
    />
  );
}

/**
 * How `RecordValue` draws an entry's value at `name`: a string control, the fields of a harness's
 * defaults, or a JSON editor, whose value shows the issues inside it (#521).
 */
function recordValueKind(schema: Schema, name: string): 'string' | 'object' | 'json' {
  const shape = shapeOf(schema);
  if (shape.kind === 'string') return 'string';
  return shape.kind === 'object' && /(?:^|\.)defaults\.byHarness\.[^.]+$/.test(name)
    ? 'object'
    : 'json';
}

/**
 * Why a record entry's value, parsed from its JSON, is held rather than taken (#429): the form
 * would not keep it as authored, and its schema refuses it. The form keeps values by assignment
 * (react-hook-form's copies, `stripUnset`), which loses a member named `__proto__` that JSON parses
 * as an own member. Taken, such a value would be reported narrowed: the schema would never see the
 * member it refuses, and a save would drop it unseen. Held, its text stays as typed with the
 * messages for this entry alone, so other entries cannot mask them: a member inside the value by
 * its path from the value, an issue about the entry's key as its Key shows it (a check of the
 * record's keys, such as the Codex override keys', stops at the key before the value; once the key
 * is corrected, the held value's message names its member). A key the record's key schema refuses
 * leaves its value unchecked (Zod's `invalid_key`), so the value schema decides then. A schema
 * that names no rule for it (a declared variable's JSON Schema, whose record parse skips the
 * member, #527) still has it held: the message names the member by its path from the value
 * (`UNHELD_MEMBER_MESSAGE`). Any other value is taken as before, its issues shown through the
 * form's own validation: one the form keeps as authored, and one its schema accepts.
 */
function entryValueRefusal(
  schema: Schema,
  shape: Extract<FieldShape, { kind: 'record' }>,
  key: string,
  value: unknown,
): string | undefined {
  if (sameJson(stripUnset(value), value)) return undefined;
  const inside = (path: readonly PropertyKey[], message: string) =>
    path.length > 0 ? `${path.map(String).join('.')}: ${message}` : message;
  // Every issue is at the entry's key, or below it in the value.
  const refusal = !shape.key.safeParse(key).success
    ? shape.value
        .safeParse(value)
        .error?.issues.map(({ path, message }) => inside(path, message))
        .join('; ')
    : schema
        .safeParse({ [key]: value })
        .error?.issues.map(({ path, message }) =>
          path.length === 1 && entryKeyIssue(shape, key, value, message) !== undefined
            ? `Key "${key}": ${message}`
            : inside(path.slice(1), message),
        )
        .join('; ');
  if (refusal) return refusal;
  const member = unheldMemberPath(value);
  return member === undefined ? undefined : inside(member, UNHELD_MEMBER_MESSAGE);
}

/** Why a value with an own member named `UNHELD_RECORD_KEY` is held when its schema names no rule. */
const UNHELD_MEMBER_MESSAGE = 'This member name cannot be saved. Rename or remove it.';

/**
 * The path, from a parsed JSON value, of its first own member named `UNHELD_RECORD_KEY` (#527),
 * depth first in document order, through array items and objects' own entries only: a string
 * that mentions the name, an inherited property, and other names (`constructor`, `prototype`)
 * are not such a member. Each member is read from its own entry, never by name, so the walk
 * never reaches the object's prototype.
 */
function unheldMemberPath(value: unknown, prefix: readonly string[] = []): string[] | undefined {
  const children: [string, unknown][] = Array.isArray(value)
    ? value.map((item: unknown, index) => [String(index), item])
    : typeof value === 'object' && value !== null
      ? Object.entries(value)
      : [];
  for (const [key, child] of children) {
    const path = [...prefix, key];
    if (!Array.isArray(value) && key === UNHELD_RECORD_KEY) return path;
    const found = unheldMemberPath(child, path);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The message of the schema issue at a record entry's own path when it is about the entry's key
 * rather than its value; the key shows it, and the value, at that same path, does not. Zod reports
 * a key the record's key schema refuses there (`invalid_key`), without checking the value. An issue
 * there that the value schema does not raise for this value comes from a check of the record's
 * keys beside it, such as the Codex override keys' (#429): it refuses the entry for its key too.
 * Only an issue the value schema raises is the value's.
 */
function entryKeyIssue(
  shape: Extract<FieldShape, { kind: 'record' }>,
  key: string,
  value: unknown,
  message: string | undefined,
): string | undefined {
  if (message === undefined) return undefined;
  const keyRefused = !shape.key.safeParse(key).success;
  return keyRefused || shape.value.safeParse(stripUnset(value)).success ? message : undefined;
}

/**
 * The one name a record entry cannot take. Zod's record parse skips a member named `__proto__`,
 * and the form's record value does not keep it as an entry, so renaming an entry to it would drop
 * the entry without a word (#429). A rename to it is refused, like a duplicate's: the Key keeps the
 * text and says so, and the entry keeps its last key and value until the Key holds another name.
 */
const UNHELD_RECORD_KEY = '__proto__';

/**
 * A record entry's key. A rejected rename (a key another entry has, or `UNHELD_RECORD_KEY`) keeps
 * its draft text while the record keeps its committed entries. Only the Key holds that text (not
 * the form, the draft or the editor's `fieldErrors`), so it reports it as held input while it
 * shows (`useReportHeldInput`, #666), until it is corrected, returned to its key, reverted on blur
 * as a duplicate, or unmounted with its row or form. A schema issue about the committed
 * key (`issue`, see `entryKeyIssue`) shows under it, naming the key, and marks it invalid; the key
 * keeps its text as typed. Each problem is announced once as it appears, through the collection's
 * polite status, not again while typing goes on; `data-key-issue` lets an issue's link focus the
 * key (`focusIssuePath`).
 */
function RecordKey({
  label,
  path,
  value,
  issue,
  rename,
  otherKeys,
  announce,
}: {
  label: string;
  path: string;
  value: string;
  issue: string | undefined;
  rename: (next: string) => boolean;
  otherKeys: string[];
  announce: (message: string) => void;
}) {
  const id = useId();
  const inputId = `${id}-key`;
  const [text, setText] = useState(value);
  const duplicate = otherKeys.includes(text);
  const unheld = text === UNHELD_RECORD_KEY;
  // A refused rename shows text the record has not taken, kept here alone: report it as held
  // input while it shows, so the editor's save status does not claim it saved (#666).
  useReportHeldInput(text !== value && (duplicate || unheld));
  const error = duplicate
    ? `Key "${text}" already exists. Choose a unique key.`
    : unheld
      ? `Key "${text}" can't be used. The entry keeps its key "${value}" until you choose another.`
      : issue === undefined
        ? undefined
        : `Key "${value}": ${issue}`;
  // Announced as it appears: the short collision notice, or the other messages in full.
  const announcement = duplicate ? `Key "${text}" already exists` : error;
  // The problem itself, without the key's text, so typing while it lasts announces nothing new.
  const problem = duplicate
    ? 'duplicate'
    : unheld
      ? 'unheld'
      : issue === undefined
        ? undefined
        : `issue: ${issue}`;
  const announcedRef = useRef(problem);
  useEffect(() => {
    if (announcement !== undefined && problem !== announcedRef.current) announce(announcement);
    announcedRef.current = problem;
  }, [announcement, problem, announce]);
  return (
    <FieldGroup data-key-issue={issue === undefined ? undefined : path}>
      {/* A short caption over the key; the input's accessible name says which record and row. */}
      <Label htmlFor={inputId}>Key</Label>
      <Input
        id={inputId}
        aria-label={label}
        className="font-mono text-sm"
        value={text}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? id : undefined}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          rename(next);
        }}
        onBlur={() => {
          // Only a colliding key reverts; a key the schema refuses, or `__proto__`, stays as typed.
          if (duplicate) {
            setText(value);
            announce(`Reverted key to "${value}": "${text}" already exists`);
          } else if (text !== value) {
            rename(text);
          }
        }}
      />
      {error ? (
        <HelpText id={id} tone="bad">
          {error}
        </HelpText>
      ) : null}
    </FieldGroup>
  );
}

function UnionField({
  schema,
  name,
  label,
  shape,
  bare,
}: FieldProps & { shape: Extract<FieldShape, { kind: 'union' }> }) {
  const field = useField(name, 'commit');
  const id = useId();
  const parseErrors = useParseErrors();
  const change = useFormChange();
  const reviewEdit = use(FormEditReviewContext);
  const { optional, hasDefault, defaultValue } = unwrap(schema);
  const value: unknown = field.value === undefined && hasDefault ? defaultValue : field.value;
  const unset = value === undefined;
  const Picker = use(UnionPickersContext)[name];
  const index = (Picker?.matchOption ?? matchOption)(shape.options, value, shape.discriminator);
  const option = shape.options[index] as Schema;
  const optionShape = shapeOf(option);
  const tags = shape.options.map((candidate) =>
    shape.discriminator ? discriminatorValue(candidate, shape.discriminator) : '',
  );
  const uniqueTags = shape.discriminator !== undefined && new Set(tags).size === tags.length;
  const pickerOptions = shape.options.map((candidate, index) => ({
    value: uniqueTags ? tags[index]! : String(index),
    label: optionLabel(candidate, shape.discriminator),
    schema: candidate,
  }));
  const selectedValue = !unset ? pickerOptions[index]?.value : undefined;
  const chooseVariant = (selected: string | undefined) => {
    const chosen =
      selected === undefined
        ? undefined
        : pickerOptions.findIndex((candidate) => candidate.value === selected);
    if (chosen === -1 || selected === selectedValue || (unset && selected === undefined)) return;
    const next = chosen === undefined ? undefined : initialValue(shape.options[chosen] as Schema);
    reviewEdit({ type: 'variant', path: name, value: next }, (replacement, keep, moves = []) => {
      change({ path: name, kind: 'commit' }, () => {
        repathParseErrors(
          parseErrors,
          keep === undefined
            ? [{ from: name }]
            : Object.keys(parseErrors.errors ?? {})
                .filter((path) => !keep.some((key) => path === key || path.startsWith(`${key}.`)))
                .map((from) => {
                  const move = moves.find(
                    ({ from: path }) => from === path || from.startsWith(`${path}.`),
                  );
                  return {
                    from,
                    ...(move ? { to: move.to + from.slice(move.from.length) } : {}),
                    exact: true,
                  };
                }),
        );
        field.onChange(
          chosen === undefined
            ? undefined
            : withUnsetFields(shape.options[chosen] as Schema, replacement),
        );
      });
    });
  };
  // The variant picker is the union's own control: it carries the marker, the help, and the error.
  const { required, help } = fieldMeta(schema);
  const { control, helpId, errorId } = useFieldControl(name, id, {
    help: help !== undefined,
    required,
  });
  const pickerDrawsHelp = Picker?.drawsHelp === true;
  return (
    <GroupFrame name={name} label={label} bare={bare}>
      <FieldGroup>
        {Picker ? (
          <Picker
            name={name}
            label={label}
            options={pickerOptions}
            value={selectedValue}
            onChange={chooseVariant}
            required={required}
            describedBy={control['aria-describedby']}
            invalid={control['aria-invalid'] === true}
            {...(pickerDrawsHelp ? { help, helpId } : {})}
          />
        ) : (
          <>
            <Label htmlFor={id} required={required}>
              {uniqueTags && shape.discriminator ? humanize(shape.discriminator) : 'Kind'}
            </Label>
            <Select
              {...control}
              value={unset ? '' : String(index)}
              onChange={(e) =>
                chooseVariant(
                  e.target.value === '' ? undefined : pickerOptions[Number(e.target.value)]?.value,
                )
              }
            >
              {optional && !hasDefault ? <option value="">{NOT_SET}</option> : null}
              {shape.options.map((o, i) => (
                <option key={i} value={i}>
                  {optionLabel(o, shape.discriminator)}
                </option>
              ))}
            </Select>
          </>
        )}
        {pickerDrawsHelp ? null : <FieldHelp id={helpId} help={help} />}
      </FieldGroup>
      {unset ? null : optionShape.kind === 'object' ? (
        <ObjectBody key={index} shape={optionShape.shape} name={name} skip={shape.discriminator} />
      ) : optionShape.kind === 'literal' ? null : (
        <Field key={index} schema={option} name={name} label="Value" />
      )}
      <FieldError name={name} id={errorId} />
    </GroupFrame>
  );
}

/**
 * The one-line summary of a list item of a discriminated union: its kind (the tag's value) and its
 * path, or whatever its first short text says ("set /vars/topic", "drop messages").
 */
export function itemSummary(
  element: Schema,
  value: unknown,
): { kind: string; detail: string | undefined } | undefined {
  const shape = shapeOf(element);
  if (shape.kind !== 'union' || !shape.discriminator) return undefined;
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  const kind = record[shape.discriminator];
  if (typeof kind !== 'string') return undefined;
  const option = shapeOf(shape.options[matchOption(shape.options, value, shape.discriminator)]!);
  const keys = option.kind === 'object' ? Object.keys(option.shape) : [];
  const detail = keys
    .filter((key) => key !== shape.discriminator)
    .map((key) => record[key])
    .find(
      (item): item is string | number =>
        (typeof item === 'string' && item.trim() !== '') || typeof item === 'number',
    );
  return { kind, detail: detail === undefined ? undefined : String(detail) };
}

/**
 * One item of a list whose items collapse (`collapseItems`): a disclosure whose header names the
 * item, summarises it (its kind and path), and flags its problems while it is collapsed, with the
 * item's Remove button beside it. Items there when the form opened start collapsed; added ones
 * start open.
 */
function CollapsibleItem({
  element,
  name,
  label,
  defaultOpen,
  remove,
}: {
  element: Schema;
  name: string;
  label: string;
  defaultOpen: boolean;
  remove: ReactNode;
}) {
  const value: unknown = useWatch({ name });
  const summary = itemSummary(element, stripUnset(value));
  const problems = useProblemCount([name]);
  // The path resolves to a stable row id, so a removal and history travel keep its own state.
  const state = useDisclosureState(name, defaultOpen);
  return (
    <Disclosure
      variant="row"
      {...state}
      label={<span className="font-medium">{label}</span>}
      summary={
        <>
          {summary ? (
            <span className="flex min-w-0 items-baseline gap-1.5 font-mono text-xs">
              <code className="rounded-sm bg-surface-sunken px-1 text-default">{summary.kind}</code>
              {summary.detail === undefined ? null : (
                <>
                  {' '}
                  <span className="min-w-0 truncate text-muted">{summary.detail}</span>
                </>
              )}
            </span>
          ) : null}{' '}
          <ProblemBadge count={problems} />
        </>
      }
      actions={remove}
    >
      <Field schema={element} name={name} label={label} bare />
    </Disclosure>
  );
}
