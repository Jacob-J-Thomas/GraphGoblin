pnpm --filter @graphgoblin/web exec playwright install chromium
node --experimental-import-meta-resolve --input-type=module <<'NODE'
import { dependency } from './tooling/perf/common.mjs';
const { chromium } = await dependency('@playwright/test', 'web');
const browser = await chromium.launch({ headless: true });
await browser.close();
console.log('Coverage Chromium headless startup and shutdown passed.');
NODE
