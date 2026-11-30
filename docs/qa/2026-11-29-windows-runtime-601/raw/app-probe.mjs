import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const [repo, output] = process.argv.slice(2);
await mkdir(output, { recursive: true });
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GG_') && !['NODE_OPTIONS', 'VITEST', 'VITEST_WORKER_ID'].includes(key)));
const reports = [];
for (const round of [1, 2]) {
  const child = spawn(process.execPath, ['--expose-gc', fileURLToPath(new URL('./app-child.mjs', import.meta.url)), repo], {
    cwd: repo, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: { ...env, GG_DATA_DIR: join(output, 'data'), GG_HOST: '127.0.0.1', GG_PORT: '0', GG_OLLAMA_ENABLED: 'false', GG_SWAGGER_UI: 'false', GG_MASTER_KEY: Buffer.alloc(32, 6).toString('base64'), GG_CODEX_BINARY: join(output, 'forbidden-provider'), GG_CLAUDE_BINARY: join(output, 'forbidden-provider'), GG_WEB_DIST: '', GG_GOBLIN_DIST: '' },
  });
  child.stdout.pipe(createWriteStream(join(output, `round-${round}.stdout.log`)));
  child.stderr.pipe(createWriteStream(join(output, `round-${round}.stderr.log`)));
  const exited = once(child, 'exit');
  const watchdog = setTimeout(() => child.kill(), 90_000);
  const record = { round, pid: child.pid, requests: 0, completed: false };
  try {
    const [ready] = await Promise.race([once(child, 'message'), exited.then(([code]) => { throw new Error(`API exited before ready: ${code}`); })]);
    assert.equal(ready.event, 'listening');
    assert.notEqual(ready.port, 4747);
    assert.notEqual(ready.port, 4748);
    record.port = ready.port;
    const base = `http://127.0.0.1:${ready.port}`;
    const call = async (path, method = 'GET', body, expected = 200) => {
      const response = await fetch(base + path, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
      record.requests++;
      const text = await response.text();
      const data = text ? JSON.parse(text) : undefined;
      assert.equal(response.status, expected, JSON.stringify(data));
      return data;
    };
    for (let i = 0; i < 30; i++) {
      const key = await call('/api-keys', 'POST', { label: `diagnosis-${round}-${i}`, scopes: ['runs:read'] }, 201);
      await call('/api-keys');
      await call(`/api-keys/${key.id ?? key.key?.id}`, 'DELETE', undefined, 204);
      await call('/classifier-models/diagnosis', 'PUT', { displayName: 'Diagnosis', provider: 'http', providerModel: 'diagnosis', primitives: ['choice'], endpoint: 'http://127.0.0.1:1' });
      await call('/classifier-models');
      await call('/classifier-models/diagnosis', 'DELETE', undefined, 204);
      await call('/system/storage');
    }
    record.completed = true;
  } catch (error) { record.error = String(error.stack ?? error); }
  finally {
    if (child.exitCode === null) child.send('stop');
    const [code, signal] = await exited;
    clearTimeout(watchdog);
    record.exitCode = code;
    record.signal = signal;
    reports.push(record);
  }
  if (!record.completed) break;
}
await writeFile(join(output, 'result.json'), JSON.stringify({ node: process.version, reports, boundary: 'Two plain-process built API lifecycles; no provider inference; bounded workload only; non-reproduction cannot prove worker-only failure.' }, null, 2) + '\n');
console.log(JSON.stringify(reports, null, 2));
