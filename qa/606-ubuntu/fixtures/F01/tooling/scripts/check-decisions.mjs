#!/usr/bin/env node
/**
 * Check the completeness of the decision index at docs/decisions/README.md.
 * The checker owns only the documented three-column ADR table; source-status truthfulness remains
 * a documentation review because statuses have recorded qualifications rather than a closed enum.
 * Exit codes: 0 complete, 1 index problem, 2 the check could not run.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const ADR_FILE = /^ADR-.*\.md$/;
const ADR_ID = /^ADR-(\d{4})-/;
const INDEX_HEADER = /^\s*\|\s*ADR\s*\|\s*Title\s*\|\s*(?:Recorded status|Status)\s*\|\s*$/i;
const TABLE_DIVIDER = /^\s*\|\s*:?-{3,}:?\s*\|\s*:?-{3,}:?\s*\|\s*:?-{3,}:?\s*\|\s*$/;
const INDEX_ROW = /^\s*\|\s*\[(?:ADR-)?(\d{4})\]\(([^)]+)\)\s*\|\s*(.*?)\s*\|\s*(.*?)\s*\|\s*$/;

/** Remove fenced code and HTML comments without interpreting the rest of Markdown. @param {string} markdown */
function visibleMarkdownLines(markdown) {
  let fence;
  let inComment = false;
  return markdown.split(/\r?\n/).map((line, index) => {
    const fenceStart = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
      if (close && close[1][0] === fence.character && close[1].length >= fence.length)
        fence = undefined;
      return { line: '', number: index + 1 };
    }
    if (fenceStart) {
      fence = { character: fenceStart[1][0], length: fenceStart[1].length };
      return { line: '', number: index + 1 };
    }

    let visible = '';
    let cursor = 0;
    while (cursor < line.length) {
      if (inComment) {
        const end = line.indexOf('-->', cursor);
        if (end === -1) return { line: visible, number: index + 1 };
        cursor = end + 3;
        inComment = false;
      } else {
        const start = line.indexOf('<!--', cursor);
        if (start === -1) {
          visible += line.slice(cursor);
          break;
        }
        visible += line.slice(cursor, start);
        cursor = start + 4;
        inComment = true;
      }
    }
    return { line: visible, number: index + 1 };
  });
}

/** @param {string} repositoryRoot */
export function checkDecisionsIndex(repositoryRoot) {
  const root = resolve(repositoryRoot);
  const decisionsDirectory = join(root, 'docs', 'decisions');
  const indexPath = join(decisionsDirectory, 'README.md');
  const entries = readdirSync(decisionsDirectory, { withFileTypes: true });
  const adrFiles = entries
    .filter((entry) => entry.isFile() && ADR_FILE.test(entry.name))
    .map((entry) => entry.name)
    .sort();
  if (adrFiles.length === 0) throw new Error(`No ADR files found in ${decisionsDirectory}`);

  const markdown = readFileSync(indexPath, 'utf8');
  const lines = visibleMarkdownLines(markdown);
  const headerIndex = lines.findIndex(({ line }) => INDEX_HEADER.test(line));
  if (headerIndex === -1 || !TABLE_DIVIDER.test(lines[headerIndex + 1]?.line ?? ''))
    throw new Error(`${indexPath} has no ADR / Title / Status index table`);

  const actual = new Set(adrFiles);
  const indexed = new Set();
  const problems = [];
  let rowCount = 0;
  for (let index = headerIndex + 2; index < lines.length; index++) {
    const { line, number } = lines[index];
    if (!line.trim()) break;
    if (!line.trimStart().startsWith('|')) break;
    const row = INDEX_ROW.exec(line);
    if (!row) {
      problems.push(`line ${number}: malformed ADR index row`);
      continue;
    }
    rowCount++;
    const [, displayedId, destination, title, status] = row;
    const target = basename(destination);
    if (target !== destination || !ADR_FILE.test(target)) {
      problems.push(`line ${number}: invalid ADR destination ${destination}`);
      continue;
    }
    const targetId = ADR_ID.exec(target)?.[1];
    if (targetId && displayedId !== targetId)
      problems.push(`line ${number}: ADR ${displayedId} links to ${target}`);
    if (!title.trim()) problems.push(`line ${number}: ADR ${displayedId} has no title`);
    if (!status.trim()) problems.push(`line ${number}: ADR ${displayedId} has no recorded status`);
    if (!actual.has(target)) problems.push(`line ${number}: linked ADR does not exist: ${target}`);
    else indexed.add(target);
  }
  if (rowCount === 0) problems.push(`${indexPath} has no ADR index rows`);

  const missing = adrFiles.filter((file) => !indexed.has(file));
  for (const file of missing) problems.push(`not indexed: ${file}`);
  return { adrCount: adrFiles.length, indexedCount: indexed.size, problems };
}

/** @param {string[]} args */
function main(args) {
  let root = REPOSITORY_ROOT;
  if (args.length) {
    if (args.length !== 2 || args[0] !== '--root') {
      console.error('Usage: node tooling/scripts/check-decisions.mjs [--root <repository>]');
      process.exitCode = 2;
      return;
    }
    root = resolve(args[1]);
  }

  try {
    const result = checkDecisionsIndex(root);
    if (result.problems.length) {
      console.error(`Decision index problems (${result.problems.length}):`);
      for (const problem of result.problems) console.error(`  ${problem}`);
      process.exitCode = 1;
    } else {
      console.log(`Decision index: OK (${result.indexedCount} ADRs indexed)`);
    }
  } catch (error) {
    console.error(`Decision index check failed: ${/** @type {Error} */ (error).message}`);
    process.exitCode = 2;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main(process.argv.slice(2));
