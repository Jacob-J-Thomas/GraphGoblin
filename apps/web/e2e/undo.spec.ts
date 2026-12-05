/**
 * Regression specs for #17, undo and redo in the loop editor, against the built app in a real
 * browser: the shortcuts on each platform, the toolbar buttons, native text undo inside fields and
 * CodeMirror, a pointer drag as one step, deletion and rename, the draft saves an undo makes, a
 * draft conflict, and the 100-step limit.
 */
import type { APIRequestContext, Locator, Page, Request } from '@playwright/test';
import { approvalLoop, expect, openNode, showLoopPanel, test } from './fixtures.js';

async function createLoop(request: APIRequestContext, definition: unknown): Promise<string> {
  const created = await request.post('/loops', { data: { definition } });
  expect(created.status()).toBe(201);
  return ((await created.json()) as { loop: { id: string } }).loop.id;
}

interface Definition {
  name: string;
  description?: string;
  nodes: { id: string; label: string; config: Record<string, unknown> }[];
  edges: { from: { node: string; port: string }; to: { node: string } }[];
}

async function serverDraft(request: APIRequestContext, loopId: string) {
  const body = (await (await request.get(`/loops/${loopId}`)).json()) as {
    draft: { definition: Definition };
    draftToken: string;
  };
  return body;
}

const card = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const undoButton = (page: Page) => page.getByRole('button', { name: /^Undo/ });
const redoButton = (page: Page) => page.getByRole('button', { name: /^Redo/ });
/** A history button's slot, kept in place while the button is hidden (#629). */
const historySlot = (page: Page, direction: 'undo' | 'redo') =>
  page.locator(`[data-history-slot="${direction}"]`);
/** The history group by its exact name, which says what is not possible (#269). */
const historyGroup = (page: Page, name: string) => page.getByRole('group', { name, exact: true });

/**
 * With nothing to undo (or redo) its button is absent from the page and the accessibility tree,
 * and its empty slot stays (#629).
 */
async function expectIdle(page: Page, direction: 'undo' | 'redo') {
  await expect((direction === 'undo' ? undoButton : redoButton)(page)).toHaveCount(0);
  await expect(page.locator(`button[data-history="${direction}"]`)).toHaveCount(0);
  await expect(historySlot(page, direction)).toHaveCount(1);
  await expect(historySlot(page, direction).locator('*')).toHaveCount(0);
}

/** A target's box in whole CSS pixels. */
async function boxOf(target: Locator) {
  const box = (await target.boundingBox())!;
  return {
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
  };
}
type Box = Awaited<ReturnType<typeof boxOf>>;
const centre = (box: Box) => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });

/** What the browser hits at a box's centre: the history slot there and any history button. */
function historyHit(page: Page, box: Box) {
  const at = centre(box);
  return page.evaluate(({ x, y }) => {
    const hit = document.elementFromPoint(x, y);
    return {
      slot: hit?.closest('[data-history-slot]')?.getAttribute('data-history-slot') ?? null,
      button: hit?.closest('button')?.getAttribute('data-history') ?? null,
    };
  }, at);
}

/** Every draft save the page sends, in order. */
function draftSaves(page: Page, loopId: string): Request[] {
  const saves: Request[] = [];
  page.on('request', (request) => {
    if (request.method() === 'PUT' && request.url().endsWith(`/loops/${loopId}/draft`))
      saves.push(request);
  });
  return saves;
}

/** The approval loop, with the exit looping back to the wait node. */
function gateLoop(name: string) {
  const loop = approvalLoop(name);
  return {
    ...loop,
    nodes: [
      ...loop.nodes.map((node) =>
        node.id === 'done'
          ? {
              ...node,
              kind: 'decision',
              config: {
                kind: 'expression',
                jsonata: '"repeat"',
                routes: [
                  { id: 'repeat', label: 'Repeat', repeat: true },
                  { id: 'finish', label: 'Finish' },
                ],
                maxPasses: 3,
              },
            }
          : node,
      ),
      { id: 'success', kind: 'exit', label: 'Success', config: {}, ui: { x: 800, y: 80 } },
      {
        id: 'exhausted',
        kind: 'exit',
        label: 'Exhausted',
        config: { outcome: 'exhausted' },
        ui: { x: 800, y: 300 },
      },
    ],
    edges: [
      ...loop.edges,
      { id: 'e3', from: { node: 'done', port: 'repeat' }, to: { node: 'approve' } },
      { id: 'finish', from: { node: 'done', port: 'finish' }, to: { node: 'success' } },
      { id: 'limit', from: { node: 'done', port: 'limit-reached' }, to: { node: 'exhausted' } },
    ],
  };
}

