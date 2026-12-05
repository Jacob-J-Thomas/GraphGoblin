import { randomBytes } from 'node:crypto';
import { lstat, mkdir, open, rmdir, unlink, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, parse, resolve } from 'node:path';
import { cleanupWindowsProbes, type ProbeCleanupRequest } from './windows-probe-cleanup.js';

export const PROBE_OWNER_PREFIX = 'gg-codex-probe-owner-';
const KIND = 'graphgoblin-codex-probe';
const NAME = /^gg-codex-probe-[0-9a-f]{8}$/;
const TOKEN = /^[0-9a-f]{32}$/;
const MAX_BYTES = 4096;
export const PROBE_RECOVERY_SLOTS = 64;
type State = 'pending' | 'managed' | 'released' | 'opaque';
type Identity = { volumeRoot: string; dev: string; ino: string };
type Route = { path: string; identity: Identity }[];
interface RecordData {
  kind: typeof KIND;
  version: 1;
  token: string;
  creator: number;
  name: string;
  route: Identity[];
  directory: Identity;
  state: State;
}
interface Snapshot {
  path: string;
  identity: Identity;
  text: string;
}
interface Candidate {
  data: RecordData;
  record: Snapshot;
}
interface Registry {
  root: string;
  route: Route;
  directory: string;
  identity: Identity;
}

const active = new Set<string>();
const same = (left: Identity, right: Identity): boolean =>
  left.volumeRoot === right.volumeRoot && left.dev === right.dev && left.ino === right.ino;
const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && 'code' in error && error.code === code;
const identity = (path: string, stats: { dev: bigint; ino: bigint }): Identity => ({
  volumeRoot: parse(resolve(path)).root.toLowerCase(),
  dev: String(stats.dev),
  ino: String(stats.ino),
});

async function physical(path: string, directory: boolean): Promise<Identity> {
  const stats = await lstat(path, { bigint: true });
  if (
    stats.isSymbolicLink() ||
    stats.ino <= 0n ||
    stats.dev < 0n ||
    (directory ? !stats.isDirectory() : !stats.isFile() || stats.nlink !== 1n)
  )
    throw new Error('probe ownership unavailable');
  return identity(path, stats);
}

async function routeTo(root: string): Promise<Route> {
  const paths: string[] = [];
  for (let current = root; ; current = dirname(current)) {
    paths.unshift(current);
    if (current === parse(current).root) break;
  }
  const route: Route = [];
  for (const path of paths) route.push({ path, identity: await physical(path, true) });
  return route;
}

async function unchanged(route: Route): Promise<void> {
  for (const entry of route)
    if (!same(await physical(entry.path, true), entry.identity))
      throw new Error('probe route changed');
}

async function snapshot(path: string): Promise<Snapshot> {
  const before = await physical(path, false);
  const file = await open(path, 'r');
  try {
    const stats = await file.stat({ bigint: true });
    if (
      !same(identity(path, stats), before) ||
      !stats.isFile() ||
      stats.nlink !== 1n ||
      stats.size > BigInt(MAX_BYTES)
    )
      throw new Error('probe record changed');
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    const read = await file.read(bytes, 0, bytes.length, 0);
    if (read.bytesRead > MAX_BYTES || !same(await physical(path, false), before))
      throw new Error('probe record changed');
    return { path, identity: before, text: bytes.subarray(0, read.bytesRead).toString('utf8') };
  } finally {
    await file.close();
  }
}

function validIdentity(value: unknown): value is Identity {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.keys(value).sort().join(',') === 'dev,ino,volumeRoot' &&
    'volumeRoot' in value &&
    typeof value.volumeRoot === 'string' &&
    value.volumeRoot.length > 0 &&
    'dev' in value &&
    typeof value.dev === 'string' &&
    /^\d+$/.test(value.dev) &&
    'ino' in value &&
    typeof value.ino === 'string' &&
    /^[1-9]\d*$/.test(value.ino)
  );
}

