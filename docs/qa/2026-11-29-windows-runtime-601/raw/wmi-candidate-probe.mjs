import assert from 'node:assert/strict';
import cp from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';

const [repo, output] = process.argv.slice(2);
const events = [];
const original = cp.execFile;
let target;
let schedule;
cp.execFile = function (file, args, options, callback) {
  const queriedTarget = target && args?.some((arg) => arg.includes?.(`ProcessId = ${target.pid}'`));
  if (queriedTarget && schedule === 'timeout') {
    events.push({ event: 'native-query-timeout-control', pid: target.pid, timeoutMs: 1 });
    return original.call(cp, file, args, { ...options, timeout: 1 }, callback);
  }
  if (queriedTarget && schedule === 'exit') {
    schedule = undefined;
    const child = target;
    events.push({ event: 'query-intercepted', pid: child.pid, alive: (() => { try { process.kill(child.pid, 0); return true; } catch { return false; } })() });
    // Deliberately controlled scheduling: the holder exits after the public lock API's
    // initial live check and before the native CIM query. Only our own child is stopped.
    child.once('exit', () => {
      events.push({ event: 'owned-holder-exited', pid: child.pid });
      original.call(cp, file, args, options, (error, stdout, stderr) => {
        events.push({ event: 'native-query-completed', error: error?.code, stdout: stdout.trim() });
        callback(error, stdout, stderr);
      });
    });
    child.stdin.end();
    return child;
  }
  return original.call(cp, file, args, options, callback);
};
cp.execFile[promisify.custom] = (file, args, options) => new Promise((resolve, reject) => {
  cp.execFile(file, args, options, (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }));
});
syncBuiltinESMExports();
const { dataDirLockState, acquireDataDirLock } = await import(pathToFileURL(join(repo, 'apps/api/dist/data-dir-lock.js')));
const { windowsProcessIdentity } = await import(pathToFileURL(join(repo, 'apps/api/dist/windows-process-identity.js')));
const results = [];
for (const mode of ['live', 'main-exit', 'guard-exit', 'database-exit', 'main-timeout', 'guard-timeout']) {
  const dir = join(output, mode);
  await mkdir(dir, { recursive: true });
  const child = cp.spawn(process.execPath, ['-e', "console.log('ready'); process.stdin.resume(); process.stdin.on('end',()=>process.exit(0));"], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    await once(child.stdout, 'data');
    const identity = await windowsProcessIdentity(child.pid);
    assert(identity.identity, JSON.stringify(identity));
    const token = randomUUID();
    const filename = mode === 'database-exit' ? 'external.db.graphgoblin.lock' : 'graphgoblin.lock';
    const guarded = mode.startsWith('guard-');
    const guard = join(dir, `${filename}.reclaim`);
    if (guarded) await mkdir(guard);
    const path = guarded ? join(guard, `${token}.json`) : join(dir, filename);
    const bytes = JSON.stringify({ pid: child.pid, windowsCreationTime: identity.identity, ...(guarded ? { token } : {}) });
    await writeFile(path, bytes);
    target = child;
    schedule = mode.endsWith('exit') ? 'exit' : mode.endsWith('timeout') ? 'timeout' : undefined;
    const state = await dataDirLockState(dir, filename);
    const after = (() => { try { process.kill(child.pid, 0); return 'alive'; } catch (error) { return error.code; } })();
    const result = { mode, state, holderAfter: after, recordUnchanged: await readFile(path, 'utf8') === bytes };
    try {
      const lock = await acquireDataDirLock(dir, filename);
      result.acquired = true;
      result.reclaimed = lock.reclaimed;
      await lock.release();
    } catch (error) {
      result.acquired = false;
      result.refusal = error.message;
      result.recordUnchangedAfterRefusal = await readFile(path, 'utf8') === bytes;
    }
    results.push(result);
  } finally {
    target = undefined;
    if (child.exitCode === null) { child.stdin.end(); await once(child, 'exit'); }
  }
}
const report = { node: process.version, platform: process.platform, controlledSchedule: true, events, results };
await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
