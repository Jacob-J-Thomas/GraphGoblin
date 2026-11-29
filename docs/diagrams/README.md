# Diagrams

Six one-page draw.io diagrams of GraphGoblin ([#624](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/624)). Each file is a `.drawio.svg`: GitHub renders it as an image, and draw.io opens the same file for editing because the SVG embeds the diagram. The SVG is the only source; there is no separate `.drawio` file. The diagrams are drawn by hand, not generated from code.

<!-- diagram-index:start -->

| #   | Diagram                                                    | What it shows                                                                                                    |
| --- | ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1   | [System context](01-system-context.drawio.svg)             | GraphGoblin on one machine, the people and agents that use it, and every external system it talks to             |
| 2   | [Layers](02-layers.drawio.svg)                             | Packages and apps, the layer rules between them, and how the layers communicate                                  |
| 3   | [Run execution](03-run-execution.drawio.svg)               | How a run is admitted, executed node by node, persisted, observed and recovered                                  |
| 4   | [Harness integrations](04-harness-integrations.drawio.svg) | How Codex, Claude Code and Ollama are reached for inference, and how the plugins expose GraphGoblin to them      |
| 5   | [Install and launch](05-install-and-launch.drawio.svg)     | Installation and launch on Windows, macOS and Linux, and the one-instance-per-machine rule                       |
| 6   | [AIDLC delivery](06-aidlc-delivery.drawio.svg)             | How work moves from an issue through gates, implementation, cross-family review, QA and merge in this repository |

<!-- diagram-index:end -->

## Edit a diagram

1. Open the `.drawio.svg` in draw.io desktop or the draw.io VS Code extension, edit it, and save it in place. Keep the `.drawio.svg` extension so draw.io keeps embedding the diagram.
2. To export from the command line instead, write the diagram as draw.io XML and run draw.io desktop's exporter with the embedded diagram, uncompressed XML, the light theme and a 24 px border:

   ```
   draw.io -x -f svg -e -u --theme light -b 24 -o docs/diagrams/<name>.drawio.svg <source>.drawio
   ```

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
<!-- diagram-01:end -->

## 2. Layers and how they communicate

<!-- diagram-02:start -->
<!-- diagram-02:end -->

## 3. How a run executes

<!-- diagram-03:start -->
<!-- diagram-03:end -->

## 4. Codex, Claude and Ollama integrations

<!-- diagram-04:start -->

![Harness integrations: Codex and Claude Code sessions with the GraphGoblin plugins, and any other MCP client, call apps/mcp, which calls the apps/api REST gateway through packages/api-client; inside the gateway the inference handler calls HarnessPort, whose Codex and Claude adapters and Ollama integration drive the Codex CLI, the claude.exe CLI and an Ollama server, with event streams flowing back](04-harness-integrations.drawio.svg)

Read it top to bottom. The top band is inbound control: an agent session runs `apps/mcp` as a stdio child (or another client posts to its Streamable HTTP endpoint), and the MCP server calls the gateway's REST API. Everything inside the gateway box runs in the `apps/api` process: the inference handler calls `HarnessPort`, and the adapter for the node's harness turns the call into a Codex SDK thread, a `claude.exe` child process or an Ollama `/api/chat` request. Session reuse and same-session schema repair exist only on Codex and Claude; Ollama runs fresh, tool-free, no-thinking turns and validates the schema without repair, and its discovery services keep the model list current. Dashed arrows are the event streams that come back and are normalised into `HarnessEvent`s.

**Details kept off the drawing**

- MCP tools: `list_loops`, `describe_loop`, `start_run`, `wait_for_run`, `get_run`, `get_run_thread`, `list_runs`, `read_run_events`, `cancel_run`, `pause_run`, `resume_run`, `replay_run`, `provide_input` and `send_signal`. `--draft-tools` works on stdio only (`--http` refuses it) and adds `create_loop_draft`, `get_loop_draft`, `validate_loop_definition` and `save_loop_draft`.
- Codex: `@openai/codex-sdk` is pinned at 0.160.0. Thread options become `--model`, `--sandbox`, `--cd` and `model_reasoning_effort`. Readiness runs `--version` (0.160.0 or newer), `exec --help`, `exec resume --help` and `login status`, with no turn. Cancelling aborts the CLI; if its output is still open 5 seconds later, the turn fails `HARNESS_TERMINATION_UNCONFIRMED`.
- Claude Code: CLI 2.1.285 or later. Readiness runs `--version`, `--max-turns 1 --help` and `auth status --json`, at preflight and again before every turn. Cancelling kills the process tree (`taskkill /T /F` on Windows).
- Ollama: readiness is `GET /api/tags`; the context window comes from `/api/version` and `/api/show`; usage comes from the final NDJSON frame; cancelling aborts the HTTP request.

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

- `--preflight` and `GET /system/preflight` check Node, the data directory, the master key, the database, Codex, Claude, Ollama, the Codex plugins, the Jev key and the default models, and change nothing.
- A second gateway started from a shell prints the refusal and exits with code 1. A launcher-managed gateway reports startup failures through its gateway log and the launcher's own exit codes, 70 to 75.

**Sources**

- [README](../../README.md), [11 - Security and distribution](../11-security-and-distribution.md) and [Install and make a first run](../guide/01-install-and-first-run.md)
- `scripts/install.ps1`, `scripts/install.sh`, `scripts/install-windows-launcher.ps1` and `scripts/install-macos-launcher.sh`
- `apps/windows-launcher/Launcher.cs` and `apps/macos-launcher/`
- `apps/api/src/main.ts`, `config.ts`, `container.ts`, `data-dir-lock.ts`, `master-key.ts`, `preflight.ts` and `reset/reset.ts`
- `Dockerfile` and `docker-compose.yml`

**Update it when** an install script, a launcher, the `Dockerfile` or `docker-compose.yml`, the gateway's startup order, default port or data directory, the master key source, the lock files or the reset behaviour changes, or Linux gains a launcher.

<!-- diagram-05:end -->

## 6. AIDLC delivery flow

<!-- diagram-06:start -->

![AIDLC delivery: swimlanes for owner, orchestrator, implementer, reviewer, QA agent and CI with eleven numbered steps from approving the work and triage, through an optional written plan, implementation, CI, opposite-family review, QA and an optional batch sign-off, to merge and post-merge human QA; red dashed arrows return findings to the implementer; reference panels show the intent, unit-of-work and bolt hierarchy, the labels and the model routing tiers](06-aidlc-delivery.drawio.svg)

Follow the numbered steps: each lane is a role, and time runs left to right. An eligible bolt enters implementation after any required plan approval: with no pending plan it goes straight from triage, and with `needs-plan-approval` it waits for a written plan and the owner's `plan-approved`. A batch sign-off applies only when the batch's register sets one; otherwise QA leads straight to merge. Post-merge human QA applies when the `human-in-the-loop` label or the owner requires it. Red dashed arrows are review findings, QA defects and failed checks going back to the implementer on the same pull request. The bottom panels show the issue hierarchy, the issue labels and the model routing tiers.

**Sources**

- [15 - Issue workflow](../15-issue-workflow.md) and the batch registers under [docs/delivery/](../delivery/)
- `.github/ISSUE_TEMPLATE/`, `.github/workflows/ci.yml` and `.github/workflows/routing-perf.yml`
- The live GitHub labels and issues [#278](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/278), [#640](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/640), [#653](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/653) and [#624](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/624)

**Update it when** a gate, parking marker, QA or routing label, model tier, CI job or the batch sign-off rule changes, or a role takes on a different step.

<!-- diagram-06:end -->

## Keeping the diagrams accurate

<!-- diagram-accuracy:start -->
<!-- diagram-accuracy:end -->
