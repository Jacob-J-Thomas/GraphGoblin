import { userInfo } from 'node:os';
/** Subscription authentication uses the installed login, never inherited provider credentials. */
const WINDOWS_ENVIRONMENT = [
  'SystemRoot',
  'WINDIR',
  'COMSPEC',
  'PATHEXT',
  'PATH',
  'TEMP',
  'TMP',
  'USERPROFILE',
  'HOME',
  'APPDATA',
  'LOCALAPPDATA',
] as const;
/**
 * macOS keeps the Claude.ai login in the user's login Keychain, reached through the GUI login
 * session rather than any variable, so only runtime and locale basics pass through (#813).
 */
const MACOS_ENVIRONMENT = ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'LANG'] as const;
/** The gateway process's own account name; never another user's. */
function processAccount(): string | undefined {
  try {
    return userInfo().username || undefined;
  } catch {
    return undefined;
  }
}
export function subscriptionEnvironment(
  source: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  account: () => string | undefined = processAccount,
): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = {};
  if (platform === 'win32') {
    // Windows variable names are case insensitive.
    for (const name of WINDOWS_ENVIRONMENT) {
      const key = Object.keys(source).find(
        (candidate) => candidate.toUpperCase() === name.toUpperCase(),
      );
      if (key !== undefined && source[key] !== undefined) environment[name] = source[key];
    }
  } else {
    for (const name of MACOS_ENVIRONMENT)
      if (source[name] !== undefined) environment[name] = source[name];
    // Claude Code finds its Keychain login by account name and reports "not signed in" without
    // one. Launchers that pass a minimal environment (the Finder and Dock launcher passes no
    // USER or LOGNAME) get the gateway's own account, so sign-in matches a terminal start.
    const name = environment.USER ?? environment.LOGNAME ?? account();
    if (name !== undefined) {
      environment.USER ??= name;
      environment.LOGNAME ??= name;
    }
  }
  return {
    ...environment,
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}
