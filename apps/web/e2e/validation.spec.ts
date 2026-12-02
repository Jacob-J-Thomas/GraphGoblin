import { CURRENT_DEFINITION_FORMAT } from '@graphgoblin/contracts';
/**
 * Regression specs for #15: validation issues as a badge with a popover on each node, the same
 * badge beside the node editor's title, and the loop's counts beside Publish, in a real browser:
 * hover and keyboard paths, the top layer, placement at the viewport's edge, and dragging, which
 * jsdom cannot show.
 */
import type { APIRequestContext, Page } from '@playwright/test';
import { approvalLoop, closeNode, expect, openNode, showLoopPanel, test } from './fixtures.js';

async function createLoop(request: APIRequestContext, definition: unknown): Promise<string> {
  const created = await request.post('/loops', { data: { definition } });
  expect(created.status()).toBe(201);
  return ((await created.json()) as { loop: { id: string } }).loop.id;
}

const card = (page: Page, id: string) => page.locator(`.react-flow__node[data-id="${id}"]`);
const badge = (page: Page, id: string) =>
  card(page, id).getByRole('button', { name: new RegExp(`^\\d+ issues? on ${id}$`) });
const popover = (page: Page, id: string) => page.getByRole('dialog', { name: `Issues on ${id}` });

const mutate = (id: string, ui: { x: number; y: number }) => ({
  id,
  kind: 'mutate',
  label: id,
  config: { operations: [{ op: 'append-message', role: 'note', content: 'x' }] },
  ui,
});

/**
 * The approval loop plus nodes with one or two errors:
 * `done` has an invalid return expression, `stray` is unconnected and unreachable,
 * and `late` is an unreachable exit with the same expression error.
 */
function issuesLoop(name: string) {
  const loop = approvalLoop(name);
  const invalidReturn = { returns: '(' };
  return {
    ...loop,
    nodes: [
      ...loop.nodes.map((n) => (n.id === 'done' ? { ...n, config: invalidReturn } : n)),
      mutate('stray', { x: 260, y: 260 }),
      { id: 'late', kind: 'exit', label: 'Late', config: invalidReturn, ui: { x: 520, y: 260 } },
    ],
  };
}

/** Open the trigger's editor and type text that is not JSON into its input schema. */
async function breakInputSchema(page: Page): Promise<void> {
  await openNode(page, 'start');
  await page.locator('[data-field="inputSchema"] .cm-content').click();
  await page.keyboard.type('{"type": ');
  await closeNode(page);
}

test('badges count node issues and identify errors with text and icons', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, issuesLoop('qa badges'));
  await page.goto(`/app/loops/${loopId}/edit`);
  // One issue: the icon alone; its accessible name carries the count.
  const done = badge(page, 'done');
  await expect(done).toHaveAccessibleName('1 issue on done');
  await expect(done).toHaveText('');
  await expect(done.locator('svg')).toHaveAttribute('data-icon', 'failed');
  // Several: the count too; any error makes it a cross.
  await expect(badge(page, 'stray')).toHaveAccessibleName('2 issues on stray');
  await expect(badge(page, 'stray')).toHaveText('2');
  await expect(badge(page, 'stray').locator('svg')).toHaveAttribute('data-icon', 'failed');
  const late = badge(page, 'late');
  await expect(late).toHaveAccessibleName('2 issues on late');
  await expect(late.locator('svg')).toHaveAttribute('data-icon', 'failed');
  await expect(card(page, 'start').getByRole('button')).toHaveCount(0);
  // At least 24 px across, before the canvas zoom.
  const size = await done.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]);
  expect(Math.min(...size)).toBeGreaterThanOrEqual(24);
  // The counts beside Publish come from the same list.
  await expect(page.getByRole('button', { name: '5 errors' })).toBeVisible();

  // The popover names both the expression and graph errors.
  await late.click();
  const list = popover(page, 'late');
  await expect(list).toContainText('2 errors on late');
  await expect(list.getByRole('button', { name: /^Error NODE_UNREACHABLE/ })).toBeVisible();
  await expect(list.getByRole('button', { name: /^Error EXPRESSION_INVALID/ })).toBeVisible();
});

