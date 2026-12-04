import { test } from 'vitest';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import {
  classifyHelperProbe,
  diagnoseCopiedHelper,
  fixtureHelperEnvironment,
  reportOnHelperFailure,
} from './windows-launcher-fixture-diagnostic.mjs';

const canary = 'PRIVATE_DIAGNOSTIC_CANARY';
const root = new URL('../../.tmp/', import.meta.url);

async function fixture() {
  await mkdir(root, { recursive: true });
  const base = await mkdtemp(new URL('helper-diagnostic-', root));
  const sourceRoot = join(base, 'source'),
    fixtureRoot = join(base, 'copy');
  for (const directory of [sourceRoot, fixtureRoot]) {
    await mkdir(join(directory, 'apps/api/dist'), { recursive: true });
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({
        name: 'graphgoblin',
        type: 'module',
        dependencies: { alias: `npm:${canary}` },
      }),
    );
    await writeFile(
      join(directory, 'apps/api/package.json'),
      JSON.stringify({
        name: '@graphgoblin/api',
        type: 'module',
        imports: { '#fixture': './dist/instance-identity.js' },
        exports: { '.': './dist/instance-identity.js' },
      }),
    );
  }
  const store = join(base, 'store');
  await mkdir(store);
  return {
    base,
    sourceRoot,
    fixtureRoot,
    config: {
      Repo: fixtureRoot,
      Node: process.execPath,
      DataDir: store,
      Port: 50001,
      Environment: { GG_OLLAMA_ENABLED: 'false' },
    },
    environment: {
      PATH: process.env.PATH,
      SystemRoot: process.env.SystemRoot,
      USERPROFILE: base,
      HOME: base,
      APPDATA: base,
      LOCALAPPDATA: base,
      TEMP: base,
      TMP: base,
      NODE_TEST_CONTEXT: 'child-v8',
    },
  };
}

test('the successful native action never starts optional diagnosis', async () => {
  assert.equal(
    await reportOnHelperFailure(
      async () => 42,
      () => {
        throw Error('diagnosis called');
      },
      () => {
        throw Error('report called');
      },
    ),
    42,
  );
});

test('optional diagnosis and reporting cannot replace the original native failure', async () => {
  const original = new Error('original native failure');
  const reports = [];
  await assert.rejects(
    reportOnHelperFailure(
      async () => {
        throw original;
      },
      async (error) => {
        assert.equal(error, original);
        return { phase: 'module-resolution' };
      },
      (report) => reports.push(report),
    ),
    (error) => error === original,
  );
  assert.deepEqual(reports, [{ phase: 'module-resolution' }]);
  await assert.rejects(
    reportOnHelperFailure(
      async () => {
        throw original;
      },
      () => {
        throw Error(canary);
      },
      (report) => reports.push(report),
    ),
    (error) => error === original,
  );
  assert.equal(reports.at(-1).probe.code, 'DIAGNOSTIC_UNAVAILABLE');
  await assert.rejects(
    reportOnHelperFailure(
      async () => {
        throw original;
      },
      async () => ({}),
      () => {
        throw Error(canary);
      },
    ),
    (error) => error === original,
  );
});

test.each([
  ['ERR_MODULE_NOT_FOUND', 'module-resolution'],
  ['ERR_PACKAGE_IMPORT_NOT_DEFINED', 'module-resolution'],
  ['ERR_INVALID_PACKAGE_CONFIG', 'module-resolution'],
  ['ERR_UNKNOWN_FILE_EXTENSION', 'module-resolution'],
  ['ERR_DLOPEN_FAILED', 'native-module'],
])('helper code %s is closed and does not return raw stderr', (code, phase) => {
  const stderr = Buffer.from(`Error [${code}]: ${canary}`);
  const result = classifyHelperProbe(Buffer.from(canary), stderr, { code: 1 }, '/fixture');
  assert.equal(result.code, code);
  assert.equal(result.phase, phase);
  assert.equal(result.stderrBytes, stderr.length);
  assert.equal(result.stdoutBytes, canary.length);
  assert.ok(!JSON.stringify(result).includes(canary));
});

