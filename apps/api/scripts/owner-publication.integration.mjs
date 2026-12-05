// Disposable native-process checks; build the API first, then run with Node 22 --test.
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import * as io from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import process from 'node:process';
import { test } from 'node:test';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(import.meta.url);
const workerMode = process.argv[2] === 'worker';
const exists = (path) =>
  io.lstat(path).then(
    () => true,
    (error) => {
      if (error.code === 'ENOENT') return false;
      throw error;
    },
  );
const recordEvent = async (event) => {
  if (process.env.GG_OWNER_QA_EVENTS)
    await io.appendFile(process.env.GG_OWNER_QA_EVENTS, `${JSON.stringify(event)}\n`);
};

async function worker() {
  const [, , , directory, kind, mode, scenario] = process.argv;
  const path = join(
    directory,
    kind === 'directory' ? 'graphgoblin.lock' : 'store.db.graphgoblin.lock',
  );
  let lock;
  process.on('message', async (message) => {
    if (message !== 'release') return;
    try {
      const outcome = await lock.release();
      process.send({ phase: 'released', outcome }, () => process.exit(0));
    } catch (error) {
      process.send({ phase: 'release-failed', message: String(error) }, () => process.exit(1));
    }
  });
  const original = { open: fs.promises.open, unlink: fs.promises.unlink, link: fs.promises.link };
  if (mode.startsWith('fallback')) {
    // Only the capability error is simulated. MoveFileExW and its filesystem effects are real.
    fs.promises.link = async () => {
      throw Object.assign(new Error('simulated unsupported hard links'), { code: 'ENOTSUP' });
    };
  }
  if (mode === 'crash-write') {
    fs.promises.open = async (target, flags, permissions) => {
      const handle = await original.open(target, flags, permissions);
      if (flags !== 'wx') return handle;
      return new Proxy(handle, {
        get(real, key) {
          if (key === 'writeFile')
            return async () => {
              await real.writeFile('{"pid":');
              process.send({
                phase: 'partial',
                publicExists: await exists(path),
                staging: String(target),
              });
              await new Promise(() => {});
            };
          const value = Reflect.get(real, key, real);
          return typeof value === 'function' ? value.bind(real) : value;
        },
      });
    };
  }
  if (mode === 'crash-published') {
    fs.promises.unlink = async (target) => {
      if (String(target).startsWith(`${path}.reclaim`) && !String(target).includes('.tmp')) {
        process.send({ phase: 'published', owner: JSON.parse(await io.readFile(path, 'utf8')) });
        await new Promise(() => {});
      }
      return original.unlink(target);
    };
  }
  syncBuiltinESMExports();
  if (mode === 'fallback-probe') {
    const { publishOwnerRecord } = await import('../dist/owner-record-publication.js');
    const staging = `${path}.${randomUUID()}.tmp`;
    const record = JSON.stringify({ pid: process.pid, token: randomUUID() });
    await io.writeFile(staging, record, { flag: 'wx', mode: 0o600 });
    const before = await io.stat(staging, { bigint: true });
    const foreign = 'foreign owner bytes';
    if (scenario === 'existing') await io.writeFile(path, foreign, { flag: 'wx' });
    let method;
    try {
      method = await publishOwnerRecord(staging, path);
    } catch (error) {
      const code = [
        'EACCES',
        'EBUSY',
        'EEXIST',
        'EIO',
        'ENOENT',
        'ENOTSUP',
        'EPERM',
        'ETIMEDOUT',
        'EXDEV',
      ].includes(error?.code)
        ? error.code
        : 'UNKNOWN';
      if (scenario !== 'existing' || code !== 'EEXIST')
        throw Object.assign(new Error('Owner publication probe failed'), {
          stage: 'publication',
          code,
        });
      process.send(
        {
          phase: 'probe',
          code,
          bytes: await io.readFile(path, 'utf8'),
          stagingBytes: await io.readFile(staging, 'utf8'),
        },
        () => process.exit(0),
      );
      return;
    }
    const after = await io.stat(path, { bigint: true });
    process.send(
      {
        phase: 'probe',
        method,
        before: `${before.dev}:${before.ino}`,
        after: `${after.dev}:${after.ino}`,
        record,
        bytes: await io.readFile(path, 'utf8'),
        stagingExists: await exists(staging),
      },
      () => process.exit(0),
    );
    return;
  }
  const { acquireDataDirLock, acquireDatabaseLock, StoreOwnershipRefusedError } =
    await import('../dist/data-dir-lock.js');
  try {
    lock =
      kind === 'directory'
        ? await acquireDataDirLock(directory)
        : await acquireDatabaseLock(join(directory, 'store.db'));
    process.send({ phase: 'acquired', pid: process.pid, reclaimed: lock.reclaimed });
  } catch (error) {
    process.send(
      {
        phase: error instanceof StoreOwnershipRefusedError ? 'refused' : 'failed',
        message: String(error),
      },
      () => process.exit(error instanceof StoreOwnershipRefusedError ? 0 : 1),
    );
  }
}

