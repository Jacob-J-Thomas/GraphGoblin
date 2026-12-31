import { describe, expect, it } from 'vitest';
import { HarnessOptionsSchema } from '@graphgoblin/contracts';
import {
  claudePolicy,
  isQualifiedClaudePlatform,
  policyArgs,
  resolvedClaudeSettings,
} from './policy.js';
const options = (sandbox: 'read-only' | 'workspace-write' | 'danger-full-access' = 'read-only') =>
  HarnessOptionsSchema.parse({ sandbox, approval: 'never' });
describe('approved native Windows Claude policy', () => {
  it('exposes exactly the verified read-only tools without an OS confinement claim', () => {
    const policy = claudePolicy(options(), 'win32');
    expect(policy).toMatchObject({
      sandbox: 'read-only',
      approval: 'never',
      authMethod: 'claude.ai',
      boundary: 'builtin-tools',
      tools: ['Read', 'Glob', 'Grep'],
    });
    expect(policyArgs(policy)).toEqual([
      '--safe-mode',
      '--setting-sources',
      '',
      '--strict-mcp-config',
      '--restricted',
      '--tools',
      'Read,Glob,Grep',
      '--permission-mode',
      'dontAsk',
      '--permission-prompts',
      'none',
    ]);
  });
  it('uses dontAsk plus explicit allowed full-access tools, never bypass or restricted', () => {
    const policy = claudePolicy(options('danger-full-access'), 'win32');
    const args = policyArgs(policy);
    expect(policy.boundary).toBe('unconfined');
    expect(args).toContain('Read,Glob,Grep,Edit,Write,Bash(*)');
    expect(args).not.toContain('--restricted');
    expect(args.join(' ')).not.toMatch(/bypass|bare|skip-permission/);
  });
  it.each(['read-only', 'workspace-write', 'danger-full-access'] as const)(
    'rejects on-request %s',
    (sandbox) =>
      expect(() => claudePolicy({ ...options(sandbox), approval: 'on-request' }, 'win32')).toThrow(
        /approval/,
      ),
  );
  it('rejects workspace-write, non-Windows assumptions and explicit network isolation, and admits web search', () => {
    expect(() => claudePolicy(options('workspace-write'), 'win32')).toThrow(/workspace-write/);
    expect(() => claudePolicy(options(), 'linux')).toThrow(/Windows and macOS/);
    expect(() => claudePolicy({ ...options(), networkAccess: false }, 'win32')).toThrow(/network/);
    // #715: web search widens a turn's launch (claudeLaunch), never the probed base policy.
    expect(claudePolicy({ ...options(), webSearch: true }, 'win32').tools).toEqual([
      'Read',
      'Glob',
      'Grep',
    ]);
    expect(
      claudePolicy({ ...options(), networkAccess: true, webSearch: false }, 'win32').tools,
    ).toHaveLength(3);
  });
  it('fails closed on raw configuration rather than ignoring it', () => {
    expect(() =>
      claudePolicy(
        { ...options(), configOverrides: { permissionMode: 'bypassPermissions' } },
        'win32',
      ),
    ).toThrow(/configuration/);
    expect(claudePolicy({ ...options(), configOverrides: {} }, 'win32').sandbox).toBe('read-only');
  });
  it('binds the exact initial model and supported effort without a competing inheritance resolver', () => {
    expect(() => resolvedClaudeSettings({})).toThrow(/model/);
    expect(() => resolvedClaudeSettings({ model: 'claude-opus-5-5' })).toThrow(/effort/);
    for (const effort of ['low', 'medium', 'high', 'xhigh', 'max'] as const)
      expect(resolvedClaudeSettings({ model: 'claude-opus-5-5', effort }).effort).toBe(effort);
    for (const model of [
      'gpt-6-luna',
      'opus',
      'sonnet',
      'haiku',
      'claude-sonnet-5',
      'claude-haiku-4-5-20251001',
      '',
    ])
      expect(() => resolvedClaudeSettings({ model, effort: 'xhigh' })).toThrow(/model/);
    expect(() => resolvedClaudeSettings({ model: 'claude-opus-5-5', effort: 'none' })).toThrow(
      /effort/,
    );
  });
});

it('refuses invalid runtime option shapes before selecting a policy', () => {
  expect(() =>
    claudePolicy(
      Object.assign(HarnessOptionsSchema.parse({ sandbox: 'read-only' }), { extra: true }),
      'win32',
    ),
  ).toThrow(/configuration/);
});
describe('native macOS Claude policy (#813)', () => {
  it('admits darwin with exactly the Windows policy and launch arguments, and nothing else', () => {
    expect(isQualifiedClaudePlatform('darwin')).toBe(true);
    expect(isQualifiedClaudePlatform('win32')).toBe(true);
    for (const platform of ['linux', 'freebsd', 'openbsd', 'sunos', 'aix'] as const)
      expect(isQualifiedClaudePlatform(platform)).toBe(false);
    for (const sandbox of ['read-only', 'danger-full-access'] as const) {
      const mac = claudePolicy(options(sandbox), 'darwin');
      const windows = claudePolicy(options(sandbox), 'win32');
      expect(mac).toEqual(windows);
      expect(policyArgs(mac)).toEqual(policyArgs(windows));
    }
  });
  it('applies the same option refusals on darwin', () => {
    expect(() => claudePolicy(options('workspace-write'), 'darwin')).toThrow(/workspace-write/);
    expect(claudePolicy({ ...options(), webSearch: true }, 'darwin').tools).toHaveLength(3);
    expect(() => claudePolicy({ ...options(), approval: 'on-request' }, 'darwin')).toThrow(
      /approval/,
    );
  });
});
