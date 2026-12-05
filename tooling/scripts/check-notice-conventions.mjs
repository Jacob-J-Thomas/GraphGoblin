#!/usr/bin/env node
/**
 * Repository gate (#626): production web source builds notices, live regions and native buttons
 * only through the shared component library, or at an exact construction site a reviewer
 * accepted (notice-conventions-exceptions.mjs). It runs the bounded construction rule
 * (notice-conventions-rule.mjs, which documents its limits) in a Linter of its own with inline
 * configuration off, so no eslint-disable or eslint comment can bypass this policy, while ordinary
 * lint keeps its own directives. The files are those a commit of the whole working tree would
 * hold: tracked files still present plus untracked files Git does not ignore, relative to the
 * repository's top level whatever the working directory. Only files read, parsed and
 * policy-scanned count as scanned.
 *
 * An enumeration failure stops the check. A path that is not normalized, a read, parse or
 * unexpected linter failure, a construction without its reviewed exception, and a stale,
 * ambiguous, wrong-owner, incompatible or unscanned exception each fail it.
 *
 * Exit codes: 0 no problem, 1 a problem was found, 2 the check could not run.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { NOTICE_EXCEPTIONS } from './notice-conventions-exceptions.mjs';
import {
  findUnscannedNoticeExceptions,
  noticeConventionsRule,
  noticeRepositoryPath,
  shouldScanNotices,
} from './notice-conventions-rule.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const RULE = 'notices/construction';
const REPORTS = new Set(['construction', 'exception']);
/** Every extension shouldScanNotices accepts, so no applicable file goes without the rule. */
const SOURCES = '**/*.{js,jsx,ts,tsx,cjs,cjsx,cts,ctsx,mjs,mjsx,mts,mtsx}';

/** @typedef {{ kind: string; file: string; line?: number; column?: number; message: string }} NoticeProblem */

/** @param {unknown} error */
const reason = (error) => (error instanceof Error ? error.message : String(error));

/** @param {string} root @param {string[]} args */
function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

/**
 * Tracked files still present plus untracked files Git does not ignore, relative to `root`,
 * which must be the top level of its repository.
 * @param {string} root
 */
export function listRepositoryFiles(root) {
  if (git(root, ['rev-parse', '--show-prefix']).trim() !== '') {
    throw new Error(`${root} is not the top level of its Git repository.`);
  }
  /** @param {string[]} options */
  const list = (options) => {
    const output = git(root, ['ls-files', '-z', ...options]);
    return output.split('\0').filter(Boolean);
  };
  const deleted = new Set(list(['--deleted']));
  return list(['--cached', '--others', '--exclude-standard']).filter((path) => !deleted.has(path));
}

/** @param {string} root @param {readonly object[]} exceptions */
function policyConfig(root, exceptions) {
  return [
    {
      files: [SOURCES],
      languageOptions: {
        parser: tseslint.parser,
        ecmaVersion: 'latest',
        sourceType: 'module',
        parserOptions: { ecmaFeatures: { jsx: true } },
        globals: { document: 'readonly' },
      },
      // With allowInlineConfig off in verify as well, no comment configures or disables this.
      linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: 'off' },
      plugins: { notices: { rules: { construction: noticeConventionsRule } } },
      rules: { [RULE]: ['error', { repositoryRoot: root, exceptions }] },
    },
  ];
}

/**
 * Scan every applicable production file of the repository at `root` (resolved against `cwd`)
 * with `exceptions`. Throws when the files cannot be enumerated or none applies; reports every
 * other failure as a problem. `scannedFiles` lists only the files read, parsed and policy-scanned,
 * the only ones that can satisfy an exception.
 * @param {{ root?: string; cwd?: string; exceptions?: readonly any[]; listFiles?: (root: string) => string[]; readFile?: (path: string) => string }} [options]
 * @returns {{ root: string; scannedFiles: string[]; problems: NoticeProblem[] }}
 */
