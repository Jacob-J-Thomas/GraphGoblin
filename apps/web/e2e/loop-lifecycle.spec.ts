import type { Page } from '@playwright/test';
import {
  approvalLoop,
  closeNode,
  expect,
  openNode,
  publishLoop,
  removeEdgeOnCanvas,
  test,
} from './fixtures.js';

function handle(page: Page, nodeId: string, handleId: string) {
  return page.locator(`.react-flow__handle[data-nodeid="${nodeId}"][data-handleid="${handleId}"]`);
}

test('draw a loop in the editor, publish it, run it, watch events, and provide input', async ({
  page,
  request,
}) => {
  await page.goto('/app/loops');
  await page.getByLabel('New loop name').fill('e2e approval');
  await page.getByRole('button', { name: 'Create' }).click();
  await expect(page).toHaveURL(/\/app\/loops\/[0-9A-Z]{26}\/edit$/);
  await expect(page.getByRole('heading', { name: 'e2e approval' })).toBeVisible();

  // Add a wait node from the palette and rewire start -> wait -> done on the canvas.
  await page.getByRole('button', { name: 'Add Wait node' }).click();
  await expect(page.getByTestId('node-wait')).toBeVisible();
  const start = await openNode(page, 'start');
  await expect(start).toHaveAccessibleName('Edit trigger start');
  // The node editor no longer lists or removes connections (#207): the canvas does.
  await expect(start.getByRole('region', { name: 'Connections' })).toHaveCount(0);
  await closeNode(page);
  await removeEdgeOnCanvas(page, 'e1');
  await page.locator('.react-flow__controls-fitview').click();

  await handle(page, 'start', 'out').dragTo(handle(page, 'wait', 'in'));
  await handle(page, 'wait', 'out').dragTo(handle(page, 'done', 'in'));
  await expect(page.getByText('Ready to publish')).toBeVisible();

  // A connection into a trigger is refused by the canvas.
  await expect(handle(page, 'done', 'out')).toHaveCount(0);
  await expect(page.getByText('Ready to publish')).toBeVisible();

  await page.getByRole('button', { name: 'Publish' }).click();
  await expect(page.locator('[data-notice]').getByText('Published version 1.')).toBeVisible();

  // Runs start from Runs: the toolbar's Open in Runs opens the New run flow for this loop.
  await page.getByRole('link', { name: 'Open in Runs' }).first().click();
  await expect(page).toHaveURL(/\/app\/runs\/new\?loop=[0-9A-Z]{26}$/);
  // The departing editor can still be mounted while New Run loads its loop selector.
  await expect(page.getByLabel('Loop', { exact: true })).toHaveValue(/^[0-9A-Z]{26}$/);
  await page.getByRole('button', { name: 'Start run' }).click();
  await expect(page).toHaveURL(/\/app\/runs\/[0-9A-Z]{26}$/);

  const timeline = page.getByRole('list', { name: 'Timeline' });
  await expect(timeline.getByText('run.waiting')).toBeVisible();
  await expect(page.getByText('Input requested')).toBeVisible();
  await expect(page.getByText('Approve?')).toBeVisible();

  const runId = new URL(page.url()).pathname.split('/').at(-1)!;
  const observed = await (await request.get('/runs/' + runId)).json();
  const posted = page.waitForRequest(
    (req) => req.method() === 'POST' && req.url().endsWith('/runs/' + runId + '/input'),
  );
  await page.getByLabel('Input (JSON)').fill('{"approved": true}');
  await page.getByRole('button', { name: 'Submit input' }).click();
  expect((await posted).postDataJSON()).toEqual({
    waitId: observed.waiting.waitId,
    input: { approved: true },
  });
  await expect(timeline.getByText('run.finished')).toBeVisible();
  await expect(page.locator('[data-status="succeeded"]')).toBeVisible();
  await expect(page.getByLabel('Messages')).toContainText('approved');
  const duplicate = await request.post('/runs/' + runId + '/input', {
    data: { waitId: observed.waiting.waitId, input: false },
  });
  expect(duplicate.status()).toBe(409);
  expect(await duplicate.json()).toMatchObject({ code: 'WAIT_MISMATCH' });

  // The run shows on the runs list, linked from its loop's last-run status.
  await page.getByRole('link', { name: 'Loops' }).click();
  await expect(
    page.getByRole('row', { name: /e2e approval/ }).locator('[data-status="succeeded"]'),
  ).toBeVisible();
});

test('cancel a waiting run from the inspector', async ({ page, request }) => {
  const loopId = await publishLoop(request, approvalLoop('e2e cancel'));
  await page.goto(`/app/runs/new?loop=${loopId}`);
  await page.getByRole('button', { name: 'Start run' }).click();
  await expect(page.getByText('Input requested')).toBeVisible();

  await page.getByRole('button', { name: 'Cancel run' }).click();
  await expect(page.locator('[data-status="cancelled"]').first()).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Timeline' }).getByText('run.cancelled'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel run' })).toHaveCount(0);

  // A reload resumes from the stored cursor: the timeline is complete and not duplicated.
  const count = await page.getByRole('list', { name: 'Timeline' }).getByRole('button').count();
  await page.reload();
  await expect(page.getByRole('list', { name: 'Timeline' }).getByRole('button')).toHaveCount(count);
});
