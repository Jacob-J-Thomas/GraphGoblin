import { existsSync, readdirSync } from 'node:fs';
import * as structuredFs from 'node:fs/promises';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { TOOL_FREE, type HarnessPort } from '@graphgoblin/engine';
import { FakeHarness } from '@graphgoblin/engine/testing';
import { describe, expect, it, vi } from 'vitest';
import { ReplayCodex } from './__fixtures__/replay.js';
import { CodexHarness } from './harness.js';
import { createCodexStructured } from './structured.js';

const schema = { type: 'object' };

// Inject boundary errors while retaining actual exclusive mkdir and owned cleanup.
vi.mock('node:fs/promises', { spy: true });

function useTempRoot(root: string): void {
  for (const name of ['TEMP', 'TMP', 'TMPDIR']) vi.stubEnv(name, root);
}

async function withTempRoot(
  body: (root: string, fs: typeof structuredFs) => Promise<void>,
): Promise<void> {
  const fs = await vi.importActual<typeof structuredFs>('node:fs/promises');
  const parent = await fs.realpath(tmpdir());
  const root = await fs.mkdtemp(join(parent, 'gg-structured-case-'));
  try {
    useTempRoot(root);
    await body(root, fs);
  } finally {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    // This case owns this exact fresh child; never remove a caller-selected root.
    expect(dirname(resolve(root))).toBe(resolve(parent));
    expect(basename(root)).toMatch(/^gg-structured-case-/);
    await fs.rm(root, { recursive: true, force: true });
  }
}

