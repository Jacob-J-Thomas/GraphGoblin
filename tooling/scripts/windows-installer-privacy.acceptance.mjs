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
  async (t) => {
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
      [home, temp, work, appData, localAppData].map((path) => mkdir(path, { recursive: true })),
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
    // Exercise the installer's real atomic stage factory without running installer top-level.
    const stageFactory = `
      $ErrorActionPreference = 'Stop'
      $tokens = $null; $errors = $null
      $ast = [Management.Automation.Language.Parser]::ParseFile($env:GG_PRIVACY_SOURCE, [ref]$tokens, [ref]$errors)
      if ($errors.Count) { throw 'Installer parse failed' }
      $factory = @($ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Initialize-InstallerPaths' }, $false))
      if ($factory.Count -ne 1) { throw 'Installer factory changed' }
      . ([scriptblock]::Create($factory[0].Extent.Text))
      Initialize-InstallerPaths
      [void][GraphGoblin.Installation.Paths]::CreatePrivateStage($env:GG_PRIVACY_STAGE)
      $exe = [GraphGoblin.Installation.Paths]::CreatePrivateFile((Join-Path $env:GG_PRIVACY_STAGE 'GraphGoblin.exe'))
      $config = [GraphGoblin.Installation.Paths]::CreatePrivateFile((Join-Path $env:GG_PRIVACY_STAGE 'GraphGoblin.exe.json'))
      [IO.File]::WriteAllText($config.Path, '{}')
      if ([GraphGoblin.Installation.Paths]::Read($config.Path).Id -cne $config.Id) { throw 'Config serialization replaced its prepared output' }
      $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
      foreach ($path in @($env:GG_PRIVACY_STAGE, $exe.Path, $config.Path)) {
        $security = if ([IO.Directory]::Exists($path)) { [IO.Directory]::GetAccessControl($path) } else { [IO.File]::GetAccessControl($path) }
        if ($security.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $sid) { throw 'Installer factory selected a default group owner' }
      }
      $exe.Id`;
    const stageFactoryResult = await execute(
      join(process.env.WINDIR, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-EncodedCommand',
        Buffer.from(stageFactory, 'utf16le').toString('base64'),
      ],
      {
        ...options,
        env: {
          ...environment,
          GG_PRIVACY_SOURCE: join(repo, 'scripts/install-windows-launcher.ps1'),
          GG_PRIVACY_STAGE: stage,
        },
      },
    );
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
    const preparedExeIdentity = stageFactoryResult.stdout.trim();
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
    assert.equal(
      (await execute(checks, ['--identity', launcher], options)).stdout.trim(),
      preparedExeIdentity,
      'The compiler must retain the exact explicitly owned output file.',
    );
    const result = await execute(checks, [work], options);
    assert.equal(result.stderr, '');
    assert.match(result.stdout, /^Native installer privacy checks passed:/);
    const ownerCategory = result.stdout
      .split(/\r?\n/)
      .find((line) => line.startsWith('Native default owner category: '));
    assert.ok(ownerCategory, 'Native ownership classification must be recorded.');
    t.diagnostic(ownerCategory);
    for (const phase of ['copied', 'original-moved']) {
      const interrupted = join(base, `interrupted-${phase}`);
      await assert.rejects(execute(checks, ['--interrupt', interrupted, phase], options), {
        code: 23,
      });
      const recovery = await execute(checks, ['--recovery-refusal', interrupted, phase], options);
      assert.equal(recovery.stderr, '');
      assert.match(
        recovery.stdout,
        /^Native interruption retained originals and private copies; retry refused\./,
      );
      const identity = (await execute(checks, ['--identity', interrupted], options)).stdout.trim();
      await assert.rejects(
        execute(launcher, ['--prepare-install-log-root', interrupted, identity], options),
        (error) => {
          assert.equal(error.code, 1);
          assert.equal(error.stdout, '');
          assert.equal(
            error.stderr.trim(),
            'Launcher privacy preparation needs recovery. Preserve the gg-launcher-private-* files in the install folder, including previous managed files and private copies. Do not delete or overwrite them to force an install. Inspect them with the installation maintainer before retrying.',
          );
          return true;
        },
      );
    }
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
