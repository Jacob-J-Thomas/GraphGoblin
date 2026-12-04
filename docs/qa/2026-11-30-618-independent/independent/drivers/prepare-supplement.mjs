import fs from 'node:fs/promises';
const root = 'C:/Users/98jak/Documents/Codex/2026-11-29/begin-graphgoblin-implementation-using-this-handoff/work/qa618-execution';
let worker = await fs.readFile(root + '/drivers/worker.mjs', 'utf8');
worker = worker.replace('let enabled = true;', 'let enabled = true;\nlet publicationPerformed = false;');
worker = worker.replace('return actualStat(...statArgs);', "const info = await actualStat(...statArgs); record('stage-identity', { path: clean(args[0]), dev: String(info.dev), ino: String(info.ino) }); return info;");
worker = worker.replace('await native.link(source, dest);', 'await native.link(source, dest);\n  publicationPerformed = true;');
worker = worker.replace("fs.readFile = async (...args) => {", "fs.readFile = async (...args) => {\n  if (clean(args[0]) === final && publicationPerformed && fault('denyFinalAfterPublication')) throw injected('post-publication-final-read', 'EACCES');");
worker = worker.replace("record('native-move-result', { stdout: result.stdout, stderr: result.stderr });", "record('native-move-result', { stdout: result.stdout, stderr: result.stderr });\n  publicationPerformed = result.stdout === 'GG_MOVE:0';\n  if (publicationPerformed && fault('foreignAfterHelper')) { await native.writeFile(options.env.GG_OWNER_FINAL, cfg.foreignBytes); record('foreign-after-helper', { bytes: cfg.foreignBytes }); }");
await fs.writeFile(root + '/drivers/worker-supplement.mjs', worker);
let driver = (await fs.readFile(root + '/drivers/run.mjs', 'utf8')).split("await fs.writeFile(join(root, 'raw/environment.json')")[0];
driver = driver.replace("'drivers/worker.mjs'", "'drivers/worker-supplement.mjs'").replaceAll('raw/results-first.json', 'raw/supplemental-results-first.json');
driver += `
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
  assert(r.error.retained.some(x => x.path.replaceAll('\\\\', '/') === targetOf({ path }).replaceAll('\\\\', '/')));
  assert.equal(r.second.status, 'error'); complete(await fs.readFile(targetOf({ path }), 'utf8')); await noDuplicateCleanup(r);
  const recovery = await fresh('P17-ambiguous-lookup-after-death', { path }); assert.equal(recovery.reclaimed.file, true); return { original: r, recovery };
});
await caseRun('P17-foreign-after-helper-preserved', async () => {
  const path = await fixture('P17-foreign-after-helper');
  const foreignBytes = JSON.stringify({ pid: process.pid, startedAt: now(), windowsCreationTime: '134000000000000000', token: randomUUID() });
  const r = await refused('P17-foreign-after-helper', { path, foreignBytes, fault: { linkCode: 'ENOTSUP', lostHelperResult: true, foreignAfterHelper: true } });
  assert.equal(r.error.code, 'ETIMEDOUT'); assert.equal(await fs.readFile(targetOf({ path }), 'utf8'), foreignBytes);
  assert(!r.trace.some(x => x.event === 'unlink' && x.path === targetOf({ path }).replaceAll('\\\\', '/'))); await noDuplicateCleanup(r); return r;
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
`;
await fs.writeFile(root + '/drivers/run-supplement.mjs', driver);
