import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

const root = 'C:/Users/98jak/Documents/Codex/2026-11-29/begin-graphgoblin-implementation-using-this-handoff/work/qa618-execution';
const snapshot = 'G:/ggq/gg-618-qa/GraphGoblin';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const parse = async path => JSON.parse((await fs.readFile(join(root, path), 'utf8')).replace(/^\uFEFF/, ''));
const first = await parse('raw/results-first.json');
const supplemental = await parse('raw/supplemental-results-first.json');
assert.equal(first.length, 17); assert(first.every(x => x.status === 'PASS'));
assert.equal(supplemental.length, 5); assert(supplemental.every(x => x.status === 'PASS'));
const log = await fs.readFile(join(root, 'raw/focused-regressions-first.log'), 'utf8');
assert.match(log, /Test Files\s+5 passed/); assert.match(log, /Tests\s+197 passed/);
const planHash = hash(await fs.readFile(join(root, 'sources/acceptance-plan.frozen.md')));
assert.equal(planHash, 'd170653e17844c7705b6fa441bd0689668827d466c6bc84f7979e1ea12bb9927');
const binding = await parse('source-build-binding.json');
for (const entry of [...binding.sources, ...binding.builds]) assert.equal(hash(await fs.readFile(join(snapshot, entry.path))), entry.sha256, entry.path);
const originalDriverHashes = await parse('raw/harness-initial-hashes.json');
for (const entry of originalDriverHashes) assert.equal(hash(await fs.readFile(entry.Path)), entry.Hash.toLowerCase(), entry.Path);
const successor = await parse('successor-rebind.json'); assert.equal(successor.status, 'PASS');
assert.equal(successor.pinnedSources.length, 13); assert.equal(successor.preservedPacket.length, 30);
const workers = [];
for (const name of await fs.readdir(join(root, 'raw'))) if (name.endsWith('.json')) {
  let data; try { data = await parse('raw/' + name); } catch { continue; }
  if (data && !Array.isArray(data) && data.config && typeof data.pid === 'number' && Array.isArray(data.messages)) workers.push({ name, data });
}
assert(workers.every(x => x.data.exit), 'worker exit evidence missing');
const moves = workers.flatMap(x => x.data.messages.filter(x => x.type === 'trace' && x.event === 'native-move-result'));
const races = [...first.find(x => x.id === 'P05').detail, first.find(x => x.id === 'P06').detail.trial, first.find(x => x.id === 'P14').detail.race];
assert.equal(races.length, 5); assert(races.every(x => x.outcomes.filter(y => y.status === 'acquired').length === 1));
const status = execFileSync('git', ['status', '--porcelain'], { cwd: snapshot, encoding: 'utf8' }).trim(); assert.equal(status, '');
const report = await fs.readFile(join(root, 'qa-original.md.txt'));
const qaResult = { verdict: 'PASS', scope: 'Executed bounded #618 QA; conditional unreadable recovery and platform limits retained', recordedAt: new Date().toISOString(), qaAgent: 'qa_618', role: 'independent behavioral QA; no formal scan', executionHead: binding.candidate, target: binding.target, publicationSourceHead: successor.publicationSourceHead, successorBinding: 'PASS actual blob/hash preservation; no runtime rerun', planSha256: planHash, reportSha256: hash(report), firstRun: { groups: first.length, passed: first.length, failed: 0, raw: 'raw/results-first.json' }, supplementalFirstRun: { groups: supplemental.length, passed: supplemental.length, failed: 0, raw: 'raw/supplemental-results-first.json' }, supportingRegression: { files: 5, testsPassed: 197, failed: 0, raw: 'raw/focused-regressions-first.log' }, native: { platform: 'Windows', filesystem: 'NTFS on C: and G:', workerRecords: workers.length, uniqueWorkerPids: new Set(workers.map(x => x.data.pid)).size, raceTrials: races.length, contendersPerTrial: 5, successfulOwnersPerTrial: races.map(x => x.outcomes.filter(y => y.status === 'acquired').length), deliberatelyTerminatedQaChildren: workers.filter(x => x.data.exit.signal === 'SIGKILL').length, nativeMoveResults: moves.length, nativeMoveSuccesses: moves.filter(x => x.stdout === 'GG_MOVE:0').length, nativeNoReplaceCollisions: moves.filter(x => /^GG_MOVE:(80|183)$/.test(x.stdout)).length, unavailableHardlinkEvidence: 'simulated link failure only; actual MoveFileExW(flags=0) executed' }, branchLimits: [{ case: 'P09', branch: 'automatic reclamation of arbitrary unreadable legacy record with no-holder proof', status: 'INCONCLUSIVE', reason: 'current unchanged file protocol has no independent no-holder proof; all unknown/live safety branches PASS' }, { case: 'P13', branch: 'positive Unix owner/file attestation', status: 'NOT RUN', reason: 'Windows has no geteuid; Windows no-assertion behavior PASS; Mac ownership external' }, { case: 'P04', branch: 'physical FAT/exFAT/network qualification', status: 'NOT RUN', reason: 'NTFS only; capability faults controlled and real native fallback verified' }, { case: 'P11', branch: 'new native successor injection', status: 'NOT RUN', reason: 'stale/live/malformed/disappearing guard native controls PASS; unchanged successor transitions covered by focused regressions' }], touchedSystems: ['complete/staged owner publication', 'directory lease', 'database lease/canonical paths', 'recovery guards', 'Windows process identity/uncertainty', 'cleanup/error/retained reservation', 'read-only launcher store-state', 'native process exclusion'], sourceBuildBinding: 'source-build-binding.json', sourceFilesVerified: binding.sources.length, buildFilesVerified: binding.builds.length, successorPinnedSourcesVerified: 13, successorPacketFilesVerified: 30, qaCloneStatus: status, formalScansConsumed: 0, pending: ['coordinator current CI', 'actual opposite-family review', 'final Astra/coordinator disposition', 'publication and signed merge authority', 'owner acceptance/deployment separately'] };
await fs.writeFile(join(root, 'qa-results.json'), JSON.stringify(qaResult, null, 2) + '\n');
const entries = [];
async function scan(path) {
  for (const item of await fs.readdir(path, { withFileTypes: true })) {
    const absolute = join(path, item.name);
    if (item.isDirectory()) await scan(absolute);
    else if (item.isFile()) { const bytes = await fs.readFile(absolute); entries.push({ path: relative(root, absolute).replaceAll('\\', '/'), bytes: bytes.length, sha256: hash(bytes) }); }
  }
}
for (const directory of ['raw', 'drivers', 'sources']) await scan(join(root, directory));
for (const name of ['README.md', 'qa-original.md.txt', 'qa-results.json', 'source-build-binding.json', 'successor-rebind.json']) { const bytes = await fs.readFile(join(root, name)); entries.push({ path: name, bytes: bytes.length, sha256: hash(bytes) }); }
entries.sort((a, b) => a.path.localeCompare(b.path));
const manifest = { schema: 1, issue: 618, packet: 'independent-qa618', sealedAt: new Date().toISOString(), executionHead: binding.candidate, target: binding.target, publicationSourceHead: successor.publicationSourceHead, planSha256: planHash, reportSha256: hash(report), qaVerdict: 'PASS', byteSemantics: 'SHA-256 over exact local file bytes; preserve raw JSON/logs/drivers and .md.txt original', fixturePolicy: 'live scratch fixtures excluded from publication manifest; sealed final-fixture-inventory and supplemental-final-fixture-inventory retain all physical file bytes and identities; do not follow or publish scratch junctions', files: entries };
const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
await fs.writeFile(join(root, 'manifest.json'), manifestBytes);
await fs.writeFile(join(root, 'manifest.sha256.txt'), hash(manifestBytes) + '  manifest.json\n');
for (const entry of entries) { const bytes = await fs.readFile(join(root, entry.path)); assert.equal(bytes.length, entry.bytes); assert.equal(hash(bytes), entry.sha256, entry.path); }
console.log(JSON.stringify({ verdict: qaResult.verdict, executionHead: qaResult.executionHead, publicationSourceHead: qaResult.publicationSourceHead, workers: workers.length, native: qaResult.native, sealedFiles: entries.length, reportSha256: hash(report), manifestSha256: hash(manifestBytes), manifestVerified: true }));