test('known relative sources and package dependencies are allowlisted', () => {
  const fixtureRoot = join(process.cwd(), '.diagnostic-scope');
  const missing = pathToFileURL(join(fixtureRoot, 'apps/api/dist/config.js')).href;
  const importing = join(fixtureRoot, 'apps/api/dist/instance-identity.js');
  const relative = classifyHelperProbe(
    '',
    `Error [ERR_MODULE_NOT_FOUND]: Cannot find module '${missing}' imported from ${importing}`,
    { code: 1 },
    fixtureRoot,
  );
  assert.equal(relative.source, 'helper');
  assert.equal(relative.missingSource, 'configuration');
  const known = classifyHelperProbe(
    '',
    "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'zod' imported from /fixture/apps/api/dist/config.js",
    { code: 1 },
    '/fixture',
  );
  assert.equal(known.dependency, 'zod');
  const unknown = classifyHelperProbe(
    '',
    `Error [ERR_MODULE_NOT_FOUND]: Cannot find package '${canary}' imported from /${canary}/private.js`,
    { code: 1 },
    '/fixture',
  );
  assert.equal(unknown.source, 'unrecognized');
  assert.equal(unknown.dependency, 'unrecognized');
  assert.ok(!JSON.stringify(unknown).includes(canary));
});

