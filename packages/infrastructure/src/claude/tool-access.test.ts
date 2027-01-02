import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessOptionsSchema } from '@graphgoblin/contracts';
import { claudeLaunch as launchOn, launchArgs, policyArgs, claudePolicy } from './policy.js';
import {
  declaredCollisions,
  exclusionSettings,
  launchEnvironment,
  managedSettingsFiles,
  mcpConfigDocument,
  mcpStartupMs,
  oversizedLaunch,
  ownPluginExclusions,
  POSIX_ARGUMENT_BYTES_LIMIT,
  STALE_MCP_FOLDER_MS,
  sweepStaleMcpConfigs,
  WINDOWS_COMMAND_LINE_LIMIT,
  writeMcpConfig,
} from './tool-access.js';
vi.mock('node:fs/promises', { spy: true });

// Default to macOS so these
// cases do not depend on the host running them (CI runs on Linux); cases that are about a
// particular platform still name it.
const claudeLaunch = (
  options: Parameters<typeof launchOn>[0],
  tools: Parameters<typeof launchOn>[1],
  platform: NodeJS.Platform = 'darwin',
) => launchOn(options, tools, platform);

const folders: string[] = [];
afterEach(async () => {
  vi.mocked(fs.mkdir).mockRestore();
  vi.mocked(fs.writeFile).mockRestore();
  vi.mocked(fs.readFile).mockRestore();
  vi.mocked(fs.readdir).mockRestore();
  vi.mocked(fs.rm).mockRestore();
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});
async function folder(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'gg-claude-tools-'));
  folders.push(path);
  return path;
}
const options = (sandbox: 'read-only' | 'danger-full-access', webSearch = false) =>
  HarnessOptionsSchema.parse({ sandbox, approval: 'never', webSearch });
const echo = { id: 'gg-echo', command: '/usr/bin/echo-mcp', args: ['--stdio'] };
const home = { id: 'home', command: 'C:\\Tools\\home-mcp.exe', args: [], env: { HOME_URL: 'x' } };

