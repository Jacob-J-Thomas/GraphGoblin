import { createContext, use } from 'react';
import { shapeOf } from '../introspect.js';
import { fieldMeta, useField, type FieldProps } from './shared.js';
import { StringControl } from './text.js';

/** Suggestions are assistance, never a second validation allowlist. */
export const VariableSuggestionsContext = createContext<readonly string[]>([]);

export function VariableField(props: FieldProps) {
  const variables = use(VariableSuggestionsContext);
  const pointer = fieldMeta(props.schema).control === 'variable-path';
  return (
    <SuggestedField
      {...props}
      suggestions={pointer ? variables.map((name) => `/vars/${name}`) : variables}
    />
  );
}

function SuggestedField({
  suggestions,
  ...props
}: FieldProps & { suggestions?: readonly string[] }) {
  const field = useField(props.name, 'typing');
  const shape = shapeOf(props.schema);
  if (shape.kind !== 'string') return null;
  return (
    <StringControl
      {...props}
      shape={shape}
      value={field.value}
      onChange={field.onChange}
      onBlur={field.onBlur}
      suggestions={suggestions}
    />
  );
}
