import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const checkout = 'G:\\ggq\\gg-619-qa\\GraphGoblin';
const root = resolve(process.argv[2]);
assert.equal(process.argv[3], '--candidate-ready');
await mkdir(root, { recursive: true });
const owned = await mkdtemp(join(root, 'synthetic-'));
const commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: checkout, encoding: 'utf8', windowsHide: true }).trim();
assert.equal(commit, '4ebbc46fd859e8bb8cc892999d626c4a36280a50');
const { ClaudeHarness } = await import(pathToFileURL(join(checkout, 'packages/infrastructure/dist/claude/index.js')).href);
const { loadConfig, createContainer, buildApp } = await import(pathToFileURL(join(checkout, 'apps/api/dist/index.js')).href);
const { CURRENT_DEFINITION_FORMAT } = await import(pathToFileURL(join(checkout, 'packages/contracts/dist/index.js')).href);
const PLUGIN = 'qa-future-claude-plugin-619';
const SKILL = 'qa-future-claude-skill-619';
const PROMPT = 'QA619_AUTHORED_PROMPT_CANARY';
const SESSION = '61900000-0000-4000-8000-000000000001';
const help = '--safe-mode --restricted --setting-sources --strict-mcp-config --tools --allowedTools --permission-mode --permission-prompts --effort --json-schema --output-format --input-format --model --verbose --print --no-session-persistence --resume';
const evidence = { role: 'independent behavior QA', classification: 'synthetic process port, no native CLI/provider', candidateCommit: commit, runtime: process.version, capturedAt: new Date().toISOString(), cases: [] };
const outcome = (stdout = '') => ({ exitCode: 0, stdout, timedOut: false, aborted: false, overflow: false });
const fixture = ({ mutate = () => {}, turnMutate } = {}) => {
  const calls = [];
  const runner = async (request, onStdout) => {
    const facts = { args: request.args, cwd: request.cwd, stdin: request.stdin ?? null };
    calls.push(facts);
    if (request.args.includes('--version')) return outcome('2.1.326 (Claude Code)');
    if (request.args.includes('--help')) return outcome(help);
    if (request.args.includes('auth')) return outcome('{"authMethod":"claude.ai"}');
    const input = request.stdin.trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(input.length, 2);
    assert.equal(input[0].type, 'control_request');
    assert.equal(input[0].request.subtype, 'initialize');
    assert.equal(input[1].type, 'user');
    const probe = input[1].shouldQuery === false;
    if (probe) {
      assert.equal(input[1].message.content, ' ');
      assert.ok(!request.stdin.includes(PROMPT));
      assert.ok(request.args.includes('--no-session-persistence'));
    } else {
      assert.equal(input[1].shouldQuery, undefined);
      assert.equal(input[1].message.content, PROMPT);
    }
    const records = [
      { type: 'control_response', response: { subtype: 'success', request_id: input[0].request_id, response: { commands: [{ name: SKILL, description: 'Synthetic future native command', argumentHint: '', builtin: true }] } } },
      { type: 'system', subtype: 'init', session_id: SESSION, tools: request.args[request.args.indexOf('--tools') + 1].split(','), permissionMode: 'dontAsk', model: request.args[request.args.indexOf('--model') + 1], apiKeySource: 'none', mcp_servers: [], plugins: [{ name: PLUGIN, path: 'builtin', source: PLUGIN + '@builtin' }], skills: [SKILL] },
      { type: 'result', subtype: 'success', is_error: false, session_id: SESSION, result: probe ? '' : 'synthetic completion', num_turns: probe ? 0 : 1, duration_api_ms: probe ? 0 : 1, total_cost_usd: probe ? 0 : 0.001, usage: { input_tokens: probe ? 0 : 1, output_tokens: probe ? 0 : 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, output_tokens_details: { thinking_tokens: 0 } }, modelUsage: probe ? {} : { [request.args[request.args.indexOf('--model') + 1]]: {} }, model_usage_since_last_result: {}, permission_denials: [] },
    ];
    mutate(records, { probe, input, request });
    if (!probe) turnMutate?.(records, { probe, input, request });
    const stdout = records.map((record) => JSON.stringify(record)).join('\n') + '\n';
    facts.output = records;
    if (!probe) onStdout?.(Buffer.from(stdout));
    return outcome(stdout);
  };
  return { calls, harness: new ClaudeHarness({ runner, platform: 'win32', binary: 'synthetic-only-no-native-cli', env: { USERPROFILE: owned, PATH: process.env.PATH ?? '' } }) };
};
const request = { workingDirectory: owned, model: 'claude-haiku-5-5', effort: 'low', options: { sandbox: 'read-only', approval: 'never' }, turn: { prompt: PROMPT } };
async function turn(harness) {
  const session = harness.start(request, new AbortController().signal);
  const result = session.result.then((value) => ({ result: value }), (error) => ({ error: { code: error.code, message: error.message } }));
  const events = [];
  for await (const event of session.events) events.push(event);
  return { events, ...(await result) };
}
async function record(id, fn) {
  try { const details = await fn(); evidence.cases.push({ id, outcome: 'passed', ...details }); }
  catch (error) { evidence.cases.push({ id, outcome: 'failed', error: { name: error.name, message: error.message, stack: error.stack } }); }
}
await record('unknown-native-provenance-positive', async () => {
  const f = fixture();
  const preflight = await f.harness.preflight();
  assert.equal(preflight.state, 'ready');
  const probes = f.calls.filter((call) => call.stdin !== null);
  assert.equal(probes.length, 2);
  assert.ok(probes.some((call) => call.args.includes('--restricted')));
  assert.ok(probes.some((call) => !call.args.includes('--restricted')));
  const t = await turn(f.harness);
  assert.equal(t.error, undefined);
  assert.equal(t.result.finalText, 'synthetic completion');
  const policy = t.result.items.find((item) => item.id === 'claude-policy').detail;
  assert.deepEqual(policy.builtinPlugins, [PLUGIN]);
  assert.deepEqual(policy.builtinSkills, [SKILL]);
  assert.equal(policy.advertisedPluginCount, 1);
  assert.equal(policy.advertisedSkillCount, 1);
  return { preflight, ...t, calls: f.calls };
});
const policyFailures = [
  ['plugin-missing-path', (r) => { delete r[1].plugins[0].path; }, PLUGIN, 'built-in provenance'],
  ['plugin-user-path', (r) => { r[1].plugins[0].path = 'user'; }, PLUGIN, 'built-in provenance'],
  ['plugin-conflicting-source', (r) => { r[1].plugins[0].source = 'different-plugin@builtin'; }, PLUGIN, 'built-in provenance'],
  ['skill-missing-marker', (r) => { delete r[0].response.response.commands[0].builtin; }, SKILL, 'unverified customization'],
  ['skill-false-marker', (r) => { r[0].response.response.commands[0].builtin = false; }, SKILL, 'unverified customization'],
  ['skill-no-name-match', (r) => { r[0].response.response.commands[0].name = 'different-native-name'; }, SKILL, 'built-in provenance'],
  ['missing-initialize', (r) => { r.shift(); }, 'provenance', 'missing'],
  ['foreign-initialize', (r) => { r[0].response.request_id = 'foreign-request'; }, 'protocol', 'stream-json'],
  ['duplicate-initialize', (r) => { r.splice(1, 0, structuredClone(r[0])); }, 'protocol', 'stream-json'],
  ['unexpected-tool', (r) => { r[1].tools.push('Bash'); }, 'Bash', 'unexpected tool'],
  ['unexpected-mcp', (r) => { r[1].mcp_servers.push({ name: 'synthetic-mcp', status: 'connected' }); }, 'policy', 'differs'],
  ['unexpected-auth', (r) => { r[1].apiKeySource = 'api-key'; }, 'policy', 'differs'],
];
for (const [id, mutate, offender, cause] of policyFailures) await record(id, async () => {
  const f = fixture({ mutate });
  const preflight = await f.harness.preflight();
  assert.notEqual(preflight.state, 'ready');
  const preflightCalls = structuredClone(f.calls);
  assert.ok(preflightCalls.every((call) => call.stdin === null || JSON.parse(call.stdin.split('\n')[1]).shouldQuery === false));
  const t = await turn(f.harness);
  assert.ok(t.error);
  const combined = preflight.problems.join(' ') + ' ' + t.error.message;
  assert.ok(preflight.problems.join(' ').toLowerCase().includes(offender.toLowerCase()));
  assert.ok(t.error.message.toLowerCase().includes(offender.toLowerCase()));
  assert.ok(combined.toLowerCase().includes(cause.toLowerCase()));
  assert.ok(!t.events.some((event) => event.type === 'submitted'));
  return { preflight, ...t, calls: f.calls };
});
const proofFailures = [
  ['probe-nonzero-turns', (r) => { r.at(-1).num_turns = 1; }],
  ['probe-nonzero-api-duration', (r) => { r.at(-1).duration_api_ms = 1; }],
  ['probe-nonzero-cost', (r) => { r.at(-1).total_cost_usd = 0.001; }],
  ['probe-nonzero-input', (r) => { r.at(-1).usage.input_tokens = 1; }],
  ['probe-nonzero-output', (r) => { r.at(-1).usage.output_tokens = 1; }],
  ['probe-nonzero-cache', (r) => { r.at(-1).usage.cache_read_input_tokens = 1; }],
  ['probe-nonempty-model-usage', (r) => { r.at(-1).modelUsage = { 'claude-haiku-5-5': {} }; }],
  ['probe-missing-api-duration', (r) => { delete r.at(-1).duration_api_ms; }],
  ['probe-missing-terminal', (r) => { r.pop(); }],
  ['probe-session-mismatch', (r) => { r.at(-1).session_id = '61900000-0000-4000-8000-000000000002'; }],
  ['probe-assistant-content', (r) => { r.splice(2, 0, { type: 'assistant', message: { content: [{ type: 'text', text: 'unexpected provider content' }] } }); }],
];
for (const [id, mutate] of proofFailures) await record(id, async () => {
  const f = fixture({ mutate });
  const preflight = await f.harness.preflight();
  assert.notEqual(preflight.state, 'ready');
  return { preflight, calls: f.calls };
});
async function apiCase(mode) {
  const f = mode === 'positive' ? fixture() : mode === 'readiness-refusal' ? fixture({ mutate: (r) => { r[1].plugins[0].source = 'wrong@builtin'; } }) : fixture({ turnMutate: (r) => { r[1].plugins[0].source = 'wrong@builtin'; } });
  const dataDir = join(owned, mode);
  await mkdir(dataDir);
  const config = loadConfig({ GG_DATA_DIR: dataDir, GG_DB_URL: ':memory:', GG_PORT: '0', GG_MASTER_KEY: Buffer.alloc(32, 21).toString('base64'), GG_OLLAMA_ENABLED: 'false', GG_REQUIRE_API_KEY: 'false', GG_SWAGGER_UI: 'false', GG_WEB_DIST: '', GG_GOBLIN_DIST: '', GG_DEFAULTS: JSON.stringify({ byHarness: { claude: { model: 'claude-haiku-5-5', effort: 'low' } } }) });
  const container = await createContainer(config, { harnesses: { claude: f.harness }, startTimers: false });
  let app;
  const http = [];
  try {
    await container.start();
    app = await buildApp(container, { logger: false });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const address = app.server.address(); assert.ok(address && typeof address !== 'string'); assert.ok(![4747,4748].includes(address.port));
    const req = async (method, path, body) => {
      const response = await fetch(`http://127.0.0.1:${address.port}${path}`, { method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const json = await response.json(); http.push({ method, path, status: response.status, body: json }); return { status: response.status, body: json };
    };
    const readiness = await req('GET', '/harness/preflight');
    const system = await req('GET', '/system/preflight');
    const claude = readiness.body.items.find((item) => item.harness === 'claude');
    const systemClaude = system.body.checks.find((item) => item.id === 'harness.claude');
    assert.equal(claude.state, mode === 'readiness-refusal' ? 'cli-incompatible' : 'ready');
    assert.equal(systemClaude.state, claude.state);
    if (mode === 'readiness-refusal') { assert.ok(claude.problems.join(' ').includes(PLUGIN)); assert.ok(JSON.stringify(systemClaude).includes(PLUGIN)); assert.ok(f.calls.every((call) => !call.stdin?.includes(PROMPT))); return { http, calls: f.calls }; }
    const definition = { schemaVersion: CURRENT_DEFINITION_FORMAT, name: 'QA619 ' + mode, settings: { workingDirectory: { kind: 'fixed', path: owned } }, nodes: [ { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } }, { id: 'ask', kind: 'inference', label: 'Ask', config: { harness: 'claude', model: 'claude-haiku-5-5', effort: 'low', session: { policy: 'fresh' }, harnessOptions: { sandbox: 'read-only', approval: 'never' }, prompt: { template: PROMPT }, timeoutSeconds: 20 } }, { id: 'done', kind: 'exit', label: 'Done', config: {} } ], edges: [ { id: 'e1', from: { node: 'start', port: 'out' }, to: { node: 'ask' } }, { id: 'e2', from: { node: 'ask', port: 'out' }, to: { node: 'done' } } ] };
    const created = await req('POST', '/loops', { definition }); assert.equal(created.status, 201);
    const loop = created.body.loop.id;
    assert.equal((await req('POST', `/loops/${loop}/publish`)).status, 200);
    const started = await req('POST', `/loops/${loop}/runs`, {}); assert.equal(started.status, 202);
    const runId = started.body.run.id;
    await container.manager.waitForIdle();
    const run = (await req('GET', `/runs/${runId}`)).body;
    const thread = (await req('GET', `/runs/${runId}/thread`)).body;
    await req('GET', `/runs/${runId}/events?limit=1000`);
    if (mode === 'positive') {
      assert.equal(run.status, 'succeeded');
      const transcript = thread.artifacts.find((artifact) => artifact.kind === 'transcript'); assert.ok(transcript);
      const items = (await req('GET', `/runs/${runId}/artifacts/${transcript.id}`)).body;
      const policy = items.find((item) => item.id === 'claude-policy')?.detail;
      assert.deepEqual(policy?.builtinPlugins, [PLUGIN]); assert.deepEqual(policy?.builtinSkills, [SKILL]);
    } else {
      assert.equal(run.status, 'failed');
      assert.ok(run.failure.message.includes(PLUGIN));
      assert.ok(run.failure.message.includes('Prompt delivery is uncertain'));
      assert.ok(!run.failure.message.includes('..'));
    }
    return { http, calls: f.calls };
  } finally { if (app) await app.close(); await container.stop(); }
}
for (const mode of ['positive', 'readiness-refusal', 'turn-refusal-punctuation']) await record('api-' + mode, () => apiCase(mode));
evidence.outcome = evidence.cases.every((c) => c.outcome === 'passed') ? 'passed' : 'failed';
evidence.finishedAt = new Date().toISOString();
await writeFile(join(root, 'synthetic-evidence.json'), JSON.stringify(evidence, null, 2) + '\n');
console.log(JSON.stringify({ outcome: evidence.outcome, candidateCommit: commit, passed: evidence.cases.filter((c) => c.outcome === 'passed').length, failed: evidence.cases.filter((c) => c.outcome !== 'passed').map((c) => ({id:c.id,error:c.error.message})), evidence: join(root, 'synthetic-evidence.json') }));
if (evidence.outcome !== 'passed') process.exitCode = 1;

