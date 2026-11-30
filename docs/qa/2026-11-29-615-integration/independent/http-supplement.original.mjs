import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Independent HTTP supplement. All AI ports are public engine fakes; no native/provider
// command is invoked. The original work/qa615 packet is never read or modified.
const checkout = 'G:\\ggq\\gg-615-qa\\GraphGoblin';
const root = resolve(process.argv[2]);
const expectedCommit = process.argv[3];
assert.match(expectedCommit ?? '', /^[a-f0-9]{40}$/);
assert.equal(process.argv[4], '--execute-frozen');
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8', windowsHide: true }).trim();
assert.equal(commit, expectedCommit);
assert.match(process.version, /^v22\./);
await mkdir(root, { recursive: true });
const owned = await mkdtemp(join(root, 'http-'));
const workDir = join(owned, 'empty-workspace');
await mkdir(workDir);
const { loadConfig, createContainer, buildApp } = await import(pathToFileURL(join(checkout, 'apps/api/dist/index.js')).href);
const { CURRENT_DEFINITION_FORMAT } = await import(pathToFileURL(join(checkout, 'packages/contracts/dist/index.js')).href);
const { FakeHarness, FakeDecider, FakeStructured } = await import(pathToFileURL(join(checkout, 'packages/engine/dist/testing/index.js')).href);
const { openDatabase, SqliteModelCatalog } = await import(pathToFileURL(join(checkout, 'packages/infrastructure/dist/sqlite/index.js')).href);
const evidence = { role: 'independent behavior QA', classification: 'built public HTTP API with fake AI ports; no provider', candidateCommit: commit, runtime: process.version, capturedAt: new Date().toISOString(), cases: [], http: [], sourceCheckout: checkout };
const models = ['gpt-6.2-sol', 'gpt-6.2-astra'];
const expectedEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const legacy = { harness: 'codex', model: 'gpt-5.5', source: 'harness', displayName: 'Retained owner GPT-5.5', efforts: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium', enabled: false };
let active;
async function openApi(name) {
  const dataDir = join(owned, name); await mkdir(dataDir, { recursive: true });
  const harness = new FakeHarness();
  const decider = new FakeDecider();
  const structured = new FakeStructured();
  const config = loadConfig({ GG_DATA_DIR: dataDir, GG_PORT: '0', GG_MASTER_KEY: Buffer.alloc(32, 23).toString('base64'), GG_OLLAMA_ENABLED: 'false', GG_REQUIRE_API_KEY: 'false', GG_SWAGGER_UI: 'false', GG_WEB_DIST: '', GG_GOBLIN_DIST: '', GG_DEFAULTS: JSON.stringify({ byHarness: { codex: { model: 'gpt-6-luna', effort: 'low' } } }) });
  const container = await createContainer(config, { harnesses: { codex: harness }, deciders: [decider], structured, startTimers: false });
  await container.start();
  const app = await buildApp(container, { logger: false });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address(); assert.ok(address && typeof address !== 'string'); assert.ok(![4747, 4748].includes(address.port));
  const request = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
    const result = { method, path, status: response.status, body: json }; evidence.http.push(result); return result;
  };
  return { dataDir, harness, decider, structured, container, app, request, async close() { await app.close(); await container.stop(); } };
}
const counts = (api) => ({ inference: api.harness.started.length + api.harness.resumed.length, decision: api.decider.routes.length, structured: api.structured.requests.length });
function definition(kind, model, effort, name, inherited = false) {
  const config = kind === 'inference'
    ? { harness: 'codex', ...(inherited ? {} : { model, effort }), session: { policy: 'fresh' }, harnessOptions: { sandbox: 'read-only', approval: 'never' }, prompt: { template: 'Return synthetic OK.' }, timeoutSeconds: 15 }
    : { kind: 'llm', harness: 'codex', instructions: 'Choose yes.', model: inherited ? { mode: 'inherit' } : { mode: 'explicit', value: model }, effort: inherited ? { mode: 'inherit' } : { mode: 'explicit', value: effort }, routes: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] };
  return { schemaVersion: CURRENT_DEFINITION_FORMAT, name, settings: { workingDirectory: { kind: 'fixed', path: workDir } }, nodes: [{ id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } }, { id: 'work', kind, label: 'Work', config }, { id: 'done', kind: 'exit', label: 'Done', config: {} }], edges: [{ id: 'e1', from: { node: 'start', port: 'out' }, to: { node: 'work' } }, ...(kind === 'inference' ? [{ id: 'e2', from: { node: 'work', port: 'out' }, to: { node: 'done' } }] : [{ id: 'yes', from: { node: 'work', port: 'yes' }, to: { node: 'done' } }, { id: 'no', from: { node: 'work', port: 'no' }, to: { node: 'done' } }])] };
}
async function runDefinition(api, value, kind, model, effort) {
  const before = counts(api);
  const created = await api.request('POST', '/loops', { definition: value }); assert.equal(created.status, 201, JSON.stringify(created.body));
  const loopId = created.body.loop.id;
  const validation = await api.request('POST', `/loops/${loopId}/validate`, { definition: value }); assert.equal(validation.status, 200, JSON.stringify(validation.body));
  assert.ok(!validation.body.issues.some((issue) => issue.severity === 'error' || issue.code.startsWith('HARNESS_READINESS_')), JSON.stringify(validation.body));
  const published = await api.request('POST', `/loops/${loopId}/publish`); assert.equal(published.status, 200, JSON.stringify(published.body));
  const started = await api.request('POST', `/loops/${loopId}/runs`, {}); assert.equal(started.status, 202, JSON.stringify(started.body));
  const runId = started.body.run.id;
  await api.container.manager.waitForIdle();
  const run = await api.request('GET', `/runs/${runId}`); assert.equal(run.body.status, 'succeeded', JSON.stringify(run.body));
  const events = await api.request('GET', `/runs/${runId}/events?limit=1000`);
  const after = counts(api);
  const call = kind === 'inference' ? api.harness.started.at(-1) : api.decider.routes.at(-1);
  assert.equal(call.model, model); assert.equal(call.effort, effort);
  assert.equal(after.inference - before.inference, kind === 'inference' ? 1 : 0);
  assert.equal(after.decision - before.decision, kind === 'decision' ? 1 : 0);
  assert.equal(after.structured, before.structured);
  return { runId, fakeCall: call, countsBefore: before, countsAfter: after, publicEventTypes: events.body.items.map((event) => event.type) };
}
async function record(id, fn) {
  try { evidence.cases.push({ id, outcome: 'passed', ...(await fn()) }); }
  catch (error) { evidence.cases.push({ id, outcome: 'failed', error: { name: error.name, message: error.message, stack: error.stack } }); }
}
try {
  active = await openApi('fresh');
  await record('fresh-public-catalog', async () => {
    const response = await active.request('GET', '/model-catalog'); assert.equal(response.status, 200);
    for (const model of models) {
      const row = response.body.items.find((item) => item.harness === 'codex' && item.model === model);
      assert.ok(row); assert.equal(row.enabled, true); assert.equal(row.source, 'harness'); assert.equal(row.defaultEffort, 'low'); assert.deepEqual(row.efforts, expectedEfforts); assert.equal(row.ecosystemDefault, false);
      assert.equal(row.displayName, model.endsWith('sol') ? 'GPT-6.2 Sol' : 'GPT-6.2 Astra');
    }
    assert.ok(!response.body.items.some((item) => item.harness === 'codex' && item.model === 'gpt-5.5'));
    return { aiCalls: counts(active) };
  });
  for (const model of models) for (const effort of ['low', 'max']) for (const kind of ['inference', 'decision']) await record(`authored-${model}-${effort}-${kind}`, () => runDefinition(active, definition(kind, model, effort, `QA615 authored ${model} ${effort} ${kind}`), kind, model, effort));
  for (const model of models) for (const effort of ['none', 'ultra']) for (const kind of ['inference', 'decision']) await record(`refused-${model}-${effort}-${kind}`, async () => {
    const before = counts(active);
    const response = await active.request('POST', '/loops', { definition: definition(kind, model, effort, `QA615 refused ${model} ${effort} ${kind}`) });
    assert.equal(response.status, 400, JSON.stringify(response.body));
    if (effort === 'none') assert.ok(JSON.stringify(response.body).includes('EFFORT_UNSUPPORTED'), JSON.stringify(response.body));
    assert.deepEqual(counts(active), before);
    return { response, aiCallsUnchanged: before };
  });
  for (const model of models) for (const effort of ['low', 'max']) await record(`owner-default-${model}-${effort}`, async () => {
    const defaults = { byHarness: { codex: { model, effort } } };
    const response = await active.request('PUT', '/settings', { defaults }); assert.equal(response.status, 200, JSON.stringify(response.body)); assert.deepEqual(response.body.defaults, defaults);
    const saved = await active.request('GET', '/settings'); assert.deepEqual(saved.body.defaults, defaults);
    return runDefinition(active, definition('inference', model, effort, `QA615 inherited ${model} ${effort}`, true), 'inference', model, effort);
  });
  for (const model of models) for (const effort of ['none', 'ultra']) await record(`refused-default-${model}-${effort}`, async () => {
    const before = counts(active); const savedBefore = await active.request('GET', '/settings');
    const response = await active.request('PUT', '/settings', { defaults: { byHarness: { codex: { model, effort } } } }); assert.equal(response.status, 400, JSON.stringify(response.body));
    const savedAfter = await active.request('GET', '/settings'); assert.deepEqual(savedAfter.body, savedBefore.body); assert.deepEqual(counts(active), before);
    return { response, settingsUnchanged: savedAfter.body, aiCallsUnchanged: before };
  });
  await active.close(); active = undefined;
  await record('retained-authored-disabled-gpt55-across-startup', async () => {
    const legacyDir = join(owned, 'legacy'); await mkdir(legacyDir);
    const handle = await openDatabase({ url: pathToFileURL(join(legacyDir, 'graphgoblin.db')).href });
    try { await handle.migrate(); await new SqliteModelCatalog(handle.db).upsert(legacy); } finally { handle.close(); }
    active = await openApi('legacy');
    const catalogBefore = await active.request('GET', '/model-catalog');
    const rowBefore = catalogBefore.body.items.find((row) => row.harness === 'codex' && row.model === 'gpt-5.5'); assert.deepEqual(rowBefore, { ...legacy, ecosystemDefault: false });
    const authored = definition('inference', 'gpt-5.5', 'low', 'QA615 retained disabled legacy authored');
    const created = await active.request('POST', '/loops', { definition: authored }); assert.equal(created.status, 201, JSON.stringify(created.body));
    assert.ok(created.body.issues.some((issue) => issue.code === 'MODEL_DISABLED'));
    const loopId = created.body.loop.id;
    const beforeClose = await active.request('GET', `/loops/${loopId}`);
    const publish = await active.request('POST', `/loops/${loopId}/publish`); assert.equal(publish.status, 422, JSON.stringify(publish.body)); assert.ok(JSON.stringify(publish.body).includes('MODEL_DISABLED'));
    assert.deepEqual(counts(active), { inference: 0, decision: 0, structured: 0 });
    await active.close(); active = undefined;
    active = await openApi('legacy');
    const catalogAfter = await active.request('GET', '/model-catalog'); const rowAfter = catalogAfter.body.items.find((row) => row.harness === 'codex' && row.model === 'gpt-5.5'); assert.deepEqual(rowAfter, rowBefore);
    const afterReopen = await active.request('GET', `/loops/${loopId}`); assert.deepEqual(afterReopen.body, beforeClose.body);
    assert.deepEqual(counts(active), { inference: 0, decision: 0, structured: 0 });
    return { rowBefore, rowAfter, loopId, authoredBefore: beforeClose.body, authoredAfter: afterReopen.body };
  });
} finally { if (active) await active.close(); }
evidence.outcome = evidence.cases.every((item) => item.outcome === 'passed') ? 'passed' : 'failed'; evidence.finishedAt = new Date().toISOString();
const output = join(root, 'http-supplement-evidence.json'); await writeFile(output, JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify({ outcome: evidence.outcome, candidateCommit: commit, passed: evidence.cases.filter((item) => item.outcome === 'passed').length, failed: evidence.cases.filter((item) => item.outcome === 'failed').map((item) => ({ id: item.id, error: item.error.message })), evidence: output }));
if (evidence.outcome !== 'passed') process.exitCode = 1;

