import assert from 'node:assert/strict';
import { inspect } from 'node:util';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
const checkout = process.argv[2];
const source = (name) => import(pathToFileURL(join(checkout, 'apps/api/src', name)).href);
const { cleanupStep, vettedCode, StartupCleanupError, withStartupCleanup } = await source('startup-cleanup.ts');
const { shellFailureOutput, startupFailureCause } = await source('serve.ts');
const { StoreOwnershipRefusedError } = await source('data-dir-lock.ts');
const error = (message, code) => Object.assign(new Error(message), { code });
const cases = [];
const check = (name, body) => { body(); cases.push({ name, result: 'PASS' }); };
check('bounded vetted codes and invalid-code controls', () => {
  for (const code of ['EPERM', 'SQLITE_BUSY', 'E' + 'X'.repeat(63)]) assert.equal(vettedCode(error('private', code)), code);
  for (const code of ['eperm', 'EPERM\nprivate', 'E' + 'X'.repeat(64), 7, undefined]) assert.equal(vettedCode(error('private', code)), 'UNKNOWN');
  assert.equal(vettedCode({ code: 'EPERM' }), 'UNKNOWN');
});
check('ordinary cleanup detail without probes stays exact', () => {
  const primary = error('synthetic primary', 'ENOSPC');
  const tagged = new StartupCleanupError(primary, [cleanupStep('main-record-close', error('hidden close', 'EIO'))], []);
  assert.equal(tagged.detail, 'cleanup also failed: main-record-close (EIO)');
});
let tagged;
const primary = error('synthetic primary', 'ENOSPC');
primary.stack = 'Error: synthetic primary';
const close = error('/hidden/close text', 'EIO');
const release = error('/hidden/release text', 'EPERM');
const probes = [
  { operation: 'recovery-directory-lookup', code: vettedCode(error('/hidden/lookup', 'EACCES')) },
  { operation: 'successor-inspection', code: vettedCode(error('/hidden/inspection', 'EINVAL')) },
  { operation: 'successor-liveness', code: vettedCode(error('/hidden/liveness', 'EPERM')) },
  { operation: 'successor-identity', code: vettedCode(error('/hidden/identity', 'invalid\ncode')) },
];
check('combined probe detail retains closed-label/code ordering', () => {
  tagged = new StartupCleanupError(primary, [cleanupStep('main-record-close', close), cleanupStep('recovery-release', release, probes)], [{ resource: 'lock-record', path: '/fixture/record.tmp' }]);
  assert.equal(tagged.detail, 'cleanup also failed: main-record-close (EIO), recovery-release (EPERM; probes: recovery-directory-lookup (EACCES), successor-inspection (EINVAL), successor-liveness (EPERM), successor-identity (UNKNOWN)); ownership retained: lock record /fixture/record.tmp');
});
check('combined shell output redacts every secondary message and keeps primary category', () => {
  const output = shellFailureOutput(tagged);
  assert.equal(output, inspect(primary) + '\n' + tagged.detail);
  assert.equal(output.includes('/hidden/'), false);
  assert.equal(startupFailureCause('store', tagged), 'store-unavailable');
});
check('flattened cleanup keeps object identity and causal order', () => {
  const outer = error('/hidden/outer', 'EACCES');
  const flattened = withStartupCleanup(tagged, [cleanupStep('directory-lease-release', outer)], []);
  assert.equal(flattened.primary, primary);
  assert.equal(flattened.cause, primary);
  assert.deepEqual(flattened.errors, [primary, close, release, outer]);
  assert.deepEqual(flattened.cleanup.map(({ operation }) => operation), ['main-record-close', 'recovery-release', 'directory-lease-release']);
  assert.equal(withStartupCleanup(primary, [], []), primary);
});
check('ordinary refusal and display-control boundaries remain intact', () => {
  const held = new StoreOwnershipRefusedError('another GraphGoblin process holds /fixture/a\nb');
  assert.equal(shellFailureOutput(held), 'another GraphGoblin process holds /fixture/a\\u000ab');
  assert.equal(startupFailureCause('store', held), 'store-held');
  const aggregate = new AggregateError([release], 'ordinary aggregate');
  assert.equal(shellFailureOutput(aggregate), aggregate);
  const controls = new StartupCleanupError(primary, [], [{ resource: 'lock-record', path: '/fixture/a\r\n\u2028\u2029record.tmp' }]);
  const detail = shellFailureOutput(controls).split('\n').at(-1);
  assert.equal(/[\p{Cc}\p{Zl}\p{Zp}]/u.test(detail), false);
  assert.match(detail, /\\u000d\\u000a\\u2028\\u2029/);
});
console.log(JSON.stringify({ count: cases.length, passed: cases.length, cases }, null, 2));