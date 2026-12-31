# ADR-0100 - Harness fallback for inference steps

Date: 2026-12-31. Status: Accepted. The owner approved the harness fallback bolt
([#906](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/906)) with the rest of the tool access
delivery planned on [#654](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/654) on
2026-12-31. The delivery's review route is recorded in its
[delivery note](../delivery/2026-12-31-654-tool-access-review-route.md). Review, QA, CI and merge
are separate evidence; this ADR claims none of them complete.

## Context

An inference step names one harness. When that harness cannot start the turn, because the
subscription is out of quota, the CLI is signed out or missing, the installed CLI is incompatible
or the model is unavailable, the run fails, and nothing happens until the owner resumes it. The
existing rule is that GraphGoblin never substitutes another model or harness on its own
([ADR-0041](ADR-0041-runs-pin-immutable-definitions.md), [ADR-0055](ADR-0055-explicit-missing-session-recovery.md)
and the quota rule in [06](../06-harness-integration.md#execution-cutoff-audit-243-adr-0047)).
Owners who run unattended loops asked for a declared alternative: when the primary is unavailable,
try another harness they chose.

Two constraints shape the design. A provider conversation cannot move between harnesses or
models, so a fallback can only start a fresh session. And a turn that may already have run a
command, changed a file or called a tool must never be sent again elsewhere, because that could
repeat an external effect; the submission and recovery rules of #244 and ADR-0045 exist to prevent
exactly that.

## Decision

### Contract

An inference step may carry `fallback`: one to three ordered entries `{ harness, model?, effort? }`.
Each entry's model and effort inherit within that entry's harness from the loop, owner and process
defaults, exactly as the step's own would; the step's own model and effort are not inherited by
its entries. Static validation (`fallbackPolicyIssues` in `packages/contracts/src/nodes.ts`)
requires:

- **A fresh session.** `session.policy` must be `fresh`; a resumed conversation cannot move to
  another model.
- **No repeats.** No entry may repeat the harness and model of the primary or of an earlier entry.
  The contract compares the authored values; the API also compares them after model inheritance
  (`fallbackDuplicateIssues` in `packages/domain/src/model-resolution.ts`). An entry such as
  `{ harness: 'codex' }` that inherits the model the step names explicitly is the authoring issue
  `FALLBACK_DUPLICATE`, an error that blocks publication, and a manual or Chat start checks it
  against the defaults the run would pin (422 `FALLBACK_INVALID`, or 409 `CHAT_NOT_READY`).
- **The same policy checks.** Each entry on another harness must pass that harness's static policy
  for the step's harness options, tool access and instructions. Claude and Ollama refuse raw
  `configOverrides`, so Codex raw overrides stay valid only when every harness in the chain is
  Codex. An Ollama entry has no configured tools, so the step's `tools.configured` does not concern
  it, but selected MCP servers and instructions refuse it.

Because a step can inherit its server selection from the loop, the API adds a definition-level
check (`toolAccessIssues` in `packages/domain/src/tool-access.ts`): an Ollama entry of a step that
selects servers, directly or through the loop's `settings.tools.mcpServers`, is a
`TOOL_ACCESS_UNSUPPORTED` error at `config.fallback.<n>.harness`. A draft save reports it,
validation and publication block on it and a manual start refuses it (422 `TOOL_ACCESS_INVALID`).
A run that still reaches such an entry fails `EVALUATION_INVALID_CONFIGURATION` with
`details.code: TOOL_ACCESS_UNSUPPORTED` before calling Ollama.

### When the chain moves to the next entry

An attempt moves to the next entry only when all of these hold:

1. Its failure is provider unavailability: `HARNESS_QUOTA_EXHAUSTED`, `HARNESS_NOT_AUTHENTICATED` or
   `HARNESS_NOT_INSTALLED` (including a harness that is not configured on the gateway);
   `HARNESS_TURN_FAILED` whose `details.adapterCode` is `HARNESS_CLI_INCOMPATIBLE` or
   `HARNESS_MODEL_UNAVAILABLE`; or a model resolution that fails `EVALUATION_UNAVAILABLE` with
   `details.code` `MODEL_UNAVAILABLE`. A disabled model (`MODEL_DISABLED`) does not qualify.
2. The turn showed no item that could be an effect. Message, reasoning and error items cannot
   act, and neither can an item its adapter marks `inert` (`HarnessItem.inert`): the adapter
   asserts it performs no action. The inert items today are Claude's launch and policy evidence,
   Claude's `StructuredOutput` carrier and Codex plan updates (`todo_list`). A command, file
   change, tool call, search or any other item keeps the failure on that harness, including a
   Claude inherited hook or plugin installation (reported with `--include-hook-events`, also when
   the record arrives after the `result` record, which leaves the completed outcome unchanged) and
   a Codex item that started (`item.started` or `item.updated`) and never completed: the Codex
   adapter reports such an item once, with status `running`, as soon as Codex first reports it.
   The guard sees only what the harness reports (see the limitations below).
3. The turn is the step's authored task. Schema repairs and continuations never fall back, and
   once the turn has answered, anything that fails afterwards (schema mismatch, repair, output
   transform) stays on that harness.
4. Nothing timed out or was cancelled, and no recording or acceptance fault occurred.

A provider that accepted the turn and then refused it for quota or sign-in, with no effect item,
qualifies: it did no work. The failure code decides, not the submission record. A real Codex quota
refusal arrives after `turn.started`, so the turn is journalled `submitted` and the failure
`delivery-uncertain`; its code stays `HARNESS_QUOTA_EXHAUSTED`, so it falls back. A Claude quota
or sign-in refusal reported during the turn falls back the same way. Only a generic failure that
is classified `HARNESS_DELIVERY_UNCERTAIN` stays on its harness, as do a transport failure, a
timeout, a cancel, an unsupported policy or invalid configuration, and an argument refusal.

### Execution and evidence

The fallback attempt runs in the same node attempt and logical visit with the same rendered prompt
and instructions, on a fresh session. Its tool access is resolved for its own harness: the step's
`tools.configured`, else the loop's and the owner's choice for that harness, else `inherit`, with
the same server selection. It records its own `harness.turn` carrying `fallbackIndex` (the entry's
zero-based position in `fallback`), so a retry, continuation or repair stays bound to that entry.
Same-session schema repair runs on the fallback's session.

Before each switch the run records `harness.fallback` with the visit, the reason, `from` (the
failed attempt's harness, model and effort), `to` (the next entry's resolved harness, model and
effort) and `fallbackIndex`. If the next entry's model or effort does not resolve, the switch is
recorded with its authored values and the resolution failure ends the chain unless that failure
itself qualifies. `harness.usage` names the harness and model that consumed the usage, so a step
that used two harnesses attributes each. When a chain that switched at least once fails, the run
failure's `details.fallback` lists every attempt in order with its harness, model, effort and code;
the failure's own code is the last attempt's.

The step's `timeoutSeconds` is one watchdog over the whole chain, not a budget per entry. A
timeout ends the chain with `INFERENCE_TIMEOUT`.

### Readiness

Validation, publication and manual starts (including native Chat admission) probe every harness
in a step's chain, in order. A step passes readiness when some harness in the chain is ready and
every unready harness before it is in a state whose turn refusal would fall back: `cli-missing`,
`cli-incompatible`, `auth` or `quota`. A `transport` or `unknown` state, or an entry that was not
probed, still blocks when it comes before the first ready harness, because the turn would try it
first and its failure would not move on. The readiness warnings of the entries admitted past and of
the backups after the first ready harness are suppressed. Each entry's own model and effort must
still resolve, and an unsupported effort on a ready Claude entry is still an error.

### Resume and recovery

These rules apply after a crash and after an explicit Resume.

- A `harness.fallback` event settles the refused attempt: recovery never continues it.
- A recovered turn always resumes on the entry that recorded it, also after an explicit
  fresh-session choice. A refused schema repair or continuation is sent again on that entry and its
  session, and a turn that may have reached the provider (delivery uncertain or accepted) is
  continued there with the continuation prompt. Neither falls back further.
- An authored task that definitely did not reach its provider restarts where the visit starts: at
  the entry a fresh-session choice names, when there is one, otherwise at the step's own harness.
  It keeps its recorded turn identity only when it belongs to that entry. The chain can fall back
  again from there, so a primary whose quota has returned is used again.
- A missing session on a fallback entry, which can arise only when continuing or repairing that
  entry's own turn, records the entry as `failure.missingSession.fallbackIndex`.
  `POST /runs/{id}/recover-session` then checks that entry's harness, and the fresh visit starts on
  that entry. The fresh session's model and effort apply to that entry only.
- The definition is pinned, so a recorded turn or fresh-session choice that names a fallback entry
  the step does not have is damaged history and fails the visit with `INTERNAL_ERROR`; no entry is
  guessed.

### Known limitations

- **Session rows are overwritten.** `harness_sessions` is keyed by run, node and attempt, so the
  fallback attempt's row replaces the row the refused attempt wrote. The event log keeps both
  attempts (`harness.turn`, `harness.session`, `harness.fallback`). Keying the row by harness as
  well needs a schema migration and was not done.
- **The guard sees only reported items.** Codex's `exec --experimental-json` stream reports
  nothing about configured hooks, so in an `inherit` turn the guard cannot see what a Codex hook
  did. A Claude `SessionEnd` hook runs when the CLI shuts down, after the outcome is decided
  (including a failure that then falls back), and emits no record (measured on Claude Code
  2.1.358), so it is invisible too.
- **Claude hooks that run before the model call block fallback.** A user or plugin `SessionStart`
  or `UserPromptSubmit` hook reports its item before the model is called, so with such a hook
  configured every Claude quota or sign-in refusal during the turn is ineligible for fallback. This
  errs on the safe side, but a Claude primary with such hooks effectively never falls back on quota.
- Structured judgments (LLM routes, output-transform and coerce repairs) have no fallback; they
  remain one completion on their own provider.

## Alternatives

- **Fall back on any failure.** Rejected: a transport failure or uncertain delivery may already have
  run the task, and a second harness could repeat its effects.
- **Fall back after effects when the effect looks idempotent.** Rejected: GraphGoblin cannot tell
  whether a command or tool call is safe to repeat.
- **Carry the conversation to the fallback.** Not possible across harnesses or models; the contract
  requires a fresh session instead.
- **A loop-wide or gateway-wide fallback, or automatic substitution.** Rejected: an explicit,
  ordered list on the step keeps the behaviour visible in the definition and pinned with the run,
  and each entry is validated against that step's options, tools and instructions.
- **Modelling fallback with decision routes on failure.** Rejected by ADR-0006: there are no error
  ports, and resiliency stays in the engine.
- **A timeout per entry.** Not chosen: one step watchdog keeps the authored bound meaningful.

## Consequences

A step can name up to three alternatives, and an unattended loop keeps running when its primary
harness is unavailable before doing any work. Without `fallback` nothing changes: the step fails as before
and the "no substitution" rule stands. The native Chat seed has no fallback; an owner can add one
to its inference step.

Model and harness identity stay explicit in the record: every attempt that reaches its harness has
its own turn event, and its own session event once a session starts, each switch has a `harness.fallback` event, usage is attributed per harness and model, and
a final failure lists every attempt. The run inspector's timeline shows each switch as
"<node>: <harness> unavailable (<reason>), trying <harness>".

No database migration is needed: the new fields are optional in the current definition format and
the new events join the existing event log. Contract, engine
(`packages/engine/src/handlers/inference-fallback.test.ts`) and API tests cover the trigger,
evidence, readiness and recovery rules; no live provider fallback turn is part of this ADR's evidence.
