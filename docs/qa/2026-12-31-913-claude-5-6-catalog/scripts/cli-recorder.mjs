// Transparent pass-through in front of the installed Claude CLI for the #913 live turns.
//
//   node cli-recorder.mjs <real claude binary> <facts.jsonl> <CLI arguments...>
//
// stdin, stdout and the exit code pass through unchanged; stderr is inherited. For a prompt turn
// (--print without --no-session-persistence) it appends one line of public-safe facts the CLI
// itself reported: the init record's model, permission mode and API key source, the model named
// on assistant messages, and the result's subtype, turn count and modelUsage keys. It keeps no
// session id, prompt, answer text, path or account detail.
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import process from 'node:process';

const [real, factsFile, ...args] = process.argv.slice(2);
const option = (flag) => {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
};
const turn = args.includes('--print') && !args.includes('--no-session-persistence');
const facts = {
  requested: { model: option('--model'), effort: option('--effort') },
  assistantModels: [],
};
const child = spawn(real, args, { stdio: ['pipe', 'pipe', 'inherit'] });
process.stdin.pipe(child.stdin);
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => child.kill(signal));
let pending = '';
child.stdout.on('data', (chunk) => {
  process.stdout.write(chunk);
  if (!turn) return;
  pending += chunk.toString('utf8');
  const lines = pending.split('\n');
  pending = lines.pop();
  for (const line of lines) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record.type === 'system' && record.subtype === 'init')
      facts.init = {
        model: record.model,
        permissionMode: record.permissionMode,
        apiKeySource: record.apiKeySource,
      };
    if (record.type === 'assistant' && typeof record.message?.model === 'string')
      if (!facts.assistantModels.includes(record.message.model))
        facts.assistantModels.push(record.message.model);
    if (record.type === 'result')
      facts.result = {
        subtype: record.subtype,
        isError: record.is_error,
        numTurns: record.num_turns,
        modelUsage: Object.keys(record.modelUsage ?? {}),
      };
  }
});
child.on('close', (code, signal) => {
  if (turn) appendFileSync(factsFile, JSON.stringify({ ...facts, exitCode: code, signal }) + '\n');
  process.exitCode = code ?? 1;
});
