import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { NoticeAnnouncer, REPORT_NOTICE_MS } from '../components/ui/index.js';
import { newLoopDefinition } from './model.js';
import { RenameNotice } from './RenameNotice.js';
import { useEditorStore } from './store.js';

afterEach(() => {
  vi.useRealTimers();
});

const store = () => useEditorStore.getState();

/** The notice over the live draft, as the editor page shows it. */
function Notice({
  onChoose,
  onDismissed = () => undefined,
}: {
  onChoose: Parameters<typeof RenameNotice>[0]['onChoose'];
  onDismissed?: () => void;
}) {
  const definition = useEditorStore((s) => s.definition);
  return definition ? (
    <RenameNotice definition={definition} onChoose={onChoose} onDismissed={onDismissed} />
  ) : null;
}

/** The rename notice, named by its title. */
const queryRename = () => screen.queryByRole('group', { name: /^Renamed / });
const getRename = () => screen.getByRole('group', { name: /^Renamed / });

/** What the shared announcer says politely. */
function polite(): HTMLElement {
  const region = document.querySelector<HTMLElement>(
    '[data-notice-announcer] [aria-live="polite"]',
  );
  if (!region) throw new Error('No notice announcer is mounted.');
  return region;
}

/** A Mutate node whose one note reads a computed output key, which every rename lists. */
function reader(id: string) {
  return {
    id,
    kind: 'mutate' as const,
    label: id,
    config: {
      operations: [{ op: 'append-message' as const, content: '{{ outputs[vars.key] }}' }],
    },
  };
}

it('opens only places whose node is as the rename left it, and names the nodes changed since', async () => {
  const definition = newLoopDefinition('notice');
  definition.variables = { key: { type: 'string' } };
  definition.nodes.push(...['a', 'b', 'c', 'd', 'e'].map(reader));
  store().load('L1', definition);
  expect(store().renameNode('start', 'begin')).toBeUndefined();
  expect(store().renameReport!.warnings.map((issue) => issue.nodeId)).toEqual([
    'a',
    'b',
    'c',
    'd',
    'e',
  ]);
  // Edit three readers, delete one, leave one as the rename left it.
  for (const id of ['a', 'b', 'c'])
    store().updateNode(id, {
      config: { operations: [{ op: 'append-message', content: `Edited ${id}` }] },
    });
  store().removeNode('d');

  const onChoose = vi.fn();
  render(<Notice onChoose={onChoose} />);
  const notice = getRename();
  // Places left to review make it a warning, which stays until its × closes it.
  expect(notice).toHaveAttribute('data-notice', 'warning');
  expect(notice).toHaveTextContent('Review 5 places where start may remain:');
  expect(within(notice).getAllByRole('button', { name: /config\.operations/ })).toHaveLength(1);
  expect(notice).toHaveTextContent(
    'a, b and c changed after the rename. Their places show where they were then and no longer open a field.',
  );
  expect(notice).not.toHaveTextContent(/\bd changed/);
  await userEvent
    .setup()
    .click(within(notice).getByRole('button', { name: /node e config\.operations\.0\.content/ }));
  expect(onChoose).toHaveBeenCalledWith(
    expect.objectContaining({ nodeId: 'e', path: 'config.operations.0.content' }),
  );

  // Undoing the edits restores the configs the rename left, so their places open again.
  act(() => {
    for (let step = 0; step < 4; step += 1) store().undo();
  });
  expect(store().renameReport).toBeDefined();
  expect(screen.getAllByRole('button', { name: /config\.operations/ })).toHaveLength(5);
  expect(getRename()).not.toHaveTextContent('changed after the rename');
});

