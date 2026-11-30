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
  if (target && schedule === 'exit' && args?.some((arg) => arg.includes?.(`ProcessId = ${target.pid}'`))) {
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
const { dataDirLockState } = await import(pathToFileURL(join(repo, 'apps/api/dist/data-dir-lock.js')));
const { windowsProcessIdentity } = await import(pathToFileURL(join(repo, 'apps/api/dist/windows-process-identity.js')));
const results = [];
for (const mode of ['live', 'main-exit', 'guard-exit']) {
  const dir = join(output, mode);
  await mkdir(dir, { recursive: true });
  const child = cp.spawn(process.execPath, ['-e', "console.log('ready'); process.stdin.resume(); process.stdin.on('end',()=>process.exit(0));"], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    await once(child.stdout, 'data');
    const identity = await windowsProcessIdentity(child.pid);
    assert(identity.identity, JSON.stringify(identity));
    const token = randomUUID();
    const guard = join(dir, 'graphgoblin.lock.reclaim');
    if (mode === 'guard-exit') await mkdir(guard);
    const path = mode === 'guard-exit' ? join(guard, `${token}.json`) : join(dir, 'graphgoblin.lock');
    const bytes = JSON.stringify({ pid: child.pid, windowsCreationTime: identity.identity, ...(mode === 'guard-exit' ? { token } : {}) });
    await writeFile(path, bytes);
    target = child;
    schedule = mode === 'live' ? undefined : 'exit';
    const state = await dataDirLockState(dir);
    const after = (() => { try { process.kill(child.pid, 0); return 'alive'; } catch (error) { return error.code; } })();
    results.push({ mode, state, holderAfter: after, recordUnchanged: await readFile(path, 'utf8') === bytes });
  } finally {
    target = undefined;
    if (child.exitCode === null) { child.stdin.end(); await once(child, 'exit'); }
  }
}
const report = { node: process.version, platform: process.platform, controlledSchedule: true, events, results };
await writeFile(join(output, 'result.json'), JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify(report, null, 2));
