# Architecture decision records

One file per decision. Status is Accepted unless stated. Supersede by adding a new ADR and linking both ways.

[ADR-0069: Windows lock process identity](ADR-0069-windows-lock-process-identity.md) records safe
reclamation after PID reuse and shared launcher/API ownership checks.

| ADR                                                      | Title                                                                                          |
| -------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| [0001](ADR-0001-typescript-monorepo.md)                  | TypeScript monorepo for backend, frontend, and MCP server                                      |
| [0002](ADR-0002-own-the-executor.md)                     | Own the loop executor; LangGraph.js is the recorded alternative                                |
| [0003](ADR-0003-sqlite-drizzle.md)                       | SQLite with Drizzle for 1.0, Postgres for hosting                                              |
| [0004](ADR-0004-rest-commands-sse-state.md)              | REST for commands, SSE event stream for run state                                              |
| [0005](ADR-0005-codex-only-for-1-0.md)                   | Codex is the only harness in 1.0; Claude Code and LiteLLM after                                |
| [0006](ADR-0006-no-error-ports.md)                       | No error ports; resiliency lives in the engine                                                 |
| [0007](ADR-0007-parallel-runs.md)                        | Triggered runs execute in parallel                                                             |
| [0008](ADR-0008-runs-pin-versions.md)                    | Runs pin a loop version; new runs follow the latest published version                          |
| [0009](ADR-0009-subloops-by-reference.md)                | Subloops reference loops by id                                                                 |
| [0010](ADR-0010-exit-return-channels.md)                 | Exit nodes declare a return mapping and return channels                                        |
| [0011](ADR-0011-harnesses-external-subscription-auth.md) | Harnesses are external engines; Codex uses the machine's subscription login                    |
| [0012](ADR-0012-no-budget-enforcement.md)                | No budget or cost enforcement                                                                  |
| [0013](ADR-0013-context-thread-shape.md)                 | Context thread shape (Draft, implemented to unblock M1, to be confirmed)                       |
| [0014](ADR-0014-packages-at-real-boundaries.md)          | Packages only at real boundaries; one infrastructure package; source resolution in development |
| [0015](ADR-0015-wp-d2-open-questions.md)                 | Visit cap under `maxIterations`, draft conflicts with `If-Match`, and the first API key        |
| [0016](ADR-0016-api-key-scope-delegation.md)             | API keys may delegate only their own scopes                                                    |
| [0017](ADR-0017-design-tokens-and-web-components.md)     | Two-tier design tokens and the web component structure                                         |
| [0018](ADR-0018-model-catalog-source.md)                 | Harness model metadata is managed; enabled is an owner preference                              |
| [0019](ADR-0019-inference-node-harness.md)               | Harness is chosen on inference nodes only                                                      |
| [0020](ADR-0020-clean-design-until-release.md)           | Clean design over backward compatibility until release                                         |
| [0021](ADR-0021-classifier-model-catalog.md)             | Separate owner classifier catalog, HTTP Choice protocol, and runtime registry                  |
| [0022](ADR-0022-explicit-decision-evaluation.md)         | Explicit decision kinds, harness-scoped defaults and offline format conversion                 |
| [0023](ADR-0023-installed-claude-code.md)                | Owner-installed Claude Code CLI as a native-Windows inference harness                          |
| [0024](ADR-0024-github-trigger-admission.md)             | Body-signed webhooks, durable admission and bounded poll items                                 |
| [0025](ADR-0025-answer-primitives.md)                    | Noul, Choice and Score answers with existing context preserved                                 |
| [0026](ADR-0026-exit-primitives-and-format-three.md)     | Shared exit answer primitives and one offline format-3 cutover                                 |
| [0027](ADR-0027-bundled-template-instances.md)           | Bundled templates, atomic draft instances and API-owned integration authority                  |
| [0028](ADR-0028-editable-template-starting-points.md)    | Editable starting-point drafts with optional configured repository automation                  |
| [0029](ADR-0029-no-billing-in-the-product.md)            | No billing policy; Claude uses technical readiness and owner switches                          |
| [0030](ADR-0030-templates-are-starting-points.md)        | Templates are starting points; one-action gallery; instance retirement in #165                 |
| [0031](ADR-0031-mounted-context-tabs.md)                 | Mounted Context tabs in node forms                                                             |
| [0032](ADR-0032-section-json-editing.md)                 | Explicit schema-validated section JSON with session-held text                                  |
| [0033](ADR-0033-loop-deletion-removes-runs.md)           | Loop deletion atomically removes its runs and dependent history                                |
| [0035](ADR-0035-evaluator-specific-decisions.md)         | Evaluator-specific decisions, factual observations and format 4                                |