test('incomplete weekly Monday 07:30 blocks publish, survives dialog remount, and undoes once', async ({
  page,
  request,
}) => {
  const definition = approvalLoop('qa incomplete cron');
  const loopId = await createLoop(request, {
    ...definition,
    nodes: definition.nodes.map((node) =>
      node.id === 'start'
        ? { ...node, config: { type: 'cron', expression: '30 7 * * 1', timezone: 'UTC' } }
        : node,
    ),
  });
  await page.goto(`/app/loops/${loopId}/edit`);
  await expect(page.getByText('Ready to publish')).toBeVisible();
  await openNode(page, 'start');
  const dialog = page.getByRole('dialog', { name: 'Edit trigger start' });
  await dialog.getByLabel('Monday').uncheck();
  await expect(dialog.getByRole('alert')).toHaveText('Choose at least one day.');
  await expect(dialog.getByRole('button', { name: '1 issue on start' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await expect(page.getByText('Ready to publish')).toHaveCount(0);
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByRole('group', { name: 'Publish failed', exact: true })).toContainText(
    /not a valid value yet; complete or discard it first/,
  );
  await openNode(page, 'start');
  await expect(dialog.getByLabel('Monday')).not.toBeChecked();
  await expect(dialog.getByLabel('At time')).toHaveValue('07:30');
  await expect(dialog.getByRole('alert')).toHaveText('Choose at least one day.');
  await dialog.getByLabel('Monday').focus();
  await page.keyboard.press('Control+z');
  await expect(dialog.getByLabel('Monday')).toBeChecked();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+z');
  await expect(dialog.getByLabel('Monday')).not.toBeChecked();
  await expect(dialog.getByRole('alert')).toHaveText('Choose at least one day.');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await undoButton(page).click();
  await expectIdle(page, 'undo');
  await expect(redoButton(page)).toBeVisible();
  await expect(page.getByText('Ready to publish')).toBeVisible();
  expect(
    (await serverDraft(request, loopId)).draft.definition.nodes.find((n) => n.id === 'start')!
      .config['expression'],
  ).toBe('30 7 * * 1');
});

test('undo and redo from the toolbar and the keys, saved like any edit', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, approvalLoop('qa undo basics'));
  const saves = draftSaves(page, loopId);
  await page.goto(`/app/loops/${loopId}/edit`);
  await expect(card(page, 'approve')).toBeVisible();
  const undo = undoButton(page);
  const redo = redoButton(page);
  // Nothing to undo or redo yet: both buttons are absent from the page and the accessibility
  // tree, and their empty slots stay (#629).
  await expectIdle(page, 'undo');
  await expectIdle(page, 'redo');
  await expect(historyGroup(page, 'History, nothing to undo or redo')).toBeVisible();

  // A fresh loop has nothing to undo: the keys change and save nothing.
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(900);
  expect(saves).toHaveLength(0);
  await expect(page.getByTestId('save-state')).toHaveText('All changes saved');

  // Add a node; undo it from the toolbar; the keys work with focus on the toolbar too.
  await page.getByRole('button', { name: 'Add Wait node' }).click();
  await expect(card(page, 'wait')).toBeVisible();
  await expect(undo).toHaveAccessibleName('Undo add wait');
  await expect(undo).toHaveAttribute('title', 'Undo add wait');
  await expect(undo).toHaveAttribute('aria-keyshortcuts', 'Control+Z');
  // Shown, Undo is an ordinary button: enabled and in the accessibility tree.
  await expect(undo).toBeEnabled();
  await expect(undo).not.toHaveAttribute('aria-disabled');
  await expect(undo).not.toHaveAttribute('aria-hidden');
  await expectIdle(page, 'redo');
  await expect(historyGroup(page, 'History, nothing to redo')).toBeVisible();
  await undo.click();
  await expect(card(page, 'wait')).toHaveCount(0);
  // Undo went with its last step; the focus it held is on the history group, which says what is
  // not possible, never on Redo or the page (#269).
  await expectIdle(page, 'undo');
  await expect(historyGroup(page, 'History, nothing to undo')).toBeFocused();
  await expect(redo).toHaveAccessibleName('Redo add wait');
  await expect(redo).toHaveAttribute('aria-keyshortcuts', 'Control+Shift+Z Control+Y');
  await page.keyboard.press('Control+Shift+z');
  await expect(card(page, 'wait')).toBeVisible();
  await page.keyboard.press('Control+z');
  await expect(card(page, 'wait')).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await expect(card(page, 'wait')).toBeVisible();

  // Keyboard operable with a visible focus ring.
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(undo).toBeFocused();
  expect(await undo.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');
  await page.keyboard.press('Enter');
  await expect(card(page, 'wait')).toHaveCount(0);
  // The pressed button went with its last step: the group holds the focus and shows its ring,
  // and a repeated Enter or Space redoes nothing (#269).
  const idle = historyGroup(page, 'History, nothing to undo');
  await expect(idle).toBeFocused();
  expect(await idle.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('solid');
  await page.keyboard.press('Enter');
  await page.keyboard.press(' ');
  await expect(idle).toBeFocused();
  await expect(card(page, 'wait')).toHaveCount(0);
  await expect(redo).toHaveAccessibleName('Redo add wait');

  // The undo is saved with If-Match, and the server draft is the restored definition.
  await expect(page.getByTestId('save-state')).toHaveText('All changes saved');
  const last = saves.at(-1)!;
  expect(last.headers()['if-match']).toMatch(/^".+"$/);
  expect((last.postDataJSON() as { definition: Definition }).definition.nodes).toHaveLength(3);
  const { draft } = await serverDraft(request, loopId);
  expect(draft.definition.nodes.map((n) => n.id)).toEqual(['start', 'approve', 'done']);

  // A new edit after an undo leaves nothing to redo.
  await expect(redo).toHaveAccessibleName('Redo add wait');
  await page.getByRole('button', { name: 'Add Exit node' }).click();
  await expectIdle(page, 'redo');
  await expect(historyGroup(page, 'History, nothing to redo')).toBeVisible();
});

test('each pointer drag undoes and redoes in one step', async ({ page, request }) => {
  const loopId = await createLoop(request, approvalLoop('qa undo drag'));
  await page.goto(`/app/loops/${loopId}/edit`);
  const node = card(page, 'approve');
  await expect(node).toBeVisible();
  const at = async () => {
    const box = (await node.boundingBox())!;
    return { x: Math.round(box.x), y: Math.round(box.y) };
  };
  const before = await at();
  await page.mouse.move(before.x + 60, before.y + 12);
  await page.mouse.down();
  await page.mouse.move(before.x + 100, before.y + 50, { steps: 6 });
  await page.mouse.move(before.x + 160, before.y + 110, { steps: 6 });
  await page.mouse.up();
  const first = await at();
  expect(first.x - before.x).toBeGreaterThan(50);
  await expect(undoButton(page)).toHaveAccessibleName('Undo move approve');
  // A second drag of the same node straight after: a step of its own.
  await page.mouse.move(first.x + 60, first.y + 12);
  await page.mouse.down();
  await page.mouse.move(first.x + 120, first.y + 12, { steps: 6 });
  await page.mouse.up();
  const second = await at();
  expect(second.x - first.x).toBeGreaterThan(30);

  await page.keyboard.press('Control+z');
  await expect.poll(at).toEqual(first);
  await page.keyboard.press('Control+z');
  await expect.poll(at).toEqual(before);
  // Each drag was one step.
  await expectIdle(page, 'undo');
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(at).toEqual(first);
  await page.keyboard.press('Control+Shift+z');
  await expect.poll(at).toEqual(second);
});

test('inside a text field or CodeMirror the keys undo only that field’s text', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, approvalLoop('qa undo native'));
  await page.goto(`/app/loops/${loopId}/edit`);
  // A change on the canvas first, which an editor-level undo would take back.
  await page.getByRole('button', { name: 'Add Wait node' }).click();
  await expect(card(page, 'wait')).toBeVisible();

  const dialog = await openNode(page, 'approve');
  const label = dialog.getByLabel('Label');
  await label.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' now');
  await expect(label).toHaveValue('Approve now');
  // The browser's own undo takes back the typing (how much per press is the browser's choice:
  // the word, or the word and the space), and the canvas keeps the added node.
  await page.keyboard.press('ControlOrMeta+z');
  await expect(label).toHaveValue(/^Approve ?$/);
  await expect(card(page, 'wait')).toHaveCount(1);
  await expect(card(page, 'approve').getByText('Approve now')).toHaveCount(0);

  const prompt = dialog.locator('[data-field="prompt"] .cm-content');
  await prompt.click();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
  await page.keyboard.type(' Really?');
  await expect(prompt).toHaveText('Approve? Really?');
  await page.keyboard.press('ControlOrMeta+z');
  await expect(prompt).toHaveText('Approve?');
  await expect(card(page, 'wait')).toHaveCount(1);
});

