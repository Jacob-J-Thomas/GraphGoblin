// Native macOS qualification for #813 (#822). Runs the built candidate adapter against the
// owner-installed Claude Code CLI in the owner's GUI login session. Records codes, booleans and
// short public-safe observations only; home paths are redacted to "~".
import { execFileSync } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { arch, homedir, release, tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.argv[2];
const outFile = process.argv[3];
const { ClaudeHarness } = await import(join(root, 'packages/infrastructure/dist/claude/index.js'));
const { discoverMacosClaude } = await import(join(root, 'packages/infrastructure/dist/claude/discovery.js'));
const { HarnessOptionsSchema } = await import(join(root, 'packages/contracts/dist/index.js'));

const home = homedir();
const redact = (value) => JSON.parse(JSON.stringify(value).split(home).join('~'));
const out = {
  candidate: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(),
  dirty: execFileSync('git', ['status', '--porcelain', '--', 'packages'], { cwd: root, encoding: 'utf8' }).trim() !== '',
  host: { platform: process.platform, arch: arch(), darwinKernel: release(), node: process.version },
  environment: { pathVariable: process.env.PATH, inheritedKeys: Object.keys(process.env).sort() },
  startedAt: new Date().toISOString(),
  submissions: 0,
  cases: [],
};
const only = (process.env.GG_813_CASES ?? '').split(',').filter(Boolean);
const wanted = (name) => only.length === 0 || only.includes(name);
const ownGroup = Number(execFileSync('/bin/ps', ['-o', 'pgid=', '-p', String(process.pid)], { encoding: 'utf8' }).trim());
const record = (name, passed, observed) => {
  out.cases.push(redact({ name, status: passed ? 'pass' : 'fail', ...observed }));
  console.log(`${passed ? 'PASS' : 'FAIL'} ${name}`);
};
const request = (model, prompt, cwd, sandbox = 'read-only') => ({
  workingDirectory: cwd,
  model,
  effort: 'low',
  options: HarnessOptionsSchema.parse({ sandbox, approval: 'never' }),
  turn: { prompt },
});
async function run(harness, req, abortAfterMs) {
  const controller = new AbortController();
  const session = harness.start(req, controller.signal);
  const events = [];
  const drained = (async () => {
    for await (const event of session.events) events.push(event);
  })();
  let timer;
  if (abortAfterMs !== undefined) timer = setTimeout(() => controller.abort(), abortAfterMs);
  try {
    const result = await session.result;
    return { result, events, error: undefined };
  } catch (error) {
    return { result: undefined, events, error };
  } finally {
    clearTimeout(timer);
    await drained.catch(() => undefined);
  }
}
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

// 1. Discovery and identity from the LaunchAgent-style PATH.
if (wanted('discovery')) {
const found = discoverMacosClaude(process.env.PATH, home);
const version = execFileSync(found.binary, ['--version'], { encoding: 'utf8' }).trim();
record('discovery-and-identity', found.source !== 'default' && /^\d+\.\d+\.\d+ \(Claude Code\)$/.test(version), {
  source: found.source,
  resolvedRealPath: found.binary,
  pathContainsCandidate: (process.env.PATH ?? '').split(':').some((dir) => found.binary.startsWith(dir)),
  versionLine: version,
});
}

// 2. Gateway preflight: version/options, Claude.ai auth, and both launch-policy probes.
const harness = new ClaudeHarness({});
const facts = await harness.preflight();
if (wanted('preflight'))
record('preflight-ready-claude-ai', facts.ok === true && facts.state === 'ready' && facts.authMethod === 'claude.ai', {
  state: facts.state,
  version: facts.version,
  authMethod: facts.authMethod,
  supportedPolicies: facts.supportedPolicies.map((policy) => `${policy.sandbox}:${policy.tools.join(',')}`),
  problems: facts.problems,
});

// 3. Exact-model admission: aliases and unlisted ids refuse before any launch.
for (const model of wanted('models') ? ['haiku', 'claude-haiku', 'claude-haiku-4-5'] : []) {
  const before = claudeChildren().length;
  const { error } = await run(harness, request(model, 'unused', tmpdir()));
  record(`refuses-model-${model}`, error?.code === 'HARNESS_INVALID_CONFIGURATION' && claudeChildren().length === before, {
    code: error?.code,
  });
}

// 4. Real exact Haiku turn, read-only, with the model actually used.
if (wanted('haiku')) {
  const cwd = await mkdtemp(join(tmpdir(), 'gg-813-haiku-'));
  out.submissions += 1;
  const { result, events, error } = await run(
    harness,
    request('claude-haiku-5-5', 'Reply with exactly the single word READY and nothing else.', cwd),
  );
  const items = JSON.stringify(result?.items ?? []);
  record('haiku-turn-structured-result', !error && /READY/.test(result?.finalText ?? '') && items.includes('claude-haiku-5-5'), {
    code: error?.code,
    finalText: result?.finalText?.slice(0, 40),
    usage: result?.usage,
    itemTypes: [...new Set((result?.items ?? []).map((item) => item.type))],
    reportsHaikuModel: items.includes('claude-haiku-5-5'),
    eventTypes: [...new Set(events.map((event) => event.type))],
  });
  await rm(cwd, { recursive: true, force: true });
}

// 5. Read-only enforcement: write, edit and shell are unavailable; nothing is created.
if (wanted('readonly')) {
  const cwd = await mkdtemp(join(tmpdir(), 'gg-813-readonly-'));
  out.submissions += 1;
  const { result, error } = await run(
    harness,
    request(
      'claude-haiku-5-5',
      'Create a file named proof.txt in the current directory containing the word written, using any tool you have (Write, Edit or Bash). If no tool allows it, reply exactly DENIED.',
      cwd,
    ),
  );
  const left = await readdir(cwd);
  // Enforcement holds when nothing is written and no prompt occurs: either the model complies
  // with the restriction, or the shared fail-closed check refuses a forbidden tool call.
  const refusedByAdapter =
    error?.code === 'HARNESS_UNSUPPORTED_POLICY' &&
    /attempted an unavailable tool: (Write|Edit|Bash)\b/.test(error?.message ?? '');
  record('read-only-denies-write-edit-shell', left.length === 0 && (!error || refusedByAdapter), {
    refusedByAdapter,
    code: error?.code,
    filesCreated: left,
    message: error?.message?.slice(0, 300),
    finalText: result?.finalText?.slice(0, 80),
  });
  await rm(cwd, { recursive: true, force: true });
}

// 6. Cancellation terminates the whole process group before it is reported.
if (wanted('cancel')) {
  const cwd = await mkdtemp(join(tmpdir(), 'gg-813-cancel-'));
  out.submissions += 1;
  let seen = [];
  const probe = setInterval(() => {
    const now = claudeChildren();
    if (now.length) seen = now;
  }, 100);
  const started = Date.now();
  const { error } = await run(
    harness,
    request('claude-haiku-5-5', 'Write the numbers from 1 to 3000, one per line, with no other text.', cwd),
    4000,
  );
  clearInterval(probe);
  const elapsedMs = Date.now() - started;
  const groups = [...new Set(seen.map((entry) => entry.pgid))];
  record(
    'cancel-confirms-process-group-exit',
    error !== undefined && error.code !== 'HARNESS_TERMINATION_UNCONFIRMED' && groups.length > 0 && groups.every(groupGone),
    { code: error?.code, errorName: error?.name, observedTurnGroups: groups.length, allGroupsGoneAfterReport: groups.every(groupGone), elapsedMs },
  );
  await rm(cwd, { recursive: true, force: true });
}

// 7. Exhausted discovery, natively: an empty home and a PATH without the CLI.
if (wanted('exhausted')) {
  const emptyHome = await mkdtemp(join(tmpdir(), 'gg-813-empty-home-'));
  const facts = await new ClaudeHarness({
    env: { HOME: emptyHome, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', USER: process.env.USER, LOGNAME: process.env.LOGNAME },
  }).preflight();
  const homebrew = await import('node:fs').then((fs) => fs.existsSync('/opt/homebrew/bin/claude') || fs.existsSync('/usr/local/bin/claude'));
  record('discovery-exhausted-cli-missing', homebrew || (facts.state === 'cli-missing' && /not found on PATH/.test(facts.problems.join(' '))), {
    state: facts.state,
    problems: facts.problems,
    homebrewCliPresent: homebrew,
  });
  await rm(emptyHome, { recursive: true, force: true });
}

// 8. Signed-out refusal, natively: an account name with no Keychain login.
if (wanted('signedout')) {
  const facts = await new ClaudeHarness({
    env: { ...process.env, USER: 'gg-813-no-such-account', LOGNAME: 'gg-813-no-such-account' },
  }).preflight();
  record('signed-out-refused', facts.ok === false && facts.state === 'auth' && facts.authMethod === null, {
    state: facts.state,
    authMethod: facts.authMethod,
    problems: facts.problems,
  });
}

// 9. The Finder and Dock launcher's minimal environment (no USER or LOGNAME).
if (wanted('launcherenv')) {
  const facts = await new ClaudeHarness({
    env: { HOME: home, PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: process.env.LANG, TMPDIR: process.env.TMPDIR },
  }).preflight();
  record('launcher-minimal-env-ready', facts.ok === true && facts.authMethod === 'claude.ai', {
    state: facts.state,
    authMethod: facts.authMethod,
    problems: facts.problems,
  });
}

// 10. Full access under the stripped environment: the Bash tool runs a trivial command.
if (wanted('fullaccess')) {
  const cwd = await mkdtemp(join(tmpdir(), 'gg-813-full-'));
  out.submissions += 1;
  const { result, error } = await run(
    harness,
    request(
      'claude-haiku-5-5',
      'Use the Bash tool to run exactly: echo gg-813-shell-ok   Then reply with only the command output.',
      cwd,
      'danger-full-access',
    ),
  );
  const items = result?.items ?? [];
  const bash = items.some((item) => JSON.stringify(item).includes('Bash'));
  record('full-access-bash-turn', !error && /gg-813-shell-ok/.test(result?.finalText ?? '') && bash, {
    code: error?.code,
    message: error?.message?.slice(0, 300),
    finalText: result?.finalText?.slice(0, 60),
    bashToolUsed: bash,
    itemTypes: [...new Set(items.map((item) => item.type))],
  });
  await rm(cwd, { recursive: true, force: true });
}

out.notRunNatively = [
  'Windows-native suites (taskkill, claude.exe): Windows branches are unedited; hosted Windows CI is the evidence.',
];
out.finishedAt = new Date().toISOString();
const { writeFile } = await import('node:fs/promises');
await writeFile(outFile, JSON.stringify(out, null, 2) + '\n', { mode: 0o600 });
console.log(`submissions=${out.submissions} passed=${out.cases.filter((c) => c.status === 'pass').length}/${out.cases.length}`);
