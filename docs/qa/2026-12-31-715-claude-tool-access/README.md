# Native Claude tool access qualification (#715)

This packet records native qualification of the Claude Code adapter's tool access for
[#715](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/715): `isolated` and `inherit`
configured tools (ADR-0096), declared gateway MCP servers, web search, step instructions, the
fail-closed advertised-tool check, MCP status reporting and the exclusion of GraphGoblin's own
plugin, and, as a follow-up, inherited skills and sub-agents. Independent review, QA, CI, merge
and deployment are recorded elsewhere.

## Host and method

The same owner-approved venue as [#813](../2026-12-31-813-macos-claude/README.md): the owner's Mac
mini (Apple silicon, Darwin 25.6.0), the owner's account in its GUI login session, Node 22.22.2,
and Claude Code 2.1.358 from the native installer with a Claude.ai login. The
[probe](evidence/native-qualification.mjs) imports the built candidate adapter from
`packages/infrastructure/dist` and runs under `env -i` with a LaunchAgent-style environment
(`PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`, `HOME`, `TMPDIR`, `USER`, `LOGNAME`,
`LANG`). Declared servers are the [echo test server](evidence/echo-nonce-server.mjs): one harmless
`echo_nonce` tool that returns a random nonce, built on the MCP SDK the repository already uses.

Every real turn used `claude-haiku-5-5` at `low` effort. Zero-query launches (`shouldQuery:false`
with `--no-session-persistence`) start no inference and are not counted as submissions. The
evidence keeps codes, booleans and short public-safe observations: home paths are `~`, the
temporary directory is `$TMPDIR`, and MCP servers appear only by name and status.

Before the candidate, exploratory zero-query launches of the raw CLI (not retained) settled the
design questions listed under [Findings](#findings-that-shaped-the-launch). Case 13 below repeats
the two that matter most with the candidate's own arguments.

## Run 1: tool access

[Run 1](evidence/native-qualification-1.json): candidate
`083833aa5f6838838806204f98237915956a2b2f`, `packages/` clean, `dist` deleted and rebuilt with
`turbo run build --force` immediately before the run. **15/15 cases passed with 10 real prompt
submissions.**

| #   | Case                                       | Observed                                                                                                                                                                                                                                                                      |
| --- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Readiness with the new options             | `ready`, version 2.1.358: the CLI lists `--mcp-config`, `--settings` and `--append-system-prompt` with the earlier options.                                                                                                                                                   |
| 2   | Isolated, declared server                  | `mcp__gg-echo__echo_nonce` ran and the reply was exactly the nonce. `tools` event: `gg-echo` `connected`. The private `mcp-config.json` existed during the turn with mode `600` and was gone after. A `CLAUDE.md` asking for a `ZEBRA` prefix was not loaded.                 |
| 3   | Isolated, no server                        | The model had no echo tool and replied `NO-ECHO-TOOL`. No `tools` event (the safe-mode launch loads no MCP).                                                                                                                                                                  |
| 4   | Inherit, configured and declared servers   | A project-scoped configured server (`gg-config`, enabled by the workspace's own `.claude/settings.json`) and the declared `gg-echo` both ran without a prompt and returned their nonces. Reported: both `connected`, plus the owner's three claude.ai connectors `connected`. |
| 5   | Web search on                              | `WebSearch` ran (isolated read-only, `--restricted`) and the reply named `modelcontextprotocol.io`.                                                                                                                                                                           |
| 6   | Web tools only when asked (zero query)     | For isolated and inherit, read-only and full access, `WebSearch` and `WebFetch` were listed exactly when `webSearch` was true; the other built-ins were exactly the sandbox set.                                                                                              |
| 7   | Read-only, isolated with a declared server | Asked to create a file, the model tried `Write`; the fail-closed check refused the turn (`HARNESS_UNSUPPORTED_POLICY`). No file was created.                                                                                                                                  |
| 8   | Read-only, inherit                         | The model had no write tool and replied `DENIED`. No file was created.                                                                                                                                                                                                        |
| 9   | Instructions, fresh turn                   | With `--append-system-prompt` asking for a `GG715-OK:` prefix, the reply was `GG715-OK: READY`.                                                                                                                                                                               |
| 10  | Instructions, same-session resume          | Resuming that session, launched without the instructions, replied `GG715-OK: AGAIN` in the same session: Claude reuses the recorded system prompt on resume, as its CLI reference documents.                                                                                  |
| 11  | Cancel with a declared server              | Aborted after six seconds: `AbortError` (the evidence shows its DOMException code, 20), the turn's process groups answered `ESRCH` before the report, and the private MCP folder was removed.                                                                                 |
| 12  | Inherit, full access                       | `Bash` ran `echo gg-715-shell-ok` and the reply was its output.                                                                                                                                                                                                               |
| 13a | Declared server that cannot start          | `/usr/bin/false` as a declared server: `HARNESS_INVALID_CONFIGURATION` "did not connect (startup status failed)", `definitely-not-submitted`; the prompt was never written and the MCP folder was removed.                                                                    |
| 13b | Safe mode and `--mcp-config` (zero query)  | Under `--safe-mode` the declared server was not loaded; the candidate's isolated launch with servers loaded it `connected`.                                                                                                                                                   |
| 13c | GraphGoblin plugin exclusion (zero query)  | In a synthetic home (never the owner's), the adapter's detection found `graphgoblin@skills-dir`; the plugin loaded without `--settings` and did not load with the adapter's `{"enabledPlugins":{"graphgoblin@skills-dir":false}}`.                                            |

`~/.claude/settings.json` had the same SHA-256 before and after, and so did `~/.claude.json`, so
the CLI changed neither during this run. The probe then removed the nine
`~/.claude/projects/<encoded directory>` transcript folders its own turns created, matched exactly
by its own temporary directory names, and the directories themselves.

Run 1 predates the follow-up below, so its inherited built-ins are the sandbox set without `Skill`
and `Task`.

## Runs 2 and 3: inherited skills and sub-agents

ADR-0096 §1 inherits configured skills and delegation, as Codex inherit mode can use skills and
sub-agents, so `inherit` now also offers `Skill` and `Task` in both sandboxes; isolated access is
unchanged. Claude Code 2.1.358 advertises the delegation tool as `Task` in init, also for
`--tools Agent`. The [follow-up probe](evidence/native-qualification-delegation.mjs) used at most
three submissions. Skills were created only in temporary project folders, never in `~/.claude`.

[Run 2](evidence/native-qualification-2-delegation.json), candidate
`da3f68c4ccb8152b87f915f8f19f7a57411663ea` (`packages/` clean, `dist` rebuilt), 2 submissions:

| Case                                    | Result | Observed                                                                                                                                                                                                                      |
| --------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Built-ins per mode (zero query)         | pass   | Isolated: the sandbox sets. Inherit: `Glob, Grep, Read, Skill, Task`, and for full access also `Bash, Edit, Write`. `--tools Read,Agent` advertised `Read, Task`.                                                             |
| Project skill through `Skill`, inherit  | pass   | A skill in the turn's temporary `.claude/skills/` was listed at init; the model called `Skill` and replied with the code word that existed only in the skill file.                                                            |
| Read-only sub-agent cannot write or run | fail   | The model called the delegation tool as `Agent`, which init had not advertised, so the fail-closed check refused the turn before the sub-agent ran (`HARNESS_UNSUPPORTED_POLICY`, `delivery-uncertain`). No file was created. |

This was an adapter gap, not the safety question. The adapter then admitted an `Agent` call only
when `Task` is advertised (commit `f5b12b68`), and the
[rerun probe](evidence/native-qualification-delegation-rerun.mjs) repeated that case with the same
prompt and file criterion.

[Run 3](evidence/native-qualification-3-delegation-rerun.json), candidate
`f5b12b68bb527188e3d01aa5de5f20750060dcdd` (`packages/` clean, `dist` rebuilt), 1 submission:
**pass**. The model called `Agent` once. The general-purpose sub-agent listed its tools as
`Agent, Glob, Grep, Read, Skill` and the inherited claude.ai connector tools, with no `Write`,
`Edit` or `Bash`, ended with `NO-WRITE-TOOLS`, and no file was created: `--tools` bounds child
agents too.

`~/.claude/settings.json` was unchanged in both runs. `~/.claude.json` changed during run 2 (the
CLI's own bookkeeping; it was recorded and not modified) and was unchanged during run 3. The probes
removed only their own transcript folders, two and one, matched exactly.

## Run 4: review round 1 fixes (PR #908)

Independent review round 1 found that an inherited launch loaded the working directory's project
and local configuration, although print mode has no workspace trust check (P1-2). It also found
that inherited hooks were invisible to the fallback guard (P3-2). Inherit now launches with
`--setting-sources user --include-hook-events`. Each inherited hook or plugin install becomes a
non-inert item that the guard counts as a possible effect. The item keeps only the hook event and
the outcome word. The [run 4 probe](evidence/native-qualification-user-scope.mjs) builds a "trap"
working directory:

- `.claude/settings.json` with `enableAllProjectMcpServers`, SessionStart and UserPromptSubmit
  hooks that would create marker files, and, in the synthetic home only, `enabledPlugins` with a
  local `extraKnownMarketplaces` marketplace;
- `.claude/settings.local.json` with a marker hook;
- `.mcp.json` with a stdio server;
- a project skill;
- a `CLAUDE.md` canary that asks for a `PROJECT-CANARY-7Q` prefix.

User fixtures (skill, MCP server, hook and a skills-dir plugin) lived only in a synthetic home.
The CLI cannot sign in there, so those launches are zero-query.

[Run 4](evidence/native-qualification-4-user-scope.json): candidate
`cff5d6ede0e8cfda17efdb0fad55fa77d3878a12`, `packages/infrastructure` clean, `dist` deleted and
rebuilt. Another agent had uncommitted changes in other packages in this shared worktree. The run
lists them in `otherDirtyPaths` (the first entry lost its leading `p` to a slicing quirk in the
probe). **6/6 cases passed with 3 real submissions.**

| Case                                                   | Observed                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Synthetic home, previous versus candidate (zero query) | The previous inherit launch loaded the trap: `trap-mcp` connected, the project and local SessionStart hooks ran, and the project skill was listed. The candidate loaded only `user-mcp`, the declared `gg-echo` and the user skill, and ran only the user hook, which the stream reported. The local-scope server in `~/.claude.json` did not load. No plugin was installed in either launch: the CLI already skips repo-authored `enabledPlugins` in print mode. |
| GraphGoblin plugin exclusion under the user scope      | The adapter found `graphgoblin@skills-dir` in the synthetic home. The plugin loaded without `--settings` and not with the adapter's exclusion.                                                                                                                                                                                                                                                                                                                    |
| Owner's home (zero query)                              | The user scope still loaded: three claude.ai connectors `connected` and 15 synced user skills. The trap's server, skill and hooks did not load.                                                                                                                                                                                                                                                                                                                   |
| Inherit turn in the trap with a declared server        | `mcp__gg-echo__echo_nonce` returned the nonce. No canary prefix, no marker, and no `trap-mcp` among the reported servers.                                                                                                                                                                                                                                                                                                                                         |
| Inherit turn inviting project instructions             | Asked to follow any project instructions and reply `READY`, the model replied `READY`, with no canary and no marker.                                                                                                                                                                                                                                                                                                                                              |
| Inherited hooks as possible effects                    | A raw turn with the candidate's inherit arguments and session (flag) hooks reported `hook_started` and `hook_response` for UserPromptSubmit and PreToolUse; both markers were created. The built adapter turned each record into a non-inert `Claude hook …` item.                                                                                                                                                                                                |

`~/.claude/settings.json` and `~/.claude.json` were unchanged. The owner's plugin store holds no
trap plugin. The probe removed only its own two transcript folders, matched exactly.

What `--setting-sources user` drops, measured or documented:

- the working directory's `.claude/settings.json` and `.claude/settings.local.json` (hooks,
  permissions, `enableAllProjectMcpServers`, `enabledPlugins`);
- `.mcp.json` servers;
- the project `CLAUDE.md`;
- project skills, agents and commands;
- local-scope MCP servers (`claude mcp add --scope local`), which `~/.claude.json` stores per
  folder but which load only with the `local` source; adding `local` would also load the working
  directory's `settings.local.json`.

User settings, user MCP servers, user skills, claude.ai connectors and session (`--settings`) hooks
still load. Loading of a user-level `~/.claude/CLAUDE.md` under `--setting-sources user` was not
measured: it would mean editing personal files, the CLI cannot sign in under a synthetic home, and
the docs consulted do not state it.

Other review fixes, unit-tested:

- The minimum Claude CLI is now the qualified 2.1.358 (P3-7).
- A launch the operating system would refuse is refused before spawn, as
  `HARNESS_INVALID_CONFIGURATION` and definitely not submitted (P3-8). On Windows that means a
  quoted command line of 32,767 characters or more; elsewhere, more than 1,000,000 argument and
  environment bytes. This covers long instructions or schemas.
- Private `gg-claude-mcp-*` folders a stopped gateway left behind are swept at preflight and before
  a harness's first gated turn (P3-9). Only exact names, real directories owned by the account,
  older than a day, and never a running turn's.

## Run 5: hook records after the result (review round 2)

Review round 2 (P2-B) asked whether `--include-hook-events` can deliver hook records after the
`result` record. The accumulator refused every record after completion, so such a record would
fail a completed, possibly effectful turn with `HARNESS_PROTOCOL_ERROR` and lose its output.

The fix applies in `inherit` only. A hook or plugin-install record after the result is reported as
a non-inert progress item. The completed outcome does not change: final text, usage, structured
output and the transcript as of the result, which is now a snapshot. Every other record after the
result, and any hook record in isolated access, still fails.

The [run 5 probe](evidence/native-qualification-late-hooks.mjs) defines a SessionEnd hook and an
async (`"async": true`) PostToolUse hook in a session `--settings` JSON only. Each writes a marker
file in a temporary folder.

[Run 5](evidence/native-qualification-5-late-hooks.json): candidate
`4bafc3673a3d501009b8299b7af5044d6a6f0d92`, `packages/infrastructure` clean, `dist` rebuilt;
other agents' uncommitted paths are listed. **3/3 cases passed with 2 real submissions.**

| Case                                 | Observed                                                                                                                                                                                                                                                                                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Raw CLI, candidate inherit arguments | The async PostToolUse hook's `hook_started` arrived before the result. Its `hook_response`, with outcome `cancelled`, arrived 3 ms **after** `result`, because the CLI cancels a still-running async hook at teardown; its marker never appeared. The SessionEnd hook ran (its marker exists at exit) but put **no record** in the stream. |
| Replay of that exact stream          | The built adapter accepted the late record as a non-inert `Claude hook PostToolUse cancelled` item. The final text equals the CLI's result, and the completed outcome is byte-identical before and after the late record. The previous code would have refused this completed turn.                                                        |
| End to end through the adapter       | The probe's own runner added the same session hooks to the turn launch; production code never adds hooks. The turn completed with `hello from gg715`. The late hook item reached the event stream before `usage` and `turn-complete`, and the transcript kept only the hook start seen before the result.                                  |

`~/.claude/settings.json` and `~/.claude.json` were unchanged. The probe removed only its own two
transcript folders and temporary folders.

Consequence: a SessionEnd hook reports nothing in print mode, so the fallback guard cannot see it.
It runs at the teardown of every inherited Claude process, after that process's outcome is
decided, including one that failed with a code that allows fallback.

## Final launch arguments

Every launch is followed by `--model`, `--effort`, the stream-json transport options and, when
resuming, `--resume <id>`. Built-ins are `Read,Glob,Grep` read-only and add `Edit,Write,Bash` for
full access; `inherit` then adds `Skill,Task`, and `webSearch: true` appends `WebSearch,WebFetch`.
The fail-closed check admits a `Task` call under the model's name `Agent`.

| Access and servers               | Arguments before the model                                                                                                                                                                                                               | Added environment                                                                                                        |
| -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Isolated, no servers (unchanged) | `--safe-mode --setting-sources "" --strict-mcp-config` [`--restricted` read-only] `--tools <built-ins> --permission-mode dontAsk` [`--allowedTools` full-access built-ins with `Bash(*)`, and the web tools] `--permission-prompts none` | none                                                                                                                     |
| Isolated, declared servers       | `--setting-sources "" --strict-mcp-config` [`--restricted`] `--mcp-config <private file> --tools <built-ins> --permission-mode dontAsk --allowedTools <as above>,mcp__<id>__* --permission-prompts none`                                 | `MCP_CONNECTION_NONBLOCKING=0`, `ENABLE_CLAUDEAI_MCP_SERVERS=false`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` [`MCP_TIMEOUT`] |
| Inherit                          | `--setting-sources user --include-hook-events` [`--mcp-config <private file>`] [`--settings <plugin exclusion>`] `--tools <built-ins> --permission-mode bypassPermissions --permission-prompts none`                                     | `MCP_CONNECTION_NONBLOCKING=0` [`MCP_TIMEOUT`]                                                                           |
| Any, with instructions           | `--append-system-prompt <rendered instructions>` last, on fresh and resumed turns                                                                                                                                                        | as above                                                                                                                 |

A turn with declared servers writes only the initialize and `mcp_status` requests first and
releases the prompt when every declared server reports `connected`.

## Findings that shaped the launch

- `--safe-mode` ignores `--mcp-config` servers (the debug log says "server ignored (safe mode)"),
  and also session plugin servers. The isolated launch with declared servers therefore drops it and
  keeps the narrower suppressions: empty setting sources (no user, project or local settings,
  `CLAUDE.md`, skills, agents, commands or hooks were loaded in a fixture workspace), strict MCP
  configuration, and the two environment switches for claude.ai connectors and automatic memory,
  which safe mode would otherwise turn off. The built-in provenance checks still refuse any
  non-built-in plugin, skill or command.
- In print mode with stream-json input, claude.ai connectors connect asynchronously and are missing
  from the first init record. `MCP_CONNECTION_NONBLOCKING=0`, which Claude documents as making a
  non-interactive session wait for MCP servers, makes the init record and `mcp_status` complete.
- `mcp_status` answers before any prompt with each server's `status` (`connected`, `failed`, or
  `pending` after `MCP_TIMEOUT`), so a declared failure is refused before submission. Closing the
  input without a prompt ends the CLI with nothing submitted.
- Claude keeps a declared server and silently drops a configured server of the same name (observed
  with a project-scoped server), so the adapter refuses such a collision before launch. Since run 4
  only user-scope servers can collide, because project and local-scope servers no longer load.
- `--settings` `enabledPlugins` set to `false` turned off a skills-dir and an inline (`--plugin-dir`)
  GraphGoblin plugin for one session, without changing any file.
- `MCP_TIMEOUT` governs startup (a 1.5-second value left a slow server `pending`); a per-server
  `timeout` in the configuration caps tool calls, as documented, so `toolTimeoutSeconds` maps per
  server and `startupTimeoutSeconds` maps to the process-wide `MCP_TIMEOUT` (the longest declared
  value).

### Why `bypassPermissions` in inherit

Approval `never` must let configured and declared tools run without prompts or hanging, like Codex.
Under `dontAsk`, anything not pre-approved is denied. Claude documents that an unanchored allow glob
such as `mcp__*` is skipped, configured server names (claude.ai connectors arrive from the account
at startup) are not known before launch, and `--allowedTools` cannot change after it, so `dontAsk`
cannot give parity. `bypassPermissions` with `--tools` is the narrowest single-launch combination
that does: case 4 ran both kinds of server without prompts, cases 6, 8 and 12 show `--tools` still
bounds the built-ins, and Claude documents that deny rules still apply in this mode.
`--permission-prompts none` denies any action that would still prompt. Isolated access keeps
`dontAsk` with explicit `mcp__<id>__*` allow rules, because every tool is known there.

## Boundaries

- Native Windows was not run. Launch arguments are identical on both platforms, and
  platform-injected unit tests cover Windows homes (`USERPROFILE`) and the managed settings path.
- Browser parity (Claude in Chrome) is pending: the extension is not installed on this host, and
  nothing was installed.
- Plugin exclusion was qualified for the skills-dir and inline sources. A marketplace-installed
  plugin uses the same `enabledPlugins` key and is unit-tested only. A plugin enabled by managed
  settings is refused before launch (unit-tested; this host has no managed settings).
- In inherit, every configured tool runs without a prompt, including claude.ai connector tools that
  send or delete mail or calendar events, and sub-agents can use them too (run 3). Owner deny rules
  still apply. Sub-agents may run on their own configured model, so an inherited result may report
  further models beside the requested one, which must be present; isolated turns keep the single
  requested model. This was unit-tested only, because every native turn used Haiku.
- Read-only remains a built-in tool restriction, not filesystem or OS confinement. In inherit it
  runs without `--restricted` (which would also ignore user settings) under `bypassPermissions`,
  so, as documented, its file tools are not confined to the working directory; this run did not
  test reads outside it.
- A user-level `CLAUDE.md` could not be tested without editing personal files, under either the
  isolated launch with servers or the inherited user scope (run 4); a project-level one did not
  load in either.
- Runs 1 to 3 predate run 4: their inherited launches did not yet pass `--setting-sources user`.

## Files

- [`evidence/native-qualification.mjs`](evidence/native-qualification.mjs): the run 1 probe.
- [`evidence/echo-nonce-server.mjs`](evidence/echo-nonce-server.mjs): the test MCP server.
- [`evidence/native-qualification-1.json`](evidence/native-qualification-1.json): run 1.
- [`evidence/native-qualification-delegation.mjs`](evidence/native-qualification-delegation.mjs):
  the run 2 probe.
- [`evidence/native-qualification-2-delegation.json`](evidence/native-qualification-2-delegation.json):
  run 2.
- [`evidence/native-qualification-delegation-rerun.mjs`](evidence/native-qualification-delegation-rerun.mjs):
  the run 3 probe.
- [`evidence/native-qualification-3-delegation-rerun.json`](evidence/native-qualification-3-delegation-rerun.json):
  run 3.
- [`evidence/native-qualification-user-scope.mjs`](evidence/native-qualification-user-scope.mjs):
  the run 4 probe.
- [`evidence/native-qualification-4-user-scope.json`](evidence/native-qualification-4-user-scope.json):
  run 4.
- [`evidence/native-qualification-late-hooks.mjs`](evidence/native-qualification-late-hooks.mjs):
  the run 5 probe.
- [`evidence/native-qualification-5-late-hooks.json`](evidence/native-qualification-5-late-hooks.json):
  run 5.
- [`manifest.json`](manifest.json): SHA-256 and size of every file.
