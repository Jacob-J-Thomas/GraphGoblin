import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
const root = process.argv[2];
const checkout = 'G:\\ggq\\gg-665-qa\\GraphGoblin';
const sourcePath = join(checkout, 'apps/web/e2e/pwa.spec.ts');
const raw = readFileSync(sourcePath);
const source = raw.toString('utf8');
mkdirSync(join(root, 'mutants'), { recursive: true });
writeFileSync(join(root, 'candidate-pwa.spec.ts.txt'), raw);
const capText = '.slice(\n      0,\n      cleanupDiagnosticLimit,\n    )';
if (source.split(capText).length !== 2) throw new Error('Expected exactly one test-helper output cap');
const uncapped = source.replace(capText, '');
const start = source.indexOf('async function reportCleanupError(');
const end = source.indexOf("\ntest('another tab", start);
if (start < 0 || end < 0) throw new Error('Could not bind test-only reporter helper');
const helper = source.slice(start, end);
const tryStart = helper.indexOf('  try {\n');
const catchStart = helper.indexOf('  } catch {\n');
if (tryStart < 0 || catchStart < 0) throw new Error('Expected one test-only reporter catch');
const noCatchHelper = helper.slice(0, tryStart) + helper.slice(tryStart + '  try {\n'.length, catchStart).split('\n').map((line) => line.startsWith('  ') ? line.slice(2) : line).join('\n') + '}\n';
const uncaught = source.slice(0, start) + noCatchHelper + source.slice(end);
const mutations = [
  { id: 'cap-removed', title: 'Remove only reportCleanupError output slicing', text: uncapped },
  { id: 'reporter-catch-removed', title: 'Remove only reportCleanupError reporter-failure containment', text: uncaught },
];
const manifest = { sourceCheckout: checkout, candidateCommit: 'ac2fc3cd573d92673cca551fcac2bdd781aae8d2', sourcePath, sourceSha256: createHash('sha256').update(raw).digest('hex'), classification: 'expected-failing test-only sensitivity controls; no product mutation', mutations: [] };
for (const mutation of mutations) {
  const bytes = Buffer.from(mutation.text);
  const retainedPath = join(root, 'mutants', mutation.id + '.spec.ts');
  const executionPath = join(checkout, 'apps/web/e2e', 'qa665-' + mutation.id + '.spec.ts');
  writeFileSync(retainedPath, bytes);
  writeFileSync(executionPath, bytes);
  manifest.mutations.push({ id: mutation.id, description: mutation.title, retainedPath, executionPath, sha256: createHash('sha256').update(bytes).digest('hex') });
}
writeFileSync(join(root, 'mutation-binding.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({ prepared: manifest.mutations.map((mutation) => mutation.id), sourceSha256: manifest.sourceSha256 }));
