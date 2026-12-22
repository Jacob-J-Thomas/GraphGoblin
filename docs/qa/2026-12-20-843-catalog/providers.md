# Provider checks for #843

These implementation checks supplement the [independent QA](README.md). They ran on Windows on
2026-12-20. The isolated catalog commit was `d45cd9385b8ea164dc0ad2f9764d6c5bb87b2a60`.
The tests used disposable working directories and left the installed gateway configuration alone.

## GPT-6.3 Astra

The built API ran an in-memory manual trigger, a read-only inference node and an exit node.
The inference node explicitly requested `gpt-6.3-astra`, effort `medium`, approval `never`
and a single-word reply of `OK`. The check used the API's own Codex adapter, published the loop,
started a run and checked its status, last assistant message and usage events.

| Build and CLI                      | Result with the same ChatGPT login                          |
| ---------------------------------- | ----------------------------------------------------------- |
| Local prototype, bundled 0.160.0   | Preflight ready. Provider refused this model with HTTP 400. |
| Local prototype, 0.179.0-alpha.5.1 | Run succeeded and returned `OK` with a usage event.         |
| Isolated commit, 0.179.0-alpha.5.1 | Run succeeded and returned `OK` with one usage event.       |

The two successful cases supplied the installed native executable through `GG_CODEX_BINARY`
in the disposable API configuration. The project still pins SDK 0.160.0. These observations
cover the requested model and effort on one login. No inference about other accounts, minimum
CLI versions or provider-effective effort follows from them.

## Claude Fable 5.2

The isolated build's harness preflight reported Claude Code 2.1.352 ready and listed
`claude-fable-5-2` with all five supported efforts. The regular preflight uses an Opus
launch probe, so a separate check initialized Fable itself.

The separate check used the built [Claude adapter](../../../packages/infrastructure/src/claude/)
with its subscription environment, read-only launch policy, `--no-session-persistence`,
`--model claude-fable-5-2` and `--effort high`. It sent the adapter's `claudeInput('', true)`
initialization and whitespace message with `shouldQuery: false`. The adapter's
`ClaudeAccumulator` accepted the stream in probe mode.

The native initialization reported exactly `claude-fable-5-2`. The result recorded zero turns,
zero assistant messages and zero input, output and cache tokens. This verifies initialization
only. Live Fable inference and account quota were not tested.
