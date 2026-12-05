import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

// Independent source-to-matrix completeness control. Public GET only; no provider operation.
const url = 'https://code.claude.com/docs/en/skills.md';
const response = await fetch(url, { signal: AbortSignal.timeout(20000) });
if (!response.ok) throw new Error(`Public primary-source GET failed: ${response.status}`);
const body = await response.text();
const matrix = JSON.parse(readFileSync('docs/research/2026-12-04-harness-controls/capability-matrix.v1.json', 'utf8'));
const row = matrix.rows.find((entry) => entry.id === 'claude-skills');
const sourceDocumentsSelector = body.includes('skillOverrides') && body.includes('"off"');
const matrixMentionsSelector = JSON.stringify(row).includes('skillOverrides');
const result = {
  id: 'Q-SOURCE-CLAUDE-SKILLS',
  checkedAt: new Date().toISOString(),
  source: url,
  sourceSha256: createHash('sha256').update(body).digest('hex'),
  sourceDocumentsSelector,
  matrixMentionsSelector,
  result: sourceDocumentsSelector && matrixMentionsSelector ? 'PASS' : 'FAIL',
  interpretation: 'Documented personal/project skill selector must be represented separately from installed-binary and runtime qualification. Plugin skills have different policy.',
};
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.result === 'PASS' ? 0 : 1;
