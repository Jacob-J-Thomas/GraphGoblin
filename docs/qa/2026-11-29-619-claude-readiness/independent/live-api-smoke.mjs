import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Prepared by independent QA. This driver performs one real provider step only when the
// coordinator supplies the explicit live authorization flag. It never enables fallback.
const checkout = resolve(process.argv[2] ?? 'G:\\ggq\\gg-619-qa\\GraphGoblin');
const evidenceRoot = resolve(process.argv[3] ?? new URL('.', import.meta.url).pathname);
assert.equal(process.argv[4], '--live-authorized', 'Coordinator live authorization is required');
assert.equal(checkout.toLowerCase(), 'g:\\ggq\\gg-619-qa\\graphgoblin');
assert.match(process.version, /^v22\./);
await mkdir(evidenceRoot, { recursive: true });
const ownedRoot = await mkdtemp(join(evidenceRoot, 'live-api-'));
const dataDir = join(ownedRoot, 'data');
const workDir = join(ownedRoot, 'empty-workspace');
await mkdir(dataDir);
await mkdir(workDir);
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8', windowsHide: true }).trim();
const { loadConfig, createContainer, buildApp } = await import(pathToFileURL(join(checkout, 'apps/api/dist/index.js')).href);
const { CURRENT_DEFINITION_FORMAT } = await import(pathToFileURL(join(checkout, 'packages/contracts/dist/index.js')).href);
const evidence = {
  role: 'independent behavior QA', classification: 'real installed Claude through built HTTP API',
  candidateCommit: head, capturedAt: new Date().toISOString(), runtime: process.version,
  checkout, dataDir, workDir, allowanceGuard: 'Coordinator verified extra usage disabled; one included-allowance smoke authorized',
  requested: { harness: 'claude', model: 'claude-haiku-5-5', effort: 'low', sandbox: 'read-only', approval: 'never', session: 'fresh' },
  http: [],
};
let app;
let container;
try {
  const config = loadConfig({
    GG_DATA_DIR: dataDir, GG_DB_URL: ':memory:', GG_PORT: '0', GG_HOST: '127.0.0.1',
    GG_MASTER_KEY: Buffer.alloc(32, 19).toString('base64'), GG_REQUIRE_API_KEY: 'false',
    GG_SWAGGER_UI: 'false', GG_OLLAMA_ENABLED: 'false', GG_WEB_DIST: '', GG_GOBLIN_DIST: '',
    GG_DEFAULTS: JSON.stringify({ byHarness: { claude: { model: 'claude-haiku-5-5', effort: 'low' } } }),
    GG_CLAUDE_BINARY: 'C:\\Users\\98jak\\.local\\bin\\claude.exe',
  });
  container = await createContainer(config, { startTimers: false });
  await container.start();
  app = await buildApp(container, { logger: false });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  assert.ok(address && typeof address !== 'string');
  assert.ok(![4747, 4748].includes(address.port));
  const base = `http://127.0.0.1:${address.port}`;
  evidence.baseUrl = base;
  const request = async (method, route, body) => {
    const response = await fetch(base + route, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await response.text();
    let result;
    try { result = JSON.parse(text); } catch { result = text; }
    evidence.http.push({ method, route, status: response.status, body: result });
    assert.ok(response.ok, `${method} ${route}: ${response.status} ${text}`);
    return result;
  };
  const readiness = await request('GET', '/harness/preflight');
  const claudeReady = readiness.items.find((item) => item.harness === 'claude');
  assert.equal(claudeReady?.version, '2.1.326');
  assert.equal(claudeReady?.state, 'ready');
  assert.equal(claudeReady?.authMethod, 'claude.ai');
  const definition = {
    schemaVersion: CURRENT_DEFINITION_FORMAT, name: 'Independent QA #619 real Claude 2.1.326 smoke',
    settings: { workingDirectory: { kind: 'fixed', path: workDir } },
    nodes: [
      { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } },
      { id: 'ask', kind: 'inference', label: 'Claude acceptance', config: {
        harness: 'claude', model: 'claude-haiku-5-5', effort: 'low', session: { policy: 'fresh' },
        harnessOptions: { sandbox: 'read-only', approval: 'never' },
        prompt: { template: 'Reply with exactly the single word OK and nothing else. Do not use tools.' }, timeoutSeconds: 90,
      } },
      { id: 'done', kind: 'exit', label: 'Done', config: {} },
    ],
    edges: [ { id: 'e1', from: { node: 'start', port: 'out' }, to: { node: 'ask' } }, { id: 'e2', from: { node: 'ask', port: 'out' }, to: { node: 'done' } } ],
  };
  const created = await request('POST', '/loops', { definition });
  const loopId = created.loop.id;
  await request('POST', `/loops/${loopId}/publish`);
  const started = await request('POST', `/loops/${loopId}/runs`, {});
  const runId = started.run.id;
  evidence.runId = runId;
  await container.manager.waitForIdle();
  const run = await request('GET', `/runs/${runId}`);
  const thread = await request('GET', `/runs/${runId}/thread`);
  const events = (await request('GET', `/runs/${runId}/events?limit=1000`)).items;
  const transcript = thread.artifacts.find((artifact) => artifact.kind === 'transcript');
  assert.ok(transcript, 'Persisted transcript artifact required');
  const items = await request('GET', `/runs/${runId}/artifacts/${transcript.id}`);
  const policy = items.find((item) => item.id === 'claude-policy')?.detail;
  const assistant = thread.messages.filter((message) => message.role === 'assistant');
  assert.equal(run.status, 'succeeded');
  assert.match(assistant.at(-1)?.content.trim() ?? '', /^OK\.?$/i);
  assert.ok(events.some((event) => event.type === 'harness.usage'));
  assert.ok(events.some((event) => event.type === 'harness.session' && event.harness === 'claude' && event.mode === 'fresh' && event.model === 'claude-haiku-5-5' && event.effort === 'low'));
  assert.equal(policy?.authMethod, 'claude.ai');
  assert.equal(policy?.requestedModel, 'claude-haiku-5-5');
  assert.equal(policy?.requestedEffort, 'low');
  assert.equal(policy?.sandbox, 'read-only');
  assert.ok(Array.isArray(policy?.builtinPlugins) && policy.builtinPlugins.includes('cc-plugin-privacy'));
  assert.ok(Array.isArray(policy?.builtinSkills) && policy.builtinSkills.length > 0);
  assert.equal(policy.advertisedPluginCount, policy.builtinPlugins.length);
  assert.equal(policy.advertisedSkillCount, policy.builtinSkills.length);
  evidence.persistedPolicy = policy;
  evidence.outcome = 'passed';
} catch (error) {
  evidence.outcome = 'failed';
  evidence.error = { name: error?.name, message: error?.message, code: error?.code };
  process.exitCode = 1;
} finally {
  if (app) await app.close();
  if (container) await container.stop();
  evidence.finishedAt = new Date().toISOString();
  const output = join(ownedRoot, 'live-api-evidence.json');
  await writeFile(output, JSON.stringify(evidence, null, 2) + '\n');
  console.log(JSON.stringify({ outcome: evidence.outcome, candidateCommit: head, evidence: output, runId: evidence.runId }));
}

