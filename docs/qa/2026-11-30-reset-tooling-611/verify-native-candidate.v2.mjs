import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, link, lstat, mkdir, readFile, readdir, readlink, realpath, writeFile } from 'node:fs/promises';
import { release } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const ISSUE = 611;
export const TARGET = '0f8a1f97a3f43c4d96619b0862f9f80276e24f90';
export const SCRIPT_PATH = 'docs/qa/2026-11-30-reset-tooling-611/verify-native-candidate.v2.mjs';
export const RESULT_NAME = 'NATIVE-CANDIDATE-RESULT.json';
export const CHILD_TIMEOUT_MS = 60_000;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SOURCE_PATHS = [
  'apps/api/src/reset/reset.ts',
  'apps/api/src/reset/reset-sidecars.test.ts',
  'apps/api/src/reset/store-copy.ts',
  'apps/api/src/reset/tree.ts',
  'apps/api/src/reset/__fixtures__/seed-stores.ts',
  'apps/api/src/reset/__fixtures__/stores.ts',
  'apps/api/src/main.ts',
  'tooling/scripts/reset.acceptance.mjs',
];
const BUILT_PATHS = ['apps/api/dist/main.js', 'apps/api/dist/reset/reset.js'];
const CONTRACT_KEYS = [
  'schema', 'issue', 'target', 'candidateHead', 'branch', 'worktree', 'allowedEvidenceRoot',
  'evidenceRoot', 'scriptPath', 'scriptSha256', 'protectedSourceSha256', 'builtArtifactSha256',
  'positiveCliCalls', 'negativeCliCalls', 'maxNativeInvocations',
];
const ADMISSION_KEYS = [
  'schema', 'state', 'decision', 'admissionId', 'issue', 'contractSha256', 'target',
  'candidateHead', 'branch', 'worktree', 'allowedEvidenceRoot', 'evidenceRoot', 'scriptPath',
  'scriptSha256', 'protectedSourceSha256', 'builtArtifactSha256', 'positiveCliCalls',
  'negativeCliCalls', 'maxNativeInvocations',
];
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isRecord = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isHash = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const isCommit = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
function exactKeys(value, expected, label) {
  if (!isRecord(value) || Object.keys(value).sort().join('\0') !== [...expected].sort().join('\0')) {
    throw new Error(`${label} has missing or unexpected fields`);
  }
}

function exactHashMap(value, paths, label) {
  exactKeys(value, paths, label);
  if (paths.some((path) => !isHash(value[path]))) throw new Error(`${label} contains an invalid hash`);
}

function absolute(value, label) {
  if (typeof value !== 'string' || value.trim() === '' || !isAbsolute(value)) {
    throw new Error(`${label} must be an absolute path`);
  }
}

