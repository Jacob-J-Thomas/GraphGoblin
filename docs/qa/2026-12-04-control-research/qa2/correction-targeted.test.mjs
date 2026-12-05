import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const originalHead = '4ebab27179882fad4823ae587bc71afda2fe0089';
const candidate = 'fb63997a0d20990dadcda8bba98ba25c6a47f5cb';
const prefix = 'docs/research/2026-12-04-harness-controls/';
const sha = (data) => createHash('sha256').update(data).digest('hex');
const json = (path) => JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
const git = (...args) => { const result = spawnSync('git', args, { encoding: 'utf8', windowsHide: true }); assert.equal(result.status, 0); return result.stdout; };
const matrix = json(prefix + 'capability-matrix.v1.json');
const skill = matrix.rows.find((row) => row.id === 'claude-skills');

test('exact corrected candidate remains clean', () => {
  assert.equal(git('rev-parse', 'HEAD').trim(), candidate);
  assert.equal(git('status', '--porcelain').trim(), '');
});

test('original independent QA packet remains byte-identical', () => {
  const dir = resolve(process.env.QA_ORIGINAL_PACKET ?? '../qa/packet');
  const manifest = readFileSync(resolve(dir, 'SHA256SUMS.json'));
  assert.equal(sha(manifest), '3bf43448482c4d796cf8ec9ffcd4dfa52918dfcae3a57f43aaaf2b9dc112b520');
  for (const [path, hash] of Object.entries(JSON.parse(manifest).files)) assert.equal(sha(readFileSync(resolve(dir, path))), hash);
});

test('correction affects documentation/evidence only; prior matrix rows are unchanged', () => {
  const changed = git('diff', '--name-only', originalHead, candidate).trim().split('\n');
  assert.equal(changed.length, 10);
  for (const path of changed) assert.ok(path.startsWith('docs/'));
  const previous = JSON.parse(git('show', originalHead + ':' + prefix + 'capability-matrix.v1.json'));
  assert.deepEqual(matrix.rows.filter((row) => row.id !== 'claude-skills'), previous.rows.filter((row) => row.id !== 'claude-skills'));
});

test('documented selector includes states, exclusion and source-dependent aliases', () => {
  const selector = skill.documentedSelector;
  assert.equal(selector.setting, 'skillOverrides');
  assert.equal(selector.selector, 'skill-name');
  assert.deepEqual(selector.states, ['on', 'name-only', 'user-invocable-only', 'off']);
  assert.equal(selector.omittedDefault, 'on');
  assert.equal(selector.pluginSkillsAffected, false);
  assert.match(selector.offEffect, /invocation refused/);
  assert.match(selector.ordinarySettingsAliases, /skill names only/);
  assert.match(selector.managedOrSessionSettingsAliases, /only restrict/);
  assert.equal(selector.managedCanonicalNameWins, true);
});

test('session input and managed precedence stay documentary; runtime remains unqualified', () => {
  const selector = skill.documentedSelector;
  assert.deepEqual(selector.settingsPrecedence, ['managed', '--settings', 'project-local', 'project', 'user']);
  assert.equal(selector.qualification, 'documentation-only');
  assert.equal(selector.installedRuntimeTested, false);
  assert.match(skill.sessionEffect, /safe mode/);
  assert.match(skill.sessionEffect, /resume effects remain unqualified/);
  assert.match(skill.limitation, /Managed settings retain precedence/);
});

test('README and proposed ADR carry corrected selector and preserve owner decision boundary', () => {
  const readme = readFileSync(prefix + 'README.md', 'utf8');
  const adr = readFileSync('docs/decisions/ADR-0096-proposed-harness-capability-policy.md', 'utf8');
  assert.match(readme, /712-static-2/);
  assert.match(readme, /skillOverrides/);
  assert.match(readme, /Qualify documented Claude `skillOverrides` enforcement and session effects/);
  assert.match(adr, /skillOverrides/);
  assert.match(adr, /Status: proposed for owner review/);
  assert.match(adr, /No installed enforcement, safe-mode interaction or resume behavior is established/);
  assert.match(adr, /Merging this proposed research record supersedes no accepted ADR/);
});

test('prior native capture, collector, interpreter and discovery fixtures remain byte-identical', () => {
  for (const file of ['installed-capture.v1.json', 'collect.mjs', 'static-discovery.mjs', 'discovery-fixtures.v1.json', 'codex-config-shape.v1.json', 'author-tests.tap.txt']) {
    assert.equal(git('rev-parse', originalHead + ':' + prefix + file).trim(), git('rev-parse', candidate + ':' + prefix + file).trim());
  }
  const originalManifest = git('show', originalHead + ':' + prefix + 'verification.v1.json');
  assert.equal(readFileSync(prefix + 'verification.original-4ebab2717.json', 'utf8'), originalManifest);
});

test('corrected selector primary references resolve within the source register', () => {
  const sources = json(prefix + 'sources.v1.json').sources;
  assert.ok(skill.sources.includes('claude-skills-overrides'));
  assert.equal(sources['claude-skills-overrides'], 'https://code.claude.com/docs/en/skills#override-skill-visibility-from-settings');
  assert.equal(sources['claude-cli'], 'https://code.claude.com/docs/en/cli-reference');
  assert.equal(sources['claude-settings'], 'https://code.claude.com/docs/en/settings');
});