function parseRecord(text: string): RecordData | undefined {
  try {
    const value: unknown = JSON.parse(text);
    if (
      typeof value !== 'object' ||
      value === null ||
      Object.keys(value).sort().join(',') !==
        'creator,directory,kind,name,route,state,token,version'
    )
      return undefined;
    const data = value as Record<string, unknown>;
    if (
      data.kind !== KIND ||
      data.version !== 1 ||
      typeof data.token !== 'string' ||
      !TOKEN.test(data.token) ||
      typeof data.creator !== 'number' ||
      !Number.isSafeInteger(data.creator) ||
      data.creator <= 0 ||
      typeof data.name !== 'string' ||
      !NAME.test(data.name) ||
      !validIdentity(data.directory) ||
      !Array.isArray(data.route) ||
      !data.route.length ||
      !data.route.every(validIdentity) ||
      typeof data.state !== 'string' ||
      !['pending', 'managed', 'released', 'opaque'].includes(data.state)
    )
      return undefined;
    return data as unknown as RecordData;
  } catch {
    return undefined;
  }
}

async function registry(): Promise<Registry> {
  const root = resolve(tmpdir());
  const route = await routeTo(root);
  await unchanged(route);
  return { root, route, directory: root, identity: route.at(-1)!.identity };
}

async function validate(
  registry: Registry,
  candidate: Candidate,
  inspectDirectory = true,
): Promise<void> {
  await unchanged(registry.route);
  if (!same(await physical(registry.directory, true), registry.identity))
    throw new Error('probe registry changed');
  const current = await snapshot(candidate.record.path);
  if (!same(current.identity, candidate.record.identity) || current.text !== candidate.record.text)
    throw new Error('probe record changed');
  if (!inspectDirectory) return;
  try {
    if (
      !same(
        await physical(join(registry.root, candidate.data.name), true),
        candidate.data.directory,
      )
    )
      throw new Error('probe directory changed');
  } catch (error) {
    if (!hasCode(error, 'ENOENT') && !hasCode(error, 'ENOTDIR')) throw error;
  }
}

/** Archive ownership evidence, never the cwd. A stale creator alone authorizes no folder deletion. */
async function archive(registry: Registry, candidate: Candidate): Promise<void> {
  await validate(registry, candidate, false);
  const copy = await open(
    join(registry.directory, `${PROBE_OWNER_PREFIX}${candidate.data.token}.retained`),
    'wx',
    0o600,
  );
  try {
    await copy.writeFile(candidate.record.text);
    await copy.sync();
  } finally {
    await copy.close();
  }
  await validate(registry, candidate, false);
  await unlink(candidate.record.path);
}

function creatorGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return hasCode(error, 'ESRCH');
  }
}

function request(registry: Registry, candidate: Candidate): ProbeCleanupRequest {
  return {
    ancestors: [...registry.route, { path: registry.directory, identity: registry.identity }].map(
      (entry) => ({ path: entry.path, ino: entry.identity.ino }),
    ),
    directory: {
      path: join(registry.root, candidate.data.name),
      ino: candidate.data.directory.ino,
    },
    record: {
      path: candidate.record.path,
      ino: candidate.record.identity.ino,
      text: candidate.record.text,
    },
  };
}

async function removeReleased(registry: Registry, candidate: Candidate): Promise<boolean> {
  await validate(registry, candidate);
  const path = join(registry.root, candidate.data.name);
  try {
    if (!same(await physical(path, true), candidate.data.directory)) return false;
    await validate(registry, candidate);
    // No process was admitted. Empty-directory removal never traverses or deletes payload.
    if (!same(await physical(path, true), candidate.data.directory)) return false;
    await rmdir(path);
  } catch (error) {
    if (!hasCode(error, 'ENOENT')) throw error;
  }
  await validate(registry, candidate);
  await unlink(candidate.record.path);
  return true;
}

