# Diagrams

Six one-page draw.io diagrams of GraphGoblin ([#624](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/624)). Each file is a `.drawio.svg`: GitHub renders it as an image, and draw.io opens the same file for editing because the SVG embeds the diagram. The SVG is the only source; there is no separate `.drawio` file. The diagrams are drawn by hand, not generated from code.

<!-- diagram-index:start -->

| #   | Diagram                                                    | What it shows                                                                                                                             |
| --- | ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | [System context](01-system-context.drawio.svg)             | GraphGoblin on one machine, the people and agents that use it, and every external system it talks to                                      |
| 2   | [Layers](02-layers.drawio.svg)                             | Packages and apps, the layer rules between them, and how the layers communicate                                                           |
| 3   | [Run execution](03-run-execution.drawio.svg)               | How a run is admitted, executed node by node, persisted, observed and recovered                                                           |
| 4   | [Harness integrations](04-harness-integrations.drawio.svg) | How Codex, Claude Code and Ollama are reached for inference, and how the plugins expose GraphGoblin to them                               |
| 5   | [Install and launch](05-install-and-launch.drawio.svg)     | Installation and launch on Windows, macOS, Linux and Docker, where the data lives, and what stops two gateways sharing one data directory |
| 6   | [AIDLC delivery](06-aidlc-delivery.drawio.svg)             | How work moves from an issue through gates, implementation, cross-family review, QA and merge in this repository                          |

<!-- diagram-index:end -->

## Edit a diagram

1. Open the `.drawio.svg` in draw.io desktop or the draw.io VS Code extension, edit it, and save it in place. Keep the `.drawio.svg` extension so draw.io keeps embedding the diagram.
2. To export from the command line instead, run draw.io desktop's exporter with the embedded diagram, uncompressed XML, the light theme, no embedded fonts and a 24 px border. The input can be draw.io XML or a copy of the existing `.drawio.svg`, because the exporter reads the embedded diagram:

   ```
   draw.io -x -f svg -e -u --theme light --embed-svg-fonts false -b 24 -o docs/diagrams/<name>.drawio.svg <source>
   ```

   Without `--embed-svg-fonts false`, draw.io 32 adds a PNG copy of every text label as a fallback, and a file grows from about 100 KB to about 2 MB. If saving from the editor grows a file like that, re-export it with this command.

3. Check the result at the size GitHub shows it, then update the "As of" line in the diagram's subtitle.

## Shared conventions

All six diagrams use the same visual language, so a colour or line style means the same thing everywhere.

| Element              | Fill      | Stroke    | Meaning                                                                            |
| -------------------- | --------- | --------- | ---------------------------------------------------------------------------------- |
| Rounded box          | `#DAE8FC` | `#6C8EBF` | GraphGoblin app or composition root (`apps/*`)                                     |
| Rounded box          | `#D5E8D4` | `#82B366` | GraphGoblin core package (`contracts`, `domain`, `engine`)                         |
| Rounded box          | `#FFF2CC` | `#D6B656` | Infrastructure, adapters and clients (`infrastructure`, `adapter-*`, `api-client`) |
| Rounded box          | `#E1D5E7` | `#9673A6` | External system or tool GraphGoblin does not own                                   |
| Cylinder             | `#FFE6CC` | `#D79B00` | Durable storage                                                                    |
| Rounded box          | `#F5F5F5` | `#666666` | Person, role or decision maker                                                     |
| Rounded box          | `#F8CECC` | `#B85450` | Failure, refusal or recovery path                                                  |
| Dashed container     | none      | `#999999` | Boundary: machine, process, package group or phase                                 |
| Solid arrow          |           | `#555555` | Call, request or control flow                                                      |
| Dashed arrow         |           | `#555555` | Event, stream, notification or other asynchronous flow                             |
| Red dashed arrow     |           | `#B85450` | Failure or recovery flow                                                           |
| Numbered dark circle | `#333333` |           | Step order in a flow                                                               |

<!-- diagram-conventions:end -->

## 1. System context

<!-- diagram-01:start -->

![System context: agents, the owner, paired devices and inbound callers on the left reach the GraphGoblin gateway on this machine; the gateway spawns the Codex and Claude Code CLIs, scripts, whisper-cli and macOS say, calls Ollama, classifier services and your HTTP endpoints, writes to your folders, and keeps its default owned data in the data directory](01-system-context.drawio.svg)

Read it from left to right. Everything that calls GraphGoblin is on the left, the GraphGoblin processes on this machine are inside the dashed boundary, and everything the gateway calls is on the right, with the transport on each arrow. Agents are the main users and reach GraphGoblin through the MCP server; the owner watches and makes small changes in the web app. The Codex and Claude Code CLIs sign in and talk to OpenAI and Anthropic themselves; GraphGoblin only starts them. The data directory holds the default owned data; fixed working directories, absolute file returns and a database chosen with `GG_DB_URL` can live elsewhere.

**Sources**

- [02 Architecture](../02-architecture.md), [06 Harness integration](../06-harness-integration.md), [07 API, streaming and MCP](../07-api-and-streaming.md), [08 Triggers and integrations](../08-triggers-and-integrations.md), [11 Security and distribution](../11-security-and-distribution.md)
- `apps/api/src/container.ts`, `apps/api/src/config.ts`, `apps/api/src/plugins/auth.ts`, `apps/api/src/routes/`
- `packages/adapter-codex/src/`, `packages/adapter-jev/src/`, `packages/infrastructure/src/{claude,ollama,http,process,fs,sqlite}/`
- `apps/mcp/src/`, `apps/plugin-codex/`, `apps/plugin-claude/`, `apps/windows-launcher/`, `apps/macos-launcher/`

**Update it when** the gateway gains or loses an outside system, a caller, a transport or a default address, or the data directory layout or secret storage changes.

<!-- diagram-01:end -->

## 2. Layers and how they communicate

<!-- diagram-02:start -->

![Layers: the app layer (plugins, apps/mcp, apps/web, apps/api) above the api-client, infrastructure and adapter layers, then the engine with its ports, then domain and contracts; run-time arrows between the apps carry REST and SSE, and the Goblin local audio detail shows AudioWorklet PCM, local Vosk/VAD and request-only recorder handoff](02-layers.drawio.svg)

Each dashed band is a layer from `tooling/layers.json`, with the imports it allows. Unlabelled arrows point down from a package to a package it declares as a production dependency; labelled arrows between the apps are run-time requests, and the dashed arrow is the SSE event stream. The infrastructure and adapter boxes list the engine ports each one implements; the engine reaches storage, harnesses and the operating system only through those ports. On Windows, the optional watcher task is a separate process beside the launchers: it reads `/healthz` and `/system/health`, drains an idle gateway through `/system/shutdown` for a requested stop or a stale web build, and starts the gateway again through the launcher ([ADR-0097](../decisions/ADR-0097-gateway-supervision.md)).

Goblin's lower detail stays within `apps/web` on the paired client: an ongoing AudioWorklet
supplies bounded PCM, the local engine uses a Vosk model worker and WebRTC VAD, and the capture
core imports only verified request PCM into the existing recorder/upload/admission path. The
bidirectional dashed edge carries local PCM and numeric word-end proof; transient recognition
text never enters the core or gateway. Versioned model/worker/WASM files come from the same
origin, with extracted static model files additionally cached in IndexedDB. This introduces no
new workspace package or gateway endpoint. Actual Raspberry Pi microphone, background and
performance qualification remain separate ([ADR-0098](../decisions/ADR-0098-local-goblin-hands-free.md)).

**Sources**

- [02 Architecture](../02-architecture.md) (layering, package layout, ports)
- `tooling/layers.json`, `tooling/scripts/layers.mjs`, `.dependency-cruiser.cjs`, every `package.json` under `apps/` and `packages/`
- `packages/engine/src/ports.ts`, `packages/engine/src/admission.ts`, `apps/api/src/container.ts`
- `apps/windows-launcher/Supervisor.cs` (the Windows watcher) and `apps/api/src/routes/system.ts`
- `apps/web/src/chat/hands-free/`, `apps/web/src/chat/recorder.ts`, `apps/web/src/chat/ChatSurface.tsx` and `apps/web/src/goblin/useHandsFree.ts`

**Update it when** a package or app is added or removed, a layer rule or declared dependency changes, a port is added, removed or moved to another implementation, or the apps start talking to each other differently, including client worker/audio boundaries.

<!-- diagram-02:end -->

## 3. How a run executes

<!-- diagram-03:start -->

![Run execution: a trigger fires, the run is admitted with its version pinned, queued and executed node by node; handlers return done, decision, park or exit; an invalid bound Chat reply fails before completion or returns; finalization can end after execution; events go to the event log that observers read over SSE; a red strip lists cancellation, timeouts, shutdown, crash recovery, missing sessions and explicit failures](03-run-execution.drawio.svg)

Follow the numbered steps. A trigger fires (1), the run is admitted with its definition version pinned (2) and queued (3), and the executor runs one node at a time (4, 5). A handler that returns done or decision is recorded and routed to the next node (6); a wait, heartbeat or subloop can park until its timer, input, signal or child arrives (7). A parked handler executes again when woken; it can complete or park again, such as for another heartbeat. An exit finishes execution (8); finalization (9) starts or continues return delivery, notifies a waiting parent, and marks the run finalized only once all delivery and cleanup have settled, so it can end well after execution. Every step lands in the event log, which observers follow over SSE; the red strip lists how runs fail and recover.

**Sources**

- [05 Execution engine](../05-execution-engine.md), [08 Triggers and integrations](../08-triggers-and-integrations.md)
- `packages/engine/src/run-manager.ts`, `packages/engine/src/handler.ts`, `packages/engine/src/handlers/`, `packages/engine/src/run-deadline.ts`, `packages/engine/src/run-recovery.ts`
- `packages/infrastructure/src/sqlite/admission.ts`, `packages/infrastructure/src/sqlite/events.ts`, `apps/api/src/triggers/`, `apps/api/src/sse.ts`, `apps/api/src/shutdown.ts`

**Update it when** admission, version pinning, the executor loop, a node kind or its result, the event log or its projections, the SSE contract, or a failure or recovery rule changes.

For #717, step 1 includes only active entries: inactive cron, webhook and poll entries are not
registered, inactive Events do not match intake, and direct inactive starts are refused. Step 2
freezes optional saved task meaning from the pinned cron entry in `invocation.scheduledTask`;
conversation result/provenance metadata does not select provider history. Before step 8's
completion append, a loop with a system-chat binding validates the actual exit result for manual
and automatic entries: a success exit, or any returned payload, must contain the canonical reply
envelope. A missing or malformed reply records `run.failed` with nonresumable
`OUTPUT_SCHEMA_MISMATCH`, without `run.finished`, return delivery or malformed-value details.
Quiet failure exits without a payload remain allowed. Custom interior nodes and IDs are editable;
the binding selects the guard, and ordinary unbound loops keep their own result contracts.
These refine the existing admission and exit paths without adding a communication boundary.
See [ADR-0095](../decisions/ADR-0095-inactive-triggers-and-saved-task-invocations.md).

<!-- diagram-03:end -->

## 4. Codex, Claude and Ollama integrations

<!-- diagram-04:start -->

![Harness integrations: Codex and Claude Code sessions with the GraphGoblin plugins, and any other MCP client, call apps/mcp, which calls the apps/api REST gateway through packages/api-client; inside the gateway the inference handler calls HarnessPort, whose Codex and Claude adapters and Ollama integration drive the Codex CLI, the Claude Code CLI (claude.exe on Windows, claude on macOS) and an Ollama server, with event streams flowing back](04-harness-integrations.drawio.svg)

Read it top to bottom. The top band is inbound control: an agent session runs `apps/mcp` as a stdio child (or another client posts to its Streamable HTTP endpoint), and the MCP server calls the gateway's REST API. Everything inside the gateway box runs in the `apps/api` process: the inference handler calls `HarnessPort`, and the adapter for the node's harness turns the call into a Codex SDK thread, a Claude Code CLI child process (`claude.exe` on Windows, `claude` on macOS) or an Ollama `/api/chat` request. Session reuse and same-session schema repair exist only on Codex and Claude; Ollama runs fresh, tool-free, no-thinking turns and validates the schema without repair, and its discovery services keep the model list current. Dashed arrows are the event streams that come back and are normalised into `HarnessEvent`s.

**Details kept off the drawing**

- MCP tools: `list_loops`, `describe_loop`, `start_run`, `wait_for_run`, `get_run`, `get_run_thread`, `list_runs`, `read_run_events`, `cancel_run`, `pause_run`, `resume_run`, `replay_run`, `provide_input` and `send_signal`. `--draft-tools` works on stdio only (`--http` refuses it) and adds `create_loop_draft`, `get_loop_draft`, `validate_loop_definition` and `save_loop_draft`.
- Codex: `@openai/codex-sdk` is pinned at 0.179.0. Thread options become `--model`, `--sandbox`, `--cd` and `model_reasoning_effort`. Readiness runs `--version` (0.160.0 or newer), `exec --help`, `exec resume --help` and `login status`, with no turn. Cancelling aborts the CLI; if its output is still open 5 seconds later, the turn fails `HARNESS_TERMINATION_UNCONFIRMED`.
- Claude Code: CLI 2.1.358 or later. Readiness runs `--version`, `--max-turns 1 --help` and `auth status --json`, at preflight and again before every turn. Preflight also validates both supported launch policies through nonpersistent stream-json initialization with `shouldQuery: false`; native turns obtain command provenance through the same initialize protocol. Cancelling kills the process tree (`taskkill /T /F` on Windows; on macOS `SIGKILL` to its process group, confirmed only once the group is empty). The adapter runs on native Windows and macOS with identical launch arguments; macOS finds the CLI on `PATH`, then in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`, unless `GG_CLAUDE_BINARY` is set (ADR-0099).
- Ollama: readiness is `GET /api/tags`; the context window comes from `/api/version` and `/api/show`; usage comes from the final NDJSON frame; cancelling aborts the HTTP request.
- Tool access (ADR-0096): each Codex and Claude turn runs `inherit` (the default: the harness loads its configured extensions) or `isolated`, with the gateway MCP servers its loop or step selects. Codex expresses it as `--config` keys after read-only `mcp list`, `features list` and `plugin list` runs; Claude through its launch arguments (`inherit` loads the user scope only), a private `--mcp-config` file and `--settings`, holding the prompt until declared servers report `connected`. GraphGoblin's own plugin stays off in loop turns. A step's fallback entries run the turn on another harness, through the same port, when its harness is unavailable (ADR-0100). See [06](../06-harness-integration.md#tool-access-adr-0096).

**Sources**

- [06 - Harness integration](../06-harness-integration.md) and [07 - API, streaming, and MCP](../07-api-and-streaming.md)
- `packages/engine/src/ports.ts` and `packages/engine/src/handlers/inference.ts`
- `packages/adapter-codex/src/`, `packages/infrastructure/src/claude/` and `packages/infrastructure/src/ollama/`
- `apps/api/src/container.ts`, `apps/mcp/src/`, `apps/plugin-codex/`, `apps/plugin-claude/` and `packages/api-client/src/`

**Update it when** `HarnessPort` or an adapter changes how it starts, resumes, streams or cancels a turn, a harness is added or removed, the MCP transports or tools change, a plugin registers the MCP server differently, or `apps/api/src/container.ts` wires the harnesses differently.

<!-- diagram-04:end -->

## 5. Installation and launch on Windows, macOS and Linux

<!-- diagram-05:start -->

![Install and launch: a checkout install script leads to the optional Windows launcher, the optional macOS launcher or pnpm start from a shell, and docker compose builds the container service; each starts the same apps/api gateway process, shown as startup, storage and endpoints, which keeps its data in a per-platform data directory by default; the bottom row shows upgrade and reset steps and the one-gateway-per-data-directory refusal](05-install-and-launch.drawio.svg)

Read each column top to bottom: how the platform is installed, what starts the gateway, and where its data and logs live. All four paths start the same `node apps/api/dist/main.js` gateway process, drawn once as Startup, Storage and Endpoints. Storage is the data directory by default; `GG_DB_URL` can put the database and its lock elsewhere, and `--reset` then refuses to run. The red box lists what the code enforces: one gateway per data directory and SQLite file, plus the launchers' own locks. No code checks that a machine has only one installation.

**Details kept off the drawing**

- Windows v2 enrollment binds explicit configured inputs and resolved store targets. Ordinary build
  defaults and instance-protocol changes preserve it; cold readiness checks the fresh build fingerprint
  and child PID. The #710 cutover requires one deliberate installer enrollment, never a runtime rewrite.

- On Windows, `scripts/gateway.ps1 -Action Register` compiles the watcher, `GraphGoblinGuard.exe`, into the launcher folder's `service\` and registers a per-user task that runs it at logon and every minute. The watcher restarts a gateway that stops without an operator stop, keeps `health.json` and `watcher.log` in `service\`, and leaves a gateway stopped on purpose stopped until a deliberate start or the next sign-in. See [Run the Windows gateway](../guide/windows-gateway.md).
- `--preflight` and `GET /system/preflight` check Node, the data directory, the master key, the database, Codex, Claude, Ollama, the Codex plugins, the Jev key and the default models, and change nothing.
- A second gateway started from a shell prints the refusal and exits with code 1. A launcher-managed gateway reports startup failures through its gateway log and the launcher's own exit codes, 70 to 75.

**Sources**

- [README](../../README.md), [11 - Security and distribution](../11-security-and-distribution.md) and [Install and make a first run](../guide/01-install-and-first-run.md)
- `scripts/install.ps1`, `scripts/install.sh`, `scripts/install-windows-launcher.ps1` and `scripts/install-macos-launcher.sh`
- `apps/windows-launcher/Launcher.cs`, `apps/windows-launcher/Supervisor.cs`, `scripts/gateway.ps1` and `apps/macos-launcher/`
- `apps/api/src/main.ts`, `config.ts`, `container.ts`, `data-dir-lock.ts`, `master-key.ts`, `preflight.ts` and `reset/reset.ts`
- `Dockerfile` and `docker-compose.yml`

**Update it when** an install script, a launcher, the `Dockerfile` or `docker-compose.yml`, the gateway's startup order, default port or data directory, the master key source, the lock files or the reset behaviour changes, or Linux gains a launcher.

<!-- diagram-05:end -->

## 6. AIDLC delivery flow

<!-- diagram-06:start -->

![AIDLC delivery: swimlanes for owner, orchestrator, implementer, reviewer, QA agent and CI with eleven numbered steps from approving the work and triage, through an optional written plan, implementation, CI, opposite-family review, QA and an optional batch sign-off, to merge and post-merge human QA; red dashed arrows return findings to the implementer before the standing three-scan review cap, and at the cap the orchestrator fixes and reviews; reference panels show the intent, unit-of-work and bolt hierarchy, the labels and the model routing tiers](06-aidlc-delivery.drawio.svg)

Follow the numbered steps: each lane is a role, and time runs left to right. An eligible bolt enters implementation after any required plan approval: with no pending plan it goes straight from triage, and with `needs-plan-approval` it waits for a written plan and the owner's `plan-approved`. A batch sign-off applies only when the batch's register sets one; otherwise QA leads straight to merge. Post-merge human QA applies when the `human-in-the-loop` label or the owner requires it. Red dashed arrows are review findings, QA defects and failed checks going back to the implementer on the same pull request before the review cap. The cap is a standing rule: opposite-family reviews, applicable final audits and any batch sign-off total at most three scans per pull request, and a new head or reviewer never resets the count. At the cap there is no fourth scan: the orchestrator fixes and reviews in-contract blockers itself, independent QA and the required CI on the current head must still pass, and every finding stays recorded; the cap waives no gate and adds no pre-merge human approval. The bottom panels show the issue hierarchy, the issue labels and the model routing tiers with the review cap.

**Sources**

- [15 - Issue workflow](../15-issue-workflow.md) and the batch registers under [docs/delivery/](../delivery/)
- `.github/ISSUE_TEMPLATE/`, `.github/workflows/ci.yml` and `.github/workflows/routing-perf.yml`
- The live GitHub labels and issues [#278](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/278), [#640](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/640), [#653](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/653) and [#624](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/624)

**Update it when** a gate, parking marker, QA or routing label, model tier, CI job, the review cap or the batch sign-off rule changes, or a role takes on a different step.

<!-- diagram-06:end -->

## Keeping the diagrams accurate

<!-- diagram-accuracy:start -->

The diagrams are drawn by hand in draw.io and never generated from code, so they stay accurate only when the changes that affect them update them.

- **Review rule.** A change to how the layers communicate (a new app or package, a changed dependency direction, a new protocol, transport or process boundary) updates [the layers diagram](02-layers.drawio.svg) in the same pull request. A change that alters what another diagram shows updates that diagram; the **Update it when** line in its section says which changes those are. Reviewers hold pull requests to this rule, which [AGENTS.md](../../AGENTS.md) also states.
- **Owner approval.** The owner sees and approves every diagram before [#624](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/624) can close (owner requirement, 2026-11-28). Opposite-family review and a passing CI run are not enough on their own.
- **`pnpm check:diagrams`** runs in `pnpm check` and in the Repository checks CI job. It fails when a `.drawio.svg` does not open as a draw.io diagram (the file, its embedded diagram or a page's model is not well-formed XML, its SVG embeds no diagram in a `content` attribute, a page does not decode, or nothing is drawn on a layer), when no Markdown file outside `docs/diagrams/` renders a relative link or image to it, or when a rendered Markdown link points at a `.drawio.svg` that does not exist. Links from this index do not count, and neither does text that GitHub would not render as a link, such as an unused reference definition or an example in a code block. The check does not compare a diagram with the code, check its layout or check the conventions above; the review rule covers that.

<!-- diagram-accuracy:end -->