describe('Claude launch arguments for tool access (#715)', () => {
  const cases = [
    {
      name: 'isolated read-only (the probed launch, unchanged)',
      launch: claudeLaunch(options('read-only'), { configured: 'isolated', mcpServers: [] }),
      inputs: {},
      args: '--safe-mode --setting-sources  --strict-mcp-config --restricted --tools Read,Glob,Grep --permission-mode dontAsk --permission-prompts none',
    },
    {
      name: 'isolated full access (unchanged)',
      launch: claudeLaunch(options('danger-full-access'), {
        configured: 'isolated',
        mcpServers: [],
      }),
      inputs: {},
      args: '--safe-mode --setting-sources  --strict-mcp-config --tools Read,Glob,Grep,Edit,Write,Bash --permission-mode dontAsk --allowedTools Read,Glob,Grep,Edit,Write,Bash(*) --permission-prompts none',
    },
    {
      name: 'isolated read-only with web search',
      launch: claudeLaunch(options('read-only', true), { configured: 'isolated', mcpServers: [] }),
      inputs: {},
      args: '--safe-mode --setting-sources  --strict-mcp-config --restricted --tools Read,Glob,Grep,WebSearch,WebFetch --permission-mode dontAsk --allowedTools WebSearch,WebFetch --permission-prompts none',
    },
    {
      name: 'isolated read-only with declared servers and instructions',
      launch: claudeLaunch(options('read-only'), {
        configured: 'isolated',
        mcpServers: [echo, home],
      }),
      inputs: { mcpConfig: '/tmp/gg/mcp-config.json', instructions: '- start with OK' },
      args: '--setting-sources  --strict-mcp-config --restricted --mcp-config /tmp/gg/mcp-config.json --tools Read,Glob,Grep --permission-mode dontAsk --allowedTools mcp__gg-echo__*,mcp__home__* --permission-prompts none --append-system-prompt - start with OK',
    },
    {
      name: 'isolated full access with web search and a declared server',
      launch: claudeLaunch(options('danger-full-access', true), {
        configured: 'isolated',
        mcpServers: [echo],
      }),
      inputs: { mcpConfig: 'M' },
      args: '--setting-sources  --strict-mcp-config --mcp-config M --tools Read,Glob,Grep,Edit,Write,Bash,WebSearch,WebFetch --permission-mode dontAsk --allowedTools Read,Glob,Grep,Edit,Write,Bash(*),WebSearch,WebFetch,mcp__gg-echo__* --permission-prompts none',
    },
    {
      name: 'inherit read-only',
      launch: claudeLaunch(options('read-only'), { configured: 'inherit', mcpServers: [] }),
      inputs: {},
      args: '--setting-sources user --include-hook-events --tools Read,Glob,Grep,Skill,Task --permission-mode bypassPermissions --permission-prompts none',
    },
    {
      name: 'inherit full access with web search, a declared server, plugin exclusion and instructions',
      launch: claudeLaunch(options('danger-full-access', true), {
        configured: 'inherit',
        mcpServers: [echo],
      }),
      inputs: { mcpConfig: 'M', settings: 'S', instructions: 'I' },
      args: '--setting-sources user --include-hook-events --mcp-config M --settings S --tools Read,Glob,Grep,Edit,Write,Bash,Skill,Task,WebSearch,WebFetch --permission-mode bypassPermissions --permission-prompts none --append-system-prompt I',
    },
  ];
  it.each(cases)('$name', ({ launch, inputs, args }) => {
    expect(launchArgs(launch, inputs).join(' ')).toBe(args);
  });
  it('keeps the readiness probe identical to the isolated launch and both platforms identical', () => {
    for (const sandbox of ['read-only', 'danger-full-access'] as const) {
      const isolated = claudeLaunch(
        options(sandbox),
        { configured: 'isolated', mcpServers: [] },
        'win32',
      );
      expect(policyArgs(claudePolicy(options(sandbox), 'win32'))).toEqual(launchArgs(isolated));
      for (const configured of ['inherit', 'isolated'] as const)
        expect(
          launchArgs(
            claudeLaunch(options(sandbox, true), { configured, mcpServers: [echo] }, 'darwin'),
            {
              mcpConfig: 'M',
            },
          ),
        ).toEqual(
          launchArgs(
            claudeLaunch(options(sandbox, true), { configured, mcpServers: [echo] }, 'win32'),
            {
              mcpConfig: 'M',
            },
          ),
        );
    }
  });
  it('loads only the user scope in inherit, never suppressing it, and never bypasses permissions in isolated', () => {
    for (const sandbox of ['read-only', 'danger-full-access'] as const) {
      const inherit = launchArgs(
        claudeLaunch(options(sandbox), { configured: 'inherit', mcpServers: [] }),
      );
      // The working directory's project and local configuration never loads (no trust check).
      expect(inherit.slice(0, 3)).toEqual(['--setting-sources', 'user', '--include-hook-events']);
      for (const flag of ['--safe-mode', '--strict-mcp-config', '--restricted', '--allowedTools'])
        expect(inherit).not.toContain(flag);
      const isolated = launchArgs(
        claudeLaunch(options(sandbox), { configured: 'isolated', mcpServers: [echo] }),
        {
          mcpConfig: 'M',
        },
      );
      expect(isolated.join(' ')).not.toMatch(/bypass|skip-permission|--settings/);
    }
  });
  it('refuses invalid tool access before any launch', () => {
    expect(() =>
      claudeLaunch(options('read-only'), { configured: 'mixed' as 'inherit', mcpServers: [] }),
    ).toThrow(expect.objectContaining({ code: 'HARNESS_UNSUPPORTED_POLICY' }));
    expect(() =>
      claudeLaunch(options('read-only'), { configured: 'isolated', mcpServers: [echo, echo] }),
    ).toThrow(expect.objectContaining({ code: 'HARNESS_INVALID_CONFIGURATION' }));
    expect(() =>
      claudeLaunch(options('read-only'), { configured: 'isolated', mcpServers: [] }, 'freebsd'),
    ).toThrow(/Windows, macOS or Linux/);
  });
});

