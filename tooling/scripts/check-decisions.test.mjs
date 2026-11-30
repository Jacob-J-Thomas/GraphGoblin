import { spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, test } from 'vitest';
import { checkDecisionsIndex } from './check-decisions.mjs';

const checker = fileURLToPath(new URL('./check-decisions.mjs', import.meta.url));
const repository = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const temporaryRoots = [];

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'graphgoblin-decisions-'));
  temporaryRoots.push(root);
  const directory = join(root, 'docs', 'decisions');
  mkdirSync(directory, { recursive: true });
  mkdirSync(join(directory, 'ADR-7777-directory-only.md'));
  const sources = {
    'ADR-0001-fixture-accepted.md': '# ADR-0001 - Fixture accepted\n\nStatus: Accepted.\n',
    'ADR-0013-fixture-draft.md':
      '# ADR-0013 - Fixture draft\n\nStatus: Draft; owner co-design pending.\n',
    'ADR-0038-fixture-decided.md': '# ADR-0038 - Fixture decided\n\nStatus: Decided.\n',
  };
  for (const [name, content] of Object.entries(sources))
    writeFileSync(join(directory, name), content);
  const index =
    [
      '# Architecture decision records',
      '',
      '| ADR | Title | Recorded status |',
      '| --- | --- | --- |',
      '| [0001](ADR-0001-fixture-accepted.md) | Fixture accepted | Accepted |',
      '| [0013](ADR-0013-fixture-draft.md) | Fixture draft | Draft; owner co-design pending |',
      '| [0038](ADR-0038-fixture-decided.md) | Fixture decided | Decided |',
    ].join('\n') + '\n';
  writeFileSync(join(directory, 'README.md'), index);
  return { root, directory, index };
}

function runCli(root, ...args) {
  return runCliAt(checker, root, repository, ...args);
}

