import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import { mkdir, readFile, readdir, writeFile, lstat } from 'node:fs/promises';
import { join, relative, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const qa = dirname(fileURLToPath(import.meta.url));
const repo = process.argv[2];
const candidate = 'dde111a00e6f372a2b8d86866eba5629746d8fbf';
const target = 'bc25feb68d12b08dc02308838aa398f0cbc0c87e';
const raw = join(qa, 'restricted-raw');
const packet = join(qa, 'packet');
await mkdir(raw, { recursive: true });
await mkdir(packet, { recursive: true });
const sha = data => createHash('sha256').update(data).digest('hex');
const git = (...args) => execFileSync('C:/Program Files/Git/cmd/git.exe', args, { cwd: repo, env: process.env, windowsHide: true, encoding: 'utf8' }).trim();
assert.equal(git('rev-parse', 'HEAD'), candidate);
assert.equal(git('status', '--porcelain'), '');
assert.match(process.version, /^v22\./);
assert.ok(Number(process.versions.node.split('.')[1]) >= 23);
assert.equal(Object.keys(process.env).some(k => /^(GG_|JEV_|OPENAI_|ANTHROPIC_|NODE_OPTIONS)/i.test(k)), false);
const release = { candidate, target, observedAt: new Date().toISOString(), nodeVersion: process.version, nodeSha256: sha(await readFile(process.execPath)), lockSha256: sha(await readFile(join(repo, 'pnpm-lock.yaml'))), planSha256: sha(await readFile(join(qa, 'acceptance-plan.md.txt'))), environmentNames: Object.keys(process.env).sort(), inputs: [] };
for (const path of git('diff', '--name-only', target, candidate).split(/\r?\n/)) release.inputs.push({ path, sha256: sha(await readFile(join(repo, path))) });
await writeFile(join(packet, 'release-binding.json'), JSON.stringify(release, null, 2) + '\n');
const stages = [];
async function run(name, command, args, cwd = repo, extra = {}, limit = 600_000) {
  console.log(`Starting ${name}`);
  const started = new Date().toISOString();
  const child = spawn(command, args, { cwd, env: { ...process.env, ...extra }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  const chunks = [];
  child.stdout.on('data', chunk => chunks.push(chunk));
  child.stderr.on('data', chunk => chunks.push(chunk));
  let expired = false;
  const timeout = setTimeout(() => { expired = true; child.kill(); }, limit);
  const code = await new Promise((resolve, reject) => { child.once('error', reject); child.once('close', resolve); });
  clearTimeout(timeout);
  const bytes = Buffer.concat(chunks);
  await writeFile(join(raw, `${name}.log`), bytes);
  let sanitized = bytes.toString('utf8').replaceAll(repo, '<CANDIDATE>').replaceAll(repo.replaceAll('/', '\\'), '<CANDIDATE>').replaceAll(qa, '<QA_ROOT>').replaceAll(qa.replaceAll('/', '\\'), '<QA_ROOT>');
  sanitized = sanitized.replace(/[A-Za-z]:[\\/]Users[\\/][^\r\n"']*/gi, '<REDACTED_PERSONAL_PATH>');
  await writeFile(join(packet, `${name}.log.txt`), sanitized);
  const record = { name, command: command === process.execPath ? 'node' : 'existing pnpm.exe (pnpm.cmd forwarding target)', args: args.map(x => x.replaceAll(repo, '<CANDIDATE>').replaceAll(qa, '<QA_ROOT>')), started, ended: new Date().toISOString(), exitCode: code, expired, status: code === 0 && !expired ? 'PASS' : expired ? 'INCONCLUSIVE' : 'FAIL' };
  stages.push(record);
  await writeFile(join(packet, 'stages.json'), JSON.stringify(stages, null, 2) + '\n');
  console.log(`${name}: ${record.status}`);
  return record;
}
async function portPool() {
  for (let attempt = 0; attempt < 20; attempt++) {
    const first = createServer();
    await new Promise((resolve, reject) => { first.once('error', reject); first.listen(0, '127.0.0.1', resolve); });
    const start = first.address().port;
    const servers = [first];
    let valid = start + 19 < 65535 && start > 10000;
    try {
      for (let i = 1; valid && i < 20; i++) {
        const server = createServer(); servers.push(server);
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(start + i, '127.0.0.1', resolve); });
      }
    } catch { valid = false; }
    await Promise.all(servers.map(server => new Promise(resolve => server.listening ? server.close(resolve) : resolve())));
    if (valid) {
      await writeFile(join(packet, 'port-pool.json'), JSON.stringify({ start, count: 20, verified: true, releasedAt: new Date().toISOString(), excludedOwnerPorts: [4747, 4748], qualification: 'Native suite consumes its fixed 20-port range; new stable-update case independently binds port zero.' }, null, 2) + '\n');
      return { GG_TEST_PORT_START: String(start), GG_TEST_PORT_COUNT: '20' };
    }
  }
  throw new Error('No verified dynamic 20-port pool');
}
assert.equal((await run('independent-build', 'C:/nvm4w/nodejs/node_modules/pnpm/pnpm.exe', ['build'], repo, {}, 300_000)).status, 'PASS', 'Build failure prevents candidate execution');
const artifacts = [];
async function walk(path) { for (const entry of await readdir(join(repo, path), { withFileTypes: true })) { const file = `${path}/${entry.name}`; if (entry.isDirectory()) await walk(file); else if (entry.isFile()) artifacts.push({ path: file, sha256: sha(await readFile(join(repo, file))) }); } }
for (const path of ['apps/api/dist', 'apps/web/dist', 'apps/web/dist-goblin']) await walk(path);
await writeFile(join(packet, 'built-inputs.json'), JSON.stringify({ candidate, artifacts }, null, 2) + '\n');
await run('api-identity', process.execPath, [join(repo, 'node_modules/vitest/vitest.mjs'), 'run', 'src/instance-identity.test.ts', '--maxWorkers=1', '--no-file-parallelism'], join(repo, 'apps/api'), {}, 180_000);
await run('tooling-identity-evidence', process.execPath, [join(repo, 'node_modules/vitest/vitest.mjs'), 'run', 'scripts/launcher-identity.test.mjs', 'scripts/windows-launcher-evidence.test.mjs', '--maxWorkers=1', '--no-file-parallelism'], join(repo, 'tooling'), {}, 180_000);
const pool = await portPool();
await run('native-update-readiness-alias', process.execPath, ['--test', '--test-concurrency=1', '--test-name-pattern=stable enrollment|readiness, reuse|junction and directory symlink', 'tooling/scripts/windows-launcher.acceptance.mjs'], repo, pool, 600_000);
await run('independent-cli-controls', process.execPath, [join(qa, 'supplemental-controls.mjs'), repo, packet], repo, {}, 240_000);
await run('native-helper', process.execPath, ['--test', '--test-concurrency=1', 'tooling/scripts/windows-launcher-helper.acceptance.mjs'], repo, {}, 360_000);
assert.equal(git('rev-parse', 'HEAD'), candidate);
assert.equal(git('status', '--porcelain'), '');
await writeFile(join(packet, 'final-state.json'), JSON.stringify({ candidateUnchanged: true, trackedWorktreeClean: true, endedAt: new Date().toISOString(), stages }, null, 2) + '\n');
console.log('Independent execution finished; report adjudication remains.');
process.exitCode = stages.some(x => x.status !== 'PASS') ? 1 : 0;
