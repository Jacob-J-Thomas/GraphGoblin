// Research fixture interpreter only. No adapter imports, subprocesses, config reads or writes.
export const QUALIFIED = Object.freeze({ codex: '0.160.0', claude: '2.1.332' });

export const COMMANDS = Object.freeze({
  codex: [
    ['--version'],
    ['--help'],
    ['exec', '--help'],
    ['app-server', '--help'],
    ['app-server', 'generate-json-schema', '--help'],
    ['features', 'list'],
    ['mcp', '--help'],
  ],
  claude: [
    ['--version'],
    ['--help'],
    ['plugin', '--help'],
    ['mcp', '--help'],
    ['agents', '--help'],
  ],
});

const key = (args) => JSON.stringify(args);
const result = (state, extra = {}) => ({ state, qualification: 'static-interface-only', ...extra });

export function classify(capture, family) {
  if (!Object.hasOwn(QUALIFIED, family)) throw new Error('Unknown research harness family');
  if (!capture || !Array.isArray(capture.records)) return result('malformed');
  const records = capture.records.filter((record) => record?.family === family);
  const version = records.find((record) => key(record.args) === key(['--version']));
  if (version?.error === 'ENOENT') return result('missing');
  if (!version || version.error || version.status !== 0 || version.signal) {
    return result('discovery-failed');
  }
  const pattern =
    family === 'codex'
      ? /^codex-cli (\d+\.\d+\.\d+)\r?\n?$/
      : /^(\d+\.\d+\.\d+) \(Claude Code\)\r?\n?$/;
  const match = typeof version.stdout === 'string' && pattern.exec(version.stdout);
  if (!match) return result('malformed');
  const observed = match[1];
  if (observed !== QUALIFIED[family]) {
    const parts = observed.split('.').map(Number);
    const expected = QUALIFIED[family].split('.').map(Number);
    const difference = parts.findIndex((part, index) => part !== expected[index]);
    return result(
      parts[difference] < expected[difference] ? 'old-version' : 'unqualified-version',
      { version: observed },
    );
  }
  for (const args of COMMANDS[family]) {
    const matches = records.filter((record) => key(record.args) === key(args));
    if (matches.length !== 1) return result('malformed');
    const entry = matches[0];
    if (entry.error || entry.status !== 0 || entry.signal) return result('discovery-failed');
    if (
      typeof entry.stdout !== 'string' ||
      !entry.stdout.trim() ||
      typeof entry.stderr !== 'string'
    )
      return result('malformed');
  }
  const help = records.find((record) => key(record.args) === key(['--help'])).stdout;
  const required =
    family === 'codex'
      ? ['--config', 'app-server', 'features']
      : [
          '--tools',
          '--safe-mode',
          '--strict-mcp-config',
          '--plugin-dir',
          '--disable-slash-commands',
        ];
  if (required.some((flag) => !help.includes(flag)))
    return result('unsupported-interface', { version: observed });
  if (family === 'codex') {
    const features = {};
    const rows = records
      .find((record) => key(record.args) === key(['features', 'list']))
      .stdout.trim()
      .split(/\r?\n/);
    for (const row of rows) {
      const parsed =
        /^([A-Za-z0-9_.-]+)\s+(under development|experimental|stable|deprecated|removed)\s+(true|false)$/.exec(
          row,
        );
      if (!parsed || Object.hasOwn(features, parsed[1])) return result('malformed');
      Object.defineProperty(features, parsed[1], {
        value: { stage: parsed[2], enabled: parsed[3] === 'true' },
        enumerable: true,
      });
    }
    if (
      ['plugins', 'apps', 'memories', 'hooks', 'multi_agent', 'goals', 'code_mode_host'].some(
        (name) => !Object.hasOwn(features, name),
      )
    )
      return result('unsupported-interface');
    return result('installed', { version: observed, features });
  }
  return result('installed', { version: observed });
}
