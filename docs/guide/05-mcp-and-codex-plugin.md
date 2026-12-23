# Use MCP with Codex and Claude Code

## Start the MCP server

Start the [API](01-install-and-first-run.md) first. MCP is a client of that API, so it needs the gateway to remain running. From the built repository root, start stdio transport:

```powershell
$env:GG_API_URL = 'http://127.0.0.1:4747'
node apps/mcp/dist/main.js
```

```bash
GG_API_URL=http://127.0.0.1:4747 node apps/mcp/dist/main.js
```

An MCP client normally launches that command and exchanges protocol messages over stdin/stdout. Diagnostics go to stderr. `GG_API_URL` defaults to `http://127.0.0.1:4747`. In API-key mode, set `GG_API_KEY` in the MCP client's environment to your saved token; it becomes a bearer header on gateway requests. It is optional in local trusted mode. The `--api-url` and `--api-key` flags override the environment, and `--help` lists every flag:

```powershell
node apps/mcp/dist/main.js --api-url http://127.0.0.1:4747
```

To register the server with Codex without the plugin, run this from the repository root:

```bash
codex mcp add graphgoblin --env GG_API_URL=http://127.0.0.1:4747 -- node "$PWD/apps/mcp/dist/main.js"
```

```powershell
codex mcp add graphgoblin --env GG_API_URL=http://127.0.0.1:4747 '--' node "$PWD/apps/mcp/dist/main.js"
```

PowerShell drops a bare `--` when `codex` resolves to the npm `codex.ps1` shim, so quote it as shown.

For Streamable HTTP, start a separate local MCP listener:

```powershell
node apps/mcp/dist/main.js --http --host 127.0.0.1 --port 4748
```

Configure your client to use this endpoint:

```text
http://127.0.0.1:4748/mcp
```

HTTP accepts POST only and is stateless, with a fresh transport per request; GET and DELETE return 405. When bound to loopback it rejects non-loopback Host headers with 403. `GG_MCP_HOST` and `GG_MCP_PORT` supply defaults for the host and port flags. Keep this listener on localhost: `GG_API_KEY` authenticates its outbound API requests, not callers of the MCP HTTP endpoint.

## Choose a tool

