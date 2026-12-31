import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Codex, type CodexOptions, type ThreadOptions } from '@openai/codex-sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  LINUX_STRING_BYTES_LIMIT,
  POSIX_ARGUMENT_BYTES_LIMIT,
  WINDOWS_COMMAND_LINE_LIMIT,
  launchArgs,
  oversizedLaunch,
} from './launch.js';
import { toolClient } from './client.js';
import { threadOptions } from './options.js';
import { planTools } from './tools.js';

// The launch size bound (#906 review round 2, N2). `launchArgs` mirrors the arguments SDK 0.179.0
// builds; the parity tests run the real SDK on the fake CLI, which records them.
const preload = new URL('./fixtures/argv-cli.mjs', import.meta.url).href;
const inherited = Object.fromEntries(
  Object.entries(process.env).filter(
    (entry): entry is [string, string] =>
      entry[1] !== undefined && !['NODE_OPTIONS', 'NODE_V8_COVERAGE'].includes(entry[0]),
  ),
);

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true, maxRetries: 10 });
});

/** Every encoding the SDK applies: nested and empty tables, arrays, inline tables, odd keys. */
const CONFIG: NonNullable<CodexOptions['config']> = {
  mcp_servers: {
    'home-assistant': {
      command: '/usr/local/bin/ha-mcp',
      args: ['--stdio', 'C:\\Tools\\ha "quoted"', 'line\nbreak', 'naïve ✓'],
      env: { HA_URL: 'http://ha.local:8123' },
      startup_timeout_sec: 30,
      enabled: true,
    },
  },
  developer_instructions: 'Use the "home-assistant" tools.\nBe brief.',
  profiles: { fast: { list: [{ 'odd key': 1.5, plain: false }, [1, 'two']] } },
  tui: {},
};

describe('the launch arguments', () => {
  it.each([
    ['a new thread with an output schema', undefined, { type: 'object' }],
    ['a resumed thread', 'thread-123', undefined],
  ])(
    'match what the SDK passes the CLI for %s',
    async (_case, resumeId, outputSchema) => {
      const directory = await mkdtemp(join(tmpdir(), 'gg-codex-launch-'));
      directories.push(directory);
      const argvFile = join(directory, 'argv.json');
      const thread: ThreadOptions = threadOptions({
        model: 'gpt-6-luna',
        effort: 'low',
        options: { sandbox: 'read-only', approval: 'never' },
        workingDirectory: directory,
      });
      const codex = new Codex({
        codexPathOverride: process.execPath,
        env: { ...inherited, NODE_OPTIONS: `--import=${preload}`, GG_FAKE_CODEX_ARGV: argvFile },
        config: CONFIG,
      });
      const sdkThread = resumeId ? codex.resumeThread(resumeId, thread) : codex.startThread(thread);
      const { events } = await sdkThread.runStreamed(
        'prompt',
        outputSchema ? { outputSchema } : {},
      );
      for await (const _event of events) {
        // Drained so the CLI runs to completion.
      }
      const recorded = (JSON.parse(await readFile(argvFile, 'utf8')) as string[]).map((arg) =>
        // The schema's temporary directory has a random suffix of the same length.
        arg.replace(/gg-schema-[^/\\]{6}/, 'gg-schema-XXXXXX'),
      );
      // The fake records the arguments after the subcommand.
      expect(recorded).toEqual(
        launchArgs(CONFIG, thread, resumeId, outputSchema !== undefined).slice(1),
      );
    },
    30_000,
  );

  it('leaves out every thread option that is not set', () => {
    expect(launchArgs({}, {}, undefined, false)).toEqual(['exec', '--experimental-json']);
  });
});

