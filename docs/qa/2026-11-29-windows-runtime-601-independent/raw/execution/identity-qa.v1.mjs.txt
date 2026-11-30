import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, writeFile, readFile, readdir, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = process.env.QA_REPO;
const out = process.env.QA_OUT;
assert.ok(repo && out);
const temp = join(out, 'temp', 'identity');
await mkdir(temp, { recursive: true });
const realExec = childProcess.execFile;
const realKill = process.kill.bind(process);
const children = new Set();
const events = [];
let active;
const log = (type, data = {}) => events.push({ at: new Date().toISOString(), ms: performance.now(), type, ...data });
const targetFromArgs = (args) => /ProcessId = (\d+)/.exec(args.join(' '))?.[1];
const wrappedExec = (file, args, options, callback) => {
  const target = Number(targetFromArgs(args));
  if (!active || target !== active.pid) return realExec(file, args, options, callback);
  const current = active;
  log('identity-boundary', { pid: target, mode: current.mode, file, options });
  const dummy = new EventEmitter();
  dummy.kill = () => false;
  queueMicrotask(async () => {
    try {
      if (current.mode === 'native-exit') {
        assert.ok(current.liveness.some((v) => v.state === 'alive'));
        realKill(target, 0);
        log('native-holder-alive-at-identity-boundary', { pid: target });
        const ended = once(current.child, 'exit');
        current.child.send('exit');
        await ended;
        log('native-holder-exited-before-query', { pid: target, exitCode: current.child.exitCode });
        current.mode = 'native';
      }
      if (current.mode === 'native') {
        const p = realExec(file, args, options, (error, stdout, stderr) => {
          log('native-query-result', { pid: target, error: error?.message, code: error?.code, stdout, stderr });
          callback(error, stdout, stderr);
        });
        children.add(p);
        p.once('exit', () => children.delete(p));
      } else if (current.mode === 'error') {
        callback(Object.assign(new Error('QA scoped denied identity query'), { code: 'EACCES' }), '', '');
      } else if (current.mode === 'timeout') {
        callback(Object.assign(new Error('QA scoped identity timeout'), { killed: true }), '', '');
      } else if (current.mode === 'matching') callback(null, current.identity, '');
      else if (current.mode === 'different') callback(null, current.identity.slice(0, -1) + (current.identity.endsWith('1') ? '2' : '1'), '');
      else if (current.mode === 'malformed') callback(null, 'not-an-os-identity', '');
      else callback(null, '', '');
    } catch (error) { callback(error, '', ''); }
  });
  return dummy;
};
wrappedExec[promisify.custom] = (...args) => new Promise((resolve, reject) => {
  wrappedExec(...args, (error, stdout, stderr) => error ? reject(error) : resolve({ stdout, stderr }));
});
childProcess.execFile = wrappedExec;
process.kill = (pid, signal) => {
  if (!active || pid !== active.pid || signal !== 0) return realKill(pid, signal);
  if (active.livenessError) {
    log('liveness-scoped-error', { pid, code: active.livenessError });
    active.liveness.push({ state: 'unknown', code: active.livenessError });
    throw Object.assign(new Error('QA scoped liveness denial'), { code: active.livenessError });
  }
  try {
    const result = realKill(pid, signal);
    active.liveness.push({ state: 'alive' }); log('liveness-native-alive', { pid }); return result;
  } catch (error) {
    active.liveness.push({ state: error.code === 'ESRCH' ? 'dead' : 'unknown', code: error.code });
    log('liveness-native-error', { pid, code: error.code }); throw error;
  }
};
syncBuiltinESMExports();
const identityApi = await import(pathToFileURL(join(repo, 'apps/api/dist/windows-process-identity.js')));
const locks = await import(pathToFileURL(join(repo, 'apps/api/dist/data-dir-lock.js')));

