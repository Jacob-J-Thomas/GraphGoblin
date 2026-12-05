// Optional, explicitly invoked static collector. Never launches a model session or app-server.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { COMMANDS, classify } from './static-discovery.mjs';
import { portableCapture } from './portable-evidence.mjs';

const options = {};
for (let index = 2; index < process.argv.length; index += 2) {
  const name = process.argv[index];
  if (
    !['--codex', '--claude', '--scratch', '--out'].includes(name) ||
    !process.argv[index + 1] ||
    Object.hasOwn(options, name)
  )
    throw new Error('Expected unique --codex, --claude, --scratch, --out absolute paths');
  options[name] = process.argv[index + 1];
}
if (Object.keys(options).length !== 4 || Object.values(options).some((value) => !isAbsolute(value)))
  throw new Error('Four absolute paths are required');
const scratch = resolve(options['--scratch']);
const out = resolve(options['--out']);
if (
  existsSync(scratch) ||
  existsSync(out) ||
  out.startsWith(`${scratch}/`) ||
  out.startsWith(`${scratch}\\`)
)
  throw new Error('Scratch and output must be separate new paths');
mkdirSync(scratch); // Exclusive creation: never reuses any profile or project.
for (const directory of ['home', 'codex', 'claude', 'config', 'local', 'roaming', 'tmp'])
  mkdirSync(join(scratch, directory));
const systemRoot = process.env.SystemRoot;
if (!systemRoot || !isAbsolute(systemRoot))
  throw new Error('An absolute Windows SystemRoot is required');
const env = {
  SystemRoot: systemRoot,
  WINDIR: systemRoot,
  COMSPEC: join(systemRoot, 'System32', 'cmd.exe'),
  PATH: `${join(systemRoot, 'System32')};${systemRoot}`,
  HOME: join(scratch, 'home'),
  USERPROFILE: join(scratch, 'home'),
  CODEX_HOME: join(scratch, 'codex'),
  CLAUDE_CONFIG_DIR: join(scratch, 'claude'),
  XDG_CONFIG_HOME: join(scratch, 'config'),
  LOCALAPPDATA: join(scratch, 'local'),
  APPDATA: join(scratch, 'roaming'),
  TEMP: join(scratch, 'tmp'),
  TMP: join(scratch, 'tmp'),
  DISABLE_AUTOUPDATER: '1',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const records = [];
const executables = {};
function run(family, args) {
  const child = spawnSync(options[`--${family}`], args, {
    cwd: scratch,
    env,
    encoding: 'utf8',
    input: '',
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 2_000_000,
  });
  const record = {
    family,
    args: args.map((arg) => arg.replaceAll(scratch, '<scratch>')),
    status: child.status,
    signal: child.signal,
    error: child.error?.code ?? null,
    stdout: child.stdout ?? '',
    stderr: child.stderr ?? '',
  };
  records.push(record);
  return record;
}
for (const [family, commands] of Object.entries(COMMANDS)) {
  const executable = options[`--${family}`];
  executables[family] = {
    path: executable,
    sha256: existsSync(executable) ? sha256(readFileSync(executable)) : null,
  };
  for (const args of commands) run(family, args);
}
const capture = {
  schemaVersion: 1,
  capturedAt: new Date().toISOString(),
  platform: process.platform,
  node: process.version,
  environmentKeys: Object.keys(env).sort(),
  executables,
  records,
};
capture.discovery = Object.fromEntries(
  ['codex', 'claude'].map((family) => [family, classify(capture, family)]),
);

// Schema generation is local code generation, with no listening server and no RPC calls.
// Run only for the exact version whose static help was recognized.
if (capture.discovery.codex.state === 'installed') {
  const generated = run('codex', [
    'app-server',
    'generate-json-schema',
    '--out',
    join(scratch, 'schema'),
    '--experimental',
  ]);
  if (generated.status !== 0 || generated.error)
    throw new Error('Static schema generation failed; scratch evidence retained');
  const names = [
    'ThreadStartParams',
    'ThreadResumeParams',
    'TurnStartParams',
    'SkillsListParams',
    'SkillsListResponse',
    'SkillsConfigWriteParams',
    'PluginListParams',
    'PluginReadResponse',
    'PluginListResponse',
    'ListMcpServerStatusParams',
    'ListMcpServerStatusResponse',
    'AppsListParams',
    'ConfigReadParams',
    'ConfigValueWriteParams',
    'ThreadGoalSetParams',
  ];
  capture.schemaProjection = {};
  for (const name of names) {
    const bytes = readFileSync(join(scratch, 'schema', 'v2', `${name}.json`));
    const schema = JSON.parse(bytes);
    // Names and shapes only; full generated source remains in disposable scratch.
    capture.schemaProjection[name] = {
      sha256: sha256(bytes),
      properties: Object.keys(schema.properties ?? {}),
      required: schema.required ?? [],
      definitions: Object.fromEntries(
        Object.entries(schema.definitions ?? {})
          .filter(([id]) =>
            /^(SkillMetadata|SkillsListEntry|McpServerStatus|SelectedCapabilityRoot)$/.test(id),
          )
          .map(([id, value]) => [id, Object.keys(value.properties ?? {})]),
      ),
    };
  }
  capture.schemaBundleSha256 = sha256(
    readFileSync(join(scratch, 'schema', 'codex_app_server_protocol.schemas.json')),
  );
}
for (const record of records) {
  record.stdoutSha256 = sha256(record.stdout);
  record.stderrSha256 = sha256(record.stderr);
}
mkdirSync(dirname(out), { recursive: true });
const originalBytes = `${JSON.stringify(capture, null, 2)}\n`;
writeFileSync(join(scratch, 'private-original-capture.json'), originalBytes, { flag: 'wx' });
const publicCapture = portableCapture(capture, [[scratch, '<scratch>']]);
const projectedBytes = `${JSON.stringify(publicCapture, null, 2)}\n`;
writeFileSync(
  join(scratch, 'private-projection-digests.json'),
  `${JSON.stringify({ originalSha256: sha256(originalBytes), projectionSha256: sha256(projectedBytes) }, null, 2)}\n`,
  { flag: 'wx' },
);
writeFileSync(out, projectedBytes, { flag: 'wx' });
console.log(
  JSON.stringify({
    out,
    discovery: Object.fromEntries(
      Object.entries(capture.discovery).map(([family, value]) => [
        family,
        { state: value.state, version: value.version },
      ]),
    ),
  }),
);
