import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
const root = process.argv[2];
const report = JSON.parse(await readFile(join(root, 'wmi-candidate/result.json'), 'utf8'));
assert.equal(report.results.length, 6);
for (const result of report.results) {
  assert(result.recordUnchanged, `${result.mode}: status changed bytes`);
  const exits = result.mode.endsWith('exit');
  assert.equal(result.state.state, exits ? 'free' : 'held', result.mode);
  assert.equal(result.acquired, exits, result.mode);
  assert.equal(result.holderAfter, exits ? 'ESRCH' : 'alive', result.mode);
  if (!exits) assert(result.recordUnchangedAfterRefusal, result.mode);
  if (result.mode.endsWith('timeout')) assert.match(result.state.detail, /could not be verified.*timed out/, result.mode);
  if (exits) assert.deepEqual(result.reclaimed, { file: result.mode !== 'guard-exit', guard: result.mode === 'guard-exit' });
}
const result = { verdict: 'PASS', cases: report.results.map(({ mode }) => mode), scope: 'Controlled real-child/CIM schedule; not a frequency estimate or native libsql conclusion.' };
await writeFile(join(root, 'native-control-verdict.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify(result));
