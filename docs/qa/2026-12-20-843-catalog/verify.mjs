import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

assert.equal(process.platform, 'win32');
const fromWeb = createRequire(new URL('../../../apps/web/package.json', import.meta.url));
const { chromium } = createRequire(fromWeb.resolve('@playwright/test/package.json'))('playwright');
const { CURRENT_DEFINITION_FORMAT } = await import('../../../packages/contracts/dist/index.js');
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
// Keep the temporary root until the native SQLite handles leave the child process.
if (process.argv[2] !== '--exercise') {
  const root = mkdtempSync(join(tmpdir(), 'gg843-'));
  try {
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--exercise'], {
      stdio: 'inherit', windowsHide: true, timeout: 240000, env: { ...process.env, TMP: root, TEMP: root },
    });
    if (child.error) throw child.error;
    process.exitCode = child.status ?? 1;
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  process.exit(process.exitCode);
}
const { DatabaseSync } = await import('node:sqlite');
const work = mkdtempSync(join(tmpdir(), 'store-'));
const db = join(work, 'data', 'graphgoblin.db');
const log = join(work, 'calls.jsonl');
const calls = () => readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const astra = {
  harness: 'codex', model: 'gpt-6.3-astra', displayName: 'GPT-6.3 Astra',
  defaultEffort: 'medium', previous: 'gpt-6.2-astra', ecosystem: 'gpt-6-luna',
};
const fable = {
  harness: 'claude', model: 'claude-fable-5-2', displayName: 'Claude Fable 5.2',
  defaultEffort: 'high', previous: 'claude-fable-5-1', ecosystem: 'claude-opus-5-5',
};
const models = [astra, fable];
const paths = [astra, fable, { ...astra, decision: true }];
const owner = (old) => ({ byHarness: Object.fromEntries(models.map((entry) =>
  [entry.harness, { model: old ? entry.previous : entry.model, effort: 'low' }])) });
