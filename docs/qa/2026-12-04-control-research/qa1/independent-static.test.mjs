import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

// Run from the immutable candidate root. No subprocesses, accounts or provider turns.
const prefix = 'docs/research/2026-12-04-harness-controls/';
const read = (path) => JSON.parse(readFileSync(resolve(path), 'utf8'));
const original = read(prefix + 'installed-capture.v1.json');
const { classify, COMMANDS } = await import(pathToFileURL(resolve(prefix + 'static-discovery.mjs')));
const get = (input, family, args) => input.records.find((row) => row.family === family && JSON.stringify(row.args) === JSON.stringify(args));

for (const family of ['codex', 'claude']) {
  test(`${family}: retained positive is explicitly static and has no readiness or authentication claim`, () => {
    const result = classify(original, family);
    assert.equal(result.state, 'installed');
    assert.equal(result.qualification, 'static-interface-only');
    for (const key of ['ready', 'authenticated', 'healthy', 'loaded', 'authorized']) assert.equal(Object.hasOwn(result, key), false);
  });

  for (const args of COMMANDS[family]) {
    const id = `${family} ${args.join(' ')}`;
    test(`${id}: nonzero exit and terminating signal fail discovery`, () => {
      for (const change of [{ status: 17 }, { signal: 'SIGTERM' }, { error: 'ETIMEDOUT', status: null }]) {
        const input = structuredClone(original);
        Object.assign(get(input, family, args), change);
        assert.equal(classify(input, family).state, 'discovery-failed');
      }
    });
    test(`${id}: missing and duplicate records do not qualify`, () => {
      const missing = structuredClone(original);
      const target = get(missing, family, args);
      missing.records = missing.records.filter((row) => row !== target);
      assert.notEqual(classify(missing, family).state, 'installed');
      const duplicate = structuredClone(original);
      duplicate.records.push(structuredClone(get(duplicate, family, args)));
      assert.equal(classify(duplicate, family).state, 'malformed');
    });
    test(`${id}: empty/non-string stdout or malformed stderr cannot qualify`, () => {
      for (const change of [{ stdout: '' }, { stdout: ' \n\t' }, { stdout: null }, { stderr: null }]) {
        const input = structuredClone(original);
        Object.assign(get(input, family, args), change);
        assert.equal(classify(input, family).state, 'malformed');
      }
    });
  }

  test(`${family}: absent executable is not installed, and future version is not qualified`, () => {
    const missing = structuredClone(original);
    Object.assign(get(missing, family, ['--version']), { error: 'ENOENT', status: null, stdout: '' });
    assert.equal(classify(missing, family).state, 'missing');
    const future = structuredClone(original);
    get(future, family, ['--version']).stdout = family === 'codex' ? 'codex-cli 99.0.0\n' : '99.0.0 (Claude Code)\n';
    assert.equal(classify(future, family).state, 'unqualified-version');
  });
}

test('Codex: disabled feature values remain observations rather than a readiness failure', () => {
  const input = structuredClone(original);
  const features = get(input, 'codex', ['features', 'list']);
  features.stdout = features.stdout.replace(/true/g, 'false');
  const result = classify(input, 'codex');
  assert.equal(result.state, 'installed');
  for (const value of Object.values(result.features)) assert.equal(value.enabled, false);
});

test('Codex: extra columns, unknown boolean, duplicate feature and missing group fail closed', () => {
  const text = get(original, 'codex', ['features', 'list']).stdout;
  for (const mutation of [text + 'extra stable true trailing\n', text.replace(/true/, 'unknown'), text + 'plugins stable false\n', text.split('\n').filter((line) => !line.startsWith('goals ')).join('\n')]) {
    const input = structuredClone(original);
    get(input, 'codex', ['features', 'list']).stdout = mutation;
    assert.notEqual(classify(input, 'codex').state, 'installed');
  }
});

test('Evidence: every sealed candidate file and command stream matches its recorded hash', () => {
  const sha = (data) => createHash('sha256').update(data).digest('hex');
  const verification = read(prefix + 'verification.v1.json');
  for (const [path, hash] of Object.entries(verification.files)) assert.equal(sha(readFileSync(resolve(path))), hash, path);
  for (const row of original.records) {
    assert.equal(sha(row.stdout), row.stdoutSha256);
    assert.equal(sha(row.stderr), row.stderrSha256);
  }
});

test('Research policy: proposed ADR does not adopt or implement the replacement', () => {
  const adr = readFileSync('docs/decisions/ADR-0096-proposed-harness-capability-policy.md', 'utf8');
  assert.match(adr, /Status: proposed for owner review/);
  assert.match(adr, /ADR-0063, ADR-0067 and ADR-0072 remain in force/);
  assert.match(adr, /Merging this proposed research record supersedes no accepted ADR/);
  assert.match(adr, /Ollama tool-free/);
  assert.match(adr, /outer authoring session/);
  assert.match(adr, /fresh provider session/);
});

test('Research command protocol contains only explicit help/version/local feature discovery', () => {
  const allowed = (family, args) => args.includes('--help') || JSON.stringify(args) === '["--version"]' || family === 'codex' && JSON.stringify(args) === '["features","list"]';
  for (const [family, commands] of Object.entries(COMMANDS)) for (const args of commands) assert.ok(allowed(family, args));
  assert.equal(COMMANDS.codex.length, 7);
  assert.equal(COMMANDS.claude.length, 5);
});