describe('declared server configuration (#715)', () => {
  it('writes stdio servers with their command, arguments, environment and tool timeout only', () => {
    const document = JSON.parse(
      mcpConfigDocument([
        { ...echo, startupTimeoutSeconds: 5, toolTimeoutSeconds: 90 },
        {
          ...home,
          env: Object.fromEntries([
            ['__proto__', 'kept'],
            ['A', 'b'],
          ]),
        },
      ]),
    ) as Record<string, Record<string, unknown>>;
    expect(document.mcpServers).toEqual({
      'gg-echo': { type: 'stdio', command: '/usr/bin/echo-mcp', args: ['--stdio'], timeout: 90000 },
      home: {
        type: 'stdio',
        command: 'C:\\Tools\\home-mcp.exe',
        args: [],
        env: Object.fromEntries([
          ['__proto__', 'kept'],
          ['A', 'b'],
        ]),
      },
    });
  });
  it('maps the longest declared startup timeout process-wide, else the Claude default', () => {
    expect(mcpStartupMs([echo])).toBe(30_000);
    expect(
      mcpStartupMs([
        { ...echo, startupTimeoutSeconds: 5 },
        { ...home, startupTimeoutSeconds: 45 },
      ]),
    ).toBe(45_000);
  });
  it('adds environment only where MCP servers can load', () => {
    const isolated = claudeLaunch(options('read-only'), { configured: 'isolated', mcpServers: [] });
    expect(launchEnvironment(isolated, [])).toEqual({});
    const declared = claudeLaunch(options('read-only'), {
      configured: 'isolated',
      mcpServers: [echo],
    });
    expect(launchEnvironment(declared, [echo])).toEqual({
      MCP_CONNECTION_NONBLOCKING: '0',
      ENABLE_CLAUDEAI_MCP_SERVERS: 'false',
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
    });
    const inherit = claudeLaunch(options('read-only'), { configured: 'inherit', mcpServers: [] });
    expect(launchEnvironment(inherit, [])).toEqual({ MCP_CONNECTION_NONBLOCKING: '0' });
    const timed = [{ ...echo, startupTimeoutSeconds: 12 }];
    expect(launchEnvironment(inherit, timed)).toEqual({
      MCP_CONNECTION_NONBLOCKING: '0',
      MCP_TIMEOUT: '12000',
    });
  });
  it('keeps the file private, outside the working directory, and removes its folder', async () => {
    const config = await writeMcpConfig([echo]);
    const directory = join(config.path, '..');
    expect(directory.startsWith(tmpdir())).toBe(true);
    expect(JSON.parse(await readFile(config.path, 'utf8'))).toEqual(
      JSON.parse(mcpConfigDocument([echo])),
    );
    if (process.platform !== 'win32') {
      expect((await stat(config.path)).mode & 0o777).toBe(0o600);
      expect((await stat(directory)).mode & 0o777).toBe(0o700);
    }
    await config.dispose();
    await expect(stat(directory)).rejects.toMatchObject({ code: 'ENOENT' });
    await config.dispose();
  });
  it('tries fresh names after collisions and reports creation and write failures as fixed text', async () => {
    const exists = Object.assign(new Error('PRIVATE'), { code: 'EEXIST' });
    vi.mocked(fs.mkdir).mockRejectedValueOnce(exists);
    const retried = await writeMcpConfig([echo]);
    await retried.dispose();
    vi.mocked(fs.mkdir).mockRejectedValue(exists);
    await expect(writeMcpConfig([echo])).rejects.toMatchObject({
      code: 'HARNESS_TURN_FAILED',
      message: 'Claude could not create the private folder for its declared MCP servers',
    });
    vi.mocked(fs.mkdir).mockRestore();
    vi.mocked(fs.mkdir).mockRejectedValueOnce(
      Object.assign(new Error('PRIVATE'), { code: 'EACCES' }),
    );
    await expect(writeMcpConfig([echo])).rejects.toMatchObject({ code: 'HARNESS_TURN_FAILED' });
    const created: string[] = [];
    vi.mocked(fs.mkdir).mockImplementationOnce(async (path, mode) => {
      created.push(String(path));
      return fs.mkdir(path, mode);
    });
    vi.mocked(fs.writeFile).mockRejectedValueOnce(new Error('PRIVATE'));
    await expect(writeMcpConfig([echo])).rejects.toMatchObject({
      message: 'Claude could not write the configuration of its declared MCP servers',
    });
    await expect(stat(created[0]!)).rejects.toMatchObject({ code: 'ENOENT' });
  });
  it('never lets a failed removal replace the turn outcome', async () => {
    const config = await writeMcpConfig([echo]);
    vi.mocked(fs.rm).mockRejectedValueOnce(new Error('PRIVATE'));
    await expect(config.dispose()).resolves.toBeUndefined();
    await config.dispose();
  });
});

