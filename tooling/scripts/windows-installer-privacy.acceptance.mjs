// Native, provider-free ACL qualification. Never runs an installer or opens a product port.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, symlink, unlink, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const repo = fileURLToPath(new URL('../../', import.meta.url));

test(
  'native Windows installer repairs only its verified private root (#687)',
  {
    skip: process.platform !== 'win32',
    timeout: 60_000,
  },
  async () => {
    const parent = process.env.GG_TEST_INSTALLER_PRIVACY_ROOT ?? join(repo, '.tmp');
    await mkdir(parent, { recursive: true });
    const base = await mkdtemp(join(parent, 'installer-privacy-'));
    const home = join(base, 'isolated-home');
    const temp = join(base, 'isolated-temp');
    const stage = join(base, 'stage');
    const work = join(base, 'fixtures');
    const appData = join(home, 'AppData/Roaming');
    const localAppData = join(home, 'AppData/Local');
    await Promise.all(
      [home, temp, stage, work, appData, localAppData].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    );
    const environment = Object.fromEntries(
      Object.entries(process.env).filter(
        ([key]) =>
          !/^(GG_|JEV_API_KEY$|USERPROFILE$|HOME$|HOMEDRIVE$|HOMEPATH$|APPDATA$|LOCALAPPDATA$|TEMP$|TMP$|TMPDIR$)/i.test(
            key,
          ),
      ),
    );
    Object.assign(environment, {
      USERPROFILE: home,
      HOME: home,
      HOMEDRIVE: home.slice(0, 2),
      HOMEPATH: home.slice(2),
      APPDATA: appData,
      LOCALAPPDATA: localAppData,
      TEMP: temp,
      TMP: temp,
      TMPDIR: temp,
    });
    const options = { cwd: base, env: environment, windowsHide: true, timeout: 30_000 };
    const compiler = join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
    const launcher = join(stage, 'GraphGoblin.exe');
    await execute(
      compiler,
      [
        '/nologo',
        '/target:winexe',
        '/platform:x64',
        '/reference:System.Windows.Forms.dll',
        '/reference:System.Web.Extensions.dll',
        `/out:${launcher}`,
        join(repo, 'apps/windows-launcher/Launcher.cs'),
      ],
      options,
    );
    const checks = join(stage, 'PrivacyChecks.exe');
    await execute(
      compiler,
      [
        '/nologo',
        '/target:exe',
        '/platform:x64',
        '/reference:System.Windows.Forms.dll',
        '/reference:System.Web.Extensions.dll',
        `/reference:${launcher}`,
        `/out:${checks}`,
        join(repo, 'tooling/scripts/__fixtures__/installer-privacy-checks.cs'),
      ],
      options,
    );
    const result = await execute(checks, [work], options);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /^Native installer privacy checks passed:/);
    const target = join(base, 'alias-target');
    const nested = join(target, 'nested');
    await mkdir(nested, { recursive: true });
    const canary = join(target, 'keep.txt');
    await writeFile(canary, 'synthetic alias target canary');
    const alias = join(base, 'root-junction');
    const managedRoot = join(base, 'managed-junction');
    await mkdir(managedRoot);
    const managed = join(managedRoot, 'gateway.log');
    await symlink(target, alias, 'junction');
    await symlink(target, managed, 'junction');
    try {
      for (const args of [
        ['--alias-refusal', alias, target],
        ['--alias-refusal', join(alias, 'nested'), nested],
        ['--managed-alias-refusal', managedRoot, target],
      ]) {
        const refused = await execute(checks, args, options);
        assert.equal(refused.stderr, '');
        assert.equal(refused.stdout.trim(), 'Native installer alias refusal passed.');
      }
      assert.equal(await readFile(canary, 'utf8'), 'synthetic alias target canary');
    } finally {
      // Unlink these exact fixture junctions only; never traverse their targets in cleanup.
      await unlink(alias);
      await unlink(managed);
    }
  },
);
