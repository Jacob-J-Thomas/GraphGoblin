# ADR-0095 - Inactive trigger entries and saved task invocations

Date: 2026-12-04. Status: Accepted within the owner-approved #717 plan; delivery and independent verification gates remain.

Refines the single-trigger restriction and generic-start input rule of [ADR-0065](ADR-0065-native-chat-system-loops-and-device-pairing.md). Its ownership, device authorization, manual audio admission and response-envelope rules remain. The separate canonical-template and Add device changes belong to #718/#685.

## Context

The owner approved #717 on 2026-12-03 and the D5 scheduled-task context boundary on 2026-11-30. A Goblin's one editable governing loop needs all supported entry kinds while manual chat works immediately. Requiring a dummy cron expression, event name or probe would create accidental runnable behavior. A result's originating conversation must not silently become its inference history.

## Decision

Keep exactly one manual `chat-input` entry with its existing canonical input schema and UI/API exposure. New system-chat definitions also contain inactive `chat-cron`, `chat-webhook`, `chat-event` and `chat-poll` entries. Each enters the ordinary response workflow, preserving the canonical `chatResponse` schema and caller-only response envelope. Audio normalization remains exclusive to the manual input path.

For a loop with a system-chat binding, the native engine validates the actual exit result for both manual and automatic entries. A success exit, or any exit carrying a payload, must return the canonical reply envelope. A missing or malformed reply fails with nonresumable `OUTPUT_SCHEMA_MISMATCH` and `run.failed` before the exit's completion append (`run.finished`) or return delivery; no malformed value is included in the failure. Quiet failure exits without a payload remain allowed. The binding, not interior node names or topology, selects this guard; custom workflows and unbound loops retain their existing boundaries.

All nonmanual trigger kinds accept `enabled: false`. Inactive configuration may omit runnable fields; supplied fields must still satisfy their field schemas and ordinary graph/source validation. Setting `enabled: true`, or omitting it, requires the complete configured contract. Existing defaults, including webhook None authentication, JSON body and constant event metadata, retain their ordinary meaning. An inactive webhook does not synthesize those defaults. Complete configured entries retain their enabled checkbox; the editor also exposes explicit inactive choices for unfinished entries.

Only active entries are registered centrally. Inactive cron entries create no schedule row, inactive webhooks create no endpoint, inactive polls create no in-memory target, and inactive events are ineligible for intake. Publication disables older schedule/endpoint rows and replaces the loop's poll targets. Historical rows remain readable. Re-arming a published version retains existing identities and cron times; cron skip/run-once/run-each behavior is unchanged. The public run manager also refuses direct starts of inactive entries.

A cron entry may persist `scheduledTask` containing:

- `task`: stable ULID `id`, nonblank saved `instructions`, JSON `inputs` and explicit `contextReferences`.
- Optional `resultDestination` and `provenance`, separate from `task`. A conversation ID here is routing/audit metadata, with no provider-session or message-list field.

At admission the manager copies this snapshot from the pinned entry into `invocation.scheduledTask`. Callers cannot substitute a different snapshot. SQLite system-loop admission independently checks the selected active pinned trigger and exact task metadata. Automated replay retains its source's admitted payload and task identity; manual/audio replay keeps its existing canonical input and metadata checks.

The seeded prompt selects manual conversation input only for a manual invocation. Automatic invocations render saved task instructions/inputs and explicit references, or their ordinary trigger payload when no task is configured. It excludes result/provenance metadata. An explicit reference describes context for the owning loop to retrieve; it grants no access and performs no retrieval by itself. The loop's ordinary scripts, tools, context selection and inference session policy determine current-source, prior-result, preference and selected-history use. Origin-chat edits do not change saved task meaning. Intentional edits affect subsequent published invocations, while admitted runs keep their frozen snapshot.

## Alternatives and consequences

Dummy runnable configurations were rejected because they can arm before the user has supplied intent. A second client-side scheduler was rejected because the gateway already owns trigger execution. Automatically resuming the origin's provider session was rejected because delivery location is independent of inference context. Restricting all automatic input to the manual chat schema was rejected because it cannot represent a cron fire or external event honestly.

This adds no package, port, transport or process boundary. The execution diagram and its [reading notes](../diagrams/README.md#3-how-a-run-executes) cover active-entry admission, frozen task meaning and bound reply validation before completion. Definitions and threads retain their current formats: optional fields and inactive entries are additive, existing default-enabled configured entries remain valid, and no data migration or owner-store rewrite is needed. Existing edited system loops are preserved; automatic provisioning/replacement from a canonical template belongs to #718.

This bolt supplies the invocation contract and central trigger behavior. It does not implement conversational schedule authoring (#703), the schedules panel (#704), a durable task/result store or origin-chat result delivery (#719), or device pairing/provisioning. Routing metadata is not evidence that results have been delivered. The accepted Create Goblin/Add device product model remains the criterion for those later bolts.
