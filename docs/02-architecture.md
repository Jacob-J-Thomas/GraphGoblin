# 02 - Architecture

For a source-referenced snapshot of the code as it stands at `c379f80`, including its technical debt, see [architecture/README.md](architecture/README.md) and [architecture/debt-register.md](architecture/debt-register.md).

## Stack (Decided)

| Layer                | Choice                                                                                                                 | Notes                                                                                      |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Language and runtime | TypeScript on Node 22 LTS (22.x), everywhere ([ADR-0040](decisions/ADR-0040-node-22-runtime-baseline.md))              | Shared schemas end to end. Codex has a TypeScript SDK only.                                |
| Monorepo             | pnpm workspaces, Turborepo, TS project references                                                                      | Packages only at real boundaries. See ADR-0014.                                            |
| Layer enforcement    | Declared package dependencies, package `exports` maps, dependency-cruiser and lint rules for folders inside a package  | Violations fail CI.                                                                        |
| HTTP                 | Fastify 5, Zod type provider, OpenAPI 3.1 generation                                                                   | Plain, fast, testable.                                                                     |
| API contract         | Zod schemas in `packages/contracts` generate the OpenAPI document and the typed client                                 | One definition, three consumers.                                                           |
| Run state            | REST commands, SSE event stream with sequence cursors, snapshot endpoint, outbound webhooks                            | See 07.                                                                                    |
| Workflow runtime     | Own event-sourced executor behind a `WorkflowRuntime` port                                                             | LangGraph.js is the recorded alternative. See ADR-0002.                                    |
| Persistence          | SQLite in WAL mode via `@libsql/client` (N-API binary, works across Node versions), Drizzle ORM, checked-in migrations | `infrastructure/src/sqlite`. Postgres is the hosted path. See `research/sqlite-libsql.md`. |
| Scheduling           | croner, schedules persisted in the DB and re-armed at boot                                                             | `infrastructure/src/scheduler`. Also drives wait and heartbeat timers.                     |
| Harness              | `@openai/codex-sdk` in `packages/adapter-codex`                                                                        | Only harness in 1.0. See 06.                                                               |
| Decisions            | Jev via `@typesafe-ai/sdk`; Codex structured decision; JSONata expressions                                             | See 04.                                                                                    |
| Templating           | LiquidJS                                                                                                               | Safe templates for prompts and mappings. No code execution.                                |
| Expressions          | JSONata                                                                                                                | Routing predicates, mappings, redaction selectors.                                         |
| Frontend             | React 19, Vite, `@xyflow/react`, Zustand, TanStack Query, Tailwind, shadcn/ui, CodeMirror 6, react-hook-form with Zod  | See 09.                                                                                    |
| PWA                  | vite-plugin-pwa with Workbox, `registerType: 'prompt'`                                                                 | User confirms updates.                                                                     |
| MCP                  | `@modelcontextprotocol/sdk`, stdio and Streamable HTTP, implemented over the generated API client                      | See 07.                                                                                    |
| Testing              | Vitest with v8 coverage thresholds, Testing Library, Playwright, MSW, recorded Codex fixtures                          | See 10.                                                                                    |
| CI                   | GitHub Actions, Renovate                                                                                               | See 10.                                                                                    |
| Logging and tracing  | pino; OpenTelemetry with a run as a trace and a node as a span                                                         | Exporters are optional.                                                                    |
| Secrets              | AES-256-GCM directly with the master key in `node:crypto`; key from `GG_MASTER_KEY` or `<dataDir>/master.key`          | OS-keyring source and per-secret envelope keys are post-1.0 (11, 12).                      |
| IDs and time         | ULIDs; UTC ISO-8601 strings                                                                                            | Sortable ids make event logs and run lists cheap.                                          |

## Layering (Decided)