test('hover: the popover opens, stays while the pointer is in it, and choosing an issue focuses its field', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, approvalLoop('qa badge hover'));
  await page.goto(`/app/loops/${loopId}/edit`);
  await breakInputSchema(page);
  const start = badge(page, 'start');
  await expect(start).toHaveAccessibleName('1 issue on start');

  await start.hover();
  const list = popover(page, 'start');
  await expect(list).toBeVisible();
  await expect(start).toHaveAttribute('aria-expanded', 'true');
  // In the top layer, and not scaled by the canvas.
  expect(await list.evaluate((el) => el.matches(':popover-open'))).toBe(true);
  // The pointer moves into it: it stays, well past the grace period.
  const row = list.getByRole('button', { name: /FIELD_INPUT_INVALID/ });
  await expect(row).toContainText('config.inputSchema');
  await row.hover();
  await page.waitForTimeout(600);
  await expect(list).toBeVisible();
  // Leaving both closes it shortly after.
  await page.mouse.move(700, 120);
  await expect(list).toBeHidden();

  // Hover again and choose the issue: the node opens with the field focused.
  await start.hover();
  await row.click();
  const editor = page.getByRole('dialog', { name: 'Edit trigger start' });
  await expect(editor).toBeVisible();
  await expect(editor.locator('[data-field="inputSchema"] .cm-content')).toBeFocused();
  await expect(list).toBeHidden();
  // The editor's own badge, beside its title, lists it too.
  await expect(editor.getByRole('button', { name: '1 issue on start' })).toBeVisible();
});

test('keyboard: Tab to the badge opens it, Enter keeps it, the arrow keys reach a row, Esc closes it', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, approvalLoop('qa badge keys'));
  await page.goto(`/app/loops/${loopId}/edit`);
  await breakInputSchema(page);
  const start = badge(page, 'start');
  const list = popover(page, 'start');
  const row = list.getByRole('button', { name: /FIELD_INPUT_INVALID/ });

  // From the node, Tab reaches its badge, which opens the popover on focus.
  await card(page, 'start').focus();
  await page.keyboard.press('Tab');
  await expect(start).toBeFocused();
  await expect(list).toBeVisible();
  // Enter keeps it open (a second Enter would close it); ArrowDown moves into it.
  await page.keyboard.press('Enter');
  await expect(list).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(row).toBeFocused();
  // Esc closes it and puts focus back on the badge.
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await expect(start).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Tab moves from the badge into the list, as it comes next; Enter chooses.
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await expect(list).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(row).toBeFocused();
  await page.keyboard.press('Enter');
  const editor = page.getByRole('dialog', { name: 'Edit trigger start' });
  await expect(editor).toBeVisible();
  await expect(editor.locator('[data-field="inputSchema"] .cm-content')).toBeFocused();

  // In the editor, the badge's popover closes on Esc without closing the editor.
  await editor.getByRole('button', { name: '1 issue on start' }).click();
  await expect(page.getByRole('dialog', { name: 'Issues on start' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Issues on start' })).toBeHidden();
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('button', { name: '1 issue on start' })).toBeFocused();
});

test('Discard the unparsed text in the popover drops unparsed text and its issue', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, approvalLoop('qa badge discard'));
  await page.goto(`/app/loops/${loopId}/edit`);
  await breakInputSchema(page);
  await expect(page.getByRole('button', { name: '1 error' })).toBeVisible();
  await badge(page, 'start').click();
  await popover(page, 'start')
    .getByRole('button', { name: 'Discard the unparsed text at inputSchema' })
    .click();
  await expect(badge(page, 'start')).toHaveCount(0);
  await expect(page.getByText('Ready to publish')).toBeVisible();
  // The badge went with its last issue: focus is on the node, not lost.
  await expect(card(page, 'start')).toBeFocused();
  const editor = await openNode(page, 'start');
  await expect(editor.locator('[data-field="inputSchema"] .cm-content')).not.toContainText('type');
});