describe("GraphGoblin's own plugin exclusion (#715, ADR-0096 §2)", () => {
  const write = async (path: string, value: unknown) => {
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value));
  };
  it('finds nothing in an empty account and a relative home', async () => {
    const root = await folder();
    expect(await ownPluginExclusions({ home: root, managed: [] })).toEqual([]);
    expect(await ownPluginExclusions({ home: 'relative-home', managed: [] })).toEqual([]);
    expect(await ownPluginExclusions({ home: undefined, managed: [] })).toEqual([]);
  });
  it('collects enabled ids from user settings and the skills directory, never the working directory', async () => {
    const account = await folder();
    const project = await folder();
    await write(join(account, '.claude', 'settings.json'), {
      enabledPlugins: {
        'graphgoblin@market': true,
        'graphgoblin@off': false,
        'other@market': true,
      },
    });
    // Project and local settings never load in an inherited launch, so they are not read.
    await write(join(project, '.claude', 'settings.json'), {
      enabledPlugins: { 'graphgoblin@team': true },
    });
    await write(join(project, '.claude', 'settings.local.json'), {
      enabledPlugins: { 'graphgoblin@local': true },
    });
    await write(join(account, '.claude', 'skills', 'gg-copy', '.claude-plugin', 'plugin.json'), {
      name: 'graphgoblin',
    });
    await write(join(account, '.claude', 'skills', 'other', '.claude-plugin', 'plugin.json'), {
      name: 'other',
    });
    await write(join(account, '.claude', 'skills', 'loose-file'), 'x');
    expect(await ownPluginExclusions({ home: account, managed: [] })).toEqual([
      'graphgoblin@market',
      'graphgoblin@skills-dir',
    ]);
    await write(join(account, '.claude', 'settings.json'), '{ not json');
    expect(await ownPluginExclusions({ home: account, managed: [] })).toEqual([
      'graphgoblin@skills-dir',
    ]);
    expect(exclusionSettings(['graphgoblin@market', 'graphgoblin@skills-dir'])).toBe(
      '{"enabledPlugins":{"graphgoblin@market":false,"graphgoblin@skills-dir":false}}',
    );
  });
  it('ignores settings without a plugin map', async () => {
    const account = await folder();
    for (const value of [[], 'null', { enabledPlugins: [] }, { enabledPlugins: null }, 3]) {
      await write(
        join(account, '.claude', 'settings.json'),
        typeof value === 'string' ? value : JSON.stringify(value),
      );
      expect(await ownPluginExclusions({ home: account, managed: [] })).toEqual([]);
    }
  });
  it('refuses a plugin enabled by managed settings, which rank above --settings', async () => {
    const root = await folder();
    const managed = join(root, 'managed-settings.json');
    await write(managed, { enabledPlugins: { 'graphgoblin@corp': true } });
    await expect(
      ownPluginExclusions({
        home: root,
        managed: [join(root, 'missing.json'), managed],
      }),
    ).rejects.toMatchObject({
      code: 'HARNESS_UNSUPPORTED_POLICY',
      message: expect.stringContaining('enabled by managed settings'),
    });
  });
  it('refuses when a settings source cannot be read, never guessing', async () => {
    const root = await folder();
    vi.mocked(fs.readFile).mockRejectedValueOnce(
      Object.assign(new Error('PRIVATE'), { code: 'EACCES' }),
    );
    await expect(ownPluginExclusions({ home: root, managed: [] })).rejects.toMatchObject({
      code: 'HARNESS_INVALID_CONFIGURATION',
    });
    vi.mocked(fs.readdir).mockRejectedValueOnce(
      Object.assign(new Error('PRIVATE'), { code: 'EACCES' }),
    );
    await expect(ownPluginExclusions({ home: root, managed: [] })).rejects.toThrow(
      /could not be read/,
    );
  });
  it('checks Linux managed policy and visible JSON drop-ins, failing closed on unreadable policy', async () => {
    const entries: string[] = ['20-policy.json', '09-enable.json', '.ignored.json', 'not-json'];
    const list: (path: string) => Promise<string[]> = fs.readdir;
    vi.mocked(list).mockResolvedValueOnce(entries);
    expect(await managedSettingsFiles('linux')).toEqual([
      '/etc/claude-code/managed-settings.json',
      '/etc/claude-code/managed-settings.d/09-enable.json',
      '/etc/claude-code/managed-settings.d/20-policy.json',
    ]);
    vi.mocked(fs.readdir).mockRejectedValueOnce(
      Object.assign(new Error('private'), { code: 'ENOENT' }),
    );
    expect(await managedSettingsFiles('linux')).toEqual(['/etc/claude-code/managed-settings.json']);
    vi.mocked(fs.readdir).mockRejectedValueOnce(
      Object.assign(new Error('private'), { code: 'EACCES' }),
    );
    await expect(managedSettingsFiles('linux')).rejects.toMatchObject({
      code: 'HARNESS_INVALID_CONFIGURATION',
    });
  });
  it('names the documented managed settings file per platform', async () => {
    expect(await managedSettingsFiles('darwin')).toEqual([
      '/Library/Application Support/ClaudeCode/managed-settings.json',
    ]);
    expect(await managedSettingsFiles('win32')).toEqual([
      'C:\\Program Files\\ClaudeCode\\managed-settings.json',
    ]);
  });
});