it('starts the fake harness under a real 226-character temp root and cleans its scratch', async () => {
  await withTempRoot(async (root, fs) => {
    let longTemp = root;
    while (longTemp.length < 226 - 21) longTemp = join(longTemp, 'segment-abcdefghij');
    longTemp = join(longTemp, 'x'.repeat(226 - longTemp.length - 1));
    expect(longTemp).toHaveLength(226);
    await fs.mkdir(longTemp, { recursive: true });
    useTempRoot(longTemp);
    const harness = new FakeHarness([{ finalText: '{}' }]);
    const start = harness.start.bind(harness);
    vi.spyOn(harness, 'start').mockImplementation((request, signal) => {
      expect(readdirSync(request.workingDirectory ?? '')).toEqual([]);
      return start(request, signal);
    });
    await expect(
      createCodexStructured(harness).complete(
        { prompt: 'p', schema, tools: TOOL_FREE },
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ value: {} });
    expect(harness.started).toHaveLength(1);
    const directory = harness.started[0]?.workingDirectory ?? '';
    expect(dirname(directory)).toBe(longTemp);
    expect(basename(directory)).toMatch(/^gg-structured-[a-f0-9]{8}$/);
    expect(directory).toHaveLength(249);
    await expect(fs.access(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await fs.readdir(longTemp)).toEqual([]);
  });
});

describe('CodexStructured', () => {
  it('runs one read-only thread with the schema and returns the parsed value', async () => {
    const harness = new FakeHarness([
      { structured: { route: 'a' }, finalText: '{"route":"a"}', usage: { inputTokens: 7 } },
    ]);
    const structured = createCodexStructured(harness, { workingDirectory: '/repo' });
    const out = await structured.complete(
      { prompt: 'p', schema, model: 'gpt-6-luna', effort: 'low', tools: TOOL_FREE },
      new AbortController().signal,
    );
    expect(out.value).toEqual({ route: 'a' });
    expect(out.usage?.inputTokens).toBe(7);
    expect(harness.started[0]).toEqual({
      workingDirectory: '/repo',
      model: 'gpt-6-luna',
      effort: 'low',
      options: { sandbox: 'read-only', approval: 'never', networkAccess: false, webSearch: false },
      tools: { configured: 'isolated', mcpServers: [] },
      turn: { prompt: 'p', outputSchema: schema },
    });
  });

  it("passes the caller's tool access and instructions to the harness unchanged", async () => {
    const harness = new FakeHarness([{ finalText: '{}' }, { finalText: '{}' }]);
    const structured = createCodexStructured(harness, { workingDirectory: '/repo' });
    const tools = {
      configured: 'isolated' as const,
      mcpServers: [{ id: 'docs', command: '/opt/docs-mcp', args: [] }],
    };
    await structured.complete(
      { prompt: 'p', schema, tools, instructions: 'Decide.' },
      new AbortController().signal,
    );
    expect(harness.started[0]).toMatchObject({ tools, instructions: 'Decide.' });
    await structured.complete(
      { prompt: 'p', schema, instructions: '', tools: TOOL_FREE },
      new AbortController().signal,
    );
    expect(harness.started[1]).toMatchObject({ tools: TOOL_FREE, instructions: '' });
  });

  it('prefers the request working directory and falls back to the raw text', async () => {
    const harness = new FakeHarness([{ finalText: 'not json' }, { finalText: '[1,2]' }]);
    const structured = createCodexStructured(harness, { workingDirectory: '/default' });
    const a = await structured.complete(
      { prompt: 'p', schema, workingDirectory: '/req', tools: TOOL_FREE },
      new AbortController().signal,
    );
    expect(a.value).toBe('not json');
    expect(harness.started[0]?.workingDirectory).toBe('/req');
    expect(harness.started[0]?.model).toBeUndefined();
    const b = await structured.complete(
      { prompt: 'p', schema, tools: TOOL_FREE },
      new AbortController().signal,
    );
    expect(b.value).toEqual([1, 2]);
  });

  it('uses a fresh temporary directory per call and removes it afterwards', async () => {
    const harness = new FakeHarness([{ finalText: '{}' }]);
    const structured = createCodexStructured(harness);
    await structured.complete(
      { prompt: 'p', schema, tools: TOOL_FREE },
      new AbortController().signal,
    );
    const dir = harness.started[0]?.workingDirectory ?? '';
    expect(basename(dir)).toMatch(/^gg-structured-[a-f0-9]{8}$/);
    expect(existsSync(dir)).toBe(false);
  });

  it('cleans up and rethrows when the turn fails, even if cleanup fails', async () => {
    const harness = new FakeHarness([{ error: { code: 'HARNESS_QUOTA_EXHAUSTED', message: 'q' } }]);
    const cleanup = vi.fn(() => Promise.reject(new Error('busy')));
    const structured = createCodexStructured(harness, {
      tempDir: () => Promise.resolve({ path: '/tmp/x', cleanup }),
    });
    await expect(
      structured.complete({ prompt: 'p', schema, tools: TOOL_FREE }, new AbortController().signal),
    ).rejects.toMatchObject({ code: 'HARNESS_QUOTA_EXHAUSTED' });
    expect(cleanup).toHaveBeenCalledOnce();
  });

  it('works end to end over the Codex harness with the structured fixture', async () => {
    const codex = ReplayCodex.fromFixtures('structured');
    const structured = createCodexStructured(new CodexHarness({ clientFactory: codex.factory }), {
      workingDirectory: '/w',
    });
    const out = await structured.complete(
      { prompt: 'p', schema, tools: TOOL_FREE },
      new AbortController().signal,
    );
    expect(out.value).toMatchObject({ route: 'approve' });
    expect(codex.runs[0]?.threadOptions).toMatchObject({
      sandboxMode: 'read-only',
      approvalPolicy: 'never',
      networkAccessEnabled: false,
      webSearchMode: 'disabled',
    });
  });
});

it.each([1, 4])(
  'preserves %i real collision directories and bounds allocation attempts',
  async (collisions) => {
    await withTempRoot(async (root, fs) => {
      const create = vi.spyOn(structuredFs, 'mkdir').mockClear();
      const remove = vi.spyOn(structuredFs, 'rm').mockClear();
      const existing: string[] = [];
      for (let index = 0; index < collisions; index += 1) {
        create.mockImplementationOnce(async (path, options) => {
          await fs.mkdir(path, options);
          const directory = String(path);
          existing.push(directory);
          await fs.writeFile(
            join(directory, 'preserved.txt'),
            'another creator owns this directory',
          );
          return fs.mkdir(path, options); // The OS, not a fabricated errno, rejects the collision.
        });
      }
      const harness = new FakeHarness([{ finalText: '{}' }]);
      const result = createCodexStructured(harness).complete(
        { prompt: 'p', schema, tools: TOOL_FREE },
        new AbortController().signal,
      );
      if (collisions === 4) {
        await expect(result).rejects.toMatchObject({ code: 'EEXIST' });
        expect(harness.started).toHaveLength(0);
        expect(remove).not.toHaveBeenCalled();
      } else {
        await expect(result).resolves.toMatchObject({ value: {} });
        expect(harness.started).toHaveLength(1);
        expect(remove).toHaveBeenCalledExactlyOnceWith(harness.started[0]?.workingDirectory, {
          recursive: true,
          force: true,
        });
      }
      expect(create).toHaveBeenCalledTimes(collisions === 4 ? 4 : 2);
      for (const [path, options] of create.mock.calls) {
        expect(dirname(String(path))).toBe(root);
        expect(basename(String(path))).toMatch(/^gg-structured-[a-f0-9]{8}$/);
        expect(options).toEqual({ mode: 0o700 });
      }
      for (const directory of existing) {
        expect(await fs.readFile(join(directory, 'preserved.txt'), 'utf8')).toBe(
          'another creator owns this directory',
        );
        expect(remove.mock.calls.some(([path]) => String(path) === directory)).toBe(false);
      }
    });
  },
);

it('propagates a non-collision allocation error immediately without starting or cleaning', async () => {
  await withTempRoot(async (root, fs) => {
    const failure = Object.assign(new Error('controlled allocation refusal'), { code: 'EACCES' });
    const create = vi.spyOn(structuredFs, 'mkdir').mockClear().mockRejectedValueOnce(failure);
    const remove = vi.spyOn(structuredFs, 'rm').mockClear();
    const harness = new FakeHarness();
    await expect(
      createCodexStructured(harness).complete(
        { prompt: 'p', schema, tools: TOOL_FREE },
        new AbortController().signal,
      ),
    ).rejects.toBe(failure);
    expect(create).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
    expect(harness.started).toHaveLength(0);
    expect(await fs.readdir(root)).toEqual([]);
  });
});

it('does not allocate for an already aborted default-directory request', async () => {
  await withTempRoot(async () => {
    const create = vi.spyOn(structuredFs, 'mkdir').mockClear();
    const remove = vi.spyOn(structuredFs, 'rm').mockClear();
    const harness = new FakeHarness();
    const reason = new Error('caller aborted before allocation');
    const controller = new AbortController();
    controller.abort(reason);
    await expect(
      createCodexStructured(harness).complete(
        { prompt: 'p', schema, tools: TOOL_FREE },
        controller.signal,
      ),
    ).rejects.toBe(reason);
    expect(create).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(harness.started).toHaveLength(0);
  });
});

it.each([false, true])(
  'preserves allocation-time abort and cleans only its scratch, cleanup fails=%s',
  async (cleanupFails) => {
    await withTempRoot(async (_root, fs) => {
      const reason = new Error('caller aborted during allocation');
      const controller = new AbortController();
      const remove = vi.spyOn(structuredFs, 'rm').mockClear();
      if (cleanupFails) remove.mockRejectedValueOnce(new Error('controlled cleanup refusal'));
      let scratch = '';
      vi.spyOn(structuredFs, 'mkdir')
        .mockClear()
        .mockImplementationOnce(async (path, options) => {
          const result = await fs.mkdir(path, options);
          scratch = String(path);
          controller.abort(reason);
          return result;
        });
      const harness = new FakeHarness();
      await expect(
        createCodexStructured(harness).complete(
          { prompt: 'p', schema, tools: TOOL_FREE },
          controller.signal,
        ),
      ).rejects.toBe(reason);
      expect(harness.started).toHaveLength(0);
      expect(scratch).not.toBe('');
      expect(remove).toHaveBeenCalledExactlyOnceWith(scratch, { recursive: true, force: true });
      if (cleanupFails) expect(await fs.readdir(scratch)).toEqual([]);
      else await expect(fs.access(scratch)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  },
);

it('keeps the successful result when owned scratch cleanup fails', async () => {
  await withTempRoot(async (_root, fs) => {
    vi.spyOn(structuredFs, 'rm').mockRejectedValueOnce(new Error('controlled cleanup refusal'));
    const harness = new FakeHarness([{ finalText: '{"ok":true}' }]);
    await expect(
      createCodexStructured(harness).complete(
        { prompt: 'p', schema, tools: TOOL_FREE },
        new AbortController().signal,
      ),
    ).resolves.toMatchObject({ value: { ok: true } });
    const scratch = harness.started[0]?.workingDirectory ?? '';
    expect(await fs.readdir(scratch)).toEqual([]);
  });
});

it.each([false, true])(
  'preserves synchronous harness failure when scratch cleanup fails=%s',
  async (cleanupFails) => {
    await withTempRoot(async (_root, fs) => {
      const failure = new Error('harness rejected before returning a session');
      const remove = vi.spyOn(structuredFs, 'rm').mockClear();
      if (cleanupFails) remove.mockRejectedValueOnce(new Error('controlled cleanup refusal'));
      let scratch = '';
      const harness = new FakeHarness();
      vi.spyOn(harness, 'start').mockImplementation((request) => {
        scratch = request.workingDirectory ?? '';
        expect(readdirSync(scratch)).toEqual([]);
        throw failure;
      });
      await expect(
        createCodexStructured(harness).complete(
          { prompt: 'p', schema, tools: TOOL_FREE },
          new AbortController().signal,
        ),
      ).rejects.toBe(failure);
      expect(remove).toHaveBeenCalledExactlyOnceWith(scratch, { recursive: true, force: true });
      if (cleanupFails) expect(await fs.readdir(scratch)).toEqual([]);
      else await expect(fs.access(scratch)).rejects.toMatchObject({ code: 'ENOENT' });
    });
  },
);

it('keeps request-over-option directory precedence without allocating or cleaning either', async () => {
  await withTempRoot(async (root, fs) => {
    const requested = join(root, 'request');
    const configured = join(root, 'configured');
    for (const directory of [requested, configured]) {
      await fs.mkdir(directory);
      await fs.writeFile(join(directory, 'preserved.txt'), 'caller directory');
    }
    const create = vi.spyOn(structuredFs, 'mkdir').mockClear();
    const remove = vi.spyOn(structuredFs, 'rm').mockClear();
    const tempDir = vi.fn();
    const harness = new FakeHarness([{ finalText: '{}' }, { finalText: '{}' }]);
    const structured = createCodexStructured(harness, { workingDirectory: configured, tempDir });
    await structured.complete(
      { prompt: 'p', schema, workingDirectory: requested, tools: TOOL_FREE },
      new AbortController().signal,
    );
    await structured.complete(
      { prompt: 'p', schema, tools: TOOL_FREE },
      new AbortController().signal,
    );
    expect(harness.started.map((request) => request.workingDirectory)).toEqual([
      requested,
      configured,
    ]);
    expect(tempDir).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    for (const directory of [requested, configured])
      expect(await fs.readFile(join(directory, 'preserved.txt'), 'utf8')).toBe('caller directory');
  });
});

it('does not create a directory or start provider work for an already aborted request', async () => {
  const harness = new FakeHarness();
  const tempDir = vi.fn();
  const structured = createCodexStructured(harness, { tempDir });
  const controller = new AbortController();
  controller.abort();
  await expect(
    structured.complete({ prompt: 'p', schema, tools: TOOL_FREE }, controller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(tempDir).not.toHaveBeenCalled();
  expect(harness.started).toHaveLength(0);
});

it('cleans the directory if cancellation occurs while acquiring it', async () => {
  const harness = new FakeHarness();
  const cleanup = vi.fn(() => Promise.resolve());
  const controller = new AbortController();
  const structured = createCodexStructured(harness, {
    tempDir: () => {
      controller.abort();
      return Promise.resolve({ path: '/scratch', cleanup });
    },
  });
  await expect(
    structured.complete({ prompt: 'p', schema, tools: TOOL_FREE }, controller.signal),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(harness.started).toHaveLength(0);
  expect(cleanup).toHaveBeenCalledOnce();
});

it('forwards abort through the Codex harness to the SDK call and cleans its directory', async () => {
  const codex = new ReplayCodex({
    events: [{ type: 'thread.started', thread_id: 'thread' }],
    hangAfter: 0,
  });
  const cleanup = vi.fn(() => Promise.resolve());
  const structured = createCodexStructured(new CodexHarness({ clientFactory: codex.factory }), {
    tempDir: () => Promise.resolve({ path: '/scratch', cleanup }),
  });
  const controller = new AbortController();
  const result = structured.complete({ prompt: 'p', schema, tools: TOOL_FREE }, controller.signal);
  const rejected = expect(result).rejects.toMatchObject({ name: 'AbortError' });
  await expect.poll(() => codex.runs[0]?.turnOptions?.signal !== undefined).toBe(true);
  controller.abort();
  await rejected;
  expect(codex.runs[0]?.turnOptions?.signal?.aborted).toBe(true);
  expect(cleanup).toHaveBeenCalledOnce();
});

it.each([false, true])(
  'removes scratch only after harness cancellation settles, rejects=%s',
  async (fails) => {
    const scratch = await mkdtemp(join(tmpdir(), 'gg-wp-f3-270-'));
    const order: string[] = [];
    const cleanup = vi.fn(async () => {
      order.push('cleanup');
      await rm(scratch, { recursive: true, force: true });
    });
    const failure = new Error('cancel cleanup failure');
    const cancelled = new Error('caller cancelled');
    let settleCancel!: () => void;
    const pending = new Promise<void>((resolve) => {
      settleCancel = resolve;
    });
    const cancel = vi.fn(async () => {
      await pending;
      order.push('cancel settled');
      if (fails) throw failure;
    });
    const controller = new AbortController();
    const harness: HarnessPort = {
      id: 'codex',
      preflight: () => new FakeHarness().preflight(),
      start: () => {
        controller.abort(cancelled);
        return {
          sessionId: Promise.resolve('controlled'),
          result: new Promise(() => {}),
          events: { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) },
          cancel,
        };
      },
      resume: () => {
        throw new Error('not used');
      },
    };
    const structured = createCodexStructured(harness, {
      tempDir: () => Promise.resolve({ path: scratch, cleanup }),
    });
    const result = structured.complete(
      { prompt: 'p', schema, tools: TOOL_FREE },
      controller.signal,
    );
    const rejected = expect(result).rejects.toBe(fails ? failure : cancelled);
    try {
      await expect.poll(() => cancel.mock.calls.length).toBe(1);
      expect(cleanup).not.toHaveBeenCalled();
      expect(existsSync(scratch)).toBe(true);
      settleCancel();
      await rejected;
      expect(cancel).toHaveBeenCalledOnce();
      expect(cleanup).toHaveBeenCalledOnce();
      expect(order).toEqual(['cancel settled', 'cleanup']);
      expect(existsSync(scratch)).toBe(false);
    } finally {
      settleCancel();
      await result.catch(() => undefined);
      await rm(scratch, { recursive: true, force: true });
    }
  },
);
