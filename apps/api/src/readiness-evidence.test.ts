import { spawn, type ChildProcess } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, type TestContext } from 'vitest';
import type { HarnessId, HarnessPreflight, LoopIssue } from '@graphgoblin/contracts';
import { cliFailureState, readinessMessage } from '@graphgoblin/domain';
import { CodexHarness } from '@graphgoblin/adapter-codex';
import { ClaudeHarness } from '@graphgoblin/infrastructure/claude';
import { singleNodeLoop } from '@graphgoblin/engine/testing';
import { createTestApp, type TestApp } from './testing/test-app.js';

const tempNames = ['TEMP', 'TMP', 'TMPDIR'] as const;
interface ReadinessCase {
  root: string;
  app?: TestApp;
  signal: AbortSignal;
  cancel(): void;
  afterSpawn?(args: readonly string[]): void;
  children: { child: ChildProcess; closed: Promise<void>; didClose: boolean }[];
  execute(
    harness: HarnessId,
    scenario: string,
    args: readonly string[],
    cwd: string,
    stdin?: string,
  ): Promise<{ code: number | null; stdout: string; stderr: string }>;
}

/** Own real readiness work through cancellation, child close, app close and temp restoration. */
function isolatedReadinessCase(
  context: TestContext,
  body: (owned: ReadinessCase) => Promise<void>,
) {
  context.signal.throwIfAborted();
  const controller = new AbortController();
  const cancel = () => controller.abort();
  context.signal.addEventListener('abort', cancel, { once: true });
  const saved = tempNames.map((name) => process.env[name]);
  let enclosure: string | undefined;
  let owned: ReadinessCase | undefined;
  const work = (async () => {
    enclosure = await realpath(await mkdtemp(join(tmpdir(), 'gg-api-readiness-')));
    const root = join(enclosure, 'probes');
    await mkdir(root);
    await writeFile(join(enclosure, 'foreign.txt'), 'outside probe root');
    for (const name of tempNames) process.env[name] = root;
    owned = {
      root,
      signal: controller.signal,
      cancel,
      children: [],
      async execute(harness, scenario, args, cwd, stdin) {
        controller.signal.throwIfAborted();
        expect(dirname(await realpath(cwd))).toBe(root);
        controller.signal.throwIfAborted();
        const fixture = fileURLToPath(
          new URL(
            harness === 'claude'
              ? '../../../packages/infrastructure/src/claude/fixtures/readiness-cli.mjs'
              : '../../../packages/adapter-codex/src/fixtures/readiness-cli.mjs',
            import.meta.url,
          ),
        );
        const child = spawn(process.execPath, [fixture, scenario, ...args], {
          cwd,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
        let code: number | null = null;
        let error: Error | undefined;
        const entry = { child, didClose: false, closed: Promise.resolve() };
        entry.closed = new Promise<void>((resolve) =>
          child.once('close', (value) => {
            code = value;
            entry.didClose = true;
            resolve();
          }),
        );
        owned!.children.push(entry);
        child.once('error', (value) => {
          error = value;
        });
        let stdout = '',
          stderr = '';
        child.stdout.on('data', (chunk: Buffer) => {
          stdout += chunk.toString('utf8');
        });
        child.stderr.on('data', (chunk: Buffer) => {
          stderr += chunk.toString('utf8');
        });
        child.stdin.on('error', (value) => {
          error ??= value;
        });
        child.stdin.end(stdin ?? '');
        owned!.afterSpawn?.(args);
        await entry.closed;
        if (error) throw error;
        return { code, stdout, stderr };
      },
    };
    controller.signal.addEventListener(
      'abort',
      () => {
        for (const entry of owned!.children) if (!entry.didClose) entry.child.kill();
      },
      { once: true },
    );
    controller.signal.throwIfAborted();
    await body(owned);
  })();
  context.onTestFinished(async () => {
    cancel();
    const [outcome] = await Promise.allSettled([work]);
    // An unconfirmed close leaves this hook pending and its root retained.
    await Promise.all(owned?.children.map((entry) => entry.closed) ?? []);
    await owned?.app?.close();
    if (enclosure)
      expect(await readFile(join(enclosure, 'foreign.txt'), 'utf8')).toBe('outside probe root');
    expect(owned?.children.every((entry) => entry.didClose) ?? true).toBe(true);
    for (const [index, name] of tempNames.entries()) {
      if (saved[index] === undefined) delete process.env[name];
      else process.env[name] = saved[index];
    }
    context.signal.removeEventListener('abort', cancel);
    if (enclosure) await rm(enclosure, { recursive: true, force: true });
    if (context.signal.aborted && outcome.status === 'rejected') throw outcome.reason;
  });
  return work;
}

describe('CLI evidence through Settings preflight and draft validation', () => {
  it.for([
    ['auth-network', 'auth'],
    ['quota-network', 'quota'],
    ['stdout-quota-warning', 'quota'],
    ['auth-empty', 'unknown'],
    ['auth-unrecognised', 'unknown'],
    ['auth-zero-stdout', 'auth'],
    ['auth-zero-stderr', 'auth'],
    ['ready', 'ready'],
    ['auth', 'auth'],
  ] as const)(
    '%s preserves %s for both harnesses',
    { timeout: 60000 },
    ([scenario, state], context) =>
      isolatedReadinessCase(context, async (owned) => {
        const problem = (id: HarnessId) =>
          readinessMessage(
            id,
            state,
            state === 'auth' &&
              (scenario.startsWith('auth-zero') || (scenario === 'auth' && id === 'claude'))
              ? `${id === 'claude' ? 'Claude' : 'Codex'} is not signed in.`
              : undefined,
          );
        const commands: { harness: HarnessId; args: readonly string[]; stdin?: string }[] = [];
        async function executable(
          harness: HarnessId,
          args: readonly string[],
          cwd: string,
          stdin?: string,
        ) {
          commands.push({ harness, args, ...(stdin === undefined ? {} : { stdin }) });
          return owned.execute(harness, scenario, args, cwd, stdin);
        }
        const claude = new ClaudeHarness({
          platform: 'win32',
          runner: async (request) => {
            const result = await executable('claude', request.args, request.cwd, request.stdin);
            return {
              exitCode: result.code,
              stdout: result.stdout,
              timedOut: false,
              aborted: false,
              overflow: false,
              // The public process port carries bounded stderr classification, as the real runner does.
              ...(result.code !== 0 && result.stderr
                ? { failureState: cliFailureState(result.stderr) }
                : {}),
              ...(request.classifyDiagnostics &&
              /\bnot logged in\b/i.test(result.stderr.slice(-8192))
                ? { notLoggedIn: true as const }
                : {}),
            };
          },
        });
        const codex = new CodexHarness({
          codexBinary: process.execPath,
          cliRunner: async (cli, args) => {
            const result = await executable('codex', args, cli.cwd!);
            return {
              code: result.code,
              output: result.stdout + result.stderr,
              stdout: result.stdout,
            };
          },
        });
        const app = (owned.app = await createTestApp({ harnesses: { claude, codex } }));
        const settingsBefore = await app.app.inject('/settings');
        const response = await app.app.inject('/harness/preflight');
        expect(response.statusCode).toBe(200);
        const items = response.json<{ items: (HarnessPreflight & { harness: HarnessId })[] }>()
          .items;
        expect(items).toHaveLength(2);
        for (const item of items) {
          expect(item).toMatchObject({ state, ok: state === 'ready' });
          if (state === 'unknown') {
            expect(item).not.toHaveProperty('authenticated');
            expect(item.problems).toEqual([readinessMessage(item.harness, 'unknown')]);
          }
          if (state === 'auth') expect(item.problems).toEqual([problem(item.harness)]);
          if (scenario === 'ready' || scenario === 'auth')
            expect(item.authenticated).toBe(scenario === 'ready');
          if (scenario.startsWith('auth-zero')) expect(item.authenticated).toBe(false);
        }
        const preflight = await app.app.inject('/system/preflight');
        expect(preflight.statusCode).toBe(200);
        for (const id of ['claude', 'codex'] as const) {
          expect(preflight.json()).toMatchObject({
            checks: expect.arrayContaining([
              expect.objectContaining({ id: 'harness.' + id, state }),
            ]),
          });
          const definition = singleNodeLoop(`Evidence ${id}`, {
            id: 'work',
            kind: 'inference',
            label: 'Work',
            config: {
              harness: id,
              model: id === 'claude' ? 'claude-opus-5-5' : 'gpt-6-luna',
              effort: 'high',
              harnessOptions: { sandbox: 'read-only', approval: 'never' },
              prompt: { template: 'No turn' },
            },
          });
          const beforeDraft = commands.length;
          const created = await app.app.inject({
            method: 'POST',
            url: '/loops',
            payload: { definition },
          });
          expect(created.statusCode).toBe(201);
          expect(commands).toHaveLength(beforeDraft);
          const { loop } = created.json<{ loop: { id: string } }>();
          const validated = await app.app.inject({
            method: 'POST',
            url: `/loops/${loop.id}/validate`,
            payload: { definition },
          });
          expect(validated.statusCode).toBe(200);
          const issues = validated
            .json<{ issues: LoopIssue[] }>()
            .issues.filter((issue) => issue.code.startsWith('HARNESS_READINESS_'));
          if (state === 'ready') expect(issues).toEqual([]);
          else
            expect(issues).toEqual([
              expect.objectContaining({
                code: 'HARNESS_READINESS_' + state.toUpperCase(),
                nodeId: 'work',
                ...(['unknown', 'auth'].includes(state) ? { message: problem(id) } : {}),
              }),
            ]);
        }
        expect((await app.app.inject('/settings')).body).toBe(settingsBefore.body);
        expect((await app.app.inject('/runs')).json().items).toEqual([]);
        expect(
          commands.every(
            ({ args, stdin }) =>
              args.includes('--version') ||
              args.includes('--help') ||
              args.includes('status') ||
              (args.includes('--no-session-persistence') &&
                stdin !== undefined &&
                (JSON.parse(stdin.split('\n')[1]!) as { shouldQuery?: boolean }).shouldQuery ===
                  false),
          ),
        ).toBe(true);
      }),
  );
  it('cancels and joins its exact readiness child before restoring TEMP or removing its fixture', async (context) => {
    const saved = tempNames.map((name) => process.env[name]);
    let seen: ReadinessCase | undefined;
    context.onTestFinished(async () => {
      expect(tempNames.map((name) => process.env[name])).toEqual(saved);
      expect(seen?.children.every((entry) => entry.didClose)).toBe(true);
      await expect(access(seen!.root)).rejects.toMatchObject({ code: 'ENOENT' });
    });
    await isolatedReadinessCase(context, async (owned) => {
      seen = owned;
      owned.afterSpawn = (args) => {
        if (args.includes('status')) {
          expect(owned.children).toHaveLength(4);
          expect(owned.children.at(-1)!.didClose).toBe(false);
          owned.cancel();
        }
      };
      const harness = new CodexHarness({
        codexBinary: process.execPath,
        cliRunner: async (cli, args) => {
          const answer = await owned.execute('codex', 'hang', args, cli.cwd!);
          return {
            code: answer.code,
            output: answer.stdout + answer.stderr,
            stdout: answer.stdout,
          };
        },
      });
      expect((await harness.preflight()).ok).toBe(false);
      expect(owned.children).toHaveLength(4);
      expect(owned.children.every((entry) => entry.didClose)).toBe(true);
      await expect(owned.execute('codex', 'ready', ['--version'], owned.root)).rejects.toThrow();
      expect(owned.children).toHaveLength(4);
      expect(tempNames.every((name) => process.env[name] === owned.root)).toBe(true);
    });
  });
});
