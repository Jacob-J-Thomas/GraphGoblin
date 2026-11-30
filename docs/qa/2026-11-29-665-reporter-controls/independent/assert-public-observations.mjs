import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const root = process.argv[2];
const read = (name) => JSON.parse(readFileSync(join(root, name), 'utf8').replace(/^\uFEFF/, ''));
const candidate = read('candidate-public-report.json');
const cap = read('cap-removed-public-report.json');
const catcher = read('reporter-catch-removed-public-report.json');
const cleanup = read('cleanup-process-observation.json');
assert.equal(candidate.status, 'passed'); assert.equal(candidate.tests.length, 5);
assert.ok(candidate.tests.every((test) => test.status === 'passed' && test.retry === 0 && test.errors.length === 0));
const realTeardown = candidate.tests.find((test) => test.title.includes('cleanup fails after teardown'));
const attachment = realTeardown.attachments.find((item) => item.name === 'guarded-update cleanup error');
assert.equal(attachment.contentType, 'text/plain'); assert.ok(attachment.bodyBytes > 0 && attachment.bodyBytes <= 2000);
const heading = 'guarded-update cleanup error (secondary; the body error remains the test error):\n';
const stderr = candidate.events.find((event) => event.kind === 'stderr' && event.title === realTeardown.title && event.text.startsWith(heading)).text;
const payload = stderr.slice(heading.length).replace(/\r?\n$/, '');
assert.equal(payload, attachment.bodyUtf8); assert.ok(payload.length <= 2000);
const newControl = candidate.tests.find((test) => test.title.includes('reporter failures stay secondary'));
assert.equal(newControl.status, 'passed');
const cleanAnsi = (text) => text.replace(/\x1b\[[0-9;]*m/g, '');
assert.equal(cap.status, 'failed'); assert.equal(cap.tests.length, 1); assert.equal(cap.tests[0].status, 'failed');
const capFailure = cleanAnsi(cap.tests[0].errors[0].message);
assert.ok(capFailure.includes('toBeLessThanOrEqual') && capFailure.includes('2000') && capFailure.includes('7315'));
assert.equal(catcher.status, 'failed'); assert.equal(catcher.tests.length, 1); assert.equal(catcher.tests[0].status, 'failed');
const catchFailure = cleanAnsi(catcher.tests[0].errors[0].message);
assert.ok(catchFailure.includes('Object.is equality') && catchFailure.includes('guarded-update-error-precedence body') && catchFailure.includes('guarded-update reporter unavailable'));
assert.equal(cleanup.count, 0);
const summary = {
  role: 'independent behavior QA', sourceCommit: 'ac2fc3cd573d92673cca551fcac2bdd781aae8d2', outcome: 'passed',
  candidate: { passed: 5, failed: 0, retries: 0, naturalSecondaryAttachmentBytes: attachment.bodyBytes, naturalSecondaryStderrPayloadCharacters: payload.length, naturalAttachmentEqualsStderrPayload: true, addedControlPassedWithIdentityStackAndBothCapAssertions: true },
  sensitivity: [ { mutation: 'cap-removed', expectedOutcome: 'failed', actualOutcome: cap.status, publicAssertion: capFailure }, { mutation: 'reporter-catch-removed', expectedOutcome: 'failed', actualOutcome: catcher.status, publicAssertion: catchFailure } ],
  cleanup: { matchingE2ENodeProcesses: cleanup.count },
  limits: 'The added control captures its reporter boundary internally; identity/stack and 2000-character attempted attachment/stderr assertions are established by the frozen test passing. The external reporter directly observes test outcomes and the natural teardown diagnostic, not the internally intercepted attempted attachment.'
};
writeFileSync(join(root, 'observations.json'), JSON.stringify(summary, null, 2) + '\n');
console.log(JSON.stringify(summary));