let app, browser, origin;
async function start() {
  const { serve } = await import('../../../apps/api/dist/serve.js');
  ({ app } = await serve());
  const address = app.server.address();
  assert.equal(address.address, '127.0.0.1');
  origin = 'http://127.0.0.1:' + address.port;
}
async function stop() {
  await app?.close();
  app = undefined;
}
async function api(path, method = 'GET', body, expected = 200) {
  const response = await fetch(origin + path, {
    method, signal: AbortSignal.timeout(30000),
    ...(body && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const data = await response.json();
  assert.equal(response.status, expected, method + ' ' + path + ' ' + JSON.stringify(data.errors ?? data.code));
  return data;
}
function checkCode(response, code) {
  assert.ok(response.errors.some(issue => issue.code === code), JSON.stringify(response.errors));
}
async function checkCatalog(enabled, priorEnabled) {
  const { items } = await api('/model-catalog');
  for (const { harness, model, displayName, defaultEffort, previous, ecosystem } of models) {
    assert.deepEqual(items.filter(row => row.model === model), [{
      harness, model, displayName, enabled, defaultEffort, efforts, source: 'harness', ecosystemDefault: false,
    }]);
    assert.deepEqual(items.filter(row => row.harness === harness && row.ecosystemDefault)
      .map(row => row.model), [ecosystem]);
    assert.deepEqual(items.filter(row => row.harness === harness && row.model === previous)
      .map(row => row.enabled), [priorEnabled]);
  }
}
const catalogUrl = (entry, id = entry.model) => '/model-catalog/' + entry.harness + '/' + id;
const explicit = value => ({ mode: 'explicit', value });
let index = 0;
function fixture({ harness, model, decision }, effort) {
  const routes = [{ id: 'ok', label: 'OK' }, { id: 'skip', label: 'Skip' }];
  const config = decision
    ? { kind: 'llm', harness, model: explicit(model), effort: explicit(effort), routes, instructions: 'Select OK' }
    : { harness, model, effort, prompt: { template: 'Check selection' },
        harnessOptions: { sandbox: 'read-only', approval: 'never' } };
  return {
    definition: {
      schemaVersion: CURRENT_DEFINITION_FORMAT, name: 'Catalog ' + (++index),
      nodes: [
        { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' }, ui: { x: 0, y: 80 } },
        { id: 'pick', kind: decision ? 'decision' : 'inference', label: 'Pick', config, ui: { x: 260, y: 80 } },
        { id: 'done', kind: 'exit', label: 'Done', config: {}, ui: { x: 520, y: 80 } },
      ],
      edges: [
        { id: 'begin', from: { node: 'start', port: 'out' }, to: { node: 'pick' } },
        ...(decision ? ['ok', 'skip'] : ['out']).map(port =>
          ({ id: port, from: { node: 'pick', port }, to: { node: 'done' } })),
      ],
    },
  };
}
async function create(entry, effort) {
  const { loop, issues } = await api('/loops', 'POST', fixture(entry, effort), 201);
  assert.deepEqual(issues, []);
  return '/loops/' + loop.id;
}
async function run(loop, entry, effort, outcome = 'succeeded') {
  const before = calls();
  const result = await api(loop + '/runs', 'POST', { input: null }, 202);
  let state;
  for (let i = 0; i < 300; ++i) {
    state = await api('/runs/' + result.run.id);
    if (['succeeded', 'failed', 'cancelled'].includes(state.status)) break;
    await delay(100);
  }
  const { model, harness, decision } = entry;
  const kind = decision ? 'decision' : 'inference';
  assert.equal(state.status, outcome === 'succeeded' ? 'succeeded' : 'failed', JSON.stringify(state.failure));
  assert.deepEqual(calls().slice(before.length), outcome === 'disabled' ? [] : [{ model, harness, effort, kind }]);
  if (outcome === 'disabled') assert.equal(state.failure.details.code, 'MODEL_DISABLED');
  if (outcome === 'mismatch') {
    assert.equal(state.failure.code, 'HARNESS_TURN_FAILED');
    assert.equal(state.failure.details.adapterCode, 'HARNESS_UNSUPPORTED_POLICY');
    assert.equal(state.failure.resumable, false);
  }
}
async function readSelection(loop) {
  const { current } = await api(loop);
  return current.definition.nodes.find(node => node.id === 'pick').config;
}

async function picker(page, loop) {
  await page.goto(origin + '/app' + loop + '/edit');
  await page.getByTestId('node-pick').locator(':scope > div:has([data-kind])').click();
  const dialog = page.getByRole('dialog');
  const advanced = dialog.getByRole('button', { name: /^Advanced\b/ });
  if (await advanced.count() && await advanced.getAttribute('aria-expanded') === 'false')
    await advanced.click();
  const model = dialog.getByLabel('Model', { exact: true });
  const effort = dialog.getByLabel('Effort', { exact: true });
  await model.locator('option:not([disabled]):not([value=""])').first().waitFor({ state: 'attached' });
  return { model, effort, dialog };
}
async function selectAndPublish(page, entry) {
  const loop = await create({ ...entry, model: entry.previous }, 'low');
  const { model, effort, dialog } = await picker(page, loop);
  assert.equal(await model.inputValue(), entry.previous);
  const other = models.find(item => item.harness !== entry.harness);
  assert.equal(await model.locator('option[value="' + other.model + '"]').count(), 0);
  await model.selectOption(entry.model);
  assert.equal(await model.locator('option:checked').innerText(), entry.displayName + ' (' + entry.model + ')');
  assert.deepEqual(await effort.locator('option').evaluateAll(options =>
    options.map(option => option.value).filter(Boolean)), efforts);
  assert.equal(await effort.inputValue(), 'low');
  await effort.selectOption('xhigh');
  await dialog.getByRole('button', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.locator('[data-notice]').getByText('Published version 1.', { exact: true }).waitFor();
  const saved = await readSelection(loop);
  const field = entry.decision ? explicit : value => value;
  assert.deepEqual(saved.model, field(entry.model));
  assert.deepEqual(saved.effort, field('xhigh'));
  return loop;
}
async function switches(page, enabled) {
  await page.goto(origin + '/app/settings');
  for (const entry of models) {
    const toggle = page.getByRole('switch', { name: 'Enable ' + entry.displayName, exact: true });
    const row = page.getByRole('row').filter({ has: toggle });
    await row.waitFor();
    const summary = await row.innerText();
    assert.ok(summary.includes(entry.harness + '/' + entry.model));
    assert.ok(summary.includes(efforts.join(', ') + ' (default ' + entry.defaultEffort + ')'));
    assert.equal(await toggle.isChecked(), !enabled);
    const patch = page.waitForResponse(response =>
      response.url() === origin + catalogUrl(entry) && response.request().method() === 'PATCH');
    await toggle.click();
    assert.equal((await (await patch).json()).enabled, enabled);
    assert.equal(await toggle.isChecked(), enabled);
  }
}

try {
  const compile = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -Path $env:FIXTURE_SOURCE -OutputAssembly $env:FIXTURE_EXE -OutputType ConsoleApplication -ReferencedAssemblies System.Web.Extensions",
  ].join('\n');
  const codex = join(work, 'codex.exe');
  const claude = join(work, 'claude.exe');
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', compile], {
    windowsHide: true, cwd: work,
    env: { ...process.env, FIXTURE_SOURCE: fileURLToPath(new URL('Harness.cs', import.meta.url)), FIXTURE_EXE: codex },
  });
  copyFileSync(codex, claude);
  writeFileSync(log, '');
  for (const name of Object.keys(process.env)) {
    if (/^(GG_|CODEX_|ANTHROPIC_|CLAUDE_|JEV_|OPENAI_)/i.test(name)) delete process.env[name];
  }
  process.chdir(work);
  Object.assign(process.env, {
    GG_PORT: '0', GG_HOST: '127.0.0.1', GG_LOG_LEVEL: 'silent',
    GG_DATA_DIR: join(work, 'data'), GG_OLLAMA_ENABLED: 'false',
    GG_CODEX_BINARY: codex, GG_CLAUDE_BINARY: claude,
  });
  await start();
  await checkCatalog(true, true);
  const { items } = await api('/harness/preflight');
  for (const { harness } of models) {
    const facts = items.find(item => item.harness === harness);
    assert.equal(facts.state, 'ready', JSON.stringify(facts.problems));
    if (harness === 'claude') for (const model of [fable.previous, fable.model])
      assert.deepEqual(facts.models.filter(item => item.model === model), [{ model, efforts }]);
  }
  assert.deepEqual(calls(), []);
  console.log('PASS fresh catalog, defaults and preflight', revision);
  for (const entry of models) {
    assert.equal((await api(catalogUrl(entry), 'DELETE', undefined, 409)).code, 'MODEL_MANAGED_BY_HARNESS');
    assert.equal((await api(catalogUrl(entry), 'PUT', {
      displayName: 'Edited', efforts: ['none'], defaultEffort: 'none',
    }, 409)).code, 'MODEL_MANAGED_BY_HARNESS');
    assert.equal((await api(catalogUrl(entry) + '-alias', 'PATCH', { enabled: false }, 404)).code, 'MODEL_NOT_FOUND');
  }
  await api('/settings', 'PUT', { defaults: owner(true) });
  const oldLoops = [];
  for (const entry of models) {
    const old = { ...entry, model: entry.previous };
    const loop = await create(old, 'medium');
    await api(loop + '/publish', 'POST');
    await run(loop, old, 'medium');
    oldLoops.push([loop, old, await readSelection(loop)]);
    await api(catalogUrl(old), 'PATCH', { enabled: false });
  }
  await stop();
  const fixtureDb = new DatabaseSync(db);
  try {
    for (const entry of models) assert.equal(fixtureDb.prepare(
      'DELETE FROM model_catalog WHERE harness = ? AND model = ?').run(entry.harness, entry.model).changes, 1);
  } finally { fixtureDb.close(); }
  await start();
  await checkCatalog(true, false);
  assert.deepEqual((await api('/settings')).defaults, owner(true));
  for (const [loop, old, config] of oldLoops) {
    assert.deepEqual(await readSelection(loop), config);
    await api(catalogUrl(old), 'PATCH', { enabled: true });
  }
  console.log('PASS metadata protection, prior dispatch and missing-row upgrade');
  await api('/settings', 'PUT', { defaults: owner(false) });
  for (const entry of models) {
    const defaults = owner(false);
    defaults.byHarness[entry.harness].effort = 'none';
    assert.equal((await api('/settings', 'PUT', { defaults }, 400)).code, 'EVALUATION_INVALID_CONFIGURATION');
    assert.deepEqual((await api('/settings')).defaults, owner(false));
  }
  for (const entry of paths) {
    checkCode(await api('/loops', 'POST', fixture(entry, 'none'), 400), 'EFFORT_UNSUPPORTED');
    const other = models.find(item => item.harness !== entry.harness);
    checkCode(await api('/loops', 'POST', fixture({ ...entry, model: other.model }, 'high'), 400), 'MODEL_HARNESS_MISMATCH');
    checkCode(await api('/loops', 'POST', fixture({ ...entry, model: entry.model + '-alias' }, 'high'), 400), 'MODEL_NOT_IN_CATALOG');
  }
  assert.equal(calls().length, 2);
  console.log('PASS settings retained after refused writes, nine invalid selections rejected');
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage({ viewport: { width: 1366, height: 940 }, serviceWorkers: 'block' });
  page.setDefaultTimeout(15000);
  const published = [];
  for (const entry of paths) {
    const loop = await selectAndPublish(page, entry);
    published.push([loop, entry, await readSelection(loop)]);
    console.log('PASS picker and publication', entry.model, entry.decision ? 'decision' : 'inference');
  }
  await switches(page, false);
  await page.close();
  await stop();
  await start();
  await checkCatalog(false, true);
  assert.deepEqual((await api('/settings')).defaults, owner(false));
  const reopened = await browser.newPage({ viewport: { width: 1366, height: 940 }, serviceWorkers: 'block' });
  reopened.setDefaultTimeout(15000);
  for (const [loop, entry, saved] of published) {
    const { model } = await picker(reopened, loop);
    assert.equal(await model.inputValue(), entry.model);
    assert.equal(await model.locator('option:checked').isDisabled(), true);
    assert.ok((await model.locator('option:checked').innerText()).includes('disabled'));
    assert.deepEqual(await readSelection(loop), saved);
    await run(loop, entry, 'xhigh', 'disabled');
  }
  await switches(reopened, true);
  await checkCatalog(true, true);
  console.log('PASS owner switches, disabled picks and blocked runs across restart', browser.version());
  await browser.close();
  browser = undefined;
  for (const [loop, entry] of published) {
    await run(loop, entry, 'xhigh');
    for (const effort of efforts.filter(value => value !== 'xhigh')) {
      const other = await create(entry, effort);
      await api(other + '/publish', 'POST');
      await run(other, entry, effort);
    }
    console.log('PASS all efforts', entry.model, entry.decision ? 'decision' : 'inference');
  }
  writeFileSync(join(work, 'mismatch'), '');
  await run(published[1][0], fable, 'xhigh', 'mismatch');
  assert.equal(calls().length, 18);
  console.log('PASS Fable 5.1 usage refused for a 5.2 turn, 18 total requests');
} finally {
  await browser?.close();
  await stop();
}
