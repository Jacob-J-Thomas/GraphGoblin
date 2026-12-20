# Bundled Codex CLI QA for [#846](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/846)

**PASS** on Windows x64, 2026-12-20. Independent QA by `bundled_qa` on implementation commit `a6e1a764113e5b7c5baef1e7d4fe0c5f5cc04297` against `5a843c08f991b547b61d15730369d20e4d3509af`. The installed SDK and native CLI both reported 0.179.0. All 256 selected tests and [the independent verifier](verify.mjs) passed.

I ran the bundled CLI for version and help only. The turn tests used controlled processes or fixtures. I made no provider requests and did not inspect a login. The [implementer's provider checks](providers.md) cover the default API run with a ChatGPT login. These offline checks cannot establish account eligibility, provider routing, effective effort or installed plugin health.

## Results

- **Bundle and override passed.** With `GG_CODEX_BINARY` unset, the [CLI tests](../../../packages/adapter-codex/src/cli.test.ts) resolved the [pinned SDK](../../../packages/adapter-codex/package.json) and its matching CLI. The [verifier](verify.mjs) confirmed the required `exec` and `exec resume` flags. A controlled 0.160.0 CLI passed readiness. Missing binaries, 0.100.0 and missing flags produced the expected failures. The licence gate accepted all 226 packages it checked.
- **Selection and resume passed.** The [API catalog tests](../../../apps/api/src/catalog.test.ts) forwarded `gpt-6.3-astra` at `medium` to both inference and decision ports and refused `none` with HTTP 400. Luna remained the default. [Real SDK arguments](../../../packages/adapter-codex/src/effort.test.ts) carried exactly `gpt-6.3-astra` and `medium` on fresh and resumed turns. The latter used `resume -- argv-thread`. The [harness](../../../packages/adapter-codex/src/harness.test.ts) rejected a different session ID.
- **Decision and refusal passed.** The [verifier](verify.mjs) drove the built adapter and SDK against a controlled CLI. Each case produced one listing and one read-only Astra `medium` turn. The decider accepted a declared route and rejected an unknown one. A simulated HTTP 400 retained its model-specific explanation and failed with non-retriable `HARNESS_ARGUMENTS_REJECTED`, without a second turn. The [API refusal tests](../../../apps/api/src/provider-refusal.test.ts) separately confirmed that a simulated Luna refusal persisted after the CLI exited, recorded one turn and blocked Resume with HTTP 409.
- **Plugin policy passed.** [Isolation tests](../../../packages/adapter-codex/src/isolation.test.ts) disabled plugins during discovery, left normal plugin settings inherited on fresh, resumed and structured calls, and honored explicit overrides. The adapter disabled listed standalone servers and submitted no turn on listing failure. [Preflight](../../../apps/api/src/preflight.test.ts) showed the plugin scope warning only for ready Codex without starting a turn.
- **Windows launch and cancellation passed.** The verifier found both changes from the [pnpm patch](../../../patches/@openai__codex-sdk@0.179.0.patch) in the installed SDK. With an explicit 0.160.0 fixture executable, the [built gateway](../../../apps/api/src/shutdown-console.test.ts) kept the CLI alive on one console Ctrl+C and completed the released turn. A second Ctrl+C forced a held turn to stop. A child holding output open led to `HARNESS_TERMINATION_UNCONFIRMED`.
- **Schema files passed.** [SDK subprocess tests](../../../packages/adapter-codex/src/sdk-schema.test.ts) read the exact schema on short and 226-character temporary roots. The longer case used a 255-character file path. Success, error and abort removed the owned `gg-schema-` directory, preserved unrelated files and left no fixture process running.

## Reproduce

Use the candidate with this packet present, frozen dependencies installed and the API and its dependencies built. Run from the repository root with Node 22.23.4 and pnpm 12.8.1. The console tests use Windows PowerShell and its .NET compiler.

```powershell
$env:PATH = "$env:USERPROFILE\.claude\codex-runs\GraphGoblin\runtime\node-v22.23.4-win-x64;$env:PATH"
node --version
pnpm.cmd --version
if ((Test-Path Env:LIVE) -or (Test-Path Env:GG_CODEX_BINARY)) { throw "Unset LIVE and GG_CODEX_BINARY before running offline QA" }
pnpm.cmd --filter @graphgoblin/adapter-codex exec vitest run src/cli.test.ts src/harness.test.ts src/sdk-schema.test.ts src/isolation.test.ts src/effort.test.ts src/decider.test.ts src/structured.test.ts src/refusal.test.ts --maxWorkers=2 -t "^(?!.*probes the actual installed SDK CLI)"
pnpm.cmd --filter @graphgoblin/api exec vitest run src/catalog.test.ts src/provider-refusal.test.ts src/shutdown-console.test.ts --maxWorkers=2
pnpm.cmd --filter @graphgoblin/api exec vitest run src/preflight.test.ts -t "plugin"
node --experimental-import-meta-resolve docs/qa/2026-12-20-846-bundled-cli/verify.mjs
pnpm.cmd --filter @graphgoblin/adapter-codex exec vitest run src/live.test.ts
pnpm.cmd check:licenses
```

The adapter command passed 203 cases and excluded one installed-login probe. The gateway command passed 45 cases. The plugin filter passed eight and excluded 40 unrelated cases. With `LIVE` unset, the separate [live suite](../../../packages/adapter-codex/src/live.test.ts) collected and skipped all four cases.