test('typing a label, then Ctrl+Z outside the field, restores the label in one step', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, approvalLoop('qa undo label'));
  await page.goto(`/app/loops/${loopId}/edit`);
  const dialog = await openNode(page, 'approve');
  const label = dialog.getByLabel('Label');
  await label.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.type('hello');
  await expect(card(page, 'approve').getByText('hello', { exact: true })).toBeVisible();
  // Leave the field for a control that is not one: the editor's undo takes over.
  await dialog.getByRole('button', { name: 'Done' }).focus();
  await expect(undoButton(page)).toHaveAccessibleName('Undo edit label of approve');
  await page.keyboard.press('Control+z');
  await expect(label).toHaveValue('Approve');
  await expect(card(page, 'approve').getByText('Approve', { exact: true })).toBeVisible();
  await expectIdle(page, 'undo');
  await page.keyboard.press('Control+Shift+z');
  await expect(label).toHaveValue('hello');
  await expect(dialog.getByRole('button', { name: 'Done' })).toBeFocused();

  // Unparsed JSON typed into a field goes with its step; focus stays in the field, whose form
  // remounted with the restored value.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  const start = await openNode(page, 'start');
  await start.locator('[data-field="inputSchema"] .cm-content').click();
  await page.keyboard.type('{"type": ');
  const discard = start.getByRole('button', { name: 'Discard the unparsed text' });
  await discard.focus();
  await page.keyboard.press('Control+z');
  await expect(start.getByRole('button', { name: 'Discard the unparsed text' })).toHaveCount(0);
  await expect(start.locator('[data-field="inputSchema"] .cm-content')).toBeFocused();
  await expect(start.locator('[data-field="inputSchema"] .cm-content')).not.toContainText('type');
  await start.getByRole('button', { name: 'Done' }).focus();
  await page.keyboard.press('Control+Shift+z');
  // CodeMirror closed the brace as it was typed.
  await expect(start.locator('[data-field="inputSchema"] .cm-content')).toHaveText('{"type": }');
  await expect(start.getByRole('button', { name: '1 issue on start' })).toBeVisible();

  // Discard the unparsed text straight after typing is a step of its own: undo brings the text back.
  const schema = start.locator('[data-field="inputSchema"] .cm-content');
  await schema.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  await page.keyboard.type('{"a": ');
  await expect(schema).toHaveText('{"a": }');
  await start.getByRole('button', { name: 'Discard the unparsed text' }).click();
  await expect(start.getByRole('button', { name: '1 issue on start' })).toHaveCount(0);
  await expect(schema).toHaveText('{}');
  await expect(undoButton(page)).toHaveAccessibleName('Undo discard text in inputSchema of start');
  await start.getByRole('button', { name: 'Done' }).focus();
  await page.keyboard.press('Control+z');
  await expect(schema).toHaveText('{"a": }');
  await expect(start.getByRole('button', { name: '1 issue on start' })).toBeVisible();
  await page.keyboard.press('Control+Shift+z');
  await expect(start.getByRole('button', { name: '1 issue on start' })).toHaveCount(0);
  await expect(schema).toHaveText('{}');
});

