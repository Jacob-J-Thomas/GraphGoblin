import { useId } from 'react';
import { FieldGroup, HelpText, Label, Select } from '../components/ui/index.js';
import type { UnionPickerProps } from '../forms/fields.js';
import { discriminatorValue, matchOption, type Schema } from '../forms/introspect.js';

const TYPES = [
  {
    value: 'manual',
    label: 'Manual',
    description: 'Start a run yourself from the web app, API or MCP.',
  },
  { value: 'cron', label: 'Cron', description: 'Start on a schedule in your chosen time zone.' },
  {
    value: 'poll',
    label: 'Poll',
    description: 'Check a probe at an interval and start when its condition is true.',
  },
  {
    value: 'event',
    label: 'Event',
    description: 'Start when GraphGoblin receives a matching inbound event.',
  },
  {
    value: 'webhook',
    label: 'Webhook',
    description: 'Start from an HTTP POST request.',
  },
] as const;

/** Presentation only: configured entries keep their enabled control; inactive entries need no placeholders. */
export function TriggerTypePicker({ options, value, onChange }: UnionPickerProps) {
  const id = useId();
  const variants = options.map((option) => ({
    ...option,
    type: option.schema ? discriminatorValue(option.schema, 'type') : undefined,
    inactive: option.schema ? discriminatorValue(option.schema, 'enabled') === 'false' : false,
  }));
  const selected = variants.find((option) => option.value === value);
  const type = TYPES.find((candidate) => candidate.value === selected?.type);
  const poll = type?.value === 'poll';
  return (
    <div className="grid gap-field">
      <FieldGroup>
        <Label htmlFor={id} required>
          Trigger type
        </Label>
        <Select
          id={id}
          aria-required="true"
          aria-describedby={[
            `${id}-help`,
            ...(selected?.inactive ? [`${id}-inactive-help`] : []),
            ...(poll ? [`${id}-poll-help`, `${id}-poll-runtime`] : []),
          ].join(' ')}
          value={type ? `${type.value}${selected?.inactive ? '-inactive' : ''}` : ''}
          onChange={(event) => {
            const next = variants.find(
              (option) =>
                `${option.type}${option.inactive ? '-inactive' : ''}` === event.target.value,
            );
            if (next && next.value !== value) onChange(next.value);
          }}
        >
          {TYPES.flatMap((candidate) =>
            [false, true].flatMap((inactive) =>
              variants.some(
                (option) => option.type === candidate.value && option.inactive === inactive,
              )
                ? [
                    <option
                      key={`${candidate.value}-${inactive}`}
                      value={`${candidate.value}${inactive ? '-inactive' : ''}`}
                    >
                      {candidate.label}
                      {inactive ? ' (inactive)' : ''}
                    </option>,
                  ]
                : [],
            ),
          )}
        </Select>
        <HelpText id={`${id}-help`}>{type?.description}</HelpText>
        {selected?.inactive ? (
          <HelpText id={`${id}-inactive-help`}>
            This entry stays inactive until you choose its configured trigger type and complete the
            required fields.
          </HelpText>
        ) : null}
        {poll ? (
          <>
            <HelpText id={`${id}-poll-help`}>
              With Items configured, leave Whole-probe dedupe key empty and use Per-item dedupe key.
            </HelpText>
            <HelpText id={`${id}-poll-runtime`}>
              Poll probes run on the GraphGoblin server. For GitHub polls, gh must be installed and
              authenticated there; the browser does not call GitHub.
            </HelpText>
          </>
        ) : null}
      </FieldGroup>
    </div>
  );
}

/** A complete paused webhook keeps its Enabled control; unfinished entries stay inactive. */
TriggerTypePicker.matchOption = (
  options: Schema[],
  value: unknown,
  discriminator?: string,
): number => {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const config = value as Record<string, unknown>;
    if (
      config['type'] === 'webhook' &&
      config['enabled'] === false &&
      ['authentication', 'body', 'eventType'].every((key) => config[key] !== undefined)
    ) {
      const configured = options.findIndex(
        (option) =>
          discriminatorValue(option, 'type') === 'webhook' &&
          discriminatorValue(option, 'enabled') !== 'false' &&
          option.safeParse(value).success,
      );
      if (configured >= 0) return configured;
    }
  }
  return matchOption(options, value, discriminator);
};

/** Native selects share the schema form's commit, focus and undo handling. */
function WebhookPicker({
  name,
  options,
  value,
  onChange,
  required,
  describedBy,
  invalid,
  label,
}: UnionPickerProps) {
  const id = useId();
  return (
    <div data-field={`${name}.${name === 'authentication' ? 'message' : 'source'}`}>
      <Label htmlFor={id} required={required}>
        {label}
      </Label>
      <Select
        id={id}
        value={value ?? ''}
        onChange={(event) => onChange(event.target.value)}
        aria-required={required}
        aria-describedby={describedBy}
        aria-invalid={invalid}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </div>
  );
}
export function WebhookAuthenticationPicker(props: UnionPickerProps) {
  return <WebhookPicker {...props} label="Authentication recipe" />;
}
export function WebhookEventTypePicker(props: UnionPickerProps) {
  return <WebhookPicker {...props} label="Event type source" />;
}
