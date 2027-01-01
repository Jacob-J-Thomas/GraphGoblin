# 01 - Vision and scope

## Purpose (Decided)

**GraphGoblin** lets agents design, run, inspect, and revise repeatable workflows through MCP. Agents delegate inference to loops whose decision rules and programmatic checks enforce the required steps and output formats. People can see what ran, understand the decisions, and change the workflow.

**Goblins** put those capabilities to work out of the box. Each new Goblin starts with its own editable copy of the default system loop. Pairing another device gives you access to that same Goblin. Creating another Goblin gives you a separate loop to customize.

**Create Goblin** provisions one independent loop from the canonical template on the GraphGoblin gateway. **Add device** pairs the client installation with that existing gateway, which can run on another device, and grants access to the selected Goblin. Pairing alone creates no gateway, Goblin, loop copy, history copy or duplicate schedule. Edits to that Goblin’s loop apply across its paired devices. Other Goblins remain independent.

A loop composes agent-harness sessions, scripts, decisions, and waits into one repeatable process around a shared context thread. The backend is a gateway. It stores loops, runs them, exposes their state as a stream, and lets other applications and agent harnesses start, control, and cancel runs.

## Who it is for (Decided)

AI engineers building repeatable agentic processes. Software-delivery loops such as issue triage, implementation, review, and QA are the first examples. The core stays general. A loop that researches a topic nightly, curates a dataset, or drives a non-code tool is equally valid. Agents are the main users and reach GraphGoblin through the MCP server, the recommended route for building and running loops. People use the web app to inspect runs and make small changes. Goblin clients are full consumer and power-user apps that use all of GraphGoblin out of the box.

## Shared engine

Software delivery and home automation can use the same execution model. An engineer might inspect why a release paused. A hobbyist might ask why a scheduled light stayed off. Both need a record of the trigger, the decision, the action and the result. Each client can explain that record in the language of its audience.