test('an issue only the server finds (a bad cron expression) shows on the badge after a save', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, {
    schemaVersion: CURRENT_DEFINITION_FORMAT,
    name: 'qa badge cron',
    nodes: [
      {
        id: 'nightly',
        kind: 'trigger',
        label: 'Nightly',
        config: { type: 'cron', expression: '0 2 * * *' },
        ui: { x: 0, y: 80 },
      },
      { id: 'done', kind: 'exit', label: 'Done', config: {}, ui: { x: 320, y: 80 } },
    ],
    edges: [{ id: 'e1', from: { node: 'nightly', port: 'out' }, to: { node: 'done' } }],
  });
  await page.goto(`/app/loops/${loopId}/edit`);
  await expect(page.getByText('Ready to publish')).toBeVisible();
  const editor = await openNode(page, 'nightly');
  await editor.getByRole('button', { name: 'Advanced Cron expression' }).click();
  await editor.getByLabel('Cron expression').fill('every night');
  await closeNode(page);
  await expect(page.getByTestId('save-state')).toHaveText('All changes saved');
  const nightly = badge(page, 'nightly');
  await expect(nightly).toHaveAccessibleName('1 issue on nightly');
  await expect(page.getByRole('button', { name: '1 error' })).toBeVisible();
  await nightly.click();
  const row = popover(page, 'nightly').getByRole('button', { name: /CRON_INVALID/ });
  await expect(row).toContainText('cron trigger "nightly"');
  const message = (await row.locator('span.text-sm').textContent()) ?? '';
  await page.keyboard.press('Escape');
  // Publish refuses with the same message.
  await page.getByRole('button', { name: 'Publish' }).click();
  const failed = page.getByRole('group', { name: 'Publish failed' });
  await expect(failed).toBeVisible();
  await expect(failed).toContainText(message);
});

test('a reloaded server draft is checked again, not answered from the draft loaded first (review F3)', async ({
  page,
  request,
}) => {
  const definition = (expression: string) => ({
    schemaVersion: CURRENT_DEFINITION_FORMAT,
    name: 'qa reload check',
    nodes: [
      {
        id: 'nightly',
        kind: 'trigger',
        label: 'Nightly',
        config: { type: 'cron', expression },
        ui: { x: 0, y: 80 },
      },
      { id: 'done', kind: 'exit', label: 'Done', config: {}, ui: { x: 320, y: 80 } },
    ],
    edges: [{ id: 'e1', from: { node: 'nightly', port: 'out' }, to: { node: 'done' } }],
  });
  const loopId = await createLoop(request, definition('0 2 * * *'));
  await page.goto(`/app/loops/${loopId}/edit`);
  await expect(page.getByText('Ready to publish')).toBeVisible();
  // Another client saves a draft whose cron expression the API refuses.
  const elsewhere = await request.put(`/loops/${loopId}/draft`, {
    data: { definition: definition('every night') },
  });
  expect(elsewhere.ok()).toBe(true);
  // An edit here meets the conflict; reloading loads the other draft at revision 0 again.
  await showLoopPanel(page);
  await page.getByLabel('Description').fill('mine');
  const conflict = page.getByRole('group', { name: 'The draft changed on the server' });
  await expect(conflict).toBeVisible();
  await page.getByRole('button', { name: 'Reload server draft' }).click();
  await expect(conflict).toBeHidden();
  await expect(badge(page, 'nightly')).toHaveAccessibleName('1 issue on nightly');
  await expect(page.getByRole('button', { name: '1 error' })).toBeVisible();
  await expect(page.getByText('Ready to publish')).toBeHidden();
  await badge(page, 'nightly').click();
  await expect(
    popover(page, 'nightly').getByRole('button', { name: /CRON_INVALID/ }),
  ).toBeVisible();
});

test('loop-level issues stay in sight beside Publish, which refuses with the same message', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, {
    schemaVersion: CURRENT_DEFINITION_FORMAT,
    name: 'qa badge no exit',
    nodes: [
      {
        id: 'start',
        kind: 'trigger',
        label: 'Start',
        config: { type: 'manual' },
        ui: { x: 0, y: 80 },
      },
    ],
    edges: [],
  });
  await page.goto(`/app/loops/${loopId}/edit`);
  const indicator = page.getByRole('button', { name: '3 errors' });
  await indicator.hover();
  const list = page.getByRole('dialog', { name: 'Loop issues' });
  await expect(list).toBeVisible();
  const loopGroup = list.getByRole('group', { name: 'Loop and connections' });
  await expect(loopGroup).toContainText('NO_EXIT');
  await expect(loopGroup).toContainText('a loop needs at least one exit node');
  await expect(list.getByRole('group', { name: 'Nodes' }).getByRole('button')).toHaveText([
    'start: 2 issues',
  ]);
  await page.keyboard.press('Escape');
  await expect(list).toBeHidden();
  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.getByRole('group', { name: 'Publish failed' })).toContainText(
    'a loop needs at least one exit node',
  );

  // A node row opens that node.
  await indicator.click();
  await list.getByRole('button', { name: 'start: 2 issues' }).click();
  await expect(page.getByRole('dialog', { name: 'Edit trigger start' })).toBeVisible();
});

