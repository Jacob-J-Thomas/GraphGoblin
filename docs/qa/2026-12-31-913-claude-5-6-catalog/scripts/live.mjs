// Real product turns for #913 QA: one trigger -> inference -> exit run per new Claude model
// through a disposable API instance and the installed Claude Code CLI with its Claude.ai login.
//
//   node docs/qa/2026-12-31-913-claude-5-6-catalog/scripts/live.mjs [--out <file.json>]
//
// Costs one subscription turn per model (two in total). The API runs as its own process on a free
// loopback port over a temporary data directory, with the owner's HOME (the CLI's login lives
// there), TMPDIR inside the temporary root, Ollama off and Codex pointed at a missing binary.
// Each step uses isolated tool access (no user settings, plugins, hooks or MCP servers), the
// read-only sandbox, a fixed temporary working directory and the catalog's suggested effort. The
// Claude binary is the installed CLI behind cli-recorder.mjs, which records the model the CLI
// itself reports. Afterwards the script removes the temporary root and only the
// ~/.claude/projects folders whose names carry this run's unique working-directory token, and
// compares ~/.claude/settings*.json before and after.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const { values: cli } = parseArgs({ options: { out: { type: 'string' } } });
const { CURRENT_DEFINITION_FORMAT } = await import(
  pathToFileURL(join(repo, 'packages/contracts/dist/index.js')).href
);
const MODELS = ['claude-opus-5-6', 'claude-sonnet-5-6'];
const home = homedir();
const account = userInfo().username;
const realClaude = join(home, '.local', 'bin', 'claude');
assert.ok(existsSync(realClaude), 'the installed Claude CLI was not found');
const version = execFileSync(realClaude, ['--version'], { encoding: 'utf8' }).trim();

const sha = (file) =>
  existsSync(file) ? createHash('sha256').update(readFileSync(file)).digest('hex') : null;
const guarded = ['settings.json', 'settings.local.json'].map((name) => join(home, '.claude', name));
const guardedBefore = guarded.map(sha);
const projects = join(home, '.claude', 'projects');
const listProjects = () => (existsSync(projects) ? readdirSync(projects) : []);
const projectsBefore = new Set(listProjects());

const root = mkdtempSync(join(tmpdir(), 'gg913-live-'));
const token = basename(root); // gg913-live-XXXXXX, unique to this run
const work = join(root, 'work');
const temp = join(root, 'tmp');
const factsFile = join(root, 'cli-facts.jsonl');
for (const dir of [work, temp]) mkdirSync(dir);
writeFileSync(factsFile, '');
const wrapper = join(root, 'claude');
writeFileSync(
  wrapper,
  `#!/bin/sh\nexec "${process.execPath}" "${join(here, 'cli-recorder.mjs')}" "${realClaude}" "${factsFile}" "$@"\n`,
);
chmodSync(wrapper, 0o755);
const redact = (text) =>
  String(text)
    .replaceAll(root, '<tmp>')
    .replaceAll(repo, '<repo>')
    .replaceAll(home, '<home>')
    .replaceAll(hostname(), '<host>')
    .replaceAll(account, '<user>');

