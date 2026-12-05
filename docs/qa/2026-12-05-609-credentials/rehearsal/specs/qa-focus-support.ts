import type { Locator, Page, TestInfo } from '@playwright/test';
import { expect } from './fixtures.js';

/** Move through the actual Tab order, preserving keyboard focus-visible modality. */
export async function tabTo(page: Page, target: Locator) {
  await expect(target).toBeVisible();
  for (let i = 0; i < 80; i += 1) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press('Tab');
  }
  throw new Error('Target was not reachable within 80 Tab presses');
}

/** Capture rendered evidence before assertions, including on the known-bad baseline. */
export async function visibleKeyboardLocation(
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


export function stubMedia() {
  Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { enumerateDevices: async () => [], getUserMedia: async () => { throw new Error('Independent QA prohibits media capture'); }, addEventListener: () => {}, removeEventListener: () => {} } });
}
