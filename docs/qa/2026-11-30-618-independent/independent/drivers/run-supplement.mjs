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
    this.child = fork(join(root, 'drivers/worker-supplement.mjs'), [], { env: { ...process.env, QA618_CONFIG: JSON.stringify(this.cfg) }, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true });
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
  await fs.writeFile(join(root, 'raw/supplemental-results-first.json'), JSON.stringify(results, null, 2));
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


try {
await caseRun('P04-native-path-and-identity', async () => {
  const path = await fixture("P04-special [q] ' café & $");
  const h = await held('P04-special-native', { path, attest: true, fault: { linkCode: 'ENOSYS' } });
  const staged = h.result.trace.find(x => x.event === 'stage-identity');
  const finalInfo = await fs.lstat(targetOf({ path }), { bigint: true });
  assert.equal(staged.ino, String(finalInfo.ino)); assert.equal(staged.dev, String(finalInfo.dev)); assert.equal(h.result.nlink, '1');
  assert(h.result.trace.some(x => x.event === 'native-move-result' && x.stdout === 'GG_MOVE:0'));
  await h.w.release(); return { result: h.result, preservedPhysicalIdentity: true };
});
await caseRun('P17-ambiguous-lookup-retains', async () => {
  const path = await fixture('P17-ambiguous-lookup');
  const r = await refused('P17-ambiguous-lookup', { path, fault: { linkCode: 'ENOTSUP', lostHelperResult: true, denyFinalAfterPublication: true }, secondAcquire: true });
  assert.equal(r.error.name, 'StartupCleanupError'); assert.equal(r.error.primary.code, 'ETIMEDOUT');
  assert(r.error.cleanup.some(x => x.operation === 'main-record-lookup' && x.code === 'EACCES'));
  assert(r.error.retained.some(x => x.path.replaceAll('\\', '/') === targetOf({ path }).replaceAll('\\', '/')));
  assert.equal(r.second.status, 'error'); complete(await fs.readFile(targetOf({ path }), 'utf8')); await noDuplicateCleanup(r);
  const recovery = await fresh('P17-ambiguous-lookup-after-death', { path }); assert.equal(recovery.reclaimed.file, true); return { original: r, recovery };
});
await caseRun('P17-foreign-after-helper-preserved', async () => {
  const path = await fixture('P17-foreign-after-helper');
  const foreignBytes = JSON.stringify({ pid: process.pid, startedAt: now(), windowsCreationTime: '134000000000000000', token: randomUUID() });
  const r = await refused('P17-foreign-after-helper', { path, foreignBytes, fault: { linkCode: 'ENOTSUP', lostHelperResult: true, foreignAfterHelper: true } });
  assert.equal(r.error.code, 'ETIMEDOUT'); assert.equal(await fs.readFile(targetOf({ path }), 'utf8'), foreignBytes);
  assert(!r.trace.some(x => x.event === 'unlink' && x.path === targetOf({ path }).replaceAll('\\', '/'))); await noDuplicateCleanup(r); return r;
});
await caseRun('P04-permission-error-does-not-fallback', async () => {
  const path = await fixture('P04-EACCES'); const r = await refused('P04-EACCES', { path, fault: { linkCode: 'EACCES' }, secondAcquire: true });
  assert.equal(r.error.code, 'EACCES'); assert(!r.trace.some(x => x.event === 'native-move-start')); assert.equal(r.second.status, 'acquired'); return r;
});
await caseRun('P14-db-interruption-and-native-fallback', async () => {
  const dir = await fixture('P14-supplement-db'); const path = join(dir, 'db.sqlite'); await fs.writeFile(path, 'database unchanged'); const before = hash(await fs.readFile(path));
  const w = await start('P14-db-before-publication', { kind: 'db', path, fault: { pauseAfterClose: true } }); await w.wait('paused'); await absent(targetOf({ kind: 'db', path })); await w.kill();
  const recovered = await fresh('P14-db-before-publication-recover', { kind: 'db', path }); assert.equal(recovered.reclaimed.guard, true);
  const native = await fresh('P14-db-native-fallback', { kind: 'db', path, fault: { linkCode: 'ENOTSUP' } });
  assert(native.trace.some(x => x.event === 'native-move-result' && x.stdout === 'GG_MOVE:0')); assert.equal(hash(await fs.readFile(path)), before); return { recovered, native };
});
} finally {
  for (const worker of [...allWorkers]) await worker.kill();
  await fs.writeFile(join(root, 'raw/supplemental-final-fixture-inventory.json'), JSON.stringify(await inventory(fixtureRoot), null, 2));
  console.log(JSON.stringify({ summary: true, passed: results.filter(x => x.status === 'PASS').length, failed: results.filter(x => x.status === 'FAIL').length }));
}
process.exitCode = results.some(x => x.status === 'FAIL') ? 1 : 0;
