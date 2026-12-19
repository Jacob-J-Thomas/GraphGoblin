import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createApiProcessFixture } from './testing/api-subprocess.js';

// Exercise the built gateway's registered handlers without sending any console
// control event to a terminal shared with other processes on Windows. A cold start and drain
// under full-parallel load get the same budget as shutdown-process.test.ts.
it.each(['SIGINT', 'SIGTERM'])(
  'persists operator intent on the %s handler before releasing ownership',
  async (signal) => {
    const fixture = await createApiProcessFixture({ prefix: 'gg-signal-stop-' });
    try {
      const entry = new URL('../dist/serve.js', import.meta.url).href;
      const source =
        'import {serve} from ' +
        JSON.stringify(entry) +
        '; await serve(); process.emit(' +
        JSON.stringify(signal) +
        ');';
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
        windowsHide: true,
        env: fixture.env,
        timeout: 100_000,
        stdio: 'ignore',
      });
      expect(child.status).toBe(0);
      const marker = JSON.parse(
        await readFile(join(fixture.dataDir, 'graphgoblin-stop.json'), 'utf8'),
      );
      expect(marker).toMatchObject({
        version: 1,
        pid: child.pid,
        launch: expect.stringMatching(/^v2:[0-9a-f]{64}$/),
      });
      await expect(readFile(fixture.lockPath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await fixture.dispose();
    }
  },
  120_000,
);
