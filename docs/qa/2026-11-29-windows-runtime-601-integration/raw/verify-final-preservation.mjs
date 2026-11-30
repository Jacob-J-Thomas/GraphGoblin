import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const [repo, workspace, output] = process.argv.slice(2);
const source = '418e6f81373de4af7bf3b0aec25191279ee5b1b8';
const base = 'c910c30f1cc91b7c52915bc4c25d9e45d4853fa4';
const target = '920cf13e136ca3b4232500a7962a3b060a59f872';
const metadata = 'c79f6531353186ec70fc5a0161b72d1c7d3ef11d';
const publication = '72f7c464d60065666561d55cb3ac030eb2f55128';
const git = (...args) => {
  const result = spawnSync('git', args, { cwd: repo, maxBuffer: 32 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return result.stdout;
};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const incomingPaths = git('diff', '--name-only', base, target).toString().trim().split('\n').filter((path) => path !== 'CHANGELOG.md');
const incoming = incomingPaths.map((path) => {
  const expected = git('rev-parse', `${target}:${path}`).toString().trim();
  const actual = git('rev-parse', `HEAD:${path}`).toString().trim();
  assert.equal(actual, expected, path);
  return { path, unchangedIncomingBlob: actual };
});
const own = git('diff', '--name-only', `${source}^`, source).toString().trim().split('\n').filter((path) => path !== 'CHANGELOG.md').map((path) => {
  const expected = git('rev-parse', `${source}:${path}`).toString().trim();
  const actual = git('rev-parse', `HEAD:${path}`).toString().trim();
  assert.equal(actual, expected, path);
  return { path, unchangedOwnBlob: actual };
});
const artifactTrees = [
  ['docs/qa/2026-11-29-windows-runtime-601', metadata],
  ['docs/qa/2026-11-29-windows-runtime-601-independent', publication],
].map(([path, reference]) => {
  const before = git('rev-parse', `${reference}:${path}`).toString().trim();
  const after = git('rev-parse', `HEAD:${path}`).toString().trim();
  assert.equal(after, before, path);
  return { path, reference, unchangedTree: after };
});
const packet = 'docs/qa/2026-11-29-windows-runtime-601-independent';
const mapping = JSON.parse(readFileSync(repo + '/' + packet + '/copy-mapping.json', 'utf8'));
for (const file of mapping.fileCopies) {
  assert.equal(sha(readFileSync(workspace + '/' + file.sourceRoot + '/' + file.sourceRelative)), file.sha256, 'Source original drift: ' + file.sourceRelative);
  assert.equal(sha(git('show', `HEAD:${packet}/${file.copiedRelative}`)), file.sha256, 'Copied original drift: ' + file.copiedRelative);
}
const manifests = artifactTrees.map(({ path }) => ({ path: path + '/MANIFEST.json', sha256: sha(git('show', `HEAD:${path}/MANIFEST.json`)) }));
const result = { verifiedAtUtc: new Date().toISOString(), integrationMerge: git('rev-parse', 'HEAD').toString().trim(), target, unchangedIncomingPaths: incoming.length, incoming, unchangedOwnPaths: own.length, own, artifactTrees, originalQaCopiesAndSourcesUnchanged: mapping.fileCopies.length, manifests, noBehavioralReplay: true, noFormalScan: true, libsql: 'INCONCLUSIVE; issue601 remains open' };
writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ unchangedIncomingPaths: incoming.length, unchangedOwnPaths: own.length, unchangedArtifactTrees: artifactTrees.length, originalQaCopiesAndSourcesUnchanged: mapping.fileCopies.length, manifests }, null, 2));
