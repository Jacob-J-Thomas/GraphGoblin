import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessOptionsSchema } from '@graphgoblin/contracts';
import { claudeLaunch, launchArgs, policyArgs, claudePolicy } from './policy.js';
import {
  declaredCollisions,
  exclusionSettings,
  launchEnvironment,
  managedSettingsFiles,
  mcpConfigDocument,
  mcpStartupMs,
  ownPluginExclusions,
  writeMcpConfig,
} from './tool-access.js';
vi.mock('node:fs/promises', { spy: true });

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
      args: '--tools Read,Glob,Grep,Skill,Task --permission-mode bypassPermissions --permission-prompts none',
    },
    {
      name: 'inherit full access with web search, a declared server, plugin exclusion and instructions',
      launch: claudeLaunch(options('danger-full-access', true), {
        configured: 'inherit',
        mcpServers: [echo],
      }),
      inputs: { mcpConfig: 'M', settings: 'S', instructions: 'I' },
      args: '--mcp-config M --settings S --tools Read,Glob,Grep,Edit,Write,Bash,Skill,Task,WebSearch,WebFetch --permission-mode bypassPermissions --permission-prompts none --append-system-prompt I',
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
  it('never restricts or suppresses settings in inherit and never bypasses permissions in isolated', () => {
    for (const sandbox of ['read-only', 'danger-full-access'] as const) {
      const inherit = launchArgs(
        claudeLaunch(options(sandbox), { configured: 'inherit', mcpServers: [] }),
      );
      for (const flag of [
        '--safe-mode',
        '--setting-sources',
        '--strict-mcp-config',
        '--restricted',
        '--allowedTools',
      ])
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
      claudeLaunch(options('read-only'), { configured: 'isolated', mcpServers: [] }, 'linux'),
    ).toThrow(/Windows and macOS/);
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
    expect(await ownPluginExclusions({ home: root, workingDirectory: root, managed: [] })).toEqual(
      [],
    );
    expect(
      await ownPluginExclusions({ home: 'relative-home', workingDirectory: root, managed: [] }),
    ).toEqual([]);
    expect(
      await ownPluginExclusions({ home: undefined, workingDirectory: root, managed: [] }),
    ).toEqual([]);
  });
  it('collects enabled ids from user, project and local settings and the skills directory', async () => {
    const account = await folder();
    const project = await folder();
    await write(join(account, '.claude', 'settings.json'), {
      enabledPlugins: {
        'graphgoblin@market': true,
        'graphgoblin@off': false,
        'other@market': true,
      },
    });
    await write(join(project, '.claude', 'settings.json'), {
      enabledPlugins: { 'graphgoblin@team': true },
    });
    await write(join(project, '.claude', 'settings.local.json'), '{ not json');
    await write(join(account, '.claude', 'skills', 'gg-copy', '.claude-plugin', 'plugin.json'), {
      name: 'graphgoblin',
    });
    await write(join(account, '.claude', 'skills', 'other', '.claude-plugin', 'plugin.json'), {
      name: 'other',
    });
    await write(join(account, '.claude', 'skills', 'loose-file'), 'x');
    expect(
      await ownPluginExclusions({ home: account, workingDirectory: project, managed: [] }),
    ).toEqual(['graphgoblin@market', 'graphgoblin@skills-dir', 'graphgoblin@team']);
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
      expect(
        await ownPluginExclusions({ home: account, workingDirectory: account, managed: [] }),
      ).toEqual([]);
    }
  });
  it('refuses a plugin enabled by managed settings, which rank above --settings', async () => {
    const root = await folder();
    const managed = join(root, 'managed-settings.json');
    await write(managed, { enabledPlugins: { 'graphgoblin@corp': true } });
    await expect(
      ownPluginExclusions({
        home: root,
        workingDirectory: root,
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
    await expect(
      ownPluginExclusions({ home: root, workingDirectory: root, managed: [] }),
    ).rejects.toMatchObject({
      code: 'HARNESS_INVALID_CONFIGURATION',
    });
    vi.mocked(fs.readdir).mockRejectedValueOnce(
      Object.assign(new Error('PRIVATE'), { code: 'EACCES' }),
    );
    await expect(
      ownPluginExclusions({ home: root, workingDirectory: root, managed: [] }),
    ).rejects.toThrow(/could not be read/);
  });
  it('names the documented managed settings file per platform', () => {
    expect(managedSettingsFiles('darwin')).toEqual([
      '/Library/Application Support/ClaudeCode/managed-settings.json',
    ]);
    expect(managedSettingsFiles('win32')).toEqual([
      'C:\\Program Files\\ClaudeCode\\managed-settings.json',
    ]);
  });
});

describe('declared and configured server name collisions (#715)', () => {
  it('finds user, local and project servers that share a declared id', async () => {
    const account = await folder();
    const project = await folder();
    const real = await fs.realpath(project);
    await writeFile(
      join(account, '.claude.json'),
      JSON.stringify({
        mcpServers: { 'user-server': {} },
        projects: {
          [real]: { mcpServers: { 'local-server': {} } },
          '/elsewhere': { mcpServers: { other: {} } },
        },
      }),
    );
    await writeFile(
      join(project, '.mcp.json'),
      JSON.stringify({ mcpServers: { 'project-server': {} } }),
    );
    const sources = { home: account, workingDirectory: project, managed: [] };
    expect(
      await declaredCollisions(sources, [
        'user-server',
        'local-server',
        'project-server',
        'other',
        'fresh',
      ]),
    ).toEqual(['user-server', 'local-server', 'project-server']);
    expect(await declaredCollisions(sources, [])).toEqual([]);
  });
  it('tolerates absent, invalid and shapeless configuration', async () => {
    const account = await folder();
    const sources = { home: account, workingDirectory: join(account, 'missing'), managed: [] };
    expect(await declaredCollisions(sources, ['gg-echo'])).toEqual([]);
    await writeFile(
      join(account, '.claude.json'),
      JSON.stringify({ mcpServers: [], projects: 'x' }),
    );
    expect(await declaredCollisions(sources, ['gg-echo'])).toEqual([]);
    await writeFile(join(account, '.claude.json'), 'null');
    expect(await declaredCollisions({ ...sources, home: 'relative' }, ['gg-echo'])).toEqual([]);
    expect(await declaredCollisions(sources, ['gg-echo'])).toEqual([]);
  });
});
