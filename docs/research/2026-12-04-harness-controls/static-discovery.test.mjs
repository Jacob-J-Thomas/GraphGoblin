import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { classify, helpSurface } from './static-discovery.mjs';
import { portableCapture } from './portable-evidence.mjs';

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

const retainedHelp = (family, args) => record(capture, family, args).stdout;
test('every retained help declaration matches the complete versioned surface inventory', () => {
  const surfaces = read('help-surfaces.v1.json').surfaces;
  assert.equal(surfaces.length, 9);
  for (const expected of surfaces) {
    assert.equal(expected.evidenceTier, 'retained-help-declarations');
    const source = record(capture, expected.family, expected.args);
    assert.equal(source.stdoutSha256, expected.stdoutSha256);
    assert.deepEqual(helpSurface(source.stdout, expected.family), {
      flags: expected.flags,
      commands: expected.commands,
    });
  }
});

for (const claim of read('help-claims.v1.json').claims) {
  for (const kind of ['flags', 'commands'])
    for (const name of claim[kind]) {
      test(`${claim.family} ${claim.args.join(' ')} ${kind} ${name}: ${claim.present ? 'advertised' : 'not declared in this capture'}`, () => {
        assert.equal(
          helpSurface(retainedHelp(claim.family, claim.args), claim.family)[kind].includes(name),
          claim.present,
        );
      });
    }
}

test('all matrix CLI flag claims have captured declarations or explicit scoped absence in the correct provider family', () => {
  const surfaces = read('help-surfaces.v1.json').surfaces;
  const negativeClaims = read('help-claims.v1.json').claims.filter((claim) => !claim.present);
  for (const row of read('capability-matrix.v1.json').rows) {
    if (!['codex', 'claude'].includes(row.harness)) continue;
    for (const name of new Set(JSON.stringify(row).match(/--[A-Za-z][A-Za-z0-9-]*/g) ?? [])) {
      const declared = surfaces.some(
        (surface) => surface.family === row.harness && surface.flags.includes(name),
      );
      const scopedAbsence = negativeClaims.some(
        (claim) =>
          claim.family === row.harness &&
          claim.flags.includes(name) &&
          !helpSurface(retainedHelp(claim.family, claim.args), claim.family).flags.includes(name),
      );
      assert.ok(declared || scopedAbsence, `${row.id}: ${name}`);
    }
  }
});

test('all CLI flag names in the README and ADR have retained declarations or explicit research-runner scope', () => {
  const surfaces = read('help-surfaces.v1.json').surfaces;
  const ownFlags = new Set(['--test', '--codex', '--claude', '--scratch']);
  for (const path of [
    'README.md',
    '../../decisions/ADR-0096-proposed-harness-capability-policy.md',
  ]) {
    const text = readFileSync(new URL(path, import.meta.url), 'utf8');
    for (const name of new Set(text.match(/--[A-Za-z][A-Za-z0-9-]*/g) ?? []))
      assert.ok(
        ownFlags.has(name) || surfaces.some((surface) => surface.flags.includes(name)),
        `${path}: ${name}`,
      );
    assert.doesNotMatch(text, /(?:does not advertise|help omits)[^\n.]*--setting-sources/);
  }
});

test('B1 prose affirms both retained setting-sources declarations without a fabricated discrepancy', () => {
  const readme = readFileSync(new URL('README.md', import.meta.url), 'utf8');
  const adr = readFileSync(
    new URL('../../decisions/ADR-0096-proposed-harness-capability-policy.md', import.meta.url),
    'utf8',
  );
  assert.match(readme, /retained root and agents help both advertise `--setting-sources`/);
  assert.match(adr, /retained root and agents help both advertise `--setting-sources`/);
  assert.doesNotMatch(readme, /Resolve Claude[^\n]*discrepancy/);
});

test('removing required command declarations fails even when names remain in prose and usage', () => {
  for (const command of ['app-server', 'features']) {
    const input = structuredClone(capture),
      root = record(input, 'codex', ['--help']);
    root.stdout = root.stdout
      .split('\n')
      .filter((line) => !new RegExp(`^  ${command}(?: |$)`).test(line))
      .join('\n');
    root.stdout += `\nDescription mentions ${command} without declaring a command.\n`;
    assert.equal(classify(input, 'codex').state, 'unsupported-interface');
  }
});

test('prose, wrong sections, suffixes and wrapped descriptions cannot declare flags or commands', () => {
  for (const family of ['codex', 'claude']) {
    const text =
      'Usage: app-server features --config --safe-mode\nCommands:\n  app-server-extra  example\n  features-extra  example\n      app-server is prose\nOptions:\n  --config-file <path>  mentions --config\n  --safe-mode-extra    mentions --safe-mode\n          --config is wrapped prose\n          --safe-mode is wrapped prose\nArguments:\n  --config\n  --safe-mode\n';
    const parsed = helpSurface(text, family);
    for (const name of ['--config', '--safe-mode'])
      assert.equal(parsed.flags.includes(name), false);
    for (const name of ['app-server', 'features'])
      assert.equal(parsed.commands.includes(name), false);
  }
});

