import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Run from candidate root with its preserved private-original directory as argument 1.
// Only immutable local files, Git objects and pure static interpreter functions are used.
const candidate = '9aaf17d12f4747d6e90f170837e683ba41108bc9';
const previous = 'adfe55e8bd728ba3dbfe5eb63a1952228b611079';
const base = '75969b27929afe6341bf2c8440306a00338f2691';
const packet = dirname(fileURLToPath(import.meta.url));
const originals = resolve(process.argv[2] ?? '../private-review-correction-02');
const prefix = 'docs/research/2026-12-04-harness-controls/';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const json = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const git = (...args) => { const r = spawnSync('git', args, { windowsHide: true, maxBuffer: 10000000 }); assert.equal(r.status, 0); return r.stdout; };
const str = (...args) => git(...args).toString('utf8').trim();
const changed = str('diff', '--no-ext-diff', '--no-textconv', '--name-only', base, candidate).split('\n');
const results = [];
const check = (id, fn) => { try { fn(); results.push({ id, result: 'PASS' }); } catch { results.push({ id, result: 'FAIL' }); } };
const capture = json(prefix + 'installed-capture.v1.json');
const { helpSurface, classify } = await import(pathToFileURL(resolve(prefix + 'static-discovery.mjs')));
const { portableCapture } = await import(pathToFileURL(resolve(prefix + 'portable-evidence.mjs')));
const row = (family, args) => capture.records.find((entry) => entry.family === family && JSON.stringify(entry.args) === JSON.stringify(args));
const readme = readFileSync(prefix + 'README.md', 'utf8');
const adr = readFileSync('docs/decisions/ADR-0096-proposed-harness-capability-policy.md', 'utf8');
const delivery = readFileSync('docs/delivery/2026-12-04-712-harness-controls.md', 'utf8');
const suiteBytes = readFileSync(join(packet, 'static-81.tap.txt'));
const suiteText = suiteBytes.toString('utf8');
const suitePassed = Number(suiteText.match(/^# pass (\d+)$/m)[1]);
const suiteFailed = Number(suiteText.match(/^# fail (\d+)$/m)[1]);

check('exact-clean-candidate-and-documentation-scope', () => {
  assert.equal(str('rev-parse', 'HEAD'), candidate);
  assert.equal(str('status', '--porcelain'), '');
  assert.ok(changed.every((path) => path.startsWith('docs/')));
  assert.equal(suitePassed, 81);
  assert.equal(suiteFailed, 0);
});
check('B1-independent-positive-declarations-and-corrected-prose', () => {
  for (const args of [['--help'], ['agents', '--help']]) {
    const text = row('claude', args).stdout;
    assert.match(text, /^ {2}--setting-sources(?:\s|$)/m);
    assert.ok(helpSurface(text, 'claude').flags.includes('--setting-sources'));
  }
  for (const text of [readme, adr]) {
    assert.match(text, /retained root and agents help both advertise `--setting-sources`/);
    assert.doesNotMatch(text, /(?:does not advertise|help omits)[^\n.]*--setting-sources/);
  }
  assert.match(readme, /there is no help discrepancy to send to #619/);
});
check('B1-independent-negative-declaration-controls', () => {
  const text = row('claude', ['--help']).stdout;
  const removed = text.split('\n').filter((line) => !/^ {2}--setting-sources(?:\s|$)/.test(line)).join('\n') + '\nDescription mentions --setting-sources.\n';
  assert.equal(helpSurface(removed, 'claude').flags.includes('--setting-sources'), false);
  assert.equal(helpSurface('Commands:\n  --setting-sources-more  prose\nArguments:\n  --setting-sources\nOptions:\n          --setting-sources is wrapped prose\n', 'claude').flags.includes('--setting-sources'), false);
  for (const name of ['app-server', 'features']) {
    const input = structuredClone(capture);
    input.records.find((entry) => entry.family === 'codex' && JSON.stringify(entry.args) === '["--help"]').stdout = row('codex', ['--help']).stdout.split('\n').filter((line) => !new RegExp(`^  ${name}(?: |$)`).test(line)).join('\n') + `\nDescription mentions ${name}.\n`;
    assert.equal(classify(input, 'codex').state, 'unsupported-interface');
  }
});
check('adjacent-static-surfaces-present-without-invocation', () => {
  assert.match(row('claude', ['--help']).stdout, /^ {2}--restricted(?:\s|$)/m);
  assert.match(row('claude', ['plugin', '--help']).stdout, /^ {2}details(?:\s|$)/m);
  assert.match(row('codex', ['--help']).stdout, /^ {6}--dangerously-bypass-hook-trust(?:\s|$)/m);
  const feature = classify(capture, 'codex').features.skip_host_skill_discovery;
  assert.deepEqual(feature, { stage: 'under development', enabled: false });
  const matrix = readFileSync(prefix + 'capability-matrix.v1.json', 'utf8');
  for (const value of ['--restricted', 'plugin details', '--dangerously-bypass-hook-trust', 'skip_host_skill_discovery']) assert.ok(matrix.includes(value));
});
check('current-correction-seal-every-file-hash', () => {
  const manifest = json(prefix + 'verification.v2.json');
  for (const [path, hash] of Object.entries(manifest.files)) assert.equal(sha(readFileSync(path)), hash);
  assert.equal(manifest.checks[0].passed, 81);
  assert.equal(manifest.checks[0].failed, 0);
});
const originalManifest = json(join(originals, 'original-sha256.json'));
check('all-seventeen-private-originals-unchanged', () => {
  assert.equal(Object.keys(originalManifest.files).length, 17);
  for (const [path, hash] of Object.entries(originalManifest.files)) assert.equal(sha(readFileSync(join(originals, path))), hash);
});
check('portable-capture-exactly-derived-without-mutating-original', () => {
  const original = json(join(originals, 'research-original/installed-capture.v1.json'));
  const before = JSON.stringify(original);
  assert.deepEqual(capture, portableCapture(original));
  assert.equal(JSON.stringify(original), before);
  for (const record of capture.records) for (const stream of ['stdout', 'stderr']) assert.equal(sha(record[stream]), record[stream + 'Sha256']);
});
check('schema-description-excerpts-bind-private-original-schemas', () => {
  const schema = json(prefix + 'schema-description-evidence.v1.json');
  for (const [name, value] of Object.entries(schema.files)) {
    const bytes = readFileSync(join(originals, 'schema-original', name + '.json'));
    assert.equal(sha(bytes), value.sha256);
    const full = JSON.parse(bytes);
    assert.deepEqual(Object.keys(full.properties ?? {}), value.properties);
    for (const [field, text] of Object.entries(value.descriptions ?? {})) assert.equal(full.properties[field].description ?? null, text);
  }
  const requestBytes = readFileSync(join(originals, 'schema-original/ClientRequest.json'));
  assert.equal(sha(requestBytes), schema.clientRequest.sha256);
  const methods = new Set();
  const walk = (value) => {
    if (!value || typeof value !== 'object') return;
    for (const name of value.properties?.method?.enum ?? []) if (name.startsWith('thread/goal/')) methods.add(name);
    for (const child of Object.values(value)) if (Array.isArray(child)) child.forEach(walk); else walk(child);
  };
  walk(JSON.parse(requestBytes));
  assert.deepEqual([...methods].sort(), [...schema.clientRequest.methods].sort());
});
check('repository-excerpts-and-explicit-sdk-evidence-tier', () => {
  const evidence = json(prefix + 'repository-evidence.v1.json');
  for (const [path, value] of Object.entries(evidence.files)) {
    const bytes = readFileSync(path);
    assert.equal(sha(bytes), value.sha256);
    const excerpt = bytes.toString('utf8').split(/\r?\n/).slice(value.startLine - 1, value.endLine).join('\n');
    assert.equal(excerpt.trimEnd(), value.excerpt.trimEnd());
  }
  assert.equal(evidence.sdk.version, json('packages/adapter-codex/package.json').dependencies['@openai/codex-sdk']);
  assert.equal(evidence.sdk.tier, 'installed-type-declaration');
  assert.match(evidence.sdk.limit, /Type surface only/);
  assert.doesNotMatch(evidence.sdk.threadOptions, /^\s*disabledPluginIds\??:/m);
});
check('published-qa-dossier-remains-byte-identical', () => {
  assert.equal(str('diff', '--no-ext-diff', '--no-textconv', '--name-only', previous, candidate, '--', 'docs/qa/2026-12-04-control-research'), '');
  const root = 'docs/qa/2026-12-04-control-research/';
  const manifest = json(root + 'MANIFEST.json');
  for (const [path, hash] of Object.entries(manifest.files)) assert.equal(sha(readFileSync(root + path)), hash);
});
check('policy-and-CI-limits-retained', () => {
  assert.match(adr, /Status: proposed for owner review/);
  assert.match(adr, /ADR-0094.*ADR-0095.*existing accepted decisions/);
  assert.match(adr, /ADR-0063, ADR-0067 and ADR-0072 remain in force/);
  assert.match(delivery, /Supplied hosted CI does not show execution of the local research suite/);
  assert.match(delivery, /Formal review usage is now 1\/3/);
});

const privacy = [];
const privateCapture = json(join(originals, 'research-original/installed-capture.v1.json'));
const known = Object.values(privateCapture.executables).map((entry) => entry.path).filter(Boolean);
const profileParts = known.flatMap((path) => [...path.matchAll(/(?:[A-Za-z]:[\\/])?Users[\\/]([^\\/]+)/gi)].map((match) => match[1]));
for (const path of changed) {
  const body = readFileSync(path, 'utf8');
  const values = [body];
  if (path.endsWith('.json')) {
    const walk = (value) => { if (typeof value === 'string') values.push(value); else if (Array.isArray(value)) value.forEach(walk); else if (value && typeof value === 'object') Object.values(value).forEach(walk); };
    walk(JSON.parse(body));
  }
  for (const text of values) {
    const machineHost = [...text.matchAll(/\b(?:DESKTOP|LAPTOP)-[A-Z0-9-]{3,}\b/gi)].some((match) => match[0].toLowerCase() !== 'desktop-launcher');
    const rule = /(?<![A-Za-z])[A-Za-z]:[\\/](?!\/)/.test(text) ? 'absolute-drive-path' : machineHost ? 'machine-host' : /(?:ghp_|sk-ant-|sk-proj-)[A-Za-z0-9_-]{12,}/.test(text) ? 'credential-like-marker' : known.some((value) => text.includes(value) || text.includes(value.replaceAll('\\', '/'))) ? 'original-executable-path' : profileParts.some((value) => text.toLowerCase().includes(value.toLowerCase())) ? 'original-profile-component' : null;
    if (rule && !privacy.some((entry) => entry.path === path && entry.rule === rule)) privacy.push({ path, rule });
  }
}
results.push({ id: 'all-public-paths-including-delivery-and-qa-dossier-privacy', result: privacy.length ? 'FAIL' : 'PASS' });
const result = {
  candidate, priorReviewedCandidate: previous, integrationBase: base,
  priorAdverseReviewSha256: sha(readFileSync(join(originals, 'review-original.md.txt'))),
  disposition: results.every((entry) => entry.result === 'PASS') ? 'PASS_TARGETED_CORRECTION' : 'CHANGES_REQUIRED',
  qualification: 'Targeted static QA only; prior formal scan history retained, no provider/account/network operation',
  authorSuite: { passed: suitePassed, failed: suiteFailed, evidence: 'static-81.tap.txt', sha256: sha(suiteBytes) },
  independentControls: results,
  publicPathsScanned: changed.length,
  privateOriginalFilesVerified: Object.keys(originalManifest.files).length,
  publicPathHashes: Object.fromEntries(changed.map((path) => [path, sha(readFileSync(path))])),
  privacyFindings: privacy,
  previousQaDossierUnchanged: str('diff', '--no-ext-diff', '--no-textconv', '--name-only', previous, candidate, '--', 'docs/qa/2026-12-04-control-research') === '',
  limitations: ['Current file projection only; prior Git objects are not scrubbed by a correction commit', 'No new head CI or formal review recheck established', 'Advertised help/schema/type surfaces do not establish parser or runtime behavior'],
};
writeFileSync(join(packet, 'results.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ candidate, controls: results, publicPathsScanned: changed.length, privacyFindings: privacy }, null, 2));
process.exitCode = results.some((entry) => entry.result === 'FAIL') ? 1 : 0;
