import type { APIRequestContext, Locator, Page, TestInfo } from '@playwright/test';
import { approvalLoop, control, expect, publishLoop, test, uniqueLoopName } from './fixtures.js';

const STALE = 'Last observed, may be out of date';
const COMMANDS = [/Pause/, /Resume/, /Cancel run/, 'Replay...'];

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        enumerateDevices: async () => [],
        getUserMedia: async () => {
          throw new Error('Independent focus QA prohibits media capture');
        },
        addEventListener: () => {},
        removeEventListener: () => {},
      },
    });
  });
});

async function status(request: APIRequestContext, url: string, runId: string) {
  const response = await request.get(`${url}/runs/${runId}`);
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { status: string }).status;
}

async function waitingRun(page: Page, request: APIRequestContext) {
  const instance = await control(request, '/apps');
  const url = String(instance['url']);
  const instanceId = String(instance['instanceId']);
  const loopId = await publishLoop(
    request,
    approvalLoop(uniqueLoopName('Independent visible focus')),
    url,
  );
  const response = await request.post(`${url}/loops/${loopId}/runs`, {
    data: { triggerNodeId: 'start', input: {} },
  });
  expect(response.ok()).toBe(true);
  const { run } = (await response.json()) as { run: { id: string } };
  await expect.poll(() => status(request, url, run.id)).toBe('waiting');
  const writes: string[] = [];
  page.on('request', (sent) => {
    const path = new URL(sent.url()).pathname;
    if (sent.method() !== 'GET' && path.startsWith('/runs')) {
      writes.push(`${sent.method()} ${path}`);
    }
  });
  await page.goto(`${url}/app/runs/${run.id}`);
  const heading = page.getByRole('heading', { name: `Run ${run.id}`, exact: true });
  const header = page.locator('header').filter({ has: heading });
  await expect(heading).toBeVisible();
  await expect(page.getByText(STALE, { exact: true })).toBeHidden();
  await expect(header.getByRole('button', { name: /Pause/ })).toBeEnabled();
  const listener = (listening: boolean) =>
    control(request, '/api/listener', { instanceId, listening });
  const commandsAbsent = async () => {
    for (const name of COMMANDS) {
      await expect(header.getByRole('button', { name })).toHaveCount(0);
    }
  };
  const lose = async () => {
    await listener(false);
    await expect(page.getByText(STALE, { exact: true })).toBeVisible({ timeout: 20_000 });
    await commandsAbsent();
  };
  const recover = async () => {
    await listener(true);
    await expect(page.getByText(STALE, { exact: true })).toBeHidden({ timeout: 45_000 });
    await expect(header.getByRole('button', { name: 'Replay...', exact: true })).toBeEnabled();
  };
  return { url, runId: run.id, header, heading, writes, listener, lose, recover };
}

/** Move through the actual Tab order, preserving keyboard focus-visible modality. */
async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let i = 0; i < 80; i += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Target was not reachable within 80 Tab presses');
}

