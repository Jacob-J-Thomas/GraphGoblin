// Native macOS qualification for #715 review round 2 (P2-B): do inherited hook records arrive
// after the result record, and does the adapter keep the turn's outcome when they do? Same venue,
// environment and redaction as native-qualification.mjs. Session hooks come only from a session
// `--settings` JSON (flag settings load under `--setting-sources user`); no personal file is
// edited, and the adapter's production code never adds hooks: run 2 injects them through this
// probe's own runner wrapper. Two real submissions.
//
// Usage: node native-qualification-late-hooks.mjs <repo-root> <out.json>
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { arch, homedir, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const root = process.argv[2];
const outFile = process.argv[3];
const dist = (path) => import(join(root, 'packages/infrastructure/dist/claude', path));
const { ClaudeHarness, claudeLaunch, launchArgs } = await dist('index.js');
const { ClaudeAccumulator, JsonLines, claudeInput } = await dist('protocol.js');
const { launchEnvironment } = await dist('tool-access.js');
const { runClaudeProcess } = await dist('process.js');
const { subscriptionEnvironment } = await dist('environment.js');
const { discoverMacosClaude } = await dist('discovery.js');
const { HarnessOptionsSchema } = await import(join(root, 'packages/contracts/dist/index.js'));

const home = homedir();
const temp = await realpath(tmpdir());
const redact = (value) =>
  JSON.parse(JSON.stringify(value ?? null).split(temp).join('$TMPDIR').split(tmpdir()).join('$TMPDIR').split(home).join('~'));
const sha = (path) => (existsSync(path) ? createHash('sha256').update(readFileSync(path)).digest('hex') : null);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' });
const settingsFile = join(home, '.claude', 'settings.json');
const stateFile = join(home, '.claude.json');
const out = {
  candidate: git('rev-parse', 'HEAD').trim(),
  claudeAdapterDirty: git('status', '--porcelain', '--', 'packages/infrastructure').trim() !== '',
  otherDirtyPaths: git('status', '--porcelain', '--', 'packages').split('\n').filter(Boolean).map((line) => line.slice(3)),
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
const inherit = claudeLaunch(HarnessOptionsSchema.parse({ sandbox: 'read-only', approval: 'never' }), { configured: 'inherit', mcpServers: [] }, 'darwin');
const env = { ...subscriptionEnvironment(process.env, 'darwin'), ...launchEnvironment(inherit, []) };
const binary = discoverMacosClaude(process.env.PATH, home).binary;
const prompt = 'Use the Read tool to read hello.txt in the current directory and reply with its content only.';
const folders = [];
async function workspace(label) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), `gg-715-${label}-`)));
  folders.push(directory);
  await writeFile(join(directory, 'hello.txt'), 'hello from gg715\n');
  return directory;
}
/** A SessionEnd hook and an async PostToolUse hook, each writing a marker in the workspace. */
const hooks = (cwd) =>
  JSON.stringify({
    hooks: {
      SessionEnd: [{ hooks: [{ type: 'command', command: `/usr/bin/touch '${join(cwd, 'session-end.marker')}'` }] }],
      PostToolUse: [
        {
          matcher: 'Read',
          hooks: [{ type: 'command', command: `/bin/sleep 2; /usr/bin/touch '${join(cwd, 'post-tool-async.marker')}'`, async: true }],
        },
      ],
    },
  });
const markers = (cwd) => ['session-end.marker', 'post-tool-async.marker'].filter((name) => existsSync(join(cwd, name)));
const shape = (r) => (r.type === 'system' ? `system/${r.subtype}${r.hook_event ? ':' + r.hook_event : ''}` : r.type);