test('Ctrl+Z from a checkbox or a select undoes and keeps focus on that control', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, approvalLoop('qa undo controls'));
  await page.goto(`/app/loops/${loopId}/edit`);
  const start = await openNode(page, 'start');
  const mcp = start.getByRole('checkbox', { name: 'mcp' });
  await expect(mcp).toBeChecked();
  await mcp.click();
  await expect(mcp).not.toBeChecked();
  await expect(mcp).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(start.getByRole('checkbox', { name: 'mcp' })).toBeChecked();
  await expect(start.getByRole('checkbox', { name: 'mcp' })).toBeFocused();
  await page.keyboard.press('Control+y');
  await expect(start.getByRole('checkbox', { name: 'mcp' })).not.toBeChecked();

  const triggerType = start.getByLabel('Trigger type');
  await triggerType.selectOption('cron');
  await expect(start.getByLabel('Repeat')).toBeVisible();
  await triggerType.focus();
  await page.keyboard.press('Control+z');
  await expect(start.getByLabel('Trigger type').locator('option:checked')).toHaveText('Manual');
  await expect(start.getByLabel('Repeat')).toHaveCount(0);
  await expect(start.getByLabel('Trigger type')).toBeFocused();
});

test('model then effort are two undo steps, and undo and redo keep Advanced open (review F5, F6)', async ({
  page,
  request,
}) => {
  const loop = approvalLoop('qa undo pickers');
  const loopId = await createLoop(request, {
    ...loop,
    nodes: [
      ...loop.nodes,
      {
        id: 'infer',
        kind: 'inference',
        label: 'Infer',
        config: { prompt: { template: 'hi' } },
        ui: { x: 260, y: 260 },
      },
    ],
  });
  await page.goto(`/app/loops/${loopId}/edit`);
  const dialog = await openNode(page, 'infer');
  const advanced = dialog.getByRole('button', { name: /^Advanced\b/ });
  await advanced.click();
  await expect(advanced).toHaveAttribute('aria-expanded', 'true');
  const model = dialog.getByLabel('Model', { exact: true });
  const effort = dialog.getByLabel('Effort', { exact: true });
  await expect(model).not.toHaveAttribute('aria-readonly');
  const picked = await model.locator('option').nth(1).getAttribute('value');
  // Two choices within a second.
  await model.selectOption(picked);
  await effort.selectOption({ index: 1 });
  const effortPicked = await effort.inputValue();
  expect(effortPicked).not.toBe('');
  await effort.focus();
  // The first undo takes back the effort only; the second, the model.
  await page.keyboard.press('Control+z');
  await expect(effort).toHaveValue('');
  await expect(model).toHaveValue(picked!);
  await expect(effort).toBeFocused();
  await expect(advanced).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Control+z');
  await expect(model).toHaveValue('');
  await expect(advanced).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Control+Shift+z');
  await expect(model).toHaveValue(picked!);
  await expect(effort).toHaveValue('');
  await expect(advanced).toHaveAttribute('aria-expanded', 'true');
  await expect(dialog.getByRole('spinbutton', { name: 'Timeout seconds' })).toBeVisible();
});