[ADR-0036: Decision gates and terminal exits](ADR-0036-decision-gates-terminal-exits.md) supersedes earlier exit loop-back rules.

[ADR-0037: Webhook acknowledgement](ADR-0037-webhook-acknowledgement.md) supersedes ADR-0024's public response and preset-filter rules; T4 has a bounded admission checkpoint and continuation.

[ADR-0038: Downstream payload checks](ADR-0038-downstream-payload-checks.md) removes trigger filters and requires version-bound review of stored filter graphs.

[ADR-0041: Runs pin an immutable definition, drafts included](ADR-0041-runs-pin-immutable-definitions.md) supersedes ADR-0008's draft-run gap: draft runs pin a frozen snapshot, and inherited model defaults are pinned at start.

[ADR-0042: Explicit resets replace pre-1.0 conversion](ADR-0042-explicit-resets-replace-conversion.md) retires historical conversion; unsupported stores, imports and device drafts refuse, and `--reset` is the explicit fresh start. It supersedes the conversion mechanics of ADR-0039 and, for format changes, ADR-0020's one-off migrations.

[ADR-0043: Bounded durable webhook return delivery](ADR-0043-bounded-webhook-return-delivery.md) records identity, ambiguity, finite recovery and independent delivery outcomes.

[ADR-0044: Loops compose only as awaited subloops](ADR-0044-awaited-subloops.md) supersedes ADR-0010's `event` channel: child wakes are bound to the observed park, a child returns its configured output or none, child execution failures and cancellations follow the inline rules, and exit-to-Event chaining is retired while external Event intake stays.