| Tool              | Use it to                                                                                                                                                                                                                  |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_loops`      | Find candidate loops by an optional name/description substring and see their publish state.                                                                                                                                |
| `describe_loop`   | Inspect triggers, input schemas, input waits, and exit mappings before a start.                                                                                                                                            |
| `start_run`       | Start a manual trigger and return its run ID immediately.                                                                                                                                                                  |
| `wait_for_run`    | Wait for completion, or return early for input or a pause.                                                                                                                                                                 |
| `get_run`         | Read status, current node, waiting spec, result, and failure.                                                                                                                                                              |
| `get_run_thread`  | Read current messages, variables, outputs, artifacts, and usage.                                                                                                                                                           |
| `list_runs`       | Find recent runs by loop, status, or parent; page with `nextCursor`.                                                                                                                                                       |
| `read_run_events` | Read an event page after a sequence cursor and continue with `nextAfter`.                                                                                                                                                  |
| `cancel_run`      | Request cancellation and then check that the run stops.                                                                                                                                                                    |
| `pause_run`       | Hold execution at a node boundary.                                                                                                                                                                                         |
| `resume_run`      | Continue a paused run (back to `waiting` if it was paused in a wait) or retry a failed run.                                                                                                                                |
| `replay_run`      | Start a new run, a fork, from a node the original run reached. Pass `observedSeq` from a reviewed `get_run.recovery` read; `retryUncertainScript: true` needs explicit permission. Follow the new run with `wait_for_run`. |
| `provide_input`   | Supply the observed `waiting.waitId` and schema-valid input to an input wait.                                                                                                                                              |
| `send_signal`     | Send the observed `waiting.waitId` and a named signal with an optional payload; inspect `woke`.                                                                                                                            |

`describe_loop` and `start_run` take `loopId` as a loop ID or a loop's full name. The tool first looks it up as an exact ID of one of your loops. A successful ID lookup wins. If no loop has that ID, the tool falls back to the name. Any other ID lookup error, such as a missing scope, is returned as it is. The fallback compares the whole name with each of your loops' names after both are trimmed, each whitespace run is collapsed to one space, and both are lowercased. The comparison applies no Unicode normalization or locale-dependent case folding: `straße` finds `Straße` but not `STRASSE`, and a precomposed `é` does not match an `e` followed by a combining accent. Part of a name does not match and returns `LOOP_NOT_FOUND`. Results show each loop's name with its stored spelling. If more than one loop matches, which the API's name rule normally prevents, the tool returns `AMBIGUOUS_LOOP_NAME` with their IDs; pass an ID instead.

The `list_loops` `query` is a separate discovery filter: it is trimmed and matched as a case-insensitive substring of names and descriptions, without collapsing whitespace inside it. It can therefore miss a full name that differs only in spacing, which `describe_loop` still resolves.

`start_run` accepts `input`, optional `triggerNodeId`, and `allowDraft` for a loop with no published version; a draft run keeps a snapshot of the draft as it was at start. `allowDraft` cannot select a newer draft of a published loop. Its result includes `definition`, the pinned label (for example `Review draft v2`), and the full `pinned` object.

`list_runs` returns `{ items, nextCursor }`. Pass a non-null `nextCursor` as `cursor` with the same filters, even when `items` is empty; stop when `nextCursor` is null.

`wait_for_run` accepts an integer from 1 to 600 seconds and defaults to 60. A timeout returns `finished` false and a suggested next action; call it again with the same run ID. It includes the last observed status and cursor when a snapshot arrived; otherwise status, waiting details and cursor are omitted. For an input wait, read the prompt and schema, call `provide_input`, then wait again. For a paused run, read `get_run.recovery` and resume when authorised using its `observedSeq`. Explain unavailable actions; uncertain script retries need explicit permission before `retryUncertainScript: true`. Replay also requires a reviewed observation and explains the effectful nodes that may run again for its new run. A fully finalized result has `finished` true and the run snapshot. Terminal execution with pending delivery remains unfinished at the deadline. Inspect `deliveries` separately: a final failed delivery also finalizes the run without changing its execution outcome.

Resources expose the log and thread through these templates:

```text
graphgoblin://runs/{id}/events
graphgoblin://runs/{id}/thread
```

The event resource stops at 10,000 events and supplies `truncated` and `nextAfter`; use event pages for longer logs. Tool errors include an API code and HTTP status, or `NETWORK_ERROR` when the gateway cannot be reached.

### Enable the draft tools

The four draft tools are off by default. Start the server with `--draft-tools` to add them to the default tools. The flag works on stdio only: the server refuses to start when `--draft-tools` is combined with `--http`.

```powershell
$env:GG_API_URL = 'http://127.0.0.1:4747'
node apps/mcp/dist/main.js --draft-tools
```

Each tool needs the scope shown when the gateway requires API keys:

- `create_loop_draft` (`loops:write`) creates a new loop with an unpublished draft from `definition` and returns its ID and validation issues.
- `get_loop_draft` (`loops:read`) reads the draft or published base and its `draftToken`.
- `validate_loop_definition` (`loops:read`) checks a proposed `definition` for an existing loop without saving and returns `issues` and `publishable`.
- `save_loop_draft` (`loops:write`) saves `definition` with `draftToken`.

`get_loop_draft`, `validate_loop_definition` and `save_loop_draft` take the exact loop ID returned by `list_loops` or `create_loop_draft` as `loopId`; they do not accept a loop name. None of the four tools publishes a loop.

`get_loop_draft` returns the `draftToken`. Give `save_loop_draft` the token of the base you edited; a successful save returns the token for the next save. Every MCP save needs a token. `DRAFT_CONFLICT` means the base changed: read the latest copy with `get_loop_draft`, reconcile the changes, then save again with the new token.

## Install the built Codex plugin

After the repository build, install from its generated local marketplace. Run from the repository root in PowerShell:

```powershell
$marketplacePath = (Resolve-Path 'apps/plugin-codex/dist/marketplace').Path
codex plugin marketplace add "$marketplacePath"
codex plugin add graphgoblin@graphgoblin-local
codex mcp list
```

The marketplace and MCP entry are:

```text
apps/plugin-codex/dist/marketplace/
apps/mcp/dist/main.js
```

The build embeds the absolute MCP entry path because Codex copies plugins into its cache. Keep the checkout at that location. If you move it or change plugin contents, reassemble from the built code and reinstall the cached plugin:

```powershell
pnpm.cmd --filter @graphgoblin/plugin-codex assemble
codex plugin add graphgoblin@graphgoblin-local
```

The build packages only the plugin manifest, its `.mcp.json` and each skill folder's `SKILL.md`. Any other file, folder or link under `apps/plugin-codex/plugin/graphgoblin` stops the build and is listed; move it out of the plugin folder. Adding or removing a skill changes the generated file list, so the builder refuses to replace the previous `dist/marketplace` and names the changed files. Inspect that directory and move it aside, or pass an unused `--out` path, then assemble and reinstall. Do the same when a refusal names unexpected, modified or missing entries in the output.

If a rebuild fails part-way, its message says whether the previous output remains in the sibling `.marketplace.graphgoblin-build` directory and whether the new output was already published. Keep what you need from that directory, then move it aside before building again.

Rebuilding an existing output requires Windows PowerShell with `Add-Type` on Windows, `/usr/bin/xattr` on macOS, or `/usr/bin/python3` 3.8 or later on Linux. If the builder cannot verify the destination or detects an alternate data stream or extended attribute, keep that directory and assemble to an unused `--out` path. See the [plugin build instructions](../../apps/plugin-codex/README.md).

Set `GG_API_URL` and, when required, `GG_API_KEY` before starting Codex. The plugin passes those variables to MCP. Its MCP tool timeout is 660 seconds to accommodate the longest wait call.

Codex turns inside a loop inherit your enabled configured plugins, including this plugin's tools ([ADR-0067](../decisions/ADR-0067-codex-inherits-configured-plugins.md)). An inference node excludes all plugins from its sessions, including same-session output-schema repair, by adding `"features":{"plugins":false}` to its existing **Config overrides**. Separate LLM decision and coerce/output-transform repair calls have no node override and run in a fresh temporary directory; they inherit user/global configuration, not the caller's override or trusted-project layer. Exclude plugins from those calls in effective user/global Codex configuration, which also affects ordinary sessions. Node override keys cannot contain `@`, so they cannot target an individual plugin ID. An explicit inference feature enable can override a user feature disable; individually disabled plugins remain disabled.

**Gateway authority.** The inherited GraphGoblin plugin can reach `http://127.0.0.1:4747` by default. When that gateway does not require API keys, a keyless request has local-owner authority. Its tools can read and control runs, subject to the CLI's tool policy and the gateway's authentication/scopes. This makes effects on other runs and recursive run starts possible. A read-only command sandbox is not service authorization and does not guarantee side-effect-free decisions or repairs. This is a source-reachable possibility: the native inheritance fixture called only a harmless read-only-annotated echo tool, and did not test GraphGoblin mutations, recursion or the owner's gateway.