describe('declared and configured server name collisions (#715)', () => {
  it('finds user-scope servers that share a declared id, and ignores scopes that never load', async () => {
    const account = await folder();
    const project = await folder();
    const real = await fs.realpath(project);
    await writeFile(
      join(account, '.claude.json'),
      JSON.stringify({
        mcpServers: { 'user-server': {} },
        projects: { [real]: { mcpServers: { 'local-server': {} } } },
      }),
    );
    await writeFile(
      join(project, '.mcp.json'),
      JSON.stringify({ mcpServers: { 'project-server': {} } }),
    );
    const sources = { home: account, managed: [] };
    expect(
      await declaredCollisions(sources, ['user-server', 'local-server', 'project-server', 'fresh']),
    ).toEqual(['user-server']);
    expect(await declaredCollisions(sources, [])).toEqual([]);
  });
  it('tolerates absent, invalid and shapeless configuration and a relative home', async () => {
    const account = await folder();
    const sources = { home: account, managed: [] };
    expect(await declaredCollisions(sources, ['gg-echo'])).toEqual([]);
    await writeFile(join(account, '.claude.json'), JSON.stringify({ mcpServers: [] }));
    expect(await declaredCollisions(sources, ['gg-echo'])).toEqual([]);
    await writeFile(join(account, '.claude.json'), 'null');
    expect(await declaredCollisions(sources, ['gg-echo'])).toEqual([]);
    await writeFile(
      join(account, '.claude.json'),
      JSON.stringify({ mcpServers: { 'gg-echo': {} } }),
    );
    expect(await declaredCollisions({ ...sources, home: 'relative' }, ['gg-echo'])).toEqual([]);
  });
});

describe('stale private MCP folders (#715 review P3-9)', () => {
  it('removes only old, owned, exactly named folders and never an active turn’s', async () => {
    const temporary = await folder();
    const now = Date.now();
    const old = new Date(now - STALE_MCP_FOLDER_MS - 60_000);
    const make = async (name: string, time = old) => {
      await mkdir(join(temporary, name));
      await fs.utimes(join(temporary, name), time, time);
    };
    await make('gg-claude-mcp-0123456789ab');
    await make('gg-claude-mcp-ba9876543210', new Date(now - 1000));
    await make('gg-claude-mcp-short');
    await make('other-folder');
    await writeFile(join(temporary, 'gg-claude-mcp-aaaaaaaaaaaa'), 'a file, not a folder');
    await fs.utimes(join(temporary, 'gg-claude-mcp-aaaaaaaaaaaa'), old, old);
    const active = await writeMcpConfig([echo], temporary);
    const activeFolder = join(active.path, '..');
    await fs.utimes(activeFolder, old, old);
    expect(await sweepStaleMcpConfigs(temporary, now)).toBe(1);
    expect((await fs.readdir(temporary)).sort()).toEqual(
      [
        'gg-claude-mcp-aaaaaaaaaaaa',
        'gg-claude-mcp-ba9876543210',
        'gg-claude-mcp-short',
        'other-folder',
        activeFolder.split(/[\\/]/).at(-1)!,
      ].sort(),
    );
    await active.dispose();
    expect(await sweepStaleMcpConfigs(join(temporary, 'missing'), now)).toBe(0);
  });
  it.skipIf(process.getuid === undefined)('leaves folders another account owns', async () => {
    const temporary = await folder();
    const old = new Date(Date.now() - STALE_MCP_FOLDER_MS - 60_000);
    await mkdir(join(temporary, 'gg-claude-mcp-0123456789ab'));
    await fs.utimes(join(temporary, 'gg-claude-mcp-0123456789ab'), old, old);
    const uid = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid!() + 1);
    try {
      expect(await sweepStaleMcpConfigs(temporary)).toBe(0);
    } finally {
      uid.mockRestore();
    }
    vi.mocked(fs.rm).mockRejectedValueOnce(new Error('PRIVATE'));
    expect(await sweepStaleMcpConfigs(temporary)).toBe(0);
    expect(await sweepStaleMcpConfigs(temporary)).toBe(1);
  });
});

