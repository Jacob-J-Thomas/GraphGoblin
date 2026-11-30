import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile, readdir, mkdir, lstat } from 'node:fs/promises';
import { join, resolve, relative, sep } from 'node:path';
import { spawnSync } from 'node:child_process';

const [repo, workspace, packet] = process.argv.slice(2);
const source = '418e6f81373de4af7bf3b0aec25191279ee5b1b8';
const metadata = 'c79f6531353186ec70fc5a0161b72d1c7d3ef11d';
const target = '920cf13e136ca3b4232500a7962a3b060a59f872';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => {
  const result = spawnSync('git', args, { cwd: repo, maxBuffer: 32 * 1024 * 1024 });
  if (result.status !== 0) throw new Error(result.stderr.toString());
  return result.stdout;
};
async function files(root, current = root) {
  const result = [];
  for (const entry of await readdir(current, { withFileTypes: true })) {
    const path = join(current, entry.name);
    assert(!entry.isSymbolicLink() && !(await lstat(path)).isSymbolicLink(), `Refusing link: ${path}`);
    if (entry.isDirectory()) result.push(...await files(root, path));
    else { assert(entry.isFile(), `Not a regular file: ${path}`); result.push(relative(root, path).split(sep).join('/')); }
  }
  return result.sort();
}
const mappings = [];
const packets = [];
for (const name of ['plan', 'execution']) {
  const root = join(workspace, `qa601-${name}`);
  const inventory = await files(root);
  const checksums = (await readFile(join(root, 'SHA256SUMS.txt'), 'utf8')).trim().split(/\r?\n/).map((line) => {
    const match = /^([0-9a-f]{64})  (.+)$/.exec(line);
    assert(match, `Malformed checksum line: ${line}`);
    return { sha256: match[1], path: match[2] };
  });
  assert.equal(inventory.length, checksums.length + 1, 'Unexpected unsealed file');
  for (const entry of checksums) assert.equal(sha(await readFile(join(root, entry.path))), entry.sha256, entry.path);
  for (const sourceRelative of inventory) {
    const bytes = await readFile(join(root, sourceRelative));
    const renamed = sourceRelative.endsWith('.md') ? sourceRelative + '.txt' : sourceRelative;
    const copiedRelative = `raw/${name}/${renamed}`;
    const destination = resolve(packet, copiedRelative);
    assert(destination.startsWith(resolve(packet) + sep), destination);
    await mkdir(resolve(destination, '..'), { recursive: true });
    await writeFile(destination, bytes, { flag: 'wx' });
    assert.equal(sha(await readFile(destination)), sha(bytes));
    mappings.push({ sourceRoot: `qa601-${name}`, sourceRelative, copiedRelative, bytes: bytes.length, sha256: sha(bytes), markdownRenamedOnly: renamed !== sourceRelative });
  }
  packets.push({ name, filesCopied: inventory.length, originalChecksumEntries: checksums.length, sourceSha256sums: sha(await readFile(join(root, 'SHA256SUMS.txt'))) });
}
const pins = [
  ['raw/plan/acceptance-plan.md.txt', '6cd5f7bb449c741e2dca2624cf46f2c453ae56739f4d119362e02ae2869d9526'],
  ['raw/execution/report.md.txt', '4b43c35a3e05f2f3435627f5ca95c6644c8881dbebd3342d3ceec6472334f6e0'],
  ['raw/execution/manifest.json', '946cc8cc7a07340bdcdca623f7d24717e760ff0430e55169063a4eb51ba1d94c'],
];
for (const [path, expected] of pins) assert.equal(sha(await readFile(join(packet, path))), expected, path);
const ownPaths = git('diff', '--name-only', `${source}^`, source).toString().trim().split('\n');
const bindings = ownPaths.map((path) => {
  const atSource = git('show', `${source}:${path}`);
  const atMetadata = git('show', `${metadata}:${path}`);
  assert(atSource.equals(atMetadata), `Metadata successor changed source: ${path}`);
  return { path, sourceBlob: git('rev-parse', `${source}:${path}`).toString().trim(), metadataBlob: git('rev-parse', `${metadata}:${path}`).toString().trim(), sha256: sha(atSource) };
});
const result = {
  publicationPreparedAtUtc: new Date().toISOString(),
  historicalQaSealedAtUtc: JSON.parse(await readFile(join(packet, 'raw/execution/manifest.json'), 'utf8')).sealedAtUtc,
  source, metadataSuccessor: metadata, qaTarget: 'c910c30f1cc91b7c52915bc4c25d9e45d4853fa4', incomingMain: target,
  sourceBindings: bindings,
  authorPacketTree: git('rev-parse', `${metadata}:docs/qa/2026-11-29-windows-runtime-601`).toString().trim(),
  sourcePackets: packets, fileCopies: mappings,
  linkPolicy: 'Regular files copied only; no source or destination symlink/junction traversed; archived fixture zip retained opaquely, never extracted.',
  reportDisposition: 'Independent QA PASS for WMI/history at source; libsql INCONCLUSIVE/open; no replay/formal scan/CI/merge/deployment claim.',
};
await writeFile(join(packet, 'copy-mapping.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ copiedFiles: mappings.length, packets, pinsVerified: pins.length, sourceBindingsVerified: bindings.length }, null, 2));
