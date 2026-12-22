# GPT-6.3 Astra on the bundled Codex CLI

These implementation checks supplement [independent QA](README.md) for
[#846](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/846). They ran on Windows x64
with Node 22.23.4 and pnpm 12.8.1 on 2026-12-20. The implementation tree matches
`a6e1a764113e5b7c5baef1e7d4fe0c5f5cc04297`. All provider checks used one existing ChatGPT login
and explicitly requested `gpt-6.3-astra` at `medium`.

## Built API comparison

Both runs used the real [API composition root](../../../apps/api/src/container.ts), an
in-memory database and temporary data and working directories. There was no
`GG_CODEX_BINARY` override. The host installation and gateway settings were left alone.

| SDK and default CLI                                   | Preflight | Result of the same read-only loop                                                                                                                                                       |
| ----------------------------------------------------- | --------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0.160.0 on `5a843c08f991b547b61d15730369d20e4d3509af` | Ready     | HTTP 400. The provider reported the model unsupported for the ChatGPT account. The run failed with `HARNESS_TURN_FAILED` and adapter code `HARNESS_ARGUMENTS_REJECTED`. No usage event. |
| 0.179.0 on the candidate                              | Ready     | Run succeeded. The final assistant message was `OK` and the run recorded one `harness.usage` event.                                                                                     |

To reproduce with an authorized subscription, install the frozen lockfile and build
`@graphgoblin/api`. Start a disposable container with timers off. Set the Codex model
and effort in the process defaults and explicitly on the inference node. Check
`GET /harness/preflight`, then create and publish a manual trigger → inference → exit loop
with a fixed empty working directory, read-only sandbox, approval `never` and a 90-second
timeout. Use the prompt “Reply with exactly the single word OK and nothing else. Do not
use tools.” Start the loop through `POST /loops/{id}/runs` and inspect the final status,
thread and events after the manager goes idle.

## CLI qualification before updating the dependency

With the original SDK, the [live checks](../../../packages/adapter-codex/src/live.test.ts)
were exercised using a temporary test copy selecting Astra and the native executable
from a separate npm installation of stable Codex 0.179.0. Preflight, fresh inference,
same-session recall and the structured decision passed. In two cancellation attempts
inside the desktop agent environment the CLI reported its app runtime provisioning
service unavailable before it could start the sleeping process. That left nothing to
cancel. In a standalone gateway environment without the desktop session's transient
`CODEX_*` variables, the command started, cancellation rejected the turn with
`AbortError` and no matching process survived. The original CLI still returned HTTP 400
in this environment. No environment filtering was added to GraphGoblin.

A disposable CLI configuration listed a standalone MCP server as enabled. The stable CLI
accepted the adapter isolation flags and `features.plugins=false` and listed the same
server as disabled after its individual switch was applied. The baseline adapter tests
covered plugin inheritance and overrides, refusal handling, termination and structured
output (159 passes across eight files). These checks do not certify installed plugin health.

## Live checks with the final pair

With the [pinned SDK](../../../packages/adapter-codex/package.json) and its default native CLI,
all four live cases passed in the standalone environment. To repeat only with provider
authorization, set `LIVE=1` and `GG_LIVE_CODEX_ASTRA=1` for
`pnpm --filter @graphgoblin/adapter-codex exec vitest run src/live.test.ts`.

- Preflight reported 0.179.0, authenticated and ready.
- The first turn returned `OK`. The same session recalled `PUMPKIN` on resume. Both reported usage.
- The Windows workspace-write cancellation fixture observed two matching processes
  before cancellation and zero survivors.
- The structured choice returned the `ready` route with confidence 1 and a reasoning string.

These results establish a working default on one Windows login. They establish neither
the oldest compatible CLI nor other accounts' entitlements. The checks cover the model
and effort requested by GraphGoblin. They cannot independently identify the provider's
internal routing. No Fable turn was part of this change.
