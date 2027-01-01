// Reproduction of finding QA-1 (#913 QA): on macOS a Claude turn that fails from its stream (quota
// here) is intermittently reported as HARNESS_TERMINATION_UNCONFIRMED when the CLI exits right
// after its failure record, so the step neither keeps the real reason nor moves to its fallback.
//
//   node docs/qa/2026-12-31-913-claude-5-6-catalog/scripts/termination-race.mjs [--runs 20] [--out f]
//
// Part 1 asks the kernel directly: a detached child exits while the event loop is blocked, so it
// is an unreaped zombie, and kill(-pgid) is tried. Part 2 drives the built API, as verify.mjs does,
// over a disposable store with the controlled fixture CLI set to fail every turn with a quota
// record, once exiting at once (lingerMs 0) and once lingering 500 ms (the control).
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../../..');
const { values: cli } = parseArgs({
  options: { runs: { type: 'string', default: '20' }, out: { type: 'string' } },
});
const runs = Number(cli.runs);
const { CURRENT_DEFINITION_FORMAT } = await import(
  pathToFileURL(join(repo, 'packages/contracts/dist/index.js')).href
);
const count = (list) =>
  list.reduce((counts, key) => ({ ...counts, [key]: (counts[key] ?? 0) + 1 }), {});

// Part 1: kill(-pgid) for a group whose only member has exited but is not yet reaped.
const kernel = [];
for (let index = 0; index < 10; index += 1) {
  const child = spawn('/bin/sh', ['-c', 'exit 1'], { detached: true, stdio: 'ignore' });
  const until = Date.now() + 150;
  while (Date.now() < until); // block the loop so libuv cannot reap the exited child
  const probe = (signal) => {
    try {
      process.kill(-child.pid, signal);
      return 'ok';
    } catch (error) {
      return error.code;
    }
  };
  const zombie = `signal 0: ${probe(0)}, SIGKILL: ${probe('SIGKILL')}`;
  if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
  await delay(20);
  kernel.push(`unreaped zombie group: ${zombie}; after reap: ${probe(0)}`);
}

// Part 2: repeated quota failures through the API.
const root = mkdtempSync(join(tmpdir(), 'gg913-race-'));
const state = join(root, 'fixture');
for (const dir of [state, join(root, 'home'), join(root, 'tmp')]) mkdirSync(dir);
writeFileSync(join(state, 'calls.jsonl'), '');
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
    GG_WEB_DIST: '',
    GG_CLAUDE_BINARY: binary,
    GG_CODEX_BINARY: join(root, 'codex-not-installed'),
  },
  stdio: 'ignore',
});
const origin = `http://127.0.0.1:${port}`;
const call = async (path, method = 'GET', body) => {
  const response = await fetch(origin + path, {
    method,
    ...(body
      ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
  return response.json();
};
const matrix = [];
try {
  for (let attempt = 0; ; attempt += 1) {
    try {
      if ((await fetch(origin + '/healthz')).ok) break;
    } catch {
      if (attempt > 150) throw new Error('API did not start');
    }
    await delay(200);
  }
  const loops = {};
  for (const model of ['claude-opus-5-5', 'claude-opus-5-6', 'claude-sonnet-5-6']) {
    const { loop } = await call('/loops', 'POST', {
      definition: {
        schemaVersion: CURRENT_DEFINITION_FORMAT,
        name: 'QA 913 race ' + model,
        nodes: [
          { id: 'start', kind: 'trigger', label: 'Start', config: { type: 'manual' } },
          {
            id: 'ask',
            kind: 'inference',
            label: 'Ask',
            config: {
              harness: 'claude',
              model,
              effort: 'high',
              tools: { configured: 'isolated' },
              harnessOptions: { sandbox: 'read-only', approval: 'never' },
              prompt: { template: 'Reply OK.' },
              ...(model === 'claude-opus-5-5'
                ? {}
                : { fallback: [{ harness: 'claude', model: 'claude-haiku-5-5', effort: 'low' }] }),
            },
          },
          { id: 'done', kind: 'exit', label: 'Done', config: {} },
        ],
        edges: [
          { id: 'e1', from: { node: 'start', port: 'out' }, to: { node: 'ask' } },
          { id: 'e2', from: { node: 'ask', port: 'out' }, to: { node: 'done' } },
        ],
      },
    });
    await call(`/loops/${loop.id}/publish`, 'POST');
    loops[model] = loop.id;
  }
  for (const lingerMs of [0, 500])
    for (const [model, id] of Object.entries(loops)) {
      writeFileSync(join(state, 'behavior.json'), JSON.stringify({ quota: [model], lingerMs }));
      const outcomes = [];
      for (let index = 0; index < runs; index += 1) {
        const { run } = await call(`/loops/${id}/runs`, 'POST', {});
        let record;
        do {
          await delay(50);
          record = await call(`/runs/${run.id}`);
        } while (!['succeeded', 'failed', 'cancelled'].includes(record.status));
        const fallback = record.failure?.details?.fallback;
        outcomes.push(
          record.status === 'succeeded'
            ? 'succeeded after fallback to claude-haiku-5-5'
            : `failed ${record.failure?.code}` +
                (fallback ? ` (attempts: ${fallback.map((entry) => entry.code).join(', ')})` : ''),
        );
      }
      matrix.push({
        model,
        fallback: model === 'claude-opus-5-5' ? null : 'claude-haiku-5-5 low',
        lingerMs,
        runs,
        outcomes: count(outcomes),
      });
      console.log(model, `lingerMs=${lingerMs}`, JSON.stringify(count(outcomes)));
    }
} finally {
  api.kill('SIGTERM');
  if (api.exitCode === null) await once(api, 'exit');
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
const evidence = {
  finding: 'QA-1',
  candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  kernel: count(kernel),
  api: matrix,
};
console.log(JSON.stringify(evidence.kernel));
const text = JSON.stringify(evidence, null, 2)
  .replaceAll(root, '<tmp>')
  .replaceAll(homedir(), '<home>')
  .replaceAll(hostname(), '<host>')
  .replaceAll(account, '<user>');
if (cli.out) writeFileSync(cli.out, text + '\n');
