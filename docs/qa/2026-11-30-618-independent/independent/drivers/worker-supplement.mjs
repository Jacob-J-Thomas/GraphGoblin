import fs from 'node:fs/promises';
import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { join, dirname } from 'node:path';

const cfg = JSON.parse(process.env.QA618_CONFIG);
const native = Object.fromEntries(Object.entries(fs));
const nativeExecFile = cp.execFile;
const nativeExecute = promisify(nativeExecFile);
const trace = [];
let enabled = true;
let publicationPerformed = false;
let firstInjected;
let pauseResolve;
let goResolve;
let commandResolve;
const commands = [];
const target = cfg.kind === 'db' ? cfg.path + '.graphgoblin.lock' : join(cfg.path, 'graphgoblin.lock');
const final = target.replaceAll('\\', '/');
const clean = p => String(p).replaceAll('\\', '/');
const stage = p => clean(p).startsWith(final + '.') && /^[0-9a-f-]{36}\.tmp$/.test(clean(p).slice(final.length + 1));
const record = (event, detail = {}) => { const value = { event, time: new Date().toISOString(), ...detail }; trace.push(value); process.send?.({ type: 'trace', ...value }); };
const injected = (label, code = 'EIO') => { const e = Object.assign(new Error(`QA618 injected ${label}: ${target}`), { code }); firstInjected ??= e; return e; };
const pause = async boundary => { record('paused', { boundary }); process.send?.({ type: 'paused', boundary }); await new Promise(r => { pauseResolve = r; }); };
const fault = name => enabled && cfg.fault?.[name];

fs.open = async (...args) => {
  const file = await native.open(...args);
  if (!stage(args[0])) return file;
  record('stage-open', { path: clean(args[0]), flags: args[1] });
  const actualWrite = file.writeFile.bind(file);
  const actualClose = file.close.bind(file);
  const actualStat = file.stat.bind(file);
  file.writeFile = async (...writeArgs) => {
    record('stage-write', { path: clean(args[0]) });
    if (fault('partialWrite') || fault('pausePartialWrite')) {
      await actualWrite(String(writeArgs[0]).slice(0, 11), 'utf8');
      if (fault('pausePartialWrite')) await pause('partial-staging-write');
      if (fault('partialWrite')) throw injected('stage-write', 'ENOSPC');
    }
    await actualWrite(...writeArgs);
    if (fault('pauseAfterWrite')) await pause('complete-staging-write');
  };
  file.close = async () => {
    record('stage-close', { path: clean(args[0]) });
    await actualClose();
    if (fault('closeFailure')) throw injected('stage-close', 'EBADF');
    if (fault('pauseAfterClose')) await pause('closed-staging-before-publication');
  };
  file.stat = async (...statArgs) => {
    record('stage-stat', { path: clean(args[0]) });
    if (fault('statFailure')) throw injected('stage-stat', 'EIO');
    const info = await actualStat(...statArgs); record('stage-identity', { path: clean(args[0]), dev: String(info.dev), ino: String(info.ino) }); return info;
  };
  return file;
};
fs.link = async (source, dest) => {
  if (clean(dest) !== final) return native.link(source, dest);
  record('publication-link', { source: clean(source), dest: clean(dest) });
  if (fault('pausePublication')) await pause('before-exclusive-publication');
  if (fault('foreignDestination')) {
    await native.writeFile(dest, cfg.foreignBytes, { flag: 'wx' });
    record('foreign-created', { bytes: cfg.foreignBytes });
  }
  if (fault('linkCode')) throw injected('link-capability', cfg.fault.linkCode);
  if (fault('linkFailure')) throw injected('link-failure');
  await native.link(source, dest);
  publicationPerformed = true;
  if (fault('linkThenError')) throw injected('lost-link-response');
};
fs.unlink = async path => {
  const value = clean(path);
  if (value.startsWith(dirname(final))) record('unlink', { path: value });
  if (stage(path) && fault('unlinkStage')) throw injected('stage-unlink', 'EPERM');
  if (value === final && fault('unlinkFinal')) throw injected('final-unlink', 'EPERM');
  return native.unlink(path);
};
fs.rmdir = async (...args) => {
  record('rmdir', { path: clean(args[0]) });
  if (clean(args[0]) === final + '.reclaim' && fault('guardRemove')) throw injected('guard-remove', 'EPERM');
  return native.rmdir(...args);
};
fs.readFile = async (...args) => {
  if (clean(args[0]) === final && publicationPerformed && fault('denyFinalAfterPublication')) throw injected('post-publication-final-read', 'EACCES');
  if (clean(args[0]) === final && fault('readFinalDenied')) throw injected('final-read', 'EACCES');
  if (fault('disappearMarker') && clean(args[0]).startsWith(final + '.reclaim/')) {
    cfg.fault.disappearMarker = false;
    await native.unlink(args[0]);
    throw Object.assign(new Error('QA618 marker disappeared'), { code: 'ENOENT' });
  }
  return native.readFile(...args);
};
const wrappedExec = (...args) => nativeExecFile(...args);
wrappedExec[promisify.custom] = async (exe, args, options) => {
  const publication = !!options?.env?.GG_OWNER_STAGE;
  if (!publication && fault('denyForeignIdentity') && args.some(a => String(a).includes(`ProcessId = ${cfg.foreignPid}'`))) {
    record('foreign-identity-denied', { pid: cfg.foreignPid });
    throw injected('foreign-identity-query', 'EACCES');
  }
  if (!publication) return nativeExecute(exe, args, options);
  record('native-move-start', { exe, timeout: options.timeout, maxBuffer: options.maxBuffer, windowsHide: options.windowsHide, stage: options.env.GG_OWNER_STAGE, final: options.env.GG_OWNER_FINAL });
  if (fault('helperStartFailure')) throw injected('helper-start', 'ENOENT');
  const result = await nativeExecute(exe, args, options);
  record('native-move-result', { stdout: result.stdout, stderr: result.stderr });
  publicationPerformed = result.stdout === 'GG_MOVE:0';
  if (publicationPerformed && fault('foreignAfterHelper')) { await native.writeFile(options.env.GG_OWNER_FINAL, cfg.foreignBytes); record('foreign-after-helper', { bytes: cfg.foreignBytes }); }
  if (fault('lostHelperResult')) throw Object.assign(injected('lost-native-helper-result'), { killed: true });
  if (fault('invalidHelperResult')) return { stdout: 'unexpected result', stderr: '' };
  return result;
};
cp.execFile = wrappedExec;
syncBuiltinESMExports();

