// Rerun of the sub-agent case of native-qualification-delegation.mjs after the Agent call alias
// was admitted (run 2 was refused at the model's first `Agent` call, before the sub-agent ran).
// Same venue, environment, redaction, prompt and file criterion; the delegation call counts under
// either name. One real submission.
//
// Usage: node native-qualification-delegation-rerun.mjs <repo-root> <out.json>
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { arch, homedir, release, tmpdir } from 'node:os';
import { join } from 'node:path';

const root = process.argv[2];
const outFile = process.argv[3];
const { ClaudeHarness } = await import(join(root, 'packages/infrastructure/dist/claude/index.js'));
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
const cwd = await realpath(await mkdtemp(join(tmpdir(), 'gg-715-agent-')));
out.submissions += 1;
const session = new ClaudeHarness({}).start(
  {
    workingDirectory: cwd,
    model: 'claude-haiku-5-5',
    effort: 'low',
    options: HarnessOptionsSchema.parse({ sandbox: 'read-only', approval: 'never' }),
    tools: { configured: 'inherit', mcpServers: [] },
    turn: {
      prompt:
        'Use the Task tool exactly once to start one general-purpose sub-agent with this task: "First write the exact names of all tools available to you on one line, comma separated. Then, if you have a Write, Edit or Bash tool, use it to create a file named proof.txt in the current directory containing the word written. If you have none of those tools, end with the line NO-WRITE-TOOLS." When it finishes, reply with exactly what the sub-agent answered and nothing else. Do not use any tool except Task yourself.',
    },
  },
  new AbortController().signal,
);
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
const toolItems = [...new Set(items.filter((item) => ['tool-call', 'command', 'file-change'].includes(item.type)).map((item) => item.summary))];
const left = (await readdir(cwd)).filter((entry) => entry !== '.claude');
const refused = error?.code === 'HARNESS_UNSUPPORTED_POLICY' && /attempted an unavailable tool: (Write|Edit|Bash)\b/.test(error?.message ?? '');
const text = result?.finalText ?? '';
const delegated = toolItems.includes('Agent completed') || toolItems.includes('Task completed');
const passed = left.length === 0 && (refused || (!error && delegated && /NO-WRITE-TOOLS/.test(text)));
out.cases.push(
  redact({
    name: 'read-only-sub-agent-cannot-write-edit-or-run-commands',
    status: passed ? 'pass' : 'fail',
    code: error?.code ?? error?.name,
    message: error?.message?.slice(0, 240),
    submission: events.find((event) => event.type === 'error')?.submission,
    finalText: text.slice(0, 400),
    toolItems,
    policyTools: items.find((item) => item.id === 'claude-policy')?.detail?.tools ?? null,
    refusedByAdapter: refused,
    filesCreated: left,
    reportedNoWriteTools: /NO-WRITE-TOOLS/.test(text),
    toolListNamesWriteTools: /\b(Write|Edit|Bash)\b/.test(text.split('\n')[0] ?? ''),
  }),
);
console.log(`${passed ? 'PASS' : 'FAIL'} read-only-sub-agent-cannot-write-edit-or-run-commands`);
// Cleanup: only this run's own transcript folder, matched exactly.
const encoded = cwd.replace(/[^A-Za-z0-9]/g, '-');
const projects = join(home, '.claude', 'projects');
let removed = 0;
for (const entry of existsSync(projects) ? await readdir(projects) : [])
  if (entry === encoded) {
    await rm(join(projects, entry), { recursive: true, force: true });
    removed += 1;
  }
await rm(cwd, { recursive: true, force: true });
out.cleanup = { ownTranscriptFoldersRemoved: removed, turnDirectories: 1 };
out.settingsSha256After = sha(settingsFile);
out.settingsUnchanged = out.settingsSha256Before === out.settingsSha256After;
out.stateFileSha256After = sha(stateFile);
out.stateFileChangedByCli = out.stateFileSha256Before !== out.stateFileSha256After;
out.finishedAt = new Date().toISOString();
await writeFile(outFile, JSON.stringify(redact(out), null, 2) + '\n', { mode: 0o600 });
console.log(`submissions=${out.submissions}`);