[ADR-0046: Atomic child admission](ADR-0046-atomic-child-admission.md) proposes committing the child's run, thread and first event with its parent's child link, so recovery never creates a second child for an interrupted visit (#320).
[ADR-0045: Inherited session IDs do not establish authored-task acceptance](ADR-0045-inference-inherited-session-recovery.md) records D-022: uncertain authored work cannot continue an inherited conversation without acceptance evidence.

[ADR-0047: Visible execution limits and explicit unlimited mode](ADR-0047-visible-execution-limits.md) records pinned node-visit and run-deadline limits and their visible controls.

[ADR-0048: Targeted durable Event admission](ADR-0048-targeted-event-admission.md) records a single explicit recipient, receipt-before-acknowledgement, recipient-scoped keys and bounded payload nesting.

[ADR-0050: Bound SSE replay and slow-consumer buffering](ADR-0050-bounded-sse-replay.md) records paged durable catch-up, bounded live queues, backpressure and typed stream recovery, the bounded browser history window, and bounded, coalesced reads while the inspector follows a run live.

[ADR-0058: Node 22.22.2 floor for development and gates](ADR-0058-node-22-patch-floor-for-development.md) amends ADR-0040's `^22` range: pnpm refuses an older Node 22, while the built app still needs only major 22.

[ADR-0057: Observe execution outcome and durable finalization separately](ADR-0057-execution-and-delivery-finalization.md) exposes the existing finalization marker as `finalizedAt` and extends the stream completion rule to wait for it, so readers tell execution end apart from delivery pending, delivered and failed.

[ADR-0059: Uncertain script recovery](ADR-0059-uncertain-script-recovery.md) records dispatch provenance, explicit retry consent and authoritative resumed observation (#321).

[ADR-0062: Stored data is corrected by hand before 1.0](ADR-0062-stored-data-corrected-by-hand-before-1.0.md) supersedes ADR-0020's one-off-migration sentence for stored content: no automatic data migrations; the CHANGELOG upgrade note names the hand fix, and Drizzle migrations remain for schema changes only (#205).
[ADR-0063: Loop turns run without the machine's personal extensions](ADR-0063-loop-turns-without-personal-extensions.md) records the original isolation defaults and what a turn still inherits (#423); [ADR-0067](ADR-0067-codex-inherits-configured-plugins.md) supersedes its Codex plugin-off default.

[ADR-0064: Windows desktop and taskbar launcher](ADR-0064-windows-desktop-launcher.md) records gateway readiness and identity, actual SQLite-file ownership, native shortcut/window relaunch identity and unchanged deliberate shutdown (#276, #325).

[ADR-0065: Native Chat through protected system loops and paired device audiences](ADR-0065-native-chat-system-loops-and-device-pairing.md) records native turn admission, editable guarded workflows, independent device-loop snapshots, scoped enrollment/revocation, read-only acknowledgement recovery and workflow-configured audio (#443).

[ADR-0066: Native Ollama inference and capability-bound model discovery](ADR-0066-native-ollama-and-model-discovery.md) records a gateway-wide saved connection, immediate/five-minute/manual discovery, exact model/control metadata, preference-preserving availability and fresh tool-free inference without fabricated provider sessions (#443).

[ADR-0067: Codex loop turns inherit configured plugins](ADR-0067-codex-inherits-configured-plugins.md) supersedes ADR-0063's Codex plugin-off default, keeps standalone MCP discovery separate, and records the accepted familiar-default D2 policy and CLI diagnostics limit (#439, #442).

[ADR-0072: Local Claude Code loop plugin](ADR-0072-claude-code-loop-plugin.md) records the Claude-native local artifact, stdio draft authoring and gateway authorization boundaries (#455).

[ADR-0073: Transactional loop-name uniqueness](ADR-0073-transactional-loop-names.md) records owner-scoped comparison, copy suggestions, write serialization and explicit repair for existing duplicates (#209).

[ADR-0075 — Repair references in the current loop's node state](ADR-0075-node-id-reference-repair.md) records the repair and publication boundaries for node-ID changes (#273).

[ADR-0076 — Canvas-only connection authoring](ADR-0076-canvas-only-connection-authoring.md) records the owner decision that connections are authored only on the canvas, that changing one means removing it and drawing it again, and the keyboard connection-creation path it removes (#207).

[ADR-0077 — Explicit Space cards for loops stacked in one spot](ADR-0077-explicit-space-cards.md) records the owner decision that a loop whose cards all sit in one spot is spaced only by an explicit, undoable action that writes node positions alone, and the rejected implicit layout and preview (#208).

[ADR-0078 — Stationary history controls and a one-owner connection banner](ADR-0078-stationary-history-controls.md) records the fixed leading Undo and Redo slot, their non-moving press, and the loaded editor owning the one connection banner under its toolbar, with the baseline causes and the shell fallback for every other state (#208).

[ADR-0079 - Refuse malformed poll dedupe keys before lookup](ADR-0079-poll-dedupe-key-identities.md) refines D-020 for exact poll identities and candidate-local refusal (#361).

[ADR-0080 - Authored failures and private run diagnostics](ADR-0080-run-failure-diagnostics.md) defines the mutation operation identity, Exit evaluation failure, and the public failure projection (#381, #414).

[ADR-0081 - Bounded private logs for the Windows launcher's gateway](ADR-0081-bounded-windows-launcher-logs.md) records the in-gateway bounded writer, the guarded entry, one owner per private physical log root, the coordinated cutover and closed launcher outcomes (#438).

[ADR-0082 - Per-user macOS Finder and Dock launcher](ADR-0082-macos-finder-dock-launcher.md) records saved native runtime inputs, detached lifetime, conservative admission, AppKit presentation, receipt-bound atomic installation and the shared managed-log writer (#456).

[ADR-0083 - Native Swift coverage for the macOS launcher](ADR-0083-swift-native-coverage.md) sets the 90% line and region policy, preserves the V8 gates, and records the complete historical hosted verification on CI13 (#456). The owner's 2026-11-27 rework (#642) removed the original approval's separate requirement for explicit branch-outcome tests; ordinary tests must still establish real outcomes and invariants.

[ADR-0084 - Independent CI lanes behind a fail-closed Gates check](ADR-0084-independent-ci-lanes-behind-gates.md) runs repository checks and serial coverage as independent jobs behind the always-evaluated `Gates` aggregate, which passes only when both succeed (#488).

[ADR-0085 - Refuse secret-bearing Windows launcher overrides](ADR-0085-refuse-launcher-secret-overrides.md) rejects explicit master-key and Jev seed-key overrides before configuration persistence or launcher actions, without printing their values (#437).

[ADR-0086 - Windows launcher helpers own a private job](ADR-0086-windows-helper-job-lifetime.md) starts each read-only launcher helper in its own kill-on-close job assigned at creation, drains its stdout and stderr pipes to EOF within one monotonic work deadline, and terminates only that job on failure within a two-second cleanup allowance (#459). Status: selected under delegated coordinator authority (D160); the consolidated owner review, and any rework it requests, remain pending. [ADR-0090](ADR-0090-windows-launcher-warm-discovery.md) supersedes only its warm-click refusal; its job, pipe, deadline and cleanup decisions still apply to every helper that runs. [ADR-0092](ADR-0092-configured-windows-helper-allowance.md) replaces only its fixed 15-second cold-check and retry caps.

[ADR-0087 - Shorten the pinned Codex SDK schema-directory prefix](ADR-0087-short-codex-schema-temp-prefix.md) extends the existing managed SDK patch with a shorter native `mkdtemp` prefix, retaining schema enforcement and cleanup at the measured Windows temp-root boundary (#363).

[ADR-0089 - Bound optional Claude start-refusal diagnosis](ADR-0089-bounded-claude-refusal-diagnosis.md) gives post-refusal metadata a private monotonic deadline, retaining timely facts and returning the known refusal with unknown cause when optional diagnosis expires (#364).

[ADR-0090 - Windows launcher warm discovery through an enrolled launch identity](ADR-0090-windows-launcher-warm-discovery.md) publishes a versioned launch digest on `/healthz`, enrolls it once through the staged installer, reuses a matching gateway without locks, helpers or startup files, and keeps the store/port mutexes and helper containment for cold start only; it refines ADR-0064 and supersedes ADR-0086's warm-click refusal (#566, #544).

[ADR-0091 - Bounded startup ownership cleanup](ADR-0091-bounded-startup-ownership-cleanup.md) keeps the original startup failure first in a tagged cleanup error, retains both store leases after an unconfirmed SQLite close, removes a failed lock record once only with handle-identity or exact-record proof, and lets a Windows release keep its main lock only for a verified live successor (#542, #537, #560).

[ADR-0092 - Configured Windows helper allowance and measured helper diagnostics](ADR-0092-configured-windows-helper-allowance.md) gives a cold click's enrollment and ownership checks `max(15, StartupTimeoutSeconds)` seconds each and uses that allowance as the held-store retry cap inside the shared release window, keeps the installer enrollment at 15 seconds, adds the stage, outcome, measured time, allowance and byte counts (never helper output) to helper failures, and notes slow successful checks in `launcher.log`; it supersedes ADR-0086's fixed 15-second caps (#458, #460). Status: accepted under the owner's 2026-11-28 instruction to integrate PR #460 into #612.

[ADR-0094 - Configured off-turn dictation](ADR-0094-configured-off-turn-dictation.md) records the owner's decision that Chat offers Voice message (the default) or Dictation from Settings, and that the gateway transcribes dictation outside a chat turn with the configured Chat transcription, on the gateway or the chosen cloud provider and never browser speech recognition, into editable text that only an explicit Send admits (#623). Status: product decision accepted by the owner on 2026-11-27; implementation, QA, review and merge are separate.
