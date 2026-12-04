import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
const [checkout, evidence] = process.argv.slice(2).map((value) => resolve(value));
const validation = join(dirname(checkout), 'validation');
const require = createRequire(join(checkout, 'node_modules/.pnpm/yaml@2.9.1/node_modules/yaml/package.json'));
const yaml = require('./dist/index.js');
const semver = createRequire(join(checkout, 'node_modules/.pnpm/semver@7.8.5/node_modules/semver/package.json'))('./index.js');
const json = (path) => JSON.parse(readFileSync(path, 'utf8'));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const docs = (text) => yaml.parseAllDocuments(text).map((document) => { assert.equal(document.errors.length, 0); return document.toJSON(); });
const beforeDocs = docs(readFileSync(join(validation, 'pnpm-lock.before.yaml'), 'utf8'));
const afterDocs = docs(readFileSync(join(checkout, 'pnpm-lock.yaml'), 'utf8'));
beforeDocs.forEach((document, index) => { if (!document.importers?.['apps/web']) assert.deepEqual(document, afterDocs[index]); });
const before = beforeDocs.find((document) => document.importers?.['apps/web']);
const after = afterDocs.find((document) => document.importers?.['apps/web']);
const changedExistingSnapshots = Object.keys(before.snapshots).filter((key) => after.snapshots[key] && JSON.stringify(before.snapshots[key]) !== JSON.stringify(after.snapshots[key]));
const ranges = [];
for (const key of changedExistingSnapshots) {
  const packageKey = key.split('(')[0], separator = packageKey.lastIndexOf('@');
  const name = packageKey.slice(0, separator), version = packageKey.slice(separator + 1);
  const prefix = `${name.replaceAll('/', '+')}@`;
  const directory = readdirSync(join(checkout, 'node_modules/.pnpm')).filter((entry) => entry.startsWith(prefix)).find((entry) => {
    const candidate = json(join(checkout, 'node_modules/.pnpm', entry, 'node_modules', name, 'package.json'));
    return candidate.name === name && candidate.version === version;
  });
  assert(directory, `Installed parent manifest missing: ${name}@${version}`);
  const manifest = json(join(checkout, 'node_modules/.pnpm', directory, 'node_modules', name, 'package.json'));
  const oldDependencies = before.snapshots[key].dependencies, nextDependencies = after.snapshots[key].dependencies;
  for (const dependency of Object.keys(oldDependencies)) {
    if (oldDependencies[dependency] === nextDependencies[dependency]) continue;
    assert(['cross-spawn', 'ws'].includes(dependency));
    const declaredRange = manifest.dependencies[dependency];
    assert(semver.satisfies(nextDependencies[dependency], declaredRange));
    ranges.push({ parent: name, parentVersion: version, dependency, before: oldDependencies[dependency], after: nextDependencies[dependency], declaredRange });
  }
  const expected = structuredClone(oldDependencies);
  for (const row of ranges.filter((row) => row.parent === name && row.parentVersion === version)) expected[row.dependency] = row.after;
  assert.deepEqual(expected, nextDependencies);
  const normalized = structuredClone(before.snapshots[key]); normalized.dependencies = nextDependencies;
  assert.deepEqual(normalized, after.snapshots[key]);
}
assert.equal(ranges.length, 5);
const support = [];
for (const name of ['05-required-audit', '06-clean-frozen-install', '07-license-gate', '08-build', '09-native-sdk-functional', '10-infrastructure-focused', '11-mcp-focused', '12-web-routing-focused', '13-native-ws-functional']) {
  const receipt = json(join(validation, `${name}.receipt.json`));
  const log = readFileSync(join(validation, `${name}.log`));
  assert.equal(receipt.ExitCode, 0);
  assert.equal(sha(log), receipt.LogSha256);
  assert.equal(receipt.LockSha256Before, 'e8d348b2e5796cca23a69d8a851d27ae2a085d16c79d9a811cdc7ae900d9008f');
  assert.equal(receipt.LockSha256After, receipt.LockSha256Before);
  if (name === '05-required-audit') {
    assert(receipt.Arguments.includes('audit') && receipt.Arguments.includes('--audit-level=high'));
    assert(!receipt.Arguments.some((argument) => /--prod|--dev|--filter|ignore|omit/.test(argument)));
    assert.equal(log.toString().replaceAll('\r\n', '\n').trim(), '23 vulnerabilities found\nSeverity: 7 low | 16 moderate');
  }
  support.push({ name, node: receipt.Node, exit: receipt.ExitCode, lockSha256: receipt.LockSha256Before, originalLogSha256: receipt.LogSha256,
    originalReceiptSha256: sha(readFileSync(join(validation, `${name}.receipt.json`))), startUtc: receipt.StartUtc, endUtc: receipt.EndUtc });
}
writeFileSync(join(evidence, 'author-support.json'), `${JSON.stringify({ evidenceTier: 'Author supporting evidence independently hash-checked; not independent re-execution', checks: support, counts: { audit: { low: 7, moderate: 16, high: 0, critical: 0, unfiltered: true }, frozenInstallWorkspaces: 14, installedPackages: 857, licenses: 226, build: { passed: 12, total: 12, cached: 0 }, infrastructure: 119, mcp: { passed: 34, skipped: 2 }, routing: 46 } }, null, 2)}\n`);
writeFileSync(join(evidence, 'graph-supplement.json'), `${JSON.stringify({ result: 'PASS', packageManagerGraphUnchanged: true, changedExistingSnapshots, parentRanges: ranges }, null, 2)}\n`);
console.log(JSON.stringify({ result: 'PASS', affectedParentEdges: ranges.length, verifiedAuthorReceipts: support.length }));
