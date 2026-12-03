import fs from 'node:fs/promises';
import { fork } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const snapshot = 'G:/ggq/gg-618-qa/GraphGoblin';
const fixtureRoot = join(root, 'fixtures');
const results = [];
const allWorkers = new Set();
const now = () => new Date().toISOString();
const hash = text => createHash('sha256').update(text).digest('hex');
const delay = ms => new Promise(r => setTimeout(r, ms));
const targetOf = cfg => cfg.kind === 'db' ? cfg.path + '.graphgoblin.lock' : join(cfg.path, 'graphgoblin.lock');
function complete(bytes) {
  const record = JSON.parse(bytes);
  assert(Number.isSafeInteger(record.pid) && record.pid > 0);
  assert.match(record.token, /^[0-9a-f-]{36}$/);
  assert.match(record.windowsCreationTime, /^[1-9][0-9]{16,18}$/);
  assert(Number.isFinite(Date.parse(record.startedAt)));
  return record;
}
async function inventory(path) {
  const values = [];
  async function scan(at, relative = '') {
    for (const item of await fs.readdir(at, { withFileTypes: true }).catch(e => e.code === 'ENOENT' ? [] : Promise.reject(e))) {
      const itemPath = join(at, item.name); const name = join(relative, item.name);
      const info = await fs.lstat(itemPath, { bigint: true });
      const entry = { path: name, kind: item.isFile() ? 'file' : item.isDirectory() ? 'directory' : 'other', ino: String(info.ino), nlink: String(info.nlink) };
      if (item.isFile()) { const bytes = await fs.readFile(itemPath); entry.sha256 = hash(bytes); entry.bytes = bytes.toString('utf8'); }
      values.push(entry);
      if (item.isDirectory() && !item.isSymbolicLink()) await scan(itemPath, name);
    }
  }
  await scan(path); return values.sort((a, b) => a.path.localeCompare(b.path));
}
async function fixture(id) { const path = join(fixtureRoot, id); await fs.mkdir(path, { recursive: true }); return path; }
class Worker {
  constructor(id, cfg) {
    this.id = id; this.cfg = { snapshot, ...cfg }; this.messages = []; this.waiters = [];
    this.output = ''; this.stderr = '';
    this.child = fork(join(root, 'drivers/worker.mjs'), [], { env: { ...process.env, QA618_CONFIG: JSON.stringify(this.cfg) }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
    allWorkers.add(this);
    this.child.stdout.on('data', x => { this.output += x; });
    this.child.stderr.on('data', x => { this.stderr += x; });
    this.child.on('message', value => { this.messages.push(value); for (const waiter of [...this.waiters]) if (waiter.predicate(value)) { this.waiters.splice(this.waiters.indexOf(waiter), 1); clearTimeout(waiter.timer); waiter.resolve(value); } });
    this.exit = new Promise(r => this.child.on('exit', (code, signal) => { this.exitValue = { code, signal }; allWorkers.delete(this); r(this.exitValue); }));
    this.child.on('error', error => { this.spawnError = { message: error.message, code: error.code }; });
  }
  wait(type, timeout = 90000) {
    const predicate = typeof type === 'function' ? type : x => x.type === type;
    const found = this.messages.find(predicate); if (found) return Promise.resolve(found);
    return new Promise((resolve, reject) => { const waiter = { predicate, resolve, timer: setTimeout(() => { this.waiters.splice(this.waiters.indexOf(waiter), 1); reject(new Error(`${this.id} timed out waiting for ${String(type)}; ${this.stderr}`)); }, timeout) }; this.waiters.push(waiter); });
  }
  async start() { await this.wait('ready'); this.child.send({ action: 'go' }); return this; }
  async release() { this.child.send({ action: 'release' }); const value = await this.wait('released'); await this.exit; await this.save(); return value; }
  async kill() { if (!this.exitValue) this.child.kill('SIGKILL'); await this.exit; await this.save(); }
  async save() { await fs.writeFile(join(root, 'raw', this.id + '.json'), JSON.stringify({ config: this.cfg, pid: this.child.pid, messages: this.messages, stdout: this.output, stderr: this.stderr, exit: this.exitValue, spawnError: this.spawnError }, null, 2)); }
}
async function start(id, cfg) { return new Worker(id, cfg).start(); }
async function one(id, cfg) { const w = await start(id, cfg); const value = await w.wait('result'); if (value.status === 'acquired') await w.release(); else { await w.exit; await w.save(); } return value; }
async function fresh(id, cfg) { const result = await one(id, cfg); assert.equal(result.status, 'acquired', JSON.stringify(result)); complete(result.bytes); return result; }
async function held(id, cfg) { const w = await start(id, cfg); const result = await w.wait('result'); assert.equal(result.status, 'acquired', JSON.stringify(result)); complete(result.bytes); return { w, result }; }
async function refused(id, cfg) { const result = await one(id, cfg); assert.equal(result.status, 'error', JSON.stringify(result)); assert(!/delete|remove (?:the |this )?(?:lock|file).*manually/i.test(result.error.message)); return result; }
async function absent(path) { await assert.rejects(fs.stat(path), e => e.code === 'ENOENT'); }
async function noDuplicateCleanup(result) { const counts = {}; for (const event of result.trace.filter(x => x.event === 'unlink' || x.event === 'stage-close')) { const key = event.event + ':' + event.path; counts[key] = (counts[key] ?? 0) + 1; } for (const [key, count] of Object.entries(counts)) assert(count <= 1, `${key} occurred ${count} times`); }
async function caseRun(id, fn) {
  const startTime = now(); let detail;
  try { detail = await fn(); results.push({ id, status: 'PASS', startTime, endTime: now(), detail }); }
  catch (e) { results.push({ id, status: 'FAIL', startTime, endTime: now(), error: { message: e.message, stack: e.stack } }); }
  await fs.writeFile(join(root, 'raw/results-first.json'), JSON.stringify(results, null, 2));
  console.log(JSON.stringify(results.at(-1)));
}
async function observeRace(id, cfgs) {
  const workers = cfgs.map((cfg, index) => new Worker(id + '-w' + index, cfg));
  await Promise.all(workers.map(w => w.wait('ready')));
  let done = false; const observations = []; const target = targetOf(cfgs[0]);
  const observer = (async () => { while (!done) { try { const bytes = await fs.readFile(target, 'utf8'); observations.push({ time: now(), bytes, valid: (() => { try { complete(bytes); return true; } catch { return false; } })() }); } catch (e) { if (e.code !== 'ENOENT') observations.push({ error: e.code }); } await delay(10); } })();
  for (const w of workers) w.child.send({ action: 'go' });
  const outcomes = await Promise.all(workers.map(w => w.wait('result')));
  done = true; await observer;
  await fs.writeFile(join(root, 'raw', id + '-observer.json'), JSON.stringify(observations, null, 2));
  const winners = outcomes.flatMap((x, index) => x.status === 'acquired' ? [index] : []);
  assert.equal(winners.length, 1, JSON.stringify(outcomes));
  assert(observations.every(x => x.valid !== false), 'observer saw incomplete published bytes');
  assert.equal(complete(await fs.readFile(target, 'utf8')).pid, workers[winners[0]].child.pid);
  for (let index = 0; index < workers.length; index++) if (!winners.includes(index)) { assert.equal(outcomes[index].status, 'error'); await workers[index].exit; await workers[index].save(); }
  await workers[winners[0]].release();
  return { outcomes, observations: observations.length, winner: winners[0] };
}

await fs.writeFile(join(root, 'raw/environment.json'), JSON.stringify({ time: now(), platform: process.platform, arch: process.arch, node: process.version, executable: process.execPath, snapshot, candidate: '88dce25a64b2339e85aeab4b6e0f6f41582b2106', target: 'c910c30f1cc91b7c52915bc4c25d9e45d4853fa4', planSha256: 'd170653e17844c7705b6fa441bd0689668827d466c6bc84f7979e1ea12bb9927' }, null, 2));

try {
await caseRun('P01', async () => {
  const path = await fixture('P01-normal'); const h = await held('P01-normal', { path, attest: true });
  const state = await one('P01-held-state', { mode: 'state', path }); assert.equal(state.value.state, 'held');
  assert.equal((await h.w.release()).first, 'removed');
  assert.equal((await one('P01-free-state', { mode: 'state', path })).value.state, 'free');
  const crashes = [];
  for (const flag of ['pausePartialWrite', 'pauseAfterWrite', 'pauseAfterClose', 'pausePublication']) {
    const at = await fixture('P01-' + flag); const w = await start('P01-' + flag, { path: at, fault: { [flag]: true } });
    const boundary = await w.wait('paused'); await absent(targetOf({ path: at })); const before = await inventory(at);
    await w.kill(); const recovered = await fresh('P01-' + flag + '-recover', { path: at });
    crashes.push({ flag, boundary, before, recovered: recovered.reclaimed });
  }
  return { normal: h.result, crashes };
});
await caseRun('P02', async () => {
  const rows = [];
  for (const name of ['partialWrite', 'closeFailure', 'statFailure', 'linkFailure']) {
    const path = await fixture('P02-' + name); const r = await refused('P02-' + name, { path, attest: name === 'statFailure', fault: { [name]: true } });
    assert.equal(r.primarySameInjected, true); await noDuplicateCleanup(r); await absent(targetOf({ path }));
    assert.equal((await inventory(path)).length, 0); await fresh('P02-' + name + '-next', { path }); rows.push(r);
  }
  return rows;
});
await caseRun('P03', async () => {
  const path = await fixture('P03-retained-stage');
  const r = await refused('P03-retained-stage', { path, fault: { partialWrite: true, unlinkStage: true }, secondAcquire: true });
  assert.equal(r.error.name, 'StartupCleanupError'); assert.equal(r.primarySameInjected, true);
  assert(r.error.retained.some(x => x.path.endsWith('.tmp'))); assert.equal(r.second.status, 'acquired'); await noDuplicateCleanup(r); return r;
});
await caseRun('P04', async () => {
  const rows = [];
  for (const code of ['ENOTSUP', 'EOPNOTSUPP', 'EPERM']) {
    const path = await fixture('P04-' + code); const h = await held('P04-' + code, { path, fault: { linkCode: code } });
    assert.equal(h.result.nlink, '1'); assert(h.result.trace.some(x => x.event === 'native-move-result' && x.stdout === 'GG_MOVE:0')); await h.w.release(); rows.push(h.result);
  }
  for (const nativeMove of [false, true]) {
    const path = await fixture('P04-collision-' + nativeMove); const foreignBytes = JSON.stringify({ pid: process.pid, startedAt: now(), windowsCreationTime: '134000000000000000', token: randomUUID() });
    const r = await refused('P04-collision-' + nativeMove, { path, foreignBytes, fault: { foreignDestination: true, ...(nativeMove ? { linkCode: 'ENOTSUP' } : {}) } });
    assert.equal(r.error.name, 'StoreOwnershipRefusedError'); assert.equal(await fs.readFile(targetOf({ path }), 'utf8'), foreignBytes); await noDuplicateCleanup(r);
    if (nativeMove) assert(r.trace.some(x => x.event === 'native-move-result' && /^GG_MOVE:(80|183)$/.test(x.stdout))); rows.push(r);
  }
  return { filesystem: 'NTFS; link refusal simulated, Windows MoveFileExW executed for real', rows };
});
await caseRun('P05', async () => {
  const trials = []; for (let trial = 0; trial < 3; trial++) { const path = await fixture('P05-trial' + trial); trials.push(await observeRace('P05-trial' + trial, Array.from({ length: 5 }, () => ({ path })))); await fresh('P05-trial' + trial + '-next', { path }); } return trials;
});
let deadRecord;
await caseRun('P06', async () => {
  const path = await fixture('P06-dead-race'); const h = await held('P06-seed', { path }); deadRecord = complete(h.result.bytes); await h.w.kill();
  const trial = await observeRace('P06-race', Array.from({ length: 5 }, () => ({ path })));
  assert.equal(trial.outcomes[trial.winner].reclaimed.file, true); return { deadRecord, trial };
});
await caseRun('P07', async () => {
  const path = await fixture('P07-live'); const h = await held('P07-holder', { path }); const before = await inventory(path);
  const r = await refused('P07-contender', { path }); assert.equal(r.error.name, 'StoreOwnershipRefusedError'); assert.deepEqual(await inventory(path), before); await h.w.release();
  return { holder: h.result, refused: r };
});
await caseRun('P08', async () => {
  const home = await fixture('P08-live-unrelated'); const h = await held('P08-live-pid', { path: home }); const original = complete(h.result.bytes); const rows = [];
  const stalePath = await fixture('P08-reused-identity'); const stale = { ...original, windowsCreationTime: String(BigInt(original.windowsCreationTime) + 1n), token: randomUUID() }; await fs.writeFile(targetOf({ path: stalePath }), JSON.stringify(stale));
  const recovered = await fresh('P08-reused-identity', { path: stalePath }); assert.equal(recovered.reclaimed.file, true); rows.push(recovered);
  const pidOnlyPath = await fixture('P08-pid-only'); const { windowsCreationTime, ...pidOnly } = original; await fs.writeFile(targetOf({ path: pidOnlyPath }), JSON.stringify(pidOnly));
  const unknown = await refused('P08-pid-only', { path: pidOnlyPath }); assert.match(unknown.error.message, /without a verifiable process creation identity/); rows.push(unknown);
  const deniedPath = await fixture('P08-denied-identity'); await fs.writeFile(targetOf({ path: deniedPath }), h.result.bytes);
  const denied = await refused('P08-denied-identity', { path: deniedPath, foreignPid: original.pid, fault: { denyForeignIdentity: true } }); assert.match(denied.error.message, /EACCES/); assert(denied.trace.some(x => x.event === 'foreign-identity-denied')); rows.push(denied);
  await h.w.release(); return rows;
});
await caseRun('P09', async () => {
  const rows = []; for (const [index, bytes] of ['', '{"pid":', '{"token":"incomplete"}'].entries()) { const path = await fixture('P09-unreadable-' + index); await fs.writeFile(targetOf({ path }), bytes); const before = await inventory(path); const r = await refused('P09-unreadable-' + index, { path }); assert.match(r.error.message, /malformed or incomplete/); assert.deepEqual(await inventory(path), before); rows.push(r); }
  const path = await fixture('P09-live-corrupted'); const h = await held('P09-live-holder', { path }); await fs.writeFile(targetOf({ path }), '{'); const r = await refused('P09-live-contender', { path }); assert.match(r.error.message, /malformed or incomplete/); assert.equal(await fs.readFile(targetOf({ path }), 'utf8'), '{'); const release = await h.w.release(); assert.equal(release.first, 'kept');
  return { rows, liveCorrupted: r, release, noHolderRecovery: 'INCONCLUSIVE: existing file protocol has no independent no-holder proof; refuses rather than treating malformed as dead' };
});
await caseRun('P10', async () => {
  const holderPath = await fixture('P10-holder'); const h = await held('P10-holder', { path: holderPath }); const owner = complete(h.result.bytes);
  const path = await fixture('P10-live-guard'); const guard = targetOf({ path }) + '.reclaim'; await fs.mkdir(guard); await fs.writeFile(join(guard, owner.token + '.json'), h.result.bytes); await fs.writeFile(targetOf({ path }), ''); const before = await inventory(path); const r = await refused('P10-live-guard', { path }); assert.match(r.error.message, /reclaim/); assert.deepEqual(await inventory(path), before); await h.w.release(); return r;
});
await caseRun('P11', async () => {
  assert(deadRecord); const rows = [];
  for (const type of ['stale', 'empty', 'malformed', 'disappearing']) {
    const path = await fixture('P11-' + type); const guard = targetOf({ path }) + '.reclaim'; await fs.mkdir(guard);
    if (type === 'stale' || type === 'disappearing') await fs.writeFile(join(guard, deadRecord.token + '.json'), JSON.stringify(deadRecord));
    if (type === 'malformed') await fs.writeFile(join(guard, 'unexpected'), 'x');
    if (type === 'malformed') { const before = await inventory(path); rows.push(await refused('P11-' + type, { path })); assert.deepEqual(await inventory(path), before); }
    else { const r = await fresh('P11-' + type, { path, ...(type === 'disappearing' ? { fault: { disappearMarker: true } } : {}) }); assert.equal(r.reclaimed.guard, true); rows.push(r); }
  }
  return rows;
});
await caseRun('P12', async () => {
  const rows = []; for (const mode of ['normal', 'foreign', 'missing']) { const path = await fixture('P12-' + mode); const h = await held('P12-' + mode, { path }); const bytes = JSON.stringify({ ...complete(h.result.bytes), token: randomUUID() }); if (mode === 'foreign') await fs.writeFile(targetOf({ path }), bytes); if (mode === 'missing') await fs.unlink(targetOf({ path })); const r = await h.w.release(); assert.equal(r.first, { normal: 'removed', foreign: 'kept', missing: 'missing' }[mode]); assert.equal(r.second, r.first); if (mode === 'foreign') assert.equal(await fs.readFile(targetOf({ path }), 'utf8'), bytes); rows.push(r); } return rows;
});
await caseRun('P13', async () => {
  const path = await fixture('P13-attestation'); const h = await held('P13-attestation', { path, attest: true }); assert.equal(h.result.attestation, null); const released = await h.w.release(); assert.equal(released.afterReleaseAttestation, null); return { result: h.result, released, limit: 'Windows has no geteuid; positive Unix physical-attestation branch is outside this native run, no Mac claim' };
});
await caseRun('P14', async () => {
  const path = await fixture('P14-db'); const db = join(path, 'db.sqlite'); const dataA = join(path, 'data-a'); const dataB = join(path, 'data-b'); await fs.writeFile(db, 'qa database bytes'); const before = hash(await fs.readFile(db));
  const h = await held('P14-db-holder', { kind: 'db', path: db, alsoDataDir: dataA }); await refused('P14-db-contender', { kind: 'db', path: db, alsoDataDir: dataB }); await h.w.kill(); const recovered = await fresh('P14-db-dead', { kind: 'db', path: db }); assert.equal(recovered.reclaimed.file, true);
  for (const name of ['partialWrite', 'closeFailure']) { const r = await refused('P14-db-' + name, { kind: 'db', path: db, fault: { [name]: true } }); assert.equal(r.primarySameInjected, true); await absent(targetOf({ kind: 'db', path: db })); }
  const race = await observeRace('P14-db-race', Array.from({ length: 5 }, (_, index) => ({ kind: 'db', path: db, alsoDataDir: join(path, 'race-data-' + index) })));
  assert.equal(hash(await fs.readFile(db)), before); return { holder: h.result, recovered, race };
});
await caseRun('P15', async () => {
  const path = await fixture('P15-aliases'); const real = join(path, 'real'); await fs.mkdir(real); const alias = join(path, 'alias'); await fs.symlink(real, alias, 'junction');
  const h = await held('P15-directory-real', { path: real }); const r = await refused('P15-directory-alias', { path: alias }); await h.w.release();
  const db = join(real, 'db.sqlite'); await fs.writeFile(db, 'untouched'); const dbh = await held('P15-database-real', { kind: 'db', path: db }); await refused('P15-database-alias', { kind: 'db', path: join(alias, 'db.sqlite') }); await dbh.w.release();
  await fs.link(db, join(real, 'hardlink.sqlite')); const multi = await refused('P15-hardlink-db', { kind: 'db', path: db }); assert.equal(multi.error.name, 'HardLinkedDatabaseRefusedError'); return { directory: r, hardlink: multi };
});
await caseRun('P16', async () => {
  const path = await fixture('P16-state'); const data = join(path, 'data'); await fs.mkdir(data); const db = join(path, 'db.sqlite'); await fs.writeFile(db, 'read-only fixture');
  const freeBefore = await inventory(path); const free = await one('P16-free-helper', { path: data, mode: 'helper', dataDir: data, dbUrl: 'file:' + db }); assert.equal(JSON.parse(free.value).state, 'free'); assert.deepEqual(await inventory(path), freeBefore);
  const h = await held('P16-database-holder', { kind: 'db', path: db }); const heldBefore = await inventory(path); const state = await one('P16-database-state', { kind: 'db', path: db, mode: 'state' }); const helper = await one('P16-database-helper', { path: data, mode: 'helper', dataDir: data, dbUrl: 'file:' + db }); assert.equal(state.value.state, 'held'); assert.equal(JSON.parse(helper.value).state, 'held'); assert.deepEqual(await inventory(path), heldBefore); await h.w.release();
  await fs.writeFile(targetOf({ path: data }), ''); const unknownBefore = await inventory(path); const unknown = await one('P16-unknown-helper', { path: data, mode: 'helper', dataDir: data, dbUrl: 'file:' + db }); assert.equal(JSON.parse(unknown.value).state, 'held'); assert.deepEqual(await inventory(path), unknownBefore); return { free, state, helper, unknown };
});
await caseRun('P17', async () => {
  const rows = [];
  for (const flag of ['linkThenError', 'helperStartFailure', 'lostHelperResult', 'invalidHelperResult']) { const path = await fixture('P17-' + flag); const r = await refused('P17-' + flag, { path, fault: { [flag]: true, ...(flag === 'linkThenError' ? {} : { linkCode: 'ENOTSUP' }) }, secondAcquire: true }); await noDuplicateCleanup(r); assert.equal(r.second.status, 'acquired'); await absent(targetOf({ path })); rows.push(r); }
  const retainedPath = await fixture('P17-retained-final'); const retained = await refused('P17-retained-final', { path: retainedPath, fault: { linkCode: 'ENOTSUP', lostHelperResult: true, unlinkFinal: true }, secondAcquire: true }); assert.equal(retained.error.name, 'StartupCleanupError'); assert.equal(retained.error.primary.code, 'ETIMEDOUT'); assert(retained.error.retained.some(x => x.path.replaceAll('\\', '/') === targetOf({ path: retainedPath }).replaceAll('\\', '/'))); assert.equal(retained.second.status, 'error'); await noDuplicateCleanup(retained); const recovery = await fresh('P17-retained-final-after-death', { path: retainedPath }); assert.equal(recovery.reclaimed.file, true); rows.push(retained);
  const compoundPath = await fixture('P17-compound'); const compound = await refused('P17-compound', { path: compoundPath, fault: { partialWrite: true, closeFailure: true, unlinkStage: true, guardRemove: true }, secondAcquire: true }); assert.equal(compound.primarySameInjected, true); assert.deepEqual(compound.error.cleanup.map(x => x.operation), ['main-record-close', 'main-record-unlink', 'recovery-release']); assert.equal(compound.second.status, 'error'); await noDuplicateCleanup(compound); await fresh('P17-compound-after-death', { path: compoundPath }); rows.push(compound);
  const unlinkPath = await fixture('P17-stage-unlink'); const unlink = await refused('P17-stage-unlink', { path: unlinkPath, fault: { unlinkStage: true }, secondAcquire: true }); assert.equal(unlink.second.status, 'acquired'); await noDuplicateCleanup(unlink); rows.push(unlink);
  return rows;
});
} finally {
  for (const worker of [...allWorkers]) await worker.kill();
  await fs.writeFile(join(root, 'raw/final-fixture-inventory.json'), JSON.stringify(await inventory(fixtureRoot), null, 2));
  console.log(JSON.stringify({ summary: true, passed: results.filter(x => x.status === 'PASS').length, failed: results.filter(x => x.status === 'FAIL').length }));
}
process.exitCode = results.some(x => x.status === 'FAIL') ? 1 : 0;
