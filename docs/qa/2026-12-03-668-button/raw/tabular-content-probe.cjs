const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const root = path.resolve(process.argv[2]);
const input = JSON.parse(fs.readFileSync(path.join(root, 'input.json'), 'utf8'));
const projectRequire = createRequire(input.webPackage);
const playwrightRequire = createRequire(projectRequire.resolve('@playwright/test'));
const { chromium } = playwrightRequire('playwright');
let browser;
(async () => {
  try {
    browser = await chromium.launch({ executablePath: input.edge, headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto('about:blank');
    const result = await page.evaluate(async ({ base64, labels }) => {
      const bytes = Uint8Array.from(atob(base64), value => value.charCodeAt(0));
      const face = await new FontFace('QA-Geist', bytes, { weight: '100 900', style: 'normal' }).load();
      document.fonts.add(face);
      await document.fonts.ready;
      const measure = (label, family, size) => {
        const span = document.createElement('span');
        span.style.cssText = `display:inline-block;white-space:pre;font:400 ${size}px ${family};letter-spacing:normal;font-variant-numeric:tabular-nums;`;
        span.textContent = label;
        document.body.append(span);
        const rect = span.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(span);
        const value = { label, family, size, width: rect.width, rangeWidth: range.getBoundingClientRect().width,
          computedFont: getComputedStyle(span).font, computedFontVariantNumeric: getComputedStyle(span).fontVariantNumeric, fontLoaded: document.fonts.check(`400 ${size}px ${family}`) };
        span.remove();
        return value;
      };
      const models = [];
      for (const family of ['"QA-Geist"']) for (const size of [13]) {
        models.push({ family, size, baseline: measure(labels.baseline, family, size),
          candidate: measure(labels.candidate, family, size), equalContentControl: measure(labels.baseline, family, size) });
      }
      return { models, fontFaceStatus: face.status, viewport: { width: innerWidth, height: innerHeight } };
    }, { base64: fs.readFileSync(input.font).toString('base64'), labels: input.labels });
    result.status = 'MEASUREMENT_COMPLETE';
    result.actualBrowserVersion = browser.version();
    result.input = input;
    fs.writeFileSync(path.join(root, 'measurement.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    await context.close();
  } catch (error) {
    fs.writeFileSync(path.join(root, 'measurement-error.json'), JSON.stringify({ error: String(error), stack: error.stack }, null, 2) + '\n', { flag: 'wx' });
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close();
  }
})();
