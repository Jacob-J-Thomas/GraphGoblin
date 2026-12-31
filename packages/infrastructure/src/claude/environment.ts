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
export function subscriptionEnvironment(
  source: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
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
  }
  return {
    ...environment,
    DISABLE_AUTOUPDATER: '1',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  };
}
