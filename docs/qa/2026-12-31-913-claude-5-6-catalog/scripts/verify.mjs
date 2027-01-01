// Independent QA of the Claude Opus 5.6 and Sonnet 5.6 catalog rows (#913) through the public API.
//
//   node docs/qa/2026-12-31-913-claude-5-6-catalog/scripts/verify.mjs [--out <file.json>]
//
// Run from a checkout whose packages are built (pnpm build). Each API start is a separate
// `node apps/api/dist/main.js` process on a free loopback port over a disposable data directory,
// with an environment built from scratch: HOME and TMPDIR inside the temporary root, no provider
// credentials, Ollama off, the Codex binary pointed at a missing file and the Claude binary at the
// controlled fixture (claude-fixture.mjs), which records the exact launch arguments and never
// contacts a provider. The temporary root is removed at the end. Evidence is written redacted.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const { values: cli } = parseArgs({ options: { out: { type: 'string' } } });
const { CURRENT_DEFINITION_FORMAT } = await import(
  pathToFileURL(join(repo, 'packages/contracts/dist/index.js')).href
);
const { DatabaseSync } = await import('node:sqlite');

const OPUS56 = 'claude-opus-5-6';
const SONNET56 = 'claude-sonnet-5-6';
const NEW = [
  { model: OPUS56, displayName: 'Claude Opus 5.6' },
  { model: SONNET56, displayName: 'Claude Sonnet 5.6' },
];
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
// Every Claude identity the candidate ships, in the order models.ts declares them.
const CLAUDE_ORDER = [
  'claude-opus-5-5',
  OPUS56,
  'claude-fable-5-1',
  'claude-fable-5-2',
  'claude-sonnet-5-5',
  SONNET56,
  'claude-haiku-5-5',
];

const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' }).trim();
const candidate = git('rev-parse', 'HEAD');
// Uncommitted paths other than this packet, and whether any is a runtime source the API loads.
const uncommitted = execFileSync('git', ['status', '--porcelain', '-z'], {
  cwd: repo,
  encoding: 'utf8',
})
  .split('\0')
  .filter(Boolean)
  .map((line) => line.slice(3))
  .filter((path) => !path.startsWith('docs/qa/2026-12-31-913-claude-5-6-catalog/'));
const runtimeSourcesClean = !uncommitted.some((path) =>
  /^(packages\/|apps\/api\/|apps\/web\/src\/)/.test(path),
);

const root = mkdtempSync(join(tmpdir(), 'gg913-qa-'));
const home = join(root, 'home');
const temp = join(root, 'tmp');
const bin = join(root, 'bin');
const state = join(root, 'fixture');
for (const dir of [home, temp, bin, state]) mkdirSync(dir, { recursive: true });
const claudeBinary = join(bin, 'claude');
writeFileSync(
  claudeBinary,
  `#!/bin/sh\nexec "${process.execPath}" "${join(here, 'claude-fixture.mjs')}" "${state}" "$@"\n`,
);
chmodSync(claudeBinary, 0o755);
const callsFile = join(state, 'calls.jsonl');
writeFileSync(callsFile, '');
const calls = () =>
  readFileSync(callsFile, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const turns = (from = 0) =>
  calls()
    .slice(from)
    .filter((call) => call.kind === 'turn');
const setBehavior = (value) => writeFileSync(join(state, 'behavior.json'), JSON.stringify(value));
// A failing fixture turn stays alive this long after its failure record, as a real CLI does while
// it flushes. An immediate exit races the adapter's macOS process-group check and intermittently
// turns the failure into HARNESS_TERMINATION_UNCONFIRMED (finding QA-1, termination-race.mjs).
const LINGER_MS = 500;

const account = userInfo().username;
const redact = (text) =>
  String(text)
    .replaceAll(root, '<tmp>')
    .replaceAll(repo, '<repo>')
    .replaceAll(homedir(), '<home>')
    .replaceAll(hostname(), '<host>')
    .replaceAll(account, '<user>');

// ---------------------------------------------------------------------------------------------
// API process control
// ---------------------------------------------------------------------------------------------
let child;
let origin;
let currentData;
const serverLog = join(root, 'api.log');
async function freePort() {
  const server = createServer();
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address();
  await new Promise((done) => server.close(done));
  return port;
}
async function start(dataDir) {
  currentData = dataDir;
  const port = await freePort();
  const env = {
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: home,
    TMPDIR: temp,
    USER: account,
    LOGNAME: account,
    LANG: 'en_US.UTF-8',
    GG_HOST: '127.0.0.1',
    GG_PORT: String(port),
    GG_DATA_DIR: dataDir,
    GG_LOG_LEVEL: 'warn',
    GG_SWAGGER_UI: 'false',
    GG_OLLAMA_ENABLED: 'false',
    GG_WEB_DIST: '',
    GG_CLAUDE_BINARY: claudeBinary,
    GG_CODEX_BINARY: join(bin, 'codex-not-installed'),
  };
  child = spawn(process.execPath, [join(repo, 'apps/api/dist/main.js')], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (chunk) => appendFileSync(serverLog, chunk));
  child.stderr.on('data', (chunk) => appendFileSync(serverLog, chunk));
  origin = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`API exited with ${child.exitCode}`);
    try {
      const response = await fetch(origin + '/healthz', { signal: AbortSignal.timeout(1000) });
      if (response.ok) return;
    } catch {
      /* not listening yet */
    }
    await delay(200);
  }
  throw new Error('API did not become healthy');
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const exited = once(child, 'exit');
  child.kill('SIGTERM');
  const code = await Promise.race([exited.then(([value]) => value), delay(30000, 'timeout')]);
  if (code === 'timeout') {
    child.kill('SIGKILL');
    await exited;
    throw new Error('API did not stop within 30 s');
  }
  child = undefined;
}
async function restart() {
  const dataDir = currentData;
  await stop();
  await start(dataDir);
}

