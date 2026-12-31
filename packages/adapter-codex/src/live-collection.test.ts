import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readinessFailure } from '@graphgoblin/domain';
import { describe, expect, it } from 'vitest';
import { createCodexAdapters } from './adapters.js';
import { CodexHarness } from './harness.js';
import { controlLiveAdapters, LIVE_FIXTURE_PREFIX } from './fixtures/live-collection-setup.js';

/**
 * The live smoke suite allocates its working directory only while it runs enabled (#511). These
 * cases run Vitest itself on `src/live.test.ts` in a child process, as an ordinary run collects
 * it, with the child's TEMP/TMP/TMPDIR in a directory the case owns. Every child installs
 * `fixtures/live-collection-setup.ts`, which makes its Codex adapters test-controlled: no Codex
 * CLI, owner configuration or model request is reached, even by a live case selected by mistake.
 */

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const setupFile = fileURLToPath(new URL('./fixtures/live-collection-setup.ts', import.meta.url));
const vitestNode = pathToFileURL(createRequire(import.meta.url).resolve('vitest/node')).href;

/** The child: Vitest on the live suite with the package's own configuration and a JSON report. */
const RUNNER = [
  'const [vitest, root, setup, report, pattern] = process.argv.slice(1);',
  'const { startVitest } = await import(vitest);',
  "await startVitest(['src/live.test.ts'], { root, setupFiles: [setup], reporters: ['json'], outputFile: report, run: true, watch: false, cache: false, coverage: { enabled: false }, ...(pattern ? { testNamePattern: pattern } : {}) });",
  'process.exit();',
].join('\n');

const LIVE_CASES = [
  'passes preflight',
  'starts a session and resumes it',
  'cancel ends the CLI and the command it was running',
  'makes a canonical structured Choice with stable ids',
];

/** The parent's environment without its Vitest, coverage, live, temporary or Codex settings. */
function childEnvironment(settings: Record<string, string>): NodeJS.ProcessEnv {
  const inherited = Object.entries(process.env).filter(
    (entry): entry is [string, string] =>
      entry[1] !== undefined &&
      !/^(?:VITEST\w*|TEST|NODE_ENV|NODE_OPTIONS|NODE_V8_COVERAGE|LIVE\w*|GG_LIVE_\w+|TEMP|TMP|TMPDIR|CODEX_HOME)$/i.test(
        entry[0],
      ),
  );
  return { ...Object.fromEntries(inherited), ...settings };
}

interface Collected {
  code: number | null;
  /** Each live case's status in the child's JSON report, by title. */
  statuses: Record<string, string>;
  /** The live fixtures the controlled preflight saw while the suite ran; absent if it never ran. */
  seen?: string[];
  /** The live fixtures left in the child's temporary directory after it exited. */
  left: string[];
  /** The end of the child's own output, for failure messages. */
  log: string;
}

interface JsonReport {
  testResults: { assertionResults: { title: string; status: string }[] }[];
}

interface CollectionContext {
  signal: AbortSignal;
  onTestFinished(callback: () => void | Promise<void>): void;
}

interface ChildLaunch {
  report: string;
  pattern: string;
  options: SpawnOptions;
}

/** The fixture's async boundaries, injectable only by this test file's lifecycle controls. */
interface CollectionOperations {
  mkdtemp(prefix: string): Promise<string>;
  mkdir(path: string): Promise<void>;
  startChild(launch: ChildLaunch): ChildProcess;
  waitForClose(child: ChildProcess): Promise<number | null>;
  readFile(path: string): Promise<string>;
  readdir(path: string): Promise<string[]>;
  removeRoot(path: string): Promise<void>;
}

interface CollectionHarnessOperations {
  mkdtemp(prefix: string): Promise<string>;
  writeSentinel(path: string, contents: string): Promise<void>;
  removeRoot(path: string): Promise<void>;
}

/** Observes the controlled run's real side effects, after allocation or spawn succeeds. */
interface CollectionRunObservers {
  fixtureAllocated?(root: string): void;
  childStarted?(child: ChildProcess): void;
}

