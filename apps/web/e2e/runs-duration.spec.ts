/**
 * #860: the Runs list's Duration column in Edge, against the real API. A finished run shows its
 * total and keeps it; an unfinished run's value grows each time the list refreshes itself, with no
 * reload; and the column fits a phone-width window and the first width where rows stop stacking.
 */
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import { approvalLoop, expect, publishLoop, test, uniqueLoopName } from './fixtures.js';

/** A value the column shows: `45s`, `3m 05s`, `2h 04m` or `1d 2h`, never the dash. */
const FORMATTED = /^(\d+s|\d+m \d{2}s|\d+h \d{2}m|\d+d \d+h)$/;
const UNIT_SECONDS: Partial<Record<string, number>> = { d: 86_400, h: 3_600, m: 60, s: 1 };

/** A shown duration in seconds, to compare two readings of the same row. */
function seconds(text: string | null): number {
  const value = text?.trim() ?? '';
  expect(value).toMatch(FORMATTED);
  let total = 0;
  for (const token of value.split(' ')) {
    total += Number(token.slice(0, -1)) * (UNIT_SECONDS[token.slice(-1)] ?? 0);
  }
  return total;
}

/** The Duration cell in a run's row of the Runs list. */
function durationCell(page: Page, runId: string): Locator {
  return page
    .getByRole('link', { name: runId, exact: true })
    .locator('xpath=ancestor::tr[1]')
    .locator('td[data-label="Duration"]');
}

async function startRun(request: APIRequestContext, loopId: string): Promise<string> {
  const started = await request.post(`/loops/${loopId}/runs`, { data: { input: {} } });
  expect(started.ok()).toBe(true);
  const body = (await started.json()) as { id?: string; run?: { id?: string } };
  const id = body.id ?? body.run?.id;
  if (!id) throw new Error('The start response named no run.');
  return id;
}

async function runStatus(request: APIRequestContext, runId: string): Promise<string> {
  const response = await request.get(`/runs/${runId}`);
  return ((await response.json()) as { status: string }).status;
}

/** The start a run's Started cell shows, as the API recorded it, in epoch milliseconds. */
async function recordedStart(request: APIRequestContext, runId: string): Promise<number> {
  const response = await request.get(`/runs/${runId}`);
  expect(response.ok()).toBe(true);
  const run = (await response.json()) as { createdAt: string; startedAt?: string };
  const start = Date.parse(run.startedAt ?? run.createdAt);
  expect(Number.isNaN(start), 'the run has a readable recorded start').toBe(false);
  return start;
}

/** One run of a loop that finishes at once and one of a loop that waits for input. */
async function startRuns(request: APIRequestContext) {
  const base = approvalLoop(uniqueLoopName('duration finished'));
  const exit = base.nodes.find((node) => node.kind === 'exit');
  if (!exit) throw new Error('The approval loop has no exit.');
  const finishingLoop = await publishLoop(request, {
    ...base,
    nodes: base.nodes
      .filter((node) => node.id === 'start' || node === exit)
      .map((node) => (node === exit ? { ...node, config: {} } : node)),
    edges: [{ id: 'finish', from: { node: 'start', port: 'out' }, to: { node: exit.id } }],
  });
  const waitingDefinition = approvalLoop(uniqueLoopName('duration waiting'));
  const waitingLoop = await publishLoop(request, waitingDefinition);
  const finished = await startRun(request, finishingLoop);
  const waiting = await startRun(request, waitingLoop);
  await expect.poll(() => runStatus(request, finished), { timeout: 15_000 }).toBe('succeeded');
  await expect.poll(() => runStatus(request, waiting), { timeout: 15_000 }).toBe('waiting');
  return { finished, waiting };
}

test('a finished run keeps its total while an unfinished run grows on each list refresh', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const { finished, waiting } = await startRuns(request);
  // The page counts an unfinished run to its own clock. Start that clock 3 s after the waiting
  // run's recorded start; it then runs at real speed with the app's own timers, so the list's
  // 5 s refresh still fires and moves the value in whole seconds instead of whole hours.
  const waitingStart = await recordedStart(request, waiting);
  await page.clock.install({ time: waitingStart + 3_000 });
  await page.goto('/app/runs');
  const finishedCell = durationCell(page, finished);
  const waitingCell = durationCell(page, waiting);
  await expect(finishedCell).toHaveText(FORMATTED);
  await expect(waitingCell).toHaveText(FORMATTED);
  const total = (await finishedCell.textContent())?.trim() ?? '';
  const before = seconds(await waitingCell.textContent());
  // The value counts from the recorded start to the page's clock: at least the 3 s head start
  // and well under an hour, where it moves every second.
  expect(before).toBeGreaterThanOrEqual(3);
  expect(before).toBeLessThan(3_600);
  // A mark on this document: a reload or another navigation would drop it.
  await page.evaluate(() => {
    Object.assign(window, { runsDurationMark: true });
  });
  await expect
    .poll(async () => seconds(await waitingCell.textContent()), { timeout: 20_000 })
    .toBeGreaterThan(before);
  expect(await page.evaluate(() => 'runsDurationMark' in window)).toBe(true);
  await expect(finishedCell).toHaveText(total);
});

test('the Duration column fits a phone-width window and the first unstacked width', async ({
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const { finished, waiting } = await startRuns(request);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/app/runs');
  const finishedCell = durationCell(page, finished);
  const cells = [finishedCell, durationCell(page, waiting)];
  // Stacked rows lay each cell out as its own labelled line instead of a table cell.
  const isStacked = () =>
    finishedCell.evaluate((el) => getComputedStyle(el).display !== 'table-cell');
  const whiteSpace = (cell: Locator) => cell.evaluate((el) => getComputedStyle(el).whiteSpace);
  const sidewaysScroll = () =>
    page.evaluate(() => {
      const root = document.documentElement;
      return root.scrollWidth > root.clientWidth;
    });
  for (const cell of cells) {
    await expect(cell).toHaveAttribute('data-label', 'Duration');
    await expect(cell).toHaveText(FORMATTED);
    expect(await whiteSpace(cell)).toBe('nowrap');
  }
  expect(await isStacked()).toBe(true);
  expect(await sidewaysScroll(), 'sideways scroll at 360 px').toBe(false);

  // Widen 16 px at a time until the rows stop stacking, then go back and find the first such
  // width 1 px at a time.
  let width = 360;
  while (await isStacked()) {
    width += 16;
    expect(width, 'the rows never stopped stacking').toBeLessThanOrEqual(2_560);
    await page.setViewportSize({ width, height: 800 });
  }
  width -= 16;
  await page.setViewportSize({ width, height: 800 });
  expect(await isStacked()).toBe(true);
  while (await isStacked()) {
    width += 1;
    await page.setViewportSize({ width, height: 800 });
  }
  await expect(page.getByRole('columnheader', { name: 'Duration', exact: true })).toBeVisible();
  for (const cell of cells) {
    await expect(cell).toHaveText(FORMATTED);
    expect(await whiteSpace(cell)).toBe('nowrap');
  }
  expect(await sidewaysScroll(), `sideways scroll at ${width} px`).toBe(false);
});
