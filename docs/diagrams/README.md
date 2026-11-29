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

![System context: agents, the owner, paired devices and inbound callers on the left reach the GraphGoblin gateway on this machine; the gateway spawns the Codex and Claude Code CLIs, scripts and whisper-cli, calls Ollama, classifier services and your HTTP endpoints, and keeps everything in the data directory](01-system-context.drawio.svg)

Read it from left to right. Everything that calls GraphGoblin is on the left, the GraphGoblin processes on this machine are inside the dashed boundary, and everything the gateway calls is on the right, with the transport on each arrow. Agents are the main users and reach GraphGoblin through the MCP server; the owner watches and makes small changes in the web app. The Codex and Claude Code CLIs sign in and talk to OpenAI and Anthropic themselves; GraphGoblin only starts them.

**Sources**

- [02 Architecture](../02-architecture.md), [06 Harness integration](../06-harness-integration.md), [07 API, streaming and MCP](../07-api-and-streaming.md), [08 Triggers and integrations](../08-triggers-and-integrations.md), [11 Security and distribution](../11-security-and-distribution.md)
- `apps/api/src/container.ts`, `apps/api/src/config.ts`, `apps/api/src/plugins/auth.ts`, `apps/api/src/routes/`
- `packages/adapter-codex/src/`, `packages/adapter-jev/src/`, `packages/infrastructure/src/{claude,ollama,http,process,fs,sqlite}/`
- `apps/mcp/src/`, `apps/plugin-codex/`, `apps/plugin-claude/`, `apps/windows-launcher/`, `apps/macos-launcher/`

**Update it when** the gateway gains or loses an outside system, a caller, a transport or a default address, or the data directory layout or secret storage changes.

<!-- diagram-01:end -->

## 2. Layers and how they communicate

<!-- diagram-02:start -->

![Layers: the app layer (plugins, apps/mcp, apps/web, apps/api) above the api-client, infrastructure and adapter layers, then the engine with its ports, then domain and contracts; run-time arrows between the apps carry REST and SSE](02-layers.drawio.svg)

Each dashed band is a layer from `tooling/layers.json`, with the imports it allows. Unlabelled arrows point down from a package to a package it declares as a production dependency; labelled arrows between the apps are run-time requests, and the dashed arrow is the SSE event stream. The infrastructure and adapter boxes list the engine ports each one implements; the engine reaches storage, harnesses and the operating system only through those ports.

**Sources**

- [02 Architecture](../02-architecture.md) (layering, package layout, ports)
- `tooling/layers.json`, `tooling/scripts/layers.mjs`, `.dependency-cruiser.cjs`, every `package.json` under `apps/` and `packages/`
- `packages/engine/src/ports.ts`, `packages/engine/src/admission.ts`, `apps/api/src/container.ts`

**Update it when** a package or app is added or removed, a layer rule or declared dependency changes, a port is added, removed or moved to another implementation, or the apps start talking to each other differently.

<!-- diagram-02:end -->

## 3. How a run executes

<!-- diagram-03:start -->

![Run execution: a trigger fires, the run is admitted with its version pinned, queued and executed node by node; handlers return done, park or exit; events go to the event log that observers read over SSE; a red strip lists cancellation, timeouts, shutdown, crash recovery, missing sessions and explicit failures](03-run-execution.drawio.svg)

Follow the numbered steps. A trigger fires (1), the run is admitted with its definition version pinned (2) and queued (3), and the executor runs one node at a time (4, 5). A handler that returns done is recorded and routed to the next node (6), one that parks waits for a timer, input, signal or child (7), and an exit finishes (8) and finalizes the run (9). Every step lands in the event log, which observers follow over SSE; the red strip lists how runs fail and recover.

**Sources**

- [05 Execution engine](../05-execution-engine.md), [08 Triggers and integrations](../08-triggers-and-integrations.md)
- `packages/engine/src/run-manager.ts`, `packages/engine/src/handler.ts`, `packages/engine/src/handlers/`, `packages/engine/src/run-deadline.ts`, `packages/engine/src/run-recovery.ts`
- `packages/infrastructure/src/sqlite/admission.ts`, `packages/infrastructure/src/sqlite/events.ts`, `apps/api/src/triggers/`, `apps/api/src/sse.ts`, `apps/api/src/shutdown.ts`

**Update it when** admission, version pinning, the executor loop, a node kind or its result, the event log or its projections, the SSE contract, or a failure or recovery rule changes.

<!-- diagram-03:end -->

## 4. Codex, Claude and Ollama integrations

<!-- diagram-04:start -->
<!-- diagram-04:end -->

## 5. Installation and launch on Windows, macOS and Linux

<!-- diagram-05:start -->
<!-- diagram-05:end -->

## 6. AIDLC delivery flow

<!-- diagram-06:start -->
<!-- diagram-06:end -->

## Keeping the diagrams accurate

<!-- diagram-accuracy:start -->

The diagrams are drawn by hand in draw.io and never generated from code, so they stay accurate only when the changes that affect them update them.

- **Review rule.** A change to how the layers communicate (a new app or package, a changed dependency direction, a new protocol, transport or process boundary) updates [the layers diagram](02-layers.drawio.svg) in the same pull request. A change that alters what another diagram shows updates that diagram; the **Update it when** line in its section says which changes those are. Reviewers hold pull requests to this rule, which [AGENTS.md](../../AGENTS.md) also states.
- **Owner approval.** The owner sees and approves every diagram before [#624](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/624) can close (owner requirement, 2026-11-28). Opposite-family review and a passing CI run are not enough on their own.
- **`pnpm check:diagrams`** runs in `pnpm check` and in the Repository checks CI job. It fails when a `.drawio.svg` does not open as a draw.io diagram (it is not well-formed, its SVG embeds no diagram in a `content` attribute, a page does not decode, or nothing is drawn), when no Markdown file outside `docs/diagrams/` links to it or embeds it with a relative link, or when a Markdown link points at a `.drawio.svg` that does not exist. Links from this index do not count. The check does not compare a diagram with the code, check its layout or check the conventions above; the review rule covers that.

<!-- diagram-accuracy:end -->
