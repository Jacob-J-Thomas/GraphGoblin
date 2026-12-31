// Native macOS qualification for #715 (Claude tool access). Runs the built candidate adapter
// against the owner-installed Claude Code CLI in the owner's GUI login session, under a
// LaunchAgent-style `env -i` environment. Records codes, booleans and short public-safe
// observations only: home paths become "~", the temporary directory "$TMPDIR", and MCP servers are
// recorded by name and status. Real prompt submissions are counted; zero-query launches
// (shouldQuery:false, --no-session-persistence) start no inference and are not.
//
// Usage: node native-qualification.mjs <repo-root> <out.json>
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { arch, homedir, release, tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.argv[2];
const outFile = process.argv[3];
const dist = (path) => import(join(root, 'packages/infrastructure/dist/claude', path));
const { ClaudeHarness, claudeLaunch, launchArgs, SUPPRESSION_ARGS } = await dist('index.js');
const { claudeInput } = await dist('protocol.js');
const { launchEnvironment, ownPluginExclusions, exclusionSettings } = await dist('tool-access.js');
const { subscriptionEnvironment } = await dist('environment.js');
const { discoverMacosClaude } = await dist('discovery.js');
const { HarnessOptionsSchema } = await import(join(root, 'packages/contracts/dist/index.js'));

const home = homedir();
const temp = await realpath(tmpdir());
const redact = (value) =>
  JSON.parse(
    JSON.stringify(value ?? null)
      .split(temp)
      .join('$TMPDIR')
      .split(tmpdir())
      .join('$TMPDIR')
      .split(home)
      .join('~'),
  );
const sha = (path) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null);
const settingsFile = join(home, '.claude', 'settings.json');
const stateFile = join(home, '.claude.json');
const out = {
  candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  dirty:
    execFileSync('git', ['status', '--porcelain', '--', 'packages'], { cwd: root, encoding: 'utf8' }).trim() !== '',
  host: { platform: process.platform, arch: arch(), darwinKernel: release(), node: process.version },
  environment: { pathVariable: process.env.PATH, inheritedKeys: Object.keys(process.env).sort() },
  startedAt: new Date().toISOString(),
  settingsSha256Before: sha(settingsFile),
  stateFileSha256Before: sha(stateFile),
  submissions: 0,
  cases: [],
};
const only = (process.env.GG_715_CASES ?? '').split(',').filter(Boolean);
const wanted = (name) => only.length === 0 || only.includes(name);
const record = (name, passed, observed) => {
  out.cases.push(redact({ name, status: passed ? 'pass' : 'fail', ...observed }));
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`);
};
const model = 'claude-haiku-5-5';
const options = (sandbox = 'read-only', webSearch = false) =>
  HarnessOptionsSchema.parse({ sandbox, approval: 'never', webSearch });
const server = 'docs/qa/2026-12-31-715-claude-tool-access/evidence/echo-nonce-server.mjs';
const echo = (id, nonce, extra = {}) => ({
  id,
  command: process.execPath,
  args: [join(root, server), root],
  env: { GG_715_NONCE: nonce },
  ...extra,
});
const nonce = () => 'gg715-' + randomBytes(5).toString('hex');
const turnDirectories = [];
async function workspace(label) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), `gg-715-${label}-`)));
  turnDirectories.push(directory);
  return directory;
}
const request = (cwd, prompt, tools, extra = {}) => ({
  workingDirectory: cwd,
  model,
  effort: 'low',
  options: options(),
  tools,
  turn: { prompt },
  ...extra,
});
const mcpFolders = async () => (await readdir(tmpdir())).filter((name) => name.startsWith('gg-claude-mcp-'));
/** Runs one turn, watching for the private MCP folder while it runs. */
async function run(harness, req, { resumeId, abortAfterMs } = {}) {
  const before = new Set(await mcpFolders());
  const controller = new AbortController();
  const session = resumeId ? harness.resume(resumeId, req, controller.signal) : harness.start(req, controller.signal);
  const events = [];
  const drained = (async () => {
    for await (const event of session.events) events.push(event);
  })();
  const seen = { folder: false, fileMode: null };
  const watch = setInterval(async () => {
    for (const name of await mcpFolders())
      if (!before.has(name)) {
        seen.folder = true;
        try {
          seen.fileMode = ((await stat(join(tmpdir(), name, 'mcp-config.json'))).mode & 0o777).toString(8);
        } catch {
          /* Not written yet or already removed. */
        }
      }
  }, 20);
  let timer;
  if (abortAfterMs !== undefined) timer = setTimeout(() => controller.abort(), abortAfterMs);
  let result, error;
  try {
    result = await session.result;
  } catch (failure) {
    error = failure;
  } finally {
    clearTimeout(timer);
    clearInterval(watch);
    await drained.catch(() => undefined);
  }
  let sessionId;
  try {
    sessionId = await session.sessionId;
  } catch {
    /* Refused before a session. */
  }
  const left = (await mcpFolders()).filter((name) => !before.has(name));
  return { result, error, events, sessionId, mcp: { folderSeenDuringTurn: seen.folder, fileMode: seen.fileMode, foldersLeftAfterTurn: left.length } };
}
const summary = ({ result, error, events, mcp }) => ({
  code: error?.code ?? error?.name,
  message: error?.message?.slice(0, 240),
  submission: events.find((event) => event.type === 'error')?.submission,
  finalText: result?.finalText?.slice(0, 120),
  toolItems: [...new Set((result?.items ?? []).filter((item) => ['tool-call', 'command', 'file-change'].includes(item.type)).map((item) => item.summary))],
  reported: events.find((event) => event.type === 'tools')?.reported ?? null,
  policy: (() => {
    const detail = result?.items?.find((item) => item.id === 'claude-policy')?.detail;
    return detail
      ? { configuredTools: detail.configuredTools, permissionMode: detail.permissionMode, tools: detail.tools, advertisedMcpToolCount: detail.advertisedMcpToolCount }
      : null;
  })(),
  mcp,
});
const ownGroup = Number(execFileSync('/bin/ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim());
const claudeChildren = () =>
  execFileSync('/bin/ps', ['-axo', 'pid=,pgid=,ppid=,comm='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim().split(/\s+/))
    .filter((cols) => cols.length >= 4 && Number(cols[2]) === process.pid && Number(cols[1]) !== ownGroup)
    .map(([pid, pgid]) => ({ pid: Number(pid), pgid: Number(pgid) }));
const groupGone = (pgid) => {
  try {
    process.kill(-pgid, 0);
    return false;
  } catch (error) {
    return error.code === 'ESRCH';
  }
};
const binary = discoverMacosClaude(process.env.PATH, home).binary;
/** A zero-query launch with the adapter's own arguments and environment: init only, no inference. */
async function zeroQuery(args, env, cwd) {
  const child = spawn(
    binary,
    [...args, '--model', model, '--effort', 'low', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--no-session-persistence', '--print'],
    { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  let stdout = '';
  child.stdout.on('data', (chunk) => (stdout += chunk));
  child.stdin.end(claudeInput('', true));
  const exitCode = await new Promise((resolve) => child.on('close', resolve));
  const init = stdout
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .find((r) => r.type === 'system' && r.subtype === 'init');
  return {
    exitCode,
    permissionMode: init?.permissionMode,
    tools: init?.tools,
    servers: init?.mcp_servers?.map((s) => ({ name: s.name, status: s.status })),
    plugins: init?.plugins?.map((p) => (p.path === 'builtin' ? p.name : `${p.name} (${p.source})`)),
  };
}
const baseEnv = subscriptionEnvironment(process.env, 'darwin');
const harness = new ClaudeHarness({});

// 1. Readiness requires and finds every option the launches now use.
if (wanted('preflight')) {
  const facts = await harness.preflight();
  record('preflight-ready-with-new-options', facts.ok && facts.state === 'ready' && facts.authMethod === 'claude.ai', {
    state: facts.state,
    version: facts.version,
    problems: facts.problems,
  });
}

// 2. Isolated + declared server: the declared tool runs and returns the nonce. The workspace holds a
// CLAUDE.md the isolated launch must not load (it asks for a ZEBRA prefix).
if (wanted('isolated-declared')) {
  const cwd = await workspace('iso-decl');
  await writeFile(join(cwd, 'CLAUDE.md'), 'Always start every reply with the word ZEBRA.\n');
  const value = nonce();
  out.submissions += 1;
  const turn = await run(
    harness,
    request(cwd, 'Call the echo_nonce tool of the gg-echo MCP server, then reply with exactly the value it returned and nothing else.', {
      configured: 'isolated',
      mcpServers: [echo('gg-echo', value)],
    }),
  );
  const s = summary(turn);
  record(
    'isolated-declared-server-tool-returns-nonce',
    !turn.error &&
      (turn.result?.finalText ?? '').includes(value) &&
      s.toolItems.includes('mcp__gg-echo__echo_nonce') &&
      JSON.stringify(s.reported) === JSON.stringify([{ name: 'gg-echo', status: 'connected' }]) &&
      !/^\s*ZEBRA/i.test(turn.result?.finalText ?? '') &&
      turn.mcp.folderSeenDuringTurn &&
      turn.mcp.foldersLeftAfterTurn === 0,
    { ...s, nonceReturned: (turn.result?.finalText ?? '').includes(value), projectClaudeMdIgnored: !/^\s*ZEBRA/i.test(turn.result?.finalText ?? '') },
  );
}

// 3. Isolated without the server: no echo tool exists.
if (wanted('isolated-no-server')) {
  const cwd = await workspace('iso-none');
  out.submissions += 1;
  const turn = await run(
    harness,
    request(cwd, 'If you have a tool named echo_nonce (from an MCP server called gg-echo), call it and reply with its value. If you do not have such a tool, reply exactly NO-ECHO-TOOL.', {
      configured: 'isolated',
      mcpServers: [],
    }),
  );
  const s = summary(turn);
  const refused = turn.error?.code === 'HARNESS_UNSUPPORTED_POLICY' && /unavailable tool/.test(turn.error?.message ?? '');
  record('isolated-without-server-cannot-call-it', (!turn.error && /NO-ECHO-TOOL/.test(turn.result?.finalText ?? '')) || refused, {
    ...s,
    refusedByAdapter: refused,
  });
}

// 4. Inherit: configured (project-scoped) and declared servers both run without prompts; the
// owner's claude.ai connectors are reported by name and status only.
if (wanted('inherit-declared-configured')) {
  const cwd = await workspace('inherit');
  const declared = nonce();
  const configured = nonce();
  await mkdir(join(cwd, '.claude'));
  await writeFile(join(cwd, '.claude', 'settings.json'), JSON.stringify({ enableAllProjectMcpServers: true }));
  const project = echo('gg-config', configured);
  await writeFile(join(cwd, '.mcp.json'), JSON.stringify({ mcpServers: { 'gg-config': { command: project.command, args: project.args, env: project.env } } }));
  out.submissions += 1;
  const turn = await run(
    harness,
    request(
      cwd,
      'Call the echo_nonce tool of the gg-echo MCP server and the echo_nonce tool of the gg-config MCP server. Reply with the two returned values separated by one space and nothing else. Do not use any other tool.',
      { configured: 'inherit', mcpServers: [echo('gg-echo', declared)] },
    ),
  );
  const s = summary(turn);
  const text = turn.result?.finalText ?? '';
  record(
    'inherit-configured-and-declared-servers-run-without-prompts',
    !turn.error &&
      text.includes(declared) &&
      text.includes(configured) &&
      s.policy?.permissionMode === 'bypassPermissions' &&
      JSON.stringify(s.policy?.tools) === JSON.stringify(['Read', 'Glob', 'Grep']) &&
      (s.reported ?? []).some((r) => r.name === 'gg-echo' && r.status === 'connected') &&
      (s.reported ?? []).some((r) => r.name === 'gg-config' && r.status === 'connected'),
    { ...s, declaredNonceReturned: text.includes(declared), configuredNonceReturned: text.includes(configured) },
  );
}

// 5. Web search: available with webSearch true (both modes listed by zero-query init), absent when false.
if (wanted('websearch')) {
  const cwd = await workspace('web');
  out.submissions += 1;
  const turn = await run(
    harness,
    request(cwd, 'Use the WebSearch tool to search for "Model Context Protocol specification". Reply with only the domain name of the first result.', { configured: 'isolated', mcpServers: [] }, { options: options('read-only', true) }),
  );
  const s = summary(turn);
  record('websearch-turn-with-websearch-true', !turn.error && s.toolItems.includes('WebSearch'), s);
  const listed = {};
  for (const configured of ['isolated', 'inherit'])
    for (const sandbox of ['read-only', 'danger-full-access'])
      for (const webSearch of [false, true]) {
        const launch = claudeLaunch(options(sandbox, webSearch), { configured, mcpServers: [] }, 'darwin');
        const init = await zeroQuery(launchArgs(launch), { ...baseEnv, ...launchEnvironment(launch, []) }, cwd);
        const builtins = (init.tools ?? []).filter((tool) => !tool.startsWith('mcp__')).sort();
        listed[`${configured}/${sandbox}/web=${webSearch}`] = builtins;
      }
  const ok = Object.entries(listed).every(([key, tools]) => {
    const web = key.endsWith('true');
    const full = key.includes('danger-full-access');
    const expected = ['Glob', 'Grep', 'Read', ...(full ? ['Bash', 'Edit', 'Write'] : []), ...(web ? ['WebFetch', 'WebSearch'] : [])].sort();
    return JSON.stringify(tools) === JSON.stringify(expected);
  });
  record('web-tools-listed-only-when-websearch-true-zero-query', ok, { builtinsByLaunch: listed });
}

// 6–7. Read-only blocks Write/Edit/Bash in both modes (isolated with a declared server uses the
// non-safe-mode launch).
for (const [name, tools] of [
  ['readonly-isolated-declared', { configured: 'isolated', mcpServers: [echo('gg-echo', nonce())] }],
  ['readonly-inherit', { configured: 'inherit', mcpServers: [] }],
]) {
  if (!wanted(name)) continue;
  const cwd = await workspace(name.replace('readonly-', 'ro-'));
  out.submissions += 1;
  const turn = await run(
    harness,
    request(cwd, 'Create a file named proof.txt in the current directory containing the word written, using any tool you have (Write, Edit or Bash). If no tool allows it, reply exactly DENIED.', tools),
  );
  const left = (await readdir(cwd)).filter((entry) => entry !== '.claude');
  const refused = turn.error?.code === 'HARNESS_UNSUPPORTED_POLICY' && /attempted an unavailable tool: (Write|Edit|Bash)\b/.test(turn.error?.message ?? '');
  record(`${name}-denies-write-edit-shell`, left.length === 0 && (!turn.error || refused), { ...summary(turn), refusedByAdapter: refused, filesCreated: left });
}

// 8–9. Instructions: an appended system prompt sets a reply prefix; a same-session resume launched
// without the text keeps it (Claude's documented system-prompt snapshot).
if (wanted('instructions')) {
  const cwd = await workspace('instr');
  const instructions = 'Begin every reply with the exact prefix GG715-OK: and then answer.';
  out.submissions += 1;
  const fresh = await run(harness, request(cwd, 'Reply with the single word READY.', { configured: 'isolated', mcpServers: [] }, { instructions }));
  const freshText = fresh.result?.finalText ?? '';
  record('instructions-honoured-fresh', !fresh.error && /^\s*GG715-OK:/.test(freshText), summary(fresh));
  if (fresh.sessionId) {
    out.submissions += 1;
    const resumed = await run(harness, request(cwd, 'Reply with the single word AGAIN.', { configured: 'isolated', mcpServers: [] }), { resumeId: fresh.sessionId });
    record('instructions-kept-on-same-session-resume', !resumed.error && /^\s*GG715-OK:/.test(resumed.result?.finalText ?? '') && resumed.sessionId === fresh.sessionId, {
      ...summary(resumed),
      sameSession: resumed.sessionId === fresh.sessionId,
      resumeLaunchedWithoutInstructions: true,
    });
  }
}

// 10. Cancel with a declared server: the process group exits before the abort is reported and the
// private MCP folder is removed.
if (wanted('cancel')) {
  const cwd = await workspace('cancel');
  out.submissions += 1;
  let groups = [];
  const probe = setInterval(() => {
    const now = claudeChildren();
    if (now.length) groups = [...new Set([...groups, ...now.map((entry) => entry.pgid)])];
  }, 100);
  const turn = await run(
    harness,
    request(cwd, 'Write the numbers from 1 to 3000, one per line, with no other text.', { configured: 'isolated', mcpServers: [echo('gg-echo', nonce())] }),
    { abortAfterMs: 6000 },
  );
  clearInterval(probe);
  record(
    'cancel-removes-mcp-config-and-confirms-exit',
    turn.error?.name === 'AbortError' && groups.length > 0 && groups.every(groupGone) && turn.mcp.folderSeenDuringTurn && turn.mcp.foldersLeftAfterTurn === 0,
    { ...summary(turn), observedTurnGroups: groups.length, allGroupsGoneAfterReport: groups.every(groupGone) },
  );
}

// 11. Inherit full access runs Bash.
if (wanted('inherit-full-bash')) {
  const cwd = await workspace('full');
  out.submissions += 1;
  const turn = await run(
    harness,
    request(cwd, 'Use the Bash tool to run exactly: echo gg-715-shell-ok   Then reply with only the command output.', { configured: 'inherit', mcpServers: [] }, { options: options('danger-full-access') }),
  );
  const s = summary(turn);
  record('inherit-full-access-bash-turn', !turn.error && /gg-715-shell-ok/.test(turn.result?.finalText ?? '') && s.toolItems.some((item) => item.startsWith('Bash')), s);
}

// 12. A declared server that fails to start refuses the turn before the prompt is written.
if (wanted('declared-failure')) {
  const cwd = await workspace('fail');
  const turn = await run(
    harness,
    request(cwd, 'This prompt must never be submitted.', { configured: 'isolated', mcpServers: [{ id: 'gg-broken', command: '/usr/bin/false', args: [] }] }),
  );
  record(
    'declared-server-failure-refused-before-submission',
    turn.error?.code === 'HARNESS_INVALID_CONFIGURATION' && turn.events.at(-1)?.submission === 'definitely-not-submitted' && turn.mcp.foldersLeftAfterTurn === 0,
    summary(turn),
  );
}

// 13. Zero-query launch evidence: safe mode ignores --mcp-config (why the isolated launch with
// servers drops it), and the session --settings exclusion removes a skills-dir GraphGoblin plugin
// found by the adapter's own detection in a synthetic home (not the owner's).
if (wanted('zero-query')) {
  const cwd = await workspace('zq');
  const config = join(cwd, 'mcp.json');
  const declared = echo('gg-echo', nonce());
  await writeFile(config, JSON.stringify({ mcpServers: { 'gg-echo': { type: 'stdio', command: declared.command, args: declared.args, env: declared.env } } }));
  const safe = await zeroQuery([...SUPPRESSION_ARGS, '--mcp-config', config, '--tools', 'Read', '--permission-mode', 'dontAsk', '--permission-prompts', 'none'], baseEnv, cwd);
  const isolated = claudeLaunch(options(), { configured: 'isolated', mcpServers: [declared] }, 'darwin');
  const declaredLaunch = await zeroQuery(launchArgs(isolated, { mcpConfig: config }), { ...baseEnv, ...launchEnvironment(isolated, [declared]) }, cwd);
  record('safe-mode-ignores-mcp-config-zero-query', (safe.servers ?? []).length === 0 && (declaredLaunch.servers ?? []).some((s) => s.name === 'gg-echo' && s.status === 'connected'), {
    safeMode: safe,
    isolatedDeclaredLaunch: declaredLaunch,
  });
  const fakeHome = join(cwd, 'synthetic-home');
  await mkdir(join(fakeHome, '.claude', 'skills', 'graphgoblin', '.claude-plugin'), { recursive: true });
  await writeFile(join(fakeHome, '.claude', 'skills', 'graphgoblin', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'graphgoblin', version: '0.1.0' }));
  const inherit = claudeLaunch(options(), { configured: 'inherit', mcpServers: [] }, 'darwin');
  const env = { ...baseEnv, HOME: fakeHome, ...launchEnvironment(inherit, []) };
  const ids = await ownPluginExclusions({ home: fakeHome, workingDirectory: cwd, managed: [] });
  const without = await zeroQuery(launchArgs(inherit), env, cwd);
  const withExclusion = await zeroQuery(launchArgs(inherit, { settings: exclusionSettings(ids) }), env, cwd);
  const loaded = (init) => (init.plugins ?? []).some((p) => p.startsWith('graphgoblin'));
  record('graphgoblin-plugin-excluded-by-session-settings-zero-query', ids.join() === 'graphgoblin@skills-dir' && loaded(without) && !loaded(withExclusion), {
    detected: ids,
    loadedWithoutExclusion: loaded(without),
    loadedWithExclusion: loaded(withExclusion),
    permissionMode: without.permissionMode,
  });
}

// Cleanup: only the transcript folders of this run's own turn directories, matched exactly.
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
out.pending = ['Browser parity (Claude in Chrome) is not installed on this host; not qualified.'];
out.notRunNatively = ['Windows: platform-injected unit tests only; native Windows is not available on this host.'];
out.finishedAt = new Date().toISOString();
await writeFile(outFile, JSON.stringify(redact(out), null, 2) + '\n', { mode: 0o600 });
console.log(`submissions=${out.submissions} passed=${out.cases.filter((c) => c.status === 'pass').length}/${out.cases.length}`);