// 1. Raw CLI, the candidate's inherit arguments plus session hooks: where do hook records land?
// Then replay that exact stream through the built adapter's accumulator.
{
  const cwd = await workspace('late-raw');
  out.submissions += 1;
  const started = Date.now();
  const child = spawn(
    binary,
    [...launchArgs(inherit, { settings: hooks(cwd) }), '--model', model, '--effort', 'low', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--print'],
    { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] },
  );
  let stdout = '';
  let pending = '';
  const timeline = [];
  child.stdout.on('data', (chunk) => {
    stdout += chunk;
    pending += chunk;
    let index;
    while ((index = pending.indexOf('\n')) !== -1) {
      const line = pending.slice(0, index);
      pending = pending.slice(index + 1);
      if (line.trim()) timeline.push({ ms: Date.now() - started, record: shape(JSON.parse(line)) });
    }
  });
  child.stdin.end(claudeInput(prompt));
  const exitCode = await new Promise((resolve) => child.on('close', resolve));
  const exitedMs = Date.now() - started;
  const markersAtExit = markers(cwd);
  await delay(4000);
  const markersLater = markers(cwd);
  const resultIndex = timeline.findIndex((entry) => entry.record === 'result');
  const resultMs = timeline[resultIndex]?.ms ?? null;
  const afterResult = timeline.slice(resultIndex + 1).map((entry) => ({ record: entry.record, msAfterResult: entry.ms - resultMs }));
  const hookRecords = timeline.filter((entry) => entry.record.startsWith('system/hook_')).map((entry) => entry.record);
  // Replay through the adapter's protocol, as the harness feeds it.
  const accumulator = new ClaudeAccumulator({ policy: inherit.policy, access: inherit, model, mode: 'fresh' });
  const parser = new JsonLines();
  let replayError;
  let completedText;
  let snapshot;
  const lateItems = [];
  try {
    for (const raw of [...parser.push(Buffer.from(stdout)), ...parser.finish()]) {
      const events = accumulator.push(raw);
      if (raw.type === 'result') {
        snapshot = JSON.stringify(accumulator.finish());
        completedText = accumulator.finish().finalText;
      } else if (snapshot !== undefined)
        for (const event of events) if (event.type === 'item') lateItems.push({ summary: event.item.summary, inert: event.item.inert === true });
    }
  } catch (failure) {
    replayError = failure?.message?.slice(0, 240);
  }
  const rawResult = stdout.split('\n').filter(Boolean).map((line) => JSON.parse(line)).find((r) => r.type === 'result');
  record(
    'raw-cli-hook-records-relative-to-result',
    exitCode === 0 && resultIndex !== -1 && hookRecords.length > 0,
    {
      exitCode,
      resultMs,
      exitedMs,
      recordsAfterResult: afterResult,
      hookRecords,
      markersAtExit,
      markersFourSecondsLater: markersLater,
    },
  );
  record(
    'adapter-replay-keeps-outcome-with-late-hook-records',
    !replayError && completedText === rawResult?.result && JSON.stringify(accumulator.finish()) === snapshot && lateItems.every((item) => !item.inert),
    {
      replayError,
      finalText: completedText?.slice(0, 80),
      matchesRawResult: completedText === rawResult?.result,
      outcomeUnchangedAfterLateRecords: snapshot !== undefined && JSON.stringify(accumulator.finish()) === snapshot,
      lateItems,
    },
  );
}

// 2. End to end through the adapter: the probe's own runner adds the same session hooks to the
// turn launch only (the adapter never does), and the turn must complete with its output.
{
  const cwd = await workspace('late-adapter');
  const runner = (request, onStdout) => {
    const turn = request.args.includes('--model') && !request.args.includes('--no-session-persistence');
    if (!turn || request.args.includes('--settings')) return runClaudeProcess(request, onStdout);
    const index = request.args.indexOf('--tools');
    const args = [...request.args.slice(0, index), '--settings', hooks(cwd), ...request.args.slice(index)];
    return runClaudeProcess({ ...request, args }, onStdout);
  };
  out.submissions += 1;
  const session = new ClaudeHarness({ runner }).start(
    {
      workingDirectory: cwd,
      model,
      effort: 'low',
      options: HarnessOptionsSchema.parse({ sandbox: 'read-only', approval: 'never' }),
      tools: { configured: 'inherit', mcpServers: [] },
      turn: { prompt },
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
  await delay(4000);
  const sequence = events.map((event) => (event.type === 'item' ? `item:${event.item.summary}` : event.type));
  const completeAt = sequence.indexOf('turn-complete');
  record(
    'adapter-turn-completes-with-inherited-hooks',
    !error && /hello from gg715/.test(result?.finalText ?? '') && completeAt !== -1,
    {
      code: error?.code,
      message: error?.message?.slice(0, 240),
      finalText: result?.finalText?.slice(0, 80),
      hookEvents: sequence.filter((entry) => entry.startsWith('item:Claude hook')),
      eventSequenceTail: sequence.slice(-8),
      transcriptHookItems: (result?.items ?? []).filter((item) => item.summary.startsWith('Claude hook')).map((item) => item.summary),
      markers: markers(cwd),
    },
  );
}

// Cleanup: only this run's own transcript folders, matched exactly, then its own folders.
const encoded = new Set(folders.map((directory) => directory.replace(/[^A-Za-z0-9]/g, '-')));
const projects = join(home, '.claude', 'projects');
let removed = 0;
for (const entry of existsSync(projects) ? await readdir(projects) : [])
  if (encoded.has(entry)) {
    await rm(join(projects, entry), { recursive: true, force: true });
    removed += 1;
  }
for (const directory of folders) await rm(directory, { recursive: true, force: true });
out.cleanup = { ownTranscriptFoldersRemoved: removed, turnDirectories: folders.length };
out.settingsSha256After = sha(settingsFile);
out.settingsUnchanged = out.settingsSha256Before === out.settingsSha256After;
out.stateFileSha256After = sha(stateFile);
out.stateFileChangedByCli = out.stateFileSha256Before !== out.stateFileSha256After;
out.finishedAt = new Date().toISOString();
await writeFile(outFile, JSON.stringify(redact(out), null, 2) + '\n', { mode: 0o600 });
console.log(`submissions=${out.submissions} passed=${out.cases.filter((c) => c.status === 'pass').length}/${out.cases.length}`);
