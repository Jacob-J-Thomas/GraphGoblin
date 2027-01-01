// Browser check of the Claude 5.6 rows (#913 QA) in the built web app served by a disposable API.
//
//   node docs/qa/2026-12-31-913-claude-5-6-catalog/scripts/ui.mjs [--out <file.json>]
//
// Needs apps/web/dist (pnpm build) and the repository's Playwright Chromium. The API runs as in
// verify.mjs (controlled fixture CLI, temporary HOME, TMPDIR and data directory), here serving
// the web app. Checks Settings, the step Model and Effort pickers, publish and reopen, the launched
// arguments and a disabled model in the picker.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const { values: cli } = parseArgs({ options: { out: { type: 'string' } } });
const fromWeb = createRequire(join(repo, 'apps/web/package.json'));
const { chromium } = createRequire(fromWeb.resolve('@playwright/test/package.json'))('playwright');
const { CURRENT_DEFINITION_FORMAT } = await import(
  pathToFileURL(join(repo, 'packages/contracts/dist/index.js')).href
);
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const NEW = [
  ['claude-opus-5-6', 'Claude Opus 5.6', 'xhigh'],
  ['claude-sonnet-5-6', 'Claude Sonnet 5.6', 'medium'],
];

const root = mkdtempSync(join(tmpdir(), 'gg913-ui-'));
const state = join(root, 'fixture');
for (const dir of [state, join(root, 'home'), join(root, 'tmp')]) mkdirSync(dir);
const callsFile = join(state, 'calls.jsonl');
writeFileSync(callsFile, '');
const turns = () =>
  readFileSync(callsFile, 'utf8')
    .trim()
    .split('\n')
    .filter(Boolean)
    .map(JSON.parse)
    .filter((call) => call.kind === 'turn');