Keep the engine usable without a repository, issue tracker or home device. The [architecture](02-architecture.md#layering-decided) places workflow policy outside the engine. How to present these capabilities to different audiences remains an [open product question](13-open-questions.md#audience-interfaces).

## Shipped and intended Goblin behavior

The owner approved the product vision above in [#624](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/624) on 2026-12-03. Parts of the Goblin model are not shipped yet.

- **Shipped.** The gateway, the MCP server, the web app, native Chat and paired Goblin clients are available on `main`. Agents can already design, run and inspect loops through MCP.
- **Gap.** Shipped pairing predates the Create Goblin and Add device split. [Pairing a new device](../packages/infrastructure/src/sqlite/chat.ts) copies the gateway's published loop definition and binds the copy to that device. A second device cannot yet join an existing Goblin.
- **Intended in [#718](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/718).** Create Goblin gives each new Goblin independent identities and its own editable copy of the canonical template. Edits to the gateway's own loop and later template changes leave it unchanged. Add device pairs a device with the selected existing Goblin through its gateway. Existing client loops, bindings and history are kept as they are.
- **Intended in [#685](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/685).** GraphGoblin guides Create Goblin and Add device with installation and pairing steps for the target device. A client-only installation connects to an existing gateway without starting a second one. It also covers same-machine, home-network and explicitly configured remote connections.
- **Intended ownership.** Both issues separate Goblin ownership from device access. The gateway owns each Goblin's loop, history and schedules and runs its triggers. Each paired device has its own credentials, and revoking one device leaves the others paired. A device reaches only the Goblins it was granted. Local permissions such as microphone consent stay on the device.

Issue work applies this vision through the active [15 - Issue workflow](15-issue-workflow.md).

## Mental model: a loop is a function (Decided)

| Function concept      | Loop concept                                                               |
| --------------------- | -------------------------------------------------------------------------- |
| Arguments             | The trigger envelope that starts a run                                     |
| Local variables       | The context thread, owned by the run                                       |
| Body                  | The graph of nodes between trigger and exit                                |
| Nested call           | A subloop node, which executes and awaits a child run                      |
| Return value          | The exit node's return mapping                                             |
| Where the return goes | Return channels: the caller or awaiting parent, a webhook, a file, the log |
| Side effects          | Changes a harness or script makes to a workspace                           |

Loops must not rely only on side effects. A loop that produces something declares what it returns and where that goes, and the caller can read it.

## Design principles (Decided)

1. **API first.** Every capability exists as an HTTP API before it exists in the UI. The web app and the MCP server are both clients of the same API.
2. **Own the code.** Only permissive licences in the dependency tree. Agent harnesses are external engines the user installs, never bundled.
3. **Resiliency is the platform's job.** Users compose loops. They do not wire error handling. Infrastructure failures are absorbed or resumed by the engine. Inference-level retries are delegated to the harness. The few unavoidable failures, such as an exhausted subscription or an expired login, end a run with a clear reason and can be resumed after the cause is fixed. Anything else is a bug to fix, not a case to design around.
4. **The harness abstracts inference.** GraphGoblin configures and observes harness sessions. It does not reimplement an agent loop, tool use, or context compaction.
5. **Composition over sprawl.** A small set of expressive nodes with rich configuration beats many narrow nodes.
6. **Observable by default.** Every run is an append-only event log that doubles as persistence, live stream, audit trail, and replay.
7. **Single-user first, multi-tenant ready.** Every table has an owner. Every external boundary sits behind an interface. Nothing assumes one process forever.
8. **Clean design over backward compatibility, until release.** The product has no production users yet (owner decision, 2026-10-04). Contracts, storage, and APIs change to their clean shape without compatibility layers, deprecated input paths, or tolerant parsing of old data. A schema change within the current format is an ordinary migration that keeps stored data; stored content a change makes invalid is corrected by hand from the CHANGELOG upgrade note, never by a data migration ([ADR-0062](decisions/ADR-0062-stored-data-corrected-by-hand-before-1.0.md)); a change of format refuses older stores, exports and device drafts clearly, and the owner starts fresh with an explicit reset ([ADR-0042](decisions/ADR-0042-explicit-resets-replace-conversion.md)). The CHANGELOG upgrade notes say what else to update. This stance is revisited when the product ships.

## 1.0 scope (Decided)

This section and the post-1.0 roadmap record the original release plan. Some items, including the Claude Code adapter, have since shipped. See the [README](../README.md) for current capabilities.

In scope:

- Node types: trigger (manual, cron, webhook, inbound event), decision (Jev, Codex structured decision, expression), inferencing (Codex), script, context mutation, subloop, wait, heartbeat, exit.
- Engine: sequential execution, iteration limits with an explicit loop-back edge, event-sourced runs, pause, resume, cancel, parallel runs of the same loop, runs pinned to a loop version, child runs for subloops.
- Persistence: SQLite.
- Gateway: REST plus SSE, OpenAPI document, local trusted mode plus API keys, MCP server, Codex plugin with skills.
- Web PWA: canvas editor, property panels generated from node schemas, run inspector, service-worker update with user confirmation.
- Deployment: single-user laptop, one process, Codex through the user's existing subscription login.
- Quality: unit tests over 90% of lines and branches per package, enforced in CI with the other standard gates.

Out of scope for 1.0, recorded so the design leaves room:

- Claude Code adapter. Research is preserved in `research/claude-code-agent-sdk.md`.
- LiteLLM adapter for local or alternative inference.
- Multi-tenant hosting: pluggable auth provider, remote runners, Postgres, scheduler lease.
- Per-loop concurrency policy. 1.0 always runs triggered runs in parallel.
- Fan-out and fan-in. Explained below.
- Error or debug nodes.
- LLM-based summarisation or compaction as a mutation operation. Truncation, injection, redaction, and replacement ship in 1.0.
- Configurable retention. 1.0 follows harness defaults and keeps everything.
- Provider-specific trigger presets beyond a generic signed webhook.
- Budget or cost enforcement of any kind.

## Post-1.0 roadmap (Draft, ordered by expected value)

1. Claude Code adapter behind the same harness port.
2. LiteLLM adapter so decision and summarisation steps can use local or alternative models.
3. Per-loop concurrency policy: parallel, queue, skip, replace.
4. Multi-tenant hosting: auth provider, owner scoping enforced at the API, remote runners, Postgres, scheduler lease.
5. Fan-out and fan-in.
6. Error or debug nodes, only if run inspection proves insufficient.
7. Summarise or compact mutation operation.
8. Retention settings and purge jobs.
9. Trigger presets: GitHub, generic CI, error trackers.

## What fan-out and fan-in means, for the record

Today one active token walks the graph. Fan-out would let one node feed two or more downstream nodes that run at the same time, for example a QA subloop and a review subloop both starting after an implementation node. Fan-in is the node where those branches rejoin and their thread changes merge. It is deferred because merging two divergent context threads needs merge rules the thread design does not have yet. The patch-based thread model keeps the door open.

## Non-goals

- Replacing the harness. GraphGoblin never calls a model directly for coding work.
- A general automation product with hundreds of connectors.
- Cost accounting. Usage figures emitted by the harness are recorded for display only.