/** Validate the separate v2 contract and root admission; historical #538/FUP083 cannot pass. */
export function validateIssue611Admission(contract, admission, contractBytes) {
  exactKeys(contract, CONTRACT_KEYS, 'contract');
  exactKeys(admission, ADMISSION_KEYS, 'admission');
  if (contract.schema !== 'GraphGoblin.NativeResetVerifier.Contract.v2' || contract.issue !== ISSUE) {
    throw new Error('contract is not a versioned #611 contract');
  }
  if (
    admission.schema !== 'GraphGoblin.NativeResetVerifier.Admission.v1' ||
    admission.state !== 'ROOT_ADMITTED_611_NATIVE_EXECUTION' ||
    admission.decision !== 'NATIVE_611_SINGLE_INVOCATION' || admission.issue !== ISSUE
  ) throw new Error('admission is not a fresh #611 single-invocation grant');
  if (contract.target !== TARGET || admission.target !== TARGET) throw new Error('signed target mismatch');
  if (!isCommit(contract.candidateHead) || admission.candidateHead !== contract.candidateHead) {
    throw new Error('candidate HEAD binding is incomplete or mismatched');
  }
  if (contract.branch !== 'codex/611-reset-verifier' || admission.branch !== contract.branch) {
    throw new Error('author branch binding is incomplete or mismatched');
  }
  if (contract.scriptPath !== SCRIPT_PATH || admission.scriptPath !== contract.scriptPath ||
      !isHash(contract.scriptSha256) || admission.scriptSha256 !== contract.scriptSha256) {
    throw new Error('verifier path or hash binding is incomplete or mismatched');
  }
  if (!isHash(admission.contractSha256) || admission.contractSha256 !== sha256(contractBytes) ||
      typeof admission.admissionId !== 'string' || admission.admissionId.trim() === '') {
    throw new Error('external contract hash is not bound by the admission');
  }
  for (const key of ['worktree', 'allowedEvidenceRoot', 'evidenceRoot']) {
    absolute(contract[key], key);
    if (admission[key] !== contract[key]) throw new Error(`${key} binding mismatch`);
  }
  if (contract.positiveCliCalls !== 6 || contract.negativeCliCalls !== 1 || contract.maxNativeInvocations !== 1 ||
      admission.positiveCliCalls !== 6 || admission.negativeCliCalls !== 1 || admission.maxNativeInvocations !== 1) {
    throw new Error('invocation budget does not match the frozen #611 matrix');
  }
  exactHashMap(contract.protectedSourceSha256, SOURCE_PATHS, 'protected source hashes');
  exactHashMap(contract.builtArtifactSha256, BUILT_PATHS, 'built artifact hashes');
  if (SOURCE_PATHS.some((path) => admission.protectedSourceSha256[path] !== contract.protectedSourceSha256[path]) ||
      BUILT_PATHS.some((path) => admission.builtArtifactSha256[path] !== contract.builtArtifactSha256[path])) {
    throw new Error('source or built artifact hashes are not bound by the admission');
  }
  return { contractSha256: sha256(contractBytes) };
}

function inside(parent, child) {
  const path = relative(resolve(parent), resolve(child));
  return path === '' || (!path.startsWith('..') && !isAbsolute(path));
}