test('parsing, configuration, timeout and output-cap outcomes stay distinct', () => {
  assert.equal(
    classifyHelperProbe('', 'SyntaxError: invalid', { code: 1 }, '/fixture').phase,
    'parse',
  );
  assert.equal(
    classifyHelperProbe(
      '',
      'Launcher configuration is invalid. Check the configured GG_* overrides.',
      { code: 1 },
      '/fixture',
    ).code,
    'HELPER_CONFIGURATION_REFUSED',
  );
  assert.equal(classifyHelperProbe('', canary, { killed: true }, '/fixture').code, 'PROBE_TIMEOUT');
  assert.equal(
    classifyHelperProbe(
      '',
      canary,
      { code: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER', killed: true },
      '/fixture',
    ).code,
    'PROBE_OUTPUT_CAP',
  );
  assert.equal(classifyHelperProbe('', canary, { code: canary }, '/fixture').code, 'UNCLASSIFIED');
  assert.equal(classifyHelperProbe('', '', null, '/fixture').code, 'PROBE_EXIT_ZERO');
});

test('environment mirrors case-insensitive launcher fields without inherited GG or Jev inputs', () => {
  const config = {
    Node: process.execPath,
    Repo: '/fixture',
    DataDir: '/fixture/store',
    Port: 50001,
    Environment: { GG_LOG_LEVEL: 'info' },
  };
  const env = fixtureHelperEnvironment(
    { Path: 'fixture-path', gg_port: canary, GG_MASTER_KEY: canary, JEV_API_KEY: canary },
    config,
  );
  assert.equal(env.GG_PORT, '50001');
  assert.equal(env.GG_LOG_LEVEL, 'info');
  assert.ok(env.PATH.endsWith('fixture-path'));
  assert.ok(!JSON.stringify(env).includes(canary));
});

test('failure inventory distinguishes LF changes, aliases, absent assets and module lookup state', async () => {
  const f = await fixture();
  await writeFile(
    join(f.sourceRoot, 'apps/api/dist/instance-identity.js'),
    'export const INSTANCE_PROTOCOL = 2;\r\n',
  );
  await writeFile(
    join(f.fixtureRoot, 'apps/api/dist/instance-identity.js'),
    'export const INSTANCE_PROTOCOL = 2;\n',
  );
  const dependency = 'apps/api/node_modules/zod';
  for (const directory of [f.sourceRoot, f.fixtureRoot]) {
    await mkdir(join(directory, dependency), { recursive: true });
    await writeFile(
      join(directory, dependency, 'package.json'),
      JSON.stringify({ name: 'zod', type: 'module' }),
    );
    await writeFile(join(directory, dependency, 'index.js'), 'export {};');
  }
  let called = false;
  const report = await diagnoseCopiedHelper({
    ...f,
    nativeError: {
      stderr:
        'enrollment check exited with code 1 after 157 ms of its 15000 ms allowance; stdout 0 bytes, stderr 964 bytes',
    },
    execute: async (_file, args, options) => {
      called = true;
      assert.equal(args[1], '--launch-enrollment');
      assert.equal(options.cwd, f.fixtureRoot);
      assert.equal(options.timeout, 15000);
      assert.equal(options.windowsHide, true);
      throw Object.assign(new Error(canary), {
        code: 1,
        stdout: Buffer.alloc(0),
        stderr: Buffer.from(
          `Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'zod' imported from ${join(f.fixtureRoot, 'apps/api/dist/config.js')}`,
        ),
      });
    },
  });
  assert.equal(called, true);
  assert.equal(report.environment.testContext, 'child-v8');
  assert.equal(report.environment.otherNodeState, 0);
  assert.equal(report.probe.dependency, 'zod');
  assert.deepEqual(report.native, {
    exitCode: 1,
    elapsedMs: 157,
    allowanceMs: 15000,
    stdoutBytes: 0,
    stderrBytes: 964,
  });
  const helper = report.files.find((entry) => entry.source === 'helper');
  assert.equal(helper.equal, false);
  assert.equal(helper.original.crlf, 1);
  assert.equal(helper.copy.lfOnly, 1);
  assert.equal(helper.copy.protocol2Marker, true);
  assert.equal(
    report.files.find((entry) => entry.source === 'windows-log-guard').copy.state,
    'absent',
  );
  assert.equal(report.packages[0].copy.npmAliases, 1);
  assert.equal(report.packages[1].copy.imports, 1);
  const lookup = report.lookups.find((entry) => entry.source === 'api-zod');
  assert.equal(lookup.original.state, 'present');
  assert.equal(lookup.copy.state, 'present');
  assert.equal(lookup.sameTarget, false);
  assert.ok(!JSON.stringify(report).includes(canary));
  assert.ok(!JSON.stringify(report).includes(f.base));
});

test('preloads and unowned stores prevent optional execution without exposing values', async () => {
  const f = await fixture();
  const execute = () => {
    throw Error('probe must not execute');
  };
  const preload = await diagnoseCopiedHelper({
    ...f,
    execute,
    environment: { ...f.environment, NODE_OPTIONS: `--require ${canary}` },
  });
  assert.equal(preload.probe.code, 'NODE_STATE_PRESENT_NOT_EXECUTED');
  assert.ok(!JSON.stringify(preload).includes(canary));
  const nodePath = await diagnoseCopiedHelper({
    ...f,
    execute,
    environment: { ...f.environment, NODE_PATH: canary },
  });
  assert.equal(nodePath.probe.code, 'NODE_STATE_PRESENT_NOT_EXECUTED');
  assert.ok(!JSON.stringify(nodePath).includes(canary));
  const unknownContext = await diagnoseCopiedHelper({
    ...f,
    execute,
    environment: { ...f.environment, NODE_TEST_CONTEXT: canary },
  });
  assert.equal(unknownContext.environment.testContext, 'other');
  assert.equal(unknownContext.probe.code, 'NODE_STATE_PRESENT_NOT_EXECUTED');
  assert.ok(!JSON.stringify(unknownContext).includes(canary));
  const unowned = await diagnoseCopiedHelper({
    ...f,
    execute,
    config: { ...f.config, DataDir: join(f.base, '..') },
  });
  assert.equal(unowned.probe.code, 'UNOWNED_INPUT_NOT_EXECUTED');
});

test('a tiny disposable helper reproduction captures bytes without forwarding its streams', async () => {
  const f = await fixture();
  const script = `process.stdout.write('${canary}');process.stderr.write('Error [ERR_MODULE_NOT_FOUND]: ${canary}');process.exitCode=1;`;
  await writeFile(join(f.fixtureRoot, 'apps/api/dist/instance-identity.js'), script);
  const report = await diagnoseCopiedHelper({ ...f, execute: promisify(execFile) });
  assert.equal(report.probe.code, 'ERR_MODULE_NOT_FOUND');
  assert.equal(report.probe.exitCode, 1);
  assert.equal(report.probe.stdoutBytes, canary.length);
  assert.ok(report.probe.stderrBytes > canary.length);
  assert.equal(
    await readFile(join(f.fixtureRoot, 'apps/api/dist/instance-identity.js'), 'utf8'),
    script,
  );
  assert.ok(!JSON.stringify(report).includes(canary));
});