test('row focus follows history without opening collapsed neighbours', async ({
  page,
  request,
}) => {
  const loop = approvalLoop('qa undo collapsed rows');
  const loopId = await createLoop(request, {
    ...loop,
    nodes: [
      ...loop.nodes,
      {
        id: 'mut',
        kind: 'mutate',
        label: 'Mut',
        config: {
          operations: [
            { op: 'delete', path: '/vars/a' },
            { op: 'delete', path: '/vars/b' },
          ],
        },
        ui: { x: 260, y: 260 },
      },
    ],
  });
  await page.goto(`/app/loops/${loopId}/edit`);
  const dialog = await openNode(page, 'mut');
  const toggle = (n: number) =>
    dialog.getByRole('button', { name: new RegExp(`^Operations ${n}\\b`) });
  const remove = (n: number) => dialog.getByRole('button', { name: `Remove operations ${n}` });
  const op = (n: number) => dialog.getByRole('group', { name: `Operations ${n}` }).getByLabel('Op');
  await toggle(1).click();
  await remove(1).click();
  await page.keyboard.press('Control+z');
  await op(1).focus();
  await page.keyboard.press('Control+Shift+z');
  await expect(toggle(1)).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle(1)).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(toggle(1)).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle(2)).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle(2)).toBeFocused();

  // Both controls are outside the row's data-field, and their names change with its index.
  for (const header of [toggle, remove]) {
    await remove(1).click();
    await header(1).focus();
    await page.keyboard.press('Control+z');
    await expect(header(2)).toBeFocused();
    await expect(toggle(2)).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Control+Shift+z');
    await expect(header(1)).toBeFocused();
    await expect(toggle(1)).toHaveAttribute('aria-expanded', 'false');
    await page.keyboard.press('Control+z');
  }

  // With only the collapsed neighbour left, undo an add while focused in its new picker.
  await remove(1).click();
  await dialog.getByRole('button', { name: 'Add operations' }).click();
  await expect(op(2)).toBeFocused();
  await page.keyboard.press('Control+z');
  await expect(toggle(1)).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle(1)).toBeFocused();
  await page.keyboard.press('Control+Shift+z');
  await expect(toggle(1)).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle(2)).toHaveAttribute('aria-expanded', 'true');
});

