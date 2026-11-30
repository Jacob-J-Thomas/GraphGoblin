// PREPARED, NOT EXECUTED. Oracles originate in the pre-author frozen #607 plan.
import assert from 'node:assert/strict';
import { startOwned } from './owned607.mjs';
import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { copyFile, lstat, mkdir, readFile, readdir, readlink, realpath, symlink, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const arg = (name) => argv[argv.indexOf(name) + 1];
assert.ok(argv.includes('--repo') && argv.includes('--out') && argv.includes('--baseline-installer'));
const repo = resolve(arg('--repo'));
const out = resolve(arg('--out'));
const baselineInstaller = resolve(arg('--baseline-installer'));
const full = argv.includes('--full');
const capabilityOnly = argv.includes('--capability-only');
const here = dirname(fileURLToPath(import.meta.url));
const CANDIDATE = '4a4138722baf9200833f8174c42f4452f7adb7b5';
const TARGET = '4bc0e7aa8f042d3e2642653ab47328414e76f076';
const INSTALLER_HASH = '22cb48aca98ba7c88ce2f7ecd18cfb7c79cac48bd039e0533a94b406b2ac0225';
const INSTALLER_BLOB = '872e615000e6d73d1bcdcfa4b67de5c7ff936184';
const TABLE = "$outputParameters = @('-InstallDir', '-InstallDir', '-DesktopShortcut', '-StartMenuShortcut', '-PinnedShortcut')";
const names = ['-InstallDir', '-InstallDir', '-DesktopShortcut', '-StartMenuShortcut', '-PinnedShortcut'];
const complete = (name) => `An existing launcher output selected by ${name} is a link or other reparse point, which the installer does not replace; files in cloud-synced folders can be reparse points. Choose an ordinary local path that is not synced with ${name}, then run the installer again.`;
const SOURCE = 'The PWA shortcut is a link or other reparse point, which the installer does not support; files in cloud-synced folders can be reparse points. Copy the Chrome PWA shortcut to an ordinary local folder that is not synced, pass that copy with -PwaShortcut, then run the installer again.';
const COLLISION = 'The PWA source and launcher outputs must use distinct files and paths. Choose a separate shortcut destination.';
const REGULAR = 'Choose a regular output file with the required shortcut extension.';
const PINNED = 'PinnedShortcut must name the existing GraphGoblin taskbar shortcut.';
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(GG_|JEV_API_KEY$)|TOKEN|SECRET|API_KEY|PASSWORD/i.test(key)));
const powerShell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe');
const records = [];
const active = new Set();
let serial = 0;
let calibrated = false;
let capability = false;
let ownsOut = false;
const json = async (path, value) => writeFile(path, JSON.stringify(value, null, 2) + '\n');
const delay = (ms) => new Promise((done) => setTimeout(done, ms));

