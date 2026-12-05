/** #699: inspect the built application's own styles through the isolated E2E gateway. */
import { resolve } from 'node:path';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import {
  approvalLoop,
  control,
  expect,
  openNode,
  publishLoop,
  test,
  uniqueLoopName,
} from './fixtures.js';

type Theme = 'dark' | 'light';
const themes: Theme[] = ['dark', 'light'];

const colours = {
  dark: {
    focus: 'rgb(226, 84, 186)',
    edge: 'rgb(226, 84, 186)',
    fill: 'rgb(44, 11, 34)',
    text: 'rgb(245, 181, 228)',
    inverseRaised: 'rgb(43, 39, 35)',
  },
  light: {
    focus: 'rgb(215, 65, 173)',
    edge: 'rgb(204, 46, 159)',
    fill: 'rgb(253, 240, 250)',
    text: 'rgb(109, 21, 85)',
    inverseRaised: 'rgb(51, 48, 43)',
  },
};

/** #172: the shared confirmation keeps the editor dialogs' surface and heading colours. */
const overlay = {
  dark: { surface: 'rgb(38, 35, 31)', heading: 'rgb(237, 235, 230)' },
  light: { surface: 'rgb(248, 243, 236)', heading: 'rgb(53, 39, 24)' },
};
const dangerFill = 'rgb(207, 52, 45)';

async function useTheme(page: Page, theme: Theme) {
  await page.addInitScript((value) => localStorage.setItem('graphgoblin-theme', value), theme);
}

/** Enter by keyboard even after the preceding operation used a pointer. */
async function keyboardFocus(page: Page, field: Locator) {
  await field.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(field).toBeFocused();
  expect(await field.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
}

async function expectFocus(field: Locator, theme: Theme) {
  await expect(field).toHaveCSS('outline-style', 'solid');
  await expect(field).toHaveCSS('outline-width', '2px');
  await expect(field).toHaveCSS('outline-color', colours[theme].focus);
}

async function expectHairline(header: Locator) {
  const decoration = await header.evaluate((element) => {
    const style = getComputedStyle(element, '::after');
    return {
      height: style.height,
      image: style.backgroundImage,
      pointerEvents: style.pointerEvents,
      position: style.position,
    };
  });
  expect(decoration.height).toBe('2px');
  expect(decoration.image).toContain('rgb(226, 84, 186)');
  expect(decoration.pointerEvents).toBe('none');
  expect(decoration.position).toBe('absolute');
}

async function expectComposer(page: Page, theme: Theme) {
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await message.fill('A retained magenta draft');
  await keyboardFocus(page, message);
  const frame = message.locator('xpath=..');
  await expectFocus(frame, theme);
  await expect(message).toHaveCSS('outline-style', 'none');
  await message.press('ControlOrMeta+A');
  const selected = await message.evaluate((element) => {
    if (!(element instanceof HTMLTextAreaElement)) throw new Error('Expected the native composer');
    const style = getComputedStyle(element, '::selection');
    return {
      text: element.value.slice(element.selectionStart, element.selectionEnd),
      background: style.backgroundColor,
      foreground: style.color,
    };
  });
  expect(selected).toEqual({
    text: 'A retained magenta draft',
    background: colours[theme].fill,
    foreground: colours[theme].text,
  });
  // A green action keeps its colour while keyboard focus uses magenta.
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  await keyboardFocus(page, send);
  await expectFocus(send, theme);
  await page.mouse.move(0, 0);
  await expect(send).toHaveCSS('background-color', 'rgb(132, 199, 67)');
  await expect(message).toHaveValue('A retained magenta draft');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await keyboardFocus(page, message);
  await expectFocus(frame, theme);
  expect(
    await message.evaluate((element) =>
      getComputedStyle(element)
        .transitionDuration.split(',')
        .every((part) => parseFloat(part) <= 0.00001),
    ),
  ).toBe(true);

  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await keyboardFocus(page, message);
  await expect(frame).toHaveCSS('outline-style', 'solid');
  await expect(frame).toHaveCSS('outline-width', '2px');
  await expect(frame).not.toHaveCSS('outline-color', 'rgba(0, 0, 0, 0)');
  const header = page.locator('header').first();
  expect(await header.evaluate((element) => getComputedStyle(element, '::after').display)).toBe(
    'none',
  );
  await expect(header).toHaveCSS('border-bottom-style', 'solid');
  await expect(message).toHaveValue('A retained magenta draft');
}

/** Owner Chat on a fresh disposable gateway with its test key. */
async function openGatewayChat(page: Page, request: APIRequestContext, theme: Theme) {
  const instance = await control(request, '/apps', { requireApiKey: true });
  await useTheme(page, theme);
  await page.addInitScript(
    (key) => localStorage.setItem('graphgoblin-api-key', key),
    String(instance['token']),
  );
  await page.goto(`${String(instance['url'])}/app/chat`);
}

/**
 * Pair this browser as Goblin on a fresh disposable gateway. These checks are text-only, so the
 * optional microphone setup offer is declined whenever it appears, as chat-copy.spec declines it.
 * No microphone permission or device is requested.
 */
async function pairGoblin(page: Page, request: APIRequestContext, theme: Theme) {
  const microphone = page.getByRole('dialog', { name: 'Set up your microphone' });
  await page.addLocatorHandler(microphone, async () => {
    await microphone.getByRole('button', { name: 'Not now' }).click();
  });
  const instance = await control(request, '/apps', {
    requireApiKey: true,
    env: { GG_GOBLIN_DIST: resolve('dist-goblin') },
  });
  const url = String(instance['url']);
  const response = await request.post(`${url}/chat/pairings`, {
    headers: { authorization: `Bearer ${String(instance['token'])}` },
    data: {},
  });
  expect(response.status()).toBe(201);
  const pairing = await response.json();
  await useTheme(page, theme);
  await page.goto(String(pairing.url));
  await page.getByRole('button', { name: 'Pair this browser instead', exact: true }).click();
  await page.getByLabel('Device name', { exact: true }).fill('Magenta fixture');
  await page.getByRole('button', { name: 'Pair this browser', exact: true }).click();
  await expect(page.getByTestId('goblin-status')).toContainText('Connected');
  await expect(microphone).toBeHidden();
}

/** Short enough to stay three lines at 320px with 200% root text; ascenders and descenders included. */
const MULTILINE_DRAFT = 'Ag\njy\nQp';

/** The composer's line spacing: never below its text, and each draft line gets its full height. */
const composerSpacing = (message: Locator) =>
  message.evaluate((element) => {
    if (!(element instanceof HTMLTextAreaElement)) throw new Error('Expected the native composer');
    const style = getComputedStyle(element);
    const size = parseFloat(style.fontSize);
    const line = parseFloat(style.lineHeight);
    const content =
      element.scrollHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom);
    return {
      lineCoversText: line >= size,
      ratio: Math.round((line / size) * 1000) / 1000,
      everyLineSpaced: content >= element.value.split('\n').length * line - 1,
      allLinesShown: element.clientHeight >= element.scrollHeight - 1,
    };
  });