const server = createServer();
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const { port } = server.address();
await new Promise((done) => server.close(done));
const api = spawn(process.execPath, [join(repo, 'apps/api/dist/main.js')], {
  cwd: root,
  env: {
    PATH: `${dirname(process.execPath)}:${join(home, '.local', 'bin')}:/usr/bin:/bin:/usr/sbin:/sbin`,
    HOME: home,
    TMPDIR: temp,
    USER: account,
    LOGNAME: account,
    LANG: 'en_US.UTF-8',
    GG_HOST: '127.0.0.1',
    GG_PORT: String(port),
    GG_DATA_DIR: join(root, 'data'),
    GG_LOG_LEVEL: 'warn',
    GG_SWAGGER_UI: 'false',
    GG_OLLAMA_ENABLED: 'false',
    GG_WEB_DIST: '',
    GG_CLAUDE_BINARY: wrapper,
    GG_CODEX_BINARY: join(root, 'codex-not-installed'),
  },
  stdio: ['ignore', 'ignore', 'pipe'],
});
let apiErrors = '';
api.stderr.on('data', (chunk) => (apiErrors += chunk));
const origin = `http://127.0.0.1:${port}`;
async function call(path, method = 'GET', body, expected = 200) {
  const response = await fetch(origin + path, {
    method,
    signal: AbortSignal.timeout(60000),
    ...(body
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
  const data = await response.json();
  assert.equal(response.status, expected, `${method} ${path}: ${JSON.stringify(data)}`);
  return data;
}

const runs = [];
let preflight;
try {
  for (let attempt = 0; ; attempt += 1) {
    try {
      if ((await fetch(origin + '/healthz')).ok) break;
    } catch {
      if (attempt > 150) throw new Error('API did not start');
    }
    await delay(200);
  }
  const claude = (await call('/harness/preflight')).items.find((item) => item.harness === 'claude');
  preflight = {
    state: claude.state,
    version: claude.version,
    authMethod: claude.authMethod,
    models: claude.models.filter((entry) => MODELS.includes(entry.model)),
  };
  assert.equal(claude.state, 'ready', JSON.stringify(claude.problems));
  const catalog = (await call('/model-catalog')).items;
  for (const model of MODELS) {
    const entry = catalog.find((item) => item.harness === 'claude' && item.model === model);
    assert.equal(entry?.enabled, true);
    const effort = entry.defaultEffort;
    const definition = {
      schemaVersion: CURRENT_DEFINITION_FORMAT,
      name: 'QA 913 live ' + model,
      settings: { workingDirectory: { kind: 'fixed', path: work } },
      nodes: [
        { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } },
        {
          id: 'ask',
          kind: 'inference',
          label: 'Ask',
          config: {
            harness: 'claude',
            model,
            effort,
            tools: { configured: 'isolated' },
            harnessOptions: { sandbox: 'read-only', approval: 'never' },
            prompt: { template: 'Reply with exactly the single word OK and nothing else.' },
            timeoutSeconds: 240,
          },
        },
        { id: 'done', kind: 'exit', label: 'Done', config: {} },
      ],
      edges: [
        { id: 'e1', from: { node: 'start', port: 'out' }, to: { node: 'ask' } },
        { id: 'e2', from: { node: 'ask', port: 'out' }, to: { node: 'done' } },
      ],
    };
    const created = await call('/loops', 'POST', { definition }, 201);
    assert.deepEqual(created.issues, []);
    await call(`/loops/${created.loop.id}/publish`, 'POST');
    const started = performance.now();
    const factsBefore = readFileSync(factsFile, 'utf8').split('\n').filter(Boolean).length;
    const { run } = await call(`/loops/${created.loop.id}/runs`, 'POST', {}, 202);
    let record;
    do {
      await delay(500);
      record = await call(`/runs/${run.id}`);
    } while (!['succeeded', 'failed', 'cancelled'].includes(record.status));
    const seconds = Math.round((performance.now() - started) / 100) / 10;
    const events = (await call(`/runs/${run.id}/events?limit=1000`)).items;
    const thread = await call(`/runs/${run.id}/thread`);
    const transcript = thread.artifacts.find((artifact) => artifact.kind === 'transcript');
    const items = transcript ? await call(`/runs/${run.id}/artifacts/${transcript.id}`) : [];
    const policy = items.find((item) => item.id === 'claude-policy')?.detail;
    const session = events.find((event) => event.type === 'harness.session');
    const usage = events.filter((event) => event.type === 'harness.usage');
    const reported = readFileSync(factsFile, 'utf8')
      .split('\n')
      .filter(Boolean)
      .slice(factsBefore)
      .map((line) => JSON.parse(line));
    runs.push({
      model,
      effort,
      status: record.status,
      failure: record.failure
        ? { code: record.failure.code, details: record.failure.details }
        : null,
      seconds,
      answer: thread.messages.filter((message) => message.role === 'assistant').at(-1)?.content,
      gateway: {
        session: session && {
          harness: session.harness,
          mode: session.mode,
          model: session.model,
          effort: session.effort,
        },
        policy: policy && {
          requestedModel: policy.requestedModel,
          requestedEffort: policy.requestedEffort,
          effectiveEffort: policy.effectiveEffort,
          authMethod: policy.authMethod,
          sandbox: policy.sandbox,
          configuredTools: policy.configuredTools,
          tools: policy.tools,
        },
        usage: usage.map((event) => ({
          harness: event.harness,
          model: event.model,
          usage: event.usage,
        })),
      },
      cliReported: reported,
    });
    console.log(JSON.stringify(runs.at(-1)));
  }
} finally {
  api.kill('SIGTERM');
  if (api.exitCode === null) await once(api, 'exit');
}

// Cleanup: only this run's transcript folders (their names carry the unique token) and the root.
const created = listProjects().filter((name) => !projectsBefore.has(name));
const ours = created.filter((name) => name.includes(token));
console.log('New ~/.claude/projects folders:', created.map(redact));
for (const name of ours) rmSync(join(projects, name), { recursive: true, force: true });
rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
const guardedAfter = guarded.map(sha);

const evidence = {
  packet: 'Claude Opus 5.6 and Sonnet 5.6 live turns (#913)',
  candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  cli: version,
  submissions: runs.length,
  preflight,
  runs,
  cleanup: {
    newProjectFolders: created.length,
    removedProjectFolders: ours.length,
    otherNewProjectFolders: created.length - ours.length,
    temporaryRootRemoved: !existsSync(root),
  },
  ownerSettingsUnchanged: guarded.map((file, index) => ({
    file: redact(file),
    present: guardedBefore[index] !== null,
    unchanged: guardedBefore[index] === guardedAfter[index],
  })),
  apiErrorLines: apiErrors.trim() ? redact(apiErrors).trim().split('\n').length : 0,
};
const text = redact(JSON.stringify(evidence, null, 2))
  // Encoded transcript folder names repeat the temporary path with separators replaced.
  .replaceAll(token, '<token>');
if (cli.out) writeFileSync(cli.out, text + '\n');
console.log(text);
process.exit(
  runs.length === MODELS.length && runs.every((run) => run.status === 'succeeded') ? 0 : 1,
);
