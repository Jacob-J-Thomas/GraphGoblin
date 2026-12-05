import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Run from the candidate root, after the reviewed collector ran into the sibling QA scratch.
const packet = dirname(fileURLToPath(import.meta.url));
const qa = dirname(packet);
const prefix = 'docs/research/2026-12-04-harness-controls/';
const read = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const expected = read(prefix + 'installed-capture.v1.json');
const actualPath = process.argv[2] ? resolve(process.argv[2]) : join(qa, 'native-private-01.json');
const nativeScratch = process.argv[3] ? resolve(process.argv[3]) : join(qa, 'native-private-01');
const actual = read(actualPath);
const sha = (data) => createHash('sha256').update(data).digest('hex');
const results = [];
function check(id, action) {
  try { action(); results.push({ id, result: 'PASS' }); }
  catch (error) { results.push({ id, result: 'FAIL', error: error.message.replaceAll(resolve('.'), '<candidate>').replaceAll(qa, '<qa>') }); }
}

check('N1-native-exact-qualified-versions-and-binaries', () => {
  assert.equal(actual.node, 'v22.23.4');
  assert.equal(actual.platform, 'win32');
  for (const family of ['codex', 'claude']) {
    assert.equal(actual.discovery[family].state, 'installed');
    assert.equal(actual.discovery[family].version, expected.discovery[family].version);
    assert.equal(actual.executables[family].sha256, expected.executables[family].sha256);
  }
});
check('N2-native-evidence-integrity', () => {
  for (const row of actual.records) {
    assert.equal(row.status, 0);
    assert.equal(row.error, null);
    assert.equal(row.signal, null);
    assert.equal(sha(row.stdout), row.stdoutSha256);
    assert.equal(sha(row.stderr), row.stderrSha256);
  }
});
check('N3-independent-schema-and-feature-projections-match', () => {
  assert.deepEqual(actual.discovery, expected.discovery);
  assert.deepEqual(actual.schemaProjection, expected.schemaProjection);
  assert.equal(actual.schemaBundleSha256, expected.schemaBundleSha256);
});
check('N4-fixed-protocol-has-no-runtime-or-account-operation', () => {
  assert.equal(actual.records.length, 13);
  for (const row of actual.records) {
    assert.ok(row.args.includes('--help') || JSON.stringify(row.args) === '["--version"]' || JSON.stringify(row.args) === '["features","list"]' || row.args[0] === 'app-server' && row.args[1] === 'generate-json-schema');
  }
});

const executableArgs = ['--codex', expected.executables.codex.path, '--claude', expected.executables.claude.path];
const collector = resolve(prefix + 'collect.mjs');
const call = (args) => spawnSync(process.execPath, [collector, ...args], { encoding: 'utf8', timeout: 5000, windowsHide: true });
for (const [id, args, pattern] of [
  ['G1-reused-scratch-refused-before-launch', [...executableArgs, '--scratch', nativeScratch, '--out', join(qa, 'reuse-never-written.json')], /separate new paths/],
  ['G2-reused-output-refused-before-launch', [...executableArgs, '--scratch', join(qa, 'output-reuse-never-created'), '--out', actualPath], /separate new paths/],
  ['G3-relative-path-refused-before-launch', [...executableArgs, '--scratch', 'relative-scratch', '--out', join(qa, 'relative-never-written.json')], /absolute paths/],
  ['G4-nested-output-refused-before-launch', [...executableArgs, '--scratch', join(qa, 'nested-never-created'), '--out', join(qa, 'nested-never-created', 'capture.json')], /separate new paths/],
  ['G5-unknown-option-refused-before-launch', ['--unexpected', 'value'], /Expected unique/],
  ['G6-duplicate-option-refused-before-launch', [...executableArgs, '--codex', expected.executables.codex.path], /Expected unique/],
]) check(id, () => { const result = call(args); assert.notEqual(result.status, 0); assert.match(result.stderr, pattern); });

const publicCapture = structuredClone(actual);
publicCapture.originalCaptureSha256 = sha(readFileSync(actualPath));
publicCapture.sanitization = 'Executable paths and QA scratch paths replaced with stable placeholders; stream hashes below bind sanitized strings. Original private capture hash is retained for provenance.';
const replacements = [
  [actual.executables.codex.path, '<codex-executable>'],
  [actual.executables.claude.path, '<claude-executable>'],
  [nativeScratch, '<scratch>'],
  [nativeScratch.replaceAll('\\', '/'), '<scratch>'],
];
for (const family of ['codex', 'claude']) publicCapture.executables[family].path = `<${family}-executable>`;
for (const row of publicCapture.records) {
  for (const field of ['stdout', 'stderr']) for (const [from, to] of replacements) row[field] = row[field].replaceAll(from, to);
  row.stdoutSha256 = sha(row.stdout);
  row.stderrSha256 = sha(row.stderr);
}
writeFileSync(join(packet, 'native-static-capture.json'), JSON.stringify(publicCapture, null, 2) + '\n');

const sourceUrl = 'https://raw.githubusercontent.com/openai/codex/rust-v0.160.0/codex-rs/core/config.schema.json';
const response = await fetch(sourceUrl, { signal: AbortSignal.timeout(20000) });
const sourceBytes = Buffer.from(await response.arrayBuffer());
check('S1-version-pinned-primary-config-projection-matches', () => {
  assert.equal(response.status, 200);
  const projection = read(prefix + 'codex-config-shape.v1.json');
  assert.equal(sha(sourceBytes), projection.sourceSha256);
  const source = JSON.parse(sourceBytes);
  for (const [name, value] of Object.entries(projection.definitions)) {
    assert.deepEqual(Object.keys(source.definitions[name].properties ?? {}), value.properties);
    assert.deepEqual(source.definitions[name].additionalProperties ?? null, value.additionalProperties);
  }
});
const result = { candidate: '4ebab27179882fad4823ae587bc71afda2fe0089', node: process.version, checkedAt: new Date().toISOString(), passed: results.filter((row) => row.result === 'PASS').length, failed: results.filter((row) => row.result === 'FAIL').length, results };
writeFileSync(join(packet, 'native-and-guards-results.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.failed ? 1 : 0;