test('nested message focus falls back to the surviving operation without revealing it', async ({
  page,
  request,
}) => {
  const loop = approvalLoop('qa undo nested rows');
  const loopId = await createLoop(request, {
    ...loop,
    nodes: [
      ...loop.nodes,
      {
        id: 'mut',
        kind: 'mutate',
        label: 'Mut',
        config: {
          operations: [
            { op: 'inject', position: 'end', messages: [{ role: 'note', content: 'First' }] },
            { op: 'inject', position: 'end', messages: [{ role: 'note', content: 'Second' }] },
          ],
        },
        ui: { x: 260, y: 260 },
      },
    ],
  });
  await page.goto(`/app/loops/${loopId}/edit`);
  const dialog = await openNode(page, 'mut');
  const toggle = (n: number) =>
    dialog.getByRole('button', { name: new RegExp(`^Operations ${n}\\b`) });
  await toggle(1).click();
  await dialog.getByRole('button', { name: 'Remove operations 1' }).click();
  await page.keyboard.press('Control+z');
  await dialog
    .getByRole('group', { name: 'Operations 1' })
    .getByRole('combobox', { name: 'Role' })
    .focus();
  await page.keyboard.press('Control+Shift+z');
  await expect(toggle(1)).toBeFocused();
  await expect(toggle(1)).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Control+z');
  await expect(toggle(1)).toHaveAttribute('aria-expanded', 'true');
  await expect(toggle(2)).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle(2)).toBeFocused();
});

test('the Undo and Redo buttons and their kept slots are 32 px for a mouse and 44 px for touch (#629)', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, approvalLoop('qa undo targets'));
  await page.goto(`/app/loops/${loopId}/edit`);
  await expect(card(page, 'approve')).toBeVisible();
  // Nothing to undo or redo: each empty slot keeps the size of the button it holds (#629).
  for (const direction of ['undo', 'redo'] as const) {
    const slot = await boxOf(historySlot(page, direction));
    expect([slot.width, slot.height]).toEqual([32, 32]);
  }
  // A step each way: each button fills its own slot exactly.
  await page.getByRole('button', { name: 'Add Wait node' }).click();
  await page.getByRole('button', { name: 'Add Exit node' }).click();
  await undoButton(page).click();
  await expect(redoButton(page)).toBeVisible();
  for (const direction of ['undo', 'redo'] as const) {
    const box = await boxOf(page.locator(`button[data-history="${direction}"]`));
    expect([box.width, box.height]).toEqual([32, 32]);
    expect(box).toEqual(await boxOf(historySlot(page, direction)));
  }
  await expect(page.getByTestId('save-state')).toHaveText('All changes saved');
  const context = await page
    .context()
    .browser()!
    .newContext({
      baseURL: process.env['GG_E2E_BASE_URL'] ?? '',
      viewport: { width: 1440, height: 900 },
      hasTouch: true,
    });
  const touch = await context.newPage();
  await touch.goto(`/app/loops/${loopId}/edit`);
  expect(await touch.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
  await expect(card(touch, 'approve')).toBeVisible();
  for (const direction of ['undo', 'redo'] as const) {
    const slot = await boxOf(historySlot(touch, direction));
    expect(slot.width).toBeGreaterThanOrEqual(44);
    expect(slot.height).toBeGreaterThanOrEqual(44);
  }
  await touch.getByRole('button', { name: 'Add Wait node' }).click();
  const shown = await boxOf(undoButton(touch));
  expect(shown.width).toBeGreaterThanOrEqual(44);
  expect(shown.height).toBeGreaterThanOrEqual(44);
  expect(shown).toEqual(await boxOf(historySlot(touch, 'undo')));
  await context.close();
});

test('undoing a delete restores the node, its edges, and the exit’s loop-back; a rename undoes too', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, gateLoop('qa undo delete'));
  await page.goto(`/app/loops/${loopId}/edit`);
  await expect(page.locator('.react-flow__edge')).toHaveCount(5);
  let dialog = await openNode(page, 'approve');
  await dialog.getByRole('button', { name: 'Delete node' }).click();
  await expect(card(page, 'approve')).toHaveCount(0);
  await expect(page.locator('.react-flow__edge')).toHaveCount(2);
  await expect(page.getByTestId('canvas')).toBeFocused();
  await expect(undoButton(page)).toHaveAccessibleName('Undo delete approve');

  await page.keyboard.press('Control+z');
  await expect(card(page, 'approve')).toBeVisible();
  await expect(page.locator('.react-flow__edge')).toHaveCount(5);
  await expect(page.getByTestId('save-state')).toHaveText('All changes saved');
  let { draft } = await serverDraft(request, loopId);
  expect(
    draft.definition.edges.find((e) => e.from.node === 'done' && e.from.port === 'repeat')?.to.node,
  ).toBe('approve');
  expect(draft.definition.edges).toHaveLength(5);

  // Rename the node the edges and the loop-back use, then undo it from inside its editor.
  dialog = await openNode(page, 'approve');
  const id = dialog.getByLabel('Node id');
  await id.fill('review');
  await id.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Edit wait review' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).focus();
  await expect(undoButton(page)).toHaveAccessibleName('Undo rename approve to review');
  await page.keyboard.press('Control+z');
  await expect(page.getByRole('dialog', { name: 'Edit wait approve' })).toBeVisible();
  await expect(dialog.getByLabel('Node id')).toHaveValue('approve');
  await expect(page.getByTestId('save-state')).toHaveText('All changes saved');
  ({ draft } = await serverDraft(request, loopId));
  expect(draft.definition.nodes.map((n) => n.id)).toEqual([
    'start',
    'approve',
    'done',
    'success',
    'exhausted',
  ]);
  expect(draft.definition.edges.filter((e) => e.to.node === 'approve')).toHaveLength(2);
  expect(
    draft.definition.edges.find((e) => e.from.node === 'done' && e.from.port === 'repeat')?.to.node,
  ).toBe('approve');
});

