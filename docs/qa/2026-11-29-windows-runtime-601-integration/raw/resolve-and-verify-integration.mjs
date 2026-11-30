import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
const [repo, output] = process.argv.slice(2);
const source = '418e6f81373de4af7bf3b0aec25191279ee5b1b8';
const metadata = 'c79f6531353186ec70fc5a0161b72d1c7d3ef11d';
const publication = '72f7c464d60065666561d55cb3ac030eb2f55128';
const base = 'c910c30f1cc91b7c52915bc4c25d9e45d4853fa4';
const target = '920cf13e136ca3b4232500a7962a3b060a59f872';
const git = (...args) => {
  const result = spawnSync('git', args, { cwd: repo, maxBuffer: 32 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return result.stdout;
};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
assert.deepEqual(git('diff', '--name-only', '--diff-filter=U').toString().trim().split('\n'), ['CHANGELOG.md']);
const marker = '## Unreleased\n\n';
const original = git('show', `${base}:CHANGELOG.md`).toString();
const ours = git('show', `${publication}:CHANGELOG.md`).toString();
const incoming = git('show', `${target}:CHANGELOG.md`).toString();
const start = original.indexOf(marker) + marker.length;
assert(start >= marker.length);
const prefix = original.slice(0, start);
const tail = original.slice(start);
const additions = [ours, incoming].map((text) => {
  assert(text.startsWith(prefix) && text.endsWith(tail), 'Unexpected CHANGELOG delta');
  return text.slice(start, text.length - tail.length);
});
assert(additions[0].includes('#601') && additions[1].includes('#615'));
const resolved = prefix + additions.join('') + tail;
writeFileSync(repo + '/CHANGELOG.md', resolved);
git('add', '--', 'CHANGELOG.md');
const ownPaths = git('diff', '--name-only', `${source}^`, source).toString().trim().split('\n');
const preserved = ownPaths.filter((path) => path !== 'CHANGELOG.md').map((path) => {
  const expected = git('rev-parse', `${source}:${path}`).toString().trim();
  const actual = git('rev-parse', `:${path}`).toString().trim();
  assert.equal(actual, expected, path);
  return { path, blob: actual, runtimeOrTest: path.startsWith('apps/') || path.startsWith('packages/') };
});
const tree = git('write-tree').toString().trim();
const preservedTrees = [
  ['docs/qa/2026-11-29-windows-runtime-601', metadata],
  ['docs/qa/2026-11-29-windows-runtime-601-independent', publication],
].map(([path, ref]) => {
  const expected = git('rev-parse', `${ref}:${path}`).toString().trim();
  const actual = git('rev-parse', `${tree}:${path}`).toString().trim();
  assert.equal(actual, expected, path);
  return { path, historicalRef: ref, exactTree: actual };
});
const verifiedPackets = [];
for (const packet of ['docs/qa/2026-11-29-windows-runtime-601', 'docs/qa/2026-11-29-windows-runtime-601-independent']) {
  const manifest = JSON.parse(readFileSync(repo + '/' + packet + '/MANIFEST.json', 'utf8'));
  for (const file of manifest.files) assert.equal(sha(git('show', `:${packet}/${file.path}`)), file.sha256, packet + '/' + file.path);
  verifiedPackets.push({ packet, entries: manifest.files.length, manifestSha256: sha(git('show', `:${packet}/MANIFEST.json`)) });
}
const mapping = JSON.parse(readFileSync(repo + '/docs/qa/2026-11-29-windows-runtime-601-independent/copy-mapping.json', 'utf8'));
for (const file of mapping.fileCopies) assert.equal(sha(git('show', `:docs/qa/2026-11-29-windows-runtime-601-independent/${file.copiedRelative}`)), file.sha256, file.copiedRelative);
const result = {
  verifiedAtUtc: new Date().toISOString(), source, metadataSuccessor: metadata, qaPublication: publication, base, incomingMain: target,
  onlyConflict: 'CHANGELOG.md', conflictResolution: 'Concatenate the exact #601 insertion and exact incoming #615 insertion above the unchanged base tail; no entry rewording.',
  exactChangelogInsertions: additions.map((text, i) => ({ issue: i ? 615 : 601, sha256: sha(Buffer.from(text)), bytes: Buffer.byteLength(text) })),
  preservedOwnBlobs: preserved, preservedArtifactTrees: preservedTrees, verifiedPackets,
  verifiedOriginalQaCopies: mapping.fileCopies.length,
  integrationIndexTree: tree,
  checksDeferred: 'No runtime/native/test replay or formal scan. Packet/format/docs/diff checks only; root independently reruns check:qa before publication.',
  issue601: 'Open: WMI/history implemented and independently QA-passed at unchanged source; libsql INCONCLUSIVE.',
};
writeFileSync(output, JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
