// Narrow bridge to the sealed existing Windows Job backend. Preparation only.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, openSync } from 'node:fs';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const here = dirname(fileURLToPath(import.meta.url));
async function bound(promise, ms, fallback) {
  let timer;
  try { return await Promise.race([promise, new Promise((done) => { timer = setTimeout(() => done(fallback), ms); })]); }
  finally { clearTimeout(timer); }
}

export async function startOwned({ destination, executable, args, cwd, repo, evidence, env, budget = 40_000 }) {
  destination = resolve(destination);
  await mkdir(dirname(destination), { recursive: true });
  const request = { purpose: 'qa607-child', destination, executable, arguments: args, cwd, repo, evidence, node: process.execPath, budget_ms: budget, cancel_file: destination + '.cancel' };
  const requestFile = destination + '.request.json';
  await writeFile(requestFile, JSON.stringify(request, null, 2) + '\n', { flag: 'wx' });
  const controllerOut = openSync(destination + '.adapter.stdout.txt', 'wx');
  const controllerErr = openSync(destination + '.adapter.stderr.txt', 'wx');
  let child;
  const admitted = performance.now();
  try { child = spawn(process.env.QA607_PYTHON ?? 'python', [join(here, 'owned607.py'), '--request', requestFile], { cwd, env, windowsHide: true, stdio: ['ignore', controllerOut, controllerErr] }); }
  finally { closeSync(controllerOut); closeSync(controllerErr); }
  // exit is a process event; close could wait forever for a leaked inherited pipe.
  const exited = new Promise((done) => { child.once('error', (error) => done({ spawnError: String(error) })); child.once('exit', (code, signal) => done({ code, signal })); });
  let finished;
  const finish = async () => {
    if (finished) return finished;
    finished = (async () => {
      let result = await bound(exited, Math.max(0, budget + 12_000 - (performance.now() - admitted)), { adapterDeadline: true });
      if (result.adapterDeadline) {
        await writeFile(request.cancel_file, 'QA607 finite adapter deadline\n', { flag: 'wx' }).catch((error) => { if (error.code !== 'EEXIST') throw error; });
        result = await bound(exited, 7_000, { postCancelIncomplete: true });
        if (result.postCancelIncomplete) {
          // Exact controller process handle only; its Job handle is kill-on-close.
          // This is an INCOMPLETE result. The outer owned coordinator must collect
          // all descendants; this fallback never becomes normal closure evidence.
          child.kill();
          await bound(exited, 2_000, { incomplete: true });
          child.unref();
          throw new Error('QA607 adapter post-cancel closure incomplete; outer Job cleanup required.');
        }
        throw new Error('QA607 adapter exceeded its complete deadline; retain live files.');
      }
      assert.ok(!result.spawnError, result.spawnError);
      const receipt = JSON.parse(await readFile(join(destination, 'result.json'), 'utf8'));
      assert.equal(result.code, 0, 'Owned adapter did not complete normally.');
      assert.equal(receipt.normal_completion, true, 'Actual child/descendant closure was not observed.');
      assert.equal(receipt.closure_observed, true);
      const sizes = await Promise.all(['stdout.txt', 'stderr.txt'].map((name) => stat(join(destination, name))));
      assert.ok(sizes.reduce((sum, item) => sum + item.size, 0) <= 8 * 1024 * 1024, 'Output exceeded the bounded evidence reader.');
      const stdout = await readFile(join(destination, 'stdout.txt'), 'utf8');
      const stderr = await readFile(join(destination, 'stderr.txt'), 'utf8');
      assert.ok(Buffer.byteLength(stdout) + Buffer.byteLength(stderr) <= 8 * 1024 * 1024, 'Output exceeded the bounded evidence reader.');
      return { code: receipt.code, stdout, stderr, timedOut: false, overflow: false, pid: receipt.identity.pid, closure: receipt };
    })();
    return finished;
  };
  return { child, finish, cancel: async () => writeFile(request.cancel_file, 'QA607 requested cancellation\n', { flag: 'wx' }).catch((error) => { if (error.code !== 'EEXIST') throw error; }), destination };
}