async function request(path, method = 'GET', body) {
  const response = await fetch(origin + path, {
    method,
    signal: AbortSignal.timeout(30000),
    ...(body !== undefined
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
async function api(path, method = 'GET', body, expected = 200) {
  const { status, body: data } = await request(path, method, body);
  assert.equal(status, expected, `${method} ${path}: ${JSON.stringify(data)}`);
  return data;
}

// ---------------------------------------------------------------------------------------------
// Loop fixtures and runs
// ---------------------------------------------------------------------------------------------
let serial = 0;
function inferenceConfig({ harness = 'claude', model, effort, fallback }) {
  return {
    harness,
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    tools: { configured: 'isolated' },
    harnessOptions: { sandbox: 'read-only', approval: 'never' },
    prompt: { template: 'Reply with exactly the single word OK and nothing else.' },
    ...(fallback ? { fallback } : {}),
  };
}
function definition(step, { defaults, decision } = {}) {
  const name = `QA 913 loop ${++serial}`;
  const middle = decision
    ? {
        id: 'ask',
        kind: 'decision',
        label: 'Ask',
        config: {
          kind: 'llm',
          harness: 'codex',
          model: { mode: 'explicit', value: decision.model },
          effort: { mode: 'explicit', value: decision.effort },
          instructions: 'Select OK',
          routes: [
            { id: 'ok', label: 'OK' },
            { id: 'skip', label: 'Skip' },
          ],
        },
      }
    : { id: 'ask', kind: 'inference', label: 'Ask', config: inferenceConfig(step) };
  return {
    schemaVersion: CURRENT_DEFINITION_FORMAT,
    name,
    ...(defaults ? { settings: { defaults } } : {}),
    nodes: [
      { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } },
      middle,
      { id: 'done', kind: 'exit', label: 'Done', config: {} },
    ],
    edges: [
      { id: 'e1', from: { node: 'start', port: 'out' }, to: { node: 'ask' } },
      ...(decision ? ['ok', 'skip'] : ['out']).map((port) => ({
        id: 'e-' + port,
        from: { node: 'ask', port },
        to: { node: 'done' },
      })),
    ],
  };
}
/** Create, validate and publish; returns the loop id and the published step configuration. */
async function publishLoop(step, options) {
  const body = { definition: definition(step, options) };
  const created = await api('/loops', 'POST', body, 201);
  assert.deepEqual(created.issues, [], 'create issues');
  const id = created.loop.id;
  const validated = await api(`/loops/${id}/validate`, 'POST', body);
  assert.deepEqual(validated, { issues: [], publishable: true }, 'validate');
  const published = await api(`/loops/${id}/publish`, 'POST');
  assert.deepEqual(published.issues, [], 'publish issues');
  return { id, saved: await savedStep(id) };
}
async function savedStep(id) {
  const detail = await api(`/loops/${id}`);
  return detail.current.definition.nodes.find((node) => node.id === 'ask').config;
}
async function runLoop(id) {
  const from = calls().length;
  const { run } = await api(`/loops/${id}/runs`, 'POST', {}, 202);
  let record;
  for (let attempt = 0; attempt < 300; attempt += 1) {
    record = await api(`/runs/${run.id}`);
    if (['succeeded', 'failed', 'cancelled'].includes(record.status)) break;
    await delay(100);
  }
  const events = (await api(`/runs/${run.id}/events?limit=1000`)).items;
  const thread = await api(`/runs/${run.id}/thread`);
  const transcript = thread.artifacts?.find((artifact) => artifact.kind === 'transcript');
  const items = transcript ? await api(`/runs/${run.id}/artifacts/${transcript.id}`) : [];
  const policy = Array.isArray(items)
    ? items.find((item) => item.id === 'claude-policy')?.detail
    : undefined;
  return { run: record, events, policy, launched: turns(from) };
}
const launchFacts = (launched) => launched.map(({ model, effort }) => ({ model, effort }));
function expectDispatched(result, model, effort) {
  assert.equal(result.run.status, 'succeeded', JSON.stringify(result.run.failure));
  assert.deepEqual(launchFacts(result.launched), [{ model, effort }]);
  const session = result.events.find((event) => event.type === 'harness.session');
  assert.equal(session?.model, model);
  assert.equal(session?.effort, effort);
  const usage = result.events.filter((event) => event.type === 'harness.usage');
  assert.deepEqual(
    usage.map((event) => [event.harness, event.model]),
    [['claude', model]],
  );
  assert.equal(result.policy?.requestedModel, model);
  assert.equal(result.policy?.requestedEffort, effort);
  return {
    status: result.run.status,
    launched: launchFacts(result.launched),
    session: { model: session.model, effort: session.effort },
  };
}
// Loop issues carry their code directly; owner-default refusals nest it under `resolution`.
const issueCodes = (body) =>
  (body?.errors ?? body?.issues ?? []).map((issue) => issue.code ?? issue.resolution?.code);
async function refusedCreate(step, expectedCode, expectedPath, options) {
  const from = calls().length;
  const { status, body } = await request('/loops', 'POST', {
    definition: definition(step, options),
  });
  assert.equal(status, 400, JSON.stringify(body));
  assert.equal(body.code, 'EVALUATION_INVALID_CONFIGURATION');
  const match = body.errors.find((issue) => issue.code === expectedCode);
  assert.ok(match, `${expectedCode} not in ${JSON.stringify(body.errors)}`);
  if (expectedPath) assert.equal(match.path, expectedPath);
  assert.equal(turns(from).length, 0, 'a refusal launched a turn');
  return { status, code: body.code, issue: { code: match.code, path: match.path } };
}

async function catalog() {
  return (await api('/model-catalog')).items;
}
const claudeRows = (items) => items.filter((row) => row.harness === 'claude');
function row(items, model) {
  const rows = items.filter((entry) => entry.harness === 'claude' && entry.model === model);
  assert.equal(rows.length, 1, `${model} rows: ${rows.length}`);
  return rows[0];
}
function expectNewRow(items, { model, displayName }, enabled) {
  assert.deepEqual(row(items, model), {
    harness: 'claude',
    model,
    source: 'harness',
    displayName,
    efforts: EFFORTS,
    defaultEffort: 'high',
    enabled,
    ecosystemDefault: false,
  });
}
const switches = (items) =>
  Object.fromEntries(items.map((entry) => [`${entry.harness}/${entry.model}`, entry.enabled]));

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------
const results = [];
async function check(id, title, body) {
  try {
    const observed = await body();
    results.push({ id, title, result: 'pass', observed: observed ?? null });
    console.log(`PASS ${id} ${title}`);
  } catch (error) {
    results.push({ id, title, result: 'fail', error: redact(error?.message ?? error) });
    console.log(`FAIL ${id} ${title}\n  ${redact(error?.message ?? error)}`);
  } finally {
    // A failed assertion must not leave a fixture failure mode armed for later cases.
    setBehavior({});
  }
}

const saved = {};
try {
  // -- Fresh store --------------------------------------------------------------------------
  await start(join(root, 'data-fresh'));

  await check('F1', 'Fresh store seeds both rows enabled with suggested effort high', async () => {
    const items = await catalog();
    for (const entry of NEW) expectNewRow(items, entry, true);
    const claude = claudeRows(items);
    assert.deepEqual(claude.map((entry) => entry.model).sort(), [...CLAUDE_ORDER].sort());
    assert.ok(claude.every((entry) => entry.enabled && entry.source === 'harness'));
    assert.deepEqual(
      claude.filter((entry) => entry.ecosystemDefault).map((entry) => entry.model),
      ['claude-opus-5-5'],
    );
    return {
      newRows: NEW.map(({ model }) => row(items, model)),
      claudeModels: claude.map((entry) => `${entry.model}:${entry.enabled}:${entry.defaultEffort}`),
      claudeEcosystemDefault: 'claude-opus-5-5',
    };
  });

  await check('F2', 'Claude capabilities expose both exact ids with low to max', async () => {
    const from = calls().length;
    const { items } = await api('/harness/preflight');
    const claude = items.find((item) => item.harness === 'claude');
    assert.equal(claude.state, 'ready', JSON.stringify(claude.problems));
    assert.deepEqual(
      claude.models.map((entry) => entry.model),
      CLAUDE_ORDER,
    );
    for (const { model } of NEW)
      assert.deepEqual(
        claude.models.filter((entry) => entry.model === model),
        [{ model, efforts: EFFORTS }],
      );
    assert.ok(!claude.models.some((entry) => entry.model === 'claude-haiku-5-6'));
    const launched = calls().slice(from);
    assert.equal(launched.filter((call) => call.kind === 'turn').length, 0);
    const probes = launched.filter((call) => call.kind === 'probe');
    assert.ok(probes.length > 0 && probes.every((call) => call.noSessionPersistence));
    assert.deepEqual([...new Set(probes.map((call) => call.model))], ['claude-opus-5-5']);
    return {
      state: claude.state,
      version: claude.version,
      models: claude.models,
      launchProbeModels: [...new Set(probes.map((call) => `${call.model}/${call.effort}`))],
      turnsStarted: 0,
    };
  });

  await check(
    'F3',
    'Defaults stay unchanged; the suggested effort is not applied implicitly',
    async () => {
      const process = await api('/system/model-defaults');
      assert.deepEqual(process, { byHarness: { codex: { model: 'gpt-6-luna', effort: 'low' } } });
      const settings = await api('/settings');
      assert.equal(settings.defaults?.byHarness?.claude, undefined);
      // A Claude step that names no model is not silently given a 5.6 model.
      const created = await api(
        '/loops',
        'POST',
        { definition: definition({ effort: 'high' }) },
        201,
      );
      const unresolved = created.issues.find((issue) => issue.path === 'config.model');
      assert.equal(unresolved?.code, 'MODEL_UNRESOLVED');
      // The suggested effort is guidance: a 5.6 step that names no effort is not run at high.
      const observed = {};
      for (const { model } of NEW) {
        const body = { definition: definition({ model }) };
        const draft = await api('/loops', 'POST', body, 201);
        const effort = draft.issues.find((issue) => issue.path === 'config.effort');
        assert.equal(effort?.code, 'EFFORT_UNRESOLVED');
        const publish = await api(`/loops/${draft.loop.id}/publish`, 'POST', undefined, 422);
        assert.ok(issueCodes(publish).includes('EFFORT_UNRESOLVED'));
        observed[model] = { create: effort.code, publish: publish.code };
      }
      return {
        processDefaults: process,
        ownerClaudeDefault: null,
        unnamedModel: unresolved.code,
        unnamedEffort: observed,
      };
    },
  );

  await check('F4', 'Harness rows accept only switches; unknown neighbours are 404', async () => {
    const observed = {};
    for (const { model } of NEW) {
      const put = await api(
        `/model-catalog/claude/${model}`,
        'PUT',
        { displayName: 'Edited', efforts: ['none'], defaultEffort: 'none' },
        409,
      );
      const del = await api(`/model-catalog/claude/${model}`, 'DELETE', undefined, 409);
      assert.equal(put.code, 'MODEL_MANAGED_BY_HARNESS');
      assert.equal(del.code, 'MODEL_MANAGED_BY_HARNESS');
      observed[model] = { put: put.code, delete: del.code };
    }
    const patch = await api(
      '/model-catalog/claude/claude-haiku-5-6',
      'PATCH',
      { enabled: true },
      404,
    );
    assert.equal(patch.code, 'MODEL_NOT_FOUND');
    const add = await api(
      '/model-catalog/claude/claude-haiku-5-6',
      'PUT',
      { displayName: 'Claude Haiku 5.6', efforts: ['high'], defaultEffort: 'high' },
      409,
    );
    assert.equal(add.code, 'MODEL_MANAGED_BY_HARNESS');
    const items = await catalog();
    for (const entry of NEW) expectNewRow(items, entry, true);
    observed['claude-haiku-5-6'] = { patch: patch.code, put: add.code };
    return observed;
  });

  for (const { model } of NEW)
    await check(
      `F5-${model}`,
      `${model}: create, validate, publish and dispatch at each effort`,
      async () => {
        const observed = [];
        saved[model] = {};
        for (const effort of EFFORTS) {
          const loop = await publishLoop({ model, effort });
          assert.equal(loop.saved.model, model);
          assert.equal(loop.saved.effort, effort);
          saved[model][effort] = loop;
          observed.push(expectDispatched(await runLoop(loop.id), model, effort).launched[0]);
        }
        return { dispatched: observed };
      },
    );

  await check('F6', 'Owner and loop defaults select the new models by inheritance', async () => {
    const defaults = { byHarness: { claude: { model: SONNET56, effort: 'max' } } };
    const settings = await api('/settings', 'PUT', { defaults });
    assert.deepEqual(settings.defaults, defaults);
    const owner = await publishLoop({});
    const byOwner = expectDispatched(await runLoop(owner.id), SONNET56, 'max');
    const loopDefaults = { byHarness: { claude: { model: OPUS56, effort: 'medium' } } };
    const loop = await publishLoop({}, { defaults: loopDefaults });
    const byLoop = expectDispatched(await runLoop(loop.id), OPUS56, 'medium');
    saved.inherited = { owner, loop, defaults, loopDefaults };
    return {
      ownerDefault: defaults,
      byOwner: byOwner.launched,
      loopDefault: loopDefaults,
      byLoop: byLoop.launched,
    };
  });

  await check(
    'F7',
    'Fallback entries move through Sonnet 5.6 to Opus 5.6 with exact ids',
    async () => {
      setBehavior({ quota: ['claude-opus-5-5', SONNET56], lingerMs: LINGER_MS });
      const fallback = [
        { harness: 'claude', model: SONNET56, effort: 'high' },
        { harness: 'claude', model: OPUS56, effort: 'xhigh' },
      ];
      const loop = await publishLoop({ model: 'claude-opus-5-5', effort: 'high', fallback });
      saved.fallback = loop;
      assert.deepEqual(loop.saved.fallback, fallback);
      const result = await runLoop(loop.id);
      setBehavior({});
      assert.equal(result.run.status, 'succeeded', JSON.stringify(result.run.failure));
      assert.deepEqual(launchFacts(result.launched), [
        { model: 'claude-opus-5-5', effort: 'high' },
        { model: SONNET56, effort: 'high' },
        { model: OPUS56, effort: 'xhigh' },
      ]);
      const moves = result.events
        .filter((event) => event.type === 'harness.fallback')
        .map(({ reason, from, to, fallbackIndex }) => ({ reason, from, to, fallbackIndex }));
      assert.deepEqual(moves, [
        {
          reason: 'HARNESS_QUOTA_EXHAUSTED',
          from: { harness: 'claude', model: 'claude-opus-5-5', effort: 'high' },
          to: { harness: 'claude', model: SONNET56, effort: 'high' },
          fallbackIndex: 0,
        },
        {
          reason: 'HARNESS_QUOTA_EXHAUSTED',
          from: { harness: 'claude', model: SONNET56, effort: 'high' },
          to: { harness: 'claude', model: OPUS56, effort: 'xhigh' },
          fallbackIndex: 1,
        },
      ]);
      const usage = result.events.filter((event) => event.type === 'harness.usage');
      assert.deepEqual(
        usage.map((event) => event.model),
        [OPUS56],
      );
      return { launched: launchFacts(result.launched), fallbackEvents: moves, usageModel: OPUS56 };
    },
  );

  await check('F8', 'Opus 5.6 as the step model falls back to Sonnet 5.6', async () => {
    setBehavior({ quota: [OPUS56], lingerMs: LINGER_MS });
    const fallback = [{ harness: 'claude', model: SONNET56, effort: 'low' }];
    const loop = await publishLoop({ model: OPUS56, effort: 'medium', fallback });
    const result = await runLoop(loop.id);
    setBehavior({});
    assert.equal(result.run.status, 'succeeded', JSON.stringify(result.run.failure));
    assert.deepEqual(launchFacts(result.launched), [
      { model: OPUS56, effort: 'medium' },
      { model: SONNET56, effort: 'low' },
    ]);
    const usage = result.events.filter((event) => event.type === 'harness.usage');
    assert.deepEqual(
      usage.map((event) => event.model),
      [SONNET56],
    );
    return { launched: launchFacts(result.launched), usageModel: SONNET56 };
  });

  await check('F9', 'Effort none is refused for both models, as step and as fallback', async () => {
    const observed = [];
    for (const { model } of NEW) {
      observed.push(
        await refusedCreate({ model, effort: 'none' }, 'EFFORT_UNSUPPORTED', 'config.effort'),
      );
      observed.push(
        await refusedCreate(
          {
            model: 'claude-opus-5-5',
            effort: 'high',
            fallback: [{ harness: 'claude', model, effort: 'none' }],
          },
          'EFFORT_UNSUPPORTED',
          'config.fallback.0.effort',
        ),
      );
    }
    return observed;
  });

  await check(
    'F10',
    'Unlisted neighbours and aliases are refused with MODEL_NOT_IN_CATALOG',
    async () => {
      const observed = {};
      const names = [
        'claude-haiku-5-6',
        'opus',
        'sonnet',
        'claude-opus-5.6',
        'claude-opus-5-6-20261231',
        'Claude-Opus-5-6',
        'claude-sonnet-5-6[1m]',
        'claude-opus-5-7',
      ];
      for (const model of names)
        observed[model] = (
          await refusedCreate({ model, effort: 'high' }, 'MODEL_NOT_IN_CATALOG', 'config.model')
        ).issue.code;
      const fallback = await refusedCreate(
        {
          model: OPUS56,
          effort: 'high',
          fallback: [{ harness: 'claude', model: 'claude-haiku-5-6', effort: 'medium' }],
        },
        'MODEL_NOT_IN_CATALOG',
        'config.fallback.0.model',
      );
      observed['fallback claude-haiku-5-6'] = fallback.issue;
      return observed;
    },
  );

  await check('F11', 'Other harnesses cannot select the new Claude ids', async () => {
    const step = await refusedCreate(
      { harness: 'codex', model: OPUS56, effort: 'high' },
      'MODEL_HARNESS_MISMATCH',
      'config.model',
    );
    const entry = await refusedCreate(
      {
        harness: 'claude',
        model: OPUS56,
        effort: 'high',
        fallback: [{ harness: 'codex', model: SONNET56, effort: 'medium' }],
      },
      'MODEL_HARNESS_MISMATCH',
      'config.fallback.0.model',
    );
    const decision = await refusedCreate({}, 'MODEL_HARNESS_MISMATCH', 'config.model', {
      decision: { model: SONNET56, effort: 'high' },
    });
    return { codexStep: step.issue, codexFallback: entry.issue, codexDecision: decision.issue };
  });

  await check(
    'F12',
    'Drafts, validation and owner defaults refuse invalid 5.6 selections',
    async () => {
      const { id } = saved[OPUS56].high;
      const draft = await request(`/loops/${id}/draft`, 'PUT', {
        definition: definition({ model: 'claude-haiku-5-6', effort: 'high' }),
      });
      assert.equal(draft.status, 400);
      assert.ok(issueCodes(draft.body).includes('MODEL_NOT_IN_CATALOG'));
      const validation = await api(`/loops/${id}/validate`, 'POST', {
        definition: definition({ model: SONNET56, effort: 'none' }),
      });
      assert.equal(validation.publishable, false);
      assert.ok(issueCodes(validation).includes('EFFORT_UNSUPPORTED'));
      const before = await api('/settings');
      const observed = { draft: issueCodes(draft.body), validate: issueCodes(validation) };
      for (const claude of [
        { model: OPUS56, effort: 'none' },
        { model: 'claude-haiku-5-6', effort: 'high' },
        { model: 'opus', effort: 'high' },
      ]) {
        const refused = await request('/settings', 'PUT', { defaults: { byHarness: { claude } } });
        assert.equal(refused.status, 400);
        assert.equal(refused.body.code, 'EVALUATION_INVALID_CONFIGURATION');
        assert.equal(issueCodes(refused.body).length, 1);
        observed[`owner ${claude.model}/${claude.effort}`] = issueCodes(refused.body);
      }
      assert.deepEqual(await api('/settings'), before);
      assert.deepEqual(await savedStep(id), saved[OPUS56].high.saved);
      return observed;
    },
  );

  await check(
    'F13',
    'A disabled new model blocks publication and runs before dispatch',
    async () => {
      const off = await api(`/model-catalog/claude/${OPUS56}`, 'PATCH', { enabled: false });
      assert.equal(off.enabled, false);
      const items = await catalog();
      expectNewRow(items, NEW[0], false);
      expectNewRow(items, NEW[1], true);
      const body = { definition: definition({ model: OPUS56, effort: 'high' }) };
      const created = await api('/loops', 'POST', body, 201);
      assert.ok(issueCodes(created).includes('MODEL_DISABLED'));
      const validation = await api(`/loops/${created.loop.id}/validate`, 'POST', body);
      assert.equal(validation.publishable, false);
      const publish = await api(`/loops/${created.loop.id}/publish`, 'POST', undefined, 422);
      assert.ok(issueCodes(publish).includes('MODEL_DISABLED'));
      const fallbackBody = {
        definition: definition({
          model: SONNET56,
          effort: 'high',
          fallback: [{ harness: 'claude', model: OPUS56, effort: 'high' }],
        }),
      };
      const withFallback = await api('/loops', 'POST', fallbackBody, 201);
      const fallbackIssue = withFallback.issues.find((issue) => issue.code === 'MODEL_DISABLED');
      assert.equal(fallbackIssue?.path, 'config.fallback.0.model');
      await api(`/loops/${withFallback.loop.id}/publish`, 'POST', undefined, 422);
      const result = await runLoop(saved[OPUS56].xhigh.id);
      assert.equal(result.run.status, 'failed');
      assert.equal(result.run.failure?.details?.code, 'MODEL_DISABLED');
      assert.equal(result.launched.length, 0);
      return {
        patch: { model: OPUS56, enabled: off.enabled },
        create: issueCodes(created),
        publish: { status: 422, code: publish.code },
        fallbackEntry: { code: fallbackIssue.code, path: fallbackIssue.path },
        publishedRun: {
          status: result.run.status,
          code: result.run.failure.details.code,
          turns: 0,
        },
      };
    },
  );

  // -- Restart of the same store ------------------------------------------------------------
  const beforeRestart = switches(await catalog());
  await restart();

  await check(
    'R1',
    'Restart keeps the disabled Opus 5.6 switch and every other switch',
    async () => {
      const items = await catalog();
      assert.deepEqual(switches(items), beforeRestart);
      expectNewRow(items, NEW[0], false);
      expectNewRow(items, NEW[1], true);
      return {
        [`claude/${OPUS56}`]: false,
        [`claude/${SONNET56}`]: true,
        otherSwitchesUnchanged: true,
      };
    },
  );

  await check(
    'R2',
    'Restart keeps owner defaults, loop defaults and published selections',
    async () => {
      assert.deepEqual((await api('/settings')).defaults, saved.inherited.defaults);
      for (const { model } of NEW)
        for (const effort of EFFORTS)
          assert.deepEqual(await savedStep(saved[model][effort].id), saved[model][effort].saved);
      assert.deepEqual(await savedStep(saved.fallback.id), saved.fallback.saved);
      const loopDetail = await api(`/loops/${saved.inherited.loop.id}`);
      assert.deepEqual(
        loopDetail.current.definition.settings.defaults,
        saved.inherited.loopDefaults,
      );
      const sonnet = expectDispatched(await runLoop(saved[SONNET56].xhigh.id), SONNET56, 'xhigh');
      const owner = expectDispatched(await runLoop(saved.inherited.owner.id), SONNET56, 'max');
      const disabled = await runLoop(saved[OPUS56].low.id);
      assert.equal(disabled.run.failure?.details?.code, 'MODEL_DISABLED');
      assert.equal(disabled.launched.length, 0);
      return {
        ownerDefault: saved.inherited.defaults,
        publishedSelectionsCompared: 11,
        sonnetXhigh: sonnet.launched,
        ownerInherited: owner.launched,
        disabledOpusRun: 'MODEL_DISABLED, no launch',
      };
    },
  );

  await check(
    'R3',
    'Re-enabling Opus 5.6 survives restart and dispatches the exact id',
    async () => {
      const on = await api(`/model-catalog/claude/${OPUS56}`, 'PATCH', { enabled: true });
      assert.equal(on.enabled, true);
      await restart();
      const items = await catalog();
      expectNewRow(items, NEW[0], true);
      const low = expectDispatched(await runLoop(saved[OPUS56].low.id), OPUS56, 'low');
      const inherited = expectDispatched(await runLoop(saved.inherited.loop.id), OPUS56, 'medium');
      return { enabledAfterRestart: true, low: low.launched, loopDefault: inherited.launched };
    },
  );

  await check('R4', 'The adapter refuses a turn whose CLI reports a different model', async () => {
    setBehavior({
      report: { [OPUS56]: 'claude-opus-5-5', [SONNET56]: 'claude-sonnet-5-5' },
      lingerMs: LINGER_MS,
    });
    const observed = {};
    for (const { model } of NEW) {
      const result = await runLoop(saved[model].high.id);
      assert.equal(result.run.status, 'failed');
      assert.equal(result.run.failure?.code, 'HARNESS_TURN_FAILED');
      assert.equal(result.run.failure?.details?.adapterCode, 'HARNESS_UNSUPPORTED_POLICY');
      assert.equal(result.run.failure?.resumable, false);
      assert.deepEqual(launchFacts(result.launched), [{ model, effort: 'high' }]);
      observed[model] = {
        reported: result.launched[0].reported,
        code: result.run.failure.code,
        adapterCode: result.run.failure.details.adapterCode,
      };
    }
    setBehavior({});
    return observed;
  });
  await stop();

  // -- Upgrade of an existing store without the two rows --------------------------------------
  const upgradeData = join(root, 'data-upgrade');
  await start(upgradeData);
  const owner = { byHarness: { claude: { model: 'claude-sonnet-5-5', effort: 'medium' } } };
  const flipped = {
    'claude/claude-opus-5-5': false,
    'claude/claude-haiku-5-5': false,
    'claude/claude-fable-5-2': false,
    'codex/gpt-6.3-astra': false,
  };
  const old = {};
  await api('/settings', 'PUT', { defaults: owner });
  old.sonnet = await publishLoop({ model: 'claude-sonnet-5-5', effort: 'low' });
  old.opus = await publishLoop({ model: 'claude-opus-5-5', effort: 'high' });
  old.inherited = await publishLoop({});
  old.fable = await publishLoop(
    { model: 'claude-fable-5-1', effort: 'xhigh' },
    { defaults: { byHarness: { claude: { model: 'claude-haiku-5-5', effort: 'low' } } } },
  );
  for (const key of Object.keys(flipped)) {
    const [harness, model] = key.split('/');
    await api(`/model-catalog/${harness}/${model}`, 'PATCH', { enabled: false });
  }
  await stop();
  const store = new DatabaseSync(join(upgradeData, 'graphgoblin.db'));
  let removed;
  try {
    removed = store
      .prepare("DELETE FROM model_catalog WHERE harness = 'claude' AND model IN (?, ?)")
      .run(OPUS56, SONNET56).changes;
  } finally {
    store.close();
  }
  const reopened = new DatabaseSync(join(upgradeData, 'graphgoblin.db'), { readOnly: true });
  const beforeUpgrade = reopened
    .prepare('SELECT harness, model, enabled FROM model_catalog ORDER BY harness, model')
    .all()
    .map((entry) => ({ ...entry }));
  reopened.close();
  await start(upgradeData);

  await check(
    'U1',
    'Upgrade adds both rows enabled at high and keeps every owner switch',
    async () => {
      assert.equal(removed, 2);
      assert.ok(!beforeUpgrade.some((entry) => entry.model === OPUS56 || entry.model === SONNET56));
      const items = await catalog();
      for (const entry of NEW) expectNewRow(items, entry, true);
      const after = switches(items);
      for (const entry of beforeUpgrade)
        assert.equal(after[`${entry.harness}/${entry.model}`], entry.enabled === 1, entry.model);
      for (const [key, value] of Object.entries(flipped)) assert.equal(after[key], value, key);
      assert.equal(items.length, beforeUpgrade.length + 2);
      return {
        storeRowsBefore: beforeUpgrade.length,
        storeRowsAfter: items.length,
        added: NEW.map(({ model }) => row(items, model)),
        preservedSwitches: flipped,
      };
    },
  );

  await check(
    'U2',
    'Upgrade keeps owner defaults and authored selections on the prior models',
    async () => {
      assert.deepEqual((await api('/settings')).defaults, owner);
      for (const loop of Object.values(old)) assert.deepEqual(await savedStep(loop.id), loop.saved);
      const sonnet = expectDispatched(await runLoop(old.sonnet.id), 'claude-sonnet-5-5', 'low');
      const inherited = expectDispatched(
        await runLoop(old.inherited.id),
        'claude-sonnet-5-5',
        'medium',
      );
      const opus = await runLoop(old.opus.id);
      assert.equal(opus.run.failure?.details?.code, 'MODEL_DISABLED');
      assert.equal(opus.launched.length, 0);
      const fable = expectDispatched(await runLoop(old.fable.id), 'claude-fable-5-1', 'xhigh');
      return {
        ownerDefault: owner,
        sonnet55: sonnet.launched,
        ownerInherited: inherited.launched,
        disabledOpus55: 'MODEL_DISABLED, no launch',
        fable51: fable.launched,
      };
    },
  );

  await check(
    'U3',
    'Upgraded store runs both new models at once and stays stable on restart',
    async () => {
      const opus = await publishLoop({ model: OPUS56, effort: 'high' });
      const sonnet = await publishLoop({ model: SONNET56, effort: 'high' });
      const a = expectDispatched(await runLoop(opus.id), OPUS56, 'high');
      const b = expectDispatched(await runLoop(sonnet.id), SONNET56, 'high');
      await api(`/model-catalog/claude/${SONNET56}`, 'PATCH', { enabled: false });
      const before = switches(await catalog());
      await restart();
      const items = await catalog();
      assert.deepEqual(switches(items), before);
      assert.equal(items.length, beforeUpgrade.length + 2);
      expectNewRow(items, NEW[1], false);
      return {
        opus56: a.launched,
        sonnet56: b.launched,
        sonnetDisabledAcrossRestart: true,
        rows: items.length,
      };
    },
  );
} finally {
  await stop().catch(() => undefined);
}

const summary = {
  passed: results.filter((entry) => entry.result === 'pass').length,
  failed: results.filter((entry) => entry.result === 'fail').length,
};
const launchCounts = calls().reduce((counts, call) => {
  counts[call.kind] = (counts[call.kind] ?? 0) + 1;
  return counts;
}, {});
const evidence = {
  packet: 'Claude Opus 5.6 and Sonnet 5.6 catalog QA (#913)',
  candidate,
  uncommittedPaths: uncommitted,
  runtimeSourcesClean,
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  fixtureCli: '2.1.358 (controlled fixture, no provider)',
  summary,
  fixtureLaunches: launchCounts,
  turnLaunches: turns().map(({ model, effort, reported, outcome }) => ({
    model,
    effort,
    ...(reported ? { reported } : {}),
    ...(outcome ? { outcome } : {}),
  })),
  cases: results,
};
const text = redact(JSON.stringify(evidence, null, 2)) + '\n';
if (cli.out) writeFileSync(cli.out, text);
if (summary.failed && existsSync(serverLog))
  console.log(
    'API log tail:\n' + redact(readFileSync(serverLog, 'utf8').split('\n').slice(-40).join('\n')),
  );
console.log(`${summary.passed} passed, ${summary.failed} failed`);
rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
process.exit(summary.failed ? 1 : 0);
