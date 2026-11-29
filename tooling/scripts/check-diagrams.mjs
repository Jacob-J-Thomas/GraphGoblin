#!/usr/bin/env node
/**
 * Repository gate (#624): every draw.io diagram (`*.drawio.svg`) opens and is linked from a doc
 * outside docs/diagrams/, and no Markdown link points at a diagram that does not exist. It does not
 * check that a diagram is accurate. See tooling/scripts/diagrams.mjs and docs/diagrams/README.md.
 *
 * The files are those a commit of the whole working tree would hold: tracked files still present,
 * plus untracked files Git does not ignore, so a new diagram is checked before it is staged. In a
 * clean checkout that is exactly the tracked files.
 *
 * Exit codes: 0 no problem, 1 a problem was found, 2 the check could not run.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDiagrams, formatProblem } from './diagrams.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** @param {string} root @param {string[]} options */
function listFiles(root, options) {
  return execFileSync('git', ['ls-files', '-z', ...options], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
    .split('\0')
    .filter(Boolean);
}

try {
  const args = process.argv.slice(2);
  if (args.length && !(args.length === 2 && args[0] === '--root'))
    throw new Error('Usage: node tooling/scripts/check-diagrams.mjs [--root <repository>]');
  const root = args.length ? resolve(args[1]) : resolve(here, '..', '..');
  const deleted = new Set(listFiles(root, ['--deleted']));
  const files = listFiles(root, ['--cached', '--others', '--exclude-standard']).filter(
    (path) => !deleted.has(path),
  );
  if (files.length === 0)
    throw new Error(`Git lists no files in ${root}; that is almost certainly a tooling error.`);
  const { diagrams, documents, problems } = checkDiagrams(files, (path) =>
    readFileSync(join(root, path), 'utf8'),
  );
  if (problems.length > 0) {
    console.error(`Diagram problems (${problems.length}):`);
    for (const problem of problems) console.error(`  ${formatProblem(problem)}`);
    console.error('Diagrams and the rules for keeping them current: docs/diagrams/README.md');
    process.exitCode = 1;
  } else {
    console.error(
      `Diagrams: OK (${diagrams} open and linked from the docs; ${documents} Markdown files checked)`,
    );
  }
} catch (error) {
  console.error(`Diagram check failed: ${/** @type {Error} */ (error).message}`);
  process.exitCode = 2;
}
