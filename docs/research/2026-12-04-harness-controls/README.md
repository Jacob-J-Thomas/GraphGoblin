# Installed harness controls qualification (#712)

Revision `712-static-1`, 2026-12-04. Part of [#712](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/712), following #619. This qualifies **static discovery interfaces**, not provider execution or a replacement runtime policy. [ADR-0096](../../decisions/ADR-0096-proposed-harness-capability-policy.md) is proposed for owner review. ADR-0063, ADR-0067 and ADR-0072 remain in force.

## Result and evidence boundary

Installed Codex reported **0.160.0**, SHA-256 `fdda5fa3cf3fb3d000b876720742857676293e4315e4b045fae6f8bd7e866d1d`. Claude Code reported **2.1.332**, SHA-256 `e6652f9170a07df45f1db3e0520f1df0f7b385181ff74f70f49398a67b5fd320`. Node was **22.23.4**, native Windows. Exact paths, argument arrays, exits, stdout/stderr strings and hashes are in [installed-capture.v1.json](installed-capture.v1.json). The separate [2.1.326 no-query qualification](../claude-no-query-2.1.326.md) is not relabeled as 2.1.332 evidence.

Each process used an exclusively created empty sibling scratch directory, disposable home/config/temp locations, a fixed environment allowlist and piped empty stdin. No owner profiles/settings/instructions, credential stores or accounts were inspected. No provider credentials or connection settings were inherited. Only version/help, Codex's local feature list and offline protocol-schema generation ran. There was no listening app-server, provider turn/thread, account/app query, third-party tool invocation or installation. OS-managed policy and arbitrary network/process behavior were not instrumented; an empty home is not proof that all machine policy disappears.

The generated protocol bundle and selected schema property/identity projections are hash-bound in the capture. Complete schemas remain in disposable scratch for inspection. [codex-config-shape.v1.json](codex-config-shape.v1.json) separately projects the public [version-pinned 0.160.0 config schema](https://raw.githubusercontent.com/openai/codex/rust-v0.160.0/codex-rs/core/config.schema.json). Matching public source is supporting evidence, not proof that every key was exercised in the binary. [sources.v1.json](sources.v1.json) records consulted primary URLs and access date. Rolling docs can describe later interfaces.

The [machine-readable matrix](capability-matrix.v1.json) has 22 rows: ten requested categories per harness, Codex notifications, and the unchanged Ollama boundary. Every row separates observed defaults, shipped behavior, proposed defaults, granularity, identity, session effects and limitations.

## Capability matrix

“Inherit” respects effective configured availability and disabled state, subject to managed policy and explicit node permissions. It does not force every feature on, authenticate a connection or promise account access. Observed feature defaults belong to an empty Codex home, not the owner.

| Capability   | Codex static surface                                   | Claude static surface                              | Limit and primary sources                                                                                                                                                                              |
| ------------ | ------------------------------------------------------ | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Plugins      | Feature/plugin config; generated per-turn disabled IDs | Plugin settings/commands; session plugin directory | No current adapter per-plugin selector. Codex inventory is under development. [Codex](https://developers.openai.com/plugins/build/plugins), [Claude](https://code.claude.com/docs/en/plugins/install). |
| Skills       | Path/name rules; inventory/config-write schema         | All-skills switch; authored invocation controls    | Invocation control is not exclusion. [Codex](https://learn.chatgpt.com/docs/build-skills), [Claude](https://code.claude.com/docs/en/skills).                                                           |
| MCP          | Server/tool policy; inventory ownership                | Explicit config and tool permission rules          | Listing, tool denial and server startup suppression differ. [Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli), [Claude](https://code.claude.com/docs/en/permissions).                     |
| Instructions | Layered discovery; no qualified universal file picker  | Source exclusions; managed instructions remain     | Old context cannot be erased by a new selection. [Codex](https://learn.chatgpt.com/docs/agent-configuration/agents-md), [Claude](https://code.claude.com/docs/en/memory).                              |
| Memories     | Feature/subsystem controls                             | Automatic-memory group controls                    | No per-entry picker. Reading, generation and availability differ; print/background contexts have distinct defaults.                                                                                    |
| Hooks        | Feature, handler state/trust                           | Group suppression; event/matcher config            | No generic cross-provider handler picker; managed authority remains. [Codex](https://learn.chatgpt.com/docs/hooks), [Claude](https://code.claude.com/docs/en/hooks).                                   |
| Apps         | Feature and app/tool policy                            | claude.ai connectors/MCP policy                    | No entitlement or desktop/cloud parity established. [Codex](https://learn.chatgpt.com/docs/config-file/config-reference), [Claude](https://code.claude.com/docs/en/mcp).                               |
| Sub-agents   | Feature gate; deprecated old mode field                | Agent definitions/delegation/named denies          | No descendant enforcement proven. [Claude subagents](https://code.claude.com/docs/en/sub-agents).                                                                                                      |
| Goals        | Feature and thread-goal schema                         | No equivalent qualified                            | Task tracking is not goal parity. [App-server](https://learn.chatgpt.com/docs/app-server), [Claude CLI](https://code.claude.com/docs/en/cli-reference).                                                |
| Built-ins    | Selected groups; explicit SDK permissions              | Built-in list and call rules                       | No universal every-tool toggle or implied OS confinement. [Codex CLI](https://learn.chatgpt.com/docs/developer-commands?surface=cli), [Claude CLI](https://code.claude.com/docs/en/cli-reference).     |

Codex's empty-home listing reports plugins/apps/hooks/multi_agent/goals/code_mode_host on, memories off. This establishes listed stages/defaults, not loaded tools. Generated schemas include `TurnStartParams.disabledPluginIds`, `SkillMetadata.pluginId` and `McpServerStatus.pluginId`. `selectedCapabilityRoots` identifies hosting-platform roots; it is not evidence of a generic GraphGoblin profile API. No method was called. [App-server docs](https://learn.chatgpt.com/docs/app-server) advise against production use of under-development plugin inventory. Config-write RPCs can persist user settings; they are not node-local switches.

Claude help advertises safe mode, strict MCP, settings, plugin directories, built-in tool selection and all-skills suppression. It **does not advertise `--setting-sources`**, although the [primary CLI reference](https://code.claude.com/docs/en/cli-reference) still documents it and GraphGoblin supplies it. Absence from help is inconclusive about parser support. This does not replace #619's native launch-policy checks. Help says managed settings/managed-plugin hooks can remain in safe mode, as can built-in plugins. `--bare` changes authentication and other behavior; it is not a substitute isolation remedy.

## Shipped behavior and proposed replacement

At baseline `bc25feb68d12b08dc02308838aa398f0cbc0c87e`:

- [Codex isolation](../../../packages/adapter-codex/src/isolation.ts) inherits plugins but suppresses standalone MCP, apps, memories, hooks, sub-agents, goals and notifications before authored raw overrides. [Key validation](../../../packages/adapter-codex/src/options.ts) rejects `@` in plugin IDs. [Capability slugs](../../../packages/adapter-codex/src/harness.ts) are logged and ignored, not resolved.
- [Claude policy](../../../packages/infrastructure/src/claude/policy.ts) suppresses customizations and restricts built-ins, with runtime provenance checks. Nonempty custom capabilities/raw overrides remain refused. This does not expand its qualified native Windows platform.
- [Ollama's contract](../../../packages/contracts/src/nodes.ts) and [adapter](../../../packages/infrastructure/src/ollama/harness.ts) retain fresh, tool-free text and refuse custom capabilities/tool-call responses. No Ollama service was contacted.

The proposed policy preserves owner direction: configured features available by default, GraphGoblin's own plugin off **inside loop turns**, Ollama tool-free. It leaves the outer authoring session's deliberate GraphGoblin plugin use alone. Explicit supported node permissions stay authoritative. A read-only command sandbox does not constrain a service's independent authority.

Treat plugins as parents of owned skills/MCP/hooks/agents. Codex's generated ownership fields can correlate records; Claude manifests/namespaces differ. Keep provider identity, source and scope. Same display names do not prove identity. Disabling a plugin does not necessarily disable an independently configured direct MCP route to the same service; disclose that remaining authority.

Removing future access does not erase prior tool output, instructions or memory in a resumed conversation. Native reload/per-turn surfaces exist, but current GraphGoblin does not expose a uniform control. The ADR proposes **fresh sessions for changed capability policy**, with explicit history disposition. That is a proposed GraphGoblin contract, not a claim every native control requires a new session. No session cutover is implemented.

## Reproduce static evidence

Author verification passed **33/33** static fixture, evidence-integrity, matrix-coverage and local-link checks, plus scoped Prettier and `git diff --check`. [Verification and file hashes](verification.v1.json) bind the packet; [raw test output](author-tests.tap.txt) preserves the run. Independent review/QA and repository CI remain separate.

The dependency-free collector is Windows-specific. Supply direct executable paths, not shell wrappers/profiles. Use separate **new** sibling scratch and output paths; reuse is refused. Scratch is never deleted. [static-discovery.mjs](static-discovery.mjs) contains the fixed command allowlist.

```powershell
$researchNode = 'C:\Users\98jak\.claude\codex-runs\GraphGoblin\runtime\node-v22.23.4-win-x64\node.exe'
& $researchNode docs/research/2026-12-04-harness-controls/collect.mjs --codex 'C:\nvm4w\nodejs\node_modules\@openai\codex\node_modules\@openai\codex-win32-x64\vendor\x86_64-pc-windows-msvc\bin\codex.exe' --claude 'C:\Users\98jak\.local\bin\claude.exe' --scratch 'D:\ggq-20261130-implementation\712\scratch\independent-static-01' --out 'D:\ggq-20261130-implementation\712\scratch\independent-static-01.json'
& $researchNode --test docs/research/2026-12-04-harness-controls/static-discovery.test.mjs
```

Collection is version/help, `codex features list`, and `codex app-server generate-json-schema --out <scratch>/schema --experimental`. `exec --help` is help only. No `exec` turn, `print`, thread/turn start, inventory/account call or MCP invocation runs.

[discovery-fixtures.v1.json](discovery-fixtures.v1.json) deterministically mutates the retained installed capture. Missing (`ENOENT`), older/newer, malformed banners/tables, missing interfaces, duplicate records, nonzero exit and timeout cases run **without CLI processes**. `installed` means recognized static evidence, never authenticated/ready/healthy. The interpreter is research code imported by no production package. Tests do not qualify actual old installations or model tool execution.

## Unresolved supported-interface questions

1. Qualify session-scoped, non-mutating **GraphGoblin-only plugin exclusion**, covering local/synced/managed identity and owned tools. Current Codex key validation and experimental inventory cannot substantiate this promise; Claude precedence is unqualified too.
2. Establish stable inventory with configured/installed/loaded/error/unknown states, source ownership, duplicates and correct working-directory scope. Do not confuse package/config state with active runtime.
3. Resolve Claude 2.1.332's `--setting-sources` discrepancy through the separately authorized no-query readiness boundary.
4. Qualify needed per-skill/hook/instruction selection without rewriting personal configuration or weakening managed policy.
5. Establish fresh/resume behavior, cache invalidation, old-context disclosure, structured-call parity, cancellation and descendant authority. Separate Codex structured calls currently inherit neither inference-node overrides nor its project directory.
6. Establish feature-to-tool registration for memory, goals, delegation and built-ins. This packet proves no invocation, entitlement, background memory behavior or goal execution. Claude goal parity remains unavailable/unqualified.
7. Independently qualify any macOS/Linux claim; native Windows static discovery is not platform qualification elsewhere.

Required unavailable controls return to the owner as concrete limitations. This packet selects no runtime, profile resolver, SDK replacement, downgrade or policy cutover. Opposite-family critique, separately named `qa_tools_research`, current-head CI and the existing capped review/final audit remain with the delivery coordinator.