const SPACED = { lineCoversText: true, ratio: 1.375, everyLineSpaced: true, allLinesShown: true };

/**
 * #699/#680 at 320px with the root text enlarged to 200%: the composer's line height scales with
 * its text so multiline glyphs never overlap, and its controls stay named, in view, large enough
 * and keyboard-focusable in magenta. The root text and the draft found are restored and checked.
 */
async function expectEnlargedComposer(page: Page, theme: Theme) {
  const root = page.locator('html');
  const message = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(message).toBeVisible();
  const draft = await message.inputValue();
  await expect(root).toHaveCSS('font-size', '16px');
  await expect(message).toHaveCSS('font-size', '16px');
  await expect(message).toHaveCSS('line-height', '22px');
  await expect.poll(() => composerSpacing(message)).toEqual(SPACED);

  const rootStyle = await root.evaluate((element) => {
    const previous = element.getAttribute('style');
    element.style.fontSize = '200%';
    return previous;
  });
  await expect(root).toHaveCSS('font-size', '32px');
  await message.fill(MULTILINE_DRAFT);
  await expect(message).toHaveValue(MULTILINE_DRAFT);
  await expect(message).toHaveCSS('font-size', '32px');
  await expect(message).toHaveCSS('line-height', '44px');
  await expect.poll(() => composerSpacing(message)).toEqual(SPACED);

  const frame = message.locator('xpath=..');
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  await expect(send).toBeInViewport({ ratio: 1 });
  const target = await send.boundingBox();
  if (!target) throw new Error('Send must be laid out.');
  expect(target.width).toBeGreaterThanOrEqual(44);
  expect(target.height).toBeGreaterThanOrEqual(44);
  expect(
    await frame.evaluate((element) => {
      const box = element.getBoundingClientRect();
      return box.left >= 0 && box.right <= document.documentElement.clientWidth;
    }),
  ).toBe(true);
  await keyboardFocus(page, message);
  await expectFocus(frame, theme);
  await expect(message).toHaveCSS('outline-style', 'none');
  await keyboardFocus(page, send);
  await expectFocus(send, theme);
  await expect(message).toHaveValue(MULTILINE_DRAFT);

  // Restore the root text and the draft this check found, then confirm the normal composer.
  await root.evaluate((element, previous) => {
    if (previous === null) element.removeAttribute('style');
    else element.setAttribute('style', previous);
  }, rootStyle);
  await expect(root).toHaveCSS('font-size', '16px');
  await message.fill(draft);
  await expect(message).toHaveValue(draft);
  await expect(message).toHaveCSS('font-size', '16px');
  await expect(message).toHaveCSS('line-height', '22px');
  await expect.poll(() => composerSpacing(message)).toEqual(SPACED);
}

