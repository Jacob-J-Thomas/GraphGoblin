// Test-owned, failure-only diagnostics. Never return raw helper output, paths or environment values.
import { createHash } from 'node:crypto';
import { readFile, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

const files = [
  ['helper', 'apps/api/dist/instance-identity.js'],
  ['configuration', 'apps/api/dist/config.js'],
  ['canonical-path', 'apps/api/dist/canonical-path.js'],
  ['entry-guard', 'apps/api/dist/entry-point.js'],
  ['store-lock', 'apps/api/dist/data-dir-lock.js'],
  ['owner-publication', 'apps/api/dist/owner-record-publication.js'],
  ['startup-cleanup', 'apps/api/dist/startup-cleanup.js'],
  ['process-identity', 'apps/api/dist/windows-process-identity.js'],
  ['gateway-entry', 'apps/api/dist/main.js'],
  ['windows-log-guard', 'apps/api/dist/windows-log/guard.js'],
  ['web-shell', 'apps/web/dist/index.html'],
  ['goblin-shell', 'apps/web/dist-goblin/index.html'],
  ['api-package', 'apps/api/package.json'],
  ['root-package', 'package.json'],
];
const packages = [
  '@graphgoblin/contracts',
  '@graphgoblin/infrastructure',
  'zod',
  '@libsql/client',
  '@libsql/win32-x64-msvc',
  'drizzle-orm',
];
const codes = [
  'ERR_MODULE_NOT_FOUND',
  'MODULE_NOT_FOUND',
  'ERR_PACKAGE_PATH_NOT_EXPORTED',
  'ERR_PACKAGE_IMPORT_NOT_DEFINED',
  'ERR_INVALID_PACKAGE_CONFIG',
  'ERR_INVALID_MODULE_SPECIFIER',
  'ERR_UNSUPPORTED_DIR_IMPORT',
  'ERR_UNKNOWN_FILE_EXTENSION',
  'ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING',
  'ERR_DLOPEN_FAILED',
  'ERR_REQUIRE_ESM',
];
const normalized = (value) => value.replaceAll('\\', '/').toLowerCase();
const inside = (base, path) => {
  const name = relative(base, path);
  return !isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`);
};

export function classifyHelperProbe(stdout, stderr, error, fixtureRoot) {
  const out = Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout ?? '');
  const err = Buffer.isBuffer(stderr) ? stderr : Buffer.from(stderr ?? '');
  const text = err.toString('utf8');
  let code = codes.find((value) => new RegExp(`\\b${value}\\b`).test(text));
  let phase =
    code === 'ERR_DLOPEN_FAILED' ? 'native-module' : code ? 'module-resolution' : 'unknown';
  if (!code && /(?:^|\n)SyntaxError:/.test(text)) {
    code = 'SYNTAX_ERROR';
    phase = 'parse';
  }
  if (
    !code &&
    text.includes('Launcher configuration is invalid. Check the configured GG_* overrides.')
  ) {
    code = 'HELPER_CONFIGURATION_REFUSED';
    phase = 'configuration';
  }
  if (error?.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    code = 'PROBE_OUTPUT_CAP';
    phase = 'output-cap';
  } else if (error?.killed === true) {
    code = 'PROBE_TIMEOUT';
    phase = 'timeout';
  } else if (!error) {
    code = 'PROBE_EXIT_ZERO';
    phase = 'completed';
  }
  code ??= 'UNCLASSIFIED';
  const source =
    files.find(([, path]) =>
      [join(fixtureRoot, path), pathToFileURL(join(fixtureRoot, path)).href].some((value) =>
        normalized(text).includes(normalized(value)),
      ),
    )?.[0] ?? 'unrecognized';
  const missing = /Cannot find module ['"]([^'"]+)['"]/.exec(text)?.[1];
  const missingSource = missing
    ? (files.find(([, path]) =>
        [join(fixtureRoot, path), pathToFileURL(join(fixtureRoot, path)).href].some(
          (value) => normalized(missing) === normalized(value),
        ),
      )?.[0] ?? 'unrecognized')
    : 'unrecognized';
  const dependency =
    packages.find(
      (name) =>
        text.includes(`Cannot find package '${name}'`) ||
        text.includes(`Cannot find module '${name}'`),
    ) ?? 'unrecognized';
  return {
    phase,
    code,
    source,
    missingSource,
    dependency,
    exitCode:
      Number.isSafeInteger(error?.code) && error.code >= -2147483648 && error.code <= 2147483647
        ? error.code
        : error
          ? null
          : 0,
    stdoutBytes: out.length,
    stderrBytes: err.length,
  };
}

async function fileState(root, path) {
  try {
    const bytes = await readFile(join(root, path));
    const text = bytes.toString('utf8');
    return {
      state: 'present',
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      crlf: (text.match(/\r\n/g) ?? []).length,
      lfOnly: (text.match(/(?<!\r)\n/g) ?? []).length,
      utf8Bom: bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])),
      protocol2Marker: path.endsWith('instance-identity.js')
        ? text.includes('export const INSTANCE_PROTOCOL = 2;')
        : null,
      defaultMarker: path.endsWith('/config.js') ? text.includes("model: 'gpt-6-luna'") : null,
    };
  } catch (error) {
    return { state: error.code === 'ENOENT' ? 'absent' : 'unavailable' };
  }
}

async function packageState(root, path, expectedName) {
  try {
    const value = JSON.parse(await readFile(join(root, path), 'utf8'));
    return {
      state: 'present',
      expectedName: value.name === expectedName,
      esm: value.type === 'module',
      imports: Object.keys(value.imports ?? {}).length,
      exports: Object.keys(value.exports ?? {}).length,
      npmAliases: Object.values({
        ...value.dependencies,
        ...value.devDependencies,
        ...value.optionalDependencies,
      }).filter((entry) => typeof entry === 'string' && entry.startsWith('npm:')).length,
    };
  } catch (error) {
    return { state: error.code === 'ENOENT' ? 'absent' : 'unavailable' };
  }
}

async function lookupState(sourceRoot, fixtureRoot, path, name, entry) {
  const describe = async (root) => {
    try {
      return {
        state: 'present',
        target: await realpath(join(root, path)),
        package: await packageState(root, join(path, 'package.json'), name),
        entry: await fileState(root, join(path, entry)),
      };
    } catch (error) {
      return { state: error.code === 'ENOENT' ? 'absent' : 'unavailable' };
    }
  };
  const original = await describe(sourceRoot),
    copy = await describe(fixtureRoot);
  const { target: originalTarget, ...originalState } = original;
  const { target: copyTarget, ...copyState } = copy;
  return {
    original: originalState,
    copy: copyState,
    sameTarget:
      original.state === 'present' && copy.state === 'present' && originalTarget === copyTarget,
  };
}

/** Fixture filtering followed by the gateway-helper fields used by ChildEnvironment. */
export function fixtureHelperEnvironment(environment, config) {
  const result = Object.fromEntries(
    Object.entries(environment)
      .filter(
        ([name]) => !name.toUpperCase().startsWith('GG_') && name.toUpperCase() !== 'JEV_API_KEY',
      )
      .map(([name, value]) => [name.toUpperCase(), value]),
  );
  for (const [name, value] of Object.entries(config.Environment))
    result[name.toUpperCase()] = value;
  Object.assign(result, {
    GG_HOST: '127.0.0.1',
    GG_PORT: String(config.Port),
    GG_DATA_DIR: config.DataDir,
    GG_WEB_DIST: join(config.Repo, 'apps/web/dist'),
  });
  result.PATH =
    dirname(config.Node) + (process.platform === 'win32' ? ';' : ':') + (result.PATH ?? '');
  return result;
}

export async function diagnoseCopiedHelper({
  execute,
  sourceRoot,
  fixtureRoot,
  config,
  environment,
  nativeError,
}) {
  const childEnv = fixtureHelperEnvironment(environment, config);
  const options = childEnv.NODE_OPTIONS ?? '';
  const envShape = {
    nodeOptions: options.length > 0,
    preload: /(?:--require|--import|--(?:experimental-)?loader|(?:^|\s)-r(?:\s|$))/.test(options),
    preserveSymlinks: options.includes('--preserve-symlinks'),
    developmentCondition: /--conditions(?:=|\s)development/.test(options),
    nodePath: Boolean(childEnv.NODE_PATH),
    nodeDebug: Boolean(childEnv.NODE_DEBUG),
    testContext:
      childEnv.NODE_TEST_CONTEXT === 'child-v8'
        ? 'child-v8'
        : childEnv.NODE_TEST_CONTEXT
          ? 'other'
          : 'unset',
    otherNodeState: Object.keys(childEnv).filter(
      (name) =>
        name.startsWith('NODE_') &&
        !['NODE_ENV', 'NODE_DEBUG'].includes(name) &&
        !(name === 'NODE_TEST_CONTEXT' && childEnv.NODE_TEST_CONTEXT === 'child-v8'),
    ).length,
    nodeEnv: ['production', 'development', 'test'].includes(childEnv.NODE_ENV)
      ? childEnv.NODE_ENV
      : childEnv.NODE_ENV
        ? 'other'
        : 'unset',
  };
  const observations = await Promise.all(
    files.map(async ([source, path]) => {
      const original = await fileState(sourceRoot, path),
        copy = await fileState(fixtureRoot, path);
      return {
        source,
        original,
        copy,
        equal:
          original.state === 'present' &&
          copy.state === 'present' &&
          original.sha256 === copy.sha256,
      };
    }),
  );
  const packageStates = await Promise.all(
    [
      ['root-package', 'package.json', 'graphgoblin'],
      ['api-package', 'apps/api/package.json', '@graphgoblin/api'],
    ].map(async ([source, path, name]) => ({
      source,
      original: await packageState(sourceRoot, path, name),
      copy: await packageState(fixtureRoot, path, name),
    })),
  );
  const lookups = await Promise.all(
    [
      [
        'api-contracts',
        'apps/api/node_modules/@graphgoblin/contracts',
        '@graphgoblin/contracts',
        'dist/index.js',
      ],
      [
        'api-infrastructure',
        'apps/api/node_modules/@graphgoblin/infrastructure',
        '@graphgoblin/infrastructure',
        'dist/sqlite/index.js',
      ],
      ['api-zod', 'apps/api/node_modules/zod', 'zod', 'index.js'],
      [
        'root-contracts',
        'node_modules/@graphgoblin/contracts',
        '@graphgoblin/contracts',
        'dist/index.js',
      ],
      [
        'root-infrastructure',
        'node_modules/@graphgoblin/infrastructure',
        '@graphgoblin/infrastructure',
        'dist/sqlite/index.js',
      ],
      ['root-zod', 'node_modules/zod', 'zod', 'index.js'],
    ].map(async ([source, path, name, entry]) => ({
      source,
      ...(await lookupState(sourceRoot, fixtureRoot, path, name, entry)),
    })),
  );
  const native =
    /enrollment check exited with code (-?\d+) after (\d+) ms of its (\d+) ms allowance; stdout (\d+) bytes, stderr (\d+) bytes/.exec(
      nativeError?.stderr ?? '',
    );
  const report = {
    source: 'copied-api-helper',
    phase: 'before-enrollment',
    runtime: /^v\d+\.\d+\.\d+$/.test(process.version) ? process.version : 'unrecognized',
    environment: envShape,
    files: observations,
    packages: packageStates,
    lookups,
    native: native
      ? {
          exitCode: Number(native[1]),
          elapsedMs: Number(native[2]),
          allowanceMs: Number(native[3]),
          stdoutBytes: Number(native[4]),
          stderrBytes: Number(native[5]),
        }
      : null,
  };
  // The known child-v8 test-runner marker is inert for this plain Node invocation. Other Node
  // customization and unowned paths are not executed by this optional reproduction. The failed native
  // assertion remains the outcome even when this diagnostic refuses or cannot complete.
  let owned = false;
  try {
    owned =
      config.Node === process.execPath &&
      config.Repo === fixtureRoot &&
      inside(await realpath(dirname(fixtureRoot)), await realpath(config.DataDir));
  } catch {
    /* closed below */
  }
  if (!owned || envShape.otherNodeState > 0)
    return {
      ...report,
      probe: {
        phase: 'preflight',
        code: owned ? 'NODE_STATE_PRESENT_NOT_EXECUTED' : 'UNOWNED_INPUT_NOT_EXECUTED',
      },
    };
  try {
    const result = await execute(
      config.Node,
      [join(fixtureRoot, 'apps/api/dist/instance-identity.js'), '--launch-enrollment'],
      {
        cwd: fixtureRoot,
        env: childEnv,
        windowsHide: true,
        timeout: 15_000,
        maxBuffer: 65_536,
        encoding: 'buffer',
      },
    );
    return {
      ...report,
      probe: classifyHelperProbe(result.stdout, result.stderr, null, fixtureRoot),
    };
  } catch (error) {
    return {
      ...report,
      probe: classifyHelperProbe(error.stdout, error.stderr, error, fixtureRoot),
    };
  }
}

/** Original native failure wins, including when optional diagnosis/reporting itself fails. */
export async function reportOnHelperFailure(action, diagnose, report) {
  try {
    return await action();
  } catch (failure) {
    try {
      await report(await diagnose(failure));
    } catch {
      try {
        await report({
          source: 'copied-api-helper',
          phase: 'diagnostic',
          probe: { code: 'DIAGNOSTIC_UNAVAILABLE' },
        });
      } catch {
        /* preserve original */
      }
    }
    throw failure;
  }
}
