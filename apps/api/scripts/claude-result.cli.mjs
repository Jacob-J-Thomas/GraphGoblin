import process from 'node:process';
import { setTimeout } from 'node:timers/promises';
const [mode, ...args] = process.argv.slice(2);
const print = (value) => process.stdout.write(JSON.stringify(value) + '\n');
// The value after a flag, as the real CLI would read it; undefined when the flag is absent.
const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
// The fake is owned by the disposable API. Its IPC channel closes even on a hard API kill.
process.on('disconnect', () => process.exit(0));
if (args.includes('--version')) process.stdout.write('2.1.358\n');
else if (args.includes('--help'))
  process.stdout.write(
    '--safe-mode --restricted --setting-sources --strict-mcp-config --mcp-config --settings --append-system-prompt --include-hook-events --tools --allowedTools --permission-mode --permission-prompts --effort --json-schema --output-format --input-format --model --verbose --print --no-session-persistence --resume\n',
  );
else if (args.includes('auth')) print({ authMethod: 'claude.ai' });
else {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const records = input
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const prompt = records[1].message.content;
  const probe = records[1].shouldQuery === false;
  print({
    type: 'control_response',
    response: { subtype: 'success', request_id: records[0].request_id, response: { commands: [] } },
  });
  const id = '11111111-1111-4111-8111-111111111111';
  print({
    type: 'system',
    subtype: 'init',
    session_id: id,
    tools: flag('--tools').split(','),
    // The real CLI reports the mode it was launched with (dontAsk, or bypassPermissions for inherit).
    permissionMode: flag('--permission-mode') ?? 'default',
    model: 'claude-opus-5-5',
    apiKeySource: 'none',
    mcp_servers: [],
    plugins: [],
    skills: [],
  });
  print({
    type: 'result',
    subtype: 'success',
    is_error: false,
    session_id: id,
    result: probe ? '' : 'Completed: ' + prompt,
    ...(probe ? { num_turns: 0, duration_api_ms: 0, total_cost_usd: 0 } : {}),
    usage: { input_tokens: probe ? 0 : 2, output_tokens: probe ? 0 : 3 },
    modelUsage: probe ? {} : { 'claude-opus-5-5': {} },
  });
  if (!probe && mode === 'hold') await setTimeout(600000);
}
process.exit(0);
