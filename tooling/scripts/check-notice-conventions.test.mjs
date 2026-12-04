import { afterEach, test } from 'vitest';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatNoticeProblem, scanNoticeConventions } from './check-notice-conventions.mjs';
import { NOTICE_EXCEPTIONS } from './notice-conventions-exceptions.mjs';
import { findUnscannedNoticeExceptions } from './notice-conventions-rule.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, 'check-notice-conventions.mjs');
const FIELD = 'apps/web/src/Field.tsx';
const PLAIN = 'apps/web/src/Plain.tsx';
const field = (text = 'Enter a name.') =>
  `export function FieldError() {\n  return <p id="name-error" role="alert">${text}</p>;\n}\n`;
const plain = 'export function Plain() {\n  return <p>Plain text</p>;\n}\n';
const button = (owner) => `export const ${owner} = () => <button type="button">Go</button>;\n`;
/** Temporary repositories, removed after each test. */
const directories = [];

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A Git repository holding `files`, `staged` of them in the index and the rest untracked. */
function repository(files, staged = Object.keys(files)) {
  const root = mkdtempSync(join(tmpdir(), 'gg-notices-'));
  directories.push(root);
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  git('init', '-q');
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  if (staged.length > 0) git('add', '--', ...staged);
  return root;
}

const scan = (root, exceptions = [], options = {}) =>
  scanNoticeConventions({ root, exceptions, ...options });
const kinds = ({ problems }) => problems.map(({ kind, file }) => `${kind} ${file}`).sort();

/** Test-only: a production exception still needs a reviewer to confirm its purpose in source. */
function reviewed(root, file = FIELD) {
  const [problem] = scan(root).problems.filter((item) => item.file === file);
  assert.equal(problem.kind, 'construction');
  return {
    name: 'reviewed-name-error',
    file,
    owner: /Owner: ([^;]+);/.exec(problem.message)[1],
    identity: /identity: (v1:[a-f0-9]{64})/.exec(problem.message)[1],
    category: 'field-validation',
    purpose: 'Keeps the required name error linked to its invalid field.',
  };
}

test('a reviewed exact site passes, and an unreviewed construction fails with its owner and identity', () => {
  const root = repository({ [FIELD]: field(), [PLAIN]: plain });
  const [construction] = scan(root).problems;
  assert.equal(construction.kind, 'construction');
  assert.equal(construction.line, 2);
  assert.match(construction.message, /Owner: FieldError; identity: v1:[a-f0-9]{64}/);
  const entry = reviewed(root);
  const result = scan(root, [entry]);
  assert.equal(result.root, resolve(root));
  assert.deepEqual(result.scannedFiles, [FIELD, PLAIN]);
  assert.deepEqual(result.problems, []);
  writeFileSync(join(root, 'apps/web/src/Copy.tsx'), button('Copy'));
  const added = scan(root, [entry]);
  assert.deepEqual(kinds(added), ['construction apps/web/src/Copy.tsx']);
  assert.match(added.problems[0].message, /exact button construction\. Owner: Copy;/);
});

test('a changed construction, or a duplicate of its identity, leaves its exception unmatched', () => {
  const root = repository({ [FIELD]: field(), [PLAIN]: plain });
  const entry = reviewed(root);
  writeFileSync(join(root, FIELD), field('Enter a loop name.'));
  const changed = scan(root, [entry]);
  assert.deepEqual(kinds(changed), [`construction ${FIELD}`, `exception ${FIELD}`]);
  const stale = changed.problems.find(({ kind }) => kind === 'exception');
  assert.match(stale.message, /reviewed-name-error is stale or bound to the wrong owner/);
  const twice = [
    'export function FieldError() {',
    '  return (',
    '    <>',
    '      <p id="name-error" role="alert">Enter a name.</p>',
    '      <p id="name-error" role="alert">Enter a name.</p>',
    '    </>',
    '  );',
    '}',
    '',
  ].join('\n');
  writeFileSync(join(root, FIELD), twice);
  const duplicate = scan(root, [entry]);
  assert.deepEqual(kinds(duplicate), [
    `construction ${FIELD}`,
    `construction ${FIELD}`,
    `exception ${FIELD}`,
  ]);
  const ambiguous = duplicate.problems.find(({ kind }) => kind === 'exception');
  assert.match(ambiguous.message, /ambiguous/);
});

