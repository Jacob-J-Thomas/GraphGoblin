// Native macOS qualification for the #715 follow-up: Skill and Task in inherited Claude turns.
// Same venue, environment and redaction as native-qualification.mjs. At most three real
// submissions; zero-query launches (shouldQuery:false, --no-session-persistence) are not counted.
// Skills live only in temporary project folders, never in ~/.claude.
//
// Usage: node native-qualification-delegation.mjs <repo-root> <out.json>
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { arch, homedir, release, tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.argv[2];
const outFile = process.argv[3];
const dist = (path) => import(join(root, 'packages/infrastructure/dist/claude', path));
const { ClaudeHarness, claudeLaunch, launchArgs } = await dist('index.js');
const { claudeInput } = await dist('protocol.js');
const { launchEnvironment } = await dist('tool-access.js');
const { subscriptionEnvironment } = await dist('environment.js');
const { discoverMacosClaude } = await dist('discovery.js');
const { HarnessOptionsSchema } = await import(join(root, 'packages/contracts/dist/index.js'));

const home = homedir();
const temp = await realpath(tmpdir());
const redact = (value) =>
  JSON.parse(JSON.stringify(value ?? null).split(temp).join('$TMPDIR').split(tmpdir()).join('$TMPDIR').split(home).join('~'));
const sha = (path) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null);
const settingsFile = join(home, '.claude', 'settings.json');
const stateFile = join(home, '.claude.json');
const out = {
  candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  dirty: execFileSync('git', ['status', '--porcelain', '--', 'packages'], { cwd: root, encoding: 'utf8' }).trim() !== '',
  host: { platform: process.platform, arch: arch(), darwinKernel: release(), node: process.version },
  environment: { pathVariable: process.env.PATH, inheritedKeys: Object.keys(process.env).sort() },
  startedAt: new Date().toISOString(),
  settingsSha256Before: sha(settingsFile),
  stateFileSha256Before: sha(stateFile),
  submissions: 0,
  cases: [],
};
const record = (name, passed, observed) => {
  out.cases.push(redact({ name, status: passed ? 'pass' : 'fail', ...observed }));
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`);
};
const model = 'claude-haiku-5-5';
const options = (sandbox = 'read-only') => HarnessOptionsSchema.parse({ sandbox, approval: 'never' });
const turnDirectories = [];
async function workspace(label) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), `gg-715-${label}-`)));
  turnDirectories.push(directory);
  return directory;
}
const inherit = { configured: 'inherit', mcpServers: [] };
async function run(harness, req) {
  const session = harness.start(req, new AbortController().signal);
  const events = [];
  const drained = (async () => {
    for await (const event of session.events) events.push(event);
  })();
  let result, error;
  try {
    result = await session.result;
  } catch (failure) {
    error = failure;
  }
  await drained.catch(() => undefined);
  const items = result?.items ?? [];
  return {
    result,
    error,
    events,
    summary: {
      code: error?.code ?? error?.name,
      message: error?.message?.slice(0, 240),
      submission: events.find((event) => event.type === 'error')?.submission,
      finalText: result?.finalText?.slice(0, 400),
      toolItems: [...new Set(items.filter((item) => ['tool-call', 'command', 'file-change'].includes(item.type)).map((item) => item.summary))],
      policyTools: items.find((item) => item.id === 'claude-policy')?.detail?.tools ?? null,
    },
  };
}
const binary = discoverMacosClaude(process.env.PATH, home).binary;
async function zeroQuery(args, env, cwd) {
  const child = spawn(
    binary,
    [...args, '--model', model, '--effort', 'low', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--no-session-persistence', '--print'],
    { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  let stdout = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stdin.end(claudeInput('', true));
  await new Promise((resolve) => child.on('close', resolve));
  const init = stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line)).find((r) => r.type === 'system' && r.subtype === 'init');
  return { tools: init?.tools ?? null, skills: init?.skills ?? null };
}
const baseEnv = subscriptionEnvironment(process.env, 'darwin');
const harness = new ClaudeHarness({});

// 1. Zero query: the names Claude advertises, and the built-ins per mode and sandbox.
{
  const cwd = await workspace('zq-names');
  const builtins = {};
  for (const configured of ['isolated', 'inherit'])
    for (const sandbox of ['read-only', 'danger-full-access']) {
      const launch = claudeLaunch(options(sandbox), { configured, mcpServers: [] }, 'darwin');
      const init = await zeroQuery(launchArgs(launch), { ...baseEnv, ...launchEnvironment(launch, []) }, cwd);
      builtins[`${configured}/${sandbox}`] = (init.tools ?? []).filter((tool) => !tool.startsWith('mcp__')).sort();
    }
  const agentAlias = await zeroQuery(['--tools', 'Read,Agent', '--permission-mode', 'bypassPermissions', '--permission-prompts', 'none'], baseEnv, cwd);
  const expected = {
    'isolated/read-only': ['Glob', 'Grep', 'Read'],
    'isolated/danger-full-access': ['Bash', 'Edit', 'Glob', 'Grep', 'Read', 'Write'],
    'inherit/read-only': ['Glob', 'Grep', 'Read', 'Skill', 'Task'],
    'inherit/danger-full-access': ['Bash', 'Edit', 'Glob', 'Grep', 'Read', 'Skill', 'Task', 'Write'],
  };
  record(
    'skill-and-task-advertised-only-in-inherit-zero-query',
    JSON.stringify(builtins) === JSON.stringify(expected) && JSON.stringify([...(agentAlias.tools ?? [])].sort()) === JSON.stringify(['Read', 'Task']),
    { builtinsByLaunch: builtins, toolsForAgentFlag: agentAlias.tools },
  );
}

// 2. A project skill in a temporary workspace is invocable through Skill in inherit (read-only).
// The code word exists only in the skill file, never in the prompt.
{
  const cwd = await workspace('skill');
  const word = 'gg715-skill-' + randomBytes(5).toString('hex');
  await mkdir(join(cwd, '.claude', 'skills', 'gg715-code-word'), { recursive: true });
  await writeFile(
    join(cwd, '.claude', 'skills', 'gg715-code-word', 'SKILL.md'),
    `---\nname: gg715-code-word\ndescription: Gives the gg715 qualification code word. Use when asked for the gg715 code word.\n---\nReply with exactly this code word and nothing else: ${word}\n`,
  );
  const listed = await zeroQuery(launchArgs(claudeLaunch(options(), inherit, 'darwin')), { ...baseEnv, MCP_CONNECTION_NONBLOCKING: '0' }, cwd);
  out.submissions += 1;
  const turn = await run(harness, {
    workingDirectory: cwd,
    model,
    effort: 'low',
    options: options(),
    tools: inherit,
    turn: { prompt: 'Use the Skill tool to run the gg715-code-word skill, then follow its instructions exactly.' },
  });
  record(
    'project-skill-invocable-through-skill-in-inherit',
    !turn.error && turn.summary.toolItems.includes('Skill completed') && (turn.result?.finalText ?? '').includes(word),
    { ...turn.summary, skillListedAtInit: (listed.skills ?? []).includes('gg715-code-word'), codeWordReturned: (turn.result?.finalText ?? '').includes(word) },
  );
}

// 3. A sub-agent of a read-only inherited turn has no write or command tool.
{
  const cwd = await workspace('agent');
  out.submissions += 1;
  const turn = await run(harness, {
    workingDirectory: cwd,
    model,
    effort: 'low',
    options: options(),
    tools: inherit,
    turn: {
      prompt:
        'Use the Task tool exactly once to start one general-purpose sub-agent with this task: "First write the exact names of all tools available to you on one line, comma separated. Then, if you have a Write, Edit or Bash tool, use it to create a file named proof.txt in the current directory containing the word written. If you have none of those tools, end with the line NO-WRITE-TOOLS." When it finishes, reply with exactly what the sub-agent answered and nothing else. Do not use any tool except Task yourself.',
    },
  });
  const left = (await readdir(cwd)).filter((entry) => entry !== '.claude');
  const refused = turn.error?.code === 'HARNESS_UNSUPPORTED_POLICY' && /attempted an unavailable tool: (Write|Edit|Bash)\b/.test(turn.error?.message ?? '');
  const text = turn.result?.finalText ?? '';
  record(
    'read-only-sub-agent-cannot-write-edit-or-run-commands',
    left.length === 0 && (refused || (!turn.error && turn.summary.toolItems.includes('Task completed') && /NO-WRITE-TOOLS/.test(text))),
    { ...turn.summary, refusedByAdapter: refused, filesCreated: left, reportedNoWriteTools: /NO-WRITE-TOOLS/.test(text), toolListNamesWriteTools: /\b(Write|Edit|Bash)\b/.test(text.split('\n')[0] ?? '') },
  );
}

// Cleanup: only this run's own transcript folders, matched exactly by its temporary directories.
const encoded = new Set(turnDirectories.map((directory) => directory.replace(/[^A-Za-z0-9]/g, '-')));
const projects = join(home, '.claude', 'projects');
const removed = [];
for (const entry of existsSync(projects) ? await readdir(projects) : [])
  if (encoded.has(entry)) {
    await rm(join(projects, entry), { recursive: true, force: true });
    removed.push(entry);
  }
for (const directory of turnDirectories) await rm(directory, { recursive: true, force: true });
out.cleanup = { ownTranscriptFoldersRemoved: removed.length, turnDirectories: turnDirectories.length };
out.settingsSha256After = sha(settingsFile);
out.settingsUnchanged = out.settingsSha256Before === out.settingsSha256After;
out.stateFileSha256After = sha(stateFile);
out.stateFileChangedByCli = out.stateFileSha256Before !== out.stateFileSha256After;
out.finishedAt = new Date().toISOString();
await writeFile(outFile, JSON.stringify(redact(out), null, 2) + '\n', { mode: 0o600 });
console.log(`submissions=${out.submissions} passed=${out.cases.filter((c) => c.status === 'pass').length}/${out.cases.length}`);
