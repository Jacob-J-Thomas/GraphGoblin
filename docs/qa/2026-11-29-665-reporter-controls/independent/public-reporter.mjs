import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
export default class IndependentQaReporter {
  constructor() { this.events = []; this.tests = []; }
  onBegin(config, suite) { this.configuration = { rootDir: config.rootDir, workers: config.workers, retries: config.projects.map((project) => project.retries), projects: config.projects.map((project) => project.name), totalTests: suite.allTests().length }; }
  onStdErr(chunk, test) { this.events.push({ kind: 'stderr', title: test?.title ?? null, text: chunk.toString() }); }
  onStdOut(chunk, test) { this.events.push({ kind: 'stdout', title: test?.title ?? null, text: chunk.toString() }); }
  onTestEnd(test, result) {
    this.tests.push({ title: test.title, file: test.location.file, line: test.location.line, status: result.status, expectedStatus: test.expectedStatus, retry: result.retry, errors: result.errors.map((error) => ({ message: error.message, stack: error.stack, value: error.value })), attachments: result.attachments.map((attachment) => ({ name: attachment.name, contentType: attachment.contentType, path: attachment.path ?? null, bodyUtf8: attachment.body?.toString('utf8') ?? null, bodyBytes: attachment.body?.length ?? null })) });
    console.log('[qa665] ' + result.status + ': ' + test.title);
  }
  onError(error) { this.events.push({ kind: 'runner-error', error }); }
  onEnd(result) {
    const receipt = { role: 'independent behavior QA', boundary: 'public Playwright reporter events', label: process.env.QA665_RUN_LABEL, sourceCommit: 'ac2fc3cd573d92673cca551fcac2bdd781aae8d2', status: result.status, configuration: this.configuration, tests: this.tests, events: this.events };
    const path = process.env.QA665_REPORT_FILE;
    if (!path) throw new Error('QA665_REPORT_FILE is required');
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(receipt, null, 2) + '\n');
    console.log('[qa665] receipt: ' + path);
  }
}