export function scanNoticeConventions({
  root = resolve(here, '..', '..'),
  cwd = process.cwd(),
  exceptions = NOTICE_EXCEPTIONS,
  listFiles = listRepositoryFiles,
  readFile = (path) => readFileSync(path, 'utf8'),
} = {}) {
  const repository = resolve(cwd, root);
  // A malformed or duplicate registry stops the check before anything is read.
  findUnscannedNoticeExceptions(exceptions, []);
  /** @type {NoticeProblem[]} */
  const problems = [];
  const applicable = new Set();
  for (const path of listFiles(repository)) {
    const normalized = noticeRepositoryPath(join(repository, path), repository);
    if (!shouldScanNotices(normalized) && !shouldScanNotices(path)) continue;
    if (normalized === path) {
      applicable.add(path);
      continue;
    }
    problems.push({
      kind: 'path',
      file: path,
      message: `is not a normalized repository path (${normalized})`,
    });
  }
  if (applicable.size === 0) {
    throw new Error(`No applicable production file was found under ${repository}.`);
  }
  const linter = new Linter({ cwd: repository });
  const config = policyConfig(repository, exceptions);
  /** @type {string[]} */
  const scannedFiles = [];
  for (const file of [...applicable].sort()) {
    const filename = join(repository, file);
    let source;
    try {
      source = readFile(filename);
    } catch (error) {
      problems.push({ kind: 'read', file, message: `could not be read: ${reason(error)}` });
      continue;
    }
    let messages;
    try {
      messages = linter.verify(source, config, { filename, allowInlineConfig: false });
    } catch (error) {
      problems.push({ kind: 'lint', file, message: `could not be linted: ${reason(error)}` });
      continue;
    }
    let scanned = true;
    for (const { fatal, ruleId, messageId, line, column, message } of messages) {
      const kind = fatal
        ? 'parse'
        : ruleId === RULE && REPORTS.has(messageId)
          ? messageId
          : 'unknown';
      // A file whose policy did not run cleanly cannot satisfy an exception.
      if (kind === 'parse' || kind === 'unknown') scanned = false;
      problems.push({ kind, file, line, column, message });
    }
    if (scanned) scannedFiles.push(file);
  }
  for (const name of findUnscannedNoticeExceptions(exceptions, scannedFiles)) {
    const { file } = exceptions.find((entry) => entry.name === name);
    problems.push({
      kind: 'unscanned',
      file,
      message: `Notice exception ${name} is for a file that was not read, parsed and policy-scanned; review or remove it.`,
    });
  }
  return { root: repository, scannedFiles, problems };
}

/** @param {NoticeProblem} problem */
export function formatNoticeProblem({ kind, file, line, column, message }) {
  return `${file}${line ? `:${line}:${column}` : ''}: [${kind}] ${message}`;
}

/** @param {string[]} args */
function main(args) {
  if (args.length && !(args.length === 2 && args[0] === '--root')) {
    throw new Error(
      'Usage: node tooling/scripts/check-notice-conventions.mjs [--root <repository>]',
    );
  }
  const { scannedFiles, problems } = scanNoticeConventions(args.length ? { root: args[1] } : {});
  if (problems.length > 0) {
    console.error(`Notice convention problems (${problems.length}):`);
    for (const problem of problems) console.error(`  ${formatNoticeProblem(problem)}`);
    console.error(
      'Use Notice or the shared control, or review the exact site in tooling/scripts/notice-conventions-exceptions.mjs.',
    );
    process.exitCode = 1;
  } else {
    const summary = `${scannedFiles.length} files scanned, ${NOTICE_EXCEPTIONS.length} reviewed exceptions`;
    console.error(`Notice conventions: OK (${summary})`);
  }
}

/** Whether this module is the process entry rather than an import. */
function isEntry() {
  try {
    return realpathSync(String(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry()) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Notice convention check failed: ${reason(error)}`);
    process.exitCode = 2;
  }
}