test('an undo after another client saved meets the conflict; a reload clears the history', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, approvalLoop('qa undo conflict'));
  const saves = draftSaves(page, loopId);
  await page.goto(`/app/loops/${loopId}/edit`);
  await page.getByRole('button', { name: 'Add Wait node' }).click();
  await expect(page.getByTestId('save-state')).toHaveText('All changes saved');

  // Another client saves the draft on top of this tab's save.
  const detail = await serverDraft(request, loopId);
  const elsewhere = await request.put(`/loops/${loopId}/draft`, {
    data: { definition: { ...detail.draft.definition, description: 'from elsewhere' } },
    headers: { 'If-Match': `"${detail.draftToken}"` },
  });
  expect(elsewhere.status()).toBe(200);

  await page.getByTestId('canvas').focus();
  await page.keyboard.press('Control+z');
  await expect(card(page, 'wait')).toHaveCount(0);
  const conflict = page.getByRole('group', {
    name: 'The draft changed on the server',
    exact: true,
  });
  await expect(conflict).toBeVisible();
  await expect(page.getByTestId('save-state')).toHaveText('Draft changed elsewhere');
  const refused = saves.length;
  // Autosave has stopped: a redo stays on this device.
  await page.keyboard.press('Control+y');
  await expect(card(page, 'wait')).toBeVisible();
  await page.waitForTimeout(1200);
  expect(saves).toHaveLength(refused);
  expect((await serverDraft(request, loopId)).draft.definition.description).toBe('from elsewhere');

  // Reloading the server draft starts the history afresh.
  await page.getByRole('button', { name: 'Reload server draft' }).click();
  await expect(conflict).toBeHidden();
  await expectIdle(page, 'undo');
  await expectIdle(page, 'redo');
  await expect(historyGroup(page, 'History, nothing to undo or redo')).toBeVisible();
  await showLoopPanel(page);
  await expect(page.getByLabel('Description')).toHaveValue('from elsewhere');
  await page.getByTestId('canvas').focus();
  await page.keyboard.press('Control+z');
  await expect(card(page, 'wait')).toBeVisible();
  await expect(page.getByLabel('Description')).toHaveValue('from elsewhere');
});

