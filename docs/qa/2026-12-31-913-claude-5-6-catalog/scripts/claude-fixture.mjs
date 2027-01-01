// Controlled stand-in for the Claude Code CLI (#913 QA). It never contacts a provider.
//
// Invoked through a generated shell wrapper as:
//   node claude-fixture.mjs <state directory> <CLI arguments...>
// The adapter passes only a minimal environment, so the state directory travels as an argument.
// Every invocation appends one line to <state>/calls.jsonl with the launch facts the adapter chose
// (the exact --model and --effort values among them). <state>/behavior.json, when present, makes
// chosen models fail with a quota error ({"quota": [model, ...]}) or report a different model
// than the one requested ({"report": {requested: reported}}). After such a failure the process
// stays alive for "lingerMs" (default 0) before it exits, as a real CLI does while it flushes;
// with 0 it exits at once, which exposes the macOS termination race in termination-race.mjs.
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';

const [state, ...args] = process.argv.slice(2);
const FLAGS =
  '--safe-mode --restricted --setting-sources --strict-mcp-config --tools --allowedTools --permission-mode --permission-prompts --effort --json-schema --output-format --input-format --model --verbose --print --no-session-persistence --resume --mcp-config --settings --append-system-prompt --include-hook-events --max-turns';
const SESSION = '22222222-2222-4222-8222-222222222222';
const log = (entry) => appendFileSync(join(state, 'calls.jsonl'), JSON.stringify(entry) + '\n');
const print = (record) => process.stdout.write(JSON.stringify(record) + '\n');
const option = (flag) => {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
};
const behaviorFile = join(state, 'behavior.json');
const behavior = existsSync(behaviorFile) ? JSON.parse(readFileSync(behaviorFile, 'utf8')) : {};

if (args.includes('--version')) {
  log({ kind: 'version' });
  process.stdout.write('2.1.358 (Claude Code)\n');
} else if (args.includes('--help')) {
  log({ kind: 'help' });
  process.stdout.write(FLAGS + '\n');
} else if (args.includes('auth')) {
  log({ kind: 'auth' });
  print({ loggedIn: true, authMethod: 'claude.ai' });
} else {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const records = input
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  const probe = records[1]?.shouldQuery === false;
  const model = option('--model');
  const effort = option('--effort');
  const schema = option('--json-schema');
  const tools = (option('--tools') ?? '').split(',').filter(Boolean);
  if (schema !== undefined && !tools.includes('StructuredOutput')) tools.push('StructuredOutput');
  const reported = probe ? model : (behavior.report?.[model] ?? model);
  const quota = !probe && (behavior.quota ?? []).includes(model);
  log({
    kind: probe ? 'probe' : 'turn',
    model,
    effort,
    ...(reported !== model ? { reported } : {}),
    ...(quota ? { outcome: 'quota' } : {}),
    tools: option('--tools'),
    permissionMode: option('--permission-mode'),
    noSessionPersistence: args.includes('--no-session-persistence'),
  });
  print({
    type: 'control_response',
    response: {
      subtype: 'success',
      request_id: records[0]?.request_id,
      response: { commands: [] },
    },
  });
  print({
    type: 'system',
    subtype: 'init',
    session_id: SESSION,
    tools,
    permissionMode: option('--permission-mode'),
    model: reported,
    apiKeySource: 'none',
    mcp_servers: [],
    plugins: [],
    skills: [],
  });
  if (probe) {
    print({
      type: 'result',
      subtype: 'success',
      is_error: false,
      session_id: SESSION,
      result: '',
      num_turns: 0,
      duration_api_ms: 0,
      total_cost_usd: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
      modelUsage: {},
    });
  } else if (quota) {
    print({
      type: 'assistant',
      error: 'usage_limit',
      message: { content: [{ type: 'text', text: 'usage limit reached (fixture)' }] },
    });
    process.exitCode = 1;
  } else {
    print({ type: 'assistant', message: { content: [{ type: 'text', text: 'OK' }] } });
    print({
      type: 'result',
      subtype: 'success',
      is_error: false,
      session_id: SESSION,
      result: 'OK',
      usage: { input_tokens: 2, output_tokens: 1 },
      modelUsage: { [reported]: {} },
    });
  }
  if ((quota || reported !== model) && behavior.lingerMs)
    await new Promise((done) => setTimeout(done, behavior.lingerMs));
}
