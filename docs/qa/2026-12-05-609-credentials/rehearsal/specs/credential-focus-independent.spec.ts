import type { APIRequestContext, Page, TestInfo } from '@playwright/test';
import { approvalLoop, control, expect, publishLoop, test, uniqueLoopName } from './fixtures.js';
import { stubMedia, tabTo, visibleKeyboardLocation } from './qa-focus-support.js';

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });
const KEY_STORAGE = 'graphgoblin-api-key';
const STALE = 'Last observed, may be out of date';

async function setup(page: Page, request: APIRequestContext, responseStatus: 409 | 401) {
  const instance = await control(request, '/apps');
  const url = String(instance['url']);
  const instanceId = String(instance['instanceId']);
  expect([4747, 4748, 5661]).not.toContain(Number(new URL(url).port));
  const loopId = await publishLoop(request, approvalLoop(uniqueLoopName('Credential focus')), url);
  const started = await request.post(`${url}/loops/${loopId}/runs`, {
    data: { triggerNodeId: 'start', input: {} },
  });
  expect(started.status()).toBe(202);
  const { run } = (await started.json()) as { run: { id: string } };
  await expect.poll(async () => {
    const response = await request.get(`${url}/runs/${run.id}`);
    return ((await response.json()) as { status: string }).status;
  }).toBe('waiting');
  await page.context().addInitScript(stubMedia);
  await page.addInitScript(({ name }) => localStorage.setItem(name, 'qa-simulated-first'), {
    name: KEY_STORAGE,
  });
  // Dummy generations exercise the app's credential handling; no dummy bearer reaches the API.
  await page.context().route('**/*', async (route) => {
    const headers = { ...route.request().headers() };
    delete headers['authorization'];
    await route.continue({ headers });
  });
  const writes: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== 'GET' && path.startsWith('/runs')) {
      writes.push(`${request.method()} ${path}`);
    }
  });
  await page.route(`**/runs/${run.id}/replay`, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    await route.fulfill({
      status: responseStatus,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        status: responseStatus,
        code: responseStatus === 401 ? 'UNAUTHORIZED' : 'REPLAY_EXISTS',
        detail: 'Prior fixture result names private-fixture-run-id',
      }),
    });
  });
  await page.goto(`${url}/app/runs/${run.id}`);
  const heading = page.getByRole('heading', { name: `Run ${run.id}`, exact: true });
  const header = page.locator('header').filter({ has: heading });
  await expect(heading).toBeVisible();
  const replay = header.getByRole('button', { name: 'Replay...', exact: true });
  await expect(replay).toBeEnabled();
  await tabTo(page, replay);
  await page.keyboard.press('Enter');
  const review = page.getByRole('dialog', { name: 'Replay as a new run' });
  await expect(review).toBeVisible();
  await review.getByLabel('Replay from node').selectOption('approve');
  await tabTo(page, review.getByRole('button', { name: 'Create replay run', exact: true }));
  await page.keyboard.press('Enter');
  return {
    url, instanceId, runId: run.id, writes, header, replay, review,
    feedback: header.locator('[data-run-command-feedback]'),
    listener: (listening: boolean) => control(request, '/api/listener', { instanceId, listening }),
  };
}

async function receipt(info: TestInfo, name: string, value: unknown) {
  await info.attach(name, { body: JSON.stringify(value, null, 2), contentType: 'application/json' });
}