describe('launch size (#715 review P3-8)', () => {
  const env = { PATH: '/usr/bin', HOME: '/home/owner' };
  it('measures the quoted Windows command line as Node builds it', () => {
    const fits = (args: string[]) => oversizedLaunch('C:\\claude.exe', args, {}, 'win32');
    // "C:\claude.exe" is 13 characters; each argument adds a space and its quoted length.
    const base = 13;
    expect(fits(['x'.repeat(WINDOWS_COMMAND_LINE_LIMIT - base - 2)])).toBeUndefined();
    expect(fits(['x'.repeat(WINDOWS_COMMAND_LINE_LIMIT - base - 1)])).toMatchObject({
      code: 'HARNESS_INVALID_CONFIGURATION',
      message: expect.stringContaining('too long for the Windows command line'),
    });
    // Quoting: a space adds two quotes; a quote is escaped and backslashes before it doubled;
    // trailing backslashes are doubled; an empty argument is two quotes.
    const room = WINDOWS_COMMAND_LINE_LIMIT - base - 2;
    expect(fits([' '.repeat(room - 2)])).toBeUndefined();
    expect(fits([' '.repeat(room - 1)])).toBeDefined();
    expect(fits(['a b' + '\\'.repeat(2) + '"' + 'x'.repeat(room - 2 - 6 - 3)])).toBeUndefined();
    expect(fits(['a b' + '\\'.repeat(2) + '"' + 'x'.repeat(room - 2 - 6 - 2)])).toBeDefined();
    expect(fits(['a "b"' + '\\'.repeat(3) + 'x'.repeat(room - 11 - 2)])).toBeUndefined();
    expect(fits(['a b\\\\', 'x'.repeat(room - 9 - 1)])).toBeUndefined();
    expect(fits(['a b\\\\', 'x'.repeat(room - 9)])).toBeDefined();
    expect(fits(['', 'x'.repeat(room - 3)])).toBeUndefined();
    expect(fits(['', 'x'.repeat(room - 2)])).toBeDefined();
    expect(fits(['a\\b', 'x'.repeat(room - 4)])).toBeUndefined();
  });
  it('counts each Linux argument and environment entry in UTF-8 including the NUL', () => {
    const fits = 'é'.repeat(65_535) + 'x';
    expect(oversizedLaunch('/bin/claude', [fits], { K: fits.slice(1) }, 'linux')).toBeUndefined();
    for (const failure of [
      oversizedLaunch('/bin/claude', [fits + 'z'], {}, 'linux'),
      oversizedLaunch('/bin/claude', [], { K: fits.slice(1) + 'z' }, 'linux'),
      oversizedLaunch('/bin/claude', Array<string>(8).fill(fits), {}, 'linux'),
    ]) {
      expect(failure).toMatchObject({ code: 'HARNESS_INVALID_CONFIGURATION' });
      expect(failure?.message).not.toContain('é');
    }
  });
  it('counts argument and environment bytes elsewhere', () => {
    expect(oversizedLaunch('/bin/claude', ['short'], env, 'darwin')).toBeUndefined();
    expect(
      oversizedLaunch('/bin/claude', ['é'.repeat(POSIX_ARGUMENT_BYTES_LIMIT / 2)], env, 'darwin'),
    ).toMatchObject({
      code: 'HARNESS_INVALID_CONFIGURATION',
      message: expect.stringContaining('arguments are too long'),
    });
    expect(
      oversizedLaunch(
        '/bin/claude',
        [],
        { BIG: 'x'.repeat(POSIX_ARGUMENT_BYTES_LIMIT), GONE: undefined },
        'darwin',
      ),
    ).toBeDefined();
  });
});
