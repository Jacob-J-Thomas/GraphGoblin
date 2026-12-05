import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  assessPositiveResetChild,
  inspectWitnesses,
  sanitizedChildEnvironment,
  validateIssue611Admission,
} from './verify-native-candidate.v2.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function owned(t) {
  const root = await mkdtemp(join(tmpdir(), 'graphgoblin-611-verifier-test-'));
  t.after(async () => rm(root, { recursive: true, force: true }));
  return root;
}

test('positive reset verdict accepts an empty real reset TEMP', async (t) => {
  const root = await owned(t);
  const resetTemp = join(root, 'reset-temp');
  await mkdir(resetTemp);

  const result = await assessPositiveResetChild(
    { status: 0, signal: null, errorCode: null, spawnError: null, stderr: '' },
    resetTemp,
  );

  assert.equal(result.ok, true);
  assert.deepEqual(result.resetTemp, []);
});

test('positive reset verdict rejects a nonzero refusal with stderr', async (t) => {
  const root = await owned(t);
  const resetTemp = join(root, 'reset-temp');
  await mkdir(resetTemp);

  const result = await assessPositiveResetChild(
    { status: 1, signal: null, errorCode: null, spawnError: null, stderr: 'expected refusal' },
    resetTemp,
  );

  assert.equal(result.ok, false);
  assert.ok(result.failures.includes('child exit status was not zero'));
  assert.ok(result.failures.includes('child stderr was not empty'));
});

test('positive reset verdict rejects unknown files and private-copy-shaped residue', async (t) => {
  const root = await owned(t);
  const resetTemp = join(root, 'reset-temp');
  const copy = join(resetTemp, 'gg-reset-store-unexpected');
  await mkdir(copy, { recursive: true });
  await writeFile(join(resetTemp, 'not-a-known-name.bin'), 'unknown residue');
  await writeFile(join(copy, 'graphgoblin.db'), 'private-copy bytes');

  const result = await assessPositiveResetChild(
    { status: 0, signal: null, errorCode: null, spawnError: null, stderr: '' },
    resetTemp,
  );

  assert.equal(result.ok, false);
  assert.ok(result.failures.includes('reset TEMP contains residue'));
  assert.deepEqual(
    result.resetTemp.map((entry) => entry.path),
    ['gg-reset-store-unexpected', 'gg-reset-store-unexpected/graphgoblin.db', 'not-a-known-name.bin'],
  );
});

test('the source witness routine rejects changed bytes in an owned sacrificial file', async (t) => {
  const root = await owned(t);
  const witness = join(root, 'sacrificial-source.mjs');
  await writeFile(witness, 'original bytes');

  const before = await inspectWitnesses(root, { 'sacrificial-source.mjs': hash('original bytes') });
  assert.equal(before.ok, true);

  await writeFile(witness, 'changed bytes');
  const after = await inspectWitnesses(root, { 'sacrificial-source.mjs': hash('original bytes') });
  assert.equal(after.ok, false);
  assert.equal(after.failures[0].reason, 'hash mismatch');
  assert.equal(after.observed['sacrificial-source.mjs'], hash('changed bytes'));
});

test('admission validation rejects obsolete #538 FUP083 authority', () => {
  const obsoleteContract = {
    issue: 538,
    decision: 'FUP083',
    expectedHead: '14ea69842025c627f704b436727385d78e08768c',
  };
  const obsoleteAdmission = {
    state: 'ROOT_ADMITTED_ACTUAL_AUTHOR',
    decision: 'FUP083',
  };

  assert.throws(() =>
    validateIssue611Admission(
      obsoleteContract,
      obsoleteAdmission,
      Buffer.from(JSON.stringify(obsoleteContract)),
    ),
  );
});

test('child environment strips injection while preserving Git controls including empty entries', () => {
  const child = sanitizedChildEnvironment({
    GIT_CONFIG_COUNT: '',
    GIT_CONFIG_KEY_0: 'safe.directory',
    GIT_CONFIG_VALUE_0: '<bound-checkout>',
    GIT_OPTIONAL_LOCKS: '0',
    GG_DATA_DIR: 'owner-store',
    OPENAI_API_KEY: 'must-not-be-copied',
    NODE_OPTIONS: '--require injected.mjs',
    NODE_COMPILE_CACHE: 'disabled-cache-path',
    TSX_DISABLE_CACHE: '1',
    TEMP: 'inherited-temp',
    PATH: 'system-path',
  });

  assert.equal(child.GIT_CONFIG_COUNT, '');
  assert.equal(child.GIT_CONFIG_KEY_0, 'safe.directory');
  assert.equal(child.GIT_CONFIG_VALUE_0, '<bound-checkout>');
  assert.equal(child.GIT_OPTIONAL_LOCKS, '0');
  assert.equal(child.PATH, 'system-path');
  assert.equal('GG_DATA_DIR' in child, false);
  assert.equal('OPENAI_API_KEY' in child, false);
  assert.equal('NODE_OPTIONS' in child, false);
  assert.equal('NODE_COMPILE_CACHE' in child, false);
  assert.equal('TSX_DISABLE_CACHE' in child, false);
  assert.equal('TEMP' in child, false);
});
