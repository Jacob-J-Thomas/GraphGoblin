import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

/**
 * A deliberate stop survives the watcher itself. Capture the physical store once under
 * ownership. Never follow, truncate or reuse an existing marker as the write target.
 */
export function createStopRecorder(directory: string, launch: string): () => void {
  const root = lstatSync(directory, { bigint: true });
  // Later resolutions must match this one, not the configured spelling: separators, letter case,
  // short names or a linked parent directory must not refuse every stop.
  const canonical = realpathSync.native(directory);
  const startedAt = Math.trunc(Date.now() - process.uptime() * 1000);
  const target = join(directory, 'graphgoblin-stop.json');
  const verify = (): void => {
    const current = lstatSync(directory, { bigint: true });
    if (
      !root.isDirectory() ||
      !current.isDirectory() ||
      current.dev !== root.dev ||
      current.ino !== root.ino ||
      realpathSync.native(directory) !== canonical
    )
      throw new Error('Stop marker directory changed');
    const file = lstatSync(target, { throwIfNoEntry: false });
    if (file && (!file.isFile() || file.nlink !== 1)) throw new Error('Unsafe stop marker');
  };
  return () => {
    verify();
    const temporary = join(directory, '.graphgoblin-stop.' + randomUUID() + '.tmp');
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      try {
        writeFileSync(
          fd,
          JSON.stringify({
            version: 1,
            pid: process.pid,
            startedAt,
            requestedAt: new Date().toISOString(),
            launch,
          }) + '\n',
        );
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      verify();
      renameSync(temporary, target);
    } catch (error) {
      try {
        verify();
        unlinkSync(temporary);
      } catch {
        /* Never follow a replaced directory. */
      }
      throw error;
    }
  };
}