/** Capture rendered evidence before assertions, including on the known-bad baseline. */
async function visibleKeyboardLocation(
  page: Page,
  info: TestInfo,
  name: string,
  requireViewport = true,
) {
  const location = await page.evaluate(() => {
    const element = document.activeElement;
    if (!(element instanceof HTMLElement)) return null;
    const box = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    const ancestors = [];
    for (let current: HTMLElement | null = element; current; current = current.parentElement) {
      const css = getComputedStyle(current);
      ancestors.push({
        tag: current.tagName,
        className: current.className,
        display: css.display,
        visibility: css.visibility,
        opacity: css.opacity,
        clip: css.clip,
        clipPath: css.clipPath,
      });
    }
    const x = Math.min(innerWidth - 1, Math.max(0, box.left + box.width / 2));
    const y = Math.min(innerHeight - 1, Math.max(0, box.top + box.height / 2));
    const hit = document.elementFromPoint(x, y);
    return {
      tag: element.tagName,
      text: element.innerText,
      className: element.className,
      box: { x: box.x, y: box.y, width: box.width, height: box.height },
      viewport: { width: innerWidth, height: innerHeight },
      focusVisible: element.matches(':focus-visible'),
      outline: {
        width: parseFloat(style.outlineWidth),
        style: style.outlineStyle,
        color: style.outlineColor,
        offset: style.outlineOffset,
      },
      hitSelf: hit !== null && (hit === element || element.contains(hit)),
      ancestors,
    };
  });
  await info.attach(`${name}-metrics`, {
    body: JSON.stringify(location, null, 2),
    contentType: 'application/json',
  });
  await page.screenshot({ path: info.outputPath(`${name}.png`), fullPage: true });
  expect(location).not.toBeNull();
  if (!location) throw new Error('No HTMLElement has focus');
  expect(['BODY', 'HTML']).not.toContain(location.tag);
  expect(location.box.width).toBeGreaterThan(4);
  expect(location.box.height).toBeGreaterThan(4);
  if (requireViewport) {
    expect(location.box.x + location.box.width).toBeGreaterThan(0);
    expect(location.box.y + location.box.height).toBeGreaterThan(0);
    expect(location.box.x).toBeLessThan(location.viewport.width);
    expect(location.box.y).toBeLessThan(location.viewport.height);
    expect(location.hitSelf).toBe(true);
  }
  expect(location.focusVisible).toBe(true);
  expect(location.outline.width).toBeGreaterThanOrEqual(1.5);
  expect(['none', 'hidden']).not.toContain(location.outline.style);
  expect(location.outline.color).not.toBe('transparent');
  expect(location.outline.color).not.toMatch(/rgba\([^)]*,\s*0(?:\.0*)?\)$/);
  for (const ancestor of location.ancestors) {
    expect(ancestor.display).not.toBe('none');
    expect(ancestor.visibility).toBe('visible');
    expect(Number(ancestor.opacity)).toBeGreaterThan(0);
    expect(ancestor.clip).toBe('auto');
    expect(ancestor.clipPath).toBe('none');
  }
  return page.evaluateHandle(() => document.activeElement);
}

test('QA620 keyboard command removal remains visibly focused after outage and recovery', async ({
  page,
  request,
}, info) => {
  test.setTimeout(120_000);
  const run = await waitingRun(page, request);
  try {
    await tabTo(page, run.header.getByRole('button', { name: /Pause/ }));
    await visibleKeyboardLocation(page, info, 'pause-before-loss');
    await run.lose();
    const destination = await visibleKeyboardLocation(page, info, 'command-removed');
    await run.recover();
    expect(await destination.evaluate((element) => element === document.activeElement)).toBe(true);
    await visibleKeyboardLocation(page, info, 'command-recovered');
    expect(run.writes).toEqual([]);
  } finally {
    await run.listener(true);
  }
});

test('QA620 outage closes keyboard Replay onto a visible stable location without sending', async ({
  page,
  request,
}, info) => {
  test.setTimeout(120_000);
  const run = await waitingRun(page, request);
  try {
    await tabTo(page, run.header.getByRole('button', { name: 'Replay...', exact: true }));
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Replay as a new run' });
    await expect(dialog).toBeVisible();
    await run.lose();
    await expect(dialog).toBeHidden();
    const destination = await visibleKeyboardLocation(page, info, 'replay-expired');
    await run.recover();
    await expect(dialog).toBeHidden();
    expect(await destination.evaluate((element) => element === document.activeElement)).toBe(true);
    await visibleKeyboardLocation(page, info, 'replay-recovered');
    expect(run.writes).toEqual([]);
  } finally {
    await run.listener(true);
  }
});