function runCliAt(script, root, cwd, ...args) {
  return spawnSync(process.execPath, [script, '--root', root, ...args], {
    cwd,
    encoding: 'utf8',
    timeout: 30_000,
    windowsHide: true,
  });
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('ADR index completeness check', () => {
  test('accepts a complete noncontiguous index with distinct recorded statuses', () => {
    const { root } = fixture();
    expect(checkDecisionsIndex(root)).toEqual({ adrCount: 3, indexedCount: 3, problems: [] });
    const cli = runCli(root);
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain('3 ADRs indexed');
  });

  test('fails when an ADR is omitted even when a duplicate keeps the row count', () => {
    const { root, directory } = fixture();
    const indexPath = join(directory, 'README.md');
    const original = readFileSync(indexPath, 'utf8');
    writeFileSync(
      indexPath,
      original
        .replace('| [0013](ADR-0013-fixture-draft.md)', '| [0001](ADR-0001-fixture-accepted.md)'),
    );
    const cli = runCli(root);
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain('not indexed: ADR-0013-fixture-draft.md');
  });

  test('discovers and accepts a newly added ADR only after its index row is added', () => {
    const { root, directory, index } = fixture();
    const name = 'ADR-0991-fixture-incoming.md';
    writeFileSync(join(directory, name), '# ADR-0991 - Fixture incoming\n\nStatus: Accepted.\n');
    expect(runCli(root).status).toBe(1);
    writeFileSync(
      join(directory, 'README.md'),
      `${index}| [0991](${name}) | Fixture incoming | Accepted |\n`,
    );
    expect(runCli(root).status).toBe(0);
  });

  test('requires an actual destination and ignores filename, comment, and fenced-code decoys', () => {
    const { root, directory, index } = fixture();
    const indexPath = join(directory, 'README.md');
    writeFileSync(
      indexPath,
      index.replace('| [0038](ADR-0038-fixture-decided.md) | Fixture decided | Decided |\n', '') +
        '\n<!--\n| [0038](ADR-0038-fixture-decided.md) | Hidden | Decided |\n-->\n' +
        '\n```md\n| [0038](ADR-0038-fixture-decided.md) | Hidden | Decided |\n```\n' +
        '\nThe note mentions ADR-0038-fixture-decided.md without indexing it.\n',
    );
    expect(runCli(root).stderr).toContain('not indexed: ADR-0038-fixture-decided.md');

    writeFileSync(indexPath, index.replace('ADR-0038-fixture-decided.md', 'ADR-0038-missing.md'));
    const broken = runCli(root);
    expect(broken.status).toBe(1);
    expect(broken.stderr).toContain('linked ADR does not exist: ADR-0038-missing.md');
  });

  test('reports malformed rows, mismatched IDs, missing titles or statuses, and nonrelative destinations', () => {
    const { root, directory, index } = fixture();
    const indexPath = join(directory, 'README.md');
    writeFileSync(
      indexPath,
      index.replace(
        '| --- | --- | --- |\n',
        '| --- | --- | --- |\n' +
          '| [9999](ADR-0001-fixture-accepted.md) |  |  |\n' +
          '| [0001](nested/ADR-0001-fixture-accepted.md) | Fixture | Accepted |\n' +
          '| [0001](README.md) | Fixture | Accepted |\n' +
          '| not an ADR row |\n',
      ),
    );
    const cli = runCli(root);
    expect(cli.status).toBe(1);
    expect(cli.stderr).toContain('ADR 9999 links to ADR-0001-fixture-accepted.md');
    expect(cli.stderr).toContain('ADR 9999 has no title');
    expect(cli.stderr).toContain('ADR 9999 has no recorded status');
    expect(cli.stderr).toContain('invalid ADR destination nested/ADR-0001-fixture-accepted.md');
    expect(cli.stderr).toContain('invalid ADR destination README.md');
    expect(cli.stderr).toContain('malformed ADR index row');
  });

  test('rejects missing inputs and invalid command arguments with exit code 2', () => {
    const { root } = fixture();
    const indexPath = join(root, 'docs', 'decisions', 'README.md');
    rmSync(indexPath);
    expect(() => checkDecisionsIndex(root)).toThrow();
    expect(runCli(root).status).toBe(2);
    expect(runCli(root, '--unexpected').status).toBe(2);

    const missingRoot = mkdtempSync(join(tmpdir(), 'graphgoblin-decisions-absent-'));
    temporaryRoots.push(missingRoot);
    expect(runCli(missingRoot).status).toBe(2);

    const emptyRoot = mkdtempSync(join(tmpdir(), 'graphgoblin-decisions-empty-'));
    temporaryRoots.push(emptyRoot);
    mkdirSync(join(emptyRoot, 'docs', 'decisions'), { recursive: true });
    expect(() => checkDecisionsIndex(emptyRoot)).toThrow('No ADR files found');

    const noTable = fixture();
    writeFileSync(
      join(noTable.directory, 'ADR-0001-fixture-accepted.md'),
      '# ADR-0001 - Fixture accepted\n\nStatus: Accepted.\n',
    );
    writeFileSync(
      join(noTable.directory, 'README.md'),
      '# Architecture decision records\n\n| ADR | Title | Status |\n',
    );
    expect(runCli(noTable.root).status).toBe(2);
  });

  test('the public command defaults to the repository checkout', () => {
    const cli = spawnSync(process.execPath, [checker], {
      encoding: 'utf8',
      timeout: 30_000,
      windowsHide: true,
    });
    const adrCount = readdirSync(join(repository, 'docs', 'decisions'), { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^ADR-.*\.md$/.test(entry.name))
      .length;
    expect(adrCount).toBeGreaterThan(0);
    expect(cli.status).toBe(0);
    expect(cli.stdout).toContain(`${adrCount} ADRs indexed`);
  });

  test(
    'runs valid and invalid CLI fixtures directly and through a checkout alias, while imports stay inert',
    () => {
      const complete = fixture();
      const incomplete = fixture();
      writeFileSync(
        join(incomplete.directory, 'README.md'),
        incomplete.index.replace(
          '| [0038](ADR-0038-fixture-decided.md) | Fixture decided | Decided |\n',
          '',
        ),
      );

      const directComplete = runCliAt(checker, complete.root, repository);
      const directIncomplete = runCliAt(checker, incomplete.root, repository);
      expect(directComplete.status).toBe(0);
      expect(directComplete.stdout).toContain('3 ADRs indexed');
      expect(directIncomplete.status).toBe(1);
      expect(directIncomplete.stderr).toContain('not indexed: ADR-0038-fixture-decided.md');

      const scratch = mkdtempSync(join(tmpdir(), 'graphgoblin-decisions-alias-'));
      const alias = join(scratch, 'checkout alias');
      let linked = false;
      try {
        symlinkSync(repository, alias, process.platform === 'win32' ? 'junction' : 'dir');
        linked = true;
        const aliasedChecker = join(alias, 'tooling', 'scripts', 'check-decisions.mjs');
        const aliasedComplete = runCliAt(aliasedChecker, complete.root, alias);
        const aliasedIncomplete = runCliAt(aliasedChecker, incomplete.root, alias);
        expect(aliasedComplete.status).toBe(0);
        expect(aliasedComplete.stdout).toContain('3 ADRs indexed');
        expect(aliasedIncomplete.status).toBe(1);
        expect(aliasedIncomplete.stderr).toContain('not indexed: ADR-0038-fixture-decided.md');

        const imported = spawnSync(
          process.execPath,
          [
            '--input-type=module',
            '--eval',
            `await import(${JSON.stringify(pathToFileURL(aliasedChecker).href)});`,
            '--',
            '--unexpected',
          ],
          { cwd: alias, encoding: 'utf8', timeout: 30_000, windowsHide: true },
        );
        expect(imported.status).toBe(0);
        expect(imported.stdout).toBe('');
        expect(imported.stderr).toBe('');
      } finally {
        if (linked) unlinkSync(alias);
        rmSync(scratch, { recursive: true, force: true });
      }
    },
  );

  test('wires the public check into the local aggregate and required Repository checks job', () => {
    const packageJson = JSON.parse(readFileSync(join(repository, 'package.json'), 'utf8'));
    const workflow = readFileSync(join(repository, '.github', 'workflows', 'ci.yml'), 'utf8');
    const repositoryStart = workflow.indexOf('  repository-checks:\n');
    const coverageStart = workflow.indexOf('\n  coverage:\n', repositoryStart);
    expect(packageJson.scripts['check:decisions']).toBe('node tooling/scripts/check-decisions.mjs');
    expect(packageJson.scripts.check.split('&&').map((command) => command.trim())).toContain(
      'pnpm check:decisions',
    );
    expect(repositoryStart).toBeGreaterThanOrEqual(0);
    expect(coverageStart).toBeGreaterThan(repositoryStart);
    expect(workflow.slice(repositoryStart, coverageStart)).toContain(
      '- name: Decision index covers every ADR\n        run: pnpm check:decisions',
    );
  });
});