test('a press repeated where Undo or Redo was meets its kept empty slot, never the opposite action (#629, #269)', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, approvalLoop('qa undo slots'));
  const saves = draftSaves(page, loopId);
  await page.goto(`/app/loops/${loopId}/edit`);
  await showLoopPanel(page);
  const description = page.getByLabel('Description');
  const saved = () => expect(page.getByTestId('save-state')).toHaveText('All changes saved');
  await description.fill('kept slots');
  await expect(undoButton(page)).toBeVisible();
  await saved();
  const step = (await undoButton(page).getAttribute('title'))!.replace(/^Undo /, '');
  const undoSlot = await boxOf(historySlot(page, 'undo'));
  const redoSlot = await boxOf(historySlot(page, 'redo'));
  const undoAt = centre(undoSlot);
  const redoAt = centre(redoSlot);
  // Undo fills its own slot exactly; Redo's empty slot hits no button.
  expect(await boxOf(undoButton(page))).toEqual(undoSlot);
  expect(await historyHit(page, undoSlot)).toEqual({ slot: 'undo', button: 'undo' });
  expect(await historyHit(page, redoSlot)).toEqual({ slot: 'redo', button: null });

  // A trusted press on Undo undoes once. Redo comes in its own slot, not under the pointer, and
  // the same press again, single or double, meets Undo's empty slot and redoes nothing.
  await page.mouse.click(undoAt.x, undoAt.y);
  await expect(description).toHaveValue('');
  await saved();
  await expect(redoButton(page)).toHaveAccessibleName(`Redo ${step}`);
  expect(await boxOf(redoButton(page))).toEqual(redoSlot);
  expect(await boxOf(historySlot(page, 'undo'))).toEqual(undoSlot);
  expect(await historyHit(page, undoSlot)).toEqual({ slot: 'undo', button: null });
  let writes = saves.length;
  await page.mouse.click(undoAt.x, undoAt.y);
  await page.mouse.dblclick(undoAt.x, undoAt.y);
  await page.waitForTimeout(900);
  await expect(description).toHaveValue('');
  await expect(redoButton(page)).toHaveAccessibleName(`Redo ${step}`);
  expect(saves).toHaveLength(writes);

  // Redo likewise: one press redoes once, and presses repeated where it was undo nothing.
  await page.mouse.click(redoAt.x, redoAt.y);
  await expect(description).toHaveValue('kept slots');
  await saved();
  await expect(undoButton(page)).toHaveAccessibleName(`Undo ${step}`);
  expect(await boxOf(undoButton(page))).toEqual(undoSlot);
  expect(await historyHit(page, redoSlot)).toEqual({ slot: 'redo', button: null });
  writes = saves.length;
  await page.mouse.click(redoAt.x, redoAt.y);
  await page.mouse.dblclick(redoAt.x, redoAt.y);
  await page.waitForTimeout(900);
  await expect(description).toHaveValue('kept slots');
  await expect(undoButton(page)).toHaveAccessibleName(`Undo ${step}`);
  expect(saves).toHaveLength(writes);
});

test('on Apple platforms the keys are Cmd+Z and Cmd+Shift+Z', async ({ page, request }) => {
  const loopId = await createLoop(request, approvalLoop('qa undo mac'));
  const context = await page
    .context()
    .browser()!
    .newContext({
      baseURL: process.env['GG_E2E_BASE_URL'] ?? '',
      viewport: { width: 1440, height: 900 },
    });
  await context.addInitScript(() => {
    Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' });
    Object.defineProperty(Navigator.prototype, 'userAgentData', {
      configurable: true,
      get: () => ({ platform: 'macOS' }),
    });
  });
  const mac = await context.newPage();
  await mac.goto(`/app/loops/${loopId}/edit`);
  await expect(mac.getByRole('button', { name: 'Add Wait node' })).toBeVisible();
  const undo = undoButton(mac);
  await expect(undo).toHaveCount(0);
  await expect(redoButton(mac)).toHaveCount(0);
  await mac.getByRole('button', { name: 'Add Wait node' }).click();
  await expect(card(mac, 'wait')).toBeVisible();
  await expect(undo).toHaveAttribute('aria-keyshortcuts', 'Meta+Z');
  // Ctrl+Z is not the shortcut here.
  await mac.keyboard.press('Control+z');
  await expect(card(mac, 'wait')).toBeVisible();
  await mac.keyboard.press('Meta+z');
  await expect(card(mac, 'wait')).toHaveCount(0);
  await expect(redoButton(mac)).toHaveAttribute('aria-keyshortcuts', 'Meta+Shift+Z');
  await mac.keyboard.press('Meta+Shift+z');
  await expect(card(mac, 'wait')).toBeVisible();
  await context.close();
});

test('keeps the last 100 steps: 101 edits and 101 undos leave the first edit', async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const loopId = await createLoop(request, approvalLoop('qa undo limit'));
  await page.goto(`/app/loops/${loopId}/edit`);
  await showLoopPanel(page);
  const name = page.getByLabel('Name', { exact: true });
  const description = page.getByLabel('Description');
  // Alternating fields: every edit is a step of its own.
  for (let i = 1; i <= 101; i += 1) await (i % 2 === 1 ? name : description).fill(`edit ${i}`);
  await expect(name).toHaveValue('edit 101');
  await page.getByRole('heading', { name: 'Loop settings', exact: true }).focus();
  for (let i = 0; i < 101; i += 1) await page.keyboard.press('Control+z');
  await expect(name).toHaveValue('edit 1');
  await expect(description).toHaveValue('');
  await expectIdle(page, 'undo');
  await expect(page.getByRole('heading', { name: 'Loop settings', exact: true })).toBeFocused();
});