describe('the launch size bound', () => {
  const pad = (length: number) => 'a'.repeat(length);
  const pinned = {
    code: 'HARNESS_INVALID_CONFIGURATION',
    retriable: false,
    submission: 'definitely-not-submitted',
  };
  const SHORTEN =
    'select fewer MCP servers or shorten their definitions, the step instructions or the Codex configOverrides';

  describe('on Windows', () => {
    const binary = 'C:\\codex.exe'; // 12 characters

    it('allows a command line just under the limit and refuses one at it', () => {
      // 12 + 1 + n characters.
      expect(oversizedLaunch(binary, [pad(32_753)], {}, 'win32')).toBeUndefined();
      expect(oversizedLaunch(binary, [pad(32_754)], {}, 'win32')).toMatchObject({
        ...pinned,
        message: `The Codex command line would be too long for Windows (32767 of at most 32766 characters), so the turn did not start: ${SHORTEN}.`,
      });
      expect(WINDOWS_COMMAND_LINE_LIMIT).toBe(32_767);
    });

    it('counts arguments as Node quotes them, and ignores the environment', () => {
      const quoted = [
        '', // ""
        'a b', // "a b"
        'say "hi"', // "say \"hi\""
        'a\\"b', // "a\\\"b"
        'dir\\ x\\', // "dir\ x\\"
      ];
      // 12, then 2, 5, 12, 8 and 10 characters, each after a space.
      const length = 12 + 1 + 32_750 + 3 + 6 + 13 + 9 + 11;
      expect(
        oversizedLaunch(binary, [pad(32_750), ...quoted], { HUGE: pad(100_000) }, 'win32'),
      ).toMatchObject({
        message: `The Codex command line would be too long for Windows (${length} of at most 32766 characters), so the turn did not start: ${SHORTEN}.`,
      });
    });

    it('counts a full MAX_PATH for the binary the SDK resolves itself', () => {
      expect(oversizedLaunch(undefined, [pad(32_505)], {}, 'win32')).toBeUndefined();
      expect(oversizedLaunch(undefined, [pad(32_506)], {}, 'win32')).toMatchObject(pinned);
    });
  });

  describe('on macOS', () => {
    // The binary "/b" (3 bytes), the padding (n + 1), the SDK's originator variable (48) and
    // eight bytes per pointer, the two terminators included (40).
    it('allows arguments and environment up to the byte bound and refuses one byte more', () => {
      expect(oversizedLaunch('/b', [pad(999_908)], {}, 'darwin')).toBeUndefined();
      expect(oversizedLaunch('/b', [pad(999_909)], {}, 'darwin')).toMatchObject({
        ...pinned,
        message: `The Codex launch arguments and environment would be too long (1000001 of at most 1000000 bytes), so the turn did not start: ${SHORTEN}.`,
      });
      expect(POSIX_ARGUMENT_BYTES_LIMIT).toBe(1_000_000);
    });

    it('counts the environment in UTF-8, skips unset variables and keeps a set originator', () => {
      // "NAME=é" adds 7 bytes, a NUL and a pointer (16); the originator set to "x" is 11 bytes
      // shorter than the SDK's own value: 92 + 16 - 11 = 97 bytes beside the padding.
      const env = { NAME: 'é', UNSET: undefined, CODEX_INTERNAL_ORIGINATOR_OVERRIDE: 'x' };
      expect(oversizedLaunch('/b', [pad(999_903)], env, 'darwin')).toBeUndefined();
      expect(oversizedLaunch('/b', [pad(999_904)], env, 'darwin')).toMatchObject(pinned);
    });

    it('counts the binary the SDK resolves itself as MAX_PATH', () => {
      expect(oversizedLaunch(undefined, [pad(999_908 - 258)], {}, 'darwin')).toBeUndefined();
      expect(oversizedLaunch(undefined, [pad(999_908 - 257)], {}, 'darwin')).toMatchObject(pinned);
    });

    it('has no limit on one argument', () => {
      expect(oversizedLaunch('/b', [pad(500_000)], {}, 'darwin')).toBeUndefined();
    });
  });

  describe('on Linux', () => {
    it('refuses one argument longer than MAX_ARG_STRLEN, naming only its key', () => {
      const key = 'mcp_servers.home-assistant.args=';
      const fits = key + pad(LINUX_STRING_BYTES_LIMIT - 1 - key.length);
      expect(oversizedLaunch('/b', ['--config', fits], {}, 'linux')).toBeUndefined();
      expect(oversizedLaunch('/b', ['--config', `${fits}a`], {}, 'linux')).toMatchObject({
        ...pinned,
        message: `The Codex launch argument "mcp_servers.home-assistant.args" would be too long for Linux (131073 of at most 131072 bytes), so the turn did not start: ${SHORTEN}.`,
      });
    });

    it('never reports any part of an oversized value', () => {
      const refusal = oversizedLaunch('/b', [], { SECRET: `s3cr3t${pad(131_072)}` }, 'linux');
      expect(refusal?.message).toContain('The Codex launch argument "SECRET" would be too long');
      expect(refusal?.message).not.toContain('s3cr3t');
      expect(oversizedLaunch('/b', ['--cd', `/${pad(131_071)}`], {}, 'linux')?.message).toBe(
        `The Codex launch argument would be too long for Linux (131073 of at most 131072 bytes), so the turn did not start: ${SHORTEN}.`,
      );
    });

    it('also applies the byte bound to the whole launch', () => {
      const args = Array.from({ length: 10 }, () => pad(100_000));
      expect(oversizedLaunch('/b', args, {}, 'linux')?.message).toMatch(
        /^The Codex launch arguments and environment would be too long \(1000\d{3} of at most 1000000 bytes\)/,
      );
    });
  });
});

describe('the tool client', () => {
  it('refuses an oversized launch before the SDK spawns, without thread options or an environment', async () => {
    const servers = Array.from({ length: 4 }, (_, index) => ({
      id: `big-${index}`,
      command: '/opt/big-mcp',
      args: Array.from({ length: 64 }, () => 'a'.repeat(4_000)),
    }));
    const plan = planTools({
      options: { sandbox: 'read-only', approval: 'never' },
      tools: { configured: 'inherit', mcpServers: servers },
    });
    const inspect = vi.fn(() => Promise.resolve({}));
    // A binary that cannot exist: the refusal comes before any spawn.
    const client = toolClient({ codexPathOverride: '/nonexistent/codex' }, plan, inspect);
    await expect(client.startThread().runStreamed('prompt')).rejects.toMatchObject({
      code: 'HARNESS_INVALID_CONFIGURATION',
      submission: 'definitely-not-submitted',
      message: expect.stringMatching(/^The Codex .* would be too long /),
    });
    expect(inspect).toHaveBeenCalledOnce();
  });
});