test('the reviewed queued-chat microphone binding stays exact when its availability changes', () => {
  const file = 'apps/web/src/chat/ChatSurface.tsx';
  const source = readFileSync(resolve(here, '../..', file), 'utf8');
  const exceptions = NOTICE_EXCEPTIONS.filter((entry) => entry.file === file);
  const entry = exceptions.find(({ name }) => name === 'chat-microphone-button');
  assert.equal(
    entry?.identity,
    'v1:ecd9d6afb0ab6c3d0f2635befc8c568dba407960ef73a1b295efe15a77d04848',
  );
  const root = repository({ [file]: source });
  assert.deepEqual(scan(root, exceptions).problems, []);
  // Restore the former busy condition only in this disposable fixture. Any future construction
  // change still requires exact-site review; refreshing this binding does not relax the guard.
  const before =
    'unresolved ||\n                    (dictating ? Boolean(dictationBlocked) : serverOnlyVoice)';
  const changed = source.replace(before, `Boolean(activeTurn) || ${before}`);
  assert.notEqual(changed, source);
  writeFileSync(join(root, file), changed);
  const problems = scan(root, exceptions).problems;
  assert.deepEqual(kinds({ problems }), [`construction ${file}`, `exception ${file}`]);
  assert.match(
    problems.find(({ kind }) => kind === 'exception').message,
    /chat-microphone-button is stale/,
  );
});

test('an exception whose file was ignored, deleted or not parsed is reported unscanned', () => {
  const IGNORED = 'apps/web/src/Ignored.tsx';
  const root = repository(
    { '.gitignore': `${IGNORED}\n`, [FIELD]: field(), [PLAIN]: plain, [IGNORED]: field() },
    [FIELD, PLAIN],
  );
  const entry = reviewed(root);
  const ignored = { ...entry, name: 'ignored-name-error', file: IGNORED };
  const both = scan(root, [entry, ignored]);
  assert.deepEqual(kinds(both), [`unscanned ${IGNORED}`]);
  assert.match(both.problems[0].message, /ignored-name-error is for a file that was not read/);
  rmSync(join(root, FIELD));
  assert.deepEqual(kinds(scan(root, [entry])), [`unscanned ${FIELD}`]);
  writeFileSync(join(root, FIELD), 'export function FieldError() {\n  return <p role=; }\n');
  const unparsed = scan(root, [entry]);
  assert.deepEqual(kinds(unparsed), [`parse ${FIELD}`, `unscanned ${FIELD}`]);
  assert.deepEqual(unparsed.scannedFiles, [PLAIN]);
});

test('a file that cannot be read fails the scan and cannot satisfy its exception', () => {
  const root = repository({ [FIELD]: field(), [PLAIN]: plain });
  const entry = reviewed(root);
  const readFile = (path) => {
    if (path.endsWith('Field.tsx')) throw new Error('EACCES: permission denied');
    return readFileSync(path, 'utf8');
  };
  const result = scan(root, [entry], { readFile });
  assert.deepEqual(kinds(result), [`read ${FIELD}`, `unscanned ${FIELD}`]);
  assert.match(result.problems[0].message, /could not be read: EACCES: permission denied/);
  assert.deepEqual(result.scannedFiles, [PLAIN]);
});

test('enumeration failures stop the check instead of passing a misplaced, empty or failed list', () => {
  const root = repository({ [FIELD]: field(), [PLAIN]: plain });
  assert.throws(() => scan(join(root, 'apps', 'web')), /not the top level/);
  const failing = () => {
    throw new Error('git ls-files failed');
  };
  assert.throws(() => scan(root, [], { listFiles: failing }), /git ls-files failed/);
  const unrelated = () => ['README.md', 'apps/web/src/Page.test.tsx', 'apps/web/e2e/Page.tsx'];
  assert.throws(() => scan(root, [], { listFiles: unrelated }), /No applicable production file/);
  const unnormalized = scan(root, [], { listFiles: () => ['apps/web/src/./Field.tsx', PLAIN] });
  assert.deepEqual(kinds(unnormalized), ['path apps/web/src/./Field.tsx']);
  assert.match(
    unnormalized.problems[0].message,
    /not a normalized repository path \(apps\/web\/src\/Field\.tsx\)/,
  );
});