test('QA609 earlier sent review keeps truthful guidance and visible focus through outage and recovery', async ({ page, request }, info) => {
  test.setTimeout(120_000);
  const run = await setup(page, request, 409);
  const other = await page.context().newPage();
  try {
    await expect(run.review.getByRole('group', { name: 'Run command failure' })).toContainText('private-fixture-run-id');
    expect(run.writes).toEqual([`POST /runs/${run.runId}/replay`]);
    await other.goto(`${run.url}/app/runs`);
    const currentRead = page.waitForResponse((response) =>
      response.request().method() === 'GET' &&
      new URL(response.url()).pathname === `/runs/${run.runId}` && response.ok(),
    );
    await other.evaluate((name) => localStorage.setItem(name, 'qa-simulated-second'), KEY_STORAGE);
    await currentRead;
    await page.bringToFront();
    await expect(run.review).toHaveCount(0);
    await expect(run.feedback).toContainText('A choice from it was already sent');
    await expect(page.locator('body')).not.toContainText('Nothing was sent');
    await expect(page.locator('body')).not.toContainText('private-fixture-run-id');
    await expect(run.replay).toBeFocused();
    await visibleKeyboardLocation(page, info, 'earlier-sent-review-closed');

    await run.listener(false);
    await expect(page.getByText(STALE, { exact: true })).toBeVisible({ timeout: 20_000 });
    await expect(run.replay).toHaveCount(0);
    await expect(run.feedback).toBeFocused();
    const destination = await visibleKeyboardLocation(page, info, 'earlier-sent-offline-guidance');
    const notice = run.header.getByRole('group', { name: 'Run command notice' });
    await tabTo(page, notice.getByRole('button', { name: 'Dismiss notice' }));
    await page.keyboard.press('Enter');
    await expect(notice).toBeHidden();
    await expect(run.feedback).toBeFocused();
    await visibleKeyboardLocation(page, info, 'earlier-sent-dismissed-offline');
    await expect(run.feedback).toContainText('A choice from it was already sent');
    await run.listener(true);
    await expect(page.getByText(STALE, { exact: true })).toBeHidden({ timeout: 45_000 });
    await expect(run.replay).toBeEnabled();
    expect(await destination.evaluate((element) => element === document.activeElement)).toBe(true);
    await visibleKeyboardLocation(page, info, 'earlier-sent-recovered-guidance');

    // A newly opened review has no earlier attempt. Closing it across a third generation says so.
    await tabTo(page, run.replay);
    await page.keyboard.press('Enter');
    await expect(run.review).toBeVisible();
    await other.evaluate((name) => localStorage.setItem(name, 'qa-simulated-third'), KEY_STORAGE);
    await page.bringToFront();
    await expect(run.review).toHaveCount(0);
    await expect(run.feedback).toContainText('Nothing was sent');
    await expect(run.feedback).not.toContainText('already sent');
    await expect(run.replay).toBeFocused();
    await visibleKeyboardLocation(page, info, 'fresh-unsent-review-closed');
    expect(run.writes).toEqual([`POST /runs/${run.runId}/replay`]);
    await receipt(info, '609-prior-send-cause', { simulated: true, responseStatus: 409, writes: run.writes, priorDetailHidden: true, generations: 3 });
  } finally {
    await run.listener(true);
    await other.close();
    await page.context().unrouteAll({ behavior: 'wait' });
  }
});

test('QA609 own 401 reports refusal and keeps focus with the API-key prompt without resending', async ({ page, request }, info) => {
  const run = await setup(page, request, 401);
  const key = page.getByLabel('API key', { exact: true });
  try {
    await expect(run.review).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'API key required' })).toBeVisible();
    await expect(key).toBeFocused();
    await expect(run.feedback).toContainText('Replay was refused because the API did not accept its API key.');
    await expect(page.locator('body')).not.toContainText('Nothing was sent');
    await expect(page.locator('body')).not.toContainText('was requested before');
    await expect(page.locator('body')).not.toContainText('private-fixture-run-id');
    await visibleKeyboardLocation(page, info, 'own-401-key-prompt');
    await expect(key).toBeFocused();
    expect(run.writes).toEqual([`POST /runs/${run.runId}/replay`]);
    await page.keyboard.press('Control+A');
    await page.keyboard.type('qa-simulated-second');
    await tabTo(page, page.getByRole('button', { name: 'Use key', exact: true }));
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: 'API key required' })).toHaveCount(0);
    await expect(run.replay).toBeEnabled();
    const failure = run.header.getByRole('group', { name: 'Run command failure' });
    await expect(failure).toContainText('Replay was refused');
    await tabTo(page, failure.getByRole('button', { name: 'Dismiss notice' }));
    await page.keyboard.press('Enter');
    await expect(failure).toBeHidden();
    await expect(run.replay).toBeFocused();
    await expect(run.feedback).toContainText('Replay was refused because the API did not accept its API key.');
    await visibleKeyboardLocation(page, info, 'own-401-dismissed-after-new-key');
    expect(run.writes).toEqual([`POST /runs/${run.runId}/replay`]);
    await receipt(info, '609-own-refusal-cause', { simulated: true, responseStatus: 401, writes: run.writes, priorDetailHidden: true, promptRetainedFocus: true });
  } finally {
    await page.context().unrouteAll({ behavior: 'wait' });
  }
});