async function run(label, executable, args, options = {}) {
  const destination = join(out, 'raw', `${String(++serial).padStart(3, '0')}-${label}`);
  const owned = await startOwned({ destination, executable, args, cwd: options.cwd ?? repo, repo, evidence: out, env: { ...cleanEnv, ...options.env }, budget: options.timeout ?? 40_000 });
  active.add(owned);
  try { return await owned.finish(); }
  finally { active.delete(owned); }
}
async function ps(label, script, request, options = {}) {
  return run(label, powerShell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { ...options, env: { ...options.env, QA607_REQUEST: JSON.stringify(request) } });
}
async function state(paths) {
  const result = {};
  for (const path of paths) {
    try {
      const item = await lstat(path, { bigint: true });
      result[path] = { id: `${item.dev}:${item.ino}`, link: item.isSymbolicLink(), directory: item.isDirectory(), target: item.isSymbolicLink() ? await readlink(path) : null, digest: item.isDirectory() ? null : hash(await readFile(path)) };
    } catch (error) { if (error.code === 'ENOENT') result[path] = null; else throw error; }
  }
  return result;
}
async function stages(root) {
  const found = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const path = join(root, entry.name);
    if (entry.name.startsWith('gg-launcher-stage-')) found.push(path);
    if (entry.isDirectory() && !entry.isSymbolicLink()) found.push(...await stages(path));
  }
  return found;
}
async function observed(root, action) {
  const events = [];
  let fault;
  const watcher = watch(root, { recursive: true }, (_kind, name) => { if (name?.includes('gg-launcher-stage-')) events.push(String(name)); });
  watcher.on('error', (error) => { fault = error; });
  try { const result = await action(); await delay(50); if (fault) throw fault; return { result, events }; }
  finally { watcher.close(); }
}
async function nativeLink(target, path) {
  await symlink(target, path, 'file');
  assert.ok((await lstat(path)).isSymbolicLink());
  assert.equal(await realpath(path), await realpath(target));
  const result = await ps('native-link-observation', `$r = $env:QA607_REQUEST | ConvertFrom-Json; $i = Get-Item -LiteralPath $r.path -Force; [pscustomobject]@{ linkType=$i.LinkType; reparse=[bool]($i.Attributes -band [IO.FileAttributes]::ReparsePoint); directory=[bool]($i.Attributes -band [IO.FileAttributes]::Directory) } | ConvertTo-Json -Compress`, { path });
  assert.equal(result.code, 0);
  const value = JSON.parse(result.stdout);
  assert.ok(['SymbolicLink', 'SymLink'].includes(value.linkType));
  assert.equal(value.reparse, true); assert.equal(value.directory, false);
  return value;
}
async function hold(target) {
  const destination = join(out, 'raw', `${String(++serial).padStart(3, '0')}-holder`);
  const ready = destination + '.ready'; const release = destination + '.release';
  const script = "$ProgressPreference='SilentlyContinue'; $ErrorActionPreference='Stop'; $f=[IO.File]::Open($env:QA607_HELD,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::None); try { [IO.File]::WriteAllText($env:QA607_READY,'held'); $until=[DateTime]::UtcNow.AddSeconds(50); while (![IO.File]::Exists($env:QA607_RELEASE)) { if ([DateTime]::UtcNow -ge $until) { throw 'Holder release deadline'; }; Start-Sleep -Milliseconds 25 }; [Console]::Out.WriteLine('held') } finally { $f.Dispose() }";
  const owned = await startOwned({ destination, executable: powerShell, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], cwd: repo, repo, evidence: out, env: { ...cleanEnv, QA607_HELD: target, QA607_READY: ready, QA607_RELEASE: release }, budget: 55_000 });
  active.add(owned);
  const deadline = Date.now() + 8_000;
  let observedReady = false;
  while (owned.child.exitCode === null && Date.now() < deadline) {
    try { observedReady = (await readFile(ready, 'utf8')) === 'held'; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (observedReady) break;
    await delay(25);
  }
  if (!observedReady) { await owned.cancel(); try { await owned.finish(); } finally { active.delete(owned); } throw new Error('Fixture holder failed readiness.'); }
  return async () => {
    await writeFile(release, 'release', { flag: 'wx' });
    try { const result = await owned.finish(); assert.equal(result.code, 0); assert.equal(result.stdout.trim(), 'held'); assert.equal(result.stderr, ''); }
    finally { active.delete(owned); }
  };
}
async function fixture(id) {
  const base = join(out, 'fixtures', id); await mkdir(base, { recursive: true });
  const stub = join(base, 'preflight-checkout');
  for (const name of ['apps/api/dist/main.js', 'apps/api/dist/instance-identity.js', 'apps/api/dist/windows-log/guard.js', 'apps/web/dist/index.html']) { const path = join(stub, name); await mkdir(dirname(path), { recursive: true }); await writeFile(path, 'QA607 preflight existence marker; not a built application.'); }
  const install = join(base, 'install'); const desktop = join(base, 'Desktop', 'GraphGoblin.lnk'); const programs = join(base, 'Programs', 'GraphGoblin.lnk'); const pin = join(base, 'pin', 'GraphGoblin.lnk'); const source = join(base, 'PWA source.lnk'); const store = join(base, 'store');
  const outputs = [join(install, 'GraphGoblin.exe'), join(install, 'GraphGoblin.exe.json'), desktop, programs, pin];
  for (const path of [...outputs, source]) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, `QA607 ordinary sentinel: ${id}:${path}`); }
  await mkdir(store); await mkdir(join(base, 'targets'));
  return { id, base, stub, install, source, store, outputs, targets: [], options: { RepoPath: stub, NodePath: process.execPath, DataDir: store, Port: 59067, PwaShortcut: source, InstallDir: install, DesktopShortcut: desktop, StartMenuShortcut: programs, PinnedShortcut: pin, Environment: { GG_OLLAMA_ENABLED: 'false', GG_LOG_LEVEL: 'silent', GG_REQUIRE_API_KEY: 'false' } } };
}
async function linkSlot(fx, slot) {
  const target = join(fx.base, 'targets', `ordinary-${slot}.bin`); await writeFile(target, `QA607 distinct target ${slot}`); await unlink(fx.outputs[slot]);
  await nativeLink(target, fx.outputs[slot]); fx.targets.push(target); return target;
}
async function invoke(fx, installer, options = fx.options, defaults = null) {
  const requestFile = join(fx.base, `request-${++serial}.json`); await json(requestFile, { installer, options, defaults });
  const result = await run('public-installer', powerShell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-File', join(here, 'invoke-installer.ps1'), '-RequestFile', requestFile], { cwd: fx.base });
  const markers = [...result.stdout.matchAll(/^QA607_RESULT=([A-Za-z0-9+/=]+)\r?$/gm)];
  assert.equal(markers.length, 1); const message = JSON.parse(Buffer.from(markers[0][1], 'base64').toString('utf8'));
  assert.equal(message.entered, true, 'Fixture guards must admit the public installer.');
  return { ...result, actual: message };
}
async function refusal(id, installer, slot, options = {}, expected = complete(names[slot]), faultMessage = null) {
  const fx = await fixture(id); const target = await linkSlot(fx, slot); Object.assign(fx.options, options);
  if (options.caseVariant) { delete fx.options.caseVariant; fx.options.startmenushortcut = fx.options.StartMenuShortcut; delete fx.options.StartMenuShortcut; }
  const before = await state([...fx.outputs, fx.source, ...fx.targets]); const release = await hold(target); let observation;
  try { observation = await observed(fx.base, () => invoke(fx, installer)); } finally { await release(); }
  const value = observation.result;
  assert.equal(value.code, 1); assert.equal(value.actual.success, false); assert.ok(!value.stdout.includes('Launcher configured.'));
  assert.deepEqual(observation.events, []); assert.deepEqual(await stages(fx.base), []); assert.deepEqual(await readdir(fx.store), []);
  assert.deepEqual(await state([...fx.outputs, fx.source, ...fx.targets]), before);
  const correct = value.actual.message === expected;
  if (faultMessage === null) assert.equal(value.actual.message, expected);
  else { assert.equal(value.actual.message, faultMessage, 'Only the intended name fault may count as a kill.'); assert.equal(correct, false); }
  const record = { id, slot, canonical: names[slot], expected, actual: value.actual.message, native: true, exit: value.code, preserved: true, stageEvents: observation.events, before, after: await state([...fx.outputs, fx.source, ...fx.targets]), verdict: faultMessage === null ? 'PASS' : 'EXPECTED_NAME_ASSERTION_FAILURE' };
  records.push(record); await json(join(out, 'cases', id + '.json'), record);
}
async function guard(id, installer, prepare, expected) {
  const fx = await fixture(id); await prepare(fx); const watched = [...fx.outputs, fx.source, ...fx.targets]; const before = await state(watched);
  const observation = await observed(fx.base, () => invoke(fx, installer));
  assert.equal(observation.result.code, 1); assert.equal(observation.result.actual.message, expected); assert.deepEqual(observation.events, []); assert.deepEqual(await stages(fx.base), []); assert.deepEqual(await readdir(fx.store), []); assert.deepEqual(await state(watched), before);
  records.push({ id, verdict: 'PASS', actual: expected, preserved: true });
}
async function positives(installer) {
  const fx = await fixture('P1-install-reinstall'); fx.options.RepoPath = repo;
  const acl = await ps('fixture-private-acl', `$r=$env:QA607_REQUEST | ConvertFrom-Json; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; & (Join-Path $env:SystemRoot 'System32/icacls.exe') $r.path /inheritance:r /grant:r "*$($sid):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F'; if ($LASTEXITCODE) { exit $LASTEXITCODE }`, { path: fx.install }); assert.equal(acl.code, 0);
  const native = join(fx.base, 'fixture.exe'); const compiler = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
  const compile = await run('compile-fixture-launcher', compiler, ['/nologo', '/target:winexe', '/platform:x64', '/reference:System.Windows.Forms.dll', '/reference:System.Web.Extensions.dll', `/out:${native}`, join(repo, 'apps/windows-launcher/Launcher.cs')]); assert.equal(compile.code, 0);
  const proxy = join(fx.base, 'chrome_proxy.exe'); await writeFile(proxy, 'Inert QA607 target, never executed.');
  const app = await run('derive-fixture-app-id', native, ['--expected-app-id', '59067']); assert.equal(app.code, 0);
  const link = await ps('create-fixture-shell-link', `$r=$env:QA607_REQUEST | ConvertFrom-Json; $w=New-Object -ComObject WScript.Shell; $s=$w.CreateShortcut($r.path); $s.TargetPath=$r.proxy; $s.Arguments=$r.arguments; $s.Save()`, { path: fx.source, proxy, arguments: `--profile-directory="Default" --app-id=${app.stdout.trim()}` }); assert.equal(link.code, 0);
  const configFile = join(fx.base, 'stamp.json'); await json(configFile, { Repo: repo, Node: process.execPath, DataDir: fx.store, Port: 59067, Environment: {}, StartupTimeoutSeconds: 30, WindowTimeoutSeconds: 2, LauncherAppUserModelId: 'Chrome.Qa607Fixture' });
  const stamp = await run('stamp-fixture-shell-link-no-gateway', native, ['--ensure-gateway', '--config', configFile, '--stamp-shortcut', fx.source]); assert.equal(stamp.code, 0);
  await copyFile(fx.source, fx.outputs[4]); // The optional existing pin must itself be a genuine shell link.
  const sourceBefore = await state([fx.source]);
  for (const level of ['warn', 'debug']) {
    fx.options.Environment.GG_LOG_LEVEL = level;
    const observation = await observed(fx.base, () => invoke(fx, installer)); assert.equal(observation.result.code, 0); assert.equal(observation.result.actual.success, true); assert.ok(observation.result.stdout.includes('Launcher configured.')); assert.ok(observation.events.length > 0, 'An actual successful install must calibrate stage observation.'); calibrated = true;
    const config = JSON.parse(await readFile(fx.outputs[1], 'utf8')); assert.equal(config.Environment.GG_LOG_LEVEL, level); assert.ok(config.Enrollment);
    for (const path of fx.outputs.slice(2)) { const inspected = await run('read-published-shortcut', native, ['--inspect-shortcut', path]); assert.equal(inspected.code, 0); const value = JSON.parse(inspected.stdout); assert.equal(await realpath(value.TargetPath), await realpath(fx.outputs[0])); assert.equal(value.Arguments, `--config "${await realpath(fx.outputs[0])}.json"`); assert.equal(value.IconLocation, config.IconLocation); const identity = await run('read-published-shortcut-id', native, ['--read-shortcut-id', path]); assert.equal(identity.code, 0); assert.equal(identity.stdout.trim(), config.LauncherAppUserModelId); }
    assert.deepEqual(await stages(fx.base), []); assert.deepEqual(await readdir(fx.store), []); assert.deepEqual(await state([fx.source]), sourceBefore);
  }
  records.push({ id: 'P1', verdict: 'PASS', actualStageCalibration: calibrated });
  const no = await fixture('P2-no-shortcuts'); no.options.RepoPath = repo; no.options.NoShortcuts = true; await copyFile(fx.source, no.source);
  const noAcl = await ps('fixture-private-acl', `$r=$env:QA607_REQUEST | ConvertFrom-Json; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; & (Join-Path $env:SystemRoot 'System32/icacls.exe') $r.path /inheritance:r /grant:r "*$($sid):(OI)(CI)F" '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F'; if ($LASTEXITCODE) { exit $LASTEXITCODE }`, { path: no.install }); assert.equal(noAcl.code, 0);
  for (const slot of [2, 3, 4]) await linkSlot(no, slot);
  const ignored = await state([...no.outputs.slice(2), no.source, ...no.targets]); const value = await invoke(no, installer); assert.equal(value.code, 0); assert.equal(value.actual.success, true); assert.deepEqual(await state([...no.outputs.slice(2), no.source, ...no.targets]), ignored); assert.deepEqual(await readdir(no.store), []); assert.deepEqual(await stages(no.base), []);
  records.push({ id: 'P2', verdict: 'PASS' });
}
async function defaults(installer, slot) {
  const fx = await fixture(`D1-default-${slot}`); const profile = join(fx.base, 'profile'); const local = join(profile, 'AppData/Local'); const roaming = join(profile, 'AppData/Roaming'); const desktop = join(profile, 'Desktop'); const programs = join(roaming, 'Microsoft/Windows/Start Menu/Programs'); const temp = join(fx.base, 'temp');
  const defaultInstall = join(local, 'GraphGoblin/Launcher'); const source = join(programs, 'Chrome Apps/GraphGoblin.lnk'); const outputs = [join(defaultInstall, 'GraphGoblin.exe'), join(defaultInstall, 'GraphGoblin.exe.json'), join(desktop, 'GraphGoblin.lnk'), join(programs, 'GraphGoblin.lnk')];
  for (const path of [...outputs, source]) { await mkdir(dirname(path), { recursive: true }); await writeFile(path, 'QA607 default sentinel'); } await mkdir(temp);
  const target = join(fx.base, 'targets/default.bin'); await writeFile(target, 'QA607 distinct default target'); await unlink(outputs[slot]); await nativeLink(target, outputs[slot]);
  const selected = join(fx.stub, 'scripts/install-windows-launcher.ps1'); await mkdir(dirname(selected), { recursive: true }); await copyFile(installer, selected); assert.equal(hash(await readFile(selected)), INSTALLER_HASH);
  const request = { Desktop: desktop, Programs: programs, USERPROFILE: profile, APPDATA: roaming, LOCALAPPDATA: local, DataDir: fx.store, Temp: temp, Path: dirname(process.execPath) + ';' + (process.env.PATH ?? process.env.Path ?? '') };
  const watched = [...outputs, source, target]; const before = await state(watched); const release = await hold(target); let observation;
  try { observation = await observed(fx.base, () => invoke(fx, selected, {}, request)); } finally { await release(); }
  assert.equal(observation.result.code, 1); assert.equal(observation.result.actual.message, complete(names[slot])); assert.deepEqual(observation.events, []); assert.deepEqual(await stages(fx.base), []); assert.deepEqual(await state(watched), before); assert.deepEqual(await readdir(fx.store), []); records.push({ id: `D1-${slot}`, verdict: 'PASS' });
}
async function main() {
  assert.equal(process.platform, 'win32', 'Native Windows is required.');
  const version = process.versions.node.split('.').map(Number);
  assert.ok(version[0] === 22 && (version[1] > 22 || (version[1] === 22 && version[2] >= 2)), 'Node 22.22.2 or later within major 22 is required.');
  await mkdir(out, { recursive: false }); ownsOut = true; for (const path of ['raw', 'fixtures', 'cases', 'mutants']) await mkdir(join(out, path));
  const identity = await run('candidate-head', 'git', ['rev-parse', 'HEAD']); assert.equal(identity.stdout.trim(), CANDIDATE);
  const blob = await run('installer-blob', 'git', ['rev-parse', 'HEAD:scripts/install-windows-launcher.ps1']); assert.equal(blob.stdout.trim(), INSTALLER_BLOB);
  const installer = join(repo, 'scripts/install-windows-launcher.ps1'); const bytes = await readFile(installer); assert.equal(hash(bytes), INSTALLER_HASH); assert.equal(hash(await readFile(baselineInstaller)), INSTALLER_HASH);
  await json(join(out, 'binding.json'), { candidate: CANDIDATE, target: TARGET, installerSha256: INSTALLER_HASH, node: process.version, platform: process.platform, full, qaPlan: '7f431be96e19d28ef44b0585c073f0ad62eb5ef325e1125e5b9e9830f46c4a7e' });
  const cap = await fixture('capability'); const target = join(cap.base, 'targets/capability.bin'); const link = join(cap.base, 'capability-link.lnk'); await writeFile(target, 'QA607 native capability');
  try { const observed = await nativeLink(target, link); capability = true; await json(join(out, 'capability.json'), { status: 'AVAILABLE_OBSERVED', observed }); }
  catch (error) { await json(join(out, 'capability.json'), { status: 'PREREQUISITE_UNAVAILABLE', error: String(error), code: error.code ?? null, settingsChanged: false }); throw error; }
  if (capabilityOnly) { await json(join(out, 'summary.json'), { status: 'CAPABILITY_ONLY_AVAILABLE_OBSERVED', capability, testsExecuted: false, nativeCapabilityProbeExecuted: true, candidate: CANDIDATE }); return; }
  if (full) await positives(installer);
  for (const [source, path] of [['baseline', baselineInstaller], ['candidate', installer]]) for (let slot = 0; slot < 5; slot++) await refusal(`${source}-N${slot + 1}`, path, slot);
  for (const slot of [0, 1]) await refusal(`NoShortcuts-N${slot + 1}`, installer, slot, { NoShortcuts: true });
  await refusal('B1-case-binding', installer, 3, { caseVariant: true });
  await defaults(installer, 2); await defaults(installer, 3);
  await guard('G1-source-collision', installer, async (fx) => { await unlink(fx.outputs[2]); await nativeLink(fx.source, fx.outputs[2]); }, COLLISION);
  await guard('G2-directory', installer, async (fx) => { await unlink(fx.outputs[3]); await mkdir(fx.outputs[3]); }, REGULAR);
  await guard('G3-extension', installer, async (fx) => { fx.options.StartMenuShortcut = join(fx.base, 'wrong.txt'); await writeFile(fx.options.StartMenuShortcut, 'ordinary'); fx.targets.push(fx.options.StartMenuShortcut); }, REGULAR);
  await guard('G4-missing-pin', installer, async (fx) => { await unlink(fx.outputs[4]); }, PINNED);
  for (const NoShortcuts of [false, true]) await guard(`G5-source-link-${NoShortcuts}`, installer, async (fx) => { const target = join(fx.base, 'targets/source.lnk'); await copyFile(fx.source, target); await unlink(fx.source); await nativeLink(target, fx.source); fx.targets.push(target); fx.options.NoShortcuts = NoShortcuts; }, SOURCE);
  const text = bytes.toString('utf8'); assert.equal(text.split(TABLE).length, 2);
  for (let slot = 0; slot < 5; slot++) {
    const changed = [...names]; const wrong = slot === 2 ? '-StartMenuShortcut' : '-DesktopShortcut'; changed[slot] = wrong;
    const replacement = `$outputParameters = @(${changed.map((name) => `'${name}'`).join(', ')})`;
    const variant = text.replace(TABLE, replacement); const path = join(out, 'mutants', `mapping-${slot}.ps1`); await writeFile(path, variant);
    await json(path + '.patch.json', { kind: 'single-output-mapping-cell', slot, before: TABLE, after: replacement, originalSha256: INSTALLER_HASH, mutatedSha256: hash(Buffer.from(variant)) });
    await refusal(`M-map-${slot}`, path, slot, {}, complete(names[slot]), complete(wrong));
  }
  for (const occurrence of ['first', 'second']) {
    const needle = occurrence === 'first' ? 'selected by $parameter is' : 'not synced with $parameter, then'; const replacement = needle.replace('$parameter', '-DesktopShortcut'); assert.equal(text.split(needle).length, 2);
    const variant = text.replace(needle, replacement); const path = join(out, 'mutants', `message-${occurrence}.ps1`); await writeFile(path, variant); await json(path + '.patch.json', { kind: 'one-diagnostic-position-only', before: needle, after: replacement, originalSha256: INSTALLER_HASH, mutatedSha256: hash(Buffer.from(variant)) });
    const expectedFault = occurrence === 'first' ? complete('-StartMenuShortcut').replace('selected by -StartMenuShortcut is', 'selected by -DesktopShortcut is') : complete('-StartMenuShortcut').replace('not synced with -StartMenuShortcut, then', 'not synced with -DesktopShortcut, then');
    await refusal(`M-position-${occurrence}`, path, 3, {}, complete('-StartMenuShortcut'), expectedFault);
  }
  assert.equal(hash(await readFile(installer)), INSTALLER_HASH); assert.equal(active.size, 0);
  await json(join(out, 'summary.json'), { status: full && calibrated ? 'INDEPENDENT_MATRIX_PASS_SUITE_SENSITIVITY_PENDING' : 'PREFLIGHT_ONLY_POSITIVE_CALIBRATION_PENDING', capability, actualStageCalibration: calibrated, records, activeChildren: active.size, officialOriginalVsCandidateSuiteSensitivity: 'NOT_EXECUTED_BY_THIS_DRIVER', formalScans: '0/3' });
}
try { await main(); }
catch (error) { for (const owned of active) { await owned.cancel(); try { await owned.finish(); } catch { /* raw adapter outcome and outer Job closure remain mandatory */ } } if (ownsOut) await json(join(out, 'failure.json'), { status: 'FAILED_OR_PREREQUISITE_UNAVAILABLE', error: String(error), stack: error.stack, capability, records, activeChildrenAtFailure: active.size, timedOutChildTreeClosure: 'A timeout is a failed closure, never a passing result.' }); else console.error(String(error)); process.exitCode = 1; }
