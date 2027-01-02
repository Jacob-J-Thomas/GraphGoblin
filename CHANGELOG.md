# Changelog

All notable changes to GraphGoblin. The design is in [docs/](docs/README.md); the user guide is [docs/guide/](docs/guide/README.md).

## Unreleased

- Goblin speaks its replies (#681, #722). When you ask by voice, on a paired device, the reply is read
  aloud as well as shown; typed messages still get text only. The gateway makes the speech with the
  voice built into macOS, so it needs a Mac gateway and sends nothing to a cloud service. Pick the voice
  in the Mac's System Settings. Turn it off per device in **Hands-free options**. **Upgrade:** rebuild
  and restart the gateway, then update the paired `/goblin/` app. No setting, store or loop change.

- “Hey Goblin” requests now send by themselves on a Raspberry Pi with a real voice and a television
  on (#902). A second speech recognizer, which had to confirm each wake, mistook real voices for other
  words and ran too slowly on a Pi 4; it is gone. Goblin now judges when you have stopped talking by
  how loud you are compared with your wake phrase, so short bursts from a television no longer hold
  the request open. A voice or television as loud as you still can; use **Send request now** then.
  Phrases that sound almost the same, such as “hey gobbling”, now usually wake it. Rarely, other speech
  close to the microphone can too, and what follows is sent; mute hands-free when that matters. **Upgrade:** rebuild
  and serve the Goblin client, then update the paired `/goblin/` app. No setting, store, model or
  loop change.

- Hands-free sends a request when you stop talking, even in a noisy kitchen (#902). Background
  noise, dishes and a much quieter television no longer restart the silence before Send. Another
  voice closer to your own level still can; use **Send request now** then. Saying the wake phrase
  alone over a quieter television is less likely to send part of it. **Upgrade:** rebuild and serve
  the Goblin client, then update the paired `/goblin/` app. No setting, store, model or loop change.

- Fixed “Hey Goblin” stopping during the first spoken request on a Raspberry Pi 4 (#902). Standby
  audio now goes only to the small wake recognizer; the full recognizer that confirms the phrase
  runs from shortly before a wake and stays loaded between requests. A phrase that only sounds like
  the wake no longer blocks the next real one until the room goes quiet. The confirmation
  rules are unchanged. Speech more than half a second past the silence limit is never added to a
  request, even when the wake is recognized late. If a device still falls more than ten seconds
  behind, Goblin says it could not keep up instead of asking for speech files that did load.
  **Upgrade:** rebuild and serve the Goblin client, then update the paired `/goblin/` app when its
  drafts are safe. No pairing, store, model or loop change.

- Add Claude Opus 5.6 (`claude-opus-5-6`) and Claude Sonnet 5.6 (`claude-sonnet-5-6`) to Claude
  (#913). Both appear enabled on startup beside Opus 5.5 and Sonnet 5.5, with `high` as the
  suggested effort. The Claude default model, saved defaults, loop selections and existing
  switches are unchanged.

- Inference steps get tool access, instructions and harness fallback (#713, #714, #715, #906;
  [ADR-0096](docs/decisions/ADR-0096-proposed-harness-capability-policy.md), now accepted, and
  [ADR-0100](docs/decisions/ADR-0100-harness-fallback-for-inference-steps.md)).
  - **Configured tools.** A Codex or Claude step runs `inherit`, loading the plugins, skills, MCP
    servers, apps, hooks and other extensions its harness is configured with, or `isolated`,
    loading none of them. The choice comes from the step's `tools.configured`, the loop's
    `settings.tools.byHarness.<harness>.configured`, the owner's Settings
    `tools.byHarness.<harness>.configured`, then the default `inherit`. Explicit sandbox,
    approval, network and web-search settings still win.
  - **Gateway MCP servers.** The owner's Settings key `tools.mcpServers` declares up to 32 stdio
    servers (`id`, an absolute `command` on the gateway host, `args`, plain-text `env`, startup and
    tool timeouts). A loop (`settings.tools.mcpServers`) or step (`tools.mcpServers`, which replaces
    the loop's list) selects them by id; none runs unless selected. Every Goblin client reaches the
    same tools through the gateway, and personal Codex and Claude configurations are never edited.
    Each run pins the owner's configured access and the definitions of only the servers its
    subloop graph selects when it is created; children inherit the pin. Run APIs, `run.queued`
    and MCP return `pinned.tools` as `{ byHarness, mcpServers }` with server ids only; a server's
    command, arguments and environment never leave storage.
  - **Instructions.** A step's `instructions.template` renders like the prompt and reaches Codex
    as `developer_instructions` and Claude through `--append-system-prompt`. Instructions are
    limited to 16,000 UTF-16 code units: a longer template fails validation, and a longer
    rendering fails the run with non-resumable `TEMPLATE_ERROR` before any provider work.
  - **Fallback.** A step's `fallback` lists one to three harnesses tried in order, on a fresh
    session, when its harness refuses the authored turn for quota, sign-in, installation, an
    incompatible CLI or an unavailable model and the turn showed no command, file change, tool call
    or search. The step must be `fresh` and every entry must accept its options, tools and
    instructions, also after model inheritance (`FALLBACK_DUPLICATE`). Items an adapter marks
    `inert` (Claude's launch and policy evidence and `StructuredOutput` carrier, Codex plan
    updates) never block a fallback, so a Claude or Codex quota or sign-in refusal during the turn
    moves on when nothing else happened; a Codex command, file change, tool call or search counts
    as soon as it starts, and so does a Claude inherited hook or plugin installation. A recovered
    repair or continuation stays on the entry that ran it; only an authored turn that never
    reached its provider restarts the chain. Readiness passes when some harness in the chain is
    ready and every unready one before it is `cli-missing`, `cli-incompatible`, `auth` or `quota`;
    a `transport` or `unknown` harness ahead of it still blocks. The step's `timeoutSeconds`
    covers the whole chain. The guard sees only reported items: a Claude `SessionStart` or
    `UserPromptSubmit` hook makes every Claude quota refusal ineligible, while Codex hooks and a
    Claude `SessionEnd` hook report nothing.
  - **Codex.** `isolated` switches plugins off along with apps, memories, hooks, sub-agents
    (`multi_agent`, and `multi_agent_v2` when the CLI lists it), goals, `notify` and the machine's
    standalone servers. Declared servers become `mcp_servers.<id>.*`. GraphGoblin's own plugin is
    switched off in every loop turn where plugins can load (`plugins.<id>.enabled=false`,
    unquoted). Before each turn the adapter runs only the listings it needs (`mcp list`,
    `features list`, `plugin list`), each one short CLI run. A launch the operating system would
    not start (a Windows command line of 32,767 characters or more, a Linux string of 131,072 bytes
    or more, or more than 1,000,000 bytes of arguments and environment, mostly from selected server
    definitions, instructions and `configOverrides`) is refused before spawn with
    `HARNESS_INVALID_CONFIGURATION`; the run is not resumable and does not fall back.
  - **Claude.** `webSearch: true` is supported and adds `WebSearch` and `WebFetch`. `inherit`
    launches with `--setting-sources user --include-hook-events` instead of `--safe-mode`, empty
    setting sources, strict MCP configuration and `--restricted`: the managed and user scopes load,
    while nothing from the working directory (project and local settings and hooks, `.mcp.json`,
    the project `CLAUDE.md`, project skills, agents and commands) and no local-scope MCP server
    does. Inherited hooks and plugin installs appear as items that block fallback, including
    records that arrive after the result, which never change the completed outcome. `inherit` adds
    `Skill` and `Task` to the sandbox's built-ins and uses `bypassPermissions` with
    `--permission-prompts none`, so configured and declared tools run without prompts; deny rules
    still apply. Declared servers come from a private per-turn
    `--mcp-config` file, removed after the turn, and must report `connected` before the prompt is
    written. GraphGoblin's own plugin is turned off per session with `--settings`, and a turn is
    refused when managed settings enable it; detection and the declared-server name check read
    only the user scope and managed settings. A launch the operating system would refuse (a
    Windows command line of 32,767 characters or more, or more than 1,000,000 argument and
    environment bytes elsewhere) is refused before spawn with `HARNESS_INVALID_CONFIGURATION`,
    definitely not submitted. Private `gg-claude-mcp-*` folders a stopped gateway left behind
    (older than 24 hours, owned by the gateway's account, never a running turn's) are swept at
    preflight and before the first gated turn. The minimum Claude Code is now 2.1.358, and
    readiness also requires `--mcp-config`, `--settings`, `--append-system-prompt` and
    `--include-hook-events`.
  - **Structured judgments.** LLM decisions and output-transform and coerce repairs always run
    `isolated` with no servers. `StructuredPort.complete` and `LlmRouteRequest` now require
    `tools`, which breaks custom port implementations and callers that omit it; the Codex
    structured port no longer defaults to `inherit`.
  - **Ollama** steps refuse `tools` and `instructions` and show no tool controls.
  - **API and events.** `PUT /settings` validates `tools` (400 `VALIDATION_FAILED`). Unknown server
    ids are `MCP_SERVER_UNKNOWN` issues and Ollama fallbacks that would lose selected servers are
    `TOOL_ACCESS_UNSUPPORTED` issues; both block publication, and a manual start refuses them with
    422 `TOOL_ACCESS_INVALID`. A fallback entry that resolves to a harness and model the chain
    already tries is a `FALLBACK_DUPLICATE` issue, refused at a manual start with 422
    `FALLBACK_INVALID`. A Codex step with `instructions` and a raw `developer_instructions` override
    fails validation. A stored `tools` setting that does not parse is a `SETTINGS_INVALID` issue at
    `owner.tools` and refuses manual starts with 422 `SETTINGS_INVALID`, never a server error. `harness.turn` records `instructions`, `tools` and `fallbackIndex`;
    new events `harness.tools` (provider-reported MCP server status) and `harness.fallback` record
    the evidence; `harness.usage` names its harness and model; a failed chain lists every attempt
    in `failure.details.fallback`; `run.pinned` gains `tools`; `failure.missingSession` gains
    `fallbackIndex`, and missing-session recovery restarts that fallback entry with its own model. The editor shows the new fields
    through its generic JSON sections until #716 adds dedicated controls, and the capability slug
    control is gone.

  **Upgrade:** this widens what existing loops can do. Loops whose steps set no `tools` now
  inherit configured tools under ADR-0096, and so does the native Chat seed. On a Codex host,
  besides the configured plugins they already loaded, turns now load configured standalone MCP
  servers, ChatGPT apps, memories, hooks, sub-agents, goals and the `notify` program. On a Claude
  host, turns that ran fully isolated now load the gateway account's user-scope Claude
  configuration: managed and user settings, user MCP servers, plugins, user skills, claude.ai
  connectors (including tools that can send or delete mail and calendar events) and user hooks,
  all without per-call prompts. Project and local configuration in a step's working directory and
  local-scope MCP servers do not load; whether a user `~/.claude/CLAUDE.md` loads is not
  established. Because `inherit` drops `--restricted`, read-only Claude file tools (`Read`, `Glob`,
  `Grep`) are no longer confined to the working directory in inherited turns. Runs created
  before the upgrade have no `tools` in their pin, which reads as `{}`: when they resume, their
  remaining Codex and Claude turns run with `inherit` and no servers, whatever the owner's
  Settings say later. Cancel paused or waiting runs first if that is unwanted. To keep the old behaviour, choose
  `configured: "isolated"` in the owner's Settings, for example
  `PUT /settings` with `{"tools":{"byHarness":{"codex":{"configured":"isolated"},"claude":{"configured":"isolated"}}}}`,
  or in a loop's `settings.tools` or a step's `tools`. Codex `isolated` also switches plugins off;
  a Codex step that should keep its plugins as before adds `{"features":{"plugins":true}}` to its
  Config overrides. LLM decisions and coerce repairs no longer load configured Codex plugins. A
  standalone MCP server that points at the gateway (`codex mcp add`, `claude mcp add --scope user`) is not
  excluded with GraphGoblin's plugin: remove it, isolate the step or scope the gateway's keys
  ([security](docs/11-security-and-distribution.md#execution-posture-decided)). Claude Code must
  now be 2.1.358 or newer, which raises the 2.1.326 minimum in the macOS entry below; an older CLI,
  or one that does not list the four new options, is no longer ready. Implementations of
  `StructuredPort` or callers of `LlmRouteRequest` must pass `tools`.

  Stored definitions are not rewritten. A loop version, draft or draft-run snapshot whose inference
  node still carries the retired `capabilities` field is refused wherever it is served or run with
  409 `LOOP_UPGRADE_REQUIRED`, naming each `/nodes/<n>/config/capabilities` path; a run pinned to
  one fails `LOOP_UPGRADE_REQUIRED` before its next node. Find them with GraphGoblin stopped:

  ```sql
  SELECT v.id, v.loop_id, v.status, json_extract(n.value, '$.id') AS node_id,
         '$.nodes[' || n.key || '].config.capabilities' AS path
  FROM loop_versions AS v, json_each(v.definition, '$.nodes') AS n
  WHERE json_extract(n.value, '$.kind') = 'inference'
    AND json_type(n.value, '$.config.capabilities') IS NOT NULL;
  ```

  For each draft or published row, bind its `path` and `id` to
  `UPDATE loop_versions SET definition = json_remove(definition, ?) WHERE id = ? AND status IN ('draft', 'published');`,
  then run the query again and expect no rows; add `tools` afterwards if a step needs tool access.
  A draft-run snapshot cannot be edited: delete its loop with `DELETE /loops/{id}` once its runs
  are terminal, or reset the store. An export that still carries the field fails import validation;
  delete the field first. A `tools` setting stored by an earlier build, which accepted any value
  for unknown keys, is checked only when used: if it does not parse, the gateway still starts,
  drafts report `SETTINGS_INVALID` and manual starts answer 422 until `PUT /settings` saves a valid
  value or `DELETE /settings/tools` removes it. No database migration or store reset is needed. Clients of the strict
  `RunEvent` contract must upgrade with the server for the new event types and fields. See
  [tool access](docs/06-harness-integration.md#tool-access-adr-0096),
  [declaring gateway tools](docs/guide/06-settings-and-secrets.md#declare-tools-on-the-gateway) and
  [harness fallback](docs/05-execution-engine.md#harness-fallback-906).

- The Claude Code harness now runs on native macOS gateways as well as Windows (#813,
  ADR-0099). Policies, launch arguments, the CLI 2.1.326 minimum, required options, the
  Claude.ai-only sign-in check and the exact model list are the same on both; read-only is still a
  built-in-tool restriction, not an OS sandbox. Without `GG_CLAUDE_BINARY`, macOS looks for
  `claude` in each absolute `PATH` entry, then in `~/.local/bin`, `/opt/homebrew/bin` and
  `/usr/local/bin`, at every check and turn. The CLI gets only `PATH`, `HOME`, `TMPDIR`, `USER`,
  `LOGNAME` and `LANG` from the gateway's environment, never provider credentials; a missing
  `USER` or `LOGNAME` is filled with the gateway's own account so the Keychain login is found.
  Linux and the container image still refuse Claude. On macOS only, killing a script, heartbeat
  probe, voice helper or Claude CLI now reports termination as confirmed only once its process
  group is empty (or already was), waiting up to 4 seconds, and otherwise reports it unconfirmed.
  Linux and the container keep reporting release once the group signal is delivered, because
  the container's Node runs as PID 1 and never reaps orphaned grandchildren.
  **Upgrade:** to use Claude on a Mac, install Claude Code 2.1.326 or newer and run
  `claude auth login` as the gateway's user in that user's GUI login session. The login lives in
  the macOS Keychain, so start the gateway in that session (Terminal, the Finder and Dock launcher
  or a LaunchAgent), not over SSH or as a LaunchDaemon. Set `GG_CLAUDE_BINARY` if the CLI is
  installed elsewhere. On macOS, ending a script, heartbeat probe, voice helper or Claude CLI can
  take up to 4 seconds longer. No store reset, migration, Windows, Linux or container change is
  needed. See [Claude Code on macOS](docs/06-harness-integration.md#native-macos-813).

- Paired Goblin adds opt-in device-local “Hey Goblin” hands-free requests (#902). A local wake
  recognizer and VAD detect request-only audio, with adjustable 2.5-second silence before Send,
  manual Send/Cancel and persistent mute. The bounded clip uses the existing voice upload,
  workflow and uncertain-send recovery. Standby audio stays on the client. Hands-free defaults
  off; microphone setup does not enable it. Each new or reloaded page starts Paused when saved
  preferences are enabled and unmuted: Resume starts listening in that tab. A saved mute stays
  muted; successful requests rearm automatically within the same page after their replies.
  Runtime and actual Raspberry Pi microphone, background and performance qualification are
  separate acceptance evidence.
  **Upgrade:** rebuild and serve the matching Goblin client plus versioned local model/worker
  assets, then update the existing paired `/goblin/` PWA after drafts are safe. Keep site data and
  pairing; no store reset or loop change. Enable hands-free explicitly on the intended device,
  or choose Resume in the updated/reopened tab if it was already enabled and unmuted.
  See [the behavior and update steps](docs/09-frontend-and-pwa.md#local-goblin-hands-free-902) and
  [hardware acceptance](docs/10-testing-and-quality.md#local-goblin-hands-free-902).

- The delivery dependency audit updates transitive `ws` to 8.23.4 and `js-yaml` to 4.3.3,
  resolving GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr and GHSA-2xrw-5p2q-h55j. A narrow
  override replaces Redocly's exact affected `js-yaml` patch. Install the frozen lockfile and
  rebuild; no data migration or configuration change is needed.

- The note a signal wait adds to a run's messages when it wakes now names the signal, so a loop
  with several signal waits shows which one woke: `Signal "deploy" received: {"env":"prod"}`. A
  text payload shows without JSON quotes (`Signal "deploy" received: ship it`), and a signal sent
  with no payload, or an empty one, ends after the name (`Signal "deploy" received.`).

- Listing runs no longer reads the whole stored history. `GET /runs` without a loop, status or
  parent filter read every stored thread from disk, in one database call that held every other
  request until it finished: on a store with 3,800 runs, about 36,000 page reads per request, a
  fraction of a second while Windows had the file cached and far longer from a slow disk. It now
  reads the runs it returns (about 70 page reads for 60 runs on the same store), also when it
  filters by a finished status.
  Reading a run no longer reads its stored thread, and `GET /runs/{id}` works out its Replay choices
  without rescanning every edge for every node, which took over 100 ms for a loop with a few hundred
  nodes. **Upgrade:** migration `0030_run_metadata_reads` runs at the next start, adds an index and
  rewrites the stored threads in place; no value changes and no reset is needed. It took 3 seconds on
  a 1.2 GB store and temporarily needs free disk space of about the size in bytes of the stored
  threads (`SELECT sum(octet_length(thread_snapshot)) FROM runs`, in SQLite 3.43 or later; 145 MB
  for 138 MB of threads). On Windows, also
  run `scripts/gateway.ps1 -Action Register` if the watcher task predates the current priority:
  a gateway it starts otherwise runs below normal priority, where other programs that keep every
  processor busy can still delay any request for minutes.

- Dependencies: pnpm 12.10.0 (`packageManager`, its lockfile entry and the container build)
  resolves the critical advisory GHSA-jg5c-8mvg-5wph (a dependency version with path traversal
  could write files outside the global virtual store, pnpm 12.0.0 to 12.9.x) that the CI
  dependency audit reported from 2026-12-22. No other dependency moves and no behaviour changes.
  **Upgrade:** install pnpm 12.10.0, or let an older pnpm 12 download it the first time it runs in
  this checkout, which needs the npm registry once. pnpm 12.10 also starts a new metadata cache, so
  an offline install (`pnpm install --offline`) fails with `ERR_PNPM_NO_OFFLINE_META` until
  `pnpm fetch` has run online once on that machine for this lockfile. A running instance or
  container needs no change.

- Windows gateway supervision (ADR-0097). `scripts/gateway.ps1 -Action Register` compiles an
  optional watcher, `GraphGoblinGuard.exe`, into the launcher folder's `service\` and registers a
  per-user task that starts it at sign-in and again every minute, at normal priority, so Windows
  relaunches the watcher within a minute of any exit. The watcher restarts a gateway that stops without an operator stop,
  within a bounded attempt budget, drains an idle gateway whose web build is stale and starts it
  again, and leaves a gateway stopped on purpose stopped until a deliberate start or the next
  sign-in. It keeps a redacted `service\health.json` and a rotating `service\watcher.log`. A
  failed check or status write never ends supervision, a corrupt `health.json` is set aside as
  `health.json.invalid`, and after a watcher starts, a restart, a native notice or a workflow
  integration incident needs the configured misses, all observed by the running watcher. The API adds `GET /system/health` and conditional `idleOnly` drains, and records a
  manual stop in `graphgoblin-stop.json` in the data directory when it can; if it cannot, the stop
  still happens. The web shell returns 503 while its build is incomplete. Recovery holds a run whose
  pin or retry evidence is inconsistent instead of continuing it. The web app adds **System
  Health** to the main navigation. The Windows CI job compiles the watcher with its tests and runs
  the supervision and update rehearsals. **Upgrade:** no store reset or data migration. The update
  script now refuses a launcher settings file with enrollment version 1, as the launcher already
  did; re-enroll it with `scripts/install-windows-launcher.ps1`. An installation that set up the
  watcher from an earlier build of this work keeps the old watcher binary and a sign-in-only task
  trigger. Run `scripts/gateway.ps1 -Action Install` to rebuild the watcher (it retires a running
  watcher first and keeps the chosen options), then `-Action Register` once to move the task to
  the new triggers and priority. Register starts the watcher, and Windows then relaunches it within a minute of
  any exit, so run both only when supervision should run. Register refuses a task that is
  disabled in Task Scheduler and changes nothing.
- A Codex turn refused for the ChatGPT plan's usage limit now fails `HARNESS_QUOTA_EXHAUSTED`
  with the provider's message, including when the limit resets ("You've hit your usage limit …
  try again at <time>"). It was reported as `HARNESS_NOT_AUTHENTICATED` with an unrelated line
  from the CLI's stderr: an MCP server that needs its own sign-in logged an OAuth failure, and
  that later stderr line replaced the turn's own error. The turn's own error now decides and
  stderr is a fallback: the CLI's diagnostic log records (timestamp, level, any spans, target,
  such as `rmcp::…`) and the lines that continue them (indented, blank or `Caused by:`) are never
  evidence, and other stderr text replaces the stream's failure only when it outranks
  `turn.failed` or a terminal or pinned error; a tolerated reconnect notice does not count. A
  structured provider error on stderr that restates the stream's quota, authentication or
  transport failure (same code and retry flag) keeps the stream's message, so the reset time
  survives. A real Codex sign-out is still `HARNESS_NOT_AUTHENTICATED`. Codex and Claude
  preflight apply the same rule: a diagnostic log record, such as an MCP server's OAuth failure,
  no longer marks the harness "Sign-in needed" (`auth`), on stderr or in Claude's auth-status
  stdout, while the CLI's own sign-out still does. Claude's 8 KiB stderr window no longer reads
  the partial line left at its start once older output is dropped. No store, format or
  configuration change.

- Add GPT-6.3 Astra (`gpt-6.3-astra`) to Codex and Claude Fable 5.2 (`claude-fable-5-2`) to Claude.
  Both appear enabled on startup alongside earlier versions. Saved defaults and existing switches
  are preserved.

- Bundle Codex SDK and CLI 0.179.0 for GPT-6.3 Astra (#846). The previous CLI could pass
  preflight and then refuse Astra on a ChatGPT login. Source installs should run
  `pnpm install --frozen-lockfile`, rebuild and restart the gateway.
  [Existing binary overrides](docs/guide/06-settings-and-secrets.md#choose-a-model-and-effort)
  still take precedence.

- The Windows installer makes its new or reused launcher folder private before publishing
  (#687). It removes inherited and extra ACL principals from the verified current-user-owned
  local NTFS directory, launcher executable/configuration and four existing bounded logs, granting
  only the current user, SYSTEM and Administrators. Existing file ACLs are never edited: an
  unprivate ordinary file is replaced by a private copy with the same default-stream bytes, basic
  attributes and timestamps. A hard link added after preflight retains its original security and
  bytes. Already-private files keep their identities. Named streams, extended attributes, unusual
  file attributes and files above the bounded copy limits refuse without replacement. Interrupted
  or ambiguous repair retains originals/private copies and refuses retry with recovery guidance.
  The final folder passes the launcher's own private-root and managed-file checks. Preexisting
  links, hard links, changed identities, foreign owners and unavailable entries refuse safely;
  parent folders and unrelated contents are never ACL-repaired.
  New stages, launcher/config outputs, log roots and private copies explicitly select the current
  user as owner at creation, including under a Windows process whose default owner is a group.
  Existing group-owned entries remain refused; no ownership transfer or privilege change occurs.
  **Upgrade:** deliberately stop the gateway and rerun the installer with the same settings to
  repair an older folder. No store, format or key change is needed. The equivalent macOS
  log-root qualification remains with the Mac delivery owner; this change qualifies Windows only.

- Windows launch enrollment remains stable across ordinary build-default and instance-protocol
  changes (#710). Warm clicks reuse an older same-install v2 gateway only with the enrolled
  configured-input digest and verified store targets. Cold starts adopt the fresh full fingerprint
  and require the spawned child's PID. Changed explicit settings, retargeted stores and unrelated
  listeners remain refused; the launcher never rewrites enrollment. **Upgrade:** update API and
  Windows launcher together and deliberately run `scripts/install-windows-launcher.ps1` once for
  enrollment format 2. Older records and gateways without the v2 launch header are refused; stop
  the intended older gateway deliberately before enrolling. No store reset or conversion. Later
  ordinary updates retain this record. Mac-owned launch behavior is unchanged; the shared
  `tooling/fixtures/launch-identity-v2.json` is the parity contract for Mac and Ubuntu consumers.
  Manual warm reuse requires the same explicit settings, including `GG_WEB_DIST`; matching
  effective defaults alone is insufficient. An older running gateway keeps its build defaults;
  a cold start adopts the installed build's defaults, including security defaults. Future security
  default changes need explicit upgrade guidance, and incompatible launch identity needs a new
  protocol boundary. No automatic enrollment rewrite or owner restart occurs.

- New system-chat definitions include inactive cron, webhook, event and poll entries alongside
  immediately usable manual chat (#717). Inactive entries need no runnable placeholders and
  create no registrations; publication, pause and restart retain central gateway ownership.
  Cron entries can freeze saved task instructions, inputs and explicit references into the
  invocation, separately from conversation result/provenance metadata. Origin-chat messages and
  provider sessions are never attached implicitly. Bound system-chat runs, manual or automatic,
  fail with nonresumable `OUTPUT_SCHEMA_MISMATCH` if a success exit or any returned payload lacks
  a valid reply envelope. The engine records `run.failed` instead of `run.finished` and delivers
  no result. Quiet failures without a payload and ordinary unbound loops remain supported.
  **Upgrade:** no reset or data migration is needed; existing system-loop edits, including old
  prompts, are preserved. Only newly generated
  definitions get the entries and automatic-invocation prompt. To use automatic entries in an
  existing loop, explicitly edit its graph and downstream prompts, including an old `respond`
  template, to handle nonmanual saved-task/payload context; adding a trigger alone does not update
  a manual-chat prompt. No stored loop is rewritten or activated automatically. Canonical-template
  provisioning/replacement remains #718. Conversational schedule management and durable
  task/result delivery remain separate work (#703/#719).

- The shared `Button` wraps an overlong label onto further lines when given its boolean `wrap`
  prop, breaking a value with no break of its own anywhere; without it a button keeps its
  one-line label ending in an ellipsis (#668). The run controls and their reviews, the history
  buttons, the Timeline's paging buttons, script recovery, **Start fresh session** and
  `JsonSchemaForm`'s submit button use it in place of the removed `WRAPPING_LABEL` and
  `WRAPPING_SUBMIT` class strings, so the submit button now also breaks a long unbroken label.
  Labels that fit are unchanged. The inspector reflow check measures every wrapping button on its
  own, including the six Timeline paging buttons, the Replay review's footer and **Recover
  script** with its review, and holds each one whose label fits to the build before within
  0.5 px. No upgrade action is needed.

- Add the issue-specific #611 native reset verifier with separate seeder and reset temp roots,
  complete residue inventory, and exact-candidate external admission. This changes test tooling
  only. Its single admitted native qualification reported `verified:true` for candidate
  `79afe7d163821c563c3334d588dd3bfd028f62a2` against `0f8a1f97a3f43c4d96619b0862f9f80276e24f90`
  on one Windows/NTFS host: six positive reset CLI calls and one refused mismatch. See the
  [#611 independent QA record](docs/qa/2026-11-30-611-independent/README.md). No product reset
  change was made; the historical sidecar failure's cause remains UNKNOWN, and no other
  platform or filesystem is qualified.

- Windows launcher evidence and tests (#669) now classify enrollment timeouts, preserve the closed
  measured helper-refusal line in the acceptance summary, and assign explicit evidence modes to
  dispatched launcher and `NativeChecks` flags while preserving fallback modes for default routes.
  The oversized-output fixture now sends valid enrollment JSON with legal whitespace beyond the
  byte limit, returns a valid ownership response, and writes its canary to stderr before the stdout
  flood so only the size guard causes refusal. No production launcher or runtime behavior changes.

- Reset `Keeps` labels now name a non-directory reserved root by its own path even when a hard-link
  alias appears first in the directory listing (#610). Removal eligibility and hard-link handling
  are unchanged. **Upgrade:** rebuild the API; reset behavior changes only in the displayed label.

- The Windows CI job now runs the reset sidecar test file, including nine mandatory cases for native
  final paths, hard links, case aliases and controlled refusals (#602). It records Vitest JSON, the original
  verbose log and a command/source/runner/timing receipt in an exact-file artifact. The serial
  step remains capped at three minutes. PowerShell starts on runner-owned `RUNNER_TEMP`; CI
  validates and creates the separate private test-temp directory before setting process-local
  `TEMP`, `TMP` and `TMPDIR` for Node and pnpm. A failed temp preflight retains a zero-case refusal
  receipt and skips both runtime probes. Linux reset acceptance and coverage thresholds are
  unchanged.

- Store ownership publishes complete, closed records atomically for both directory and database
  leases (#618). Windows can use a bounded exclusive native move when hard links are unavailable;
  unsupported publication on other platforms refuses safely. Failed writes leave only ignored
  staging debris, and unknown legacy owners remain protected without manual-deletion advice.
  **Upgrade:** no stored format, migration or reset change. On non-Windows platforms, both
  the data directory and the database's directory now require storage that permits hard links;
  a store that previously started without that support now refuses. Use hard-link-capable
  storage, or move the stopped store there and update its configured paths, keeping its database,
  master key and artifacts together. Filesystem and mount configuration determine support. See
  [ADR-0093](docs/decisions/ADR-0093-atomic-store-owner-publication.md).
- Windows store ownership rechecks a foreign PID after its WMI identity query (#601). A holder
  confirmed exited is stale even when WMI returned no identity; a failed query or uncheckable PID
  still refuses ownership. The 1,000-user cleanup integration test keeps its real registrations
  while separating fixture setup from cleanup acceptance and recording phase times. The native
  libsql fork-crash investigation remains open. **Upgrade:** rebuild the API. No dependency,
  stored format, migration or reset change.

- `--create-api-key` keeps the operation failure primary when SQLite close or lease cleanup also
  fails. An unconfirmed close retains the acquired writer leases until process exit; after a
  confirmed close, each lease is released once in database-then-directory order (#600).

- Preflight catalog tests (#605) now reject fixture SQLite writer paths passed to either `cli()` or
  `storeBytes()`, including decoded file URLs and paths retained after close. The genuine WAL
  controls write on a private source and copy the database and sidecars to the inspected path.

- Keep **New chat** at the right edge of the chat column (#677). In Goblin the conversation selector
  now takes the remaining width of its row instead of leaving New chat beside it; when enlarged
  text leaves too little room, New chat moves under the selector, still right-aligned. Owner Chat
  keeps New chat in its page header, now right-aligned when the header actions wrap. No upgrade
  action is needed.

- Codex live-suite collection now registers teardown before fixture allocation, joins the full
  setup body before removing its root, and rechecks cancellation before starting the child (#663).
  Deterministic cases hold each awaited boundary, cancel setup, and verify teardown waits for the
  body and real child close before removing the fixture; an unrelated sibling remains intact.
  The cancellation driver also joins its own initial root/sentinel setup after outer abandonment,
  preventing early cleanup or a late inner collection. Existing controlled child-Vitest and
  no-provider adapter checks remain in place. This is a test-fixture repair only; no product
  runtime, provider behavior, dependency or stored data changes.

- Complete the ADR index with each record's title and recorded status, and add the read-only
  `pnpm check:decisions` completeness check to `pnpm check` and the Repository checks CI job (#606).
  The check discovers ADR files at run time and fails on omissions or broken index destinations;
  status truthfulness remains a documentation review, with recorded qualifications preserved.

- Update the shipped Codex model catalog (#615): remove `gpt-5.5` and add enabled `gpt-6.2-sol`
  (GPT-6.2 Sol) and `gpt-6.2-astra` (GPT-6.2 Astra), each with `low` as its default effort and
  `low`, `medium`, `high`, `xhigh`, and `max` as its available efforts. The provider's `ultra`
  level remains outside GraphGoblin's effort vocabulary. The new rows are seeded at the next API
  start; the server's selected default model is unchanged. There is no schema migration, and a
  stored `gpt-5.5` catalog row or saved loop/default value is not removed or rewritten. If saved
  loops or defaults still select GPT-5.5, correct them manually first. After this version has
  started once, stop the API and run this SQL against the GraphGoblin database to remove the old
  harness catalog row:

  ```sql
  DELETE FROM model_catalog
  WHERE harness = 'codex'
    AND model = 'gpt-5.5'
    AND source = 'harness';
  ```

  No insert is needed for the new models.

- Claude launch policy accepts Claude-owned plugins and skills by native provenance markers,
  without fixed name lists (#619). Each turn records their identities. Readiness checks both
  supported launch policies through the same validator using nonpersistent, zero-query native
  initialization, so an unmarked customization or mismatched effective policy cannot report
  ready. Turn failures append recovery guidance with one sentence separator. **Upgrade:**
  Claude Code 2.1.326 is the minimum source-qualified no-query protocol version; update an
  older installed CLI. No stored format, migration, reset or provider credentials change.

- Added six editable draw.io diagrams covering system context, layers, execution, harness
  integrations, installation and delivery (#624). They are hand-drawn `.drawio.svg` files in
  [docs/diagrams/](docs/diagrams/README.md), linked from the docs they illustrate.
  `pnpm check:diagrams`, in `pnpm check` and the Repository checks CI job, fails when a diagram
  does not open (malformed XML in the file, its embedded `<mxfile>` or a page's model; no
  `<diagram>` page; or nothing drawn on a layer), when no Markdown file outside `docs/diagrams/`
  renders a relative link or image to it, or when a rendered Markdown link points at a
  `.drawio.svg` that does not exist. Links are read as a renderer reads them: Markdown with
  micromark and its GFM extensions, raw HTML with parse5. It does not check that a diagram is
  accurate: `AGENTS.md` adds the review rule that a change to how the layers communicate updates
  the layers diagram in the same pull request. See
  [Diagrams](docs/diagrams/README.md#keeping-the-diagrams-accurate). No stored format or API
  changes; `tooling` adds the MIT-licensed dev dependencies `mdast-util-from-markdown`,
  `micromark-extension-gfm`, `mdast-util-gfm` and `parse5`.

- Windows launcher cold starts follow the configured startup timeout
  ([ADR-0092](docs/decisions/ADR-0092-configured-windows-helper-allowance.md)): the enrollment
  and initial ownership checks each allow `max(15, StartupTimeoutSeconds)` seconds, 60 in the
  default installation, instead of the fixed 15 seconds kept by the #459 entry below, so a valid
  check that answers in 16 seconds under a 25-second timeout now succeeds. Held-store rechecks
  still share the store-release wait and use the same allowance as their cap; the installer's own
  enrollment keeps 15 seconds. Concurrent draining of both streams, bounded exit and EOF waits and
  descendant collection stay with the private-job helper (#459, ADR-0086). Helper refusals keep
  their codes and guidance and add the check, the outcome, the launcher-measured time, the
  allowance and the stdout and stderr byte counts, never helper output; a held refusal after a
  failed recheck appends that recheck's observation. A successful check that takes five seconds
  or more leaves one closed `slow-check` record in `launcher.log`. Unknown ownership remains
  protected. This integrates PR #460 onto the current launcher. **Upgrade:** rebuild and
  reinstall the launcher by rerunning `install-windows-launcher.ps1` from the updated checkout;
  the launcher configuration, enrollment and shortcuts keep their format. The store, API and
  stored formats need no migration, reset or manual change. Part of #458.

- API startup keeps its original failure when lock or container cleanup also fails (#560), and
  Windows store recovery reports two more situations precisely (#542, #537). A failed write,
  attestation or close of a newly created lock record now closes its handle once and removes the
  record once, only after proving it is this acquisition's own: a partial record by the identity
  its handle reported before closing, a complete one by its exact random-token bytes, at the
  configured path without following links. A foreign or already removed file is left alone; a
  record that cannot be proven or removed is kept with this process's reservation and named in
  the error. If closing the read-only or mutable SQLite connection fails during container setup,
  both store leases are kept until the process exits, because the connection may still be open;
  otherwise the database lease and then the data-directory lease are each released once, even if
  the first release fails. When cleanup leaves anything to report, the original failure stays
  first in one tagged error with each failed step's label and code and the ownership kept. Shell
  startup prints the original failure as before plus one line such as
  `cleanup also failed: database-close (EIO); ownership retained: ...`, without cleanup
  error messages; the launcher's managed record keeps the original failure's closed cause, and a
  fully settled cleanup throws the original error unchanged. On Windows, when removing this
  process's own emptied recovery guard is denied and a different directory now holds a verified
  live successor (one new UUID marker, a live foreign PID with a matching creation identity,
  unchanged after the identity check), startup keeps its main lock instead of rolling back and
  claims no extra reclamation; an unknown captured guard identity or any unverified state keeps
  the existing rollback. Failed reads of a recovery marker that still exists are labelled
  `observed-marker-read` or `recovery-marker-read` with the marker's UUID, a vetted code and the
  original error as the cause, and failed read-only probes made while classifying a guard-removal
  denial are attached to that error as bounded `probeFailures`. The verified-successor
  acquisition refusal, main owner record reads, reset accounting, the lock formats and the
  managed record format are unchanged, as are returned-container disposal, shutdown and `serve`
  stop. Controlled filesystem faults establish these decisions; they do not identify the cause
  or frequency of earlier Windows recovery failures. See
  [Security and distribution](docs/11-security-and-distribution.md) and
  [ADR-0091](docs/decisions/ADR-0091-bounded-startup-ownership-cleanup.md).

- API startup now prints a refused hard-linked SQLite database as one stack-free line with exit
  code 1 (#533), as it already does for held or unverifiable ownership. Under any of the file's
  names the line names its canonical path and keeps the existing guidance to use one ordinary
  SQLite file so GraphGoblin can establish exclusive ownership, with control characters and line
  separators escaped; it previously printed the same text with a stack trace. The refusal, its
  wording, the untouched database bytes and the released locks are unchanged, as are `--reset`
  and `--create-api-key` output for the same file. The Windows launcher's managed gateway keeps
  its closed `store`/`store-unavailable` record and exit code 74. Other startup failures,
  including unexpected filesystem errors and errors that only repeat this text, keep their stack.
  No store, lock, export or contract change.

- A reset now removes a SQLite sidecar as the directory entry its name opens and keeps every
  other hard link of that file (#538). Before, when a `-wal`, `-shm` or `-journal` file had another
  name in the same directory, the reset could list and unlink whichever name the directory listed
  first. It still reported success and left the surviving name out of Keeps. Now the exact listed
  name is used. Another spelling counts only when it is the one listed name with that file identity,
  or on Windows the listed link the filesystem's final path names in the same directory; otherwise
  the reset refuses. Another top-level name of a removed sidecar is listed under Keeps as
  `another name for <sidecar>` and keeps its bytes. When `GG_DB_URL` spells the database file
  differently from the directory listing, both sidecar spellings must name the same entry or none
  before the store is read. A sidecar that is also one of the reset's lock files or guards, or a
  reserved top-level name, is refused, and earlier lock refusals keep their diagnostics. An
  ambiguity first seen under the locks refuses before removal and releases them. The exported
  manifest check, lock module, store reader and stored formats are unchanged, so no upgrade action
  is needed. Sidecars under 8.3 short names, macOS, and network or non-NTFS volumes are not
  qualified by this change.

- Preflight checks `GG_DEFAULTS` against the model catalog start uses (#545, #546). A Codex
  effort its model does not offer now fails with `EFFORT_UNSUPPORTED`, as start refuses it; an
  omitted Codex effort is a warning, because start accepts it but a run then needs a supported
  effort from its loop or Settings defaults. The Codex `ok` detail names the effort. A current
  store with pending migrations is checked against its stored rows, read as startup reads them
  before migrating, plus the shipped models it lacks, so stored disabled rows, stored-only models
  and stored effort lists count as they do at startup. Missing and empty stores still use the
  shipped catalog. An unsupported or unreadable store still fails its database check; its Codex
  and Claude default checks now warn that they were not checked instead of reporting a result
  from the shipped catalog. `GET /system/preflight` applies the same Codex effort rule. Check IDs,
  the report shape, the Jev and Ollama deferrals and startup policy are unchanged, and preflight
  still changes no database or existing write-ahead log bytes.
  **Upgrade:** rebuild the API. Preflight output parsers must allow the new Codex warning and
  detail text. No schema, stored format or reset change.

- Codex readiness checks and the MCP listing before each turn now wait for the CLI process they
  started to close after a deadline or cancellation (#506). The first failure (timeout,
  cancellation or missing CLI) is kept. The runner asks the process to stop, sends one stronger
  request after one second if it has not exited, and stops waiting after a separate two-second
  allowance. Preflight removes its temporary probe folder once, after its checks have closed. On
  native Windows that removal used to run before a timed-out check had closed, and failed with
  `EBUSY`, leaving the folder. When a check does not confirm that it stopped, the process may
  still be using the folder, so preflight leaves it in place and does not try to remove it. In
  that case, or when the removal after close fails, preflight keeps the check's state and adds a
  fixed problem: `Codex CLI check process did not confirm that it stopped.` or
  `Codex readiness check could not remove its temporary folder.` A check that had passed still
  reports `unknown`. A turn whose MCP listing process did not confirm that it stopped now fails
  `HARNESS_TERMINATION_UNCONFIRMED` with a fixed message naming the listing, even when the turn
  was cancelled, rather than ending as cancelled or as an ordinary listing failure; no turn
  starts. With a custom `cancelGraceMs` shorter than the two-second allowance, a cancelled turn
  can instead end with the harness's generic termination message and the same code. The Codex
  live smoke suite now creates its working directory only when it runs with `LIVE=1`, so
  ordinary test runs no longer leave an empty `graphgoblin-live-*` directory in the temporary
  folder (#511). Folders left by earlier runs are not removed automatically. No store, schema,
  API or format change.

- The Codex and Claude Code plugin builders explain refused rebuilds and failed replacements
  (#464, #465, #468). A refusal now names the destination, the affected entries and the recovery
  (an unused `--out`, or inspecting the old output and moving it aside). It says whether the
  output's marker from this builder lists a different file inventory, an entry is unexpected or
  modified, the marker is missing or invalid, or generated files or folders are missing. Formerly
  a valid marker with a changed inventory was reported as unowned, and a missing generated folder
  surfaced a raw `ENOENT`. A failed replacement keeps its original error together with any restore
  or cleanup failure (an `AggregateError` whose `cause` is the original), and says where the
  previous output or staging directory remains, or that the complete new output was already
  published before cleanup failed. Both builders now refuse source entries they would not package
  before touching the output: in the Codex plugin folder, anything besides the manifest,
  `.mcp.json` and each skill's `SKILL.md`; for Claude, anything besides its plugin folder's
  manifest, runtime guard and `design-draft.md`, the three shared `SKILL.md` files, and a
  regular-file `README.md`. Links are refused, not followed. The Claude build also fails, naming
  the missing text, if the shared run-loop skill loses the `## 1. Find the loop` heading or the
  draft-consent sentence it adapts. Generated bytes, the marker format and the replacement rules
  are unchanged. **Upgrade:** move any other file out of the plugin source folders, including
  editor or operating-system files such as `.DS_Store`. After adding or removing a skill, move the
  previous output aside or assemble to an unused `--out`.

- `runs.get` and `runs.observation` in `@graphgoblin/api-client` report a successful response whose
  body the connection cut short as `GraphGoblinApiError` with `status: 0` and the new code
  `RESPONSE_INTERRUPTED`, keeping the native read error as `cause` (#561). They used to reject
  with the raw `TypeError`, which offline handling did not recognise. They read the body from the
  original `Response` and classify only a failed read of a native GET response while the caller's
  signal is live; an abort keeps its identical reason, and malformed JSON, HTTP refusals
  (including a refusal with a truncated body), constructed responses and locked or used bodies
  keep their existing errors. Raw `client.GET`, other wrappers, writes, `parseAs: 'stream'` and
  SSE are unchanged. No store, schema or format change.

- A record's JSON Value in the structured editor, such as a declared variable's JSON Schema in
  Variables, refuses an own member named `__proto__` at any depth instead of saving the value
  without it (#527). The form's copy of a parsed value cannot keep that member, so the Value used
  to accept the text and autosave the schema narrowed. It now holds the text exactly as typed,
  marked invalid and described by
  `<member path>: This member name cannot be saved. Rename or remove it.` (for example
  `properties.__proto__` or `anyOf.1.__proto__`), beside its Discard button. The draft keeps the
  entry's last complete value, neighbouring fields still save, and Publish is refused until the
  member is renamed or removed or the text is discarded; Discard returns focus to the Value's
  editor. `__proto__` inside a string and members named `constructor`, `prototype`, `__proto` or
  `proto__` are ordinary and saved as entered. A rule the record's own schema gives, such as the
  Codex override key rule (#429), still takes precedence with its own message. No stored, export
  or device-draft format changes, and no stored value is rewritten.
  [Schema-driven forms](docs/09-frontend-and-pwa.md#what-shipped-in-m5-first-pass-draft)

- A schema error inside a committed JSON Value is shown on that Value (#521). A Codex override
  whose Value nests a refused key, such as `{"outer":{"team docs":true}}`, used to leave the Value
  without an inline message, invalid state or description, and its issue link could focus a valid
  dotted sibling entry such as `example.outer` instead. The owning Value is now marked invalid and
  described by `<path from the value>: <message>`, and the issue links in the node dialog and on
  the canvas focus it. An error about the key itself stays on its Key, other rows stay clear, and
  correcting the member clears the error and lets the draft save and publish.

- A structured section opened with **Edit as JSON** shows the diagnostic for its committed content
  at once (#522). Opening it over a refused value, such as an override key `bad key`, used to show
  no rule and leave **Apply JSON** enabled until the text was edited. The opening text is now
  checked by the same validator as typed text, parent rules included: refused content shows its
  message inline from the first render, marks the editor invalid and disables Apply. The
  diagnostic is passive: it holds no input, offers no discard, adds no undo step and changes no
  save or publish state. It follows sibling changes, returns after **Cancel JSON** with focus kept
  on Cancel, and valid opening content keeps its ordinary controls.

- The editor header no longer reads **All changes saved** while a field holds input that exists
  only in this window (#526). Unparsed or unapplied JSON, an incomplete number or schedule and a
  refused Value (#527) are held apart from the draft, whose saves go on without them. While such
  input exists the save status shows a second segment, **Field input kept in this window only**,
  and the draft part names what was kept: **Draft saved** for a server copy, or **Draft saved on
  this device only**, **Draft kept in this window only**, **Offline: draft saved on this device**
  or **Offline: draft kept in this window only**. One polite announcement says **Field input kept
  in this window only** as held input begins, inside the node dialog while it is open and on the
  page otherwise, and nothing more is announced while typing continues. Correcting or discarding
  the field returns the ordinary status, and a reload restores only the complete draft. The
  indicator changes nothing in the save state, drafts, API or device storage, and other statuses
  read as before.

- A selected connection's **Remove connection** (and **Reset route**) stays inside the canvas
  after Fit view, and wholly hittable in the reproduced desktop, coarse-pointer and narrow
  layouts (#479). With the side panels collapsed, Fit put a Decision loop-back's label about
  31 px under the canvas's top, so the toolbar above it was clipped: only its bottom 13.5 px drew
  on a desktop, and a coarse pointer's 44 px target lost part of its height in the opening and
  both Fits. The row of controls is now placed from the canvas pane and its own measured box,
  8 px inside the pane: above its label as before when it fits, otherwise 18 px below the label
  when that fits and covers no segment handle or card port, otherwise clamped inside the pane on
  the side with more room. Views that already had room above keep the toolbar exactly where it
  was; a label that leaves the canvas takes the toolbar with it; on a 320 px window a row with
  **Crosses a card**, **Reset route** and **Remove connection** wraps with **Remove connection**
  last. Fit, pans and zooms re-place it and never save or add history; a pan re-renders the
  toolbar only when its place changes, while a zoom re-renders it through the zoom subscription
  its handles already had. A held **Reset route** keeps its place until the view changes, so
  later presses still land on it, and a shared id's note stays on the far side of the controls.
  Known limits: on very small coarse-pointer canvases (320 × 568) the row can sit partly under
  the canvas's zoom controls, its centre still hittable; and where Below would cover a port and
  below is the roomier side, the clamped row stays there over the port while the connection is
  selected. Fit view, its padding, saved routes and labels, the gesture gate and every refusal
  are unchanged; no stored format or API change.

- Windows launcher evidence records the native warm review-1 regressions (#566, #544) as their
  own required `warm-review1` case. That test ran outside every recorded case, so its fixture and
  gateway cleanup records had no case scope and were rejected, and a passing native run finalized
  as `incomplete` with `records-rejected`. Its records now carry the case and subtest, its start,
  end, subtests and child processes are required like the other cases', and the schema, the
  rejection rule and the finalize gate are unchanged. No stored, export or contract change.

- `@graphgoblin/domain` source analysis has one producer per count and diagnostic (#476, #477).
  `renameLoopNode` now reports `repairedSources` (each rewritten reference span in an expression,
  template or mutation pointer, once), `repairedConnections` (each edge with a moved end, once, so
  a self-edge counts one) and `repairedEndpoints` (each edge end moved, so both ends of a self-edge)
  instead of the combined `repairedReferences`, which is removed with no alias. The editor's rename
  notice takes its reference count from `repairedSources` and its connection count from
  `repairedConnections` instead of recounting edges, and still counts a self-edge as one
  connection. The redundant
  `syntaxIssues` export is removed: `validateLoop` remains the only producer of
  `TEMPLATE_INVALID` and `EXPRESSION_INVALID`, with the same paths, messages and order.
  `findAuthoredSources` stays as a discovery helper. Upgrade note: code that read
  `repairedReferences` reads the separate counts instead, and code that called `syntaxIssues` filters
  `validateLoop` by those two codes. No stored, export, device-draft or contract format changes,
  and no repairs, warnings or notice wording change.

- `GET /loops/{id}/versions/{versionId}` serves a stored record as the current
  `LoopVersionRecordSchema` reads it (#525). A current-format record that omits a field the schema
  defaults, such as an inference node's `harness` in a hand-authored draft-run snapshot, is served
  with that default (effective `codex`), where it could previously answer `500 RESPONSE_INVALID`.
  The stored row is not rewritten and a snapshot keeps its immutability protection. The owner and
  matching-version checks (404 `LOOP_NOT_FOUND` or `VERSION_NOT_FOUND`), the retired Event refusal
  (409 `LOOP_UPGRADE_REQUIRED`) and the sanitized `500 RESPONSE_INVALID` for a record the current
  schema refuses are unchanged. The rule is this endpoint's: loop detail, version history and
  export serve their records as before.
  [Explicit version reads](docs/07-api-and-streaming.md#pinned-definitions-adr-0041)
  **Upgrade:** rebuild the API. No schema, stored format or reset change; no stored content is
  converted.

- The run inspector and the shared header reflow at 320 px with 200% text (#563). The header grows
  and wraps instead of a fixed 56 px row (Menu on its own row below 640 px, wrapping links from
  640 px, the menu panel under its real bottom edge); the inspector's page is one shrinkable
  column; the complete run ID, replay origin, Resume reason and the selected event's titles and
  values wrap anywhere, with the ID still selected and copied exactly; the run controls take at
  most half the run header from 640 px, so enlarged text no longer covers the run ID at 1440 px;
  and inspector, review, history and Timeline paging buttons wrap their labels instead of
  cutting them short. A run waiting for input keeps its prompt and form inside the **Input
  requested** card (with or without an input schema): `JsonSchemaForm`'s submit button, also
  **Start run** on New run, wraps its label instead of widening the form. Layouts that fit are
  unchanged within 0.5 px, and DOM order, names, the
  keyboard order and the Timeline's single Tab stop are kept. No text is hidden, shortened or
  made smaller.

- The run inspector sends a write only under the accepted API key it was chosen under (#562).
  Pause, resume, cancel, replay, script recovery, **Start fresh session**, input and signal answers
  and the delete-ready preview and confirmation are bound to the key store's opaque credential
  generation, and the app's API-key fetch compares it in the step that reads the key to send,
  after every queued and middleware await, so a change in another tab, a rejection, forgetting the
  key or accepting the same key again after a rejection sends nothing chosen before it. An open
  review closes and says so ("Review closed: this browser's API key changed. Nothing was sent.
  …"), returning focus to its trigger or its status line, never taking it from the API key panel;
  a queued write reports "Not sent: this browser's API key changed before … was sent."; a write
  already sent stays the one request and, if it settles under another key, shows neither its IDs,
  its error nor its new run and does not navigate, only that it was requested. Saving the key that
  is already accepted keeps reviews and consent. Server authorization, the actor model, the
  event-qualified header and #575's outage boundaries are unchanged.

- The Windows launcher installer refuses a PWA shortcut, or an existing launcher output, that
  Windows reports as a link or other reparse point, as files in cloud-synced folders can be, and
  says to use ordinary local paths that are not synced (#499). The source is refused from the
  attributes already read, before its digest, any stage or any shortcut read. The check just
  before publication reads the selected `-PwaShortcut` path again rather than only its earlier
  target, so a path that now reaches the same file through a link is refused the same way, without
  hashing. "The PWA shortcut changed during preparation" now means only a different, missing or
  modified file. A file symbolic link source, previously followed to its target, is now refused.
  An output refusal names the parameter that selected it (`-InstallDir`, `-DesktopShortcut`,
  `-StartMenuShortcut` or `-PinnedShortcut`). Collision refusals still come first, and the
  directory and extension refusals and staged publication with rollback are unchanged. The
  installer recognizes only the reparse attribute Windows reports: it adds no sync-service support
  and does not promise that a service will not download a refused placeholder. The install and
  troubleshooting guides cover redirected and synced Desktop folders.
  **Upgrade:** if your Chrome shortcut or launcher outputs are in a synced folder, copy the
  shortcut to an ordinary local folder and rerun the installer with explicit `-PwaShortcut`,
  `-InstallDir`, `-DesktopShortcut` and `-StartMenuShortcut` paths. No store, export or
  stored-data change.

- The Windows launcher reuses a running gateway without waiting for helpers, locks or the
  checkout's files (#566, #544, ADR-0090). `/healthz` adds `X-GraphGoblin-Launch-Identity`, a
  versioned digest of the effective non-secret settings and canonical store and serving paths that
  ignores the Node runtime and build. The installer enrolls it once through the configured runtime
  and binds it to the launcher's exact checkout, Node, data-directory, port and `GG_*` inputs; a
  click first probes the port and reuses a ready gateway with that identity whose store still
  resolves to the enrolled locations. Startup locks, helper containment and the full fingerprint
  check apply only to cold start, which also refuses settings that drifted from the enrollment.
  Under a host job policy that refuses process creation, a warm click now succeeds without
  attempting one; a cold start still refuses. A configuration changed while a click waited, a
  retargeted store alias (including one that now names a different object differing only in
  letter case), a matching gateway whose `/app/` answers 404 or 410, and an occupied but silent
  port are refused without stopping anything; the missing web shell is refused at once. Both
  health digests and the enrollment come from one observation of the store and serving paths.
  Simultaneous clicks open one PWA window, a click whose window time is nearly spent never starts
  Chrome late, and a missing or refused Chrome start names the running gateway's address. The full
  fingerprint, `/healthz` body and other headers are unchanged.
  **Upgrade:** a coordinated cutover. Shut down a running gateway from an earlier build
  deliberately once, update and build the checkout, then rerun
  `scripts/install-windows-launcher.ps1`; a launcher JSON without enrollment is refused until
  then. Rerun the installer after editing the launcher's Repo, Node, DataDir, Port or overrides.
  No store, export or stored-data change.

- `pnpm check:qa --base <ref>` checks the QA packet paths selected for publication before a
  delivery publishes them (#524). It selects the `docs/qa` paths changed from the merge base with
  that ref to the working tree, including staged, unstaged and untracked files, and checks their
  Markdown with the repository Prettier configuration even where an archive ignore rule hides it
  from `pnpm format:check`. Opaque originals are listed with their SHA-256 and left untouched, a
  newly added Markdown file named as an original is refused, and selected paths a sparse checkout
  lacks fail as not checked. The check is read-only and local: `pnpm format:check` and CI remain
  the full gates. Immutable Markdown originals are stored as `*.md.txt`, with their hashes in the
  packet manifest. Historical QA artifacts, the hosted formatter and coverage thresholds are
  unchanged.

- The Template image CI job also checks that the built image's installed jsonata carries
  `patches/jsonata@2.2.2.patch` (#467). A separate step runs the image under the template
  step's isolation (no network, read-only, no capabilities or new privileges) from
  `/app/apps/api` and calls the compiled `@graphgoblin/domain` there with finite expressions: an
  ordinary expression and a flat literal wider than the 200-level depth limit evaluate at the
  default limits; `1` with `maxDepth: 0` and with `timeoutMs: -1` is refused with reason `depth`
  or `time` and its exact message; and the same cached source then evaluates normally. It prints
  one JSON line to the job log. The licence ledger now records what the patch does and what a
  jsonata upgrade must show before the patch is reapplied, rebased or removed. The template
  checks, the job's budget, the patch and lockfile, the evaluator's defaults and the product's
  behaviour are unchanged; no dependency or licence changes.

- API process tests no longer start Ollama model discovery by default (#565). The disposable
  built-entry fixture drops inherited `GG_*`, `JEV_API_KEY` and `NODE_V8_COVERAGE` and now sets
  `GG_OLLAMA_ENABLED=false` itself, so its children no longer fall back to the product default
  (on), which sent discovery to `http://127.0.0.1:11434`. The in-process `main()`
  case adopts the same values through reversible environment stubs and also clears an inherited
  `JEV_API_KEY`. A test that owns a provider endpoint still opts in per child. A new regression
  test starts both the built entry and in-process `main()` against a stand-in Ollama listener it
  owns: no request with the fixture default, exactly one model-list request with an explicit
  opt-in. Only discovery is fixed; children keep the host network. Each fixture owns its own
  temporary store and the children it starts. Its API port is a reservation shared only by
  cooperating fixtures in the same Vitest run, after point-in-time bind checks, while
  test-owned listeners bind port 0 and use whatever ephemeral port the OS assigns. The Windows
  launcher CI job now also runs `main.test.ts` as its last step after a successful build, giving
  the Windows-only startup and log-folder refusal cases a maintained Windows venue without
  changing the native or evidence steps' outcomes. Production configuration and defaults are
  unchanged; existing tests keep their time limits, assertions and retries, and coverage
  thresholds are unchanged.

- A Windows API startup racing stale lock recovery now reports ordinary store contention when
  a denied guard-directory removal reveals a verified live successor (#581). Acquisition skips
  shared removal when the guard is absent and checks it again if another process removed the
  observed stale marker during a read or deletion. If the empty guard survives and this caller
  removes it, confirmed reset counts that reclamation. A denial with unverified ownership retains
  its filesystem diagnostic. These rechecks are bounded: if the marker disappears during the
  eighth acquisition attempt's read, or the stale-marker unlink on that final attempt finds it
  already gone, startup reports that store ownership could not be verified at the acquisition
  attempt limit (managed cause `store-ownership-unverified`) rather than naming a live owner. The
  read-only status check used by `--reset` and the launcher likewise reports the guard as held,
  with that uncertainty, after eight unsettled observations.

- The run inspector treats its event stream's transport failure as an outage of the run it shows
  from that moment (#575). Previously a run read already in flight when the API listener
  stopped could answer successfully afterwards and leave the run current: no **Last observed,
  may be out of date** warning, and Pause, Cancel, Replay and Submit input still available. Now
  the run stays on screen as last observed with its typed answer kept, every write, including
  one already queued or submitted from the keyboard, is refused at once, and only a run read
  started after the loss makes the run current again. Refused stream reconnection attempts
  trigger no further rereads. A stream that opens again records a new loss when it drops, or when
  its reconnection is refused after it ended otherwise, such as the graceful close the API sends
  when it shuts down. HTTP refusals, graceful closes and other stream errors are not losses
  themselves. No stored, export or contract change.

- Database inspection preserves literal `%`, `#`, `?`, spaces and Unicode in file names,
  keeps read-only SQLite mode intact, and refuses missing files without creating a different
  database. Default database configuration also encodes the data directory as a file URL.
  No store format change or stored-content rewrite is required.
  **Upgrade:** with `GG_DB_URL` unset, a data directory path containing a percent escape now
  selects a different database file: `GG_DATA_DIR='/example/active %41'` used to open
  `/example/active A/graphgoblin.db` and now opens `/example/active %41/graphgoblin.db`. If that
  file is absent, startup creates an empty store, so existing data seems missing and new writes go to it. The earlier
  database is not changed or removed, and `master.key` and artifacts stay in the data directory.
  Before the first start, identify the earlier database from evidence, stop its gateway and back
  it up with its `-wal`/`-shm` files, `master.key` and artifacts. A shell start can then keep
  `GG_DATA_DIR` and set an escaped `GG_DB_URL` for that file; the macOS launcher accepts no
  external database, so restore the stopped store into an empty data directory instead. This is not
  a format change: do not reset. See
  [Same-format upgrade: default database location](docs/guide/08-offline-upgrade.md#same-format-upgrade-default-database-location).

- Optional per-user macOS Finder and Dock launcher for a built checkout on Apple Silicon,
  macOS 15 or later, with a saved native Node 22.22.2+ path. Install with
  `bash scripts/install-macos-launcher.sh`; it builds `~/Applications/GraphGoblin.app`, starts
  or reuses the verified local instance and opens the default browser. Hide keeps the launch
  going; Quit never stops an already started gateway, and closing the browser leaves work
  running. Managed replacement preserves the installation identity; alternate app names keep
  independent identities and logs. Private gateway logs share the existing bounded writer,
  with a Darwin directory reservation and a local-key check after both writer leases.
  Installation and cold launch tolerate malformed inherited locale values.
  Managed replacement applies the same file permission rules to admission and cleanup, checks
  every managed bundle object for unexpected ACL entries, and refuses case-alias overlaps
  between the app and its inputs before publication.
  Graphical and headless launches now deliver a conservative outcome when a system call remains
  blocked past the attempt budget, and refuse a successful handoff that arrives after the budget
  or Quit. This does not grant folder permissions or stop a gateway whose start was committed.
  **Setup:** an existing store needs its owned local `master.key`; external database paths and
  shell-only master-key overrides are unsupported by this launcher. Keep Node and the checkout
  at their saved paths or rerun the installer. No format change or migration. Part of #456 and
  #326; owner acceptance is tracked separately. See ADR-0082.

- Windows launcher evidence records a test that node:test cancels as failed at its cancellation,
  as node:test reports it (#534). Cancellations include the test's own timeout, a parent or the
  whole run that finished first, and a subtest started after its parent ended. The end record
  previously waited for the test body, which node:test no longer awaits, so a cancelled body
  that later returned could be recorded as passing, and one still running at exit as never ended.
  A later return or throw of the body adds no second end, and an earlier failure keeps its own
  failure fields. Cleanup and child records the body writes afterwards stay in its test's scope.
  Subtests still running when their parent ends count among the parent's failed subtests. A
  regression test also covers one totals row that keeps its own sum but contradicts its
  contention trial in any count (#539). Such a row never completes the trial, and the valid
  observations are still uploaded. The acceptance suite's assertions, timeouts and TAP output
  are unchanged. No stored, export or contract change.

- MCP `describe_loop` and `start_run` resolve `loopId` as an exact ID of one of the caller's
  loops first, then as a full loop name under the API's name rule: trimmed, whitespace runs
  collapsed to one space and lowercased, without Unicode normalization or locale-dependent case
  folding (#473, #516). Part of a name returns `LOOP_NOT_FOUND`, and equivalent names from an
  inconsistent upstream return `AMBIGUOUS_LOOP_NAME`. Display names keep their stored spelling.
  The `list_loops` `query` remains a separate trimmed, case-insensitive substring filter. The
  user guide, docs/09 and the shared run-loop skill used by the Codex and Claude plugins now
  describe this lookup. No store, schema or format change.

- Authored-failure cleanup (#554). Run behaviour for supported definitions is unchanged. The
  engine's `HandlerServices` no longer offers `render`, which no handler called; authored
  fields keep rendering through the helpers that report their boundary. Context-mutation
  operations no longer declare a `schema` authored fact that no supported path produced: a
  `coerce` schema that does not compile was and remains a validation error that goes through
  the repair policy. An exception thrown while validating reaches only the operation's ordinary
  error mapper, so inference transforms let it propagate instead of reporting it as an authored
  schema failure; only synthetic non-JSON values in direct domain calls have been shown to reach
  this path. A `coerce` source that is not an RFC 6901 pointer remains refused by the contract.
  The [execution engine](docs/05-execution-engine.md#authored-boundary-identifiers) document
  now lists the closed `failure.details.boundary` identifiers for API and MCP clients. No stored
  data, contract or API change.
- The run inspector keeps the last run it read through an API or browser outage (#416). The run
  section used to disappear behind the offline message as soon as a refresh failed. It now keeps
  the record's status, failure, result, wait form and delivery or finalization state under
  **Last observed, may be out of date**, with a notice saying whether the browser is offline,
  the API cannot be reached or the run is being read again. Only a run read with an in-memory
  receipt qualifies: a real, non-manual, contract-valid GET from the current client, cache, query
  and credentials. Cache seeds, manual writes, retired requests and cold loads stay unavailable.
  A definitive HTTP refusal retires the receipt and shows its ordinary error. A successful GET
  whose body does not match the contract retires the receipt too, without changing the ordinary
  query result, which keeps that body. A later transport failure cannot bring the fallback back,
  although its ordinary offline error can replace an earlier HTTP message. Nodes show their
  recorded IDs and summaries that no qualified read supplied are omitted. The execution context
  stays, with the pinned definition shown as unavailable and a cancellation's actor and sequence
  numbers only from a qualified observation; a selected exit event keeps its own explanation of a
  missing value. Every control that writes (pause, cancel, resume, replay, script recovery, Start
  fresh session, input and signal answers, the delete-ready preview and confirmation) stays
  unavailable until a run read that started after the outage began has committed; reconnecting, a
  health probe or an open stream alone does not unlock it. One run's own outage does not carry
  over to another run opened in the same view; a browser disconnect applies to every run. Open
  reviews close, late previews are discarded, and a command queued across a loss, reconnect or
  A → B → A visit reports **Not sent** instead of sending. Drafts of the same wait, reading and
  Cancel keep working, and a write already sent keeps its real outcome; nothing is replayed. While
  a script recovery already sent is unresolved, no replacement review opens over it, so its late
  failure or success is still reported. A sent delete-ready confirmation holds its review the same
  way while that review is open, was expired by an outage or was closed by withholding the run
  section; an outage, reconnect or the section shown again does not release that hold. Only after
  the browser itself has dismissed that review (as on a repeated Esc) may a new review open and
  read a new preview, and it cannot be confirmed until the first confirmation settles. The first
  confirmation's outcome is then reported beside the controls, not in the newer review; if the
  API could not be reached, it says the change may or may not have been saved. A confirmation's
  failure is shown in its own review only while that review is open and current, and otherwise
  beside the controls. Start fresh session additionally needs a post-outage observation
  of the same failure and still sends that failure's own sequence; a choice queued before a
  failure of the observation read alone stays spent after that read recovers, including through a
  removed and recreated query or another accepted API key. That choice, a script recovery retry
  and a delete-ready confirmation belong to the inspector view rather than its run section; their
  reviews stay with the section. When the section is withheld until a run read under another
  accepted key qualifies, after a browser loss the view recorded, the controls shown again stay
  disabled while the action is pending, so that fresh read cannot offer a second retry or
  confirmation, and then report its actual outcome (**Not sent**, the retry's own error, or that a
  confirmation may or may not have been saved) rather than losing it. Another run or a later visit
  shows neither its pending state nor its outcome. At most
  one extra deduplicated read per outage is added, of the run or, where Start fresh session needs
  it, the observation. The Timeline and the thread keep their behaviour. No persistent format,
  store, export or contract change.

- The Timeline's sequence column now fits the widest number shown instead of a fixed 30 px track
  (#420), so five-, six-digit and longer sequences show in full beside their event type, and rows,
  the title count, the window summary and the sequence form wrap on narrow screens and with
  enlarged text. Selection, keyboard movement, paging, Follow live and the history budgets are
  unchanged.

- The run inspector header shows the outcome the Timeline shows (#386). The run record is projected
  after its event is published, so a refresh could still be in flight, or return the earlier status
  at the terminal event's sequence, and the header kept saying running. The header now also follows
  the latest observed lifecycle event (streamed batches, whatever history window is browsed, and the
  run observation), shows a recorded `failed`, `cancelled`, `exhausted` or `succeeded` outcome with
  **Status from event #N; the run record is updating.** in place of the stale position, and shows
  **Updating status…** while a start or resume has superseded an outcome, or a newer record could
  include an unseen resume. Provider-owned evidence survives route changes for at most twenty
  runs and keeps only lifecycle sequences/statuses and four recent record positions per run, in
  memory. A record needs a successful, non-aborted, matching run read from the current client, query
  cache and credential generation before its position can supply a status. Rejection and same-key
  recovery retire old streams and follower reads; evicted entries cannot be restored by late work.
  Current terminal evidence at the known tail stays event-qualified while an agreeing cached row
  awaits its own fresh receipt. A response naming another run is refused before it replaces the
  requested run's cached row or borrows its prior receipt; the ordinary read error retains earlier
  evidence. Same-key recovery cancels outstanding queries and refreshes active reads once through
  the existing API key panel, so a quiet inspector can settle without a new event or manual refresh.
  Management API and owner Chat (Chat and Devices) requests each keep the credential identity and
  generation they were sent under. A delayed 401 from an older generation, such as a Devices list
  still pending after the owner opened a run, cannot reject the recovered key, reopen the key form
  or clear the inspector's freshly verified status; its caller still receives that 401. A matching
  current-generation 401 still rejects, including one sent through the same reused owner Chat
  client. An already accepted unchanged key causes no refresh.
  A retained device cursor is only a negative hint against promoting an older outcome, never status
  authority; fresh matching terminal reads still converge without new streamed events. A terminal
  record's node is qualified as **Last node in run record**; event-derived outcomes and neutral
  synchronization hide stale positions. Presentation only: the record, controls, recovery, delivery
  and refresh polling are unchanged. Regressions also cover appended patch values (#385), which
  already show each `add` operation's recorded value with Before absent. No persistent format,
  store, export or contract change.

- Runs now identify failed authored fields in script, heartbeat, decision, wait, subloop and inference nodes and in templated working directories (#486). The message names the field, gives a correction and explains when a provider result was already received. Correct the reported field and start a fresh run from the corrected definition. The UI's **New run** uses a published version, so publish the correction before starting it there; to test an unpublished saved draft through the API, use `POST /loops/{id}/runs` with the editable draft's `versionId` and `allowDraft: true`. Terminal file returns record a failed delivery receipt. Previously recorded history retains its original copy and recovery eligibility. [Execution details](docs/decisions/ADR-0088-authored-execution-failures.md)

- Claude no longer reports a missing CLI when Windows refused the working directory (#364).
  Windows refuses a missing working directory, one that is a file and one longer than 258
  characters with the same spawn `ENOENT` as a missing executable. After a refused start the
  adapter now reads, without changing anything, the configured executable's full path (with the
  `.com` and `.exe` forms Windows also tries) and the working directory, and reports only what
  that establishes: `cli-missing`/`HARNESS_NOT_INSTALLED` when that executable path is absent;
  `HARNESS_INVALID_CONFIGURATION` (not resumable) when a turn's working directory does not exist
  or is not a folder; otherwise an `unknown` preflight or `HARNESS_TURN_FAILED` turn whose fixed
  text names the 258-character limit when the path exceeds it, or both possible causes. An
  executable named without a full path that cannot be started is now `unknown` rather than
  `cli-missing`. Refused starts stay `definitely-not-submitted`; cancellation, deadlines and
  unconfirmed termination keep precedence; no message contains a path or native error text. A
  refused start in a working directory of 260 characters or more no longer raises an uncaught
  `read ENOTCONN` pipe error that could stop the API, and a later error of a started CLI, such
  as a failed kill, is no longer taken for a refused start. No store, export or contract change.

- Offline `--preflight` admits missing shipped model seeds in memory using the same stored-first
  catalog projection as startup (#448). Existing stored metadata and disabled rows retain
  precedence, with the existing warning/refusal policy. Preflight does not seed, refresh or
  migrate the store; database bytes, stored rows and an existing WAL remain unchanged. SQLite's
  read-only open may create or update `-shm` and, if a WAL-mode store has no `-wal`, create an
  empty one (no frames, so no stored data).
  **Upgrade:** rebuild the API. No schema, stored format or reset change.

- Document explicit Windows batch-file invocation and pinned-definition recovery for
  `SCRIPT_START_FAILED` (#362). Current process-start containment is retained; native regression
  tests now cover both `.cmd` and `.bat` refusals with a successful explicit-shell control.

- System preflight reports a fixed `plugins.codex` warning after the Codex CLI/login check
  passes, and Settings displays the same scope notice in its Codex card (#442): loaded plugin
  tools are not verified by this check. CLI inventory commands are useful for investigation,
  but do not prove every enabled plugin loaded. Readiness, authentication, exit status and
  plugin inheritance/overrides keep their existing behavior; no new probe or repair runs.
  **Upgrade:** rebuild the API and web app. Preflight output parsers must allow the new warning
  row and warning count. No schema, stored format or reset change.

- Codex structured calls create short scratch names with exclusive `mkdir` in at most four
  attempts (three `EEXIST` retries), preserving every colliding directory (#363). The existing
  managed SDK 0.160.0 patch also shortens its schema-directory `mkdtemp` prefix to `gg-schema-`,
  retaining schema enforcement and normal/error/abort cleanup (ADR-0087). Real-SDK/harmless-CLI
  verification at the measured 226-character Windows temp root observes a 249-character adapter
  scratch, 243-character SDK schema directory and 255-character schema file; ordinary OS/CLI
  limits remain. Request/configured working directories and cleanup precedence are unchanged.
  **Upgrade:** reinstall dependencies from the updated frozen lockfile, then rebuild the API.
  No SDK version, dependency, stored schema/format or reset change.

- Clarify that an enabled Codex model and a ready preflight do not establish current access
  for the API user's login and provider endpoint. Recognized Codex inference-turn refusals retain
  the provider's explanation; LLM decisions retain only a safe failure category. The guide
  describes deliberate supported-model/login selection without automatic fallback or an
  API-key-only promise (#427).
- Reconcile Codex sandbox documentation and source comments: the authored sandbox permission
  level is explicit, while Windows backend selection remains inherited unless explicitly
  overridden. No sandbox permissions or backend behavior changed (#365).

- Windows launcher identity and ownership checks own their descendants in private Windows jobs
  (#459), drain both output streams within a bounded work window and collect failed checks
  before displaying errors. Initial checks retain the 15-second work cap, with up to two seconds
  for cleanup; held-store retries reserve that cleanup time and retain the last held guidance
  when a conclusive new sample cannot fit. Raw helper output is never displayed or logged.
  Ownership output is parsed once as strict JSON before whitespace normalization; duplicate
  decoded keys, unknown fields and JavaScript-only syntax refuse startup. Cleanup is confirmed
  only when the complete process/job/stream observation finishes before the two-second deadline;
  a later completion keeps the unconfirmed-cleanup outcome (D166).
  Caller admission now carries one absolute work cutoff through helper preparation, creation,
  validation and result consumption. Setup cannot restart the held retry's clock or admit a
  free sample inside its reserved cleanup interval; equality at the cutoff refuses (D167).
  **Upgrade:** rebuild and reinstall the launcher. Windows 10 or Windows Server 2016 or later
  with compatible nested jobs is required, including for warm shortcut clicks. A restricted host
  can refuse the shortcut while an existing gateway remains callable at its current address.
  No store, lock or export format change and no reset. PR #460 remains separately held.

- API startup now prints one stack-free line for held or unverifiable data-directory,
  SQLite-file and reclamation ownership, with exit code 1 (#409). It keeps the lock path and
  verification reason, gives guidance for live and unknown owners, and escapes control characters
  and line separators in the explanation. Lock records, acquisition rules, managed startup
  categories and unrelated diagnostics are unchanged.

- `--reset` manifests and output account for both writer locks and their `.reclaim` guards
  (#434). The dry run and the confirmed manifest list `<database-file>.graphgoblin.lock` and
  `graphgoblin.lock` as the reset's own locks, removed on release, where the confirmed manifest
  previously listed its own database lock under Keeps as unrelated data. A stale lock file or
  `.reclaim` guard is listed as reclaimed when the reset takes that lock, instead of being kept
  (the database lock and its guard) or omitted (the data-directory guard); the stale lock of
  another database, an abandoned guard staging directory and a hard link of a lock stay under
  Keeps and are never removed. Each lock file and guard is listed once under the name the
  directory shows, matched by filesystem identity rather than letter case, so a spelling the
  volume equates with the lock name (such as `ΟΣ-1.DB.GRAPHGOBLIN.LOCK` for
  `οσ-1.db.graphgoblin.lock` on NTFS, whose `Σ` JavaScript lowercases to a final `ς`) is no
  longer also listed under Keeps. A reset refuses when the directory lists several hard links
  that could be a lock or guard and the filesystem does not say which one the lock module opens.
  The confirmed manifest says a stale lock file or guard was reclaimed only when the reset's own
  acquisition removed it, as the lock module now reports; one that the confirmed command's own
  read-only preview found, and that another process removed before the command took that lock,
  is listed as `already gone when the reset took` that lock instead of as reclaimed by the reset.
  An earlier standalone dry run is a separate invocation, and the confirmed command does not
  remember it. An entry cleared before the confirmed command's preview gets no attribution.
  Completion and failure output names each lock and what releasing
  it did (removed, already gone, or kept because another process's record replaced it) instead
  of only `graphgoblin.lock`; a failed release names the lock that failed, where the database
  lock's failure was reported as `graphgoblin.lock`. A refusal after the confirmed reset took
  its locks names any stale lock file or guard they reclaimed, and any its own preview found that
  was already gone when the reset took its lock (without saying who removed it), instead of
  saying nothing changed. A failed attempt to take either lock is no longer reported as
  `Nothing in the data directory was changed.`: taking a lock can itself create or reclaim that
  lock's file and guard and leave them (for example when removing the guard's owner marker
  fails, which can leave both the lock file and the guard behind). The refusal now names the stage
  (`could not take the data-directory lock:` or `could not take the database lock:`, replacing
  the `; stop it before resetting` suffix), says `No store data was removed.`, lists that lock
  file and guard as found now and just before the attempt, without saying who changed them, and
  says what releasing the data-directory lock did. A lock path that is not a regular file, or a
  guard path that is not a directory, is refused before anything changes.
  **Upgrade:** no stored data, schema or format change, and no reset. Rebuild the API. Scripts
  that parse reset output must expect the new lock rows and release lines in place of
  `graphgoblin.lock  the reset's own lock`, `removed graphgoblin.lock` and
  `Released graphgoblin.lock.`, the `could not take the <lock>:` refusal prefix, and the
  `already gone when the reset took` wording for stale entries the confirmed command's own
  preview found and another process removed before it took that lock.

- The Windows launcher installer refuses explicit `GG_MASTER_KEY` and `GG_JEV_API_KEY`
  overrides, including case variants and empty values, before writing staged or installed JSON
  (#437). The native launcher refuses the same keys in manually edited configuration, without
  printing their values. Ordinary overrides remain supported.
  **Upgrade:** previously installed JSON containing either key now refuses to launch. Remove
  those entries and reinstall the launcher. Preserve the existing encryption key using the
  data directory's `master.key` before restarting; changing that key makes stored secrets
  unreadable. Set the Jev key through GraphGoblin's encrypted secret store. The installer does
  not rewrite existing credential-bearing files or clear old copies; protect and remove them
  yourself after preserving the required credentials.

- Concurrent Windows store recovery handles a refused read of a vanished UUID marker without
  unlinking it. It accepts `EPERM` deletion only after independently verifying
  that the exact observed stale marker or empty guard directory is absent (#471). It never retries
  deletion or removes a successor marker. Genuine filesystem refusals keep their operation and
  error code. Recovery cleanup failures roll back a newly acquired main lock, explicitly report
  retained ownership if rollback fails, and preserve the original acquisition failure. Native CI
  retains bounded contender identities, record readback and cleanup receipts.

- Codex configuration overrides reject reserved or non-plain TOML key segments during authoring,
  validation and publication, using the adapter's existing rule (#429). Dotted keys, nested tables
  and tables inside arrays are checked, with a useful field path. Invalid keys are never silently
  discarded by the contract. In the structured editor, an override entry's JSON Value with a member
  named `__proto__` at any depth, which the form's object copies cannot keep, is held as typed with
  the member's path and the key rule instead of being autosaved without it; correcting the member
  saves the whole value. Previously stored invalid-key drafts cannot be published; the check
  leaves their data intact. Existing HTTP guards and adapter refusal remain in place.
  HTTP request-schema paths preserve literal `/` and `~` in member names with RFC 6901 escaping,
  including nested tables and array positions; ordinary and unknown-field diagnostics retain
  their existing messages and root-path convention.
  **Upgrade (ADR-0062):** no stored content is rewritten. The existing startup guard refuses any
  invalid definition in `loop_versions.definition`, including drafts, published versions and
  draft-run snapshots. The target store is the database used by the gateway being upgraded;
  identify its configured `GG_DATA_DIR` and `GG_DB_URL`, including defaults. Before editing it,
  [stop the gateway and confirm it has exited](docs/guide/01-install-and-first-run.md#stop-and-restart-safely),
  then follow the [full backup procedure](docs/guide/06-settings-and-secrets.md#back-up-and-restore).
  Preserve the database with any WAL/SHM files, the data directory and any external database
  location, configuration and keys described there. Keep that backup unchanged with its previous
  build. If rehearsing the correction on a separate copy, use offline SQL and structured-JSON
  checks only, without starting a gateway against the copy. Apply both the key corrections and
  any required explicit harness values below to the stopped target store itself; a repaired
  rehearsal copy does not repair that target. On the stopped target, inspect the typed
  inference-node override keys with this read-only query; it ignores scalar values and authored
  JSON outside those fields:

  ```sql
  SELECT v.id, v.loop_id, v.status, json_extract(n.value, '$.id') AS node_id,
         '$.nodes[' || n.key || '].config.harness' AS harness_path,
         json_type(n.value, '$.config.harness') IS NULL AS harness_omitted,
         '$.nodes[' || n.key || '].config.harnessOptions.configOverrides'
           || substr(k.fullkey, 2) AS key_path
  FROM loop_versions AS v, json_each(v.definition, '$.nodes') AS n,
       json_tree(json_extract(n.value, '$.config.harnessOptions.configOverrides')) AS k
  WHERE json_extract(n.value, '$.kind') = 'inference'
    AND (json_extract(n.value, '$.config.harness') = 'codex'
      OR json_type(n.value, '$.config.harness') IS NULL)
    AND typeof(k.key) = 'text'
    AND (k.key = '' OR k.key GLOB '*[^A-Za-z0-9_.-]*'
      OR k.key GLOB '.*' OR k.key GLOB '*.' OR instr(k.key, '..') > 0
      OR instr('.' || k.key || '.', '.__proto__.') > 0
      OR instr('.' || k.key || '.', '.constructor.') > 0
      OR instr('.' || k.key || '.', '.prototype.') > 0);
  ```

  Retain the target's discovery output before editing. Run this separate read-only query on the
  same stopped target as well: it finds omitted harnesses even when invalid-key discovery returns
  zero rows:

  ```sql
  SELECT n.key AS node_index, v.id, v.loop_id, v.status,
         '$.nodes[' || n.key || '].config.harness' AS harness_path
  FROM loop_versions AS v, json_each(v.definition, '$.nodes') AS n
  WHERE json_extract(n.value, '$.kind') = 'inference'
    AND json_type(n.value, '$.config.harness') IS NULL;
  ```

  Public API writes in both builds materialize an omitted Codex harness; an externally authored
  or hand-edited row can still omit it. For each reported draft or published version with
  `harness_omitted = 1` (or found by the omission query), explicitly materialize its effective
  `codex` value on the stopped target store. Bind `harness_path`, `id`, then the same
  `harness_path` to this operator-only statement (explicit JSON null is not an omitted harness):

  ```sql
  UPDATE loop_versions
  SET definition = json_set(definition, ?, 'codex')
  WHERE id = ? AND status IN ('draft', 'published')
    AND json_type(definition, ?) IS NULL;
  ```

  This is an explicit hand correction, not a product backfill. Correct each reported member's
  spelling in the stopped target's stored definition, or deliberately remove just that member.
  For a draft or published version, bind its reported `key_path` and `id` to:

  ```sql
  UPDATE loop_versions
  SET definition = json_remove(definition, ?)
  WHERE id = ? AND status IN ('draft', 'published');
  ```

  An affected-row count of 1 is not proof that the member was removed: the product's libsql
  driver can report that count while leaving a quoted member and the stored bytes unchanged.
  On the stopped target, re-run both discovery queries and read the complete stored text back,
  comparing it with the exact intended structured JSON correction and confirming unrelated
  fields/history are unchanged. A zero-key discovery result or successful startup also does not
  materialize omitted defaults: without the explicit harness correction, GET and publication of
  such a manually authored row can still fail. A reported path containing quotation marks may
  not address the member through SQLite JSON1. In that case,
  parse the complete definition as structured JSON, correct/remove that exact object member,
  serialize the JSON and bind the replacement and row ID to
  `UPDATE loop_versions SET definition = ? WHERE id = ? AND status IN ('draft', 'published')`.
  Include `harness: "codex"` in that node's configuration when it was omitted. Read back the exact
  complete replacement, re-run discovery and validate it; do not construct a path by interpolating
  a key. The same explicit node-field correction applies to exported or recovery JSON when its
  harness was omitted.

  Snapshot rows are immutable: do not update them or disable their triggers. The omission query
  also reports snapshots, but an omitted harness alone is accepted by definition parsing with
  its effective `codex` default. `GET /loops/{loop_id}/versions/{version_id}` serves an otherwise
  valid snapshot with that omission using that default, without changing the stored row (#525).
  Preserve the snapshot and its history. Use the following options only for
  an actually incompatible snapshot, such as one with an invalid override key. Keep the original
  database backup with its previous build. To preserve authored work in a fresh store, export
  the affected loop from the original gateway using its previous build. If it needs starting,
  this is an owner-directed operational start. Use `GET /loops/{loop_id}/export?draft=true`
  for its draft or omit the query for its published definition. Correct the exported keys as
  structured JSON and import through `POST /loops/import` into a separate fresh store. The original
  backup retains its history; the new store carries the imported definition only, without the
  original runs, events or snapshots. To adopt the fresh store, select its data directory,
  database configuration and credentials. Use the loop ID returned by import for verification.
  The original database still holds the incompatible snapshot. To keep using that database
  with the updated gateway, deliberately finish/cancel the old build's
  runs and delete the enclosing loop through `DELETE /loops/{loop_id}` (which removes its runs
  and snapshots), or explicitly reset the store. Exported definitions and saved device/recovery draft copies carry the same
  `nodes[].config.harnessOptions.configOverrides` fields; correct or remove their offending keys
  before importing or recovering them. The definition format is unchanged.

  Before resuming service, check the store you will use for unresolved invalid keys and
  incompatible snapshots. Verify key and explicit-harness corrections on applicable editable
  rows against the stored text. An omission-only result for an immutable snapshot need not be
  cleared. Start the new build with the configuration for the repaired original or the adopted
  fresh store. Startup recovers runs and re-arms published triggers, as described in the
  [restart guide](docs/guide/01-install-and-first-run.md#stop-and-restart-safely). After that restart,
  verify authenticated `GET /loops/{loop_id}` returns 200 for each corrected loop and compare its
  returned draft/current definitions with the intended corrections. Other retained versions are
  covered by the offline discovery and exact stored-text checks. Keep this verification
  read-only; do not publish owner drafts or start runs for a test. Synthetic QA can separately
  exercise publication and restart with inert fixtures, fake harnesses and timers disabled; it
  does not establish owner-store acceptance.

- The editor keeps every stored edge record when a draft gives two edges one id
  (`DUPLICATE_EDGE_ID`, #481). Decision route bookkeeping changes or removes only the record a
  route row names alone among that Decision's own connections, so an unrelated edit no longer
  rewrites another edge's output port, and removing a route or replacing its JSON no longer removes
  another node's edge with the same id. A row keeps naming its own record while its ID is typed
  blank, invalid or the same as another row's, so renaming or removing it then never changes the
  other row's record. A record two rows name, as in a device copy an earlier editor left after
  such a collision, belongs to neither: renaming or removing either row keeps it and its manual
  route, as a load without the device copy's table does, and a row retyped to the port such a
  record is on takes it up, so removing that row repairs the shared id. Deleting a card one of
  two connections with an id reaches no longer moves the other connection onto the route that
  owned the deleted one: it stays on its own output with its manual route, no route claims it,
  and Undo and Redo give back exactly that; removing a route or applying a whole new draft that
  leaves one connection with the id does the same. Reset route, segment
  drags and nudges, and a moved card's route reset refuse a shared id as Remove connection does,
  changing nothing. Selecting such a
  connection shows a note with the reason and the repair at once; Reset route and Remove connection
  stay focusable but unavailable, described by the note, and clicking them changes nothing. The
  repair leads with removing a Decision route (its review lists just that connection), adding it
  back and drawing it again, repeated while the id is shared, and otherwise, or without a pointer,
  the API's draft save; it no longer suggests deleting a card, which also removes the card's other
  connections and their routes. Validation, draft saves and Publish's refusal are unchanged. No
  stored, export or device-draft format changes; nothing to upgrade.

- The Codex readiness probe-directory tests own their fake CLI processes and cleanup: a case that
  times out or is cancelled stops its fake CLI and finishes only after its probe, processes and
  cleanup have settled, so the next case never sees its late calls. Test timeouts, coverage and
  retry settings are unchanged; no product behaviour changes. (#466)

- Direct Node invocations of the generated-document, migration and performance-summary
  commands execute when the checkout is reached through a directory alias (#495).
  Importing those modules remains inert. The supported pnpm checks already rejected invalid
  inputs through the tested Windows junction.

- API test workers reserve their assigned loopback ports through subprocess startup,
  restart and cleanup, so parallel fixtures cannot select the same port (#407).

- CI runs the repository checks and the serial coverage gate as two independent jobs, Repository
  checks and Coverage, each with a 30-minute budget (#488, ADR-0084). Coverage gets its own
  install and build and a 25-minute step cap, and uploads the package coverage summaries after
  every outcome. The licence, generated-docs, contrast and dependency-audit checks no longer wait
  for coverage. The `Gates` status is now a short aggregate that is always evaluated and passes
  only when both jobs succeed; a failed, cancelled or skipped job never passes it. It stays the one
  stable status context; `main` currently has no branch protection or ruleset requiring it.
  Commands, arguments, thresholds and the test workload are unchanged.

- The Windows launcher CI job uploads bounded, typed native evidence as `windows-launcher-<attempt>`
  (#496). The earlier `.tmp/windows-launcher-*/` upload never produced an archive; by default the
  uploader skips hidden paths, which include everything below `.tmp`. The evidence comes from a
  fresh folder in the runner temp directory: a manifest binding the run and checkout, the suite's
  typed observations, and a validated result, together under 256 KiB. It records test outcomes,
  child exit codes, signals and timings, alias and cleanup dispositions, and fixture states, but
  never paths, output, keys, stores or fixture files. The evidence folder is prepared after the
  build, so a preparation failure fails the job without skipping the native tests and uploads
  nothing. Only the exact manifest bytes `init` wrote are accepted. A passing native run without
  its required observations, with a repeated or contradictory record, or with a checkout that does
  not match, or cannot be matched to, the event fails the job.

- A gateway started by the Windows launcher writes a bounded private log in the launcher folder
  (#438, ADR-0081): `gateway.log` and `gateway.log.1` of at most 4 MiB each with complete records,
  written by the gateway itself so it never waits on logging and keeps working after the launcher
  exits or a log write fails. Run failure details stay in this private log; HTTP access records
  carry only method, route template and status, and records of malformed requests only their
  status and Node's error code. The launcher's own `launcher.log` and
  `launcher.log.1` are capped at 256 KiB each. The detached gateway's stdio is NUL. Startup
  failures report whether the log folder is in use or unsafe, whether application modules could
  not load, or which startup stage failed and whether its record was written. The launcher folder
  must be private to your account, SYSTEM and Administrators on a local NTFS drive.
  **Upgrade:** this is a coordinated cutover. Shut down the running gateway deliberately, rebuild
  the checkout with Node 22, then rerun `scripts/install-windows-launcher.ps1`. The new launcher
  refuses to reuse a gateway from an earlier build and refuses to start while an earlier gateway
  still writes `gateway.log`. Do not keep using an earlier launcher with the new build: it would
  start an unbounded gateway outside these guarantees. An oversized
  `gateway.log` or `launcher.log` from an earlier version is cleared on first use. If the folder is
  reported unsafe, restrict its permissions as described in the troubleshooting guide.

- The Windows installer validates staged launcher files before publishing, including with
  `-NoShortcuts`. It refuses source and destination aliases, gives actionable Node runtime
  guidance, and reports whether restoration was verified after a publication failure (#436).

- The Windows launcher starts or reuses the configured gateway from a checkout path reached
  through a directory junction or symbolic link (#435).

- Historical context-thread requests stop reading run history when the client disconnects (#419).
  The gateway lets an in-flight read settle without attempting a response.

- A run clears its current wait when it moves to failed, including recovery after a failure
  event was committed before the status write (#410). Park, wake and child events remain in
  the log. Runs already marked failed by an older build can still carry a stale wait.

- Authored context-mutation errors fail with `MUTATION_ERROR`, the node, the failed operation and
  a bounded evaluator or patch cause (#381, #414, ADR-0080). Authored Exit return evaluation
  errors use `EXPRESSION_ERROR`. Both failures refuse Resume.
- Newly recorded internal run failures keep implementation diagnostics in server logs. REST,
  MCP and the inspector read the safe persisted failure. Secondary inference recording entries
  retain their operation identifiers. Historical runs retain their original rows and events,
  which can still contain diagnostics recorded by older builds. New parent failures omit
  recognized historical engine diagnostics when forwarding a child's failure.

- Poll triggers refuse malformed UTF-16 dedupe keys before lookup or admission (#361, ADR-0079).
  Item polls skip each affected candidate and admit later eligible items. Single-result polls check
  the actual derived key, including a surrogate pair split by the 512-code-unit limit. Warnings
  identify the trigger and refusal without including probe data. Historical run records are preserved.

- A loop that opens with at least two cards, all at the origin `(0, 0)`, for example one written
  through the API or an import, now offers **Space cards** in a panel at the top of the canvas (#208,
  ADR-0077, the owner's decision). It puts the cards in columns that follow the connections and
  keeps the first card where it is. Only card positions change, in one **Undo** step ("Undo space
  cards") that is saved like any edit. Focus stays on the canvas, and the view fits once after the
  cards move. The panel shows only while at least two cards exist, every card is at the origin (0, 0), and no
  connection has a route you set; **Dismiss suggestion** hides it until the loop is opened or reloaded again.
  Right after a mouse pan, both buttons are briefly shown unavailable and do nothing, like
  **Remove connection**, until the pan's own click blocker is gone. After a click, tap or pen
  press on either button, the panel's box stays where it was and shows the result (**Spaced _n_
  cards.**, the refusal, or **Suggestion dismissed.**) until the next press anywhere else, so the
  second press of a double click lands on it and not on the controls under the panel (found at
  512 px, where it covers **Zoom Out**). The area it covers, and any card the fit places there,
  stays covered until then; the keyboard leaves nothing behind. Opening a loop, other edits, Undo
  and Redo never move cards by themselves. The stored and export formats are unchanged, so there is no
  upgrade note.

- **Undo** and **Redo** stay where they are (#208, ADR-0078). A native baseline showed them moving
  with the editor's changing toolbar: 30 to 37 px sideways when the validation text ("Checking…",
  "Ready to publish", "N errors") or **Publish** / **Publishing…** changed width, 32 px up and down
  when a long loop name put the bar on the edge of wrapping, and 1 px down while pressed (a press
  held on a button's top pixel row lost the click). They now fill a fixed, top-aligned slot at the
  start of the toolbar, first in the page order as on screen, with the rest of the bar wrapping
  beside it, and they no longer move when pressed (a strong border shows the press; other buttons
  keep theirs). Names, tooltips, shortcuts, `aria-disabled`, focus and history behaviour are
  unchanged. Because the slot comes first, Undo and Redo are now the first **Tab** stops of the
  toolbar, ahead of the **Loops** link. The offline and API-unreachable notice also moved, for a
  loaded editor only: it appears directly under the editor's toolbar instead of above the whole
  editor, where it pushed the toolbar and these buttons down by 36 to 80 px; the canvas gives up
  that height. Its wording, the offline versus API-unreachable distinction, the reconnect grace and
  what counts as a connectivity failure are unchanged (an HTTP 500 still shows no notice). While a
  loop is loading, when it cannot be opened, while a voice draft is staged and on every other
  page it stays under the main header, and the API key, shutdown and storage notices stay there
  too. No stored or exported data changes, so there is no upgrade note.
- Connections are drawn, selected and removed only on the canvas (#207, ADR-0076, the owner's
  decision). The node dialog no longer has a **Connections** list, **Remove edge** buttons or the
  **Connect** form, for any node kind. Everything else in it stays: id and label, configuration,
  route, option, side, band and exit-code editing with its removal confirmations, **Delete
  node**, and protected Chat voice steps. **Keyboard connection creation is removed.** The
  Connect form was the only way to create a connection without a pointer (WP-D2 D18), so the
  keyboard can no longer create or retarget one. It can still select a connection (Enter or
  Space), remove it (Delete or Backspace), move its route segments, and remove edges the canvas
  cannot draw from the loop's issues; a coarse pointer has the visible **Remove connection**
  button. This is not parity with creation. On a zoomed-out touch canvas the form was also the
  full-size way to connect: zoom in instead. Changing a connection means removing it and drawing
  it again, which is two **Undo** steps; the new connection starts with an automatic route, and
  undoing both restores the old one with its route. Editing a route's segments is a separate edit
  that never changes its ends. A drop on a port that refuses it now says why in the **Connection
  refused** notice. Stored edges the canvas cannot draw, for example after renaming or removing a
  Script exit-code label, from an imported draft, or while a connected Decision route's ID is
  blank, are listed by their ends under **Connections the canvas cannot draw** in the loop's
  issues beside **Publish**, and removed there with **Remove edge**, one **Undo** step each.
  Right after a mouse pan or a mouse drag of a card, **Remove connection** and **Reset route**
  are briefly shown unavailable and do nothing, until the drag's own click blocker is gone;
  before, they looked available while a click on them was silently swallowed. After **Reset
  route**, the toolbar stays where it was clicked and the button stays in its place, dimmed, so the
  second click of a double click no longer lands on **Remove connection**; both go when the
  connection is deselected, and the toolbar follows its label again once the route is moved by hand
  or the reset is undone. The first click of a double click on a line selects the connection and
  draws its toolbar under the pointer; **Remove connection** ignores the later click of that double
  or triple click, as the browser counts it, and leaves the connection selected. A separate click
  still removes it. Removing a
  connection takes exactly one stored record: an ID that more than one stored connection holds is
  refused with its reason, on the button and from the keyboard, instead of removing them all. A
  connection stays selected only while it is the one selected in the loaded draft: **Reload
  server draft**, a renamed end or a port that no longer exists forgets the selection, and a
  removal, route edit or key left over from before changes nothing. No stored or exported data
  changes, so there is no upgrade note.
- Publish reports the version the server actually stored (#237). The editor publishes from its
  queue of saves, after rechecking held input and conflicts, and checks them again right before
  the request when it first reads the server back. It then compares the returned immutable
  version with the draft the server acknowledged for this attempt. A delayed reply no
  longer presents later editing as published, and a reply never reaches a newer editor load. Its
  notice compares the editor with that version only, since a later version may hold the same
  work; input still held in fields is reported separately. When the version holds a different
  stored draft, or **Nothing to publish** finds another current version, the notice says so
  without naming a writer, and the editor keeps its copy behind the existing **Reload server
  draft** / **Overwrite with this copy** choice. A lost or failed reply is read back before
  anything is claimed; a read-back that finds a different draft points to that choice instead of
  offering Publish again. If that check fails too, each later Publish in that editor checks first
  until a check answers, also after a Publish refused in between. A check that fails again says
  that this Publish sent no request and that the earlier request's outcome is still unknown. A
  check that finds a different draft on the server sends nothing and enters the draft conflict,
  also when held input appears meanwhile.
  The publish notice no longer carries its own **Open in Runs** link, which opens the loop's
  current Runs flow rather than a particular version. The toolbar link remains. While a draft
  conflict or a name refusal keeps the draft from the server, the indicator beside Publish shows
  **Validation unavailable** with Publish's reason, not **Ready to publish**.
- The Loops list and the loop's detail are read again after every save the server accepts,
  including the save sent on leaving the editor. A list or detail read that started before the
  save is dropped. A renamed loop, or a changed or removed description, shows without waiting for
  the five-second poll (#156, #237). A save sent on leaving the editor uses only its own editor
  load's draft token. After **Reload server draft** or reopening on another writer's draft, it can
  no longer overwrite that draft. Publishing no longer re-runs the open draft's API checks. Other
  loops' checks are marked stale, and one still running is dropped, so an answer read before the
  publication (a subloop not yet published, say) cannot stay current; it is checked again on next
  use.

- Loop creation, rename, import and template copies refuse case- and whitespace-equivalent
  names for the same owner and return a suggested alternative (#209, ADR-0073). The app says
  which name was refused and why, keeps what existed, and retries only when asked: Create offers
  the suggestion in its field; a refused import keeps the chosen file and imports it unchanged
  under the name entered; a repeated template **Use** asks for the new draft's name; and a
  refused rename keeps the typed name and later edits on the device, sending nothing until the
  name changes or **Try again**, apart from the stale-draft conflict notice. **Upgrade:**
  startup reports existing duplicate pairs or a stored loop name containing NUL without writing
  the store. Open the previous build, locate the NUL-bearing loop or one of a duplicate pair by
  ID at `/app/loops/<id>/edit`, change
  its name and wait for the draft to be saved. Repeat for each duplicate pair, then stop the
  old build and start the new one. This retains loop IDs and the names in historical published
  versions or run snapshots. An explicit `--reset` starts with an empty store.

- New run and the waiting-for-input form send what was entered: an untouched field is left
  out, cleared text is sent as an empty string for its schema to accept or refuse, and a
  blank or incomplete number or JSON field is refused beside the field instead of being
  dropped. An edited optional field shows **Omit**, which leaves it out again. Request and
  stored formats are unchanged (#235).
- JSONata limits nested evaluator calls while accepting wide, flat arrays and objects.
  Separate evaluations of cached source keep their own depth, deadline, bindings and
  timestamp (#228).
- Authored JSON Schemas resolve references within their own document, so loops and versions
  can reuse the same schema IDs without affecting each other's validation (#229). **Upgrade:**
  if a workflow depended on a reference to a schema owned by another definition, copy that
  schema into the referring document's `definitions`, use a local `$ref` such as
  `#/definitions/input`, and publish the corrected workflow.

- Node-ID changes can repair edge endpoints, typed mutation pointers and statically understood
  JSONata and Liquid references as one draft edit (#273). Publication rejects known missing
  gate and visit-count identities. A direct presence check of one such reference alone, and
  unresolved inherited or custom output keys, warn. The editor applies the repair when a node ID
  is committed, as one undo step and one saved revision. The open node dialog takes the repaired
  source in place, keeping its list rows, open operations and focus, so a button pressed to
  leave the ID field (Add or Remove, say) acts once on the repaired config; the loop settings
  form remounts with it. The notice waits until that press has delivered its click. Unapplied
  section JSON keeps its exact text until the author applies or cancels it. A notice counts the
  updated references and connections and lists places where the old ID may remain. A listed
  field opens while its node is as the rename left it; places in loop settings, scripts and
  nodes edited since only inform. **Upgrade:** open a draft that reports a missing reference,
  correct the source field or restore the referenced node, then publish a new version. Existing
  published versions and runs retain their definitions.

- Windows startup recovers abandoned ownership records when a reused PID has a different verified
  OS process creation identity. The launcher shares the API's ownership checks and reports
  unverifiable ownership instead of an unexplained access-denied error (ADR-0069). **Upgrade:**
  cleanly stop the gateway, rebuild the API and reinstall the Windows launcher with the existing
  configuration. No data reset or database migration. Older abandoned PID-only lock files still
  require independent owner verification before manual cleanup if Windows reused their PID.
  Recovery guards now use atomically published nonempty directories with immutable UUID markers
  to prevent simultaneous launches from deleting each other's ownership. Old regular-file
  `.reclaim` guards are refused; verify and clean up abandoned ones before upgrading. Do not run
  old and new writers concurrently. Self-identity lookup retries within the startup budget,
  and ownership errors name the refused path and probe failure cause.

- Repair Chat and Goblin voice, pairing and Ollama flows (ADR-0068). Chat captures plain text and builds its response envelope in a Context mutation, keeps JSON-looking answers intact, shows context omissions and refuses oversized required input before inference. The initial Ollama context profile is limited to the qualified Qwen3.5/Ollama 0.32.15 renderer at `none` effort; other discovered profiles remain visible with an unavailable reason rather than failing after Send. The composer removes attachments, records appendable bounded voice segments, treats Stop as pause/retain and Send/Enter as finalize-and-send, preserves caption text, renders safe Markdown and improves history/follow-tail/error states. Guided gateway Voice setup offers verified local model downloads or a dedicated OpenAI connection, sample probes and explicit guarded loop staging; custom normalizers remain owner-edited. Same-machine pairing works with authenticated loopback and no public URL; LAN pairing still uses a configured trusted HTTPS origin, QR/link/code and explicit enrollment. PWA updates wait for dirty voice and uncertain submissions across controlled tabs. **Upgrade:** rebuild API, both web shells and clients together; apply schema migrations 0028 (durable audio upload identities) and 0029 (Ollama context qualification). No reset or stored workflow rewrite. Existing chat loops keep their published definitions: explicitly stage the text-capture/envelope repair and caption-capable canonical audio schema for each applicable gateway/device loop, preserving custom prompts and graphs. New audio API callers send UUID `Idempotency-Key` and exact-body `X-Content-SHA256`, recover using GET, and may include `caption`. Review private local runtime/dependency qualification and rerun voice probes after runtime/model/configuration changes. This repair PR stays unmerged until the owner approves the locally deployed candidate.

- Ollama is a native HTTP Inference harness alongside Codex/Claude. Settings saves one gateway-wide connection, discovers exact model identifiers on startup/connection change, refreshes every five minutes and offers **Refresh Ollama models** beside the model list. Discovery preserves enabled preferences and defaults; missing/unsupported models remain visible with reasons and cannot start new runs. Controls follow reported capabilities, with fresh tool-free text/JSON inference and no same-session repair or fabricated resumable provider session. Discovery makes no model turn or download and never forwards a GraphGoblin key. **Upgrade:** ordinary schema migrations add connection/discovery metadata; a saved connection overrides `GG_OLLAMA_URL` (default `http://127.0.0.1:11434`) and `GG_OLLAMA_ENABLED` (default true). Existing loops/defaults are retained; an unavailable Ollama process model keeps startup/Settings accessible while selected inference stays blocked until ready. Explicitly select a supported Ollama model/effort to use it. See [Ollama setup and limits](docs/06-harness-integration.md#native-ollama-and-discovered-models-443). (#443)

- Native Chat is the first management screen at `/app/chat`, with a separate installable **Goblin** client at `/goblin/`. Both send through real published system loops and display only validated successful native results. Owners can edit the workflow while its input/response boundary is guarded. Each pairing clones the gateway's current published loop into an independently editable device loop; revocation retains that loop/history and blocks future device access. Pairing requires required-key mode and a canonical HTTPS public URL (loopback HTTP for local testing), and never transfers an owner API key. Stable request identities prevent duplicate admission; reload/reconnect only check status and never resend commands. Audio remains unavailable until the owner configures a Script/Subloop normalizer; no transcription or speech provider is bundled. **Upgrade:** ordinary SQLite migrations add chat bindings, devices, enrollments, conversations, turns and audio metadata. No definition-format bump, stored-content rewrite or reset is needed. Build and deploy both PWA outputs with the API; see [Chat setup and limits](docs/09-frontend-and-pwa.md#native-chat-and-the-goblin-pwa-443) and [deployment](docs/guide/08-offline-upgrade.md). (#443)

- Loop-back connections now get their existing dashed style and return routing automatically when they point to a node that every trigger-to-source path has already visited. This works without Repeat enabled and updates as connections change. Repeat-marked connections that do not satisfy this rule now use ordinary styling and position-based routing. Repeat and Maximum passes still control execution as before; no stored-data or contract changes. Part of #449.
- Add enabled GPT-6.1 Terra (`gpt-6.1-terra`) to the Codex catalog with efforts `none`, `low`, `medium`, `high`, `xhigh`, and `max`, and `medium` as its catalog default effort. An unset node effort keeps the existing loop/owner/process inheritance. The SDK-bundled CLI 0.160.0 completed short real turns at `none` and `medium`; the remaining levels follow the documented model scale and existing Codex forwarding convention. Startup inserts the missing seed while keeping existing enabled switches, custom entries, and owner defaults. Claude Fable remains the officially documented Fable 5.1; no Fable 5.5 identity was verified. **Upgrade:** restart GraphGoblin to add Terra to an existing catalog; no dependency, stored-format or migration change. Part of #440.
- Codex loop turns now inherit the user's configured plugins and their tools/services; ordinary settings, skills and personal instructions remain inherited under the accepted D2 policy. Standalone MCP discovery excludes plugin servers, and other isolation defaults and SDK model/effort/permission precedence remain. **Upgrade:** this also applies to subsequent turns of older pinned runs and paused runs resumed after upgrade. To exclude all plugins from an inference node's sessions and same-session output-schema repairs, add `"features":{"plugins":false}` to its existing `harnessOptions.configOverrides`. That override affects runs started from a version containing it; already-pinned or paused runs require an effective user/global configuration change, subject to their pinned explicit overrides. Separate LLM decisions and coerce/output-transform repairs have no node override and run in a fresh temporary directory: they inherit user/global configuration, not the caller's override or trusted-project layer. Disable the feature or individual plugin in effective user/global Codex configuration to exclude it from those calls; ordinary sessions also change. An explicit inference feature enable can override a user feature disable, while individually disabled plugins stay disabled; `@` in plugin IDs prevents individual-plugin node overrides. Plugin tools retain service authority beyond the local command sandbox; see [ADR-0067](docs/decisions/ADR-0067-codex-inherits-configured-plugins.md) and the [plugin authority notes](docs/guide/05-mcp-and-codex-plugin.md#install-the-built-codex-plugin). No stored format changes. Part of #439.

- Optional Windows desktop/taskbar launcher for an existing built checkout and installed Chrome PWA. It selects the configured Node 22 runtime, starts or reuses the matching healthy gateway, waits for the built shell and opens/focuses the PWA. Concurrent clicks serialize; wrong services/stores and startup failures produce diagnostics and durable logs. Native window relaunch properties keep pins routed through readiness. Closing the PWA leaves execution running, and reopening during deliberate drain preserves existing shutdown controls. Configure with `scripts/install-windows-launcher.ps1`; replace an old direct Chrome taskbar pin with the launcher-managed running window. The PWA's app ID must match the configured IPv4 loopback port. **Upgrade:** stop an older plain-health gateway deliberately before adopting this launcher. API startup, offline key creation and confirmed reset now also own `<database-file>.graphgoblin.lock`, so distinct data directories cannot write one external SQLite file concurrently; database directory aliases resolve canonically, and multiply hard-linked database files are refused. Existing dead-PID recovery remains automatic; do not remove ownership files manually. No store format, migration or model/settings change. Part of #276 and #325; owner acceptance remains open.

- Palette clicks place new nodes below the lowest card's actual bottom with clearance, including Decisions with growing output lists. Edge labels reserve space along their own paths so converging connections stay readable; existing cards keep their positions. (#425)
- Inference **Prompt** and **Session** move from the node editor's **Settings** tab to **Context**, which now shows Prompt, Session, Input, then **Advanced → Files**. Session's selector is **Conversation**, with options **Start fresh**, **Resume latest in this run**, **Resume named conversation** and **Resume this node's conversation**, always-visible help for the chosen one, and **Conversation name** or **Reset after visits** only with their option. Stored `session` values, JSON paths and session behaviour are unchanged; Context's "set" count now includes the prompt and a non-default session. Settings → Defaults puts the Claude requested-effort note below its row, so the Claude model and effort selects align. No store, export or migration change. (#441)
- Effort `none` (no reasoning) is the one lowest effort level, and `minimal` is no longer an effort (owner decision, 2026-10-27). GPT-6 and GPT-5.6 models offer `none` to `max`; GPT-5.5 keeps `low` to `xhigh`; Claude models keep `low` to `max`, because Claude Code 2.1.308 documents no level without reasoning. The editor (inference node, LLM decision, loop defaults) and Settings (default effort) list it first as **none (no reasoning)**. The Codex adapter sends `none` under the name the model's family gives that level, from one table: `none` for GPT-6 and GPT-5.6 (a real GPT-6 Luna turn accepted it), and a one-line entry for any family that calls it `minimal`; the run records `none`. A `none` on GPT-5.5 or a Claude model is refused with `EFFORT_UNSUPPORTED` wherever it is saved, and a run pinned to it fails before any provider request, like any unsupported effort. A request that names `minimal` fails validation. This replaces the `minimal` handling and the open `none` question of the next bullet. Stored data is corrected by hand, never by a migration ([ADR-0062](docs/decisions/ADR-0062-stored-data-corrected-by-hand-before-1.0.md)). A `GG_DEFAULTS` that names an effort its model does not offer stops startup before anything is written, with "GraphGoblin did not start: Invalid GG_DEFAULTS (EVALUATION_INVALID_CONFIGURATION)." and one line per refused harness naming the code, the field, the model and the effort, instead of a generic message and a stack trace. **Upgrade:** seeded catalog rows refresh at the next start; stored content is not rewritten. A stored `minimal` on a typed effort path is invalid. In a loop version (draft snapshots included) or the owner defaults, the API refuses to start and names the row. In a hand-added catalog row, `GET /model-catalog` answers 500. In a run record (`runs.pinned`, `runs.failure`), its events (`run.queued`, `run.failed`, `run.resumed`, `harness.session`, `decision.made`) or its `harness_sessions` rows, that run's reads answer 500; a webhook or event receipt keeps it in its stored admission. Change a `GG_DEFAULTS` that names `minimal`. Then correct the store with any SQLite client: the SELECT lists every row that names `minimal` on one of those paths and may run at any time; the statements, run with every GraphGoblin process stopped, change exactly those values to `none` and leave all other JSON as it is (variable schemas and defaults, prompts, run input, thread values, node outputs). The SELECT also lists every row whose JSON is malformed as `unreadable`: the statements never read or change such a row, so repair it by hand, as any row the SELECT still lists after the statements. (#205)

  ```sql
  -- 1. Find (GraphGoblin may run): every stored place that names effort minimal, and as 'unreadable' every row whose JSON is malformed (repair those by hand; the statements skip them).
  SELECT 'loop_versions' AS place, id || ' ' || status AS ref FROM loop_versions WHERE CASE WHEN json_valid(definition) THEN (json_extract(definition, '$.settings.defaults.byHarness.codex.effort') = 'minimal' OR json_extract(definition, '$.settings.defaults.byHarness.claude.effort') = 'minimal' OR EXISTS (SELECT 1 FROM json_each(definition, '$.nodes') AS n WHERE CASE WHEN n.type = 'object' THEN ((json_extract(n.value, '$.kind') = 'inference' AND json_extract(n.value, '$.config.effort') = 'minimal') OR (json_extract(n.value, '$.kind') = 'decision' AND json_extract(n.value, '$.config.effort.mode') = 'explicit' AND json_extract(n.value, '$.config.effort.value') = 'minimal')) ELSE 0 END)) ELSE 0 END
  UNION ALL SELECT 'settings', key FROM settings WHERE key = 'defaults' AND CASE WHEN json_valid(value) THEN (json_extract(value, '$.byHarness.codex.effort') = 'minimal' OR json_extract(value, '$.byHarness.claude.effort') = 'minimal') ELSE 0 END
  UNION ALL SELECT 'model_catalog', harness || '/' || model FROM model_catalog WHERE default_effort = 'minimal' OR CASE WHEN json_valid(efforts) THEN (EXISTS (SELECT 1 FROM json_each(efforts) WHERE value = 'minimal')) ELSE 0 END
  UNION ALL SELECT 'runs', id FROM runs WHERE CASE WHEN json_valid(pinned) THEN (json_extract(pinned, '$.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(pinned, '$.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(pinned, '$.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(pinned, '$.defaults.process.byHarness.claude.effort') = 'minimal') ELSE 0 END OR CASE WHEN json_valid(failure) THEN (json_extract(failure, '$.missingSession.effort') = 'minimal') ELSE 0 END
  UNION ALL SELECT 'run_events', run_id || '#' || seq || ' ' || type FROM run_events WHERE CASE WHEN json_valid(payload) THEN ((type = 'run.queued' AND (json_extract(payload, '$.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(payload, '$.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(payload, '$.pinned.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(payload, '$.pinned.defaults.process.byHarness.claude.effort') = 'minimal')) OR (type = 'run.failed' AND (json_extract(payload, '$.failure.missingSession.effort') = 'minimal')) OR (type = 'run.resumed' AND (json_extract(payload, '$.freshSession.effort') = 'minimal')) OR (type = 'harness.session' AND (json_extract(payload, '$.effort') = 'minimal')) OR (type = 'decision.made' AND (json_extract(payload, '$.provenance.effort') = 'minimal' OR EXISTS (SELECT 1 FROM json_each(payload, '$.diagnostics') AS d WHERE CASE WHEN d.type = 'object' THEN json_extract(d.value, '$.provenance.effort') = 'minimal' ELSE 0 END)))) ELSE 0 END
  UNION ALL SELECT 'harness_sessions', run_id || '/' || node_id || '/' || attempt FROM harness_sessions WHERE effort = 'minimal'
  UNION ALL SELECT 'webhook_receipts', id FROM webhook_receipts WHERE CASE WHEN json_valid(intent) THEN (json_extract(intent, '$.run.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.process.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.process.byHarness.claude.effort') = 'minimal') ELSE 0 END
  UNION ALL SELECT 'event_receipts', id FROM event_receipts WHERE CASE WHEN json_valid(intent) THEN (json_extract(intent, '$.run.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.process.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.process.byHarness.claude.effort') = 'minimal') ELSE 0 END
  UNION ALL SELECT 'unreadable', 'loop_versions ' || id || ' definition' FROM loop_versions WHERE definition IS NOT NULL AND NOT json_valid(definition)
  UNION ALL SELECT 'unreadable', 'settings ' || key || ' value' FROM settings WHERE key = 'defaults' AND value IS NOT NULL AND NOT json_valid(value)
  UNION ALL SELECT 'unreadable', 'model_catalog ' || harness || '/' || model || ' efforts' FROM model_catalog WHERE efforts IS NOT NULL AND NOT json_valid(efforts)
  UNION ALL SELECT 'unreadable', 'runs ' || id || ' pinned' FROM runs WHERE pinned IS NOT NULL AND NOT json_valid(pinned)
  UNION ALL SELECT 'unreadable', 'runs ' || id || ' failure' FROM runs WHERE failure IS NOT NULL AND NOT json_valid(failure)
  UNION ALL SELECT 'unreadable', 'run_events ' || run_id || '#' || seq || ' payload' FROM run_events WHERE payload IS NOT NULL AND NOT json_valid(payload)
  UNION ALL SELECT 'unreadable', 'webhook_receipts ' || id || ' intent' FROM webhook_receipts WHERE intent IS NOT NULL AND NOT json_valid(intent)
  UNION ALL SELECT 'unreadable', 'event_receipts ' || id || ' intent' FROM event_receipts WHERE intent IS NOT NULL AND NOT json_valid(intent);
  -- 2. Correct, with every GraphGoblin process stopped: one statement per place.
  UPDATE loop_versions SET definition = CASE WHEN json_valid(definition) THEN json_replace(json_replace(CASE WHEN json_type(definition, '$.nodes') = 'array' AND NOT EXISTS (SELECT 1 FROM json_each(definition, '$.nodes') WHERE type <> 'object') THEN json_replace(definition, '$.nodes', json((SELECT json_group_array(json(CASE WHEN json_extract(n.value, '$.kind') = 'inference' AND json_extract(n.value, '$.config.effort') = 'minimal' THEN json_set(n.value, '$.config.effort', 'none') WHEN json_extract(n.value, '$.kind') = 'decision' AND json_extract(n.value, '$.config.effort.mode') = 'explicit' AND json_extract(n.value, '$.config.effort.value') = 'minimal' THEN json_set(n.value, '$.config.effort.value', 'none') ELSE n.value END) ORDER BY n.key) FROM json_each(definition, '$.nodes') AS n))) ELSE definition END, CASE WHEN json_extract(definition, '$.settings.defaults.byHarness.codex.effort') = 'minimal' THEN '$.settings.defaults.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(definition, '$.settings.defaults.byHarness.claude.effort') = 'minimal' THEN '$.settings.defaults.byHarness.claude.effort' ELSE '$[#]' END, 'none') ELSE definition END WHERE status <> 'snapshot' AND CASE WHEN json_valid(definition) THEN (json_extract(definition, '$.settings.defaults.byHarness.codex.effort') = 'minimal' OR json_extract(definition, '$.settings.defaults.byHarness.claude.effort') = 'minimal' OR EXISTS (SELECT 1 FROM json_each(definition, '$.nodes') AS n WHERE CASE WHEN n.type = 'object' THEN ((json_extract(n.value, '$.kind') = 'inference' AND json_extract(n.value, '$.config.effort') = 'minimal') OR (json_extract(n.value, '$.kind') = 'decision' AND json_extract(n.value, '$.config.effort.mode') = 'explicit' AND json_extract(n.value, '$.config.effort.value') = 'minimal')) ELSE 0 END)) ELSE 0 END;
  UPDATE settings SET value = CASE WHEN json_valid(value) THEN json_replace(json_replace(value, CASE WHEN json_extract(value, '$.byHarness.codex.effort') = 'minimal' THEN '$.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(value, '$.byHarness.claude.effort') = 'minimal' THEN '$.byHarness.claude.effort' ELSE '$[#]' END, 'none') ELSE value END WHERE key = 'defaults' AND CASE WHEN json_valid(value) THEN (json_extract(value, '$.byHarness.codex.effort') = 'minimal' OR json_extract(value, '$.byHarness.claude.effort') = 'minimal') ELSE 0 END;
  UPDATE model_catalog SET efforts = CASE WHEN json_valid(efforts) THEN CASE WHEN json_type(model_catalog.efforts, '$') = 'array' AND NOT EXISTS (SELECT 1 FROM json_each(model_catalog.efforts, '$') WHERE type <> 'text') THEN json((SELECT json_group_array(CASE value WHEN 'minimal' THEN 'none' ELSE value END ORDER BY key) FROM json_each(model_catalog.efforts) WHERE NOT (value = 'minimal' AND EXISTS (SELECT 1 FROM json_each(model_catalog.efforts) WHERE value = 'none')))) ELSE efforts END ELSE efforts END, default_effort = CASE default_effort WHEN 'minimal' THEN 'none' ELSE default_effort END WHERE default_effort = 'minimal' OR CASE WHEN json_valid(efforts) THEN (EXISTS (SELECT 1 FROM json_each(efforts) WHERE value = 'minimal')) ELSE 0 END;
  UPDATE runs SET pinned = CASE WHEN json_valid(pinned) THEN json_replace(json_replace(json_replace(json_replace(pinned, CASE WHEN json_extract(pinned, '$.defaults.owner.byHarness.codex.effort') = 'minimal' THEN '$.defaults.owner.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(pinned, '$.defaults.owner.byHarness.claude.effort') = 'minimal' THEN '$.defaults.owner.byHarness.claude.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(pinned, '$.defaults.process.byHarness.codex.effort') = 'minimal' THEN '$.defaults.process.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(pinned, '$.defaults.process.byHarness.claude.effort') = 'minimal' THEN '$.defaults.process.byHarness.claude.effort' ELSE '$[#]' END, 'none') ELSE pinned END, failure = CASE WHEN json_valid(failure) THEN json_replace(failure, CASE WHEN json_extract(failure, '$.missingSession.effort') = 'minimal' THEN '$.missingSession.effort' ELSE '$[#]' END, 'none') ELSE failure END WHERE CASE WHEN json_valid(pinned) THEN (json_extract(pinned, '$.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(pinned, '$.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(pinned, '$.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(pinned, '$.defaults.process.byHarness.claude.effort') = 'minimal') ELSE 0 END OR CASE WHEN json_valid(failure) THEN (json_extract(failure, '$.missingSession.effort') = 'minimal') ELSE 0 END;
  UPDATE run_events SET payload = CASE WHEN json_valid(payload) THEN CASE type WHEN 'run.queued' THEN json_replace(json_replace(json_replace(json_replace(payload, CASE WHEN json_extract(payload, '$.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' THEN '$.pinned.defaults.owner.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(payload, '$.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' THEN '$.pinned.defaults.owner.byHarness.claude.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(payload, '$.pinned.defaults.process.byHarness.codex.effort') = 'minimal' THEN '$.pinned.defaults.process.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(payload, '$.pinned.defaults.process.byHarness.claude.effort') = 'minimal' THEN '$.pinned.defaults.process.byHarness.claude.effort' ELSE '$[#]' END, 'none') WHEN 'run.failed' THEN json_replace(payload, CASE WHEN json_extract(payload, '$.failure.missingSession.effort') = 'minimal' THEN '$.failure.missingSession.effort' ELSE '$[#]' END, 'none') WHEN 'run.resumed' THEN json_replace(payload, CASE WHEN json_extract(payload, '$.freshSession.effort') = 'minimal' THEN '$.freshSession.effort' ELSE '$[#]' END, 'none') WHEN 'harness.session' THEN json_replace(payload, CASE WHEN json_extract(payload, '$.effort') = 'minimal' THEN '$.effort' ELSE '$[#]' END, 'none') WHEN 'decision.made' THEN CASE WHEN json_type(payload, '$.diagnostics') = 'array' AND NOT EXISTS (SELECT 1 FROM json_each(payload, '$.diagnostics') WHERE type <> 'object') THEN json_replace(json_replace(payload, CASE WHEN json_extract(payload, '$.provenance.effort') = 'minimal' THEN '$.provenance.effort' ELSE '$[#]' END, 'none'), '$.diagnostics', json((SELECT json_group_array(json(CASE WHEN json_extract(d.value, '$.provenance.effort') = 'minimal' THEN json_set(d.value, '$.provenance.effort', 'none') ELSE d.value END) ORDER BY d.key) FROM json_each(payload, '$.diagnostics') AS d))) ELSE json_replace(payload, CASE WHEN json_extract(payload, '$.provenance.effort') = 'minimal' THEN '$.provenance.effort' ELSE '$[#]' END, 'none') END ELSE payload END ELSE payload END WHERE CASE WHEN json_valid(payload) THEN ((type = 'run.queued' AND (json_extract(payload, '$.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(payload, '$.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(payload, '$.pinned.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(payload, '$.pinned.defaults.process.byHarness.claude.effort') = 'minimal')) OR (type = 'run.failed' AND (json_extract(payload, '$.failure.missingSession.effort') = 'minimal')) OR (type = 'run.resumed' AND (json_extract(payload, '$.freshSession.effort') = 'minimal')) OR (type = 'harness.session' AND (json_extract(payload, '$.effort') = 'minimal')) OR (type = 'decision.made' AND (json_extract(payload, '$.provenance.effort') = 'minimal' OR EXISTS (SELECT 1 FROM json_each(payload, '$.diagnostics') AS d WHERE CASE WHEN d.type = 'object' THEN json_extract(d.value, '$.provenance.effort') = 'minimal' ELSE 0 END)))) ELSE 0 END;
  UPDATE harness_sessions SET effort = 'none' WHERE effort = 'minimal';
  UPDATE webhook_receipts SET intent = CASE WHEN json_valid(intent) THEN json_replace(json_replace(json_replace(json_replace(json_replace(json_replace(json_replace(json_replace(intent, CASE WHEN json_extract(intent, '$.run.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' THEN '$.run.pinned.defaults.owner.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.run.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' THEN '$.run.pinned.defaults.owner.byHarness.claude.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.run.pinned.defaults.process.byHarness.codex.effort') = 'minimal' THEN '$.run.pinned.defaults.process.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.run.pinned.defaults.process.byHarness.claude.effort') = 'minimal' THEN '$.run.pinned.defaults.process.byHarness.claude.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' THEN '$.queued.pinned.defaults.owner.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' THEN '$.queued.pinned.defaults.owner.byHarness.claude.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.queued.pinned.defaults.process.byHarness.codex.effort') = 'minimal' THEN '$.queued.pinned.defaults.process.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.queued.pinned.defaults.process.byHarness.claude.effort') = 'minimal' THEN '$.queued.pinned.defaults.process.byHarness.claude.effort' ELSE '$[#]' END, 'none') ELSE intent END WHERE CASE WHEN json_valid(intent) THEN (json_extract(intent, '$.run.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.process.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.process.byHarness.claude.effort') = 'minimal') ELSE 0 END;
  UPDATE event_receipts SET intent = CASE WHEN json_valid(intent) THEN json_replace(json_replace(json_replace(json_replace(json_replace(json_replace(json_replace(json_replace(intent, CASE WHEN json_extract(intent, '$.run.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' THEN '$.run.pinned.defaults.owner.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.run.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' THEN '$.run.pinned.defaults.owner.byHarness.claude.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.run.pinned.defaults.process.byHarness.codex.effort') = 'minimal' THEN '$.run.pinned.defaults.process.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.run.pinned.defaults.process.byHarness.claude.effort') = 'minimal' THEN '$.run.pinned.defaults.process.byHarness.claude.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' THEN '$.queued.pinned.defaults.owner.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' THEN '$.queued.pinned.defaults.owner.byHarness.claude.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.queued.pinned.defaults.process.byHarness.codex.effort') = 'minimal' THEN '$.queued.pinned.defaults.process.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(intent, '$.queued.pinned.defaults.process.byHarness.claude.effort') = 'minimal' THEN '$.queued.pinned.defaults.process.byHarness.claude.effort' ELSE '$[#]' END, 'none') ELSE intent END WHERE CASE WHEN json_valid(intent) THEN (json_extract(intent, '$.run.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.run.pinned.defaults.process.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.owner.byHarness.claude.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.process.byHarness.codex.effort') = 'minimal' OR json_extract(intent, '$.queued.pinned.defaults.process.byHarness.claude.effort') = 'minimal') ELSE 0 END;
  -- 3. Draft snapshots are immutable by trigger: correct them in one transaction.
  BEGIN;
  DROP TRIGGER loop_versions_snapshot_immutable;
  UPDATE loop_versions SET definition = CASE WHEN json_valid(definition) THEN json_replace(json_replace(CASE WHEN json_type(definition, '$.nodes') = 'array' AND NOT EXISTS (SELECT 1 FROM json_each(definition, '$.nodes') WHERE type <> 'object') THEN json_replace(definition, '$.nodes', json((SELECT json_group_array(json(CASE WHEN json_extract(n.value, '$.kind') = 'inference' AND json_extract(n.value, '$.config.effort') = 'minimal' THEN json_set(n.value, '$.config.effort', 'none') WHEN json_extract(n.value, '$.kind') = 'decision' AND json_extract(n.value, '$.config.effort.mode') = 'explicit' AND json_extract(n.value, '$.config.effort.value') = 'minimal' THEN json_set(n.value, '$.config.effort.value', 'none') ELSE n.value END) ORDER BY n.key) FROM json_each(definition, '$.nodes') AS n))) ELSE definition END, CASE WHEN json_extract(definition, '$.settings.defaults.byHarness.codex.effort') = 'minimal' THEN '$.settings.defaults.byHarness.codex.effort' ELSE '$[#]' END, 'none'), CASE WHEN json_extract(definition, '$.settings.defaults.byHarness.claude.effort') = 'minimal' THEN '$.settings.defaults.byHarness.claude.effort' ELSE '$[#]' END, 'none') ELSE definition END WHERE status = 'snapshot' AND CASE WHEN json_valid(definition) THEN (json_extract(definition, '$.settings.defaults.byHarness.codex.effort') = 'minimal' OR json_extract(definition, '$.settings.defaults.byHarness.claude.effort') = 'minimal' OR EXISTS (SELECT 1 FROM json_each(definition, '$.nodes') AS n WHERE CASE WHEN n.type = 'object' THEN ((json_extract(n.value, '$.kind') = 'inference' AND json_extract(n.value, '$.config.effort') = 'minimal') OR (json_extract(n.value, '$.kind') = 'decision' AND json_extract(n.value, '$.config.effort.mode') = 'explicit' AND json_extract(n.value, '$.config.effort.value') = 'minimal')) ELSE 0 END)) ELSE 0 END;
  CREATE TRIGGER `loop_versions_snapshot_immutable` BEFORE UPDATE ON `loop_versions`
  WHEN OLD.status = 'snapshot'
  BEGIN SELECT RAISE(ABORT, 'LOOP_VERSION_SNAPSHOT_IMMUTABLE: a draft snapshot never changes'); END;
  COMMIT;
  ```

- Codex loop turns no longer start the machine's own Codex extensions (ADR-0063). Before each turn GraphGoblin lists the MCP servers the CLI would load (`codex mcp list --json` in the turn's working directory) and starts the turn with each one switched off. Plugins, ChatGPT apps, memories, goals, sub-agent spawning (`multi_agent`) and hooks are switched off too, and the `notify` program does not run. The CLI's own code-mode host stays, because it runs the turn's tools. The final integrated check had found `node_repl.exe` and plugin MCP servers running inside every loop turn, contrary to docs/06. A node's Codex config overrides are applied after these defaults, so a node can still turn one server back on. A turn whose listing fails does not start. Neither does a turn with a listed server name, or a node override key segment, that is not one plain key (letters, digits, `_`, `-`) or is `__proto__`, `constructor` or `prototype`; an override key is refused as a non-resumable configuration error. Claude turns already ran without the machine's MCP servers, plugins, hooks and skills; this was re-verified on CLI 2.1.308. **Upgrade:** a loop that relied on one of the machine's Codex MCP servers adds `{"mcp_servers": {"<name>": {"enabled": true}}}` to that inference node's config overrides; one that relied on Codex plugins adds `{"features": {"plugins": true}}`, which turns all of them back on; one that relied on sub-agents adds `{"features": {"multi_agent": true}}`. (#423)
- Startup now logs the actual source when seeding `jev-api-key`: `GG_JEV_API_KEY`, else `JEV_API_KEY` when the first is unset. Both variables and their precedence are documented; the key value is never logged, and existing secrets are never overwritten. (#424)

- Codex no longer offers effort `minimal`. Each seeded Codex model now offers exactly the efforts that the pinned Codex CLI's own model catalog lists for it: `low` to `max`, and `low` to `xhigh` for GPT-5.5. The final integrated check found the editor offering `minimal` for GPT-6 Luna, publication accepting it, and the provider refusing it with HTTP 400. A saved Codex `minimal` in an inference node, an LLM decision, loop defaults or Settings is now refused with `EFFORT_UNSUPPORTED` when it is saved or published; the editor keeps it but names it on the Effort field and lists it as an issue on the node; and a run pinned to it fails `EVALUATION_INVALID_CONFIGURATION` (`details.code: EFFORT_UNSUPPORTED`) before any provider request. That run failure's `details` now has one shape whatever the effort's source, `{code, path}`, plus `level` and `harness` when it comes from loop, owner or process defaults; before, a defaults problem reported an array of resolutions. Settings → Defaults offers a Codex default effort only from the model it applies to (the selected default model, else the server default model, else the efforts every Codex model shares), explains a stored effort that model does not offer, and names a refused effort on the field instead of only "invalid harness defaults". The provider also named `none`, which is not a GraphGoblin effort; adding it is an open owner decision. **Upgrade:** change every Codex node, LLM decision or default set to `minimal` (in loops, Settings or `GG_DEFAULTS`) to `low` or another listed effort, publish the changed loops, and restart the API after changing `GG_DEFAULTS`. The catalog itself refreshes at the next start. (#205)

- A Codex turn whose request the provider refuses is now recorded with the provider's reason and is not resumable. The adapter classifies the provider's HTTP 400 `invalid_request_error`, which the CLI reports in its event stream, as a pinned argument refusal (`HARNESS_ARGUMENTS_REJECTED`) and keeps the provider's message and the refused parameter; the SDK's process-exit error that follows (`Codex Exec exited with code 1: Reading prompt from stdin...`, only the CLI's startup banner) no longer replaces a failure the stream reported, also when the CLI repeats the provider's error on stderr: that error is read from its structure, never matched as text, so a provider message such as "Thread not found in referenced input." can no longer pass for a missing session. Stderr is compared with the stream piece by piece: only an exact repeat (code, message, retry flag and submission) is ignored, also after `turn.completed`, and a distinct cause beside it, such as a later refusal, an authentication failure or a missing session, is ranked as evidence. The run fails `HARNESS_TURN_FAILED` with `details.adapterCode: HARNESS_ARGUMENTS_REJECTED` and `resumable: false`; before, it failed as resumable `HARNESS_DELIVERY_UNCERTAIN` with the exit message, and the inspector offered a Resume that would have sent the same refused request. A pinned argument, configuration or policy refusal after the turn was accepted now keeps that code instead of becoming `HARNESS_DELIVERY_UNCERTAIN`; its provenance stays `delivery-uncertain`. A refused LLM decision request still fails `EVALUATION_PROVIDER_FAILED` (`DECIDER_HTTP_ERROR`). (#243, #244)

- Refuse recovery while a durable lifecycle event disagrees with its run-row projection, and admit paused Resume with the reviewed event compare-and-set under the run lock before projecting its original wait or running status. Keep runs with malformed pinned definition JSON visible with typed recovery refusals. Missing-session integration evidence now defaults to disposable storage, with an explicit `GG_265_EVIDENCE_DIR` override. (#256)

- Clean only explicitly approved, finalized dependency-complete history under measured storage pressure; preserve shared, linked and unproven resources, journal interrupted owned-resource cleanup, and show a subtle storage warning. Report removed file lengths separately from reusable SQLite pages; no reset or automatic compaction. **Upgrade:** apply the expanded unshipped migration 0023 for positive resource ownership, use/cleanup journals and indexed physical workspace references. After integrating #418, observation indexes remain 0021, eligibility is 0022 and ownership is 0023. Earlier PR preview stores that applied the former 0021 eligibility or 0022 ownership migrations need a fresh disposable store; no preview-store converter is supplied. Existing owner stores without those preview migrations migrate normally and keep their data. Existing files are not retroactively claimed; existing deletion approvals remain specific to their confirmed history. ArtifactStorePort.put now requires the producing run ID. Artifact reads now require the exact lowercase canonical reference returned by put; previously accepted case variants and trailing-newline spellings return missing. Update consumers that constructed noncanonical references; no stored rewrite or additional migration is introduced. Workspace protection resolves filesystem aliases and missing-path ancestors. Cleanup starts after HTTP listens, inventories and unlinks outside database locks, and durably separates quarantined generations from new publications. Whole-store kept counts include deferred resources; both cursors wrap without falsely reporting no eligible work. Workspace verification records physical paths on use/publication and refreshes them outside database locks; indexed staging can reclaim unshared workspaces with thousands of retained runs. The 32-path refusal is removed. This changes no response shape; the added schema is included in unshipped 0023. Unshipped 0023 backfills future workspace obligations only for live unused template runs, releases them on termination and restores them on Resume. Literal templates have scoped physical references; dynamic unresolved live templates remain protected. Aliased data-directory configurations work through a once-resolved physical root while interior links stay refused. Successful history confirmations announce the outcome, return focus to the persistent count and clear the selection; refreshed lists discard deleted IDs, and the selection count is announced. Regenerate API clients for GET /system/storage. (#322)

- Add explicit individual and bulk history deletion approval, durable confirming actor/time, dependency protection, revocation, and browser review/cancellation. Loop deletion keeps its separate explicit history confirmation and ADR-0033 behavior. Runs keeps all eight columns readable across responsive widths, gives selection checkboxes 44 px coarse-pointer labels, and preserves paging and filters. No automatic cleanup is introduced. **Upgrade:** apply SQLite migration 0022 (approval, consent revision and indexed replay-source backfill); all existing history remains retained, with no reset required. Regenerate/update API clients for the new approval field and confirmation routes. (#187)

- Following a run live in the inspector no longer slows the gateway as its history grows. The live view reads only the run record, the latest evidence and the current thread, each bounded whatever the history length; refreshes are coalesced to at most one every 500 ms with one in flight, and each reads only what its events can change (the current thread only after thread-changing events and while it is shown, so a node streaming progress refreshes the run record alone). The thread panel shows the current thread while following; a completion's exact patch diff (`thread?at=N` and `N-1`) is read once the reader selects it, while the thread on screen just before stays. A refresh reads each model with a request that starts after the change, so a first load that a live batch overtakes is read again. `/observation`'s latest gate and fresh-session choices seek two new partial indexes instead of scanning every decision or resume, so an ungated cyclic loop no longer slows them. The Timeline announces only what the reader changes ("Following live." or "Following paused." with the window), lets Tab and Shift+Tab leave the rows in one step, and keeps focus on Follow live. **Upgrade:** the gateway applies migration 0021 (two indexes on `run_events`, no data change) at startup; rebuild the API and the web app together. No API or client contract changes. (#186)

- Shutdown acceptance fixes (ADR-0049). A terminal Ctrl+C on Windows now starts a normal drain without killing running Codex turns: the Codex CLI gets its own hidden console like scripts and the Claude CLI, through a pnpm patch to `@openai/codex-sdk` 0.160.0 that adds `windowsHide: true` to its spawn; before, the keypress reached the CLI, the turn failed as `HARNESS_DELIVERY_UNCERTAIN` and the gateway could exit with no grace or choice. Force no longer waits indefinitely in `forcing` when a process started by the Codex CLI keeps the CLI's output open: five seconds after the abort the turn fails `HARNESS_TERMINATION_UNCONFIRMED`, force ends in `force-failed` with the run in `unconfirmedRunIds`, and **Force exit** is offered; GraphGoblin cannot end that process itself, so end it by hand. On Windows, a script or Claude process that exits on its own just before it is stopped counts as stopped once its output closes, instead of failing with unconfirmed termination, and a process Node already saw exit is no longer signalled by PID. **Upgrade:** run `pnpm install` so the SDK patch is applied. (#319)

- Codex now receives the effort the editor saved and the run records: `max` is sent as `max`, no longer silently as `xhigh`. GPT-5.5 stops offering `max`, matching the Codex CLI's model catalog, and refuses it with `EFFORT_UNSUPPORTED` before any request. The editor keeps such a choice but names it on the Effort field and lists it as an issue on the node, for inference nodes and LLM decisions, until a supported effort or Default is chosen. **Upgrade:** change any GPT-5.5 node, LLM decision or default set to `max` (in loops, Settings or `GG_DEFAULTS`) to `xhigh`. (#205)

- Measure maintained tooling and generators with the shared coverage gate, lint tooling, and strengthen concurrency, typed API error, webhook reopen, editor readiness and native MCP lifecycle assertions. (#264)

- The retired conversion machinery is removed (ADR-0042): the `graphgoblin-upgrade` tool and its resolution generator, the store inspect/apply code and its bounded scan, the v1-to-v4 definition converters, the frozen `V2*`/`V3*` contracts and their capture scripts, the `@graphgoblin/domain/upgrade` entry point, and their conversion-only tests and fixtures. The CI upgrade step now checks current-format schema/data evolution only. The store guard, fresh initialization, corruption and ledger checks, Drizzle migrations and `check:migrations` are unchanged. **Upgrade:** the `pnpm graphgoblin-upgrade` script is gone; `pnpm test:upgrade` checks current-format migrations and startup preservation; use a build up to `cfae696` if you still need to convert an old export once, and `pnpm test:reset` to check the reset. (#188)

- Stores, imports and device drafts in another format are refused clearly and never converted (ADR-0042). Startup names the data directory, the database, the format found and required, the reason and the reset command, and prints no stack trace; `--preflight` reports it as a failed database check and inspects an existing store read-only, as startup does, so a failed readiness check leaves the database and its write-ahead log byte for byte as they were. `POST /loops/import` answers an older export or definition with `400 LOOP_FORMAT_UNSUPPORTED` (`errors.foundFormat`, `errors.requiredFormat`) and no longer returns `notices`. The editor lists an older device draft as **Unsupported device draft** and pauses editing until **Discard this device draft** removes that one browser copy. New `node apps/api/dist/main.js --reset`: a dry run lists what it would remove and changes no data-directory byte; `--yes --data-dir <path>` naming the configured data directory removes exactly the listed run workspaces, artifacts, database files and lock under the data-directory lock, keeping `master.key` and everything else and removing links themselves. Immediately before each removal it rechecks the planned filesystem identities of the physical data-directory root, every physical ancestor (including kept database folders), and the entry; replacements stop the reset with a partial-removal report and are preserved. Node has no handle-relative removal, so an external process can still race between the check and removal; the lock prevents concurrent GraphGoblin changes. Entries that cannot be inspected safely (including Windows AF_UNIX sockets) refuse with their path and operator guidance. The independent store reader now owns and cleans its temporary copy after its SQLite worker exits or the CLI dies; the next reset reaps only marked copies with matching identities and dead owners, preserving unrelated temp entries. A readable preview followed by a failed locked read now refuses before removal, naming the cause and asking for a rerun; a locked plan that would keep a preview-selected run workspace also refuses, preserving its identifying database. Both reads unreadable retain the damaged-store reset. Busy stale-copy refusals name the copy, give recovery steps and say precisely that no data-directory byte changed. It refuses, before listing or reading anything, a database that is the `artifacts` or `workspaces` directory or a lock file under any spelling (the manifest would list it twice or both remove and keep it), a database that is not a regular file (a FIFO, socket or device), a Windows name with a trailing dot or space, a Windows stream name (`graphgoblin.db:stream`), and a spelling that identifies no listed entry; a different letter case or a Windows short name (`GRAPHG~1.DB`) resolves to the directory's own spelling of the same file by filesystem identity, never by case folding, so two distinct files whose names fold alike are never confused; the data directory named by `--data-dir` is compared by identity (it must be a directory), the database must lie under the configured data directory's own spelling or its physical path compared exactly, and a hard link that would leave the database reachable under another name is refused. **Upgrade:** nothing to do for a format-4 store. A store, export or device draft from before format 4 can no longer be brought forward by this build: keep the old build for it, or reset with the command the startup message prints (back up the stopped data directory first if you might want it). API clients that read import `notices` must stop. Owner QA steps: [docs/qa/2026-10-19-wp-b3-reset](docs/qa/2026-10-19-wp-b3-reset/README.md). (#266)

- Expose main's Resume/Replay eligibility through one server policy, typed refusals and accessible inspector explanations; retain exact parent/child and fork identities and refuse stale/repeated intents. Replay explains the scripts, provider turns, child runs and deliveries that can run again for the new run, preserving the source and its own delivery records. Uncertain scripts retain explicit consent bound durably to the exact child failure during parent recovery. Live run reads use bounded indexed evidence rather than decoding accumulated history. Maintained script and plugin callers send the reviewed observation. Fork admission atomically deduplicates the observed intent on the fork row, without appending to source history. **Upgrade:** API/MCP recovery callers must pass `observedSeq` from the reviewed read and explicit `retryUncertainScript: true` when retrying the current uncertain script; regenerate clients and update the web app. Event-store adapters and decorators must implement or forward the bounded `recoveryFacts` port method. Apply schema migrations 0024 (atomic Replay intent) and 0025 (indexed recovery evidence); no store-format reset is needed for current-format stores. (#256)

- Stop automatic replay of an interrupted script dispatch: recovery records resumable `SCRIPT_OUTCOME_UNCERTAIN` with visit/dispatch provenance, explains that the previous attempt may already have produced its effect, and requires an explicit Resume or Replay to run it again. Progress/completion persistence failures retain that typed uncertainty and the recovery controls; parent subloop failures retain child dispatch provenance. Forced stop, expired run deadlines and unconfirmed process termination retain their non-resumable causes alongside the uncertainty. The inspector's recovery dialog also offers Cancel to leave the run failed. Proven spawn refusals (including Windows `.cmd` `EINVAL`) use resumable `SCRIPT_START_FAILED`; completed nonzero exits keep `SCRIPT_EXIT_CODE`. **Upgrade:** an earlier unfinished script visit without a dispatch marker fails as uncertain on recovery or next execution, with a visit ID and no dispatch ID. Inspect its external effect, then choose Resume or Replay knowingly, or Cancel/leave it failed. Either retry can repeat the effect. Dispatch events and optional failure provenance are additive; no stored rewrite or migration is required. (#321)

- Child admission commits the child and the parent's `child_run.started` together, so recovery reuses the same child after a lost acknowledgement or a crash before parking. The parent's `child_run.finished` shares its node outcome or failure append. Mapping retries reuse a finish for the same observed child terminal sequence; an independent child retry requires a fresh park/wake and records its new outcome. Existing event and database shapes are unchanged; no migration or reset is required. (#320)

- Dependencies and runtime: undici 8.12.3 (test-only, reached through jsdom; lockfile only) resolves the high advisory GHSA-xjj6-f33q-929c, and the dependency audit no longer accepts it. Installation, development and gates now require Node 22.22.2 or later (`engines.node` and `devEngines.runtime` `^22.22.2`, ADR-0058): several development dependencies declare that floor, and the fixed undici cannot load on older Node 22. The built app still runs on any Node 22. **Upgrade:** select Node 22.22.2 or later before running pnpm (install, build, tests); pnpm refuses an older Node 22 with a version message. A running instance needs no change until it is rebuilt. (D-039)

- Bound browser run history to 512 rows / 1 MiB, add older/newer and sequence browsing, and window Timeline rows while reading complete thread/evidence projections from the server. **Upgrade:** the old device event cache is discarded once and rebuilt from complete server history; no server migration is needed. (#186)

- Reduce measured engine hot-path work with yielding finalization history pages and durable fresh-entry counts, preserving full history, visit limits, return delivery and recovery. (#268)

- Run provider-free functional browser checks in CI on Edge with zero retries and one worker, publish live exclusions, and upload available failure or cancellation evidence and the HTML report. Update stale #244 delivery/event assertions (#400) and #204/#205 model assertions, synchronize draft/PWA lifecycles and zoomed editor targets, verify durable webhook defaults and authored fallback persistence, and retain a regression for missing post-terminal history. Drive native routing gestures on absolute deadlines without Playwright drag-interception overhead. Use bounded isolated web unit threads and calibrate the unchanged 300-graph correctness corpus's execution watchdog; retain conflict assertions, native performance limits and coverage thresholds. (#241)

- Separate execution outcome from durable finalization across run reads, SSE, client waits, MCP and the inspector. Pending returns keep subscriptions live; final delivery failures remain distinct from execution success. **Upgrade:** update API, api-client and MCP callers together: run snapshots expose optional finalizedAt; waitForRun/wait_for_run finished now requires terminal execution and that acknowledgement, and SSE completes only after finalization. Inspect deliveries and return.failed for delivery outcome. No migration or store reset. (#185)

- Missing provider sessions identify their handle and origin and offer an explicit API/inspector choice to restart that node with a fresh conversation. The choice survives restart, retains context mode/model/effort, and records actor, time and lost provider context; plain Resume never silently starts fresh. Codex announces reuse only after native identity confirmation and turn success. **Upgrade:** update gateway, web and generated clients together for the added failure/resume-event fields and `/runs/{id}/recover-session`; historical failures without typed provenance require a deliberate new run/replay. No SQL migration or store reset is needed. (#265)

- Show gateway drain state and active run inspectors on every page, with explicit keep-waiting and confirmed force controls, current-state conflict handling, and connection-closure feedback. Closing or reloading a tab never requests shutdown. Choices reject stale tokens before dispatch: a token names one gateway, one entry into a phase and the choices accepted since. **Upgrade:** update the gateway and web app together; browser choices require the shutdown control token. (#319)

- External Events now require one owned stable loop ID and an unambiguous matching Event entry, save a durable frozen admission before 202, and recover with recipient-scoped request keys and truthful delivery states. **Upgrade:** external senders must add `loopId` to `POST /events` and `triggerNodeId` when multiple published entries match; the former broadcast body is refused. Omit `dedupeKey` for unkeyed delivery; a supplied key must contain 1 to 512 characters of well-formed Unicode without U+0000 (NUL), with an empty or NUL-containing key refused as 400 `VALIDATION_FAILED` before saving anything. Keyed retries return the original delivery, with typed `STORED_EVENT_INVALID` for unreadable saved delivery data; failed receipts release authored payload keys for new request keys. Inspect `delivery` and `runIds` for admission progress; the Events page also shows the target loop link, entry trigger and admission ID before a run exists. Migration `0020_targeted_event_admission` adds a separate ledger without rewriting historical Events, which keep their links and show admission "not tracked". Payload depth above 994 is refused with a bounded typed diagnostic for Events and URL webhooks; webhook-derived NUL keys return 422 `KEY_INVALID` before saving anything. A receipt metadata-write fault no longer blocks later due Events in the same recovery sweep; other webhook contracts stay intact. (#343)

- Run history shows inserted patch values, pinned node/route/loop labels, readable probabilities with exact event and run JSON, and recorded cancellation or failure causes. (#255)

- Enforce visible, pinned structured-completion deadlines for LLM decision evaluations and output-transform repairs through the structured port, abort overdue Codex work, release run capacity and discard late results while preserving explicit cancellation. No completion deadline applies by default; Unlimited removes that cutoff. **Upgrade:** engine embedders configure `LoopSettings.structuredTimeoutMs` instead of the previously unenforced `EngineSettings.structuredTimeoutMs`; startup migration `0019_completion_deadline_defaults` materializes omitted loop/pin deadline values as null in drafts, versions, run snapshots, queued events and admission intents, preserving authored values. This also fixes reopening pre-#243 loops without `runDeadlineSeconds`. Same-session inference schema repairs follow node/run timeouts. Timeout details retain the completion provider, model and effort. Direct evaluator callers must supply `runId` and `structuredTimeoutMs` (null for Unlimited). Export and API clients must accept the nullable loop-settings field `structuredTimeoutMs`, `pinned.limits.structuredTimeoutMs` and the `STRUCTURED_COMPLETION_TIMEOUT` value of `RunErrorCode`. Regenerate clients for this contract. (#270)

- Page SSE replay and bound transport buffering, honour backpressure, and report slow readers explicitly with cursor recovery. Replay and live notification overflow catch up from durable history on the same connection; transient replay failures retry. Bounded lifecycle and tail reads confirm completion only after historical outcomes and durable delivery audits are delivered; an id-less `stream.complete` control also completes empty terminal cursors. Stored-history corruption is fatal before or after SSE headers. The inspector shows the retry reason and bounds held batches using the client's received JSON size. History browsing follows in #186 round 2. **Upgrade:** rebuild the API, API client and web together for `stream.complete`, typed stream failures and the `onEvent(event, jsonBytes)` callback; SSE consumers must wait for completion rather than stop at historical terminal events. No store migration is required. (#186)

- Events keeps loaded history stable when new events arrive or Refresh fails, announces availability and check failures, and offers deliberate Refresh with a newest-page status, individually clearable type/time filters and opaque paging preserved. Obsolete Refresh responses cannot overwrite a newer snapshot across revisits; inclusive anchored receipt reads keep displaced pending rows up to date. (#240)

- Show model and reasoning effort directly in inference and LLM decision editors, each in one dropdown naming the inherited default. Refresh default labels on dialog open, window focus and Settings saves; describe inherited values and unsupported efforts accessibly. Refuse a manual run whose Claude effort is outside the ready capabilities before recording it. Classifiers keep Question, Model, then Answer with no effort. Process defaults are exposed read-only for accurate labels, and a label whose latest Settings or process-defaults read failed says unavailable until a read succeeds, while Effort then offers only the efforts every enabled model supports and marks a saved effort outside them as of unknown support; saved configuration shapes are unchanged. **Upgrade:** no stored data changes. API clients gain the read-only `GET /system/model-defaults` (`system:read`), and a manual start can now answer 422 `EFFORT_UNSUPPORTED` on the node when Claude's ready capabilities do not support its effective effort; deploy the web app and API together. (#205)

- Reconcile current-thread reads from verified checkpoints and durable event tails; keep open and reloaded inspectors following resumed failed runs without applying unfinished patches or writing execution state. Persist each checkpoint's open-visit replay state so a delayed duplicate completion cannot hide another node's durable patch. **Upgrade:** SQL 0018 adds nullable `thread_snapshot_replay_state`; existing snapshots use full replay until the next checkpoint write. Implementations of `RunRepository.saveThread` must supply `(runId, thread, seq, replayState)`. (#116)

- Normal shutdown drains executing work, queued family continuations and due wakes while preserving durable parks and pauses for restart. Independent intake uses leases: new Events are refused before consuming their dedupe key, and intake already accepted before drain retains durable work. A wake during delivery cleanup holds controls open through required continuations; the final readiness handoff refuses later wakes before any write. Shutdown controls expose a configurable five-minute wait/force notice; force records interrupted execution with node/attempt evidence and awaits cleanup. Earlier unconfirmed terminations remain visible without trapping a later stop. **Upgrade:** a second SIGINT/SIGTERM at least one second after the first explicitly forces (duplicates within that second are ignored); after `force-failed`, a further force exits code 1 and leaves the lock for reclamation. Update Compose `stop_grace_period` (the example uses `1h`) and supervisor deadlines, or request API drain before stopping the service for indefinite waiting. (#224)

- Add opt-in inference `session.policy: resume-own`, isolated per node, run and harness across repeated visits and restart. Optional `resetAfterVisits` resets only that provider conversation after the authored number of completed visits; omission introduces no reset. Existing fresh/previous/named selection and prompt-delivery provenance remain unchanged. The editor exposes the policy and optional reset with context guidance. **Upgrade:** no store rewrite, reset or SQL migration is required; API/export consumers must accept the new session-policy variant and optional positive safe-integer reset field; custom HarnessSessionRepository ports must implement forNodeAttempt. (#33)

- A parent run writes its child's `child_run.finished` in the same append as the outcome it reaches with it (the subloop node's `node.finished`, its `run.failed` or its cancellation), so a process that dies in between no longer leaves a completion that crash recovery records a second time. Each durable outcome carries the completion its attempt observed. (#398)

- Dependencies (superseded by the undici 8.12.3 entry above, which removed this exception): the CI dependency audit accepted the high advisory GHSA-xjj6-f33q-929c (undici below 8.12.2, denial of service via an unhandled error on excessive content encodings), reported from 2026-10-24. undici reaches the workspace only through jsdom, the web test environment, which talks only to local test servers; no workspace code imports it and no built app bundles it. The fixed undici 8.12.x cannot load on Node 22.14, which local gates still use, so web tests would not start (the ADR-0040 patch-floor gap). The exception is listed with its reason in `pnpm-workspace.yaml`. **Upgrade:** none. Once the local Node 22 is 22.22.2 or later, remove the entry and take undici 8.12.2 or later. No behaviour change.

- Show execution defaults in the editor and Settings, pin them on runs, and support explicit Unlimited node visits and repeat passes plus optional authored run deadlines. Runs default to 10 visits and no deadline; remove Claude's hidden provider-turn and ten-minute inference ceilings, preserve typed transport/output failures and retry positively unsubmitted transient transport failures once. **Upgrade:** no existing loop or run gains a deadline. Omitted deadlines and `runDeadlineSeconds: null` mean no deadline; `null` explicitly selects Unlimited visits or passes. SQL 0017 pins existing runs and saved admission intents from their immutable definitions, preserving authored deadlines and pinning null when omitted. Export/API clients must accept nullable limits, the new run pin limits and typed deadline/transport/output failures. Programmatic Claude harness callers must remove `maxTurns` and `turnTimeoutMs`; use authored node/run deadlines. The 16 KiB per-item detail excerpt remains a storage bound; full final results are preserved. No owner-store changes were performed. (#243)

- Preserve the exact authored or repair prompt after a proven pre-submission refusal. Record submission classification and acceptance markers per logical visit; uncertain work continues only a usable session, and missing sessions fail explicitly. An inherited previous/named session without acceptance of the authored task cannot authorize continuation (ADR-0045). Non-pinned generic Codex exits and lost streams retain Resume when session evidence permits it; generic Claude failures require adapter retryability evidence. Pinned policy, configuration and argument refusals remain non-resumable for both. Synchronous repair-start refusals retain the exact repair prompt and use the same typed failure and pinned-refusal rules as initial launch. The inspector lists selectable turn/submission rows with the node ID; provenance values remain REST-only, with the detail view coordinated with #379. Claude result-only acceptance is now recorded as soon as the successful record validates, before process exit; usage and completed results still wait for verified exit. **Upgrade:** on the old build, let every run inside an inference node finish or cancel it before upgrading: startup recovery automatically resumes `running` runs. After upgrading, never resume a failed run whose failure is on an inference node and whose log has no `harness.turn`; use Replay from the node, delete its loop, or reset the store. Ignoring this rule resends the authored prompt blindly: fresh policy starts a new conversation, while previous/named can repeat it in the inherited conversation. Regenerate API clients for `failure.inference`, `HARNESS_DELIVERY_UNCERTAIN`, `HARNESS_SESSION_MISSING`, `harness.turn` and `harness.submission` (now `submitted` for positive acceptance). No compatibility recovery or silent fresh-session fallback is provided. (#244)

- Dependencies: body-parser 2.4.0 (pulled by the MCP SDK through Express; lockfile only, with `qs` moving one patch to 6.16.1) resolves the high advisory GHSA-27r3-jxmh-p828 (denial of service via trailing bytes after a compressed request body) that the CI dependency audit reported from 2026-10-23. No behaviour change.

- Dependencies: zod 4.6.7 (every workspace range raised to `^4.6.6`, the lockfile deduplicated so the ESLint plugins resolve it too) resolves the high advisory GHSA-mrhx-c7xc-m3w5 (memory exhaustion while validating oversized constrained collections) that the CI dependency audit reported from 2026-10-23. No behaviour change.

- The Claude harness now offers **Claude Sonnet 5.5** (`claude-sonnet-5-5`) and **Claude Haiku 5.5** (`claude-haiku-5-5`), each with `low`, `medium`, `high`, `xhigh` and `max`, beside Opus 5.5 and Fable 5.1. Both ids were verified on 2026-10-18 with bounded real turns through installed Claude Code 2.1.292 and a Claude.ai login, which reported exactly the requested model. They use the same exact-model, effort, readiness and catalog checks; aliases and the older `claude-haiku-4-5-20251001` (no effort control in the CLI) are not admitted. `LIVE_CLAUDE=1` runs a separate one-turn live smoke per new model. **Upgrade:** none; the next start adds both catalog rows enabled and keeps every existing enable switch. Claude Code's documentation names 2.1.293 as the minimum for Haiku 5.5; update the CLI if a Haiku run fails. (#206)

- The run inspector and the Events page lay out large values within a bound: up to 4,096 characters of a result, variable, message, wait prompt, patch value or thread JSON at once (1,024 in diff columns, progress rows and table cells), produced without formatting the whole value, with **Show all** for the whole text in a scrolling region and **Download JSON** for the exact stored value; nothing stored or executed is truncated. The full thread JSON is built only while open, thread reconstruction is remembered per selected event while a live log grows, Node progress rows and the evaluation reasoning excerpt wrap at any character instead of widening the page, which fixes #380, and the thread's messages are laid out fifty at a time with the rest one click away. A run whose recorded events exceed 2,000,000 characters has its thread reconstructed on request (**Reconstruct the thread at event N**) rather than on every selection, and the browser's stored event logs restart from the first event once because they now carry that size (#259).

- Preserve the exact authored or repair prompt after a proven pre-submission refusal. Record submission classification and acceptance markers per logical visit; uncertain work continues only a usable session, and missing sessions fail explicitly. An inherited previous/named session without acceptance of the authored task cannot authorize continuation (ADR-0045). Non-pinned generic Codex exits and lost streams retain Resume when session evidence permits it; generic Claude failures require adapter retryability evidence. Pinned policy, configuration and argument refusals remain non-resumable for both. Launch exceptions, streamed errors and rejected results share failure and submission mapping: synchronous missing-session refusals remain `HARNESS_SESSION_MISSING` and `session-missing`, with Resume refused regardless of retryability, while restorable repair refusals retain the exact repair prompt. Explicit delivery uncertainty and unconfirmed termination are preserved before a handle is returned. One shared ranked evidence fold covers launch, streamed/top-level errors, turn failures, rejected results/promises, iterator throws, cleanup and cancellation: unconfirmed termination, missing sessions, pinned refusals, explicit submission metadata, ordinary typed causes, then generic wrappers; later evidence wins within each class. Classification-write faults add `details.recording` without changing the primary failure, provenance or Resume eligibility. Codex preserves typed causes and explicit submission metadata at every SDK boundary, with the acceptance guard intact. Every turn intent precedes its fallible append; guarded reconciliation retains the exact retry in `failure.inference.retry` when the intent's persistence is unresolved. The inspector lists selectable turn/submission rows with the node ID; provenance values remain REST-only, with the detail view coordinated with #379. Claude result-only acceptance is now recorded as soon as the successful record validates, before process exit; usage and completed results still wait for verified exit. **Upgrade:** on the old build, let every run inside an inference node finish or cancel it before upgrading: startup recovery automatically resumes `running` runs. After upgrading, never resume a failed run whose failure is on an inference node and whose log has no `harness.turn`; use Replay from the node, delete its loop, or reset the store. Ignoring this rule resends the authored prompt blindly: fresh policy starts a new conversation, while previous/named can repeat it in the inherited conversation. Regenerate API clients for `failure.inference` (including the exact unresolved `retry` intent), `HARNESS_DELIVERY_UNCERTAIN`, `HARNESS_SESSION_MISSING`, `harness.turn` and `harness.submission` (now `submitted` for positive acceptance). No compatibility recovery or silent fresh-session fallback is provided. (#244)

- Explicit inference harness changes preserve unset model/effort inheritance, choose compatible enabled loop, Settings, then ecosystem defaults for explicit models, and wait for initial checks without pinning or remounting. Failed lookups retain authored values; catalog failures hold publication even with cached choices. Blocked incompatible drafts must be corrected before saving. Saved selections agree with adapter requests. A concurrent field edit cancels a pending switch and clears its waiting notice. **Upgrade:** rebuild the API and web app together with the regenerated client for the required `ecosystemDefault` catalog response field. No store migration or reset is needed. (#204)

- Completion evidence that loop-back exits used to give is kept under decision gates and terminal exits. **Exit evaluation** at the top of a run shows the last gate decision: route, pass, and the limit that stopped a repeat. When the exit's Returns is None, it says nothing was returned by configuration, not by failure, and names the exit and start-request destinations that received nothing, or identifies a quiet exit. Result shows a `null` return. When the pinned exit's Returns is an expression, or the pinned definition is not available, it says that the history alone cannot show whether nothing or an unrecorded null was returned (a format-4 run recorded by an older build omitted a null result) instead of asserting a None configuration. Decision details name the chosen route's authored label and, for classifiers, its criterion. The exit editor says destinations receive nothing while Returns is None and names a quiet exit. Route, Choice option, Noul side and Score band help states the count and uniqueness rules and describes IDs as output ports. Behaviour and stored data are unchanged. The inventory is in `docs/qa/2026-10-18-exit-evidence-inventory.md`. The QA recipe and its four loops are in `docs/qa/2026-10-19-wp-g4-exit-evidence/`. (#129)

- Mark a loop's latest run unavailable when its event history cannot be read, retaining the exact count and diagnostics guidance instead of a stale status badge. (#236)

- Latest-run summaries also validate the selected run's initial thread and any cached thread snapshot. Damaged threads remain counted and show "latest run unavailable" instead of a stale status badge after restart; an absent cached snapshot remains valid. (#236)

- Loops show "latest run unavailable" and direct operators to run history diagnostics when the selected latest run fails full-record decoding, including a valid but stale status beside damaged snapshot data after restart. Its exact count is retained; no older run or partial status badge is substituted. (#236)

- History readers decode only the requested page, so a malformed lookahead row no longer hides healthy run or inbound events. Requested malformed run events still return `STORED_EVENT_INVALID`. (#231)

- Runs and Events append complete, filtered history through opaque cursors; MCP event pages use authoritative tail metadata, same-millisecond API IDs are monotonic, and valid run filters compose with cursors. **Upgrade:** `runs.list` and `events.list` now return `{ items, nextCursor }`; MCP `list_runs` replaces timestamp paging with `cursor`/`nextCursor` and loop/status/parent filters (no `before` parameter); REST `before` remains a timestamp filter. `/events` now rejects unknown query parameters with 400 and requires a timestamp for `before`. Cursors encode positions only: different filters continue from the same position. Regenerate clients for inbound-event cursors and run-event `hasMore`. (#231)
- Loops show their true latest run and exact run count from an owner-scoped SQL summary, including beyond 500 unrelated runs and tied creation times. `GET /loops` items now include `latestRun` and `runCount`. Damaged latest summaries remain counted and display as unavailable; migration `0016_loop_owner_history` indexes owner-scoped lookups and counts. (#236)

- Recognise explicit Claude auth-status sign-out text on stdout or bounded stderr even after a successful CLI exit; empty or unrecognised status remains unknown, and process failures keep precedence. (#179)

- Preserve explicit authentication (HTTP/API 401/403) and quota (429) readiness when diagnostics also mention network settings. Claude no-turn probes consult recognised stdout failures when stderr is only an unrelated warning; recognised stderr remains primary on conflicting diagnostics. Empty or unrecognised successful login output is `unknown` without `authenticated`, rather than an invented sign-out. No model turn is used. (#179)

- Check manual run readiness across the pinned parent and recursive subloop definitions before queuing the parent. Shared harnesses use one no-turn probe; distinct harnesses are checked concurrently. A nested readiness failure identifies the child loop and node and prevents preceding parent effects. Scheduled, webhook, child and resume starts keep their existing checks. (#179)

- Report precise no-turn CLI capability, authentication, quota and transport readiness; share concurrent probes within explicit validation, publication, preflight and manual run admission while draft writes make no probes and preserve model choices on failed lookups. Codex probes use exclusive `mkdir` directories with at most four fresh names, avoiding Windows' `fs.mkdtemp` failure from 248 characters; existing names are neither reused nor removed. Transport detail says "Claude reported a connection or provider service error." (or Codex) without assuming a connectivity diagnosis, and CLI syntax errors take precedence over network words in option names. Each readiness problem is one detail sentence (naming the failed CLI version or option for Claude and Codex) and one action ending "then retry preflight". Settings, Harness preflight labels each badge (Ready, Unknown, CLI not found, CLI update needed, Sign-in needed, Usage limit, Connection failed), adds **Retry preflight**, keeps the last result with "Rechecking…" during a background refetch and gives "listed by adapter" a neutral tone. Defaults show one short readiness line for Codex and Claude alike and label an unoffered saved model "(saved)"; catalog rows of a not-ready Codex or Claude harness say so; the model picker keeps a ready Claude field editable during a focus refetch, offers **Retry Codex preflight** beside a known Codex failure, and no longer says "model availability". **Upgrade:** rebuild API and web together; preflight responses require a server `state` (`checking` is client-only), and `authenticated` is omitted when login is unknown. `HARNESS_UNAVAILABLE` is replaced by `HARNESS_READINESS_<STATE>` for API/MCP diagnostics. No store reset is needed. (#179)

- Complete finalization of executions that finished before the upgrade with a retired Event return: skip that return with a structured `LOOP_UPGRADE_REQUIRED` warning naming the run, loop and version, finish the other returns, and notify the parent of the recorded execution outcome. **Upgrade:** this does not publish an Event or rewrite history, and does not claim whether an old effect happened. Repair or delete the affected loop before running it again; admission and unfinished pinned executions still refuse the retired definition. No additional migration is needed. (#246)

- Webhook returns now use a stable `Idempotency-Key`, five attempts with a 10-second timeout and 2, 5, 10 and 20 second delays, and durable typed delivery outcomes exposed separately from execution in REST, api-client, MCP and the inspector. Orderly stop starts no new attempt: in-flight attempts finish within their existing deadline and pending deliveries resume on restart (D-021). Loop deletion stops pending delivery without orphan events; indexed delivery projections batch each page. Receivers must implement their own deduplication if duplicate effects are unacceptable; GraphGoblin does not assume they do. **Upgrade:** back up the stopped store before upgrading. Migration 0015 converts historical webhook returns once in an atomic code-and-SQL transaction, using the frozen receipt contract (including URL validity and full code-point lengths past embedded NULs); damaged pending threads and receipts that fail that contract stay byte-identical and appear in per-run `HISTORY_UNREADABLE` diagnostics for explicit repair or deletion, while the API and healthy runs start normally; old failures stay final, while unfinished old returns consume one unknown attempt with four retries and a newly allocated identity that cannot deduplicate a pre-upgrade request. The previous build refuses a migrated store with `DATA_UPGRADE_REQUIRED`; a restored backup boots. Regenerate clients for `deliveries`, its required sticky `acknowledgementUncertain` flag and `delivery.*` events. Earlier unknown acknowledgements remain visible after later rejection and success; invalid HTTP statuses retry as `transport` / unknown within the same budget. (#246)

- Replay forks record their actual initial thread, and the inspector reconstructs inherited values, messages, counters and gate passes from that seed, matching execution from the first event. (#245)

- Dependencies: `@modelcontextprotocol/sdk` 1.32.1 (apps/mcp) and Vite 8.3.4 resolve the high advisories GHSA-22jm-h49p-29qw, GHSA-46jr-4wx8-v453 and GHSA-587h-7wmj-h5pm that the CI dependency audit reported from 2026-10-21; the lockfile dedupe also moved nanoid and postcss one patch. No behaviour change.

- A subloop child's execution failure or cancellation is now the parent's, exactly as if the failing work ran inline (ADR-0044). The parent fails at its subloop node with the child's failure code and resumability (deterministic failures stay non-resumable), a message naming the child and `details: { childRunId, childNodeId?, childDetails? }`; the run inspector links the **failed child run**. Resuming the parent resumes the same child in place, whose failed node runs again with its thread, pins and recorded sessions intact; crash recovery alone never resumes the child. Cancelling a child cancels the parent awaiting it (`run.cancel_requested` from the child), and its own parent in turn. A child that ends through a Failure or Exhausted exit is still ordinary returned data and the parent continues. **Upgrade:** a parent no longer continues after its child fails or is cancelled, so a loop that branched on `lastOutput.value.status` being `failed` or `cancelled` now fails or is cancelled instead; to treat a business rejection as data, end the child with a Failure exit. A parent already waiting on a child at upgrade time follows the new rules when that child finishes. Engine `HandlerServices` implementations must provide `resumeChild`; `ChildOutcome` carries the child's `failure`. (#251)
- Subloops are awaited calls and the only way loops compose (ADR-0044). A parent continues only after its child has finished, and a child's wake is bound to the parent park it observed (`waitId`, kind `child`, child run), so a delayed notification can no longer answer a later input wait or the next visit of the same subloop node and orphan its live child; an unfinished child is never mapped. A child exit returns its configured output, or none: a child whose exit returns `none` now leaves `result` absent from the parent's summary and custom mapping and removes `resultTo.var` (applied after any variable merge, so a merged copy, such as the child's inherited one, never restores or overrides the result), while a returned JSON `null` still arrives as `null`. A child that finished while the process was down, or a parent whose wake was durable when the process died, continues exactly once after restart, nested children included. Exits no longer publish Events: the `event` destination, `ReturnDeliveryPort.publishEvent`, the API's in-process event bus and the run-chain guard (`MAX_EVENT_CHAIN`) are removed; `POST /events` still starts matching event triggers. **Upgrade:** stored data is not rewritten. Before upgrading, run `SELECT l.name, v.version, v.status FROM loop_versions v JOIN loops l ON l.id = v.loop_id WHERE v.definition LIKE '%"kind":"event","eventType"%'`; it must return no rows. For each loop it lists, replace the exit's Event destination with a Subloop call to the receiving loop (or remove it) and publish on the old build, then hand-edit the JSON of any older version still listed, or delete the loop (the only way to clear a listed draft-run snapshot, which storage keeps immutable). After the upgrade a stored version, draft or draft-run snapshot that still holds an Event destination is refused before it is served or run: loop detail, version, export and publish reads, run starts and replays answer 409 `LOOP_UPGRADE_REQUIRED` with `loopId`, `versionId`, `version`, the destination `paths` and the repair in `detail`; a run already pinned to it fails with the non-resumable failure `LOOP_UPGRADE_REQUIRED` before its next node, and so does a parent awaiting or starting it. The API still starts: the store-level startup check refuses other format departures but not a definition whose only departure is such a destination. To repair, remove the destination from a published version or draft by hand with GraphGoblin stopped; a draft-run snapshot cannot be edited (migration 0014's immutability trigger), so delete its loop with `DELETE /loops/{id}` once the loop's runs are terminal (this removes its runs and snapshots), or reset the store. History that recorded an Event delivery or an `event` return default (`SELECT DISTINCT run_id FROM run_events WHERE payload LIKE '%"kind":"event","eventType"%'`) becomes unreadable: `GET /runs/diagnostics` lists it; delete it with its loop or repair it by hand. Loops that tested a silent child's `result` for `null` should test `$exists(...)` instead. Start requests and MCP `start_run` no longer accept an `event` return default; `@graphgoblin/api` no longer exports `InboundEventBus`, and `FakeDelivery.events` is gone. (#242)

- Refuse poll items that exceed SQLite's stored nesting limit with bounded `POLL_ITEM_REJECTED` / `NESTING_DEPTH_EXCEEDED` diagnostics, leave their keys unconsumed, and admit later eligible items in the same poll. Already consumed keys remain silent even if their current payload exceeds the depth bound. Iterative validation handles deep JSON without relying on stack overflow. Malformed batches and unclassified/storage failures retain their existing refusal policy. (#140)

- The Claude CLI readiness check creates its empty working directory with `mkdir` instead of `fs.mkdtemp`, which on Windows refused check paths of 248 characters or more although the CLI starts there. A name that already exists is never reused or removed; up to four fresh names are tried. The check, which also runs before every turn, now passes with a system temporary directory of up to 233 characters. The Codex `CreateProcessWithLogonW failed: 267` command failures reported in #102 came from worker-supplied working directories that did not exist, not from GraphGoblin; evidence is in `docs/qa/2026-10-19-wp-f5-launch-diagnosis.md`. (#102)

- Publish flushed artifact bytes by atomic rename, verify hashes on reads and repeated writes, and replace corrupted files safely under concurrent retries. After a failed rename, accept verified bytes already published by an identical writer. Downloads report `ARTIFACT_CORRUPT`; publication failures remain resumable as `ARTIFACT_WRITE_FAILED`, and explicit resume continues the recorded provider session with a continuation prompt. (#234)
- Preserve absent run results separately from JSON `null` and all other JSON values across SQLite writes, reads and restart; settings now accept JSON `null`, empty loop descriptions remain present, and rejected run/settings updates preserve prior values. **Upgrade:** No schema migration or reset is needed; already-collapsed historical null run results cannot be reconstructed. `RunRepository.listByStatus` was removed; use `listRunReferences` for identity-only active-use checks. (#230)

- Script and custom subloop patches share validation of every mutated location, including a move's source, before applying any operation. Errors identify the offending `path` or `from`. Protected tests and copies into writable context are permitted; rejected patches leave the thread unchanged. (#227)
- Client and MCP waits interrupt pending requests and sleeps on caller cancellation or the total observation deadline, ignore late responses, and leave the run running. **Upgrade:** `WaitForRunResult` is now a discriminated union: a deadline returns `finished: false` with optional `run` when no snapshot arrived. Handle that case; client zero-budget waits make no request. MCP `timeoutSeconds` must be an integer from 1 to 600 (default 60); when no snapshot arrived, status, waiting details and cursor are omitted. Client wait options are unchanged. (#233)

- Every run keeps the definition it started with for its whole life, draft runs included, through waits, pauses, resume, replay forks and restarts (ADR-0041). A draft (test) run pins a snapshot of the draft taken at start, committed with the run, so editing or publishing the draft no longer changes a waiting or recovering draft run, and the inspector shows the snapshot it ran. The model and effort defaults a run inherits from Settings and `GG_DEFAULTS` are pinned at start too, and so is the catalog binding (provider, provider model, endpoint, primitives, secret name) of every classifier its decisions use: editing a classifier entry reaches new runs only, while removing or disabling it still fails a pinned run explicitly, with no substitution. Children inherit their parent's defaults and shared classifier bindings. Runs and their first event (`run.queued`) carry `versionId` and `pinned` (`source`, version, name, a readable `label` such as `Review draft v4`, the pinned defaults and classifier bindings); start responses and MCP `start_run`/compact runs include it. Snapshots are not listed in the version history, cannot be started directly (409 `VERSION_NOT_PUBLISHED`), and storage refuses changing them or deleting one a run still pins. **Upgrade:** migration 0014 runs at startup: it pins every existing run to the record it already references, freezes the draft as it is now for each run that referenced a draft (its earlier draft history is not recoverable), records the owner's current Settings defaults, no process defaults and the current classifier entries for existing runs, and updates saved webhook admission intents. History that is not valid JSON is left untouched for the unreadable-history diagnostics rather than stopping the upgrade. Before upgrading, settle active runs that rely on `GG_DEFAULTS` or on draft content edited since they started. Rebuild the backend, web and generated clients together: `RunRecord.pinned` and `run.queued.versionId`/`pinned` are required. (#247)

- Bind input and signals to the observed `waiting.waitId`; stale, unknown and consumed waits reject with 409 `WAIT_MISMATCH` without appending another answer. A retry can finish the status acknowledgement of an earlier durable answer. **Upgrade:** every run whose log contains a `run.waiting` event becomes unreadable history because `RunEventSchema` now requires `waitId`: this includes finished runs and every run that ever parked on a wait, heartbeat or subloop node. `GET /runs/diagnostics` lists these runs; they cannot be answered, resumed or inspected. Finish or cancel waiting and paused runs on the old build before upgrading, or accept them as lost. Delete their loops with `DELETE /loops/:id` once their runs are terminal (this removes all of that loop's history), or reset the store (WP-B3's `--reset` command when it lands; until then, by hand: the `runs`, `run_events` and `timers` rows). Input bodies are now `{ waitId, input }`, signal bodies are `{ waitId, payload? }`, and MCP/client callers supply the identity from the observed snapshot or `run.waiting` event. No conversion is offered. (#272)
- Arm durable timers only after parking; recover interrupted parks using their original deadlines, defer early deliveries, preserve paused deadlines and protect identical-deadline re-arms from old acknowledgements, fence delayed status acknowledgements to their wait, and queue a committed wake after a lost status response. Past deadlines wake once after restart or resume. (#226)
- Scope heartbeat signal observations and beat counts to a logical node visit: retain them across beats, retries and restart, reset after completion, and reject signals for an earlier observed park. (#257)

- Script stdout and stderr preserve UTF-8 across subprocess chunks with independent streaming decoders and raw-byte limits. Cap-split characters are omitted; incomplete end-of-stream sequences become U+FFFD, including after timeout or cancellation. Progress reports raw captured stdout bytes. **Upgrade:** `ScriptPort` implementations must return `stdoutBytes`, `stderrBytes`, `stdoutOverflow` and `stderrOverflow` for both default and explicit capture caps. (#232)
- HTTP probe bodies are bounded to 65,536 decompressed bytes before decoding or JSON parsing. Overflow fails explicitly with `HTTP_PROBE_BODY_OVERFLOW` in poll warnings and failed heartbeat runs; abort/timeout cancels the reader, exact-cap Unicode remains intact, and body-less/HEAD responses retain representation metadata. Encoded responses are bounded by their streamed decompressed bytes. The shared HTTP-body and items-script limit is exported as `PROBE_MAX_BODY_BYTES`. **Upgrade:** single-result HTTP polls and heartbeats formerly sliced the displayed body while parsing the full JSON; they now fail whenever the response exceeds 64 KiB. This can affect GitHub REST list pages containing 30–100 issues. Find affected polls in API log warnings named `poll trigger failed` with code `HTTP_PROBE_BODY_OVERFLOW`, and affected heartbeat runs by the same failure code. Narrow the response with query parameters (for example a smaller page size), or use a single-result script probe, which keeps its 10 MiB capture and full JSON parsing; items-mode script probes remain bounded to 64 KiB, with explicit overflow-flag and raw-byte-count checks. Their warning code `POLL_STDOUT_UNBOUNDED` is replaced by `POLL_STDOUT_OVERFLOW`. (#117)

- Replace invasive tests with supported component, transport, storage and disposable process boundaries, and real service-worker update evidence. **Upgrade:** internal test/tool consumers must stop using `hasPath`, `window.graphgoblinPwa`, `ICON_NAMES`, `EMPTY_HISTORY`, `describeRoute`, `routeBackwardEdges`, `labelOf`, and `historyClock`; these test-only/dead seams were removed. (#317)

- Add repeatable sustained-run measurement tooling for cyclic execution, growing context, replay, artifacts, readiness, populated stores, and Edge, with JSON summaries and CPU profiles (#190).

- Recover healthy current-format runs beside damaged history; log HISTORY_UNREADABLE and expose owner-scoped diagnostics for explicit manual repair or deletion without changing damaged data. MCP `list_runs` preserves the server cursor even on pages with no readable runs. **Upgrade:** Check `GET /runs/diagnostics` after upgrading and explicitly repair or delete damaged history. MCP callers must pass `cursor` and read `nextCursor` instead of timestamp continuation. (#318)
- Validate generated durable events before persistence, bound terminal failure diagnostics visibly, and fail rejected success events with nonresumable EVENT_INVALID so restart does not repeat uncertain work. **Upgrade:** Check `GET /runs/diagnostics` after upgrading; invalid events written before this fix now surface as `HISTORY_UNREADABLE`. (#223)

- Aligned installation, gates, CI, container, installers and API preflight on Node 22 LTS (22.x), with root `devEngines.runtime` enforcing the project runtime without enforcing every dependency engine range. **Upgrade:** every pnpm command (install, build, start) refuses Node 23; restart the running instance from a Node 22 shell. Settings → Preflight shows Node as failed under any other major. API consumers use `SUPPORTED_NODE_MAJOR` in place of `MIN_NODE_MAJOR`. (#263)

- Workspace test, coverage, typecheck and lint caches include dependency sources, declared guide/template inputs and shared root configs; repository-wide tooling tests are uncached. Unrelated-package cache reuse remains. (#127)

- Removed the unused, deprecated `@esbuild-kit/esm-loader` dependency from Drizzle Kit and its affected esbuild 0.18.20 subtree. The package was never loaded by Drizzle Kit; patched esbuild versions remain. Evidence is in `docs/qa/2026-10-18-wp-a1-runtime-gates.md`. (#114)

- Two-tab conflict checks explicitly activate each editor tab and wait for draft reconciliation before editing; reload, overwrite and stored-value assertions remain intact. Two browser expectations now match the accepted earlier-node-outputs behaviour (named copy status; disclosure in the Tab order). (#67, #341)
- The licence gate parses grouped SPDX expressions with AND/OR/WITH precedence, rejects malformed and guessed metadata with specific reasons, and reports package/version/expression provenance. WITH pairs require exact explicit approval. (#274)
- Guide 02/03 examples are checked against current contracts and executed through a disposable API with the fake harness. Replay now targets `summarise`, return guidance names `returns`/`destinations`, and a complete deterministic bounded-repeat example demonstrates exhaustion; paid provider execution is explicitly excluded. (#250)

- Template and expression fields in the node dialog have a collapsed **Earlier node outputs (N)** list: the nodes that can run before this one, each with its reference in the field's syntax, a **Copy** button and a note on what it outputs. It is interim help, not validation, and it is hidden where a field isn't evaluated against the run thread or no earlier node writes an output. (#341)

- Webhook trigger dialogs show the published receiver URL, masked by default, with Reveal/Hide, Copy receiver URL and Retry after a failed load. Signing instructions remain in the guide. (#166 F4)

- **Upgrade (#164 steps 26/28, ADR-0039):** the offline server-store cutover now keeps/converts ordinary published versions and drafts, secrets/key material, settings/API keys, webhook IDs/tokens and surviving schedules, and **deletes all run history, artifacts and configured template instances with their definitions**. Nothing is archived in SQLite. Stop the old instance, settle ordinary active runs/pending receipts or admission intents, run `inspect`, resolve every per-version/draft `v1`/`v2`/`v3` review item, then `apply --plan-hash ... --backup-dir ...` with the same resolutions. Apply verifies a complete external recovery backup and commits history deletion, SQL through 0013 and definition conversion atomically; artifact cleanup follows commit. All cron/poll configs and schedule rows are disabled for deliberate re-arming; webhooks remain armed but historical claims are gone. Start the rebuilt backend/web together and reload server drafts for fresh tokens. `inventory`, history manifests, `audit`, `upgradeRunHistoryV1`, `upgradeRunHistoryCurrent`, `upgradeDecisionFactV1` and `upgradedFailure` are removed. Follow [Offline upgrade](docs/guide/08-offline-upgrade.md) for exact commands and full-backup restoration.

- Device drafts open alongside the server request, with the latest per-loop memory copy available on warm navigation. Late server or storage answers preserve edits; autosave, leaving and reconnect saves wait for safe reconciliation. Newer server drafts retain device recovery copies and explicit overwrite choices. Durable-write status remains separate from memory caching; format-3 conversion and verified raw archives remain enforced. Completed saves from a previous editor reconcile without spurious conflicts; failed device reads keep mirrors memory-only until a retry preserves unread work while server saves continue, and current-format backups have their own label. Empty server definitions finish checking. Accepted saves advance differing device copies only when their definition and decision routes match this editor's latest mirror inside the transaction, with a defined, matching request base. Unread copies keep explicit recovery choices even when they share that base; conversion tokens remain protected, and missing tokens still use the timestamp comparison. (#171)

- **Upgrade:** old exports and device drafts now compose frozen 1?2?3 conversion with reviewed 3?4 conversion. Automatic exports import directly and report their rewrites in the API and web result; pending imports list review IDs, hashes and reasons for offline resolution. Resolution files use `v1`, `v2` and `v3` namespaces; domain callers must await the current upgrade entry points. Device originals are archived and verified before replacement; synced mirrors remain clean caches, while genuinely unsynced work stays unsynced and is set aside if the server is newer. Saving converted edits requires explicit conflict resolution with a format-conversion notice. Pending copies stay inert and exportable, IndexedDB upgrades preserve drafts, and old run-event caches are invalidated. Server-store cutover remains separate. (#164, step 27 part 1)

- Webhook and Event triggers no longer accept `filter`; payload policy belongs in ordinary downstream decisions, classifiers or scripts. Intake always admits eligible inputs, including inputs that quietly exit downstream. **Upgrade:** filters are removed from the current contract, clients and editor. Stored filters are converted to reviewed downstream graphs by the format-4 cutover: each version requires hash-bound approval of its generated check/restore/quiet-exit graph, a supplied valid replacement, or explicit removal with a reason. Review quiet runs, post-acknowledgement expression errors, earlier key consumption and extra visits. Context-dependent filters require replacements; historical `filtered` receipts remain visible. Poll `fireWhen` is unchanged. (#168, step 25 T6)

- Webhook explicit keys now follow one rule for None and both HMAC recipes: null, undefined or empty string returns 422 `KEY_INVALID`; strings remain literal (including whitespace), other values use JSON, and keys over 512 characters are refused without truncation. Claims are permanent in owner/loop/trigger-node scope across versions, consulting preserved receipt/inbound history, pending reservations and run-envelope keys across trigger kinds. No expression creates no automatic identity. Event and Poll rules are unchanged. Endpoint configuration mismatches remain readable in Events/trigger listings while intake refuses them; request-local lookup caches and issue-change-only sibling validation avoid redundant work. SQL 0013 canonicalizes copied signing headers and startup refuses invalid header tokens. Browser specs use exact labels, visible radio targets and focused keyboard interaction. **Upgrade:** correct webhook expressions returning empty/null/undefined or overlong values; timestamp recipes no longer truncate keys. Preserved historical claims can suppress a repeat after republishing or restart. (#168, step 24 T5 and T4 review fixes)

- General webhooks now use one strict nested `authentication`/`body`/`eventType` contract: None, body HMAC or timestamp/body HMAC; JSON, UTF-8 text or base64 bytes; constant/header/JSON-pointer event metadata. All recipes share atomic saved-input `202 {accepted:true}`, asynchronous admission and same-intent recovery. Allow admits identical unkeyed bodies independently; authored keys use one admission path and raw hashes are audit evidence only. Endpoint/Events summaries expose safe pinned configuration, the editor supports recipe/body/extraction controls with undo, and GitHub presets supply body HMAC, JSON and event/delivery headers. The V3-to-V4 converter maps both old recipes and adds one hash-bound JSON-decoding review per webhook. **Upgrade:** replace flat `signature` and `replayWindowSeconds` with nested authentication (`windowSeconds` only for timestamp-body); rebuild backend, web and generated clients together. Empty/whitespace JSON and invalid UTF-8 reject, literal null remains valid, and hook responses contain no event/run IDs. Format 4 requires SQL 0013; old stores/exports remain refused until the reviewed integrated cutover. T6 removes `filter`. (#168, step 23 T4)

- Trigger configs use one strict `type` discriminator across the editor, API, MCP and exports. Both webhook signing variants keep `type: 'webhook'`; their fields and validation are unchanged. **Upgrade:** current trigger configs and exports require `type` instead of `subtype`. Rebuild backend, web and generated clients together. Current stores and exports holding `subtype` are refused until the integrated format-4 cutover converts them. (#168, step 22 T3)

- GitHub webhook presets now preview and apply editable body-check decisions, output-restoring mutations and quiet Success exits in one undo step, preserving successor connections and explicitly reviewing replacement edits; poll presets are unchanged. (#168, step 21 T2)

- Trigger editing starts with Manual, Cron, Poll, Event or Webhook and type-specific fields. GitHub presets are optional, preview the full configuration replacement, and apply as one undoable edit that also restores unfinished input on undo. The palette keeps one Trigger node; stored `subtype` and current intake behavior are unchanged. (#168, step 20 T1)

- Internal: added pure format-3-to-4 definition conversion rules with strict expression routing, reviewed LLM instructions and exit graphs, producer-aware consumer proposals, and hash-bound owner resolutions. Review follow-up maps proven single-gate iteration reads to pass counts, accepts authored graphs for schema and non-repeating limit policies, and reports shared budgets, changed limit ordering and all ignored continuation fields. The offline tool/API and history remain unchanged; the integrated cutover composes this stage later. (#164, step 15 E2)

- Gate validation warns at Maximum passes when `maxPasses` exceeds `maxNodeVisits`, naming both limits and repeat-cycle nodes consistently across admission endpoints. Crash-boundary regression checks prove durable gate choices advance without recounting. Inspector fallback threads seed one-based gate counts from the pinned definition. **Upgrade (#164 E1 review):** `MAX_ITERATIONS` is removed from the current failure-code enum and generated client; use `MAX_NODE_VISITS`. Frozen historical schemas remain unchanged.

- Decision gates replace exit loop-back: mark one repeat route, set required maximum passes and optional maximum run time (seconds), and connect Limit reached to a terminal exit. Authoring previews removal of gate limits and connections as one undo step; inspectors show pass and limit evidence. **Upgrade (#164 E1):** current definitions and exports remain format 4 and require an atomic backend, web and client rebuild. Replace exit `criteria`, `default`, `loopBack` and `return.mapping/channels` with terminal `{outcome, returns, destinations}`; move evaluation into a decision and intentional repetition onto its `repeat` route with `maxPasses`/`maxRunTimeSeconds`. Reserve `limit-reached`. Replace loop `maxIterations` with safety cap `maxNodeVisits` and failure code `MAX_NODE_VISITS`. Use one-based `gates.<nodeId>.passes`; new gates emit `decision.made.gate` atomically with completion rather than `iteration.incremented`. `exit.evaluated` now records only node/outcome. Exhausted is a distinct terminal run status and retains the return value unchanged. Return work through `outputs.<workNodeId>.value` when a gate replaces `lastOutput`. Remove temporary exit predicate and boolean evaluator exports/operations. Historical iteration/decision evidence remains factual; frozen format-3 conversions are unchanged. Old stores/exports await the integrated cutover; no compatibility parser is supplied here.

- Decision change previews name fields and routes, omit inherited defaults, and retain unfinished route text across kind/answer conversions. Classifier inspection distinguishes loading configuration from unavailable history. Browser specs follow evaluator-specific routes and current integration contracts. (#164, step 13 D2 review)
- Decision authoring now previews kind/primitive changes, preserves representable route IDs and connections, refuses many-route Noul conversion, and leaves new source/criteria/provider settings incomplete for explicit authoring. Route reorder, connected removal and held input share undo; section JSON matches IDs. Inspectors show per-kind evidence and factual confidence/provenance without filling historical gaps. Blank LLM instructions and classifier questions now block admission with field-specific errors. (#164, step 13 D2)

- Retired configured template contracts and SQLite storage; catalogue and ordinary draft copies remain. **Upgrade:** remove imports of `TemplateBundle`, configured `TemplateKind`/role/repository/gate/label/branch/settings schemas and types (including all four per-kind settings and `TemplateSettingsSchemas`), `TemplateInstance`/`TemplateInstanceLoopSchema`, and prerequisite/instantiate DTO schemas and types. Infrastructure consumers must remove `SqliteTemplateInstances`, `TemplateTransaction` and their template helper types; generic `SqliteTransaction` remains exported from the database module. `container.templates` exposes only `catalog`. Cutover SQL `0012_retire_template_instances` drops six template expression indexes, `runs.template_subject` and `template_instances`. Format 4 requires 0012 already applied; startup refuses older stores. Fresh initialization applies it atomically. Coordinated offline cutover steps 26-28 delete configured template instances, their loops and all their runs before this SQL, without an archive. Until that real conversion exists, offline apply refuses every store that is not already complete format 4. This child alone does not support an installed upgrade. (#165, step 09)

- Decisions now use evaluator-specific `kind` branches: Expression has `jsonata` and 2-64 `{id,label}` routes; LLM has Liquid `instructions`, routes and resolved Codex model/effort with a strict structured route response; Classifier keeps Choice, Noul and Score with flattened model/question/context/threshold fields. LLM confidence is informational; reasoning excerpts are capped at 2,048 characters. Typed editor fields, stable same-branch route edits, admission, MCP descriptions, client and references follow the new shape. Exit predicates temporarily use separate `predicate`/`match` configuration. **Upgrade:** replace nested `evaluation` and non-classifier `answer` fields; remove inactive settings and imports of `DecisionStrategySchema`/`DecisionStrategy`, `EvaluationSchema`/`Evaluation`, `DecisionEvaluationSchema`/`DecisionEvaluation`, `DecisionAnswerSchema`/`DecisionAnswer`, `PrimitiveEvaluationConfigSchema`/`PrimitiveEvaluationConfig`, `EvaluationAnswerSpecSchema`/`EvaluationAnswerSpec`, `PrimitiveAnswerSpecSchema`/`PrimitiveAnswerSpec`, `PrimitiveAnswerSchema`/`PrimitiveAnswer`, `PrimitiveAnswerEmissionSchema`, `PrimitiveEvaluationSchema`/`PrimitiveEvaluation` and `NoulBaseSpecSchema`/`NoulBaseSpec`. Use evaluator-specific configs and classifier-only exports. Engine consumers replace `evaluatePrimitive`, `PrimitiveEvaluationRequest` and `PrimitiveEvaluationResult` with the classifier/route/boolean operations and requests; replace `LlmNoulResult` with `LlmBooleanResult`, and use `DeciderPort.route`/`evaluateBoolean`. Outputs now expose `portId`, `provenance` and `observation`; classifier answers move to `observation.answer`, and route IDs to `observation.routeId`. Definitions/exports are format 4. Old exports and format-3 stores are refused until the integrated cutover supplies conversion; frozen v1/v2-to-v3 stages remain format 3. Regenerate clients and rebuild backend/web together. (#164, step 12 D1)

- Templates ship only four independent starting graphs, their manifests and the catalogue index; configured graphs and their exclusive prompts/schemas are removed. Asset revisions are now `2.0.0`, independently of definition format. The gallery retains one **Use** action per template; implementation, review and QA guides describe ordinary nodes and their limits. **Upgrade:** manifests now strictly contain only `id`, `version`, `title`, `description`, `tags` and required `draftFile`. Remove `kind`, `roles`, `prerequisites`, `requiredSecrets`, `parentKey`, `loops` and `supportEntry`; `TemplateLoopManifest` and `TemplatePrerequisiteDeclaration` schemas/types are removed. Rebuild the API/web together and regenerate strict API clients. Templates cannot run directly; create a copy with `POST /templates/{id}/draft`, then configure, publish and run that ordinary loop. This asset change does not convert stored configured instances; step 09 and the coordinated cutover own their DTO/store/SQL removal. (#165, step 10)

- `examples/aidlc` is removed. (#165 step 11)

- Templates no longer install private runtime authority, credentials or finalization reporters. **Upgrade:** configured prerequisite, instantiate and instance endpoints and client helpers are removed; catalogue entries contain only `manifest`. Use `POST /templates/{id}/draft` for independent ordinary drafts. Loader, hooks and stored-data retirement continue in later #165 children. (#165, step 06 part 1)

- Templates now load and clone only validated manual starting graphs. Configured implementation, review and QA services, private support entries, credentials/reporters, allocation/remapping and engine/storage callbacks are removed. **Upgrade:** catalogue entries contain only `manifest`; configured prerequisite, instantiate and instance endpoints and client helpers are removed. Use `POST /templates/{id}/draft` for independent ordinary drafts. Installed templates require a valid `draftFile`; asset faults return `TEMPLATE_PACKAGE_INVALID`. Configured storage/contracts and JSON asset removal remain for steps 09-10 and the coordinated cutover. Step 10 removes the dangling `supportEntry` paths from the manifests and web fixture. (#165, step 06 complete; steps 07-08 folded in)

- Internal: centralized the current format (still 3), checked SQL-derived format-baseline readiness before startup writes and the full head after migrations, batched offline history inventory/apply with bounded fan-in canonical hashing, and restored the Drizzle snapshot baseline with a no-op generation gate. (#164, step 04)

- Ordinary run listing now pages through the run repository with owner-scoped tuple cursors and a 500-item maximum. **Upgrade:** remove the `repository`, `issue`, `pullRequest`, `head`, `mergeSha` and `templateInstanceId` run filters (strict queries now reject them), the `templateSubject` run field and the `templateInstanceId` loop-detail field; regenerate strict API clients. The editor no longer reads instance metadata or shows the binding-based QA notice. The notice goes with template retirement, which later #165 children complete. Configured-instance routes, bindings and runtime checks remain until later #165 children. (#165, step 05)

- **Behaviour change:** deleting a loop now deletes its run history, versions, drafts and triggers atomically; active runs must be cancelled first. (#118)

- Internal: frozen format-3 parsers from `12e5b87` for the format-4 upgrade; existing offline definition and history conversion validates against this capture. (#164, step 01)

- Incomplete numeric input now keeps the last valid value, reports **Enter a complete number**, and blocks Publish through the existing held-input mechanism. This also fixes the inherited main-branch bug where native incomplete input silently cleared an optional number. Section JSON validates the merged whole node config, including parent Claude rules, before any applied value or device/server draft changes. (#170, QA fixes)

- Inference and decision editors offer schema-validated section JSON with explicit Apply/Cancel, retained unfinished text, validation badges and issue focus. Declared variables suggest names and mutation paths; numeric constraints keep invalid entries out of saved values, and criteria/rubrics preserve multiline text. JSON mode refuses hidden unfinished field input; formatting-only JSON edits do not block Publish. Decision Answer JSON validates routes and rubric together and preserves connections only for surviving route IDs, with explicit confirmation before removing connections; the structured picker changes answer type. Capability slugs remain authored because format 3 has no resolved capability catalog. (#170, part B)

- Inference and provider decision editors have mounted Settings/Context tabs with problem counts and Context value counts, keyboard navigation and issue/undo focus across panels. Optional inference model/effort overrides and nested classifier thresholds use Advanced groups. Node dialogs widen to 78rem at 1024px and 96rem at 1280px, each capped at the viewport minus 2rem; the mobile bottom sheet stays. Saved format-3 configuration shapes are unchanged. (#170, part A)

- Claude preflight accepts newer capable CLI releases and checks login independently of version/capability failures. Wrong-harness saved models are labelled and kept until corrected; switching to Claude resets its policy to read-only/never. Missing Jev guidance reports an unavailable classifier. (#158)
  - Claude CLI 2.1.287 turns accept validated UI metadata and the bundled plugin-authoring plugin/skill. Protocol and policy refusals name the record or unexpected component, preserve the CLI version, and give recovery guidance without exposing content. Built-in plugin origins are verified; names containing path separators or account syntax are redacted from diagnostics. (#158)
- Removed billing fields and policy restrictions throughout contracts, API and UI. Opus and Fable use the same technical checks and owner switches. **Upgrade:** rebuild API and web together and update consumers of the removed preflight/model/policy fields. Remove uses of the exported `claudeModelBlocked` helper and `CLAUDE_BILLING_UNVERIFIED_MESSAGE` constant. Migration `0011_enable_claude_fable` enables existing Fable catalog rows once; later owner disablement is preserved. Historical transcripts are unchanged. (#159)

### Added

- The local GraphGoblin plugin for Claude Code adds `/graphgoblin:design-loop`, `/graphgoblin:run-loop` and `/graphgoblin:inspect-run`. It connects to the existing gateway through its client-owned stdio MCP process. Draft authoring uses the opt-in `--draft-tools` capability and the existing gateway scopes. (#455)

- GitHub issue implementation template with configurable repository, labels, native gate and role selection. It polls eligible issues, reserves each attempt, runs fresh workers sequentially, verifies gates on an unchanged commit, and opens a closing PR without merging it. Attempt-aware deduplication permits only authenticated QA rework; relabeling does not reset consumed attempts. (#30)

- **Use template** immediately creates and opens an editable starting-point draft, with useful instructions and limits and no mandatory setup form. Starter, implementation, review and QA drafts use run input and existing context; repository details and model choices can be customized later. Each card has one green **Use &lt;template name&gt;** action; gallery settings, automation setup and readiness checks are removed. Configured-instance backend retirement is tracked separately in #165. (#28, #160)

- Decisions offer Noul true/false answers and fractional Score rubrics alongside Choice. Primitive-aware classifier selection, separate Noul truth/confidence thresholds and stable Score bands make routing explicit. Existing Choice and context behavior remain unchanged. (#97)

- Claude Code inference harness for the owner's native Windows CLI 2.1.285 or newer with required capabilities. It uses Claude.ai account authentication, adds no Anthropic SDK dependency, and admits exact models `claude-opus-5-5` and `claude-fable-5-1`. Supported policies are `read-only`/`never` and explicitly selected `danger-full-access`/`never`. Requested effort is recorded; effective effort is not reported. (#26)
- Generic body-signed webhooks accept GitHub payloads with durable content replay protection and recoverable atomic run admission. Optional poll items mode drains a bounded queue with per-item dedupe. GitHub presets remain editable generic trigger configurations. (#29)

- Decision nodes choose one explicit Expression, Classifier or LLM evaluator, with Choice options whose stable IDs keep connections attached when display labels change. Inspectors record the selected kind, answer and resolved provider/model. There is no implicit fallback to another evaluator. (#98)

- Runs explain why an exit completed, looped back, or reached a limit. Select `exit.evaluated` in the inspector to read each criterion's result and confidence, the model or classifier used, and the Codex judge's short reasoning. Converted historical decisions preserve recorded reasons why earlier strategies were skipped; new explicit-kind decisions have no fallback chain.

- A **Go to Loops** link on the 404 page, with a "Page not found" heading and explanation (#41).
- Settings → **Appearance → Font** lets you choose a typeface for this browser and preview each option: Geist is the default, with Space Grotesk, Chakra Petch, Atkinson Hyperlegible Next, OpenDyslexic, and Inter as alternatives. Your choice applies immediately, appears without a flash on the next visit, and works across tabs and offline; code remains in Geist Mono. Text size and spacing are unchanged. (#40)
- Validation badges on nodes and beside Publish open popovers with issues and links to the fields that need attention. Checks rerun for saved drafts and after model catalog changes, so node badges reflect when a selected model becomes unavailable or disabled. (#15)
- Editor notices can be dismissed individually (#45).
- Settings includes a **Classifier models** section for built-in Jev and registered HTTP classifiers. Each entry shows its provider, model, supported capabilities, whether it needs a key, and whether it is enabled; Jev can be enabled or disabled, and custom classifiers can be added, edited, or removed. When setting up a bearer key, choose one of your saved secrets. Changing or removing a secret refreshes classifier status. The Decision node's **Jev → Model** picker offers built-in Jev and enabled classifiers that support Choice, and keeps disabled, deleted, or unsupported selections visible with a reason. Catalog and secret changes refresh classifier warnings and validation badges without a draft edit. Classifier decisions stay within their configured routes, provider answers and error details stay private, the later #98 cutover makes unavailable, invalid and low-confidence responses typed failures without a fallback evaluator. Both themes and keyboard controls are supported; see the Settings guide, Configure classifier models. (#43)
- Catalog Model and Effort pickers for inference nodes, loop defaults, and Decision Codex settings. Missing or disabled models and unsupported efforts stay selected and flagged; when the catalog is unavailable, current choices stay read-only until it recovers. Each picker links to the model catalog in Settings. The Codex catalog includes max effort to match the editor, and catalog refreshes preserve saved edits and enabled choices. (#16, #22)
- Node editor: cron triggers get a schedule builder with six presets, a searchable time zone picker with **Use my time zone**, a plain-language summary, and the next five runs shown in both the trigger's zone and yours. The raw expression stays under **Advanced**, and custom expressions are kept unchanged. Validation badges focus the expression or time zone and open **Advanced** for raw expressions; preview errors identify the field. Incomplete edits keep the last valid time and days for the next preset, and the summary asks you to choose a time or at least one day. (#20)
- Node editor: the inference, decision, script, and subloop dialogs show their basic options first and keep the rest under a collapsed **Advanced** group, in headed sections; while collapsed it says how many of its options are set and how many have problems, and following an issue to an option inside opens it. Trigger, wait, heartbeat, and exit keep every option in sight. A mutate node's operations collapse to one line each (their kind and path). Every node option includes a help description shown in its form and the generated node reference, which marks advanced options. (#14)
- Editable edge routes in the loop editor: select a connection and drag a handle on one of its horizontal or vertical segments, including the loop-back's return lane; arrow keys move a focused handle by one grid step (Shift: five). The route stays square and attached to its ports, and is saved with the loop through autosave, reload, export, import, and publishing. Runs ignore manual routes. **Reset route** restores automatic routing, and moving a card onto a manual route resets it as part of that move's undo step when its automatic replacement is clear; otherwise the route stays dotted with **Crosses a card**, during the drag and after release. Older loops keep their automatic routes. (#44)
- Padded, rounded orthogonal routing for backward editor edges, with adaptive clearance for close cards, inner-first return lanes, distinct vertical trunks, obstacle avoidance, accessible labels and focus, and the existing animated loop-back dash. Connections prefer free lanes, keep labels apart, and return to the same routes when cards move away and back; forward-pointing loop-backs keep valid detours, including during dragging (#18).
- Undo and redo in the loop editor: every draft change is one step, including each form choice; typing in one field and one drag are each a step. Use the named toolbar buttons or Ctrl+Z and Ctrl+Shift+Z or Ctrl+Y (Cmd+Z and Cmd+Shift+Z on a Mac) outside text fields. Undo is saved like any edit, and the editor keeps the last 100 steps until it reloads. Undo and redo leave the node editor's Advanced group and opened list items open. (#17)

### Changed

- Decision and exit answer-type cards keep compact labels, with explanations available through hover, keyboard focus and tap help; screen readers retain each option's description. (#161)
- Inference progress shows a bounded command preview, exit code, and status while the node is running; failed tool calls and other harness-reported item failures are also visible without provider diagnostics. Codex capability slugs are recorded but not yet resolved; Codex-only raw harness config overrides remain available. Claude rejects nonempty custom capabilities and raw overrides under its launch policy.
- Every screen works from 360 px to wide desktop without sideways scrolling or clipped controls, including at 200% zoom. Loops, Runs, and Events show stacked rows below 1024 px (Settings' tables below 768 px), with values under their column names. Forms become one column below 640 px and the header links fold into Menu. In the editor, the toolbar wraps instead of hiding Publish, while loop settings and the palette float over the canvas on smaller screens. Touch controls are at least 44 px in both dimensions. Canvas ports counter-scale their absolute hit boxes with fixed 44 px rows on coarse pointers; row-pitch and neighbouring-card caps make targets smaller when zoomed out, while card layout stays fixed; zoom in to connect, because the node dialog no longer has a connection form (#207). Loop update times stay under loop names, and run patch diffs stack on narrow screens. (#41)
- The light theme keeps the page white and gives cards, panels, the editor toolbar, and dialogs warm brown fills, borders, and control edges. Titles and column headings use dark brown; the dark theme is unchanged. See Settings → Appearance. (#11)
- Forms share switches, segmented controls, file pickers, fieldsets, required-field markers, help text, and per-field errors. Structured rows keep parse errors with their rows, reject duplicate keys, and preserve focus and announcements when rows change. (#8, #53)
- The node palette can be collapsed. Loop settings stay in the panel titled **Loop settings**, and the toolbar's Loop settings button has been removed (#59).
- Settings marks the API key currently used by this browser as **This browser** and warns before revoking it. If a stored key matches no current entry, confirmation explains the possible sign-out and **Forget key** recovery. Changing keys refreshes the marker, and late sign-in errors from an earlier key no longer reopen the key panel. (#54)
- Model catalog entries show whether a model is managed by a harness or added by the owner. Harness models, including older entries, can only be enabled or disabled; existing LiteLLM entries remain editable or removable, while adding new ones waits for provider support. Startup refreshes seeded harness names, effort options, and defaults while preserving enabled choices and hand-added details. Validation and publishing warn when models are missing or disabled and identify the affected fields. (#23)
- Settings' Model catalog uses Enabled switches to turn entries on or off. If a refresh removes a row while its switch is saving, focus returns to the section heading, and the notice that the model is no longer available clears on the next toggle. (#24)

### Upgrade notes

- The Codex plugin builder replaces only an empty or previously generated output with no detectable foreign filesystem data. It checks Windows named streams and user-visible macOS and Linux extended attributes, including resource forks. Replacing a tree requires Windows PowerShell with `Add-Type`, `/usr/bin/xattr` on macOS, or `/usr/bin/python3` 3.8 or later on Linux. If `dist/marketplace` predates the ownership inventory, contains local edits or metadata, or cannot be inspected, use an unused `--out` or move the directory aside after reviewing it. Reinstall the rebuilt marketplace to refresh the cached plugin. (#344)

- Fresh SQLite initialisation commits its schema, migration ledger and complete format marker together, allowing interrupted first startup to retry safely while unknown or damaged stores still require explicit recovery. SQLite helper consumers must replace `stampFreshDatabase` with `initializeFreshDatabase`, which owns this transaction; when it returns `current`, apply ordinary migrations. Concurrent initialisation still applies pending migrations, and rollback failures preserve the original error. (#152)

- Template drafts add `POST /templates/{id}/draft`. Installed templates may advertise a separate authored starting-point asset; rebuild strict API clients and the packaged catalog. Existing bound automation instances and stored loops are unchanged; no data migration is needed for this addition.

- #28 adds optional API-owned `templateSubject` metadata to run snapshots/list items and required nullable `nextCursor` to the run-list response. The default list page grows from 50 to 100 items; pass an explicit `limit` when relying on a page size. Regenerate strict API clients. Existing engine `RunRecord` and context/session behavior stay unchanged. The registered catalog includes starter, implementation, review and QA templates. The gallery creates only independent starting-point drafts; configured-instance endpoints remain temporarily until backend retirement in #165.

- **#99 advances current definitions and exports to format 3.** Exit predicates now declare `answer`, `evaluation` and `match`, using the shared Noul/Choice/Score evaluator with existing context unchanged. Every legacy provider predicate needs explicit true/false criteria in the conversion manifest; coercing expressions need a reviewed boolean rewrite. The offline tool composes frozen format 1-to-2 conversion with 2-to-3, preserving raw history and refusing unresolved or nonterminal stores. Rebuild clients and review replay-only dispositions for affected failed runs. Back up the complete stopped data directory and rehearse conversion/restoration first. Restoring the old backup discards post-upgrade edits and runs.

- #97 extends the existing format-2 decision contract with Noul and Score; existing Choice definitions and evidence need no rewrite. Custom engine clients must pass the requested primitive to `ClassifierRegistryPort.resolve(ownerId, modelId, primitive)` and implement `classifyNoul`/`score` on classifier ports. The HTTP adapter export is now `HttpClassifier` (replacing `HttpChoiceClassifier`). Regenerate API clients for the new answer variants. Context and session behavior are unchanged.

- The trigger cutover extends the same stopped-instance format-2 converter. An earlier format-2 development database may still need endpoint/receipt structures; startup refuses it until inventory, resolution and verified-backup apply complete. Pending admissions and nonterminal runs must be resolved first. Proven default timestamp-signature keys become hashes; authored keys remain unchanged, and ambiguous provenance blocks the conversion. (#29)

The current format-3 workflow supersedes the older pre-release upgrade notes below. Follow [Offline upgrade](docs/guide/08-offline-upgrade.md); do not apply an old field-deletion or draft-discard instruction instead of that workflow.

- **#98 is an offline format cutover.** Loop definitions and exports use version 2. Stop the old service, back up the complete data directory, inventory it with the offline upgrade tool, review its resolution manifest, and convert before starting this build. Existing unconverted stores are refused before migrations, recovery or triggers. All nonterminal runs must be drained or explicitly cancelled with the old build. Mixed strategy chains, uncertain expression coercion, changed output references and affected failed-run resumability require explicit manifest decisions. Never upgrade the live instance merely by starting this build.
- Inference nodes may now select Claude Code on supported native Windows hosts. Install and authenticate the exact owner-managed CLI separately; existing Codex nodes and defaults are unchanged. Claude API-provider support is not included and remains tracked by #100.
- Decisions now use `answer.options[{id,label,criteria}]` and an `evaluation` kind. Output is `{answer:{type:'choice',optionId,confidence,probabilities},portId,provenance:{kind,provider,classifierId,model,effort}}`. Update clients and authored expressions/templates; the tool refuses ambiguous rewrites. Historical unknowns remain null, known skip evidence is retained, and original converted records are archived in the upgrade audit. Old exports require the offline tool named by `LOOP_FORMAT_UPGRADE_REQUIRED`.
- Loop and owner defaults use `defaults.byHarness`; owner Settings stores one `defaults` value. Process defaults use `GG_DEFAULTS` with the same JSON shape. Old `GG_DEFAULT_MODEL` and `GG_DEFAULT_EFFORT` variables are rejected. Catalog membership and effective effort are enforced, and unavailable selections block publication. This supersedes older advisory-only defaults/catalog notes below.
- Device drafts use the same pure converter; ambiguous raw drafts remain available through the existing set-aside/export flow. Reload clients after the server upgrade so their cached event schema matches. No per-node session policy or new question/context contract is introduced; #33 and #38 are both deferred.

- Codex model names in node configuration and loop, owner, and process defaults are limited to 256 characters, matching recorded exit evidence. Shorten longer names in saved configuration before using it with this version.
- Stored events are now validated on read. A non-conforming row rejects the entire event page; JSON and SSE replay return `STORED_EVENT_INVALID`, naming the run, sequence, and type. No event is silently repaired or skipped. Migration `0007` supplies historical decisions with `skipped: []`; these empty lists carry no evidence about earlier skips.

- `decision.made` now requires `skipped`; rebuild generated-client consumers with the server. Migration `0007` adds `skipped: []` to stored decisions that lack the field. The inspector starts a fresh session event cache and replays from the server. Earlier skip reasons and exit evaluations cannot be reconstructed. New `exit.evaluated` events include zero-based criterion indices; the inspector displays them starting at 1. No old event-shape parsing path is retained.

- Migration `0006` adds `classifier_models`; startup seeds managed Jev metadata before recovery while preserving enabled. The new table does not rewrite loop definitions, versions, runs, events, secrets, or LLM catalog data; earlier migrations still apply their intended changes. Omitted `jev.model` defaults to catalog `jev`. Rebuild generated-client consumers together; older strict readers may reject exports containing explicit classifier selection.

- Harness is chosen on inference nodes only. Loop `settings.defaults` now contains model and effort; `settings.defaults.harness` is gone. (#19)
- On the first startup after upgrade, migration `0005` removes that field from stored loop versions. Node harnesses, version ids and numbers, published timestamps, and run pins are preserved.
- Exports and API clients that still send the field are rejected with its field path. Remove it before import or create/save/validate. For a bare definition or export envelope:

  ```sh
  jq 'del(.settings.defaults.harness, .loop.settings.defaults.harness)' old-loop.json > loop.json
  ```

- Device drafts saved before this change are discarded by a one-off IndexedDB store upgrade, including set-aside copies. The server copy remains available. New in-progress drafts persist across reloads, including drafts with schema errors. If another GraphGoblin tab blocks the upgrade, the editor marks unsaved changes **Kept in this window only** until device storage is available again, then saves them; a server save shows **All changes saved**. (#19)
- Close other GraphGoblin tabs and windows after updating so the device-draft store can upgrade.
- Before upgrading, follow [Back up and restore](docs/guide/06-settings-and-secrets.md#back-up-and-restore). To roll back, stop the API and restore the pre-upgrade data-directory backup before running the previous release; there is no partial rollback.

### Fixed

- The offline upgrade now converts historical decisions without recorded skip lists and statusless Codex command progress. Missing facts stay unrecorded; historical error progress and tool-call diagnostics are redacted to current safe summaries. Original events remain in the audit archive. Runtime event validation remains strict. (#174)

- Decision routes are connectable immediately after editing, without reloading the loop. Connections stay with their own rows while labels are incomplete, whichever row you finish first. Renaming a route keeps its connection and line layout; removing a route removes its connection even while its label is invalid. Undo and Redo restore both together.
- Exit explanations respect the recorded completion reason, outcome, and limit even when no criterion index was recorded. A failure match stays a failure, and a configured duration limit stays a duration limit.

- The app probes API reachability and restores queries, event streams, and autosave when the API returns (#55).
- The app checks for service worker updates when it regains focus (#56).

## 1.0.0 - 2026-10-03

The first release: design, run, and observe agent loops on your own machine, with Codex as the harness.

### Loops and nodes

- Loop definitions as versioned graphs: drafts are edited, publishing freezes a version, and runs pin the version they started on.
- Nine node kinds: trigger, decision, inference, script, mutate, subloop, wait, heartbeat, and exit. Config schemas, the node reference (`docs/reference/nodes.md`), and editor forms are generated from one set of Zod schemas.
- Exit nodes with ordered criteria (max iterations, max duration, last output matching a JSON Schema, expression or decider predicates), an optional loop-back, a return mapping, and return channels (`caller`, `event`, `log`, `file`, `webhook`).
- Liquid templates and JSONata expressions, checked for syntax on validate, draft save, and publish.
- Validation that agrees across create, import, validate, draft save, and publish, including cron syntax and subloop references.
- `maxIterations` bounds exit loop-backs (the run ends `exhausted`) and fresh visits per node: a cycle outside an exit loop-back fails with `MAX_ITERATIONS`, naming the node.
- Export and import of loop definitions as JSON.

### Engine

- An owned executor with parallel runs (`GG_MAX_CONCURRENT_RUNS`), parking for waits, timers, heartbeats, and child runs, pause, resume, cancel, and crash recovery from the persisted event log.
- A context thread of messages, variables, artifacts, per-node outputs, and counters, changed only through recorded JSON patches; any event's thread can be reconstructed from the log, including a child run's seeded thread.
- Subloops as child runs with inherit, project, and fresh input modes, three output modes, and a depth limit.
- Typed failure reasons with a resume path, and no error ports (ADR-0006).
- Replay from a node: fork a new run at a node the source reached, with the thread from just before it.
- Model and effort resolve from the node, the loop defaults, the owner defaults in Settings, then the process defaults.

### Harnesses and deciders

- Codex through `@openai/codex-sdk` 0.160.0 using the machine's `codex login`: session policies, sandbox and approval settings, structured output with a repair policy, transcripts as artifacts, and cancellation.
- Claude through the owner-installed native Windows Claude Code CLI 2.1.285 or newer with required capabilities and Claude.ai account auth. This is inference-only; effective effort is not reported.
- Decisions by explicit JSONata expression, Jev classifier, or Codex LLM evaluator; a failed evaluator never falls back to another kind.
- Scripts run as the API's user without a shell wrapper, with exit-code routes, patch output, and Windows process-tree kill.
- The Jev API key can be seeded from the environment: when no `jev-api-key` secret exists, the API stores `GG_JEV_API_KEY` (or `JEV_API_KEY`) in the encrypted secret store at first start; a stored secret always wins and the value is never logged.

### Triggers

- Manual, cron (time zones and the `skip`, `run-once`, and `run-each` missed-fire policies), signed webhooks (HMAC-SHA256, timestamp window, dedupe, size and rate limits), the inbound event bus with a self-trigger guard, and poll triggers.

### API

- REST for commands and an SSE event stream with cursor resume (ADR-0004), RFC 9457 problem details with stable codes, and an OpenAPI 3.1 document with interactive docs at `/docs`. The API reference (`docs/reference/api.md`) is generated from it.
- Local trusted mode by default; `GG_REQUIRE_API_KEY=true` requires hashed, scoped API keys on every non-public route.
- `graphgoblin-api --create-api-key <name> [--scopes a,b]` creates a key and prints it once without starting the server, for the first key in required-key mode.
- Draft conflict detection: `GET /loops/{id}` and `PUT /loops/{id}/draft` return a `draftToken` (body and `ETag`); a save with a stale `If-Match` answers 409 `DRAFT_CONFLICT`.
- Encrypted secrets (AES-256-GCM with a master key from `GG_MASTER_KEY` or `<data-dir>/master.key`), referenced by name and never returned.
- First-run preflight over `GET /system/preflight` and `--preflight`.
- `@graphgoblin/api-client`: a typed client generated from the OpenAPI document, resource wrappers, `subscribeRunEvents`, and `waitForRun`.

### Web app

- A React PWA served by the API under `/app/`: loops, editor, runs, run inspector, events, and settings.
- Editor: canvas with palette and keyboard-accessible Connect form, schema-generated property panels, live validation with the API's own checks, debounced autosave mirrored to IndexedDB, a reload-or-overwrite choice when another tab or device saved the draft, and publish.
- Run inspector over SSE: timeline, thread at any event, patch diffs, input and signal forms, pause, resume, and cancel; runs with thousands of events open in about half a second.
- Settings for the model catalog, owner defaults, secrets, API keys (the app asks for a key when one is required), and the harness preflight.
- Offline shell and a confirm-to-update prompt for new versions.

### MCP and Codex plugin

- `apps/mcp`: fourteen tools (list, describe, start, wait, inspect, control, input, signals, events, and `replay_run`) and run resources over stdio and Streamable HTTP.
- `apps/plugin-codex`: a Codex plugin marketplace with the MCP server and the `run-loop`, `design-loop`, and `inspect-run` skills.

### Install and distribution

- `scripts/install.ps1` and `scripts/install.sh`: check prerequisites, install, build, create the data directory, and run the preflight.
- `pnpm start` at the repository root; the API serves the checkout's web build by default.
- A container image (`Dockerfile`) and `docker-compose.yml`: the API, the web app, and the Codex CLI as a non-root user with a `/data` volume and a health check.
- The data directory defaults to `~/.graphgoblin`. Development builds before 1.0 defaulted to `./data` under the working directory; set `GG_DATA_DIR` to keep using such a directory.

### Known limitations

See "Residual risks and post-1.0 backlog" in [docs/12-implementation-plan.md](docs/12-implementation-plan.md) and the "After 1.0" notes in the guide.
