// A controlled fake Codex CLI (no provider) driven by an explicit spec, after the fixture of the
// PR #426 audit scan 3: GG_FAKE_CODEX_SPEC is JSON `{events, stderr, exit}`. The CLI prints each
// event as a JSON line on stdout, writes `stderr` as given and exits with `exit` (default 1), so
// the real SDK meets any ordering of stream events and any stderr payload. The test sets the SDK's
// executable to this Node binary and preloads this module (NODE_OPTIONS=--import).
import { readFileSync, writeSync } from 'node:fs';
import { basename } from 'node:path';
import process from 'node:process';

// The listings before each turn (ADR-0096): no servers and no plugins configured, and the
// features a CLI 0.160.0 lists that matter to them.
if (basename(process.argv[1] ?? '') === 'features' && process.argv.includes('list')) {
  writeSync(1, 'plugins  stable  true\napps  stable  true\nmulti_agent  stable  true\n');
  process.exit(0);
}
if (basename(process.argv[1] ?? '') === 'mcp' && process.argv.includes('list')) {
  writeSync(1, '[]\n');
  process.exit(0);
}
if (basename(process.argv[1] ?? '') === 'plugin' && process.argv.includes('list')) {
  writeSync(1, '{"installed":[],"available":[]}\n');
  process.exit(0);
}

if (basename(process.argv[1] ?? '') === 'exec' && process.argv.includes('--experimental-json')) {
  try {
    readFileSync(0);
  } catch {
    // The prompt is not needed; a closed or empty stdin is fine.
  }
  const spec = JSON.parse(process.env.GG_FAKE_CODEX_SPEC ?? '{}');
  for (const event of spec.events ?? []) writeSync(1, JSON.stringify(event) + '\n');
  if (spec.stderr) writeSync(2, spec.stderr);
  process.exit(spec.exit ?? 1);
}
