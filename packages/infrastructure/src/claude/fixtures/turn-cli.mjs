import process from 'node:process';
import { log } from 'node:console';
const [scenario, ...args] = process.argv.slice(2);
const print = (value) => process.stdout.write(JSON.stringify(value) + '\n');
if (args.includes('--version')) log('2.1.359');
else if (args.includes('--help'))
  log(
    '--safe-mode --restricted --setting-sources --strict-mcp-config --tools --allowedTools --permission-mode --permission-prompts --effort --json-schema --output-format --input-format --model --verbose --print --no-session-persistence --resume --mcp-config --settings --append-system-prompt --include-hook-events',
  );
else if (args.includes('auth')) print({ authMethod: 'claude.ai' });
else {
  // This controlled executable never contacts a provider.
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const messages = input
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
  const probe = messages[1]?.shouldQuery === false;
  if (probe || !['missing', 'auth', 'arguments'].includes(scenario))
    print({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: messages[0]?.request_id,
        response: { commands: [] },
      },
    });
  if (probe) {
    const id = '11111111-1111-4111-8111-111111111111';
    print({
      type: 'system',
      subtype: 'init',
      session_id: id,
      tools: args[args.indexOf('--tools') + 1].split(','),
      permissionMode: 'dontAsk',
      model: args[args.indexOf('--model') + 1],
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
      result: '',
      num_turns: 0,
      duration_api_ms: 0,
      total_cost_usd: 0,
      usage: { input_tokens: 0, output_tokens: 0 },
      modelUsage: {},
    });
    process.exit(0);
  }
  if (scenario === 'missing') {
    const diagnostic =
      'No conversation found with session ID: 11111111-1111-4111-8111-111111111111';
    print({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      num_turns: 0,
      duration_api_ms: 0,
      session_id: '11111111-1111-4111-8111-111111111111',
      errors: [diagnostic],
    });
    process.stderr.write(diagnostic);
  } else if (scenario === 'auth') process.stderr.write('Authentication required');
  else if (scenario === 'arguments') process.stderr.write('error: unknown option --synthetic');
  else {
    print({
      type: 'system',
      subtype: 'init',
      session_id: '11111111-1111-4111-8111-111111111111',
      tools: ['Read', 'Glob', 'Grep'],
      permissionMode: 'dontAsk',
      model: 'claude-opus-5-5',
      apiKeySource: 'none',
      mcp_servers: [],
      plugins: [],
      skills: [],
    });
    if (scenario === 'assistant')
      print({ type: 'assistant', message: { content: [{ type: 'text', text: 'working' }] } });
    // An ordinary completed turn whose result is the directory the process actually started in.
    if (scenario === 'success') {
      print({
        type: 'result',
        subtype: 'success',
        is_error: false,
        session_id: '11111111-1111-4111-8111-111111111111',
        result: process.cwd(),
        usage: { input_tokens: 1, output_tokens: 1 },
        modelUsage: { 'claude-opus-5-5': {} },
      });
    }
    // A provider failure reported in the stream, then a non-zero exit with only a banner on stderr.
    if (scenario === 'provider-failure') {
      print({
        type: 'assistant',
        error: 'rate_limit',
        message: { content: [{ type: 'text', text: 'API Error: 429 PRIVATE_PROVIDER_BODY' }] },
      });
      process.stderr.write('PRIVATE_STDERR_BANNER\n');
    }
  }
  process.exitCode = scenario === 'success' ? 0 : 1;
}