async function remove(
  registry: Registry,
  candidates: Candidate[],
  current = false,
): Promise<boolean> {
  let failed = false;
  const native: Candidate[] = [];
  for (const candidate of candidates) {
    try {
      await validate(registry, candidate);
      if (candidate.data.state === 'released') {
        if (process.platform === 'win32') native.push(candidate);
        else if (!(await removeReleased(registry, candidate)) && current) failed = true;
      }
    } catch {
      failed = true;
    }
  }
  const outcomes = native.length
    ? await cleanupWindowsProbes(native.map((candidate) => request(registry, candidate)))
    : [];
  if (outcomes.some((outcome) => outcome === 'failed' || outcome === 'unavailable')) failed = true;
  if (current && outcomes.some((outcome) => outcome !== 'removed')) failed = true;
  return failed;
}

async function recover(registry: Registry): Promise<boolean> {
  const candidates: Candidate[] = [];
  for (let slot = 0; slot < PROBE_RECOVERY_SLOTS; slot += 1) {
    const path = join(registry.directory, `${PROBE_OWNER_PREFIX}${slot}.json`);
    if (active.has(path)) continue;
    try {
      const record = await snapshot(path);
      const data = parseRecord(record.text);
      if (
        data &&
        data.route.length === registry.route.length &&
        data.route.every((id, i) => same(id, registry.route[i]!.identity))
      ) {
        if (data.state === 'released') candidates.push({ data, record });
        else if (creatorGone(data.creator)) await archive(registry, { data, record });
      }
    } catch {
      /* Missing, malformed or foreign slots are never adopted. */
    }
  }
  return remove(registry, candidates);
}

/** A missing CLI does not prevent already-proven housekeeping, and allocates no new cwd. */
export async function recoverProbeDirectories(): Promise<boolean> {
  try {
    return await recover(await registry());
  } catch {
    return false;
  }
}

export interface ProbeDirectory {
  cwd: string;
  admit(): Promise<ProbeCleanupRequest>;
  /** A prior eligible deletion failed; preserve the current check's own readiness precedence. */
  recoveryFailed: boolean;
  finish(
    state: Exclude<State, 'pending'>,
    notStopped: boolean,
    lateRelease?: Promise<boolean>,
  ): Promise<boolean>;
}

