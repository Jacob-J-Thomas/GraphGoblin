import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import os from 'node:os';

const root = 'C:/Users/98jak/Documents/Codex/2026-11-29/begin-graphgoblin-implementation-using-this-handoff/work/qa618-execution';
const snapshot = 'G:/ggq/gg-618-qa/GraphGoblin';
const git = args => execFileSync('git', args, { cwd: snapshot, encoding: 'utf8' }).trim();
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const packageRoots = ['apps/api', 'packages/contracts', 'packages/domain', 'packages/engine', 'packages/adapter-codex', 'packages/adapter-jev', 'packages/infrastructure'];
const sourcePaths = git(['ls-files', ...packageRoots]).split('\n').filter(x => /(?:^|\/)src\/.*\.ts$/.test(x) && !/\.(?:test|spec)\.ts$/.test(x));
sourcePaths.push('pnpm-lock.yaml', 'package.json', 'apps/api/package.json', 'AGENTS.md', 'docs/15-issue-workflow.md');
const sources = [];
for (const path of sourcePaths) sources.push({ path, sha256: sha256(await fs.readFile(join(snapshot, path))) });
const builds = [];
async function walk(directory) {
  for (const item of await fs.readdir(join(snapshot, directory), { withFileTypes: true })) {
    const path = directory + '/' + item.name;
    if (item.isDirectory()) await walk(path);
    else if (/\.js$/.test(item.name)) builds.push({ path, sha256: sha256(await fs.readFile(join(snapshot, path))) });
  }
}
for (const pkg of packageRoots) await walk(pkg + '/dist');
const drivers = [];
for (const name of await fs.readdir(join(root, 'drivers'))) if (name.endsWith('.mjs')) drivers.push({ path: 'drivers/' + name, sha256: sha256(await fs.readFile(join(root, 'drivers', name))) });
const value = { recordedAt: new Date().toISOString(), candidate: git(['rev-parse', 'HEAD']), candidateTree: git(['rev-parse', 'HEAD^{tree}']), target: 'c910c30f1cc91b7c52915bc4c25d9e45d4853fa4', targetTree: git(['rev-parse', 'c910c30f1cc91b7c52915bc4c25d9e45d4853fa4^{tree}']), status: git(['status', '--porcelain']), changedPaths: git(['diff', '--name-only', 'c910c30f1cc91b7c52915bc4c25d9e45d4853fa4', 'HEAD']).split('\n'), runtime: { node: process.version, executable: process.execPath, platform: process.platform, arch: process.arch, osRelease: os.release(), osVersion: os.version() }, sources, builds, drivers };
await fs.writeFile(join(root, 'source-build-binding.json'), JSON.stringify(value, null, 2) + '\n');
console.log(JSON.stringify({ candidate: value.candidate, sourceFiles: sources.length, buildFiles: builds.length, dirty: !!value.status }));
