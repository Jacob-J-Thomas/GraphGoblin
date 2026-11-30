// PREPARATION ONLY. Later runtime executes the exact original/candidate test bytes; no new
// author acceptance body was read while preparing the independent expected-name oracles.
import assert from 'node:assert/strict';
import { startOwned } from './owned607.mjs';
import { createHash } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
assert.ok(args.includes('--repo') && args.includes('--out'));
const repo = resolve(args[args.indexOf('--repo') + 1]);
const out = resolve(args[args.indexOf('--out') + 1]);
const candidate = '4a4138722baf9200833f8174c42f4452f7adb7b5';
const baseline = '6bcd978bfe39a28f8c4c089d694ea9e2c2985883';
const acceptance = 'tooling/scripts/windows-launcher.acceptance.mjs';
const source = join(repo, 'scripts/install-windows-launcher.ps1');
const originalTest = join(repo, 'tooling/scripts/windows-launcher.qa607-original.acceptance.mjs');
const currentTest = join(repo, 'tooling/scripts/windows-launcher.qa607-candidate.acceptance.mjs');
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
let metadataSerial = 0;
const git = async (...command) => { const owned = await startOwned({ destination: join(out, `metadata-${++metadataSerial}`), executable: 'git', args: command, cwd: repo, repo, evidence: out, env, budget: 30_000 }); const result = await owned.finish(); assert.equal(result.code, 0); return Buffer.from(result.stdout, 'utf8'); };
const table = "$outputParameters = @('-InstallDir', '-InstallDir', '-DesktopShortcut', '-StartMenuShortcut', '-PinnedShortcut')";
const names = ['-InstallDir', '-InstallDir', '-DesktopShortcut', '-StartMenuShortcut', '-PinnedShortcut'];
const message = (name) => `An existing launcher output selected by ${name} is a link or other reparse point, which the installer does not replace; files in cloud-synced folders can be reparse points. Choose an ordinary local path that is not synced with ${name}, then run the installer again.`;
const normalize = (text) => text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))).replace(/<[^>]*>/g, '').replace(/\\[rn]/g, '').replace(/\s+/g, '');
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GG_|JEV_API_KEY$)|TOKEN|SECRET|API_KEY|PASSWORD/i.test(key)));
const outcomes = [];
let owned = false;
let originalBytes;
let transientTestsCreated = false;
async function json(path, value) { await writeFile(path, JSON.stringify(value, null, 2) + '\n'); }
async function execute(id, file) {
  const owned = await startOwned({ destination: join(out, id + '.owned'), executable: process.execPath, args: ['--test', '--test-concurrency=1', '--test-reporter=tap', '--test-name-pattern', '^Windows PowerShell 5\\.1 installer validates before replacing native launcher files(?: |$)', file], cwd: repo, repo, evidence: out, env, budget: 180_000 });
  return owned.finish();
}
async function one(id, file, variant, expected, wrong = null) {
  await writeFile(source, variant);
  await writeFile(join(out, id + '.installer.ps1'), variant);
  const result = await execute(id, file);
  const text = result.stdout + '\n' + result.stderr;
  const actualSelection = text.includes('a PWA source or existing output observed as a reparse point is refused before its digest') && /# tests [1-9][0-9]*/.test(text);
  const closure = !result.timeout && !result.overflow && !result.error;
  const expectedAssertion = /AssertionError|ERR_ASSERTION/.test(text) && normalize(text).includes(normalize(message(wrong ?? '-DesktopShortcut')));
  const qualified = closure && actualSelection && (expected === 'SURVIVE' ? result.code === 0 : result.code === 1 && expectedAssertion);
  const row = { id, testFileSha256: hash(await readFile(file)), installerSha256: hash(Buffer.from(variant)), expected, code: result.code, actualSelection, closure, expectedAssertion: expected === 'KILL' ? expectedAssertion : null, qualified, verdict: qualified ? expected : 'UNQUALIFIED_RESULT_REQUIRES_QA' };
  outcomes.push(row); await json(join(out, id + '.verdict.json'), row);
}
try {
  assert.equal(process.platform, 'win32');
  await mkdir(out, { recursive: false }); owned = true;
  assert.equal((await git('rev-parse', 'HEAD')).toString().trim(), candidate);
  assert.equal((await git('rev-parse', `${baseline}:${acceptance}`)).toString().trim(), 'adfc30537775dfe66f42db96b2431771022d3cfb');
  assert.equal((await git('rev-parse', `${candidate}:${acceptance}`)).toString().trim(), '3e72e54dc1e4349fe48b7482eb2277457aa9ef9f');
  originalBytes = await readFile(source); assert.equal(hash(originalBytes), '22cb48aca98ba7c88ce2f7ecd18cfb7c79cac48bd039e0533a94b406b2ac0225');
  // Refuse to overwrite an existing QA test file. The candidate checkout is an owned disposable
  // mutation overlay, separate from the author's checkout, and is restored in finally.
  for (const path of [originalTest, currentTest]) { try { await readFile(path); throw new Error('Temporary suite file already exists: ' + path); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
  await writeFile(originalTest, await git('show', `${baseline}:${acceptance}`));
  transientTestsCreated = true;
  await writeFile(currentTest, await git('show', `${candidate}:${acceptance}`));
  const text = originalBytes.toString('utf8'); assert.equal(text.split(table).length, 2);
  await one('00-original-clean', originalTest, text, 'SURVIVE');
  await one('01-candidate-clean', currentTest, text, 'SURVIVE');
  assert.ok(outcomes.every((row) => row.qualified), 'A clean suite control failed; stop before attributing any mutation result.');
  for (const slot of [0, 1, 3]) {
    const changed = [...names]; changed[slot] = '-DesktopShortcut';
    const variant = text.replace(table, `$outputParameters = @(${changed.map((value) => `'${value}'`).join(', ')})`);
    await one(`original-gap-slot-${slot}`, originalTest, variant, 'SURVIVE');
    await one(`candidate-kill-slot-${slot}`, currentTest, variant, 'KILL', '-DesktopShortcut');
  }
  for (const slot of [2, 4]) {
    const changed = [...names]; changed[slot] = slot === 2 ? '-StartMenuShortcut' : '-DesktopShortcut';
    const variant = text.replace(table, `$outputParameters = @(${changed.map((value) => `'${value}'`).join(', ')})`);
    await one(`original-existing-kill-slot-${slot}`, originalTest, variant, 'KILL', changed[slot]);
  }
  await json(join(out, 'summary.json'), { status: outcomes.every((row) => row.qualified) ? 'EXPECTED_SENSITIVITY_OBSERVED_PENDING_RAW_QA_ADJUDICATION' : 'UNQUALIFIED_RESULTS', candidate, baseline, attempts: outcomes.length, retries: 0, outcomes, formalScans: '0/3' });
  if (!outcomes.every((row) => row.qualified)) process.exitCode = 1;
} catch (error) { if (owned) await json(join(out, 'failure.json'), { error: String(error), stack: error.stack, outcomes }); else console.error(String(error)); process.exitCode = 1; }
finally {
  if (originalBytes) { await writeFile(source, originalBytes); if (owned) await json(join(out, 'restoration.json'), { restoredSha256: hash(await readFile(source)), expectedSha256: hash(originalBytes), matches: hash(await readFile(source)) === hash(originalBytes), closure: 'No timeout result is accepted; every timed-out attempt requires separate closure adjudication.' }); }
  if (transientTestsCreated) { for (const path of [originalTest, currentTest]) { try { await unlink(path); } catch (error) { if (error.code !== 'ENOENT') throw error; } } }
}