function startWorker(directory, kind, mode, scenario = '') {
  const child = fork(script, ['worker', directory, kind, mode, scenario], {
    execArgv: [],
    silent: true,
    windowsHide: true,
  });
  let diagnostics = '';
  child.stdout.on('data', (chunk) => {
    diagnostics += chunk;
  });
  child.stderr.on('data', (chunk) => {
    diagnostics += chunk;
  });
  const messages = [];
  const pending = [];
  child.on('message', (message) => {
    messages.push(message);
    pending.shift()?.(message);
  });
  const exited = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', (code, signal) => resolve({ code, signal }));
  });
  return {
    child,
    exited,
    async message() {
      if (messages.length) return messages.shift();
      let timer;
      try {
        return await Promise.race([
          new Promise((resolve) => {
            pending.push((message) => {
              messages.shift();
              resolve(message);
            });
          }),
          new Promise((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Worker message deadline: ${diagnostics}`)),
              55_000,
            );
          }),
          exited.then(() => {
            throw new Error(`Worker exited before message: ${diagnostics}`);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
    async stop() {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    },
  };
}

async function withDirectory(run) {
  const directory = await io.mkdtemp(join(await io.realpath(tmpdir()), 'gg-owner-native-'));
  try {
    await run(directory);
  } finally {
    await io.rm(directory, { recursive: true, force: true });
  }
}

if (workerMode) await worker();
else {
  await test(
    'Windows fallback uses actual no-replace/no-copy MoveFileExW, preserving identity and destinations',
    { skip: process.platform !== 'win32', timeout: 120_000 },
    async () => {
      for (const scenario of ['absent', 'existing'])
        await withDirectory(async (directory) => {
          // Shell metacharacters stay literal because paths travel through environment values.
          const literal = join(directory, "store $; ' & literal");
          await io.mkdir(literal);
          const process = startWorker(literal, 'directory', 'fallback-probe', scenario);
          try {
            const result = await process.message();
            assert.equal(result.phase, 'probe');
            if (scenario === 'absent') {
              assert.equal(result.method, 'moved');
              assert.equal(result.before, result.after);
              assert.equal(result.bytes, result.record);
              assert.equal(result.stagingExists, false);
            } else {
              assert.equal(result.code, 'EEXIST');
              assert.equal(result.bytes, 'foreign owner bytes');
              assert.ok(JSON.parse(result.stagingBytes).token);
            }
            await recordEvent({
              scenario,
              hardLinkUnavailable: 'simulated ENOTSUP',
              nativeMove: 'actual Windows',
              result,
            });
            assert.equal((await process.exited).code, 0);
          } finally {
            await process.stop();
          }
        });
    },
  );

  await test(
    'five real processes contend for directory/database leases, including Windows no-link fallback',
    { timeout: 240_000 },
    async () => {
      const modes = process.platform === 'win32' ? ['normal', 'fallback'] : ['normal'];
      for (const mode of modes)
        for (const kind of ['directory', 'database'])
          for (let trial = 1; trial <= 3; trial++)
            await withDirectory(async (directory) => {
              const processes = Array.from({ length: 5 }, () => startWorker(directory, kind, mode));
              try {
                const results = await Promise.all(processes.map((process) => process.message()));
                assert.equal(
                  results.filter((result) => result.phase === 'acquired').length,
                  1,
                  JSON.stringify(results),
                );
                assert.equal(
                  results.filter((result) => result.phase === 'refused').length,
                  4,
                  JSON.stringify(results),
                );
                const winner = results.findIndex((result) => result.phase === 'acquired');
                const path = join(
                  directory,
                  kind === 'directory' ? 'graphgoblin.lock' : 'store.db.graphgoblin.lock',
                );
                assert.equal(JSON.parse(await io.readFile(path, 'utf8')).pid, results[winner].pid);
                processes[winner].child.send('release');
                assert.equal((await processes[winner].message()).outcome, 'removed');
                await Promise.all(processes.map((process) => process.exited));
                assert.deepEqual(await io.readdir(directory), []);
                await recordEvent({ scenario: 'contention', kind, mode, trial, results });
              } finally {
                await Promise.all(processes.map((process) => process.stop()));
              }
            });
    },
  );

  await test(
    'termination before and after publication self-heals the stale guard and only proven owner records',
    { timeout: 240_000 },
    async () => {
      for (const kind of ['directory', 'database'])
        for (const mode of ['crash-write', 'crash-published'])
          await withDirectory(async (directory) => {
            const doomed = startWorker(directory, kind, mode);
            const path = join(
              directory,
              kind === 'directory' ? 'graphgoblin.lock' : 'store.db.graphgoblin.lock',
            );
            let before;
            try {
              before = await doomed.message();
              assert.equal(before.phase, mode === 'crash-write' ? 'partial' : 'published');
              if (mode === 'crash-write') assert.equal(before.publicExists, false);
              else assert.equal(before.owner.pid, doomed.child.pid);
            } finally {
              await doomed.stop();
            }
            const survivor = startWorker(directory, kind, 'normal');
            try {
              const after = await survivor.message();
              assert.equal(after.phase, 'acquired', JSON.stringify(after));
              assert.deepEqual(after.reclaimed, { guard: true, file: mode === 'crash-published' });
              assert.equal(JSON.parse(await io.readFile(path, 'utf8')).pid, survivor.child.pid);
              if (mode === 'crash-write')
                assert.equal(await io.readFile(before.staging, 'utf8'), '{"pid":');
              survivor.child.send('release');
              assert.equal((await survivor.message()).outcome, 'removed');
              assert.equal((await survivor.exited).code, 0);
              assert.deepEqual(
                await io.readdir(directory),
                mode === 'crash-write' ? [basename(before.staging)] : [],
              );
              await recordEvent({ scenario: 'process-termination', kind, mode, before, after });
            } finally {
              await survivor.stop();
            }
          });
    },
  );
}