test('removing every required flag declaration fails despite a remaining description mention', () => {
  for (const [family, names] of [
    ['codex', ['--config']],
    [
      'claude',
      ['--tools', '--safe-mode', '--strict-mcp-config', '--plugin-dir', '--disable-slash-commands'],
    ],
  ]) {
    for (const name of names) {
      const input = structuredClone(capture),
        root = record(input, family, ['--help']);
      root.stdout = root.stdout
        .split('\n')
        .filter((line) => !helpSurface(`Options:\n${line}`, family).flags.includes(name))
        .join('\n');
      root.stdout += `\nA description still mentions ${name}.\n`;
      assert.equal(classify(input, family).state, 'unsupported-interface', name);
    }
  }
});

test('retained schema descriptions, goal methods and SDK type surface support only their stated evidence tiers', () => {
  const schemas = read('schema-description-evidence.v1.json'),
    repo = read('repository-evidence.v1.json');
  assert.equal(schemas.evidenceTier, 'retained-generated-schema');
  assert.equal(schemas.generatedBundleSha256, capture.schemaBundleSha256);
  for (const [name, row] of Object.entries(schemas.files))
    if (capture.schemaProjection[name])
      assert.equal(row.sha256, capture.schemaProjection[name].sha256);
  assert.match(schemas.files.TurnStartParams.descriptions.multiAgentMode, /@deprecated Ignored/);
  assert.match(
    schemas.files.TurnStartParams.descriptions.disabledPluginIds,
    /Replace.*Omitted\/null preserves.*clears/,
  );
  assert.deepEqual([...schemas.clientRequest.methods].sort(), [
    'thread/goal/clear',
    'thread/goal/get',
    'thread/goal/set',
  ]);
  assert.equal(repo.sdk.version, '0.160.0');
  assert.equal(repo.sdk.tier, 'installed-type-declaration');
  assert.doesNotMatch(repo.sdk.threadOptions, /^\s*disabledPluginIds\??:/m);
  for (const [path, row] of Object.entries(repo.files)) {
    assert.equal(
      createHash('sha256')
        .update(readFileSync(new URL(`../../../${path}`, import.meta.url)))
        .digest('hex'),
      row.sha256,
      path,
    );
    if (path.includes('ADR-0063')) assert.equal(row.tier, 'historical-ADR-report');
    else assert.equal(row.tier, 'repository-source');
  }
});

test('observed feature-default claims include the under-development skill discovery switch', () => {
  const features = classify(capture, 'codex').features;
  for (const name of [
    'plugins',
    'apps',
    'hooks',
    'multi_agent',
    'goals',
    'code_mode_host',
    'shell_tool',
    'view_image',
    'image_generation',
    'computer_use',
  ])
    assert.equal(features[name].enabled, true, name);
  for (const name of ['memories', 'multi_agent_v2', 'skip_host_skill_discovery'])
    assert.equal(features[name].enabled, false, name);
  assert.equal(features.skip_host_skill_discovery.stage, 'under development');
});

test('public evidence projection redacts explicit private paths without mutating original records', () => {
  const input = structuredClone(capture);
  input.executables.codex.path = 'PRIVATE/codex';
  input.records[0].stdout += ' PRIVATE/codex PRIVATE/scratch';
  const original = structuredClone(input),
    projected = portableCapture(input, [['PRIVATE/scratch', '<scratch>']]);
  assert.deepEqual(input, original);
  assert.equal(projected.executables.codex.path, '<codex-executable>');
  assert.equal(JSON.stringify(projected).includes('PRIVATE/'), false);
  assert.equal(
    projected.records[0].stdoutSha256,
    createHash('sha256').update(projected.records[0].stdout).digest('hex'),
  );
});

test('current research files, ADR and delivery notes contain no machine-specific drive paths', () => {
  const files = readdirSync(new URL('.', import.meta.url)).filter(
    (name) => !name.endsWith('.tap.txt'),
  );
  files.push(
    '../../decisions/ADR-0096-proposed-harness-capability-policy.md',
    '../../delivery/2026-12-04-712-harness-controls.md',
  );
  for (const name of files)
    assert.doesNotMatch(
      readFileSync(new URL(name, import.meta.url), 'utf8'),
      /(?:^|[^A-Za-z0-9])[A-Za-z]:[\\/]/,
      name,
    );
});