Keep [shared execution](01-vision-and-scope.md#shared-engine) independent of the workflow domain. For example, the engine can pause a run for input, validate the reply against a schema and record how the run resumed. A delivery loop decides which technical plans need approval. Its Linear integration verifies the reviewer. A home routine can use the same wait mechanism with a different policy and integration. Neither policy belongs in the executor.

![Layers and how they communicate](diagrams/02-layers.drawio.svg)

The packages and apps, the layer rules on their imports, the engine ports with what implements them, and the run-time paths between the apps ([reading notes](diagrams/README.md#2-layers-and-how-they-communicate)).

**Current implementation note (2026-11-28).** Some passages in this document predate the code the diagrams show and are left for the documentation refresh in [#625](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/625). The Stack table calls Codex the only harness, but Codex, Claude Code and Ollama are all wired (`apps/api/src/container.ts`), and it lists OpenTelemetry, which is not implemented. The package layout describes `adapter-jev` as a `DeciderPort` (it implements `ClassifierPort`), calls `adapter-codex` an optional install, names a `SignalPort` that does not exist, and omits the `claude` and `ollama` infrastructure folders and `apps/windows-launcher`. The ports table lists only `adapter-codex` for `HarnessPort`, places `ClassifierRegistryPort` in the adapters (it is `apps/api/src/classifier-registry.ts`), and omits `TriggerAdmissionPort` and `ModelCatalogPort`.

Layers are the unit of design; packages are the unit of distribution. A package exists only at a genuine boundary: a different runtime (browser versus Node), reuse by several apps, or an optional or licence-sensitive dependency. Inside a package, layers are folders, and folder rules are enforced by lint and dependency-cruiser rather than by manifests. See ADR-0014.

A package may only import packages its manifest declares, `pnpm check:layers` enforces direction between packages, and each package exposes a deliberate public surface through its `exports` map. Dev dependencies are exempt from the layer rules so a lower layer can test itself against a higher one; production, peer, and optional dependencies are what the rules constrain.

Every workspace package lists a `development` export condition first, pointing at its TypeScript source. TypeScript (`customConditions`), Vitest, and ESLint resolve it, so tests, lint, and the editor never need another package's `dist/`. Node at runtime ignores the condition and loads `dist/` through `import`; `tsc -b` maps project references to their declaration output.

| Package          | Layer          | Allowed dependencies                                                      |
| ---------------- | -------------- | ------------------------------------------------------------------------- |
| `contracts`      | contracts      | `zod` only                                                                |
| `domain`         | domain         | `contracts`                                                               |
| `engine`         | engine         | `contracts`, `domain`                                                     |
| `infrastructure` | infrastructure | `contracts`, `domain`, `engine` ports; its folders may import each other  |
| `adapter-*`      | adapter        | `contracts`, `domain`, `engine` ports; one optional external service each |
| `api-client`     | client         | `contracts`                                                               |
| `apps/*`         | app            | Anything; they are the composition roots                                  |
| `tooling`        | none           | none                                                                      |

## Package layout (Decided)

```
packages/
  contracts/          Zod schemas and types: loop definition, node configs, context thread,
                      run events, API DTOs, MCP tool schemas. Depends on zod only.
  domain/             Pure logic: graph validation, thread operations and JSON Patch,
                      exit criteria, iteration counters, run state machine. No I/O.
  engine/             Executor, node handlers, run manager, written against ports:
                      HarnessPort, DeciderPort, ScriptPort, EventStorePort, RunRepository,
                      LoopRepository, WorkspacePort, SecretsPort, ClockPort, TimerPort, SignalPort.
  infrastructure/     Node implementations of the engine ports, one folder per concern, each with
                      its own index.ts and an @graphgoblin/infrastructure/<folder> subpath.
    src/sqlite/       Drizzle schema, repositories, event store, timer table. Migrations in drizzle/.
    src/scheduler/    TimerPort and cron over croner, persisted schedules.
    src/fs/           WorkspacePort and ArtifactStorePort: working directories, context files.
    src/process/      ScriptPort over child processes with process-tree kill.
    src/http/         Outbound webhooks and HTTP probes for heartbeat and polling.
  adapter-codex/      HarnessPort over @openai/codex-sdk. Optional install.
  adapter-jev/        DeciderPort over @typesafe-ai/sdk.
apps/
  api/                Fastify composition root: REST, SSE, OpenAPI, auth, static PWA hosting.
  mcp/                MCP server over the generated API client.
  web/                React PWA.
  plugin-codex/       Codex plugin: MCP server registration plus skills.
  plugin-claude/      Claude Code plugin: local stdio MCP registration plus skills.
  macos-launcher/     Swift package: native launch engine, AppKit presentation and installer.
tooling/              Shared tsconfig, eslint config, dependency-cruiser rules, licence allowlist,
                      and the plugin builders' output helper (@graphgoblin/tooling/plugin-output).
```

Both plugin apps list `tooling` as a production dependency: their assemblers import `@graphgoblin/tooling/plugin-output` when they run. It is plain JavaScript (`plugin-output.mjs`, typed by `plugin-output.d.mts`), so it needs no build, and `plugin-output-metadata.mjs` holds its platform metadata check. It refuses source entries outside a builder's finite current inputs, then publishes the builder's finite current output inventory. An existing output is replaced only when it holds exactly that current inventory with the content hashes its ownership marker recorded at the previous build; the marker verifies the current names and never authorizes others. See [Codex plugin](07-api-and-streaming.md#codex-plugin-decided).

Post-1.0 packages: `adapter-claude`, `adapter-litellm`, `adapter-postgres`, `apps/runner`.

## Ports owned by the engine (Draft)

| Port                                       | Responsibility                                                             | 1.0 implementation                                                |
| ------------------------------------------ | -------------------------------------------------------------------------- | ----------------------------------------------------------------- |
| `HarnessPort`                              | Start, resume, stream, and cancel a harness session                        | `adapter-codex`                                                   |
| `DeciderPort`                              | Checked route or boolean completion, with resolved Codex model and effort  | `adapter-codex` over `StructuredPort`                             |
| `ClassifierPort`, `ClassifierRegistryPort` | Choice, Noul and Score requests; owner catalog resolution                  | `adapter-jev`, `infrastructure/http`                              |
| `StructuredPort`                           | One schema-shaped completion: used for schema repair and Codex decisions   | `adapter-codex` (a read-only Codex thread)                        |
| `ScriptPort`                               | Run a process with stdin, capture stdout and exit code, kill on cancel     | `infrastructure/process` over `node:child_process` with tree kill |
| `EventStorePort`                           | Append and read run events by sequence; notify live subscribers            | `infrastructure/sqlite`                                           |
| `RunRepository`                            | Runs, thread snapshots, and compare-and-set status transitions             | `infrastructure/sqlite`                                           |
| `LoopRepository`                           | Loop versions by id, latest published, pinned version                      | `infrastructure/sqlite`                                           |
| `HarnessSessionRepository`                 | Session ids per run, node, and attempt; named session scopes               | `infrastructure/sqlite`                                           |
| `WorkspacePort`                            | Resolve a run's working directory; write context files; write file returns | `infrastructure/fs`                                               |
| `ArtifactStorePort`                        | Store transcripts and other large payloads by reference                    | `infrastructure/fs`                                               |
| `SecretsPort`                              | Resolve named secrets                                                      | `infrastructure/sqlite` plus `node:crypto`                        |
| `ClockPort`, `IdPort`, `Logger`            | Time, ULIDs, structured logging                                            | real and fake                                                     |
| `TimerPort`                                | Schedule a wake-up for a run at a time; survives restart                   | `infrastructure/scheduler`                                        |
| `HttpProbePort`                            | HTTP requests for heartbeat and poll probes                                | `infrastructure/http`                                             |
| `ReturnDeliveryPort`                       | Outbound webhooks and the log sink for return channels                     | `infrastructure/http`                                             |

Persisted timers are not an engine port. The scheduler folder defines its own `TimerStore` interface and `SqliteTimerStore` in the sqlite folder satisfies it structurally; both live in one package, so nothing in the engine has to connect them.

Signals and inputs are delivered through the `RunManager` itself, which the API calls directly. Templating and expressions are pure functions in `domain`, not ports.

The engine must boot and pass its full test suite with fake implementations of every port. That is how it reaches the coverage bar without spending tokens. `@graphgoblin/engine/testing` exports those fakes plus a scenario helper for other packages' tests.

## Process topology

![System context](diagrams/01-system-context.drawio.svg)

One installation on one machine: who calls the gateway, the GraphGoblin processes, and every outside system the gateway calls, with transports ([reading notes](diagrams/README.md#1-system-context)).

**Current implementation note (2026-11-28).** The text diagram below predates the current code: it shows Codex as the only harness and a separate signal bus, while inputs and signals go through the `RunManager`. The diagram above shows the current callers and outside systems. The text is left for [#625](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/625).

### 1.0: one process on a laptop (Decided)

```
+---------------------------- apps/api (one Node process) ----------------------------+
|  Fastify: REST + SSE + OpenAPI + static PWA     infra/scheduler (cron, timers)       |
|  Run manager + executor (engine)                Signal bus (inputs, signals)         |
|  infra/sqlite   ---> graphgoblin.db (WAL)       infra/fs   ---> working directories  |
|  adapter-codex  ---> spawns `codex` CLI per inferencing node                         |
|  adapter-jev    ---> https (Jev API)            infra/http ---> webhooks, probes     |
+--------------------------------------------------------------------------------------+
         ^ browser (PWA)        ^ other apps (REST, API key)       ^ MCP server (stdio or HTTP)
```

The API binds to localhost by default. Codex authentication is whatever `codex login` set up on the machine. GraphGoblin stores no Codex credentials.

The optional [Windows launcher](decisions/ADR-0064-windows-desktop-launcher.md) is transient native
desktop/taskbar glue: it starts or reuses this built gateway, waits for identity and readiness,
opens/focuses its installed Chrome PWA and exits. It adds no MCP daemon.
MCP stdio remains client-owned and HTTP remains an explicitly selected transport. A gateway it
starts owns a bounded private log in the launcher folder through an in-process writer and a
named-pipe reservation of that folder ([ADR-0081](decisions/ADR-0081-bounded-windows-launcher-logs.md)).
The one resident process is the optional watcher, `GraphGoblinGuard.exe`, which a per-user task
runs at sign-in and every minute ([ADR-0097](decisions/ADR-0097-gateway-supervision.md)). It reads
`/healthz` and `/system/health`, drains an idle gateway through `/system/shutdown` for a requested
stop or a stale web build, and starts the gateway again only through the launcher.

The optional [macOS launcher](decisions/ADR-0082-macos-finder-dock-launcher.md) is a per-user
Finder/Dock application with separate Swift engine, AppKit presentation and build-only installer
targets. Its closed interface carries progress/outcome enums, leaving filesystem, process and
HTTP work off the main actor. It starts or reuses the verified saved instance and submits one
default-browser request. The detached gateway outlives both launcher and browser. The API's
shared managed writer serves platform-specific Windows and Darwin admission adapters; Mac
admission holds a numeric directory reservation and requires a local key after writer leases.

### Post-1.0: hosted (Draft)

The executor already hands each node execution to a `Runner`. In 1.0 the only runner is in-process. Later, a remote runner is a small agent on a developer machine or in a container that pulls node executions and pushes events over the same event protocol, like a self-hosted CI runner. Combined with owner ids on every table, the auth-provider interface, Postgres-compatible SQL, and a scheduler lease, this is what makes the hosted version a small change rather than a rewrite.

## Cross-cutting concerns (Decided)

- **Configuration**: environment variables for process-level settings, a `settings` table for user-level defaults such as model and effort.
- **Logging**: pino, JSON in production, pretty in development, with run id and node id on every line inside a run.
- **Tracing**: OpenTelemetry. A run is a trace, a node is a span, a harness session is a child span with usage attributes. Exporters off by default.
- **Thread mutation**: nodes return RFC 6902 JSON Patch documents. The engine applies them, validates the result against the thread schema, and stores the patch in the event.
- **Templating and expressions**: LiquidJS for text, JSONata for data. Neither executes user code.
- **Errors**: typed error codes in `contracts`. Every run failure carries one. See the resiliency model in 05.
- **Model catalog**: a small table seeded with Codex models and effort levels, editable in settings. See 06.
