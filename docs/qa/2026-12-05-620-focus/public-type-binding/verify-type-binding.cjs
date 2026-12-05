const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repo = path.resolve(process.argv[2]);
const out = path.resolve(process.argv[3]);
const ts = require(path.join(repo, 'apps/web/node_modules/typescript'));
const before = 'f550999c514d6dc3f094b695eafe9412c8bd343a';
const after = 'f60ff7e1f1c15c915140e933dfdb307d0dc3a57b';
const changedPath = 'apps/web/e2e/inspector-availability.spec.ts';
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const git = (...args) => execFileSync('git', args, { cwd: repo });
fs.mkdirSync(out, { recursive: false });

assert.equal(git('diff', '--name-only', before, after).toString().trim(), changedPath);
const sources = {};
const helpers = {};
const sourceHashes = {};
for (const [name, commit] of [['before', before], ['after', after]]) {
  const source = git('show', `${commit}:${changedPath}`).toString('utf8');
  sources[name] = source;
  const ast = ts.createSourceFile(changedPath, source, ts.ScriptTarget.ES2022, true);
  const commands = ast.statements.find((node) =>
    ts.isVariableStatement(node) &&
    node.declarationList.declarations.some((declaration) => declaration.name.getText(ast) === 'RUN_COMMANDS'),
  );
  const helper = ast.statements.find((node) =>
    ts.isFunctionDeclaration(node) && node.name?.text === 'runCommands',
  );
  assert(commands && helper, 'Expected the same bounded helper/constant in each source');
  const extracted = `${commands.getText(ast)}\n\n${helper.getText(ast)}\n`;
  fs.writeFileSync(path.join(out, `helper-${name}.ts`), extracted);
  const emitted = ts.transpileModule(extracted, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    reportDiagnostics: true,
  });
  assert.equal(emitted.diagnostics.length, 0);
  fs.writeFileSync(path.join(out, `helper-${name}.js`), emitted.outputText);
  const sandbox = {};
  vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  vm.runInContext(emitted.outputText + '\nglobalThis.qaRunCommands = runCommands;', sandbox, { timeout: 1000 });
  helpers[name] = sandbox.qaRunCommands;
  sourceHashes[name] = { source: sha(source), extracted: sha(extracted), emitted: sha(emitted.outputText) };
  const remainder = source.slice(0, commands.getStart(ast)) + '\n<RUN_COMMANDS>\n' +
    source.slice(commands.getEnd(), helper.getStart(ast)) + '\n<runCommands>\n' + source.slice(helper.getEnd());
  sourceHashes[name].unmodifiedRemainder = sha(remainder);
}
assert.equal(sourceHashes.before.unmodifiedRemainder, sourceHashes.after.unmodifiedRemainder);
assert.notEqual(sourceHashes.before.emitted, sourceHashes.after.emitted);

const nameValue = (value) => Object.prototype.toString.call(value) === '[object RegExp]'
  ? { kind: 'regexp', source: value.source, flags: value.flags }
  : { kind: typeof value, value };

function fakePage() {
  const calls = [];
  let nextId = 0;
  const locator = (recipe) => {
    const value = {
      id: nextId++, recipe,
      getByRole(role, options) {
        const request = { method: 'getByRole', receiver: value.id, role, name: nameValue(options.name) };
        calls.push(request);
        return locator({ from: recipe, ...request });
      },
      filter(options) {
        const request = { method: 'filter', receiver: value.id, has: options.has.recipe };
        calls.push(request);
        return locator({ from: recipe, ...request });
      },
    };
    return value;
  };
  return {
    calls,
    page: {
      getByRole(role, options) {
        const request = { method: 'getByRole', receiver: 'page', role, name: nameValue(options.name) };
        calls.push(request);
        return locator(request);
      },
      locator(selector) {
        const request = { method: 'locator', receiver: 'page', selector };
        calls.push(request);
        return locator(request);
      },
    },
  };
}