test('inline configuration comments cannot disable or reconfigure the notice policy', () => {
  const source = [
    '/* eslint-disable */',
    '/* eslint notices/construction: "off" */',
    'export function Copy() {',
    '  // eslint-disable-next-line notices/construction',
    '  return <button type="button">Copy</button>; // eslint-disable-line',
    '}',
    '',
  ].join('\n');
  const root = repository({ 'apps/web/src/Copy.tsx': source });
  const result = scan(root);
  assert.deepEqual(kinds(result), ['construction apps/web/src/Copy.tsx']);
  assert.equal(result.problems[0].line, 5);
  assert.deepEqual(result.scannedFiles, ['apps/web/src/Copy.tsx']);
});

test('untracked production files are scanned; ignored, test and shared-library files are not', () => {
  const saving = 'export function Saving() {\n  return <p role="status">Saving</p>;\n}\n';
  const root = repository(
    {
      '.gitignore': 'apps/web/src/Ignored.tsx\n',
      [PLAIN]: plain,
      'apps/web/src/New.tsx': saving,
      'apps/web/src/Ignored.tsx': button('Ignored'),
      'apps/web/src/New.test.tsx': button('Tested'),
      'apps/web/src/__fixtures__/Fixture.tsx': button('Fixture'),
      'apps/web/src/components/ui/Shared.tsx': button('Shared'),
      'apps/web/e2e/Spec.tsx': button('Spec'),
      'packages/domain/src/Other.tsx': button('Other'),
    },
    [PLAIN],
  );
  const result = scan(root);
  assert.deepEqual(kinds(result), ['construction apps/web/src/New.tsx']);
  assert.deepEqual(result.scannedFiles, ['apps/web/src/New.tsx', PLAIN]);
});

test('repository paths are normalized against the actual root from a nested working directory', () => {
  const root = repository({ [FIELD]: field(), [PLAIN]: plain });
  const nested = join(root, 'apps', 'web');
  const result = scanNoticeConventions({ root: join('..', '..'), cwd: nested, exceptions: [] });
  assert.equal(result.root, resolve(root));
  assert.deepEqual(kinds(result), [`construction ${FIELD}`]);
  assert.deepEqual(result.scannedFiles, [FIELD, PLAIN]);
  const exceptions = [reviewed(root)];
  assert.deepEqual(scanNoticeConventions({ root: '../..', cwd: nested, exceptions }).problems, []);
});

test('the command passes the live production tree with the reviewed registry from a nested directory', () => {
  const run = spawnSync(process.execPath, [script, '--root', join('..', '..')], {
    cwd: here,
    encoding: 'utf8',
  });
  assert.equal(run.status, 0, run.stderr);
  const summary = /OK \((\d+) files scanned, (\d+) reviewed exceptions\)/.exec(run.stderr);
  assert.ok(summary, run.stderr);
  assert.ok(Number(summary[1]) > 0);
  assert.equal(Number(summary[2]), NOTICE_EXCEPTIONS.length);
});

test('the command lists each problem and fails, and refuses unknown arguments', () => {
  const root = repository({ [FIELD]: field(), [PLAIN]: plain });
  const failed = spawnSync(process.execPath, [script, '--root', root], { encoding: 'utf8' });
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /Notice convention problems \(\d+\):/);
  assert.match(failed.stderr, /apps\/web\/src\/Field\.tsx:2:\d+: \[construction\] Use Notice/);
  const missing = NOTICE_EXCEPTIONS.filter(({ file }) => file !== FIELD && file !== PLAIN);
  assert.ok(missing.length > 0);
  const reported = Array.from(
    failed.stderr.matchAll(/\[unscanned\] Notice exception (\S+) is for a file/g),
    ([, name]) => name,
  );
  assert.deepEqual(reported.sort(), missing.map(({ name }) => name).sort());
  const usage = spawnSync(process.execPath, [script, '--unknown'], { encoding: 'utf8' });
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /Usage: node tooling\/scripts\/check-notice-conventions\.mjs/);
});

test('the reviewed registry is well formed, and repository lint runs the gate', () => {
  const files = NOTICE_EXCEPTIONS.map(({ file }) => file);
  assert.deepEqual(findUnscannedNoticeExceptions(NOTICE_EXCEPTIONS, files), []);
  const { scripts } = JSON.parse(readFileSync(join(here, '..', '..', 'package.json'), 'utf8'));
  assert.equal(scripts.lint, 'turbo run lint && pnpm check:notices');
  assert.equal(scripts['check:notices'], 'node tooling/scripts/check-notice-conventions.mjs');
  const unscanned = { kind: 'unscanned', file: FIELD, message: 'Review it.' };
  assert.equal(formatNoticeProblem(unscanned), `${FIELD}: [unscanned] Review it.`);
});