test('QA620 outage and recovery do not steal unrelated draft input focus', async ({
  page,
  request,
}, info) => {
  test.setTimeout(120_000);
  const run = await waitingRun(page, request);
  const input = page.getByLabel('Input (JSON)', { exact: true });
  try {
    await tabTo(page, input);
    await page.keyboard.press('Control+A');
    await page.keyboard.type('{"independent":"keep this draft"}');
    await run.lose();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('{"independent":"keep this draft"}');
    // This untouched field must retain focus, not force a scroll when outage notices reflow.
    await visibleKeyboardLocation(page, info, 'draft-during-loss', false);
    await run.recover();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('{"independent":"keep this draft"}');
    await visibleKeyboardLocation(page, info, 'draft-after-recovery', false);
    expect(run.writes).toEqual([]);
  } finally {
    await run.listener(true);
  }
});

test('QA620 external pause removes a focused command without hiding the keyboard location', async ({
  page,
  request,
}, info) => {
  test.setTimeout(90_000);
  const run = await waitingRun(page, request);
  await tabTo(page, run.header.getByRole('button', { name: /Pause/ }));
  const paused = await request.post(`${run.url}/runs/${run.runId}/pause`);
  expect(paused.ok()).toBe(true);
  await expect(run.header.getByRole('button', { name: /Pause/ })).toHaveCount(0);
  const destination = await visibleKeyboardLocation(page, info, 'externally-paused');
  const snapshot = await request.get(`${run.url}/runs/${run.runId}`);
  const current = (await snapshot.json()) as { recovery: { observedSeq: number } };
  const resumed = await request.post(`${run.url}/runs/${run.runId}/resume`, {
    data: { observedSeq: current.recovery.observedSeq },
  });
  expect(resumed.ok()).toBe(true);
  await expect(run.header.getByRole('button', { name: /Pause/ })).toBeVisible();
  expect(await destination.evaluate((element) => element === document.activeElement)).toBe(true);
  await visibleKeyboardLocation(page, info, 'externally-resumed');
  expect(run.writes).toEqual([]);
});

test('QA620 normal keyboard Replay cancellation restores visible opener focus', async ({
  page,
  request,
}, info) => {
  const run = await waitingRun(page, request);
  const replay = run.header.getByRole('button', { name: 'Replay...', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Replay as a new run' });
  await tabTo(page, replay);
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(replay).toBeFocused();
  await visibleKeyboardLocation(page, info, 'replay-escape');
  await page.keyboard.press('Enter');
  await expect(dialog).toBeVisible();
  await tabTo(page, dialog.getByRole('button', { name: 'Cancel', exact: true }));
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
  await expect(replay).toBeFocused();
  await visibleKeyboardLocation(page, info, 'replay-cancel');
  expect(run.writes).toEqual([]);
});

test('QA620 keyboard notice dismissal has a visible fallback while commands are absent', async ({
  page,
  request,
}, info) => {
  test.setTimeout(120_000);
  const run = await waitingRun(page, request);
  const refusal = 'Independent fixture refused Pause';
  await page.route(`**/runs/${run.runId}/pause`, (route) =>
    route.fulfill({
      status: 409,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'about:blank',
        title: 'Conflict',
        status: 409,
        code: 'CONFLICT',
        detail: refusal,
      }),
    }),
  );
  try {
    await tabTo(page, run.header.getByRole('button', { name: /Pause/ }));
    await page.keyboard.press('Enter');
    const notice = page.getByRole('group', { name: 'Run command failure' });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText(refusal);
    expect(run.writes).toEqual([`POST /runs/${run.runId}/pause`]);
    await run.lose();
    await tabTo(page, notice.getByRole('button'));
    await page.keyboard.press('Enter');
    await expect(notice).toBeHidden();
    const destination = await visibleKeyboardLocation(page, info, 'failure-dismissed-offline');
    await run.recover();
    expect(await destination.evaluate((element) => element === document.activeElement)).toBe(true);
    await visibleKeyboardLocation(page, info, 'failure-dismissal-recovered');
    expect(run.writes).toEqual([`POST /runs/${run.runId}/pause`]);
  } finally {
    await run.listener(true);
    await page.unrouteAll({ behavior: 'wait' });
  }
});