function samePath(a, b) {
  const left = resolve(a);
  const right = resolve(b);
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

function safeRelative(path) {
  return typeof path === 'string' && path !== '' && !path.includes('\\') && !isAbsolute(path) &&
    path.split('/').every((part) => part !== '' && part !== '.' && part !== '..');
}

/** Shared source/build/verifier hash check, also used by the sacrificial-file test. */
export async function inspectWitnesses(root, expected) {
  const observed = {};
  const failures = [];
  for (const [path, hash] of Object.entries(expected).sort(([a], [b]) => a.localeCompare(b))) {
    try {
      if (!safeRelative(path) || !isHash(hash)) throw new Error('invalid witness path or hash');
      const file = join(root, ...path.split('/'));
      const info = await lstat(file);
      if (!info.isFile() || info.isSymbolicLink()) throw new Error('witness is not a regular file');
      observed[path] = sha256(await readFile(file));
      if (observed[path] !== hash) failures.push({ path, reason: 'hash mismatch', expected: hash, actual: observed[path] });
    } catch (error) {
      failures.push({ path, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { ok: failures.length === 0, observed, failures };
}

/** Copy only the environment needed by child processes; every inherited GIT_* entry is exact. */
export function sanitizedChildEnvironment(environment = process.env) {
  const output = {};
  const blocked = /^(?:GG_|GRAPHGOBLIN_|ANTHROPIC_|OPENAI_|JEV_|CODEX_|CLAUDE_|CHATGPT_|NODE_|TSX_|TS_NODE_|VITEST_|TURBO_|PNPM_|AZURE_|AWS_|GOOGLE_|GEMINI_|MISTRAL_|COHERE_|DEEPSEEK_|OLLAMA_|XAI_|PERPLEXITY_|HUGGINGFACE_|HF_|VERTEX_|LITELLM_|V8_)/i;
  for (const [name, value] of Object.entries(environment)) {
    if (name.toUpperCase().startsWith('GIT_')) output[name] = value;
    else if (!blocked.test(name) && !['TEMP', 'TMP', 'TMPDIR'].includes(name.toUpperCase())) output[name] = value;
  }
  return output;
}

async function facts(path) {
  const info = await lstat(path, { bigint: true });
  return { identity: `${info.dev}:${info.ino}`, nlink: String(info.nlink), sha256: sha256(await readFile(path)) };
}

/** Preserve the original public matrix's paths, file IDs, hard-link counts, and bytes. */
export async function snapshotStoreTree(root, prefix = '') {
  const entries = {};
  for (const name of (await readdir(root)).sort()) {
    const path = join(root, name);
    const label = prefix + name;
    const info = await lstat(path);
    if (info.isDirectory() && !info.isSymbolicLink()) {
      entries[label] = { directory: true };
      Object.assign(entries, await snapshotStoreTree(path, `${label}/`));
    } else if (info.isSymbolicLink()) {
      entries[label] = { symbolicLink: true, identity: `${info.dev}:${info.ino}`, target: await readlink(path) };
    } else if (info.isFile()) entries[label] = await facts(path);
    else entries[label] = { special: true, identity: `${info.dev}:${info.ino}`, nlink: String(info.nlink) };
  }
  return entries;
}

/** Inventory all physical temp entries; no names are filtered and no residue is removed. */
export async function inventoryDirectory(root) {
  const output = [];
  const rootInfo = await lstat(root);
  if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) throw new Error('temp root is not a physical directory');
  async function visit(dir, prefix = '') {
    for (const name of (await readdir(dir)).sort()) {
      const path = join(dir, name);
      const relativePath = prefix ? `${prefix}/${name}` : name;
      const info = await lstat(path, { bigint: true });
      const record = { path: relativePath, identity: `${info.dev}:${info.ino}`, nlink: String(info.nlink), bytes: String(info.size) };
      if (info.isDirectory() && !info.isSymbolicLink()) {
        output.push({ ...record, kind: 'directory' });
        await visit(path, relativePath);
      } else if (info.isSymbolicLink()) output.push({ ...record, kind: 'symbolic-link', target: await readlink(path) });
      else if (info.isFile()) output.push({ ...record, kind: 'file', sha256: sha256(await readFile(path)) });
      else output.push({ ...record, kind: 'special' });
    }
  }
  await visit(root);
  return output;
}

/** The success assessment shared by the native route and real-file controls. */
export async function assessPositiveResetChild(child, resetTemp) {
  const failures = [];
  let residue = null;
  try { residue = await inventoryDirectory(resetTemp); }
  catch (error) { failures.push(`reset TEMP inventory failed: ${error instanceof Error ? error.message : String(error)}`); }
  if (child.status !== 0) failures.push('child exit status was not zero');
  if (child.signal !== null) failures.push('child was signalled');
  if (child.errorCode !== null || child.spawnError !== null) failures.push('child spawn failed');
  if (child.stderr !== '') failures.push('child stderr was not empty');
  if (!Array.isArray(residue) || residue.length !== 0) failures.push('reset TEMP contains residue');
  return { ok: failures.length === 0, failures, resetTemp: residue };
}

export async function assessNegativeResetControl(child, before, after, resetTemp) {
  const positiveRoute = await assessPositiveResetChild(child, resetTemp);
  const failures = [];
  let residue = null;
  try { residue = await inventoryDirectory(resetTemp); }
  catch (error) { failures.push(`reset TEMP inventory failed: ${error instanceof Error ? error.message : String(error)}`); }
  if (!Number.isInteger(child.status) || child.status <= 0) failures.push('mismatch control did not exit nonzero');
  if (child.signal !== null) failures.push('mismatch control was signalled');
  if (child.errorCode !== null || child.spawnError !== null) failures.push('mismatch control spawn failed');
  if (typeof child.stderr !== 'string' || !child.stderr.includes('--data-dir names')) failures.push('configured-directory refusal was not retained');
  if (JSON.stringify(before) !== JSON.stringify(after)) failures.push('mismatch control changed its fixture');
  if (!Array.isArray(residue) || residue.length !== 0) failures.push('mismatch control left reset TEMP residue');
  if (positiveRoute.ok) failures.push('mismatch refusal passed the positive success assessment');
  return { ok: failures.length === 0, failures, positiveRouteRejected: !positiveRoute.ok, positiveRoute, resetTemp: residue };
}

function manifestHas(output, section, path) {
  const body = output.split(`${section}:\n`)[1]?.split('\n\n')[0] ?? '';
  return body.split('\n').some((line) => line.trimStart().split(/\s{2,}/)[0] === path);
}

function childRecord(child) {
  return {
    status: child.status, signal: child.signal, errorCode: child.error?.code ?? null,
    spawnError: child.error ? { name: child.error.name, message: child.error.message } : null,
    stdout: child.stdout ?? '', stderr: child.stderr ?? '',
  };
}

function runChild(args, options) {
  try { return childRecord(spawnSync(process.execPath, args, options)); }
  catch (error) {
    return { status: null, signal: null, errorCode: error?.code ?? null,
      spawnError: { name: error.name, message: error.message }, stdout: '', stderr: '' };
  }
}

function git(args, cwd) {
  return execFileSync('git', ['--no-optional-locks', ...args], { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

async function externalJson(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('external contract or admission is not a regular file');
  const bytes = await readFile(path);
  return { bytes, value: JSON.parse(bytes.toString('utf8')) };
}

async function preflight(contract, contractPath, admissionPath, scriptPath) {
  const worktree = await realpath(contract.worktree);
  if (!samePath(worktree, ROOT) || !samePath(await realpath(scriptPath), join(worktree, SCRIPT_PATH))) {
    throw new Error('contract does not name this tracked isolated worktree and verifier');
  }
  for (const path of [contractPath, admissionPath]) {
    if (!samePath(await realpath(path), resolve(path)) || inside(worktree, path)) {
      throw new Error('contract and admission must be stable external files');
    }
  }
  if (samePath(contractPath, admissionPath)) throw new Error('contract and admission paths must differ');
  const allowed = resolve(contract.allowedEvidenceRoot);
  const allowedInfo = await lstat(allowed);
  if (!allowedInfo.isDirectory() || allowedInfo.isSymbolicLink() || !samePath(await realpath(allowed), allowed)) {
    throw new Error('allowed evidence root must be a physical directory');
  }
  const evidence = resolve(contract.evidenceRoot);
  if (inside(worktree, allowed) || inside(worktree, evidence) || !samePath(dirname(evidence), allowed)) {
    throw new Error('designated evidence root must be a new direct child outside the checkout');
  }
  try { await lstat(evidence); throw new Error('designated evidence root already exists'); }
  catch (error) {
    if (error.message === 'designated evidence root already exists' || error.code !== 'ENOENT') throw error;
  }
}

function parseArgs(args) {
  if (args.length !== 4 || args[0] !== '--contract' || args[2] !== '--admission' ||
      !isAbsolute(args[1]) || !isAbsolute(args[3])) {
    throw new Error('usage: node verify-native-candidate.v2.mjs --contract <external-json> --admission <external-json>');
  }
  return { contractPath: resolve(args[1]), admissionPath: resolve(args[3]) };
}

function assertRuntime() {
  if (process.platform !== 'win32' || process.versions.node !== '22.23.4') {
    throw new Error('native #611 verification requires Windows and Node v22.23.4');
  }
}

function tempEnv(base, path) { return { ...base, TEMP: path, TMP: path, TMPDIR: path }; }

async function fixtureStore(store, seed, nested = false) {
  const database = join(nested ? join(store, 'nested') : store, 'graphgoblin.db');
  await mkdir(dirname(database), { recursive: true });
  for (const suffix of ['', '-wal']) await copyFile(join(seed, `graphgoblin.db${suffix}`), `${database}${suffix}`);
  await mkdir(join(store, 'workspaces', '01JRESETRUNAAAAAAAAAAAAAAA'), { recursive: true });
  await writeFile(join(store, 'workspaces', '01JRESETRUNAAAAAAAAAAAAAAA', 'sentinel.txt'), 'owned run');
  await writeFile(join(store, 'master.key'), 'synthetic master key');
  await writeFile(join(store, 'notes.txt'), 'unrelated notes');
  return database;
}

async function runNative(contract, meta) {
  const owned = join(contract.evidenceRoot, 'native-owned');
  const seederTemp = join(owned, 'seeder-temp');
  const resetTemp = join(owned, 'reset-temp');
  const env = sanitizedChildEnvironment(process.env);
  const result = {
    schema: 'GraphGoblin.NativeResetVerifier.Result.v2', issue: ISSUE, target: TARGET,
    candidateHead: contract.candidateHead, branch: contract.branch, worktree: contract.worktree,
    allowedEvidenceRoot: contract.allowedEvidenceRoot, evidenceRoot: contract.evidenceRoot,
    admissionId: meta.admissionId, contractSha256: meta.contractSha256, scriptSha256: contract.scriptSha256,
    invocationId: randomUUID(), platform: process.platform, osRelease: release(), node: process.version,
    tempRoles: { seederTemp, resetTemp }, seeder: null, seederTempBefore: null,
    seederTempAfter: null, seederTempFinal: null, resetTempBefore: null, resetTempFinal: null,
    cases: [], negativeControl: null, verified: false, failures: [],
  };
  const fail = (message) => result.failures.push(message);

  try {
    await mkdir(owned); await mkdir(seederTemp); await mkdir(resetTemp);
    if (samePath(await realpath(seederTemp), await realpath(resetTemp))) throw new Error('temp roots are not physically distinct');
    result.seederTempBefore = await inventoryDirectory(seederTemp);
    result.resetTempBefore = await inventoryDirectory(resetTemp);
    if (result.seederTempBefore.length) fail('seeder-temp was not initially empty');
    if (result.resetTempBefore.length) fail('reset-temp was not initially empty');

    const seed = runChild([
      '--import', 'tsx', '--conditions=development', 'src/reset/__fixtures__/seed-stores.ts', join(owned, 'seed'),
    ], { cwd: join(contract.worktree, 'apps/api'), env: tempEnv(env, seederTemp), encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, windowsHide: true });
    result.seeder = { ...seed, assignedTemp: { TEMP: seederTemp, TMP: seederTemp, TMPDIR: seederTemp } };
    result.seederTempAfter = await inventoryDirectory(seederTemp);
    const seedOk = seed.status === 0 && seed.signal === null && seed.errorCode === null &&
      seed.spawnError === null && seed.stdout === 'seeded';
    if (!seedOk) fail('public fixture seeder did not meet its original success conditions');
    if (result.seederTempAfter.length === 0) fail('tsx cache was not observed in seeder-temp');

    if (seedOk) {
      const seedFormat3 = join(owned, 'seed', 'format-3');
      for (const spec of [
        { label: 'ordinary' },
        { label: 'early-hardlink', alias: '00-unrelated-wal' },
        { label: 'late-hardlink', alias: 'zz-unrelated-wal', nested: true },
      ]) {
        const store = join(owned, spec.label);
        const database = await fixtureStore(store, seedFormat3, spec.nested);
        const wal = `${database}-wal`;
        if (spec.alias) await link(wal, join(dirname(wal), spec.alias));
        const relDb = spec.nested ? 'nested/graphgoblin.db' : 'graphgoblin.db';
        const alias = spec.alias ? `${spec.nested ? 'nested/' : ''}${spec.alias}` : undefined;
        const before = await snapshotStoreTree(store);
        const calls = [];
        for (const args of [['--reset'], ['--reset', '--yes', '--data-dir', store]]) {
          const child = runChild(['apps/api/dist/main.js', ...args], {
            cwd: contract.worktree,
            env: { ...tempEnv(env, resetTemp), GG_DATA_DIR: store, GG_DB_URL: pathToFileURL(database).href },
            encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, windowsHide: true,
          });
          let after = null;
          try { after = await snapshotStoreTree(store); }
          catch (error) { fail(`${spec.label} store snapshot failed: ${error.message}`); }
          const assessment = await assessPositiveResetChild(child, resetTemp);
          calls.push({ args, child: { ...child, assignedTemp: { TEMP: resetTemp, TMP: resetTemp, TMPDIR: resetTemp } }, after, assessment });
        }
        const [preview, confirmed] = calls;
        const after = confirmed?.after ?? {};
        const observed = {
          kernelLinkWitness: alias
            ? before[alias]?.identity === before[`${relDb}-wal`]?.identity && before[alias]?.nlink === '2'
            : before[`${relDb}-wal`]?.nlink === '1',
          previewUnchanged: preview?.after !== null && JSON.stringify(before) === JSON.stringify(preview?.after),
          previewReadFormat3: preview?.child.stdout.includes('format 3') ?? false,
          confirmedReadFormat3: confirmed?.child.stdout.includes('format 3') ?? false,
          recordedWorkspaceRemoved: !('workspaces/01JRESETRUNAAAAAAAAAAAAAAA' in after),
          databasePresentAfter: relDb in after,
          intendedPresentAfter: `${relDb}-wal` in after,
          aliasPresentAfter: alias ? alias in after : null,
          keptAliasBytesAndIdentity: alias
            ? before[alias]?.sha256 === after[alias]?.sha256 && before[alias]?.identity === after[alias]?.identity
            : null,
          keepBytes: ['master.key', 'notes.txt'].every((name) => before[name]?.sha256 === after[name]?.sha256),
        };
        const everyCall = calls.length === 2 && calls.every(({ child: c, assessment }) =>
          assessment.ok && manifestHas(c.stdout, 'Removes', `${relDb}-wal`) &&
          (spec.label !== 'early-hardlink' || manifestHas(c.stdout, 'Keeps', alias)));
        const verified = everyCall && observed.kernelLinkWitness && observed.previewUnchanged &&
          observed.previewReadFormat3 && observed.confirmedReadFormat3 && observed.recordedWorkspaceRemoved &&
          observed.keepBytes && !observed.databasePresentAfter && !observed.intendedPresentAfter &&
          (!alias || (observed.aliasPresentAfter && observed.keptAliasBytesAndIdentity));
        result.cases.push({ label: spec.label, relativeDatabase: relDb, relativeAlias: alias, before, calls, observed, verified });
        if (!verified) fail(`${spec.label} did not meet the original native matrix verdict`);
      }

      const negativeStore = join(owned, 'mismatch-control');
      const database = await fixtureStore(negativeStore, seedFormat3);
      const before = await snapshotStoreTree(negativeStore);
      const child = runChild(['apps/api/dist/main.js', '--reset', '--yes', '--data-dir', negativeStore], {
        cwd: contract.worktree,
        env: {
          ...tempEnv(env, resetTemp), GG_DATA_DIR: join(owned, 'configured-elsewhere'),
          GG_DB_URL: pathToFileURL(database).href,
        },
        encoding: 'utf8', timeout: CHILD_TIMEOUT_MS, windowsHide: true,
      });
      let after = null;
      try { after = await snapshotStoreTree(negativeStore); }
      catch (error) { fail(`negative fixture snapshot failed: ${error.message}`); }
      const assessment = await assessNegativeResetControl(child, before, after, resetTemp);
      result.negativeControl = {
        args: ['--reset', '--yes', '--data-dir', negativeStore],
        child: { ...child, assignedTemp: { TEMP: resetTemp, TMP: resetTemp, TMPDIR: resetTemp } },
        before, after, assessment,
      };
      if (!assessment.ok) fail('separate negative configured-directory control failed');
    }
  } catch (error) {
    fail(`native workflow interrupted: ${error instanceof Error ? error.message : String(error)}`);
  }

  for (const [key, path] of [['seederTempFinal', seederTemp], ['resetTempFinal', resetTemp]]) {
    try { result[key] = await inventoryDirectory(path); }
    catch (error) { fail(`${key} inventory failed: ${error.message}`); }
  }
  if (!Array.isArray(result.seederTempAfter) || JSON.stringify(result.seederTempAfter) !== JSON.stringify(result.seederTempFinal)) {
    fail('seeder cache was not retained unchanged');
  }
  if (!Array.isArray(result.resetTempFinal) || result.resetTempFinal.length !== 0) fail('reset-temp was not empty at the end');
  if (result.cases.length !== 3 || result.cases.reduce((sum, item) => sum + item.calls.length, 0) !== 6 ||
      result.cases.some((item) => !item.verified)) fail('the complete six-call positive matrix did not pass');
  if (result.negativeControl?.assessment?.ok !== true) fail('negative public CLI control did not pass');
  return result;
}

async function main() {
  if (process.platform !== 'win32' || process.versions.node !== '22.23.4') {
    throw new Error('native #611 verification requires Windows and Node v22.23.4');
  }
  const { contractPath, admissionPath } = parseArgs(process.argv.slice(2));
  const scriptPath = fileURLToPath(import.meta.url);
  const [contractFile, admissionFile] = await Promise.all([externalJson(contractPath), externalJson(admissionPath)]);
  const meta = validateIssue611Admission(contractFile.value, admissionFile.value, contractFile.bytes);
  await preflight(contractFile.value, contractPath, admissionPath, scriptPath);
  const contract = contractFile.value;
  if (!samePath(git(['rev-parse', '--show-toplevel'], contract.worktree), contract.worktree) ||
      git(['rev-parse', '--verify', 'HEAD'], contract.worktree) !== contract.candidateHead ||
      git(['branch', '--show-current'], contract.worktree) !== contract.branch ||
      git(['status', '--porcelain', '--untracked-files=all'], contract.worktree) !== '') {
    throw new Error('bound worktree is not the clean admitted candidate');
  }
  execFileSync('git', ['--no-optional-locks', 'merge-base', '--is-ancestor', TARGET, contract.candidateHead], {
    cwd: contract.worktree, windowsHide: true, stdio: 'ignore',
  });
  const witnessMap = {
    ...contract.protectedSourceSha256, ...contract.builtArtifactSha256, [SCRIPT_PATH]: contract.scriptSha256,
  };
  const beforeWitnesses = await inspectWitnesses(contract.worktree, witnessMap);
  if (!beforeWitnesses.ok) throw new Error('source, built artifact, or verifier witness mismatch before native work');

  await mkdir(contract.evidenceRoot);
  let result;
  try { result = await runNative(contract, { ...meta, admissionId: admissionFile.value.admissionId }); }
  catch (error) {
    result = { issue: ISSUE, target: TARGET, candidateHead: contract.candidateHead, verified: false,
      failures: [`native attempt failed: ${error instanceof Error ? error.message : String(error)}`] };
  }
  result.beforeWitnesses = beforeWitnesses;
  result.afterWitnesses = await inspectWitnesses(contract.worktree, witnessMap);
  if (!result.afterWitnesses.ok) result.failures.push('source, built artifact, or verifier witness mismatch after native work');
  if (git(['rev-parse', '--verify', 'HEAD'], contract.worktree) !== contract.candidateHead ||
      git(['branch', '--show-current'], contract.worktree) !== contract.branch ||
      git(['status', '--porcelain', '--untracked-files=all'], contract.worktree) !== '') {
    result.failures.push('bound worktree changed during native work');
  }
  result.verified = result.failures.length === 0;
  await writeFile(join(contract.evidenceRoot, RESULT_NAME), `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx' });
  process.stdout.write(`${JSON.stringify({ verified: result.verified, positiveCases: result.cases?.length ?? 0, rawResult: RESULT_NAME })}\n`);
  if (!result.verified) process.exitCode = 1;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    process.stderr.write(`#611 native verifier refused: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
