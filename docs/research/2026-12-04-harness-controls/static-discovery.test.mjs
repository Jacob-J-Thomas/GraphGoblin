import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classify } from './static-discovery.mjs';

const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const capture = read('installed-capture.v1.json');
const fixtures = read('discovery-fixtures.v1.json');
const record = (input, family, args) =>
  input.records.find(
    (entry) => entry.family === family && JSON.stringify(entry.args) === JSON.stringify(args),
  );

for (const fixture of fixtures.cases) {
  test(fixture.id, () => {
    const input = structuredClone(capture);
    const version = record(input, fixture.family, ['--version']);
    const help = record(input, fixture.family, ['--help']);
    const features = record(input, 'codex', ['features', 'list']);
    switch (fixture.action) {
      case 'none':
        break;
      case 'version-error':
        version.error = fixture.value;
        version.status = null;
        version.stdout = '';
        break;
      case 'version-text':
        version.stdout = fixture.value;
        break;
      case 'version-exit':
        version.status = fixture.value;
        break;
      case 'help-exit':
        help.status = fixture.value;
        break;
      case 'missing-help':
        input.records = input.records.filter((entry) => entry !== help);
        break;
      case 'duplicate-help':
        input.records.push(structuredClone(help));
        break;
      case 'remove-control':
        help.stdout = help.stdout.replaceAll(fixture.value, '[removed]');
        break;
      case 'malformed-features':
        features.stdout = 'not a feature table\n';
        break;
      case 'duplicate-features':
        features.stdout += features.stdout.split('\n')[0] + '\n';
        break;
      case 'missing-feature':
        features.stdout = features.stdout
          .split('\n')
          .filter((line) => !line.startsWith('plugins '))
          .join('\n');
        break;
      default:
        throw new Error('Unknown fixture action');
    }
    const actual = classify(input, fixture.family);
    assert.equal(actual.state, fixture.expected);
    assert.equal(actual.qualification, 'static-interface-only');
    assert.equal(Object.hasOwn(actual, 'authenticated'), false);
    assert.equal(Object.hasOwn(actual, 'ready'), false);
  });
}

test('retained command string hashes and actual installed classifications agree', () => {
  const hash = (text) => createHash('sha256').update(text).digest('hex');
  for (const entry of capture.records) {
    assert.equal(hash(entry.stdout), entry.stdoutSha256);
    assert.equal(hash(entry.stderr), entry.stderrSha256);
  }
  for (const family of ['codex', 'claude'])
    assert.deepEqual(classify(capture, family), capture.discovery[family]);
});

test('malformed container and unknown family never claim installed', () => {
  assert.equal(classify({}, 'codex').state, 'malformed');
  assert.equal(classify({ records: null }, 'claude').state, 'malformed');
  assert.throws(() => classify(capture, 'unsupported'), /Unknown research harness/);
});

test('feature rows cannot change the object prototype', () => {
  const input = structuredClone(capture);
  record(input, 'codex', ['features', 'list']).stdout += '__proto__ stable false\n';
  const actual = classify(input, 'codex');
  assert.equal(actual.state, 'installed');
  assert.equal(Object.hasOwn(actual.features, '__proto__'), true);
  assert.equal(Object.getPrototypeOf(actual.features), Object.prototype);
});

test('matrix covers every requested category per provider and complete row contracts', () => {
  const matrix = read('capability-matrix.v1.json');
  const sources = read('sources.v1.json').sources;
  assert.equal(matrix.rows.length, 22);
  assert.equal(new Set(matrix.rows.map((row) => row.id)).size, matrix.rows.length);
  for (const family of ['codex', 'claude']) {
    for (const category of [
      'plugins',
      'skills',
      'mcp',
      'instructions',
      'memories',
      'hooks',
      'apps',
      'subagents',
      'goals',
      'builtins',
    ])
      assert.equal(
        matrix.rows.filter((row) => row.harness === family && row.category === category).length,
        1,
      );
  }
  for (const row of matrix.rows) {
    for (const field of [
      'interface',
      'granularity',
      'observedDefault',
      'shippedGraphGoblin',
      'proposedDefault',
      'identity',
      'sessionEffect',
      'limitation',
    ])
      assert.ok(typeof row[field] === 'string' && row[field].length > 0, `${row.id}.${field}`);
    for (const source of row.sources)
      assert.ok(sources[source]?.startsWith('https://'), `${row.id} source ${source}`);
    for (const path of row.repositoryEvidence ?? [])
      assert.ok(existsSync(new URL(path, import.meta.url)), path);
  }
});

test('schema projection retains ownership and candidate controls without calling methods', () => {
  const schemas = capture.schemaProjection;
  assert.ok(schemas.ThreadStartParams.properties.includes('selectedCapabilityRoots'));
  assert.ok(schemas.ThreadResumeParams.properties.includes('config'));
  assert.ok(schemas.TurnStartParams.properties.includes('disabledPluginIds'));
  assert.ok(schemas.SkillsListResponse.definitions.SkillMetadata.includes('pluginId'));
  assert.ok(schemas.ListMcpServerStatusResponse.definitions.McpServerStatus.includes('pluginId'));
  assert.ok(schemas.SkillsConfigWriteParams.properties.includes('path'));
  assert.ok(schemas.SkillsConfigWriteParams.properties.includes('name'));
  for (const value of Object.values(schemas)) assert.match(value.sha256, /^[a-f0-9]{64}$/);
});

test('Claude skill selector coverage preserves documented scope without claiming runtime qualification', () => {
  const row = read('capability-matrix.v1.json').rows.find((entry) => entry.id === 'claude-skills');
  const selector = row.documentedSelector;
  assert.equal(selector.setting, 'skillOverrides');
  assert.equal(selector.selector, 'skill-name');
  assert.deepEqual(selector.states, ['on', 'name-only', 'user-invocable-only', 'off']);
  assert.equal(selector.omittedDefault, 'on');
  assert.match(selector.offEffect, /invocation refused/);
  assert.equal(selector.pluginSkillsAffected, false);
  assert.match(selector.ordinarySettingsAliases, /names only/);
  assert.match(selector.managedOrSessionSettingsAliases, /only restrict/);
  assert.equal(selector.managedCanonicalNameWins, true);
  assert.deepEqual(selector.settingsPrecedence, [
    'managed',
    '--settings',
    'project-local',
    'project',
    'user',
  ]);
  assert.equal(selector.qualification, 'documentation-only');
  assert.equal(selector.installedRuntimeTested, false);
  assert.ok(row.sources.includes('claude-skills-overrides'));
  assert.ok(row.sources.includes('claude-settings'));
  assert.match(row.sessionEffect, /remain unqualified/);
  assert.match(row.interface, /--settings/);
});

test('new local Markdown links point to existing repository files', () => {
  const research = fileURLToPath(new URL('.', import.meta.url));
  const paths = [
    'README.md',
    '../../decisions/ADR-0096-proposed-harness-capability-policy.md',
    '../../delivery/2026-12-04-712-harness-controls.md',
  ];
  for (const path of paths) {
    const location = resolve(research, path);
    const text = readFileSync(location, 'utf8');
    for (const match of text.matchAll(/\]\(([^\s)]+)\)/g)) {
      if (/^https?:/.test(match[1]) || match[1].startsWith('#')) continue;
      const target = match[1].split('#')[0];
      assert.ok(existsSync(resolve(location, '..', target)), `${path}: ${target}`);
    }
  }
});