const collectionOperations: CollectionOperations = {
  mkdtemp: (prefix) => mkdtemp(prefix),
  mkdir: (path) => mkdir(path),
  startChild: ({ report, pattern, options }) =>
    spawn(
      process.execPath,
      ['--input-type=module', '-e', RUNNER, vitestNode, packageRoot, setupFile, report, pattern],
      options,
    ),
  waitForClose: (child) => new Promise((resolve) => child.once('close', (code) => resolve(code))),
  readFile: (path) => readFile(path, 'utf8'),
  readdir: (path) => readdir(path),
  removeRoot: (root) => rm(root, { recursive: true, force: true, maxRetries: 10 }),
};

const collectionHarnessOperations: CollectionHarnessOperations = {
  mkdtemp: (prefix) => mkdtemp(prefix),
  writeSentinel: (path, contents) => writeFile(path, contents),
  removeRoot: (root) => rm(root, { recursive: true, force: true, maxRetries: 10 }),
};

/**
 * Runs the child Vitest as owned work of the case: Vitest abandoning the case ends the child, and
 * the case's directory goes only after the child has closed.
 */
async function collectLive(
  context: CollectionContext,
  live: '0' | '1',
  control: { pattern?: string; preflight?: 'ready' | 'unready' } = {},
  operations: CollectionOperations = collectionOperations,
): Promise<Collected> {
  let root: string | undefined;
  let setupLifetime: Promise<void> = Promise.resolve();
  let teardown: Promise<void> | undefined;

  // Register before the first await. The whole body can still own a late root, child, or read
  // after Vitest has abandoned the test, so teardown joins that body before removing its root.
  context.onTestFinished(async () => {
    teardown ??= (async () => {
      await setupLifetime;
      if (root !== undefined) await operations.removeRoot(root);
    })();
    await teardown;
  });

  const setup = async (): Promise<Collected> => {
    context.signal.throwIfAborted();
    const allocatedRoot = await operations.mkdtemp(join(tmpdir(), 'gg-live-collection-'));
    root = allocatedRoot;
    context.signal.throwIfAborted();

    const temporary = join(allocatedRoot, 'temp');
    const record = join(allocatedRoot, 'record.json');
    const report = join(allocatedRoot, 'report.json');
    await operations.mkdir(temporary);
    context.signal.throwIfAborted();

    const child = operations.startChild({
      report,
      pattern: control.pattern ?? '',
      options: {
        cwd: packageRoot,
        env: childEnvironment({
          LIVE: live,
          TEMP: temporary,
          TMP: temporary,
          TMPDIR: temporary,
          // Never the owner's Codex configuration, even if a CLI were started by mistake.
          CODEX_HOME: join(allocatedRoot, 'unused-codex-home'),
          GG_LIVE_COLLECTION_RECORD: record,
          GG_LIVE_COLLECTION_PREFLIGHT: control.preflight ?? 'ready',
        }),
        signal: context.signal,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
        shell: false,
      },
    });
    let log = '';
    const keep = (chunk: Buffer): void => {
      log = (log + chunk.toString('utf8')).slice(-8_000);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    // An abandoned case's abort reaches the child as an error; its close still follows.
    child.on('error', (error) => keep(Buffer.from(`\n${error.message}\n`)));
    const code = await operations.waitForClose(child);
    context.signal.throwIfAborted();

    const reportText = await operations.readFile(report).catch(() => {
      throw new Error(`The child Vitest wrote no report (exit ${code}):\n${log}`);
    });
    context.signal.throwIfAborted();
    const parsed = JSON.parse(reportText) as JsonReport;
    const statuses = Object.fromEntries(
      parsed.testResults
        .flatMap((file) => file.assertionResults)
        .map((result) => [result.title, result.status]),
    );
    const seen = await operations.readFile(record).then(
      (text) => (JSON.parse(text) as { fixtures: string[] }).fixtures,
      () => undefined,
    );
    context.signal.throwIfAborted();
    const left = (await operations.readdir(temporary)).filter((name) =>
      name.startsWith(LIVE_FIXTURE_PREFIX),
    );
    context.signal.throwIfAborted();
    return { code, statuses, ...(seen ? { seen } : {}), left, log };
  };

  const body = setup();
  // Teardown observes completion, not the body's result: a failed setup still owns cleanup.
  setupLifetime = body.then(
    () => undefined,
    () => undefined,
  );
  return await body;
}

type CollectionAwait = 'mkdtemp' | 'mkdir' | 'close' | 'report' | 'record' | 'readdir';

function deferred<T = void>(): { promise: Promise<T>; resolve(value: T): void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

function controlledContext(): {
  context: CollectionContext;
  abort(): void;
  finish(): Promise<void>;
  isRegistered(): boolean;
} {
  const controller = new AbortController();
  let hook: (() => void | Promise<void>) | undefined;
  const context: CollectionContext = {
    signal: controller.signal,
    onTestFinished(callback) {
      if (hook) throw new Error('collection teardown registered more than once');
      hook = callback;
    },
  };
  return {
    context,
    abort: () => controller.abort(),
    finish: async () => {
      if (!hook) throw new Error('collection teardown was not registered');
      await hook();
    },
    isRegistered: () => hook !== undefined,
  };
}

async function waitForOperationOrAbort<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort!: () => void;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      try {
        signal.throwIfAborted();
      } catch (reason) {
        reject(reason instanceof Error ? reason : new Error('Operation aborted'));
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    return await Promise.race([operation, aborted]);
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

async function cancelCollectionAt(
  boundary: CollectionAwait,
  testContext: CollectionContext,
  harnessOperations: CollectionHarnessOperations = collectionHarnessOperations,
  observers: CollectionRunObservers = {},
): Promise<void> {
  type BodyOutcome =
    { status: 'fulfilled'; value: Collected } | { status: 'rejected'; reason: unknown };

  const gate = deferred();
  const reached = deferred();
  const closeEntered = deferred();
  const childClosed = deferred<number | null>();
  const lifecycle = controlledContext();
  let ownerDirectory: string | undefined;
  let fixtureRoot: string | undefined;
  let child: ChildProcess | undefined;
  let spawnCount = 0;
  let removeCount = 0;
  let sawClose = false;
  let finishTask: Promise<void> | undefined;
  let cleanup: Promise<void> | undefined;
  let helperLifetime: Promise<void> = Promise.resolve();
  let observerFailure: { reason: unknown } | undefined;
  const observe = (callback: () => void): void => {
    try {
      callback();
    } catch (reason) {
      observerFailure ??= { reason };
    }
  };

  testContext.onTestFinished(() => {
    cleanup ??= (async () => {
      gate.resolve(undefined);
      lifecycle.abort();
      if (lifecycle.isRegistered()) finishTask ??= lifecycle.finish();
      await helperLifetime;
      if (ownerDirectory !== undefined) {
        await harnessOperations.removeRoot(ownerDirectory);
      }
    })();
    return cleanup;
  });

  const run = async (): Promise<void> => {
    testContext.signal.throwIfAborted();
    const allocatedOwnerDirectory = await harnessOperations.mkdtemp(
      join(tmpdir(), 'gg-live-cancel-harness-'),
    );
    ownerDirectory = allocatedOwnerDirectory;
    testContext.signal.throwIfAborted();
    const sentinel = join(allocatedOwnerDirectory, 'unrelated-sibling.txt');
    await harnessOperations.writeSentinel(sentinel, 'preserve this sibling');
    testContext.signal.throwIfAborted();

    const controlledOperations: CollectionOperations = {
      mkdtemp: async () => {
        expect(lifecycle.isRegistered()).toBe(true);
        const allocatedRoot = await mkdtemp(join(allocatedOwnerDirectory, 'fixture-'));
        fixtureRoot = allocatedRoot;
        observe(() => observers.fixtureAllocated?.(allocatedRoot));
        if (boundary === 'mkdtemp') {
          reached.resolve(undefined);
          await gate.promise;
        }
        return allocatedRoot;
      },
      mkdir: async (path) => {
        await mkdir(path);
        if (boundary === 'mkdir') {
          reached.resolve(undefined);
          await gate.promise;
        }
      },
      startChild: (launch) => {
        spawnCount += 1;
        const source = [
          "import { writeFile } from 'node:fs/promises';",
          'await writeFile(process.argv[1], JSON.stringify({ testResults: [] }));',
          "if (process.argv[2] === 'hold') setInterval(() => {}, 1000);",
        ].join('\n');
        const started = spawn(
          process.execPath,
          [
            '--input-type=module',
            '-e',
            source,
            launch.report,
            boundary === 'close' ? 'hold' : 'exit',
          ],
          launch.options,
        );
        child = started;
        observe(() => observers.childStarted?.(started));
        return started;
      },
      waitForClose: (started) => {
        const closed = new Promise<number | null>((resolve) =>
          started.once('close', (code) => {
            sawClose = true;
            childClosed.resolve(code);
            resolve(code);
          }),
        );
        if (boundary !== 'close') return closed;
        closeEntered.resolve(undefined);
        return closed.then(async (code) => {
          await gate.promise;
          return code;
        });
      },
      readFile: async (path) => {
        if (boundary === 'report' && path.endsWith('report.json')) {
          const text = await readFile(path, 'utf8');
          reached.resolve(undefined);
          await gate.promise;
          return text;
        }
        if (boundary === 'record' && path.endsWith('record.json')) {
          try {
            return await readFile(path, 'utf8');
          } catch (error) {
            reached.resolve(undefined);
            await gate.promise;
            throw error;
          }
        }
        return readFile(path, 'utf8');
      },
      readdir: async (path) => {
        const names = await readdir(path);
        if (boundary === 'readdir') {
          reached.resolve(undefined);
          await gate.promise;
        }
        return names;
      },
      removeRoot: async (path) => {
        removeCount += 1;
        await rm(path, { recursive: true, force: true, maxRetries: 10 });
      },
    };

    const body = collectLive(lifecycle.context, '1', {}, controlledOperations);
    const bodyOutcome: Promise<BodyOutcome> = body.then(
      (value) => ({ status: 'fulfilled', value }),
      (reason: unknown) => ({ status: 'rejected', reason }),
    );
    const waitForFixtureBoundary = async (boundaryPromise: Promise<void>): Promise<void> => {
      const finishedBeforeBoundary = bodyOutcome.then((outcome) => {
        if (outcome.status === 'rejected') throw outcome.reason;
        throw new Error('collection completed before the controlled boundary was reached');
      });
      await waitForOperationOrAbort(
        Promise.race([boundaryPromise, finishedBeforeBoundary]),
        testContext.signal,
      );
    };

    try {
      if (boundary === 'close') {
        await waitForFixtureBoundary(closeEntered.promise);
      } else {
        await waitForFixtureBoundary(reached.promise);
      }
      // Let collectLive take ownership before surfacing an observer error.
      if (observerFailure !== undefined) throw observerFailure.reason;
      expect(lifecycle.isRegistered()).toBe(true);
      expect(fixtureRoot).toBeDefined();
      if (fixtureRoot === undefined) throw new Error('fixture root was not allocated');
      lifecycle.abort();
      finishTask = lifecycle.finish();
      const secondFinish = lifecycle.finish();
      await Promise.resolve();
      expect(removeCount).toBe(0);
      await expect(readdir(fixtureRoot)).resolves.toBeDefined();

      if (boundary === 'close') {
        await childClosed.promise;
        expect(sawClose).toBe(true);
        if (child === undefined) throw new Error('controlled child was not started');
        expect(child.exitCode !== null || child.signalCode !== null).toBe(true);
        await Promise.resolve();
        expect(removeCount).toBe(0);
      }

      gate.resolve(undefined);
      const [bodyResult] = await Promise.allSettled([bodyOutcome, finishTask, secondFinish]);
      expect(bodyResult?.status).toBe('fulfilled');
      if (bodyResult?.status === 'fulfilled') {
        expect(bodyResult.value).toMatchObject({ status: 'rejected' });
        if (bodyResult.value.status === 'rejected') {
          expect(bodyResult.value.reason).toMatchObject({ name: 'AbortError' });
        }
      }
      await Promise.all([finishTask, secondFinish]);
      expect(spawnCount).toBe(boundary === 'mkdtemp' || boundary === 'mkdir' ? 0 : 1);
      expect(removeCount).toBe(1);
      expect(await readdir(allocatedOwnerDirectory)).toEqual(['unrelated-sibling.txt']);
      expect(await readFile(sentinel, 'utf8')).toBe('preserve this sibling');
      expect(sawClose).toBe(boundary !== 'mkdtemp' && boundary !== 'mkdir');

      const traceAfterFinish = { spawnCount, removeCount };
      gate.resolve(undefined);
      await Promise.resolve();
      await Promise.resolve();
      expect({ spawnCount, removeCount }).toEqual(traceAfterFinish);
    } finally {
      gate.resolve(undefined);
      lifecycle.abort();
      if (lifecycle.isRegistered()) finishTask ??= lifecycle.finish();
      await Promise.allSettled([bodyOutcome, finishTask]);
      if (fixtureRoot !== undefined) {
        await expect(readdir(fixtureRoot)).rejects.toMatchObject({ code: 'ENOENT' });
      }
    }
  };

  const body = run();
  helperLifetime = body.then(
    () => undefined,
    () => undefined,
  );
  return await body;
}

describe('Codex live collection cancellation ownership (#663)', () => {
  it('does not allocate or spawn when cancellation is already present at entry', async () => {
    const lifecycle = controlledContext();
    lifecycle.abort();
    let allocations = 0;
    let spawns = 0;
    let removals = 0;
    const operations: CollectionOperations = {
      ...collectionOperations,
      mkdtemp: () => {
        allocations += 1;
        return Promise.resolve('unused-root');
      },
      startChild: () => {
        spawns += 1;
        throw new Error('canceled collection started a child');
      },
      removeRoot: () => {
        removals += 1;
        return Promise.resolve();
      },
    };

    await expect(collectLive(lifecycle.context, '1', {}, operations)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await lifecycle.finish();
    expect({ allocations, spawns, removals }).toEqual({ allocations: 0, spawns: 0, removals: 0 });
  });

  it('joins the cancellation helper while its initial sentinel write is still pending', async (testContext) => {
    type HelperOutcome = { status: 'fulfilled' } | { status: 'rejected'; reason: unknown };

    const lifecycle = controlledContext();
    const writeEntered = deferred();
    const releaseWrite = deferred();
    let ownerDirectory: string | undefined;
    let removeCount = 0;
    let innerAllocations = 0;
    let childStarts = 0;
    let finishTask: Promise<void> | undefined;
    let cleanup: Promise<void> | undefined;

    testContext.onTestFinished(() => {
      cleanup ??= (async () => {
        releaseWrite.resolve(undefined);
        lifecycle.abort();
        if (lifecycle.isRegistered()) finishTask ??= lifecycle.finish();
        await Promise.allSettled([finishTask]);
        if (ownerDirectory !== undefined) {
          await rm(ownerDirectory, { recursive: true, force: true, maxRetries: 10 });
        }
      })();
      return cleanup;
    });

    const helperOperations: CollectionHarnessOperations = {
      mkdtemp: async (prefix) => {
        const root = await mkdtemp(prefix);
        ownerDirectory = root;
        return root;
      },
      writeSentinel: async (path, contents) => {
        await writeFile(path, contents);
        writeEntered.resolve(undefined);
        await releaseWrite.promise;
      },
      removeRoot: async (path) => {
        removeCount += 1;
        await rm(path, { recursive: true, force: true, maxRetries: 10 });
      },
    };
    const helper = cancelCollectionAt('mkdtemp', lifecycle.context, helperOperations, {
      fixtureAllocated: () => {
        innerAllocations += 1;
      },
      childStarted: () => {
        childStarts += 1;
      },
    });
    const helperResult: Promise<HelperOutcome> = helper.then(
      () => ({ status: 'fulfilled' as const }),
      (reason: unknown) => ({ status: 'rejected' as const, reason }),
    );

    await Promise.race([
      writeEntered.promise,
      helperResult.then(() => {
        throw new Error('cancellation helper settled before its sentinel write completed');
      }),
    ]);
    expect(ownerDirectory).toBeDefined();
    if (ownerDirectory === undefined) throw new Error('cancellation helper root was not created');
    const ownerRoot = ownerDirectory;
    lifecycle.abort();
    let finishSettled = false;
    const finish = lifecycle.finish().then(() => {
      finishSettled = true;
    });
    finishTask = finish;
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(removeCount).toBe(0);
    expect(finishSettled).toBe(false);
    await expect(readFile(join(ownerRoot, 'unrelated-sibling.txt'), 'utf8')).resolves.toBe(
      'preserve this sibling',
    );

    releaseWrite.resolve(undefined);
    const outcome = await helperResult;
    expect(outcome.status).toBe('rejected');
    if (outcome.status === 'rejected') {
      expect(outcome.reason).toMatchObject({ name: 'AbortError' });
    }
    await finish;
    expect(removeCount).toBe(1);
    expect(innerAllocations, 'outer abandonment must prevent a real inner fixture allocation').toBe(
      0,
    );
    expect(childStarts, 'outer abandonment must prevent the controlled child from starting').toBe(
      0,
    );
    await expect(readdir(ownerRoot)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.for(['mkdtemp', 'mkdir', 'close', 'report', 'record', 'readdir'] as const)(
    'joins the full fixture lifetime when cancellation lands during %s',
    { timeout: 30_000 },
    async (boundary, context) => {
      let allocations = 0;
      let childStarts = 0;
      await cancelCollectionAt(boundary, context, collectionHarnessOperations, {
        fixtureAllocated: () => {
          allocations += 1;
        },
        childStarted: () => {
          childStarts += 1;
        },
      });
      expect(allocations).toBe(1);
      expect(childStarts).toBe(boundary === 'mkdtemp' || boundary === 'mkdir' ? 0 : 1);
    },
  );
});

describe('Codex live suite fixture lifecycle (#511)', () => {
  it('collects the disabled suite with every case skipped and allocates no fixture', async (context) => {
    const run = await collectLive(context, '0');
    expect(run.code, run.log).toBe(0);
    expect(run.statuses).toEqual(Object.fromEntries(LIVE_CASES.map((title) => [title, 'skipped'])));
    expect(run.seen).toBeUndefined();
    expect(run.left).toEqual([]);
  }, 120_000);

  it.for(['ready', 'unready'] as const)(
    'allocates the enabled suite fixture while a no-turn case runs and removes it after a %s preflight',
    { timeout: 120_000 },
    async (preflight, context) => {
      const run = await collectLive(context, '1', {
        // Vitest 5 joins a case's full name with " > ".
        pattern: '^Codex live smoke > passes preflight$',
        preflight,
      });
      const passed = preflight === 'ready';
      expect(run.code, run.log).toBe(passed ? 0 : 1);
      expect(run.statuses).toEqual({
        ...Object.fromEntries(LIVE_CASES.map((title) => [title, 'skipped'])),
        'passes preflight': passed ? 'passed' : 'failed',
      });
      // Exactly one fixture existed while the case ran, and none once the suite had ended.
      expect(run.seen).toEqual([expect.stringMatching(/^graphgoblin-live-/)]);
      expect(run.left).toEqual([]);
    },
  );

  it('controls the live adapters: preflight records the fixtures and every turn is refused', async (context) => {
    const root = await mkdtemp(join(tmpdir(), 'gg-live-control-'));
    context.onTestFinished(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, `${LIVE_FIXTURE_PREFIX}case`));
    await mkdir(join(root, 'unrelated'));
    const record = join(root, 'record.json');
    const original = Object.getOwnPropertyDescriptors(CodexHarness.prototype);
    const restore = controlLiveAdapters({ record, temporary: root, ready: false });
    try {
      // A fixed structured directory keeps the decider's call out of the temporary directory.
      const { harness, decider } = createCodexAdapters({
        model: 'gpt-6-luna',
        effort: 'low',
        structured: { workingDirectory: root },
      });
      expect(await harness.preflight()).toEqual(readinessFailure('codex', 'unknown'));
      expect(JSON.parse(await readFile(record, 'utf8'))).toEqual({
        fixtures: [`${LIVE_FIXTURE_PREFIX}case`],
      });
      const request = {
        workingDirectory: root,
        tools: { configured: 'inherit' as const, mcpServers: [] },
        options: { sandbox: 'read-only', approval: 'never' } as const,
        turn: { prompt: 'Controlled fixture; no provider call' },
      };
      const signal = new AbortController().signal;
      expect(() => harness.start(request, signal)).toThrow('starts no Codex turn');
      expect(() => harness.resume('thread', request, signal)).toThrow('starts no Codex turn');
      await expect(
        decider.route(
          {
            model: 'gpt-6-luna',
            effort: 'low',
            tools: { configured: 'isolated', mcpServers: [] },
            instructions: 'Controlled fixture; no provider call',
            routes: [{ id: 'ready', label: 'Ready' }],
            context: {},
          },
          signal,
        ),
      ).rejects.toThrow('starts no Codex turn');
    } finally {
      restore();
    }
    expect(Object.getOwnPropertyDescriptors(CodexHarness.prototype)).toEqual(original);
    // The passing control reports what the live case expects.
    const passing = controlLiveAdapters({ record, temporary: root, ready: true });
    try {
      expect(await createCodexAdapters().harness.preflight()).toMatchObject({
        state: 'ready',
        ok: true,
        authenticated: true,
      });
    } finally {
      passing();
    }
    expect(Object.getOwnPropertyDescriptors(CodexHarness.prototype)).toEqual(original);
  });
});