it('appears and changes only once a pointer press has delivered its click or ended (#273 A2)', async () => {
  const definition = newLoopDefinition('notice');
  definition.variables = { key: { type: 'string' } };
  definition.nodes.push(reader('a'));
  store().load('L1', definition);
  render(
    <>
      <Notice onChoose={vi.fn()} />
      <button type="button">Add</button>
    </>,
  );
  const add = screen.getByRole('button', { name: 'Add' });
  const atClick: boolean[] = [];
  add.addEventListener('click', () => atClick.push(queryRename() !== null));

  // A rename while the primary button is down shows nothing through the release, until the click
  // it produces has reached the button.
  fireEvent.pointerDown(add, { button: 0 });
  fireEvent.mouseDown(add, { button: 0 });
  act(() => void store().renameNode('start', 'begin'));
  expect(queryRename()).toBeNull();
  fireEvent.pointerUp(add, { button: 0 });
  fireEvent.mouseUp(add, { button: 0 });
  expect(queryRename()).toBeNull();
  fireEvent.click(add);
  expect(atClick).toEqual([false]);
  expect(getRename()).toHaveTextContent('Renamed start to begin');
  expect(
    screen.getByRole('button', { name: /node a config\.operations\.0\.content/ }),
  ).toBeVisible();

  // A later rename under a press keeps the shown notice exactly, rows included, until it ends;
  // a press the browser cancels ends at once, as no click follows it.
  fireEvent.pointerDown(document.body, { button: 0 });
  act(() => void store().renameNode('a', 'alpha'));
  expect(getRename()).toHaveTextContent('Renamed start to begin');
  expect(getRename()).not.toHaveTextContent('changed after the rename');
  fireEvent.pointerCancel(document.body);
  expect(getRename()).toHaveTextContent('Renamed a to alpha');
  expect(
    screen.getByRole('button', { name: /node alpha config\.operations\.0\.content/ }),
  ).toBeVisible();

  // A release that no click follows shows the change at the next task.
  fireEvent.pointerDown(document.body, { button: 0 });
  act(() => void store().renameNode('alpha', 'a'));
  fireEvent.pointerUp(document.body, { button: 0 });
  expect(getRename()).toHaveTextContent('Renamed a to alpha');
  await act(() => new Promise<void>((resolve) => setTimeout(resolve, 0)));
  expect(getRename()).toHaveTextContent('Renamed alpha to a');

  // A secondary button is no press that a click could follow; dismissal is immediate.
  fireEvent.pointerDown(document.body, { button: 2 });
  act(() => store().dismissRenameReport());
  expect(queryRename()).toBeNull();
  fireEvent.pointerUp(document.body, { button: 2 });
});

it('closes by its × alone: the report goes, the rename and Undo stay, and the editor places focus', async () => {
  const definition = newLoopDefinition('notice');
  definition.variables = { key: { type: 'string' } };
  definition.nodes.push(reader('a'));
  store().load('L1', definition);
  store().renameNode('start', 'begin');
  const user = userEvent.setup();
  const status = () => screen.getByRole('button', { name: 'Save status' });
  const placed = vi.fn(() => status().focus());
  render(
    <>
      <Notice onChoose={vi.fn()} onDismissed={placed} />
      <button type="button">Save status</button>
      <NoticeAnnouncer />
    </>,
  );
  const notice = getRename();
  expect(screen.queryByRole('status')).toBeNull();
  expect(polite()).toHaveTextContent('Renamed start to begin.');
  const close = within(notice).getByRole('button', { name: 'Dismiss notice' });
  expect(close.parentElement?.lastElementChild).toBe(close);
  await user.click(close);
  expect(queryRename()).toBeNull();
  expect(screen.queryByText(/dismissed/i)).toBeNull();
  expect(store().renameReport).toBeUndefined();
  expect(placed).toHaveBeenCalledOnce();
  expect(status()).toHaveFocus();
  expect(polite()).toBeEmptyDOMElement();
  expect(store().definition?.nodes.map((node) => node.id)).toContain('begin');
  act(() => store().undo());
  expect(store().definition?.nodes.map((node) => node.id)).toContain('start');
});

it('lets a rename that only updated references clear itself after about six seconds, taking no focus', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  const definition = newLoopDefinition('notice');
  definition.nodes.push({
    id: 'w',
    kind: 'mutate' as const,
    label: 'w',
    config: { operations: [{ op: 'append-message' as const, content: '{{ outputs.start }}' }] },
  });
  store().load('L1', definition);
  store().renameNode('start', 'begin');
  // Nothing is left to review, so the report only says what changed.
  expect(store().renameReport?.warnings).toEqual([]);
  expect(store().renameReport?.references).toBeGreaterThan(0);
  const placed = vi.fn();
  render(
    <>
      <Notice onChoose={vi.fn()} onDismissed={placed} />
      <button type="button">Elsewhere</button>
    </>,
  );
  const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
  elsewhere.focus();
  expect(getRename()).toHaveAttribute('data-notice', 'report');
  expect(getRename()).toHaveTextContent(/Updated \d+ references? in expressions/);
  act(() => {
    vi.advanceTimersByTime(REPORT_NOTICE_MS - 1);
  });
  expect(getRename()).toBeInTheDocument();
  act(() => {
    vi.advanceTimersByTime(1);
  });
  expect(queryRename()).toBeNull();
  expect(store().renameReport).toBeUndefined();
  expect(placed).not.toHaveBeenCalled();
  expect(elsewhere).toHaveFocus();
});