async function holder() {
  const child = childProcess.spawn(process.execPath, ['-e', "process.on('message',m=>{if(m==='exit')process.exit(0)});process.send({ready:true,pid:process.pid});setInterval(()=>{},1000)"], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  children.add(child); child.once('exit', () => children.delete(child));
  const [message] = await once(child, 'message'); assert.equal(message.ready, true);
  const result = await identityApi.windowsProcessIdentity(child.pid);
  assert.match(result.identity ?? '', /^[1-9][0-9]{16,18}$/);
  log('holder-created', { pid: child.pid, identity: result.identity });
  return { child, pid: child.pid, identity: result.identity, mode: 'native', liveness: [] };
}
async function stop(h) {
  if (h.child.exitCode !== null) return;
  const ended = once(h.child, 'exit'); h.child.send('exit'); await ended;
  log('holder-clean-exit', { pid: h.pid });
}
async function exists(path) { return lstat(path).then(() => true, e => e.code === 'ENOENT' ? false : Promise.reject(e)); }
async function fixture(kind, h, recordChange, invalidGuard) {
  const dir = await mkdtemp(join(temp, 'case-'));
  const db = join(dir, 'private.db');
  const main = kind.startsWith('database') ? `${db}.graphgoblin.lock` : join(dir, 'graphgoblin.lock');
  const guard = `${main}.reclaim`;
  const token = randomUUID();
  const record = JSON.stringify(recordChange ? recordChange({pid:h.pid, token, windowsCreationTime:h.identity}) : {pid:h.pid, token, windowsCreationTime:h.identity});
  const isGuard = kind.endsWith('guard');
  const path = isGuard ? join(guard, `${token}.json`) : main;
  if (isGuard) await mkdir(guard);
  await writeFile(path, record);
  if (invalidGuard) await writeFile(join(guard, 'unexpected.txt'), 'extra');
  const sentinel = join(dir, 'unrelated'); await writeFile(sentinel, 'preserve-me');
  return { dir, db, main, guard, path, record, isGuard, sentinel,
    state: () => kind.startsWith('database') ? locks.databaseLockState(db) : locks.dataDirLockState(dir),
    acquire: () => kind.startsWith('database') ? locks.acquireDatabaseLock(db) : locks.acquireDataDirLock(dir) };
}
const cases = [];
async function run(name, fn) {
  const start = events.length; const began = performance.now();
  let watchdog;
  try {
    const result = await Promise.race([fn(), new Promise((_, reject) => { watchdog = setTimeout(() => reject(new Error('QA safety watchdog expired; no acceptance claim')), 120_000); })]);
    cases.push({ name, outcome: 'PASS', elapsedMs: performance.now()-began, result, events: events.slice(start) });
  } catch (error) {
    cases.push({ name, outcome: 'FAIL', elapsedMs: performance.now()-began, error: {name:error.name,message:error.message,stack:error.stack}, events:events.slice(start) });
  } finally { clearTimeout(watchdog); active = undefined; }
  await writeFile(join(out,'identity-results.json'),JSON.stringify({candidate:process.env.QA_HEAD,cases},null,2)+'\n');
  console.log(JSON.stringify({case:name,outcome:cases.at(-1).outcome,elapsedMs:cases.at(-1).elapsedMs,error:cases.at(-1).error?.message}));
}
async function ownership(name, kind, mode, expectation, options={}) {
  await run(name, async () => {
    const h = await holder(); let lease;
    try {
      const f = await fixture(kind,h,options.recordChange,options.invalidGuard);
      if (mode === 'already-dead') await stop(h);
      active = {...h, mode:mode==='already-dead'?'native':mode, liveness:[], livenessError:options.livenessError};
      const before = await readFile(f.path,'utf8');
      const observed = await f.state();
      assert.equal(await readFile(f.path,'utf8'),before,'read-only state mutated owner record');
      assert.equal(observed.state,expectation==='stale'?'free':'held');
      if (expectation==='live') assert.match(observed.detail,/another GraphGoblin process/);
      if (expectation==='unknown') assert.match(observed.detail,/could not be verified/);
      if (expectation==='stale') {
        lease=await f.acquire(); assert.equal(lease.reclaimed[f.isGuard?'guard':'file'],true);
        assert.equal(await lease.release(),'removed');
        assert.equal(await lease.release(),'removed');
        assert.equal(await exists(f.main),false);
        assert.equal(await exists(f.guard),false);
      } else {
        await assert.rejects(f.acquire(),e=>e.name==='StoreOwnershipRefusedError');
        assert.equal(await readFile(f.path,'utf8'),before,'refusal mutated owner record');
      }
      assert.equal(await readFile(f.sentinel,'utf8'),'preserve-me');
      if(mode==='native-exit') {
        const trace=events.filter(e=>e.pid===h.pid);
        assert.ok(trace.some(e=>e.type==='native-holder-exited-before-query'));
        assert.ok(active.liveness.some(e=>e.state==='dead'));
      }
      return {observed,reclaimed:lease?.reclaimed,ownerBytesPreservedOnObservation:true,sentinelPreserved:true,liveness:active.liveness};
    } finally { active=undefined; await stop(h); }
  });
}
await mkdir(out,{recursive:true});
for(const kind of ['main','guard']) for(let trial=1;trial<=3;trial++) await ownership(`native-exit-${kind}-${trial}`,kind,'native-exit','stale');
for(const kind of ['main','guard','database-main','database-guard']) await ownership(`native-live-${kind}`,kind,'native','live');
for(const kind of ['main','guard']) await ownership(`already-dead-${kind}`,kind,'already-dead','stale');
for(const kind of ['main','guard']) for(const mode of ['empty','malformed','error','timeout']) await ownership(`live-${mode}-${kind}`,kind,mode,'unknown');
for(const code of ['EPERM','EQA_UNKNOWN']) {
  await ownership(`unknown-liveness-empty-${code}`,'guard','empty','unknown',{livenessError:code});
  await ownership(`unknown-liveness-matching-${code}`,'main','matching','live',{livenessError:code});
}
await ownership('different-creation-identity','main','different','stale');
for(const kind of ['main','guard']) {
  await ownership(`invalid-pid-${kind}`,kind,'native','unknown',{recordChange:r=>({...r,pid:0})});
  await ownership(`missing-identity-${kind}`,kind,'native','unknown',{recordChange:r=>({pid:r.pid,token:r.token})});
}
await ownership('guard-token-mismatch','guard','native','unknown',{recordChange:r=>({...r,token:randomUUID()})});
await ownership('guard-extra-entry','guard','native','unknown',{invalidGuard:true});
await run('direct-identity-own-cache-and-invalid-pid',async()=>{
  const h=await holder();try{
    const result=await identityApi.windowsProcessIdentity(h.pid);assert.equal(result.identity,h.identity);
    const own1=await identityApi.ownWindowsProcessIdentity(),own2=await identityApi.ownWindowsProcessIdentity();assert.equal(own1,own2);assert.match(own1,/^[1-9][0-9]{16,18}$/);
    const invalid=[];for(const pid of [0,-1,1.5,NaN]){const value=await identityApi.windowsProcessIdentity(pid);assert.equal(value.identity,undefined);invalid.push({pid:String(pid),value});}
    await stop(h);const dead=await identityApi.windowsProcessIdentity(h.pid);assert.equal(dead.identity,undefined);
    return {ownStable:true,invalid,dead};
  }finally{await stop(h);}
});
for(const outcome of ['removed','kept','missing']) await run(`release-exact-token-${outcome}`,async()=>{
  const dir=await mkdtemp(join(temp,'lease-'));const path=join(dir,'graphgoblin.lock');const lease=await locks.acquireDataDirLock(dir);
  let foreign;if(outcome==='kept'){foreign=JSON.stringify({pid:process.pid,token:randomUUID()});await writeFile(path,foreign);}if(outcome==='missing'){const {unlink}=await import('node:fs/promises');await unlink(path);}
  assert.equal(await lease.release(),outcome);assert.equal(await lease.release(),outcome);
  if(foreign)assert.equal(await readFile(path,'utf8'),foreign);else assert.equal(await exists(path),false);
  assert.equal(await exists(`${path}.reclaim`),false);return{outcome,idempotent:true,foreignKept:!!foreign};
});
for(const p of [...children]){if(p.exitCode===null){p.kill();await once(p,'exit').catch(()=>{});}}
await writeFile(join(out,'identity-cleanup.json'),JSON.stringify({remainingChildren:children.size,hookRestored:true,results:cases.length},null,2)+'\n');
childProcess.execFile=realExec;process.kill=realKill;syncBuiltinESMExports();
console.log(JSON.stringify({summary:true,total:cases.length,passed:cases.filter(c=>c.outcome==='PASS').length,failed:cases.filter(c=>c.outcome!=='PASS').length,remainingChildren:children.size}));
process.exitCode=cases.some(c=>c.outcome!=='PASS')?1:0;
