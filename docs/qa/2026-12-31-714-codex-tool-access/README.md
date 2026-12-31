# Codex tool access: native config and fixture evidence (#714)

Implementer evidence for [#714](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/714), the Codex
part of tool access under [ADR-0096](../../decisions/ADR-0096-proposed-harness-capability-policy.md).
Candidate commit `2ceebec7590a22a714dad2a2659c08a498fff120` (adapter source clean), based on the
contract commit `ffe531dc5`. Independent review, QA, CI and a live smoke on a real model remain
separate gates.

The Codex account is usage-limited until 2027-01-05, so this packet uses no real model turn. It
proves the adapter's configuration on the installed CLI with non-turn commands, and proves
availability and tool calls inside the actual CLI worker with a loopback model. What only a real
model turn can show is listed under [Deferred until Codex quota returns](#deferred-until-codex-quota-returns).

## Venue and method

The owner's Mac mini (Apple silicon, Darwin 25.6.0), Node 22.22.2, and the Codex CLI the adapter
runs by default: `codex-cli 0.179.0`, the `@openai/codex` package pinned with
`@openai/codex-sdk` 0.179.0. The [script](scripts/native-tool-access.mjs) imports the built
adapter (`packages/adapter-codex/dist`, rebuilt from the clean candidate before the run) and
records the candidate commit and whether the adapter source was dirty.

Part 1 builds a disposable `CODEX_HOME`, working directory and local marketplace under a fresh
`gg-714-*` temporary directory, and removes it afterwards. The marketplace is named
`graphgoblin-local` and holds two harmless fixture plugins: `graphgoblin` (the real plugin's
identity: name `graphgoblin`, MCP server `graphgoblin`, skill `run-loop`) and `fixture` (MCP
server `gg714_plugin`). The fixture home also configures a standalone server `gg714-standalone`
and a trusted project. Every MCP server is the same stdio echo program with one read-only tool
that returns a constant marker. The declared gateway server `gg714-declared` receives a synthetic
env value; it records only the env variable names it sees and whether the value arrived intact.
The model provider is a loopback Responses server in the script. The fixture home holds no
credentials, so a request routed anywhere else could not authenticate.

1. **Generated arguments.** The adapter's exact `--config` arguments for four shapes, captured
   through the real SDK on the package's argument-recording fake CLI (`src/fixtures/argv-cli.mjs`),
   whose listings report the fixture machine.
2. **Installed CLI acceptance.** Those arguments, without the SDK's thread options, passed to the
   installed CLI's own non-turn commands in the fixture home: `mcp list --json`, `mcp get --json`,
   `plugin list --json`, `features list` and `debug prompt-input`.
3. **Controlled turns.** Nine turns through the built `CodexHarness` and `CodexStructured`. The
   loopback model's first reply is a code-mode `exec` call that lists every `echo_*` tool the
   worker can reach (`ALL_TOOLS`) and calls each; its second reply ends the turn.

Part 2 (`--owner`) runs, against the owner's effective configuration (`~/.codex`), the same
read-only listings the adapter runs before dispatch, in a fresh empty directory, plus
`codex features list`. It records counts, booleans, codes and timings only. It starts no turn,
server or plugin, and never prints listing JSON, which can carry env values.

Evidence: [native-tool-access.json](evidence/native-tool-access.json) (part 1) and
[owner-readonly.json](evidence/owner-readonly.json) (part 2). Home paths appear as `~` and
fixture paths as `<fixture>`; the declared env value never appears.

## Generated configuration

The SDK serializes the adapter's configuration as these `--config` arguments, followed in every
case by the thread options `model_reasoning_effort`, `sandbox_workspace_write.network_access`,
`web_search` and `approval_policy` (and `--model`, `--sandbox`, `--cd`). The fixture machine has
`graphgoblin@graphgoblin-local` installed and enabled.

| Shape                                     | `--config` arguments before the thread options                                                                                                                                                                                         |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `inherit`, no servers                     | `plugins.graphgoblin@graphgoblin-local.enabled=false`                                                                                                                                                                                  |
| `inherit`, declared server, instructions  | `mcp_servers.gg714-declared.command="…"`, `.args=[…]`, `.env.GG714_TOKEN="…"`, `.startup_timeout_sec=20`, `.tool_timeout_sec=60`, `.enabled=true`, `developer_instructions="…"`, `plugins.graphgoblin@graphgoblin-local.enabled=false` |
| `isolated`, no servers                    | `mcp_servers.gg714-standalone.enabled=false`, `features.plugins=false`, `features.apps=false`, `features.memories=false`, `features.hooks=false`, `features.multi_agent=false`, `features.goals=false`, `notify=[]`                    |
| `isolated`, declared server, instructions | the `isolated` switches, the six `mcp_servers.gg714-declared.*` keys and `developer_instructions="…"`; no plugin switch, because plugins are off                                                                                       |

Without a GraphGoblin plugin, the `inherit` shapes carry no `plugins.*` key: an `inherit` turn
with no declared server and no instructions sends only the thread options.

## Installed CLI acceptance

| Check                             | Observed                                                                                                                                                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No overrides (baseline)           | Both plugins enabled; servers `gg714-standalone`, `gg714_plugin`, `graphgoblin`.                                                                                                                                             |
| `inherit` arguments               | `graphgoblin@graphgoblin-local` disabled, `fixture@graphgoblin-local` still enabled; the `graphgoblin` server no longer listed; features unchanged from the home's defaults (memories off there, everything else listed on). |
| `inherit` with a declared server  | `mcp get` reports the server enabled, command and arguments identical, env names `[GG714_TOKEN]` with the value intact, timeouts 20 and 60 s.                                                                                |
| `inherit` prompt rendering        | `debug prompt-input` carries the instructions in a developer message and no `graphgoblin:run-loop` skill; it started the declared, fixture and standalone servers, not `graphgoblin`.                                        |
| `isolated` arguments              | No plugin installed as far as the CLI is concerned; `gg714-standalone` disabled; plugins, apps, memories, hooks, multi_agent and goals all `false`.                                                                          |
| `isolated` with a declared server | Declared server enabled with identical values; standalone disabled; prompt rendering started only the declared server.                                                                                                       |
| Control: quoted plugin key        | `plugins."graphgoblin@graphgoblin-local".enabled=false` is accepted without an error and ignored: the plugin stays enabled. The adapter therefore emits the key unquoted.                                                    |

## Controlled turns

All nine cases passed, two model requests per completed turn, all to the loopback model
(`gpt-6-luna`, effort `low`), and every fixture MCP process ended after its turn.

| Case                                         | Tools the worker reached and called  | Listings before dispatch  | Other observations                                                                                                               |
| -------------------------------------------- | ------------------------------------ | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `inherit`, nothing declared                  | fixture plugin, standalone           | `plugin list`             | No GraphGoblin skill or `mcp__graphgoblin` namespace in the request; the `graphgoblin` server never started.                     |
| `inherit`, declared server and instructions  | declared, fixture plugin, standalone | `mcp list`, `plugin list` | Instructions in a developer message; `mcp__gg714_declared` namespace present; the declared server received its env value intact. |
| The same, resumed on the native thread       | declared, fixture plugin, standalone | `mcp list`, `plugin list` | Same configuration on resume, instructions included.                                                                             |
| `isolated`, declared server and instructions | declared only                        | `mcp list`                | No plugin, standalone or GraphGoblin tool.                                                                                       |
| `isolated`, nothing declared                 | none                                 | `mcp list`                | No fixture server started.                                                                                                       |
| Structured call, caller passes no access     | fixture plugin, standalone           | `plugin list`             | `inherit` with GraphGoblin plugin off; value `{"ok":true}`.                                                                      |
| Structured call, `isolated` with declared    | declared only                        | `mcp list`                | Value `{"ok":true}`.                                                                                                             |
| Declared id equals the standalone server     | refused                              | `mcp list`, `plugin list` | `HARNESS_INVALID_CONFIGURATION`, definitely not submitted, no model request.                                                     |
| Declared id equals the plugin's server       | refused                              | `mcp list`, `plugin list` | Same refusal for `graphgoblin`, a plugin-owned name.                                                                             |

The declared server saw only `GG714_TOKEN`, `HOME`, `LANG`, `PATH`, `TMPDIR` and
`__CF_USER_TEXT_ENCODING`: Codex starts a stdio server with its own small default environment
plus the declared `env`, not the whole gateway environment.

## The owner's configuration (read-only)

On `~/.codex` with the same CLI, no GraphGoblin plugin is installed: the plugin listing reports 19
installed plugins, all enabled, none named `graphgoblin`. An `inherit` turn there would therefore
carry no plugin switch and, without declared servers or instructions, no `--config` key beyond
the thread options. The pre-dispatch plugin listing took 0.4 to 0.6 s. The plugins-on server
listing names 5 servers; the standalone listing names 2. Effective features: plugins, apps,
memories, hooks, multi_agent and goals `true`, multi_agent_v2 `false`, remote_plugin `true`. Under
`inherit`, loop turns on this machine therefore load the configured plugins, both standalone
servers, apps, memories, hooks, sub-agents and goals, as ADR-0096 §1 intends.

## Observations that shaped the implementation

- **No MCP status in the event stream.** `codex exec --experimental-json` emitted only
  `thread.started`, `turn.started`, `item.completed` and `turn.completed`, also for a declared
  server whose command fails at once. The harness emits no `tools` event.
- **Plugin listing and the remote catalog.** During implementation, `codex plugin list --json` on
  the owner's configuration did not finish within 60 s (exploratory run, not scripted); with
  `--config features.remote_plugin=false` it returned in about 0.4 s. The adapter's listing leaves
  the remote catalog out; GraphGoblin's plugin is never in it.
- **Project layer.** In a fixture with the plugin disabled in the home configuration and enabled by
  a trusted project's `.codex/config.toml`, the plugin listing reported it enabled inside the
  project and disabled outside it (exploratory run). Detection runs in the turn's directory.
- **TOML values.** The SDK writes strings as JSON, which TOML reads, except an unpaired UTF-16
  surrogate: the CLI then falls back to a literal string and silently changes the value. The
  adapter refuses such text before dispatch. A raw `U+007F` was accepted and kept.
- **An unknown plugin id** in `plugins.<id>.enabled=false` is accepted silently, so the switch is
  added only for a plugin the listing actually reports.

## Deferred until Codex quota returns

- A live turn on a real model that chooses and calls a tool through a declared gateway server.
  Here the model's replies are scripted; tool registration, availability and execution inside the
  worker are established, real model tool selection is not.
- `inherit` on the owner's real configuration in a real turn: ChatGPT apps, the owner's plugins and
  standalone servers, memories, hooks, sub-agents and goals. Part 2 establishes what the CLI
  reports and that dispatch would proceed, not that each extension works in a turn.
- GraphGoblin's plugin installed on the owner's machine. It is not installed there; exclusion is
  established on the fixture with the real plugin's identity.
- No real turn was used to record the current quota failure (0 of the 2 allowed): it would write a
  session under `~/.codex`, and existing adapter tests already classify the usage-limit failure.

## Boundaries

- Outside this packet: Windows and Linux, and CLIs older than 0.179.0. The adapter's compatibility
  floor for a user-supplied CLI is 0.160.0. Whether `plugin list --json` behaves the same there is
  unverified, and a failing listing refuses `inherit` turns before dispatch rather than starting
  them. Since the follow-up below, `features.remote_plugin` and `features.multi_agent_v2` are only
  passed to a CLI that lists them.
- **Stray request during probe development.** One exploratory scratch probe (not part of this
  packet) wrote its provider keys after a TOML table header, so the CLI used its default provider.
  It sent one request with a dummy, non-credential key to the OpenAI API, which refused it with
  HTTP 401. No owner credential, login or quota was involved. The packet scripts pass root keys
  first and supply no key.

## Follow-up: `multi_agent_v2` (candidate `3b7f733`)

Appended after the coordinator's follow-up; the evidence above is unchanged and belongs to
candidate `2ceebec75`. Candidate `3b7f73386304850d30263a5b67466478a992ba2b` (adapter source clean,
`dist` rebuilt from it) makes `isolated` also switch off `multi_agent_v2`, the stable successor of
`multi_agent` in CLI 0.179.0, but only when the CLI's own `codex features list` names it. Before an
isolated turn, or any turn that lists plugins, the adapter now reads that listing (names only), and
passes `features.remote_plugin=false` to the plugin listing only when `remote_plugin` is listed. A
feature listing that fails, or names no `plugins` feature, refuses the turn before dispatch. A raw
override can still turn `multi_agent_v2` back on.

[multi-agent-v2.json](evidence/multi-agent-v2.json), from the
[follow-up script](scripts/multi-agent-v2.mjs), records with a disposable home whose configuration
turns `multi_agent_v2` on, and no turn:

- **Why it must be conditional.** CLI 0.179.0 refuses a key for a feature it does not know:
  `--config features.gg714_unknown_feature=false` exits 1 with "unknown configuration field". An
  unconditional `multi_agent_v2` or `remote_plugin` key would break every isolated or `inherit`
  turn on a CLI without those features.
- **CLI that lists it (0.179.0).** The generated isolated arguments add
  `features.multi_agent_v2=false` after `features.goals=false`. The installed CLI's
  `features list` with those arguments reports `multi_agent_v2` `false`, overriding the home's
  `true`, and plugins, apps, memories, hooks, multi_agent and goals `false`. The adapter's own
  pre-dispatch inspection with the real CLI produces the same `features` table.
- **CLI that does not list it.** With the fake CLI reporting only the floor's features, the
  generated isolated arguments carry no `multi_agent_v2` key, and the plugin listing carries no
  `remote_plugin` key.
- **Listings.** An isolated turn now runs the standalone listing, then `features list`; an
  `inherit` turn runs `features list`, then the plugin listing.
- **The owner's CLI** lists `plugins`, `multi_agent_v2` and `remote_plugin` (read-only
  `features list`, names only), so both keys apply on this machine.

The feature table parser reads plain names; on 0.179.0 it skips only two dotted names
(`guardianv2.thread_context`, `guardianv3.shadow_enabled`), which no switch here uses. Unit tests
cover both cases: the CLI listing `multi_agent_v2` or not, the remote-catalog key with and without
`remote_plugin`, a raw override turning it back on, and a feature listing that fails or cannot be
read.

## Reproduce

```sh
pnpm --filter @graphgoblin/adapter-codex... build
node docs/qa/2026-12-31-714-codex-tool-access/scripts/native-tool-access.mjs            # part 1
node docs/qa/2026-12-31-714-codex-tool-access/scripts/native-tool-access.mjs --owner    # parts 1 and 2
node docs/qa/2026-12-31-714-codex-tool-access/scripts/multi-agent-v2.mjs --owner        # follow-up
```

Part 1 needs no Codex login or network. Part 2 and the follow-up's `--owner` read the current
user's Codex configuration. Rerunning a script overwrites its evidence file; compare against the
manifest hashes rather than replacing the recorded originals.

## Files

[manifest.json](manifest.json) records the SHA-256 and size of every other file in this packet.