const binary = join(root, 'claude');
writeFileSync(
  binary,
  `#!/bin/sh\nexec "${process.execPath}" "${join(here, 'claude-fixture.mjs')}" "${state}" "$@"\n`,
);
chmodSync(binary, 0o755);
const server = createServer();
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const { port } = server.address();
await new Promise((done) => server.close(done));
const account = userInfo().username;
const api = spawn(process.execPath, [join(repo, 'apps/api/dist/main.js')], {
  cwd: root,
  env: {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: join(root, 'home'),
    TMPDIR: join(root, 'tmp'),
    USER: account,
    LOGNAME: account,
    LANG: 'en_US.UTF-8',
    GG_HOST: '127.0.0.1',
    GG_PORT: String(port),
    GG_DATA_DIR: join(root, 'data'),
    GG_LOG_LEVEL: 'silent',
    GG_SWAGGER_UI: 'false',
    GG_OLLAMA_ENABLED: 'false',
    GG_WEB_DIST: join(repo, 'apps/web/dist'),
    GG_CLAUDE_BINARY: binary,
    GG_CODEX_BINARY: join(root, 'codex-not-installed'),
  },
  stdio: 'ignore',
});
const origin = `http://127.0.0.1:${port}`;
async function call(path, method = 'GET', body, expected = 200) {
  const response = await fetch(origin + path, {
    method,
    ...(body
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
  const data = await response.json();
  assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(data)}`);
  return data;
}
const results = [];
async function check(id, title, body) {
  try {
    results.push({ id, title, result: 'pass', observed: (await body()) ?? null });
    console.log('PASS', id, title);
  } catch (error) {
    results.push({ id, title, result: 'fail', error: String(error.message).slice(0, 2000) });
    console.log('FAIL', id, title, '\n ', error.message);
  }
}

let browser;
try {
  for (let attempt = 0; ; attempt += 1) {
    try {
      if ((await fetch(origin + '/healthz')).ok) break;
    } catch {
      if (attempt > 150) throw new Error('API did not start');
    }
    await delay(200);
  }
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 1366, height: 940 },
    serviceWorkers: 'block',
  });
  page.setDefaultTimeout(15000);

  await check(
    'UI1',
    'Settings lists both rows enabled with low to max and default high',
    async () => {
      await page.goto(origin + '/app/settings');
      const catalog = page.getByRole('region', { name: 'Model catalog' });
      const observed = {};
      for (const [model, displayName] of NEW) {
        const toggle = catalog.getByRole('switch', { name: 'Enable ' + displayName, exact: true });
        await toggle.waitFor();
        assert.equal(await toggle.isChecked(), true);
        const text = await toggle.locator('xpath=ancestor::tr[1]').innerText();
        assert.ok(text.includes('claude/' + model), text);
        assert.ok(text.includes(EFFORTS.join(', ') + ' (default high)'), text);
        observed[model] = text.replace(/\s+/g, ' ').trim();
      }
      // The preflight section loads after the page; its list appears once the check answers.
      const support = page.getByRole('list', { name: 'Claude model support' });
      await support.waitFor();
      for (const [model] of NEW)
        assert.equal(
          await support
            .getByRole('listitem')
            .filter({ hasText: model })
            .getByText('listed by adapter', { exact: true })
            .count(),
          1,
        );
      const owner = page.getByLabel('Default model (claude)', { exact: true });
      const options = await owner
        .locator('option')
        .evaluateAll((items) =>
          items.map((item) => [item.value, item.textContent.trim(), item.disabled]),
        );
      for (const [model, displayName] of NEW)
        assert.ok(
          options.some(
            ([value, text, disabled]) => value === model && text === displayName && !disabled,
          ),
          JSON.stringify(options),
        );
      return {
        rows: observed,
        ownerDefaultOptions: options
          .filter(([value]) => /5-6$/.test(value))
          .map(([value, text]) => ({ value, text })),
      };
    },
  );

  const loops = {};
  for (const [model, displayName, effort] of NEW)
    await check(
      `UI2-${model}`,
      `Picker selects ${displayName}, offers low to max, publishes and reopens`,
      async () => {
        const { loop } = await call(
          '/loops',
          'POST',
          {
            definition: {
              schemaVersion: CURRENT_DEFINITION_FORMAT,
              name: 'QA 913 UI ' + model,
              nodes: [
                {
                  id: 'start',
                  kind: 'trigger',
                  label: 'Start',
                  config: { type: 'manual' },
                  ui: { x: 0, y: 80 },
                },
                {
                  id: 'ask',
                  kind: 'inference',
                  label: 'Ask',
                  config: {
                    harness: 'claude',
                    model: 'claude-opus-5-5',
                    effort: 'low',
                    tools: { configured: 'isolated' },
                    harnessOptions: { sandbox: 'read-only', approval: 'never' },
                    prompt: { template: 'Reply OK.' },
                  },
                  ui: { x: 260, y: 80 },
                },
                { id: 'done', kind: 'exit', label: 'Done', config: {}, ui: { x: 520, y: 80 } },
              ],
              edges: [
                { id: 'e1', from: { node: 'start', port: 'out' }, to: { node: 'ask' } },
                { id: 'e2', from: { node: 'ask', port: 'out' }, to: { node: 'done' } },
              ],
            },
          },
          201,
        );
        loops[model] = loop.id;
        await page.goto(origin + '/app/loops/' + loop.id + '/edit');
        await page.getByTestId('node-ask').locator(':scope > div:has([data-kind])').click();
        let dialog = page.getByRole('dialog');
        const field = dialog.getByLabel('Model', { exact: true });
        // The saved model shows as a disabled placeholder until the catalog and readiness load.
        await field.locator(`option[value="${model}"]`).waitFor({ state: 'attached' });
        assert.equal(await field.inputValue(), 'claude-opus-5-5');
        const option = field.getByRole('option', { name: `${displayName} (${model})` });
        assert.equal(await option.count(), 1);
        assert.equal(await option.isEnabled(), true);
        const values = await field
          .locator('option')
          .evaluateAll((items) => items.map((item) => item.value));
        assert.ok(
          !values.includes('claude-haiku-5-6') && !values.some((value) => value.startsWith('gpt-')),
        );
        await field.selectOption(model);
        const effortField = dialog.getByLabel('Effort', { exact: true });
        const efforts = await effortField
          .locator('option')
          .evaluateAll((items) => items.map((item) => item.value).filter(Boolean));
        assert.deepEqual(efforts, EFFORTS);
        assert.equal(await effortField.inputValue(), 'low');
        await effortField.selectOption(effort);
        await dialog.getByRole('button', { name: 'Done', exact: true }).click();
        await page.getByRole('button', { name: 'Publish', exact: true }).click();
        await page
          .locator('[data-notice]')
          .getByText('Published version 1.', { exact: true })
          .waitFor();
        const saved = (await call('/loops/' + loop.id)).current.definition.nodes.find(
          (node) => node.id === 'ask',
        ).config;
        assert.equal(saved.model, model);
        assert.equal(saved.effort, effort);
        await page.reload();
        await page.getByTestId('node-ask').locator(':scope > div:has([data-kind])').click();
        dialog = page.getByRole('dialog');
        await dialog
          .getByLabel('Model', { exact: true })
          .locator('option:not([disabled]):not([value=""])')
          .first()
          .waitFor({ state: 'attached' });
        assert.equal(await dialog.getByLabel('Model', { exact: true }).inputValue(), model);
        assert.equal(await dialog.getByLabel('Effort', { exact: true }).inputValue(), effort);
        await dialog.getByRole('button', { name: 'Done', exact: true }).click();
        const before = turns().length;
        const { run } = await call('/loops/' + loop.id + '/runs', 'POST', {}, 202);
        let record;
        do {
          await delay(100);
          record = await call('/runs/' + run.id);
        } while (!['succeeded', 'failed', 'cancelled'].includes(record.status));
        assert.equal(record.status, 'succeeded');
        const launched = turns()
          .slice(before)
          .map(({ model: m, effort: e }) => ({ model: m, effort: e }));
        assert.deepEqual(launched, [{ model, effort }]);
        return {
          optionLabel: `${displayName} (${model})`,
          efforts,
          saved: { model, effort },
          launched,
        };
      },
    );

  await check(
    'UI3',
    'A Settings switch disables Sonnet 5.6 and the picker shows it disabled',
    async () => {
      await page.goto(origin + '/app/settings');
      const toggle = page
        .getByRole('region', { name: 'Model catalog' })
        .getByRole('switch', { name: 'Enable Claude Sonnet 5.6', exact: true });
      const patch = page.waitForResponse(
        (response) =>
          response.url().endsWith('/model-catalog/claude/claude-sonnet-5-6') &&
          response.request().method() === 'PATCH',
      );
      await toggle.click();
      assert.equal((await (await patch).json()).enabled, false);
      const row = (await call('/model-catalog')).items.find(
        (item) => item.model === 'claude-sonnet-5-6',
      );
      assert.equal(row.enabled, false);
      await page.goto(origin + '/app/loops/' + loops['claude-sonnet-5-6'] + '/edit');
      await page.getByTestId('node-ask').locator(':scope > div:has([data-kind])').click();
      const field = page.getByRole('dialog').getByLabel('Model', { exact: true });
      await field.locator('option[value="claude-opus-5-6"]').waitFor({ state: 'attached' });
      assert.equal(await field.inputValue(), 'claude-sonnet-5-6');
      const checked = field.locator('option:checked');
      const label = await checked.innerText();
      assert.equal(await checked.isDisabled(), true);
      assert.ok(label.includes('disabled'), label);
      const opus = field.getByRole('option', { name: 'Claude Opus 5.6 (claude-opus-5-6)' });
      assert.equal(await opus.isEnabled(), true);
      await page.getByRole('dialog').getByRole('button', { name: 'Done', exact: true }).click();
      await call('/model-catalog/claude/claude-sonnet-5-6', 'PATCH', { enabled: true });
      return { patchEnabled: false, selectedLabel: label.trim(), opusStillEnabled: true };
    },
  );
  await check(
    'UI4',
    'Switching a step to Claude selects the Claude default Opus 5.5, not a 5.6 model',
    async () => {
      const { loop } = await call(
        '/loops',
        'POST',
        {
          definition: {
            schemaVersion: CURRENT_DEFINITION_FORMAT,
            name: 'QA 913 UI harness switch',
            nodes: [
              {
                id: 'start',
                kind: 'trigger',
                label: 'Start',
                config: { type: 'manual' },
                ui: { x: 0, y: 80 },
              },
              {
                id: 'ask',
                kind: 'inference',
                label: 'Ask',
                config: {
                  harness: 'codex',
                  model: 'gpt-6-luna',
                  effort: 'low',
                  harnessOptions: { sandbox: 'read-only', approval: 'never' },
                  prompt: { template: 'Reply OK.' },
                },
                ui: { x: 260, y: 80 },
              },
              { id: 'done', kind: 'exit', label: 'Done', config: {}, ui: { x: 520, y: 80 } },
            ],
            edges: [
              { id: 'e1', from: { node: 'start', port: 'out' }, to: { node: 'ask' } },
              { id: 'e2', from: { node: 'ask', port: 'out' }, to: { node: 'done' } },
            ],
          },
        },
        201,
      );
      await page.goto(origin + '/app/loops/' + loop.id + '/edit');
      await page.getByTestId('node-ask').locator(':scope > div:has([data-kind])').click();
      const dialog = page.getByRole('dialog');
      const field = dialog.getByLabel('Model', { exact: true });
      await field.locator('option[value="gpt-6-luna"]').waitFor({ state: 'attached' });
      assert.equal(await field.inputValue(), 'gpt-6-luna');
      await dialog
        .getByRole('radiogroup', { name: 'Harness' })
        .locator('label')
        .filter({ hasText: /^claude$/ })
        .click();
      await field.locator('option[value="claude-opus-5-6"]').waitFor({ state: 'attached' });
      const effortField = dialog.getByLabel('Effort', { exact: true });
      await page.waitForFunction(
        (select) => select.value !== 'gpt-6-luna',
        await field.elementHandle(),
      );
      const value = await field.inputValue();
      assert.equal(value, 'claude-opus-5-5');
      return {
        from: 'codex/gpt-6-luna low',
        to: `claude/${value} ${await effortField.inputValue()}`,
      };
    },
  );
} finally {
  await browser?.close();
  api.kill('SIGTERM');
  if (api.exitCode === null) await once(api, 'exit');
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
const evidence = {
  packet: 'Claude Opus 5.6 and Sonnet 5.6 browser check (#913)',
  candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  browser: 'Playwright Chromium (headless), apps/web/dist',
  summary: {
    passed: results.filter((entry) => entry.result === 'pass').length,
    failed: results.filter((entry) => entry.result === 'fail').length,
  },
  cases: results,
};
const text = JSON.stringify(evidence, null, 2)
  .replaceAll(root, '<tmp>')
  .replaceAll(repo, '<repo>')
  .replaceAll(homedir(), '<home>')
  .replaceAll(hostname(), '<host>')
  .replaceAll(account, '<user>');
if (cli.out) writeFileSync(cli.out, text + '\n');
console.log(`${evidence.summary.passed} passed, ${evidence.summary.failed} failed`);
process.exit(evidence.summary.failed ? 1 : 0);