test('a popover by the viewport’s edge stays inside it and never covers its badge', async ({
  page,
  request,
}) => {
  await page.setViewportSize({ width: 900, height: 600 });
  const loopId = await createLoop(request, {
    ...approvalLoop('qa badge edge'),
    nodes: [...approvalLoop('x').nodes, mutate('corner', { x: 760, y: 460 })],
  });
  await page.goto(`/app/loops/${loopId}/edit`);
  const corner = badge(page, 'corner');
  await corner.click();
  const list = popover(page, 'corner');
  await expect(list).toBeVisible();
  const pop = (await list.boundingBox())!;
  const own = (await corner.boundingBox())!;
  expect(pop.x).toBeGreaterThanOrEqual(0);
  expect(pop.y).toBeGreaterThanOrEqual(0);
  expect(pop.x + pop.width).toBeLessThanOrEqual(900);
  expect(pop.y + pop.height).toBeLessThanOrEqual(600);
  const overlaps =
    pop.x < own.x + own.width &&
    own.x < pop.x + pop.width &&
    pop.y < own.y + own.height &&
    own.y < pop.y + pop.height;
  expect(overlaps).toBe(false);
  // Near the bottom it opens above its badge.
  if (own.y > 300) expect(pop.y + pop.height).toBeLessThanOrEqual(own.y);
});

test('dragging a node with its popover open moves the node and closes the popover', async ({
  page,
  request,
}) => {
  const loopId = await createLoop(request, issuesLoop('qa badge drag'));
  await page.goto(`/app/loops/${loopId}/edit`);
  const stray = badge(page, 'stray');
  await stray.click();
  const list = popover(page, 'stray');
  await expect(list).toBeVisible();
  // Pressing the badge started no drag and opened no editor.
  await expect(page.getByRole('dialog', { name: /^Edit / })).toHaveCount(0);

  const node = card(page, 'stray');
  const before = (await node.boundingBox())!;
  await page.mouse.move(before.x + 60, before.y + 12);
  await page.mouse.down();
  await page.mouse.move(before.x + 100, before.y + 60, { steps: 6 });
  await page.mouse.move(before.x + 160, before.y + 120, { steps: 6 });
  await page.mouse.up();
  await expect(list).toBeHidden();
  const after = (await node.boundingBox())!;
  expect(after.x - before.x).toBeGreaterThan(50);
  expect(after.y - before.y).toBeGreaterThan(50);
  await expect(page.getByRole('dialog', { name: /^Edit / })).toHaveCount(0);

  // A zoom closes it too, and a zoomed canvas does not scale it (it is in the top layer).
  await page.locator('.react-flow__controls-zoomin').click();
  await page.locator('.react-flow__controls-zoomin').click();
  await stray.click();
  await expect(list).toBeVisible();
  const scale = await list.evaluate(
    (el: HTMLElement) => el.getBoundingClientRect().width / el.offsetWidth,
  );
  expect(scale).toBeCloseTo(1, 2);
  // A wheel over the open popover scrolls it (`nowheel`) and never reaches the canvas, so a
  // fixed point can miss: wheel at a point the browser hits as the bare canvas pane in the
  // current layout, and check that the viewport moved.
  const canvas = (await page.getByTestId('canvas').boundingBox())!;
  const pane = await page.evaluate((box) => {
    for (let y = box.y + box.height - 24; y > box.y + 24; y -= 16)
      for (let x = box.x + box.width - 24; x > box.x + 24; x -= 16) {
        const hit = document.elementFromPoint(x, y);
        if (hit?.classList.contains('react-flow__pane')) return { x, y };
      }
    return null;
  }, canvas);
  expect(pane, 'a point the browser hits as the bare canvas pane').not.toBeNull();
  const viewport = page.locator('.react-flow__viewport');
  const transform = () => viewport.evaluate((el) => getComputedStyle(el).transform);
  const viewBefore = await transform();
  await page.mouse.move(pane!.x, pane!.y);
  await page.mouse.wheel(0, 300);
  await expect.poll(transform).not.toBe(viewBefore);
  await expect(list).toBeHidden();
});