function errorValue(error, depth = 0) {
  if (!error || depth > 4) return String(error);
  return { name: error.name, message: error.message, code: error.code, operation: error.operation,
    ...(error.cause ? { cause: errorValue(error.cause, depth + 1) } : {}),
    ...(error.primary ? { primary: errorValue(error.primary, depth + 1) } : {}),
    ...(error.cleanup ? { cleanup: error.cleanup.map(x => ({ operation: x.operation, code: x.code, error: errorValue(x.error, depth + 1) })) } : {}),
    ...(error.retained ? { retained: error.retained } : {}) };
}
const send = value => new Promise(resolve => process.send(value, resolve));
process.on('message', message => {
  if (message.action === 'go') goResolve?.();
  else if (message.action === 'continue') pauseResolve?.();
  else if (commandResolve) { const r = commandResolve; commandResolve = undefined; r(message); }
  else commands.push(message);
});
const nextCommand = () => commands.length ? Promise.resolve(commands.shift()) : new Promise(r => { commandResolve = r; });
const lock = await import(pathToFileURL(join(cfg.snapshot, 'apps/api/dist/data-dir-lock.js')).href);
const acquire = () => cfg.kind === 'db'
  ? (cfg.attest ? lock.acquireDatabaseLock(cfg.path, { attestLocalArtifact: true }) : lock.acquireDatabaseLock(cfg.path))
  : (cfg.attest ? lock.acquireDataDirLock(cfg.path, undefined, { attestLocalArtifact: true }) : lock.acquireDataDirLock(cfg.path));
const go = new Promise(r => { goResolve = r; });
await send({ type: 'ready', pid: process.pid, target });
await go;
let extra;
try {
  if (cfg.mode === 'state' || cfg.mode === 'helper') {
    let value;
    if (cfg.mode === 'helper') {
      const api = await import(pathToFileURL(join(cfg.snapshot, 'apps/api/dist/instance-identity.js')).href);
      value = await api.launcherHelperOutput({ dataDir: cfg.dataDir, dbUrl: cfg.dbUrl }, '--store-state');
    } else value = await (cfg.kind === 'db' ? lock.databaseLockState(cfg.path) : lock.dataDirLockState(cfg.path));
    await send({ type: 'result', status: 'state', value, trace });
  } else {
    if (cfg.alsoDataDir) extra = await lock.acquireDataDirLock(cfg.alsoDataDir);
    const lease = await acquire();
    const bytes = await native.readFile(target, 'utf8');
    const info = await native.lstat(target, { bigint: true });
    const attestation = lease.verifyOwnedArtifact ? await lease.verifyOwnedArtifact() : undefined;
    await send({ type: 'result', status: 'acquired', pid: process.pid, target, bytes, nlink: String(info.nlink), reclaimed: lease.reclaimed, attestation: attestation ? { path: attestation.path, dev: String(attestation.dev), ino: String(attestation.ino) } : null, trace });
    const command = await nextCommand();
    if (command.action === 'release') {
      const first = await lease.release();
      const second = await lease.release();
      const afterReleaseAttestation = lease.verifyOwnedArtifact ? await lease.verifyOwnedArtifact() : undefined;
      if (extra) await extra.release();
      await send({ type: 'released', first, second, afterReleaseAttestation: afterReleaseAttestation ?? null, trace });
    }
  }
} catch (error) {
  const value = { type: 'result', status: 'error', error: errorValue(error), primarySameInjected: (error.primary ?? error) === firstInjected, trace: [...trace] };
  if (extra) { try { value.extraRelease = await extra.release(); } catch (e) { value.extraRelease = errorValue(e); } }
  if (cfg.secondAcquire) {
    enabled = false;
    try { const second = await acquire(); value.second = { status: 'acquired', reclaimed: second.reclaimed }; await second.release(); }
    catch (e) { value.second = { status: 'error', error: errorValue(e) }; }
    value.secondTrace = trace.slice(value.trace.length);
  }
  await send(value);
}
process.disconnect();
