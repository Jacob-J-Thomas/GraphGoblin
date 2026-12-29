import { createRef } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Icon } from '../icons/index.js';
import { ellipsize } from './ellipsis.js';
import {
  Badge,
  Button,
  buttonStyles,
  Card,
  Checkbox,
  CHECKBOX_LABEL,
  FIELD_ROW,
  FieldGroup,
  FieldRow,
  HelpText,
  Input,
  Label,
  Select,
  Table,
  Td,
  Textarea,
  Th,
} from './index.js';

describe('Button', () => {
  it('is a plain button by default with the primary look', async () => {
    const onClick = vi.fn();
    render(<Button onClick={onClick}>Publish</Button>);
    const button = screen.getByRole('button', { name: 'Publish' });
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toHaveClass('bg-accent', 'text-on-accent', 'shadow-ledge-accent', 'h-9');
    await userEvent.setup().click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('applies each variant and size, keeps a submit type, and merges classes', () => {
    render(
      <>
        <Button variant="secondary" size="sm">
          Secondary
        </Button>
        <Button variant="outline">Outline</Button>
        <Button variant="destructive" type="submit" className="mt-3">
          Destructive
        </Button>
        <Button variant="ghost" size="icon" aria-label="Close" />
        <Button disabled>Disabled</Button>
      </>,
    );
    expect(screen.getByRole('button', { name: 'Secondary' })).toHaveClass(
      'bg-surface-control',
      'h-8',
    );
    expect(screen.getByRole('button', { name: 'Outline' })).toHaveClass('bg-surface-raised');
    const destructive = screen.getByRole('button', { name: 'Destructive' });
    expect(destructive).toHaveClass('bg-danger', 'text-on-danger', 'mt-3');
    expect(destructive).toHaveAttribute('type', 'submit');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveClass('bg-transparent', 'size-8');
    expect(screen.getByRole('button', { name: 'Disabled' })).toBeDisabled();
  });

  it('lends its look to a link that sits among buttons', () => {
    render(
      <a href="/runs/new" className={buttonStyles({ variant: 'outline', className: 'ml-2' })}>
        New run
      </a>,
    );
    expect(screen.getByRole('link', { name: 'New run' })).toHaveClass(
      'bg-surface-raised',
      'h-9',
      'ml-2',
    );
    expect(buttonStyles()).toContain('bg-accent');
  });

  it('stays within its container: an overlong label ends in an ellipsis, named in full', () => {
    const long = 'long action '.repeat(45).trim();
    render(
      <Button>
        <Icon name="send" /> {long}
      </Button>,
    );
    const button = screen.getByRole('button', { name: long });
    expect(button).toHaveClass('max-w-full', 'whitespace-nowrap');
    const label = screen.getByText(long);
    expect(label).toHaveClass('min-w-0', 'overflow-x-clip', 'text-ellipsis');
    expect(label.parentElement).toBe(button);
    expect(button.firstElementChild?.tagName.toLowerCase()).toBe('svg');
  });

  it('keeps its one-line ellipsis when wrap is omitted or false, and never renders wrap (#668)', () => {
    const long = 'W'.repeat(64);
    render(
      <>
        <Button size="sm">{long}</Button>
        <Button size="sm" wrap={false}>
          {long}
        </Button>
      </>,
    );
    const [omitted, unwrapped] = screen.getAllByRole('button', { name: long });
    expect(unwrapped?.className).toBe(omitted?.className);
    for (const button of [omitted, unwrapped]) {
      expect(button).not.toHaveAttribute('wrap');
      expect(button).toHaveClass('h-8', 'whitespace-nowrap');
      expect(button).not.toHaveClass('h-auto');
      expect(button?.firstElementChild).toHaveClass('min-w-0', 'overflow-x-clip', 'text-ellipsis');
    }
  });

  it('wraps its label when asked, keeping the whole name, icon, ref, type and events (#668)', async () => {
    const node = `worker${'W'.repeat(58)}`;
    const onClick = vi.fn();
    const ref = createRef<HTMLButtonElement>();
    render(
      <>
        <Button ref={ref} wrap variant="outline" type="submit" className="mt-3" onClick={onClick}>
          <Icon name="running" /> Start fresh session for {node}
        </Button>
        <Button wrap size="sm" aria-disabled>
          Load older
        </Button>
        <Button wrap disabled>
          Cancel
        </Button>
        <Button wrap size="icon" aria-label="Close" />
      </>,
    );
    const button = screen.getByRole('button', { name: `Start fresh session for ${node}` });
    expect(ref.current).toBe(button);
    expect(button).toHaveAttribute('type', 'submit');
    expect(button).not.toHaveAttribute('wrap');
    expect(button).toHaveClass('bg-surface-raised', 'mt-3', 'h-auto', 'min-h-9', 'py-1.5');
    expect(button).toHaveClass('[&>span]:whitespace-normal', '[&>span]:wrap-anywhere');
    expect(button).toHaveClass('pointer-coarse:h-auto', 'pointer-coarse:min-h-11');
    // One span holds the whole text beside the full-size icon, named in full, as without wrap.
    const label = screen.getByText(`Start fresh session for ${node}`);
    expect(label.parentElement).toBe(button);
    expect(button.firstElementChild?.tagName.toLowerCase()).toBe('svg');
    await userEvent.setup().click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
    const paging = screen.getByRole('button', { name: 'Load older' });
    expect(paging).toHaveAttribute('aria-disabled', 'true');
    expect(paging).toHaveClass('h-8', 'h-auto', 'min-h-8');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Close' })).not.toHaveClass('h-auto');
  });
});

describe('fields', () => {
  it('labels inputs, selects, and textareas', () => {
    render(
      <>
        <FieldGroup className="extra">
          <Label htmlFor="name">Name</Label>
          <Input id="name" defaultValue="loop" aria-invalid />
          <HelpText>Letters and digits.</HelpText>
          <HelpText tone="bad">Already used</HelpText>
        </FieldGroup>
        <Label htmlFor="effort">Effort</Label>
        <Select id="effort" defaultValue="low">
          <option>low</option>
          <option>high</option>
        </Select>
        <Label htmlFor="notes">Notes</Label>
        <Textarea id="notes" className="font-sans" defaultValue="hello" />
      </>,
    );
    const input = screen.getByLabelText('Name');
    expect(input).toHaveValue('loop');
    expect(input).toHaveClass('bg-surface-field', 'border-strong', 'h-9');
    expect(input.parentElement).toHaveClass('grid', 'gap-1.5', 'extra');
    expect(screen.getByText('Letters and digits.')).toHaveClass('text-muted');
    expect(screen.getByText('Already used')).toHaveClass('text-status-bad-fg');
    const select = screen.getByLabelText('Effort');
    expect(select).toHaveValue('low');
    expect(select).toHaveClass('appearance-none');
    expect(select.parentElement?.querySelector('svg[data-icon="chevron"]')).not.toBeNull();
    const notes = screen.getByLabelText('Notes');
    expect(notes).toHaveClass('font-mono', 'font-sans');
  });
});

describe('Checkbox', () => {
  it('is a native checkbox drawn as a box with a magenta selection fill and a tick', async () => {
    const onChange = vi.fn();
    render(<Checkbox aria-label="Enable" className="extra" onChange={onChange} />);
    const box = screen.getByRole('checkbox', { name: 'Enable' });
    expect(box).toHaveClass('appearance-none', 'border-strong', 'checked:bg-selection-border');
    expect(box.parentElement).toHaveClass('extra');
    expect(box.parentElement?.querySelector('svg[data-icon="check"]')).not.toBeNull();
    await userEvent.setup().click(box);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(box).toBeChecked();
  });
});

describe('Card', () => {
  it('renders a head with title and actions over a padded body', () => {
    render(
      <Card title="Model catalog" actions={<Button size="sm">Add model</Button>}>
        <p>body</p>
      </Card>,
    );
    expect(screen.getByRole('heading', { name: 'Model catalog', level: 2 })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add model' })).toBeInTheDocument();
    expect(screen.getByText('body').parentElement).toHaveClass('p-5');
    // The head is a band in the head surface (tinted in light, #11) with the heading colour.
    const heading = screen.getByRole('heading', { name: 'Model catalog' });
    expect(heading.parentElement).toHaveClass('bg-surface-head');
    expect(heading).toHaveClass('text-heading');
  });

  it('renders actions without a title, and a flush body', () => {
    const { container } = render(
      <Card actions={<span>actions</span>} flush className="mine">
        <p>table</p>
      </Card>,
    );
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
    expect(screen.getByText('actions')).toBeInTheDocument();
    expect(container.firstElementChild).toHaveClass('overflow-hidden', 'mine');
    expect(screen.getByText('table').parentElement).not.toHaveClass('p-5');
    expect(screen.getByText('table').parentElement).toHaveClass(
      'overflow-x-auto',
      'scroll-shadow-x',
    );
  });

  it('renders only the body when there is no head', () => {
    const { container } = render(<Card>plain</Card>);
    expect(container.querySelector('header')).toBeNull();
  });
});

describe('Badge', () => {
  it('maps tones and sizes to status tokens', () => {
    render(
      <>
        <Badge>neutral</Badge>
        <Badge tone="good">good</Badge>
        <Badge tone="bad" size="sm">
          bad
        </Badge>
        <Badge tone="warn">warn</Badge>
        <Badge tone="info" className="extra">
          info
        </Badge>
      </>,
    );
    const badge = (text: string) => screen.getByText(text).parentElement;
    expect(badge('neutral')).toHaveClass('bg-status-neutral-bg', 'h-6');
    expect(badge('good')).toHaveClass('bg-status-good-bg', 'text-status-good-fg');
    expect(badge('bad')).toHaveClass('bg-status-bad-bg', 'h-5');
    expect(badge('warn')).toHaveClass('bg-status-warn-bg');
    expect(badge('info')).toHaveClass('bg-status-info-bg', 'extra');
  });

  it('stays within its container: overlong text ends in an ellipsis beside a full-size icon', () => {
    const long = 'long badge '.repeat(45).trim();
    render(
      <>
        <Badge tone="warn">{long}</Badge>
        <Badge tone="bad" size="sm" title="Validation issues">
          <Icon name="failed" />
          {3} issue{'s'}
        </Badge>
      </>,
    );
    const text = screen.getByText(long);
    expect(text).toHaveClass('min-w-0', 'overflow-x-clip', 'text-ellipsis');
    expect(text.parentElement).toHaveClass('max-w-full', 'whitespace-nowrap', 'inline-flex');
    // Text runs join into one span; the icon stays outside it, so it never shrinks.
    const issues = screen.getByText('3 issues');
    expect(issues.parentElement?.children).toHaveLength(2);
    expect(issues.parentElement?.firstElementChild?.tagName.toLowerCase()).toBe('svg');
  });
});

it('Omitting the tone keeps a small badge neutral even when it contains a failure glyph', () => {
  render(
    <>
      <Badge size="sm" data-testid="omitted">
        <Icon name="failed" />
        Failed
      </Badge>
      <Badge size="sm" tone="neutral" data-testid="neutral">
        <Icon name="failed" />
        Failed
      </Badge>
    </>,
  );
  const omitted = screen.getByTestId('omitted');
  const neutral = screen.getByTestId('neutral');
  // The glyph is decoration beside the word; only the tone prop chooses the colours.
  expect(omitted.className).toBe(neutral.className);
  expect(omitted.innerHTML).toBe(neutral.innerHTML);
  expect(omitted).toHaveClass('bg-status-neutral-bg', 'text-status-neutral-fg', 'h-5');
  expect(omitted).not.toHaveClass('bg-status-bad-bg');
  expect(omitted).not.toHaveClass('text-status-bad-fg');
  expect(omitted.firstElementChild).toHaveAttribute('data-icon', 'failed');
});

it.each(['good', 'bad', 'warn', 'info'] as const)(
  'An explicit %s tone colours a small badge that contains a failure glyph',
  (tone) => {
    render(
      <>
        <Badge size="sm" tone={tone} data-testid="toned">
          <Icon name="failed" />
          Failed
        </Badge>
        <Badge size="sm" data-testid="omitted">
          <Icon name="failed" />
          Failed
        </Badge>
      </>,
    );
    const toned = screen.getByTestId('toned');
    // The tone prop alone chooses the colours; the glyph, label and size stay as they were.
    expect(toned).toHaveClass(`bg-status-${tone}-bg`, `text-status-${tone}-fg`, 'h-5');
    expect(toned).not.toHaveClass('bg-status-neutral-bg');
    expect(toned).not.toHaveClass('text-status-neutral-fg');
    expect(toned.innerHTML).toBe(screen.getByTestId('omitted').innerHTML);
  },
);

it('Explicit size md does not change either the text-only or icon layout of a default medium badge', () => {
  render(
    <>
      <Badge data-testid="text-omitted">draft only</Badge>
      <Badge size="md" data-testid="text-explicit">
        draft only
      </Badge>
      <Badge tone="good" data-testid="icon-omitted">
        <Icon name="succeeded" />
        succeeded
      </Badge>
      <Badge tone="good" size="md" data-testid="icon-explicit">
        <Icon name="succeeded" />
        succeeded
      </Badge>
    </>,
  );
  for (const layout of ['text', 'icon']) {
    const omitted = screen.getByTestId(`${layout}-omitted`);
    const explicit = screen.getByTestId(`${layout}-explicit`);
    expect(explicit.className).toBe(omitted.className);
    // The same rendered children: elements, classes, text and the glyph's attributes.
    expect(explicit.innerHTML).toBe(omitted.innerHTML);
    expect(explicit).toHaveClass('h-6', 'text-xs');
    expect(explicit).not.toHaveClass('h-5');
  }
  expect(screen.getByTestId('text-explicit').children).toHaveLength(1);
  const icon = screen.getByTestId('icon-explicit');
  expect(icon.children).toHaveLength(2);
  expect(icon.firstElementChild?.tagName.toLowerCase()).toBe('svg');
  expect(icon.firstElementChild).toHaveAttribute('data-icon', 'succeeded');
  expect(icon.lastElementChild).toHaveTextContent('succeeded');
});

/** The tag names of an element's children, in order. */
const childTags = (element: Element) =>
  [...element.children].map((child) => child.tagName.toLowerCase());

it('Size sm gives an icon badge the small height, type and label-side spacing that medium lacks', () => {
  render(
    <>
      <Badge size="sm" data-testid="small">
        <Icon name="failed" />
        Error
      </Badge>
      <Badge data-testid="medium">
        <Icon name="failed" />
        Error
      </Badge>
    </>,
  );
  const small = screen.getByTestId('small');
  const medium = screen.getByTestId('medium');
  // Both hold a leading glyph followed by its label span, the arrangement the spacing selects.
  expect(small.innerHTML).toBe(medium.innerHTML);
  expect(childTags(small)).toEqual(['svg', 'span']);
  // #886: one pixel moves from the gap to the label side, in small badges only.
  const labelSide = [
    'has-[>svg:first-child+span:last-child]:gap-x-[calc(var(--space-1)_-_1px)]',
    'has-[>svg:first-child+span:last-child]:pe-[8px]',
  ];
  expect(small).toHaveClass('h-5', 'gap-1', 'px-[7px]', 'text-[11px]', ...labelSide);
  expect(medium).toHaveClass('h-6', 'gap-[5px]', 'px-2.5', 'text-xs');
  for (const name of labelSide) expect(medium).not.toHaveClass(name);
});

it('Small text-only and icon-only badges hold no glyph followed by a label for that spacing to select', () => {
  render(
    <>
      <Badge size="sm" data-testid="text">
        1 set
      </Badge>
      <Badge size="sm" data-testid="icon">
        <Icon name="failed" />
      </Badge>
    </>,
  );
  expect(childTags(screen.getByTestId('text'))).toEqual(['span']);
  expect(childTags(screen.getByTestId('icon'))).toEqual(['svg']);
});

describe('ellipsize', () => {
  it('wraps each run of text in one shrinkable span and passes elements through', () => {
    const { container } = render(
      <p>
        {ellipsize(['a', 1, <b key="b">bold</b>, ' ', <i key="i">italic</i>, 'tail', null, false])}
      </p>,
    );
    const p = container.firstElementChild as HTMLElement;
    expect([...p.children].map((c) => `${c.tagName.toLowerCase()}:${c.textContent}`)).toEqual([
      'span:a1',
      'b:bold',
      'i:italic',
      'span:tail',
    ]);
    expect(ellipsize(undefined)).toEqual([]);
  });
});

describe('Table', () => {
  it('renders header and data cells', () => {
    render(
      <Table className="extra">
        <thead>
          <tr>
            <Th>Name</Th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <Td className="text-xs">nightly</Td>
          </tr>
        </tbody>
      </Table>,
    );
    expect(screen.getByRole('table')).toHaveClass('border-separate', 'extra');
    expect(screen.getByRole('table')).not.toHaveClass('table-stack-md', 'table-stack-lg');
    expect(screen.getByRole('columnheader', { name: 'Name' })).toHaveClass(
      'bg-surface-sunken',
      'text-table-head',
    );
    expect(screen.getByRole('cell', { name: 'nightly' })).toHaveClass('text-xs', 'border-default');
    expect(screen.getByRole('cell', { name: 'nightly' })).not.toHaveAttribute('data-label');
  });

  it.each([
    ['md', 'table-stack-md'],
    ['lg', 'table-stack-lg'],
  ] as const)(
    'stacks its rows below %s, each labelled cell naming its column (#41)',
    (stack, className) => {
      render(
        <Table stack={stack}>
          <thead>
            <tr>
              <Th>Run</Th>
              <Th>Status</Th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <Td>run-1</Td>
              <Td label="Status">failed</Td>
            </tr>
          </tbody>
        </Table>,
      );
      expect(screen.getByRole('table')).toHaveClass(className);
      // The column names stay in the header for assistive technology; the label only decorates.
      expect(screen.getByRole('columnheader', { name: 'Status' })).toBeInTheDocument();
      expect(screen.getByRole('cell', { name: 'failed' })).toHaveAttribute('data-label', 'Status');
      expect(screen.getByRole('cell', { name: 'run-1' })).not.toHaveAttribute('data-label');
    },
  );
});

describe('FieldRow', () => {
  it('wraps fields, then turns into one column of full-width fields below 640 px (#41)', () => {
    render(
      <FieldRow className="extra" data-testid="row">
        <FieldGroup className="w-[220px]">
          <Label htmlFor="x">X</Label>
          <Input id="x" />
        </FieldGroup>
        <Button>Go</Button>
      </FieldRow>,
    );
    const row = screen.getByTestId('row');
    expect(row).toHaveClass('flex', 'flex-wrap', 'items-end', 'max-sm:flex-col', 'extra');
    expect(row).toHaveClass('max-sm:[&>*]:w-full', 'max-sm:[&>button]:w-auto');
    expect(FIELD_ROW).not.toContain('items-end');
    expect(CHECKBOX_LABEL).toContain('pointer-coarse:min-h-11');
  });
});