/** Exclusive ownership is published before any runner is called. Discovery never scans TEMP. */
export async function createProbeDirectory(): Promise<ProbeDirectory> {
  const owned = await registry();
  const recoveryFailed = await recover(owned);
  let file: FileHandle | undefined;
  let reservedIdentity: Identity | undefined;
  let path = '';
  for (let slot = 0; slot < PROBE_RECOVERY_SLOTS; slot += 1) {
    path = join(owned.directory, `${PROBE_OWNER_PREFIX}${slot}.json`);
    try {
      file = await open(path, 'wx', 0o600);
      reservedIdentity = identity(path, await file.stat({ bigint: true }));
      break;
    } catch (error) {
      if (!hasCode(error, 'EEXIST')) throw error;
    }
  }
  if (!file) throw new Error('probe ownership slots unavailable');
  active.add(path);
  let cwd: string | undefined;
  let cwdIdentity: Identity | undefined;
  try {
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const next = join(owned.root, `gg-codex-probe-${randomBytes(4).toString('hex')}`);
      try {
        await unchanged(owned.route);
        if (!same(await physical(owned.directory, true), owned.identity))
          throw new Error('probe registry changed');
        await mkdir(next, { mode: 0o700 });
        cwd = next;
        cwdIdentity = await physical(next, true);
        break;
      } catch (error) {
        if (!hasCode(error, 'EEXIST') || attempt === 3) throw error;
      }
    }
    const data: RecordData = {
      kind: KIND,
      version: 1,
      token: randomBytes(16).toString('hex'),
      creator: process.pid,
      name: basename(cwd!),
      route: owned.route.map((entry) => entry.identity),
      directory: cwdIdentity!,
      state: 'pending',
    };
    await file.writeFile(JSON.stringify(data));
    await file.sync();
    await unchanged(owned.route);
    const record = await snapshot(path);
    if (!same(identity(path, await file.stat({ bigint: true })), record.identity))
      throw new Error('probe record changed');
    const current = cwd!;
    const handle = file;
    file = undefined;
    return {
      cwd: current,
      recoveryFailed,
      async admit() {
        await validate(owned, { data, record });
        if (!same(await physical(current, true), data.directory))
          throw new Error('probe directory changed');
        return request(owned, { data, record });
      },
      async finish(state, notStopped, lateRelease) {
        try {
          await validate(owned, { data, record });
          data.state = state;
          const text = JSON.stringify(data);
          await handle.write(Buffer.from(text), 0, Buffer.byteLength(text), 0);
          await handle.truncate(Buffer.byteLength(text));
          await handle.sync();
          await handle.close();
          const sealed = await snapshot(path);
          if (!same(sealed.identity, record.identity) || sealed.text !== text)
            throw new Error('probe record changed');
          if (state === 'managed' && process.platform === 'win32' && lateRelease) {
            // A bounded native Job observer may establish release after the original result.
            // Publish that fact only; a distinct readiness invocation owns any later removal.
            void lateRelease.then(async (released) => {
              let update: FileHandle | undefined;
              try {
                await validate(owned, { data, record: sealed }, released);
                if (!released) {
                  await archive(owned, { data, record: sealed });
                  return;
                }
                update = await open(path, 'r+');
                if (!same(identity(path, await update.stat({ bigint: true })), sealed.identity))
                  return;
                await validate(owned, { data, record: sealed });
                const next = JSON.stringify({ ...data, state: 'released' });
                await update.write(Buffer.from(next), 0, Buffer.byteLength(next), 0);
                await update.truncate(Buffer.byteLength(next));
                await update.sync();
              } catch {
                /* Lost/replaced proof stays conservative and never authorizes removal. */
              } finally {
                await update?.close().catch(() => undefined);
              }
            });
          }
          if (state === 'managed' && process.platform !== 'win32' && !notStopped) {
            // Bound the pre-existing non-Windows current-call behavior to an empty directory.
            // This is not descendant-release proof and never authorizes a later retry.
            await validate(owned, { data, record: sealed });
            if (!same(await physical(current, true), data.directory))
              throw new Error('probe changed');
            try {
              await rmdir(current);
              await validate(owned, { data, record: sealed });
              await unlink(path);
              return false;
            } catch {
              // Preserve the old cleanup problem, but do not turn root close into a retry proof.
              await archive(owned, { data, record: sealed });
              return true;
            }
          }
          // Unsupported/opaque lifetimes keep their record and cwd without consuming retry slots.
          if (state === 'opaque' || (state === 'managed' && process.platform !== 'win32')) {
            await archive(owned, { data, record: sealed });
            return false;
          }
          return notStopped || state !== 'released'
            ? false
            : await remove(owned, [{ data, record: sealed }], true);
        } catch {
          return true;
        } finally {
          await handle.close().catch(() => undefined);
          active.delete(path);
        }
      },
    };
  } catch (error) {
    // No runner has been admitted. Never recursively delete a partially published candidate.
    await file?.close().catch(() => undefined);
    try {
      await unchanged(owned.route);
      if (same(await physical(owned.directory, true), owned.identity)) {
        if (cwd && cwdIdentity && same(await physical(cwd, true), cwdIdentity)) await rmdir(cwd);
        if (reservedIdentity && same(await physical(path, false), reservedIdentity))
          await unlink(path);
      }
    } catch {
      /* Preserve any replaced, occupied or uninspectable entry. */
    }
    active.delete(path);
    throw error;
  }
}