const cases = [];
for (const runId of ['01M3Y7RKG0Z930PRQ5B19NW0B6', '', 'literal.[*]/colon: café']) {
  const results = {};
  for (const name of ['before', 'after']) {
    const fake = fakePage();
    const result = helpers[name](fake.page, runId);
    assert.equal(result.length, 4);
    results[name] = { calls: fake.calls, locators: Array.from(result, ({ id, recipe }) => ({ id, recipe })) };
  }
  assert.deepEqual(results.after, results.before);
  assert.deepEqual(results.after.calls.filter((call) => call.role === 'button').map((call) => call.name), [
    { kind: 'regexp', source: 'Pause', flags: '' },
    { kind: 'regexp', source: 'Resume', flags: '' },
    { kind: 'regexp', source: 'Cancel run', flags: '' },
    { kind: 'string', value: 'Replay...' },
  ]);
  cases.push({ runId, equivalent: true, calls: results.after.calls, returnedLocators: results.after.locators });
}

const productPaths = ['apps/web/src', 'apps/web/vite.config.ts', 'apps/web/vite.goblin.config.ts', 'apps/web/package.json', 'pnpm-lock.yaml'];
const sourceIdentity = productPaths.map((entry) => {
  const oldId = git('rev-parse', `${before}:${entry}`).toString().trim();
  const newId = git('rev-parse', `${after}:${entry}`).toString().trim();
  assert.equal(newId, oldId);
  return { path: entry, beforeObject: oldId, afterObject: newId, equal: true };
});
const candidatePacket = JSON.parse(fs.readFileSync(path.join(__dirname, 'public-candidate/source-linkage.json'), 'utf8'));
const buildAssets = candidatePacket.builtAssets.map((asset) => {
  const current = sha(fs.readFileSync(path.join(repo, asset.path)));
  assert.equal(current, asset.sha256);
  return { path: asset.path, sha256: current, equalToTestedBuild: true };
});
const packetIntegrity = ['public-baseline', 'public-candidate'].map((folder) => {
  const directory = path.join(__dirname, folder);
  const bytes = fs.readFileSync(path.join(directory, 'MANIFEST.json'));
  const manifest = JSON.parse(bytes);
  for (const file of manifest.files) assert.equal(sha(fs.readFileSync(path.join(directory, file.path))), file.sha256);
  return { packet: folder, manifestSha256: sha(bytes), payloadCount: manifest.files.length, allPayloadHashesValid: true };
});
const result = {
  schema: 'graphgoblin-620-test-helper-applicability-v1',
  beforeHead: before, beforeTree: git('rev-parse', `${before}^{tree}`).toString().trim(),
  afterHead: after, afterTree: git('rev-parse', `${after}^{tree}`).toString().trim(),
  changedPath, typescriptVersion: ts.version, sourceHashes,
  helperEmittedJavaScriptIdentical: false,
  helperSelectorConstructionEquivalent: true,
  cases, sourceIdentity, buildAssets, packetIntegrity,
  appliedEvidence: { independentBrowserCases: 6, maintainedBrowserCases: 13, originalRetries: 0, newBrowserExecutions: 0, newFormalScans: 0 },
  limits: [
    'Pure fake-page control verifies selector values, order, scope, method calls and returned locator recipes; it does not execute Playwright or a browser.',
    'The helper JavaScript differs structurally: map was replaced by explicit tuple construction. No emitted-byte-identity claim is made.',
    'Existing browser results remain executions of the beforeHead. This note records bounded applicability to the afterHead, not a new browser pass.',
    'Typecheck and hosted CI on the corrected head remain independent gates owned by the coordinator.',
    '#609 rehearsal, formal review, final audit, merge, deployment and owner acceptance are not established.',
  ],
};
fs.writeFileSync(path.join(out, 'result.json'), JSON.stringify(result, null, 2) + '\n');
console.log(JSON.stringify({ cases: cases.length, selectorEquivalent: true, emittedBytesEqual: false, buildAssetsVerified: buildAssets.length, packetsUnchanged: true }, null, 2));