for (const theme of themes) {
  for (const width of [360, 1440]) {
    test.describe(`${theme}, ${width}px`, () => {
      test.use({ viewport: { width, height: 900 } });

      test('gateway Chat shares magenta focus, selection and the shell hairline', async ({
        page,
        request,
      }) => {
        await openGatewayChat(page, request, theme);
        await expectHairline(page.locator('header').first());
        await expectComposer(page, theme);
      });

      test('paired Goblin reuses the hairline and keeps its native composer', async ({
        page,
        request,
      }) => {
        await pairGoblin(page, request, theme);
        const header = page.locator('header').first();
        await expect(header).toHaveCSS('position', 'sticky');
        await expectHairline(header);
        await expectComposer(page, theme);
      });

      test('radio selection and the current page stay distinct from green actions', async ({
        page,
      }) => {
        await useTheme(page, theme);
        await page.goto('/app/settings');
        const group = page.getByRole('radiogroup', { name: 'Theme', exact: true });
        const current = group.getByRole('radio', {
          name: theme === 'dark' ? 'Dark' : 'Light',
          exact: true,
        });
        await expect(current).toBeChecked();
        const face = current.locator('xpath=following-sibling::span');
        await expect(face).toHaveCSS('background-color', colours[theme].fill);
        await expect(face).toHaveCSS('color', colours[theme].text);
        expect(await face.evaluate((element) => getComputedStyle(element).boxShadow)).toContain(
          colours[theme].edge,
        );
        await current.focus();
        await page.keyboard.press(theme === 'dark' ? 'ArrowRight' : 'ArrowLeft');
        const other = group.getByRole('radio', {
          name: theme === 'dark' ? 'Light' : 'Dark',
          exact: true,
        });
        await expect(other).toBeChecked();
        await expect(other).toBeFocused();
        await expectFocus(
          other.locator('xpath=following-sibling::span'),
          theme === 'dark' ? 'light' : 'dark',
        );
        await face.click();
        await expect(current).toBeChecked();
        await expect(face).toHaveCSS('background-color', colours[theme].fill);
        await expect(other.locator('xpath=following-sibling::span')).not.toHaveCSS(
          'background-color',
          colours[theme].fill,
        );
        if (width < 640) await page.getByRole('button', { name: 'Menu', exact: true }).click();
        const selectedLink = page
          .getByRole('navigation', { name: 'Main' })
          .getByRole('link', { name: 'Settings', exact: true });
        await expect(selectedLink).toHaveAttribute('aria-current', 'page');
        expect(
          await selectedLink
            .locator('span')
            .first()
            .evaluate((element) => getComputedStyle(element, '::after').backgroundColor),
        ).toBe('rgb(226, 84, 186)');
        if (width < 640) {
          // The narrow menu draws that marker on its raised inverse surface, the 3:1 pair in
          // tooling/scripts/design-contrast.pairs.json.
          const marker = selectedLink.locator('span').first();
          const backdrop = () =>
            marker.evaluate((element) => {
              for (let node: Element | null = element; node; node = node.parentElement) {
                const fill = getComputedStyle(node).backgroundColor;
                if (!/^rgba\(.*,\s*0\)$/.test(fill)) return fill;
              }
              return 'none';
            });
          await expect.poll(backdrop).toBe(colours[theme].inverseRaised);
        }
        await page.emulateMedia({ forcedColors: 'active' });
        await expect(face).toHaveCSS('outline-style', 'solid');
        expect(
          await face.evaluate((element) => parseFloat(getComputedStyle(element).outlineWidth)),
        ).toBeGreaterThan(0);
      });
    });
  }

  test(`confirmation takes the warm dialog surface in ${theme}`, async ({ page, request }) => {
    // #172: in light the confirmation was flat white, with a default-text title.
    await useTheme(page, theme);
    const name = uniqueLoopName('warm confirmation');
    await publishLoop(request, approvalLoop(name));
    await page.goto('/app/loops');
    // The trigger is named 'Delete <loop>'; `and` avoids escaping the name into a pattern.
    await page
      .getByRole('button', { name: /^Delete / })
      .and(page.getByRole('button', { name }))
      .click();
    const dialog = page.getByRole('alertdialog');
    await expect(dialog).toBeVisible();
    await page.mouse.move(0, 0);
    await expect(dialog).toHaveCSS('background-color', overlay[theme].surface);
    const title = dialog.getByRole('heading', { level: 2 });
    await expect(title).toHaveCSS('color', overlay[theme].heading);
    await expect(dialog.getByRole('button', { name: /^Confirm delete / })).toHaveCSS(
      'background-color',
      dangerFill,
    );
    const keep = dialog.getByRole('button', { name: 'Keep', exact: true });
    await keyboardFocus(page, keep);
    await expectFocus(keep, theme);
    await keep.press('Enter');
    await expect(dialog).toBeHidden();
  });

  test.describe(`${theme}, 320px at 200% root text`, () => {
    test.use({ viewport: { width: 320, height: 900 } });

    test('gateway Chat keeps multiline composer text apart', async ({ page, request }) => {
      await openGatewayChat(page, request, theme);
      await expectEnlargedComposer(page, theme);
    });

    test('paired Goblin keeps multiline composer text apart', async ({ page, request }) => {
      await pairGoblin(page, request, theme);
      await expectEnlargedComposer(page, theme);
    });
  });

  test(`editor and timeline share selection in ${theme}`, async ({ page, request }) => {
    await useTheme(page, theme);
    const definition = approvalLoop(uniqueLoopName('magenta editor'));
    const loopId = await publishLoop(request, {
      ...definition,
      nodes: definition.nodes.map((node) =>
        node.id === 'approve'
          ? { ...node, kind: 'inference', config: { prompt: { template: 'magenta magenta' } } }
          : node,
      ),
    });
    await page.goto(`/app/loops/${loopId}/edit`);
    const dialog = await openNode(page, 'approve');
    await expect(page.getByTestId('node-approve')).toHaveCSS('outline-color', colours[theme].edge);
    await expect(page.getByTestId('node-approve')).toHaveCSS('outline-width', '2px');
    const settings = dialog.getByRole('tab', { name: /^Settings/ });
    const context = dialog.getByRole('tab', { name: /^Context/ });
    await expect(settings).toHaveCSS('border-bottom-color', colours[theme].edge);
    const effort = dialog.getByLabel('Effort', { exact: true });
    await keyboardFocus(page, effort);
    await expectFocus(effort, theme);
    await settings.focus();
    await page.keyboard.press('ArrowRight');
    await expect(context).toHaveAttribute('aria-selected', 'true');
    await expect(context).toBeFocused();
    await expect(context).toHaveCSS('border-bottom-color', colours[theme].edge);
    await expect(settings).not.toHaveCSS('border-bottom-color', colours[theme].edge);
    const code = dialog.locator('.cm-content').filter({ hasText: 'magenta magenta' });
    await code.click();
    await code.press('ControlOrMeta+A');
    const editor = code.locator('xpath=ancestor::div[contains(@class,"cm-editor")]');
    await expect(editor.locator('.cm-selectionBackground').first()).toHaveCSS(
      'background-color',
      colours[theme].fill,
    );
    await code.press('ControlOrMeta+f');
    const search = editor.locator('.cm-search input[name="search"]');
    // Search commits on keyup/change. Type the query, then require its real matches before
    // Enter navigates; filling alone can leave the previous whole-selection query active.
    await search.press('ControlOrMeta+A');
    await page.keyboard.type('magenta');
    await expect(search).toHaveValue('magenta');
    await expect(editor.locator('.cm-searchMatch')).toHaveCount(2);
    await expect(editor.locator('.cm-searchMatch')).toHaveText(['magenta', 'magenta']);
    await expectFocus(search, theme);
    // Search options are selection controls: magenta, not the green action accent.
    const options = editor.locator('.cm-search input[type=checkbox]');
    const accents = await options.evaluateAll((boxes) =>
      boxes.map((box) => getComputedStyle(box).accentColor),
    );
    expect(accents.length).toBeGreaterThan(0);
    expect(new Set(accents)).toEqual(new Set([colours[theme].edge]));
    await search.press('Enter');
    await expect(editor.locator('.cm-searchMatch-selected').first()).toHaveCSS(
      'background-color',
      colours[theme].fill,
    );
    await expect(editor.locator('.cm-searchMatch-selected').first()).toHaveCSS(
      'outline-color',
      colours[theme].edge,
    );
    await page.keyboard.press('Escape');
    await expect(code).toHaveText('magenta magenta');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();

    const edge = page.locator('.react-flow__edge').first();
    await edge.focus();
    await page.keyboard.press('Enter');
    await expect(edge).toHaveClass(/selected/);
    await expect(edge.locator('.react-flow__edge-path')).toHaveCSS('stroke', colours[theme].focus);
    // Removing keyboard focus leaves the selection colour in place.
    await page.getByRole('button', { name: 'Publish', exact: true }).focus();
    await expect(edge.locator('.react-flow__edge-path')).toHaveCSS('stroke', colours[theme].edge);
    // The real Shift-drag gesture draws the library's lasso using the production CSS hooks.
    const canvas = page.locator('.react-flow');
    const box = await canvas.boundingBox();
    if (!box) throw new Error('Canvas is not visible');
    await page.keyboard.down('Shift');
    await page.mouse.move(box.x + box.width - 30, box.y + box.height - 30);
    await page.mouse.down();
    try {
      await page.mouse.move(box.x + box.width - 110, box.y + box.height - 80, { steps: 4 });
      const lasso = page.locator('.react-flow__selection');
      await expect(lasso).toBeVisible();
      await expect(lasso).toHaveCSS('border-top-style', 'dashed');
      await expect(lasso).toHaveCSS('border-top-color', colours[theme].edge);
      await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
      await expect(lasso).not.toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
    } finally {
      await page.mouse.up();
      await page.keyboard.up('Shift');
    }
    await expect(edge.locator('.react-flow__edge-path')).not.toHaveCSS('stroke', 'none');
    await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });

    const waitingName = uniqueLoopName('magenta timeline');
    const waitingLoop = await publishLoop(request, approvalLoop(waitingName));
    const started = await request.post(`/loops/${waitingLoop}/runs`, { data: {} });
    expect(started.ok()).toBe(true);
    const body = await started.json();
    await page.goto('/app/runs');
    const runRow = page.getByRole('row').filter({ hasText: waitingName });
    const checkbox = runRow.getByRole('checkbox');
    await checkbox.check();
    await page.mouse.move(0, 0);
    await expect(checkbox).toBeChecked();
    await expect(checkbox).toHaveCSS('background-color', colours[theme].edge);
    await keyboardFocus(page, checkbox);
    await expectFocus(checkbox, theme);
    await checkbox.press('Space');
    await expect(checkbox).not.toBeChecked();
    await expect(checkbox).not.toHaveCSS('background-color', colours[theme].edge);
    await page.goto(`/app/runs/${String(body.run.id)}`);
    await expect(page.getByText('Input requested')).toBeVisible();
    const row = page.locator('button[data-seq]').first();
    await row.click();
    await expect(row).toHaveAttribute('aria-current', 'true');
    await page.mouse.move(0, 0);
    await expect(row).toHaveCSS('background-color', colours[theme].fill);
    expect(await row.evaluate((element) => getComputedStyle(element).boxShadow)).toContain(
      colours[theme].edge,
    );
    await keyboardFocus(page, row);
    await expectFocus(row, theme);
  });

  test(`editor keeps a retained selection visible in ${theme}`, async ({ page, request }) => {
    await useTheme(page, theme);
    const definition = approvalLoop(uniqueLoopName('magenta active line'));
    const loopId = await publishLoop(request, {
      ...definition,
      nodes: definition.nodes.map((node) =>
        node.id === 'approve'
          ? { ...node, kind: 'inference', config: { prompt: { template: 'replace this' } } }
          : node,
      ),
    });
    await page.goto(`/app/loops/${loopId}/edit`);
    const dialog = await openNode(page, 'approve');
    await dialog.getByRole('tab', { name: /^Context/ }).click();
    // #699 QA protocol: two lines, then 'bravo' selected by keyboard on the active first line.
    const seed = dialog.locator('.cm-content').filter({ hasText: 'replace this' });
    await seed.click();
    await seed.press('ControlOrMeta+A');
    await page.keyboard.type('alpha bravo charlie');
    await page.keyboard.press('Enter');
    await page.keyboard.type('second line');
    const content = dialog.locator('.cm-content').filter({ hasText: 'alpha bravo charlie' });
    await expect(content.locator('.cm-line')).toHaveText(['alpha bravo charlie', 'second line']);
    const editor = content.locator('xpath=ancestor::div[contains(@class,"cm-editor")]');
    await page.keyboard.press('ControlOrMeta+Home');
    for (let step = 0; step < 6; step += 1) await page.keyboard.press('ArrowRight');
    for (let step = 0; step < 5; step += 1) await page.keyboard.press('Shift+ArrowRight');

    /**
     * Lines and their tokens are drawn above CodeMirror's selection layer, so none of them may
     * fill the selected word. The drawn selection must also line up with the word itself.
     */
    const retained = () =>
      editor.evaluate((root) => {
        const line = root.querySelector('.cm-content > .cm-line');
        const drawn = root.querySelector('.cm-selectionLayer .cm-selectionBackground');
        if (!line || !drawn) return null;
        const word = document.createRange();
        const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
        let at = 0;
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const end = at + (node.nodeValue?.length ?? 0);
          if (at <= 6 && 6 < end) word.setStart(node, 6 - at);
          if (at < 11 && 11 <= end) word.setEnd(node, 11 - at);
          at = end;
        }
        const painted = [
          ...[...line.querySelectorAll('*')].filter((element) => word.intersectsNode(element)),
          line,
          line.parentElement,
        ].flatMap((element) => {
          if (!element) return [];
          const style = getComputedStyle(element);
          const clear =
            /^rgba\(.*,\s*0\)$/.test(style.backgroundColor) && style.backgroundImage === 'none';
          return clear ? [] : [`${element.className}: ${style.backgroundColor}`];
        });
        const text = word.getBoundingClientRect();
        const box = drawn.getBoundingClientRect();
        const ink = getComputedStyle(word.startContainer.parentElement ?? line).color;
        return {
          word: word.toString(),
          active: line.classList.contains('cm-activeLine'),
          painted,
          left: Math.abs(box.left - text.left) <= 1.5,
          right: Math.abs(box.right - text.right) <= 1.5,
          covered: text.height > 0 && box.top <= text.top + 1 && box.bottom >= text.bottom - 1,
          distinct: ink !== getComputedStyle(drawn).backgroundColor,
        };
      });
    const visible = {
      word: 'bravo',
      active: true,
      painted: [],
      left: true,
      right: true,
      covered: true,
      distinct: true,
    };
    await expect(editor).toHaveClass(/cm-focused/);
    await expect.poll(retained).toEqual(visible);
    // Leaving the editor keeps the selection drawn; only the gutter marks the active line.
    await page.keyboard.press('Tab');
    await expect(editor).not.toHaveClass(/cm-focused/);
    const selection = editor.locator('.cm-selectionBackground');
    await expect(selection).toHaveCount(1);
    await expect(selection).toHaveCSS('background-color', colours[theme].fill);
    await expect(editor.locator('.cm-activeLineGutter').first()).toHaveCSS(
      'background-color',
      colours[theme].fill,
    );
    await expect.poll(retained).toEqual(visible);
  });
}

// The setup dialog can refresh the device list before it is declined.
// These visual tests never need real inputs, even on a developer workstation.
test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    if (navigator.mediaDevices) {
      navigator.mediaDevices.getUserMedia = () =>
        Promise.reject(new Error('Media capture is disabled in appearance tests'));
      navigator.mediaDevices.enumerateDevices = () => Promise.resolve([]);
    }
  });
});
