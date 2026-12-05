# ADR-0096 - Proposed configured harness capability policy

Date: 2026-12-04. **Status: proposed for owner review**, research for [#712](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/712). No runtime change is authorized or implemented here. ADR-0063, ADR-0067 and ADR-0072 remain in force. [ADR-0094](ADR-0094-configured-off-turn-dictation.md) and [ADR-0095](ADR-0095-inactive-triggers-and-saved-task-invocations.md) are existing accepted decisions; this proposal uses 0096.

## Context

GraphGoblin configures installed external harnesses; each harness owns inference and tool execution. Agents build repeatable workflows through MCP, and people inspect and edit those loops. Capability controls therefore need observable provider behavior and stable identity, not a stored slug or plausible switch.

Owner direction for this research is configured features available by default, GraphGoblin's own plugin off inside loop turns and Ollama tool-free. Availability respects disabled state, account access, project trust and enforced policy; it authorizes no install, connection, authentication or owner-environment change.

The [versioned qualification packet](../research/2026-12-04-harness-controls/README.md) records native Windows static interfaces for Codex 0.160.0 and Claude 2.1.332, generated protocol schema, pinned primary config schema and official rolling docs. Its [22-row matrix](../research/2026-12-04-harness-controls/capability-matrix.v1.json) separates provider surface, shipped behavior and uncertainty. It proves no provider turn, loaded inventory, account entitlement or other platform.

Today Codex inherits plugins and ordinary instructions/skills while suppressing other extension groups before raw inference overrides. Capability slugs are unresolved, and plugin IDs containing `@` cannot pass raw key validation. Claude suppresses customizations, uses a fixed built-in tool set and refuses custom capabilities. Separate Codex structured calls lack caller inference overrides/project scope. Ollama remains tool-free. Those are still the shipped contracts.

## Proposed decision

Subject to owner acceptance and a separately admitted implementation plan:

1. **Inherit effective configured availability.** Plugins, skills, MCP, instructions, memories, hooks, apps, delegation, goals and built-ins follow effective provider configuration. Do not force disabled/unavailable features on or weaken managed policy. Explicit supported node model, effort, sandbox, approval, network and web-search settings remain authoritative. Service permissions and command sandboxing are separate boundaries.
2. **Exclude the GraphGoblin plugin inside loop turns.** Use verified provider/source identity and consistently exclude owned skills/MCP/hooks/agents. This concerns the inner harness, not the outer authoring session's deliberate GraphGoblin use. A direct independently configured MCP connection retains its own identity and selection; disclose surviving service authority. If a required complete service exclusion cannot be enforced, report that before promising it at dispatch.
3. **Expose qualified granularity only.** Tool allowance, tool denial, server suppression, skill invocation control and plugin disable differ. Never translate unsupported selections into ignored slugs, fake toggles, provider substitution or global personal-settings edits. Replace the unused slug shape through a reviewed clean contract when a resolver exists; add no compatibility shim or converter here.
4. **Preserve identity and ownership.** Retain provider family, native ID, source/scope and owning plugin. A same-name skill is not necessarily the same path/source, and a server name differs from endpoint identity. Correlate owned plugin/MCP/skill records. Inventory distinguishes configured, installed, loaded, refused and unknown observations without credentials/account metadata. Cross-provider names do not establish identity equivalence.
5. **Start fresh when capability policy changes.** Preserve selected policy across ordinary turns and repairs. A changed policy requires a fresh provider session and explicit history disposition; resuming old context cannot imply prior instructions/tools vanished. Native reload/per-turn behavior may support other designs, but needs separate qualification and approval. Structured decisions/repairs need explicit equivalent scope before promising node-level parity.
6. **Keep Ollama tool-free**, retaining its existing fresh-session and tool-call refusal contract.

Available does not mean automatically invoked. Memory generation, hooks, notification programs and child agents can cause local effects or provider spending. A future implementation must disclose actual scope and preserve configured choices. Discovery must not trigger those effects as a health test.

## Limitations before implementation promises

Neither current adapter substantiates complete GraphGoblin-only plugin exclusion. Codex's generated disabled-plugin field is not wired into GraphGoblin's SDK 0.160.0 execution path; retained type/source evidence describes that narrower boundary, not every possible SDK/raw-config mechanism. This packet does not establish the protocol field's stability. Documented plugin inventory remains under development. `selectedCapabilityRoots` is not evidence of a generic profile resolver. Claude's retained root and agents help both advertise `--setting-sources`. Parser acceptance, safe-mode interaction and runtime effects remain unqualified; there is no retained-help discrepancy. Synced/managed plugin behavior and non-mutating per-item selection remain unqualified.

Help/schema do not prove tool registration, runtime suppression, entitlement, descendant enforcement or resume behavior. Claude persisted-goal parity is unqualified; per-item skills/hooks/instructions remain limited. Keep the [unresolved list](../research/2026-12-04-harness-controls/README.md#unresolved-supported-interface-questions) explicit. Return required unavailable controls to the owner with concrete alternatives/consequences. Missing evidence is inconclusive, not permission to narrow requirements.

Claude's documented [`skillOverrides` selector](https://code.claude.com/docs/en/skills#override-skill-visibility-from-settings) provides name-based visibility states for non-plugin skills, including `off`; it is not absent merely because installed behavior is unqualified. The matrix retains its alias/plugin limits and [settings precedence](https://code.claude.com/docs/en/settings#settings-precedence). Documented [`--settings` session input](https://code.claude.com/docs/en/cli-reference) does not override managed policy. No installed enforcement, safe-mode interaction or resume behavior is established, and this research applies no settings.

[Retained help declarations](../research/2026-12-04-harness-controls/help-surfaces.v1.json), [schema descriptions](../research/2026-12-04-harness-controls/schema-description-evidence.v1.json) and [SDK/repository excerpts](../research/2026-12-04-harness-controls/repository-evidence.v1.json) distinguish advertised interfaces, protocol declarations, source observations and historical reports. `--restricted` help, plugin component-inventory help, hook-trust bypass and under-development skill-discovery controls are recorded without claiming execution or adopting them.

## Alternatives and consequences

- **Keep current restrictions.** Implemented and separately qualified; they remain active until an approved change lands. They do not satisfy configured defaults across both harnesses.
- **Edit personal configuration or copy a separate home.** Can simulate selection but changes ordinary behavior, can lose auth/trust/managed policy and can copy sensitive state. It is unsuitable as a node-local control. No such change is made here.
- **Adopt app-server or another SDK.** Richer fields may help, but schema presence does not establish stable support. Changing transport/runtime affects process, cancellation, session and authority contracts and needs its own evidence and approved plan. No replacement is selected.
- **Offer qualified controls and explain gaps.** Proposed route: accurate repeatable/inspectable behavior, with some requirements blocked pending provider support or owner decision.

If accepted and implemented, this would supersede ADR-0063/0067 isolation/default clauses only in the explicitly delivered scope. ADR-0072's plugin packaging, draft-only authoring, portable skill guidance, typed API and credential boundaries remain. Any loading-assumption change needs documentation in that implementation; inheritance authorizes neither publishing nor recursive runs. Merging this proposed research record supersedes no accepted ADR.

No schema migration, owner-store edit, cutover, plugin install, deployment or diagram boundary change is included. Independent review/QA of the proposal does not replace the owner's policy/architecture decision.