To restrict that authority, disable `graphgoblin@graphgoblin-local` in effective user/global Codex plugin configuration, or deliberately require gateway API keys and supply suitably scoped plugin credentials through `GG_API_KEY` ([API key setup and scopes](06-settings-and-secrets.md#create-api-keys)). Requiring keys does not reduce the authority of a valid inherited wildcard key. These are configuration choices; this change does not configure them for you.

Independently configured `codex mcp add` servers remain off by default ([ADR-0063](../decisions/ADR-0063-loop-turns-without-personal-extensions.md)); an inference node that needs the standalone `graphgoblin` server adds `{"mcp_servers": {"graphgoblin": {"enabled": true}}}` to its existing overrides.

To remove the plugin and its marketplace:

```powershell
codex plugin remove graphgoblin@graphgoblin-local
codex plugin marketplace remove graphgoblin-local
```

## Invoke a skill

| Skill                                                                                 | Use it when                                                                                                     |
| ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| [run-loop](../../apps/plugin-codex/plugin/graphgoblin/skills/run-loop/SKILL.md)       | Start a named loop, build input from its schema, answer requested input, wait, and report its result.           |
| [design-loop](../../apps/plugin-codex/plugin/graphgoblin/skills/design-loop/SKILL.md) | Draft or change a definition, validate through REST, and save a draft. It publishes only when explicitly asked. |
| [inspect-run](../../apps/plugin-codex/plugin/graphgoblin/skills/inspect-run/SKILL.md) | Explain a run from its snapshot, events, and thread. It changes the run only when asked.                        |

Use this prompt after importing and publishing the [example loop](02-build-a-loop.md#import-a-complete-first-loop):

```text
Use $run-loop to run first-summary with topic "event-sourced workflows".
Describe the loop first, start it, and keep calling wait_for_run until it finishes.
If it asks for input, show me the prompt. Report the returned summary and run ID.
```

The run and inspection skills use MCP. The plugin in `apps/plugin-claude` enables the [draft tools](#enable-the-draft-tools). The plugin in `apps/plugin-codex` does not, so its design skill edits through REST. See [API, streaming, and MCP](../07-api-and-streaming.md) for design context.

## Load the Claude Code plugin

Build GraphGoblin with the supported Node 22 runtime and start the gateway. From the built checkout, validate and load the Claude artifact:

```powershell
$pluginPath = (Resolve-Path 'apps/plugin-claude/dist/plugin/graphgoblin').Path
claude plugin validate --strict $pluginPath
claude --plugin-dir $pluginPath
```

The plugin inherits `GG_API_URL` and, when needed, `GG_API_KEY`. In an authenticated configuration, authoring needs `loops:write`, starting a known loop needs `loops:read` and `runs:write`, and inspection by run ID needs `runs:read`.

- Use `/graphgoblin:design-loop` to create or update an unpublished draft and see validation issues.
- Use `/graphgoblin:run-loop` to start a loop. Explicitly request draft execution when the loop has no published version. For a published loop with a newer draft, explain that the draft cannot be selected and do not substitute a published run unless the user confirms it.
- Use `/graphgoblin:inspect-run` with the run ID to read the outcome and events.

Rebuilding the Claude artifact follows the same output rules. Its build stops if `apps/plugin-claude/plugin` or the shared skills folder contains a file, folder or link it does not package, or if the shared run-loop skill loses text that the Claude adaptation replaces.

Claude uses the existing stdio MCP server for all three commands, including its opt-in draft tools. See [local installation and refresh](../../apps/plugin-claude/README.md) for a persistent copy, alternate Node selection, and troubleshooting.

Continue with [Settings and secrets](06-settings-and-secrets.md).
