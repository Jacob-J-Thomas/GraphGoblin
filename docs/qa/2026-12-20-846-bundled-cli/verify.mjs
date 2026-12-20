// Offline QA for #846. The real bundled CLI receives version/help requests only.
// For all turns the installed SDK launches this file through a Node executable override.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';

const model = 'gpt-6.3-astra';
const effort = 'medium';
const refusal = "The 'gpt-6.3-astra' model is not supported when using Codex with a ChatGPT account.";
const answer = { route: 'accept', confidence: 1, reasoning: 'Fixture' };

// The CLI records what the SDK actually sent, including the schema while it exists.
const command = basename(process.argv[1]);
if (command === 'mcp' || command === 'exec') {
  const args = process.argv.slice(2);
  const schemaFile = args.includes('--output-schema') ? args[args.indexOf('--output-schema') + 1] : undefined;
  const schema = schemaFile && JSON.parse(readFileSync(schemaFile, 'utf8'));
  const print = (event) => writeSync(1, JSON.stringify(event) + '\n');
  appendFileSync(process.env.GG846_LOG, JSON.stringify({ command, args, schemaFile, schema }) + '\n');
  if (command === 'mcp') {
    print([{ name: 'fixture', enabled: true }]);
    process.exit(0);
  }
  readFileSync(0);
  print({ type: 'thread.started', thread_id: 'qa846' });
  print({ type: 'turn.started' });
  if (process.env.GG846_CASE === 'refuse') {
    const message = JSON.stringify({
      type: 'error', status: 400, error: { type: 'invalid_request_error', message: refusal },
    });
    print({ type: 'error', message });
    print({ type: 'turn.failed', error: { message } });
    writeSync(2, 'Reading prompt from stdin...\n');
    process.exit(1);
  }
  const text = JSON.stringify(process.env.GG846_CASE === 'invalid' ? { ...answer, route: 'unknown' } : answer);
  print({ type: 'item.completed', item: { id: 'choice', type: 'agent_message', text } });
  print({ type: 'turn.completed', usage: { input_tokens: 1, cached_input_tokens: 0, output_tokens: 1 } });
  process.exit(0);
}

assert.equal(process.env.LIVE, undefined);
assert.equal(process.env.GG_CODEX_BINARY, undefined);
const api = new URL('../../../apps/api/package.json', import.meta.url);
const adapter = import.meta.resolve('@graphgoblin/adapter-codex', api);
const { createCodexAdapters, CODEX_DEFAULT_MODEL } = await import(adapter);
assert.equal(CODEX_DEFAULT_MODEL, 'gpt-6-luna');
const sdk = import.meta.resolve('@openai/codex-sdk', adapter);
const cli = createRequire(sdk).resolve('@openai/codex/bin/codex.js');
const sdkManifest = JSON.parse(readFileSync(new URL('../package.json', sdk), 'utf8'));
assert.equal(sdkManifest.version, '0.179.0');
assert.equal(sdkManifest.dependencies['@openai/codex'], sdkManifest.version);
const shipped = readFileSync(new URL(sdk), 'utf8');
assert.match(shipped, /spawn\(this\.executablePath, commandArgs, \{[^}]*windowsHide:\s*true/);
assert.match(shipped, /mkdtemp\(path\.join\(os\.tmpdir\(\), "gg-schema-"\)\)/);
const work = mkdtempSync(join(tmpdir(), 'gg846-'));
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, COMSPEC: process.env.COMSPEC,
  HOME: work, USERPROFILE: work, CODEX_HOME: work, TEMP: work, TMP: work, TMPDIR: work,
  APPDATA: work, LOCALAPPDATA: work,
};
try {
  const run = (...args) => execFileSync(process.execPath, [cli, ...args], {
    cwd: work, env, windowsHide: true, timeout: 15000, encoding: 'utf8', stdio: 'pipe',
  });
  assert.match(run('--version').trim(), /\b0\.179\.0$/);
  const flags = run('exec', '--help').split(/\s+/).map((flag) => flag.replace(/,$/, ''));
  for (const flag of ['--json', '--model', '--config', '--sandbox', '--cd', '--skip-git-repo-check', '--output-schema'])
    assert.ok(flags.includes(flag), flag);
  assert.match(run('exec', 'resume', '--help'), /--json\b/);
  console.log('PASS bundled CLI 0.179.0, exec and resume flags');
  for (const mode of ['valid', 'invalid', 'refuse']) {
    const file = join(work, mode + '.jsonl');
    const { harness, decider } = createCodexAdapters({
      codexBinary: process.execPath,
      env: { ...env, NODE_OPTIONS: '--import=' + import.meta.url, GG846_CASE: mode, GG846_LOG: file },
    });
    const signal = AbortSignal.timeout(15000);
    if (mode === 'refuse') {
      const session = harness.start({
        workingDirectory: work, model, effort, options: { sandbox: 'read-only', approval: 'never' },
        turn: { prompt: 'Simulate an HTTP 400' },
      }, signal);
      await assert.rejects(session.result, {
        code: 'HARNESS_ARGUMENTS_REJECTED', retriable: false,
        message: 'The provider refused the request (HTTP 400): ' + refusal,
      });
    } else {
      const response = decider.route({
        model, effort, instructions: 'Select accept',
        routes: [{ id: 'accept', label: 'Accept' }, { id: 'reject', label: 'Reject' }], context: {},
      }, signal);
      if (mode === 'valid') assert.deepEqual(await response, answer);
      else await assert.rejects(response, { code: 'DECIDER_INVALID_RESPONSE' });
    }
    const calls = readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.deepEqual(calls.map((item) => item.command), ['mcp', 'exec']);
    assert.ok(calls[0].args.includes('features.plugins=false'));
    const { args, schemaFile, schema } = calls[1];
    const values = (flag) => args.filter((_, i) => args[i - 1] === flag);
    assert.deepEqual(values('--model'), [model]);
    assert.deepEqual(values('--sandbox'), ['read-only']);
    const config = values('--config');
    assert.deepEqual(config.filter((v) => v.startsWith('model_reasoning_effort=')), ['model_reasoning_effort="medium"']);
    assert.ok(config.includes('mcp_servers.fixture.enabled=false'));
    assert.ok(config.includes('approval_policy="never"'));
    assert.ok(config.includes('sandbox_workspace_write.network_access=false'));
    assert.ok(config.includes('web_search="disabled"'));
    assert.ok(!config.some((v) => v.startsWith('features.plugins=')));
    assert.ok(!args.includes('resume'));
    if (mode !== 'refuse') {
      assert.deepEqual(schema.properties.route.enum, ['accept', 'reject']);
      assert.match(basename(dirname(schemaFile)), /^gg-schema-[A-Za-z0-9]{6}$/);
      assert.ok(!existsSync(dirname(schemaFile)));
    }
    console.log('PASS', mode, 'one', model, effort, 'turn');
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
