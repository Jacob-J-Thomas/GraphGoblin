import { spawn } from 'node:child_process';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import process from 'node:process';
import { clearInterval, setInterval, setTimeout } from 'node:timers';
import { fileURLToPath } from 'node:url';

// Disposable no-turn fixture. The descendant starts no further processes and has a hard lease.
const [control, scenario, ...args] = process.argv.slice(2);
const started = join(control, 'descendant.json');
const command = join(control, 'command.txt');
if (scenario === '--descendant') {
  const directory = process.cwd();
  process.chdir(control); // Keep an absolute reference without holding the probe as cwd.
  const staged = join(control, 'descendant.stage.json');
  await writeFile(staged, JSON.stringify({ pid: process.pid, directory }), { flag: 'wx' });
  await rename(staged, started);
  let busy = false;
  let written = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const request = await readFile(command, 'utf8').catch((error) => {
        if (error.code === 'ENOENT') return '';
        throw error;
      });
      if (request === 'stop') clearInterval(timer);
      else if (request === 'write' && !written) {
        await writeFile(
          join(directory, 'after-root.txt'),
          'live descendant used its absolute path',
        );
        await writeFile(join(control, 'written.txt'), 'written', { flag: 'wx' });
        written = true;
      }
    } catch (error) {
      await writeFile(join(control, 'error.txt'), String(error));
      clearInterval(timer);
    } finally {
      busy = false;
    }
  }, 20);
  setTimeout(() => clearInterval(timer), 30_000).unref();
} else if (args.includes('--version')) {
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), control, '--descendant'], {
    cwd: process.cwd(),
    stdio: 'ignore',
    detached: true,
    windowsHide: true,
  });
  const closed = new Promise((resolve) => child.once('close', resolve));
  let failure;
  child.once('error', (error) => {
    failure = error;
  });
  try {
    const deadline = Date.now() + 5000;
    for (;;) {
      if (failure) throw failure;
      const entry = await readFile(started, 'utf8').then(
        (text) => JSON.parse(text),
        () => undefined,
      );
      if (entry?.pid === child.pid && entry.directory === process.cwd()) break;
      if (Date.now() >= deadline) throw new Error('Descendant did not publish its handshake');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  } catch (error) {
    // Only this fixture's exact owned ChildProcess is signalled, never a PID from disk.
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
    throw error;
  }
  child.unref();
  process.stdout.write('codex-cli 0.160.0\n');
} else if (args.includes('--help')) {
  process.stdout.write(
    '--json --model --sandbox --cd --skip-git-repo-check --output-schema --config\n',
  );
} else if (args.join(' ') === 'login status') {
  if (scenario === 'auth') {
    process.stderr.write('Not logged in\n');
    process.exitCode = 1;
  } else process.stdout.write('Logged in using ChatGPT\n');
} else throw new Error('Unexpected turn command');
