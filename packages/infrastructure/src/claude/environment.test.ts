import { describe, expect, it } from 'vitest';
import { userInfo } from 'node:os';
import { subscriptionEnvironment } from './environment.js';
it('strips empty and relative Linux search paths, including a wholly relative PATH', () => {
  expect(subscriptionEnvironment({ PATH: '::./bad:/bin:.' }, 'linux').PATH).toBe('/bin');
  expect(subscriptionEnvironment({ PATH: '.:bad:' }, 'linux')).not.toHaveProperty('PATH');
});

describe('Claude subscription child environment', () => {
  it('copies only explicitly allowlisted Windows runtime/auth-location variables case insensitively', () => {
    expect(
      subscriptionEnvironment(
        {
          Path: 'trusted-path',
          SystemRoot: 'system',
          USERPROFILE: 'profile',
          APPDATA: 'appdata',
          LOCALAPPDATA: 'local',
          HOME: 'home',
          TEMP: 'temp',
          TMP: 'tmp',
          COMSPEC: 'cmd',
          PATHEXT: '.EXE',
          WINDIR: 'windows',
        },
        'win32',
      ),
    ).toEqual({
      PATH: 'trusted-path',
      SystemRoot: 'system',
      USERPROFILE: 'profile',
      APPDATA: 'appdata',
      LOCALAPPDATA: 'local',
      HOME: 'home',
      TEMP: 'temp',
      TMP: 'tmp',
      COMSPEC: 'cmd',
      PATHEXT: '.EXE',
      WINDIR: 'windows',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    });
  });
  it('never propagates API keys, tokens, providers, alternate credential/settings locations or arbitrary values', () => {
    const input = {
      ANTHROPIC_API_KEY: 'SECRET',
      ANTHROPIC_AUTH_TOKEN: 'SECRET',
      ANTHROPIC_BASE_URL: 'https://bad',
      CLAUDE_CODE_OAUTH_TOKEN: 'SECRET',
      CLAUDE_CODE_USE_BEDROCK: '1',
      CLAUDE_CODE_USE_VERTEX: '1',
      CLAUDE_CODE_USE_FOUNDRY: '1',
      CLAUDE_CONFIG_DIR: 'other',
      AWS_ACCESS_KEY_ID: 'SECRET',
      GOOGLE_APPLICATION_CREDENTIALS: 'SECRET',
      AZURE_API_KEY: 'SECRET',
      NODE_OPTIONS: '--require bad',
      CUSTOM: 'SECRET',
      DISABLE_AUTOUPDATER: '0',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '0',
    };
    for (const platform of ['win32', 'darwin', 'linux'] as const)
      expect(subscriptionEnvironment(input, platform, () => undefined)).toEqual({
        DISABLE_AUTOUPDATER: '1',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      });
    expect(input.ANTHROPIC_API_KEY).toBe('SECRET');
  });
  it('passes only the macOS runtime and locale basics, case sensitively (#813)', () => {
    expect(
      subscriptionEnvironment(
        {
          PATH: '/usr/bin:/bin',
          HOME: '/Users/owner',
          TMPDIR: '/private/tmp/owner',
          USER: 'owner',
          LOGNAME: 'owner',
          LANG: 'en_US.UTF-8',
          Path: 'wrong-case',
          home: 'wrong-case',
          USERPROFILE: 'windows-only',
          APPDATA: 'windows-only',
          SHELL: '/bin/zsh',
          SSH_AUTH_SOCK: 'SECRET',
          ANTHROPIC_API_KEY: 'SECRET',
        },
        'darwin',
      ),
    ).toEqual({
      PATH: '/usr/bin:/bin',
      HOME: '/Users/owner',
      TMPDIR: '/private/tmp/owner',
      USER: 'owner',
      LOGNAME: 'owner',
      LANG: 'en_US.UTF-8',
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    });
  });
  it('fills a missing macOS USER or LOGNAME from the other, then from the gateway account (#813)', () => {
    const base = { PATH: '/usr/bin', HOME: '/Users/owner', TMPDIR: '/tmp/o', LANG: 'C' };
    const flags = { DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
    expect(subscriptionEnvironment(base, 'darwin', () => 'gateway-account')).toEqual({
      ...base,
      USER: 'gateway-account',
      LOGNAME: 'gateway-account',
      ...flags,
    });
    expect(subscriptionEnvironment({ ...base, USER: 'owner' }, 'darwin', () => 'other')).toEqual({
      ...base,
      USER: 'owner',
      LOGNAME: 'owner',
      ...flags,
    });
    expect(subscriptionEnvironment({ ...base, LOGNAME: 'owner' }, 'darwin', () => 'other')).toEqual(
      {
        ...base,
        USER: 'owner',
        LOGNAME: 'owner',
        ...flags,
      },
    );
    expect(subscriptionEnvironment(base, 'darwin', () => undefined)).toEqual({ ...base, ...flags });
    // Windows never gains these names.
    expect(subscriptionEnvironment({}, 'win32', () => 'gateway-account')).toEqual(flags);
  });
  it('uses the real process account by default on macOS, and nothing where none exists', () => {
    let account: string | undefined;
    try {
      account = userInfo().username || undefined;
    } catch {
      account = undefined;
    }
    const filled = subscriptionEnvironment({ HOME: '/h' }, 'darwin');
    expect(filled.USER).toBe(account);
    expect(filled.LOGNAME).toBe(account);
  });
});
