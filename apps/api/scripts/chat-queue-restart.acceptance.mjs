// Run after build with pnpm test:chat-queue-restart. No real providers or owner store.
import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';
const { fetch, AbortSignal, AbortController } = globalThis;

async function eventually(read, predicate, label) {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const value = await read();
    if (predicate(value)) return value;
    assert.ok(Date.now() < deadline, label);
    await delay(25);
  }
}

test(
  'durable FIFO, lost pending acknowledgement, Stop hold and removal survive native API restarts',
  { timeout: 90_000 },
  async () => {
    const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'gg-707-queue-restart-')));
    const children = [];
    const clean = Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        [
          'SYSTEMROOT',
          'WINDIR',
          'COMSPEC',
          'PATH',
          'PATHEXT',
          'TEMP',
          'TMP',
          'USERPROFILE',
          'LOCALAPPDATA',
          'APPDATA',
        ].includes(key.toUpperCase()),
      ),
    );
    const env = {
      ...clean,
      GG_DATA_DIR: dataDir,
      GG_DB_URL: `file:${join(dataDir, 'queue.sqlite').replaceAll('\\', '/')}`,
      GG_HOST: '127.0.0.1',
      GG_PORT: '0',
      GG_REQUIRE_API_KEY: 'true',
      GG_MASTER_KEY: Buffer.alloc(32, 7).toString('base64'),
      GG_SWAGGER_UI: 'false',
      GG_WEB_DIST: '',
      GG_GOBLIN_DIST: '',
      GG_OLLAMA_ENABLED: 'false',
      GG_JEV_API_KEY: '',
      GG_LOG_LEVEL: 'silent',
      GG_DEFAULTS: JSON.stringify({ byHarness: { codex: { model: 'gpt-6-luna', effort: 'low' } } }),
    };
    async function boot(bootstrap = false) {
      const child = spawn(
        process.execPath,
        [fileURLToPath(new URL('./chat-queue-restart.fixture.mjs', import.meta.url))],
        {
          cwd: resolve(import.meta.dirname, '../../..'),
          env: { ...env, QUEUE_BOOTSTRAP: bootstrap ? '1' : '0' },
          windowsHide: true,
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        },
      );
      let output = '';
      const messages = [];
      child.stdout.on('data', (bytes) => {
        output = (output + bytes).slice(-8192);
      });
      child.stderr.on('data', (bytes) => {
        output = (output + bytes).slice(-8192);
      });
      child.on('message', (message) => messages.push(message));
      const closed = new Promise((done, reject) => {
        child.once('error', reject);
        child.once('close', done);
      });
      void closed.catch(() => undefined);
      const state = {
        child,
        closed,
        async message(type) {
          return eventually(
            () => {
              assert.equal(child.exitCode, null, output);
              return messages.find((message) => message.type === type);
            },
            Boolean,
            type,
          );
        },
        async kill() {
          if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          await closed;
        },
      };
      children.push(state);
      const ready = await state.message('ready');
      assert.match(ready.origin, /^http:\/\/127\.0\.0\.1:\d+$/);
      return { ...state, ...ready };
    }
    try {
      let server = await boot(true);
      const token = server.ownerToken;
      async function call(method, path, body, expected = 200) {
        const response = await fetch(server.origin + path, {
          method,
          signal: AbortSignal.timeout(10_000),
          headers: {
            authorization: `Bearer ${token}`,
            ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        assert.equal(response.status, expected, await response.clone().text());
        return response.json();
      }
      const cid = (await call('POST', '/chat/conversations', {}, 201)).id;
      const submit = (text, requestId = randomUUID()) =>
        call(
          'POST',
          `/chat/conversations/${cid}/turns`,
          { requestId, input: { kind: 'text', text } },
          202,
        );
      const first = await submit('first');
      assert.ok(first.runId);
      const secondKey = randomUUID();
      const controller = new AbortController();
      const lost = fetch(server.origin + `/chat/conversations/${cid}/turns`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-queue-drop-ack': '1',
        },
        body: JSON.stringify({ requestId: secondKey, input: { kind: 'text', text: 'second' } }),
      }).catch(() => undefined);
      const dropped = (await server.message('persisted-without-ack')).receipt;
      assert.equal(dropped.state, 'pending');
      assert.equal(dropped.runId, undefined);
      controller.abort();
      await lost;
      const middle = await submit('remove only me');
      const last = await submit('last');
      await call('POST', `/chat/turns/${first.id}/cancel`, {});
      await eventually(
        () => call('GET', `/chat/turns/${first.id}`),
        (turn) => turn.runStatus === 'cancelled',
        'first cancelled',
      );
      const held = await call('GET', `/chat/conversations/${cid}/queue`);
      assert.equal(held.hold.reason, 'stopped');
      assert.equal(
        (await call('DELETE', `/chat/conversations/${cid}/requests/${middle.requestId}`)).state,
        'removed',
      );
      await server.kill();
      server = await boot();
      assert.equal(
        (await call('GET', `/chat/conversations/${cid}/queue`)).hold.token,
        held.hold.token,
      );
      assert.deepEqual(
        (await call('GET', `/chat/conversations/${cid}/queue`)).items.map((row) => row.requestId),
        [secondKey, last.requestId],
      );
      assert.equal(
        (await call('GET', `/chat/conversations/${cid}/requests/${middle.requestId}`)).state,
        'removed',
      );
      await delay(400);
      assert.equal((await call('GET', `/chat/conversations/${cid}/turns`)).items.length, 1);
      await Promise.all([
        call('POST', `/chat/conversations/${cid}/queue/continue`, { holdToken: held.hold.token }),
        call('POST', `/chat/conversations/${cid}/queue/continue`, { holdToken: held.hold.token }),
      ]);
      const next = await call('GET', `/chat/conversations/${cid}/requests/${secondKey}`);
      assert.ok(next.runId);
      await call('POST', `/chat/turns/${first.id}/cancel`, {}); // Stale Stop cannot hold or cancel second.
      await eventually(
        () => call('GET', `/chat/conversations/${cid}/requests/${last.requestId}`),
        (receipt) => receipt.runStatus === 'succeeded',
        'last sent after success',
      );
      assert.equal((await call('GET', `/chat/conversations/${cid}/queue`)).hold, undefined);
      assert.equal((await submit('second', secondKey)).runId, next.runId);
      const before = (await call('GET', `/chat/conversations/${cid}/turns`)).items;
      assert.deepEqual(
        before.map((turn) => turn.turn),
        [1, 2, 3],
      );
      await server.kill();
      server = await boot();
      assert.deepEqual(
        (await call('GET', `/chat/conversations/${cid}/turns`)).items.map((turn) => turn.runId),
        before.map((turn) => turn.runId),
      );
      assert.equal((await call('GET', `/chat/conversations/${cid}/queue`)).items.length, 0);
      server.child.send({ type: 'stop' });
      await server.closed;
    } finally {
      await Promise.all(children.map((child) => child.kill()));
      // The one known test-created absolute root is the only recursive deletion target.
      assert.ok(
        dataDir.startsWith(await realpath(tmpdir())) && dataDir.includes('gg-707-queue-restart-'),
      );
      await rm(dataDir, { recursive: true, force: true });
    }
  },
);
