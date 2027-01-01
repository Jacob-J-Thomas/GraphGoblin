# 07 - API, streaming, and MCP

The public `/healthz` JSON body remains `{status: "ok"}`. Its response headers also publish
`X-GraphGoblin-Instance` (an opaque non-secret runtime/configuration fingerprint),
`X-GraphGoblin-Launch-Identity` (`v1:` and a SHA-256 of the effective non-secret launch
settings, independent of the Node runtime and build), `X-GraphGoblin-Pid` and
`X-GraphGoblin-Phase`. The gateway computes both digests once at startup, from one observation of
its store and serving paths. The optional Windows launcher reuses a running gateway whose launch
identity equals the one its installer enrolled, checks the built `/app/` shell before opening its
PWA (a definite `/app/` 404 or 410 is refused at once), and after its own cold start also
requires the expected full fingerprint and PID. These headers identify local configuration; they are not
authentication and disclose no raw paths, database URLs or credentials. See
[ADR-0064](decisions/ADR-0064-windows-desktop-launcher.md) and
[ADR-0090](decisions/ADR-0090-windows-launcher-warm-discovery.md).

## Principles (Decided)

- Every capability is an HTTP endpoint first. The web app and the MCP server consume the same API through the generated client.
- Zod schemas in `contracts` define request and response bodies. Fastify validates with them and emits OpenAPI 3.1 at `/openapi.json`.
- Commands are REST. State is a snapshot plus an event stream.

## REST surface (Decided)

```
Loops
  GET    /loops                         list
  POST   /loops                         create with an initial draft version
  GET    /loops/{id}                    loop with current published version and draft
  PUT    /loops/{id}/draft              save draft definition (validated, may be unpublishable; If-Match)
  POST   /loops/{id}/publish            validate and freeze draft as a new version
  GET    /loops/{id}/versions           version history: published versions and the draft (no draft snapshots)
  GET    /loops/{id}/versions/{vid}     one version, draft or draft snapshot, with its definition (a run's versionId)
  GET    /loops/{id}/export             definition as JSON for committing to a repo
  POST   /loops/import                  create or update from exported JSON
  DELETE /loops/{id}                    delete loop, versions, drafts, triggers and all run history; 204, 404 or 409

Runs
  POST   /loops/{id}/runs               start a run from a manual trigger; body: { triggerNodeId?, input?, return?: ReturnChannel[], versionId?, allowDraft? }; 202 { run } with its pin
  GET    /runs                          owner-scoped list with run/template filters and a stable nextCursor
  GET    /runs/{id}                     snapshot: pinned definition, status, current node, iteration, waiting spec, result, failure
  GET    /runs/{id}/thread              current context thread projection
  GET    /runs/{id}/events?after=N      page of events; with Accept: text/event-stream, a live tail
  POST   /runs/{id}/cancel | pause
  POST   /runs/{id}/resume              body: { observedSeq, retryUncertainScript?: true }; same run ID, typed eligibility refusal
  POST   /runs/{id}/input               body: { waitId, input }; observed identity and inputSchema validated
  POST   /runs/{id}/signals/{name}      body: { waitId, payload? }; deliver to the observed wait
  POST   /runs/{id}/replay              fork a new run at a node; body: { nodeId, observedSeq, retryUncertainScript?: true }; 202 { run }; typed eligibility refusal (ADR-0061)

Triggers and events
  POST   /triggers/cron/preview         next cron slots without saving or arming; loops:read
  POST   /hooks/{endpointToken}         webhook receiver (None or HMAC; JSON/text/bytes); 202 {accepted:true} after atomic receipt claim, asynchronous dispatch (1 MiB, rate limit; 422 WEBHOOK_PAYLOAD_TOO_DEEP above nesting depth 994; see 08)
  GET    /loops/{id}/triggers           schedules, webhook endpoints (path only, never the secret), armed poll triggers
  POST   /events                        targeted Event intake; body: { loopId, triggerNodeId?, type, payload?, dedupeKey? }; durably accepts one entry, returns admissionId, target, delivery, runIds and duplicate
  GET    /events?type=&before=&limit=   stored inbound events (API, webhooks), newest first

Settings and catalog
  CRUD   /secrets  /api-keys  /settings   (schedules follow publish; read them at /loops/{id}/triggers)
  GET    /api-keys                      owner key metadata with required current: boolean (the key authenticating this request)
  GET    /model-catalog                 catalog entries, including source and enabled (settings:read)
  PATCH  /model-catalog/{harness}/{model}  { enabled: boolean }, 200 entry (settings:write)
  PUT    /model-catalog/{harness}/{model}  edit existing LiteLLM metadata (settings:write)
  DELETE /model-catalog/{harness}/{model}  remove a LiteLLM entry, 204 (settings:write)
  GET    /classifier-models             owner classifier summaries with configured/enabled (settings:read)
  PUT    /classifier-models/{id}        create/replace custom HTTP metadata, 200 summary (settings:write; also secrets:write with secretRef); If-None-Match: * creates only
  PATCH  /classifier-models/{id}        exactly { enabled: boolean }, 200 summary (settings:write)
  DELETE /classifier-models/{id}        remove custom metadata, 204; preserve secrets/references (settings:write)
  GET    /harness/preflight             Configured harness capabilities and local login?
  GET    /system/preflight              first-run checks: Node, data dir, master key, database, harnesses, Jev, default model (11)
  GET    /system/health                 redacted gateway, worker, store, work and integration observations; drain readiness (system:read)
  GET    /openapi.json   GET /healthz   GET /version   (all public; Swagger UI at /docs when enabled)
```

Run and inbound-event lists are paginated with opaque cursors. Loop listings return every owner loop with its latest-run summary and exact run count. Loop/run ids are ULIDs; classifier ids are bounded URL-safe names, with `jev` reserved for the built-in.

Webhook endpoint summaries expose nested safe `authentication`, pinned `body`, `eventType`,
optional `dedupeKey`, and `configurationAvailable`. Secret references are names only. Webhook and Event configs reject `filter`; payload checks belong in downstream decisions. Historical `filtered` receipt states remain readable.
`GET /events` exposes that summary under optional `webhook` for webhook deliveries, retaining the
existing delivery state/attempts/retry/failure/run-link fields. Disabled orphans mark configuration
unavailable. Enabled mismatches log a safe warning while both listings stay readable; intake still
refuses with `HOOK_NOT_READY`. Events lookups share request-local endpoint/version/loop caches. Public hooks return only
`202 {accepted:true}` after saving; raw-byte authentication precedes decoding/extraction. See 08
for `EVENT_TYPE_AMBIGUOUS` (400), `EVENT_TYPE_INVALID` (422), bounds and exact recipes. Invocation
event metadata does not change `POST /events` or publish anything to the bus. Webhook-derived keys containing U+0000 (NUL) or ill-formed Unicode return 422 `KEY_INVALID` before any receipt or inbound row is saved.

The owner-scoped `GET /runs/diagnostics` endpoint (`runs:read`) identifies unreadable run rows or event history with `HISTORY_UNREADABLE`, a run ID, and a readable reason. It changes no persisted status or history; see the crash-recovery and troubleshooting procedures.

Diagnostics are paged by `nextCursor`; pass it back as `?cursor=...` until null. Each request checks at most 20 runs, two threads per run and 100 events per run (at most 2,000 events total). A long event history resumes within the same run. Ordinary run lists skip unreadable rows while advancing their cursor; diagnostics identifies those rows. A direct unreadable snapshot returns `STORED_RUN_INVALID` with its run ID; unreadable event pages retain `STORED_EVENT_INVALID`. Unrelated loop deletion continues to work; active run references still protect their own and reachable loops.

## Pinned execution limits (#243, #270)

Run responses expose `pinned.limits`: `maxNodeVisits` defaults to 10 and
`runDeadlineSeconds` defaults to null (no deadline). Explicit null removes the visit
cap; an authored positive deadline starts at first execution and includes waits,
pauses and downtime. Queue time is excluded. Editing a loop or Settings cannot change
an existing run's pin. Expiry fails with non-resumable `RUN_DEADLINE_EXCEEDED` and
cancels awaited children; explicit Cancel remains `cancelled`. Observation deadlines
on client/MCP waits only stop observation and do not impose a run deadline.

`pinned.limits.structuredTimeoutMs` defaults to null (Unlimited). A positive value
sets milliseconds per LLM decision or structured repair completion, independently
of the run deadline. Expiry aborts that completion and releases capacity with resumable
`STRUCTURED_COMPLETION_TIMEOUT`; its message and `failure.details.timeoutMs` name the
deadline. LLM decision failures also include evaluation provenance (provider, model
and effort) in `failure.details.provenance`. Late results cannot change the failure
or thread. Explicit Cancel remains `cancelled`, without a timeout failure. Export/API
clients must accept this nullable pin and the new `RunErrorCode` value.

A run that fails in an authored field names that field in `failure.details.boundary`.
`GET /runs/{id}` and the MCP `get_run` tool return the whole failure; MCP run summaries, as in
`list_runs`, omit `details`. The closed identifiers, the location fields
beside them and the failures that carry none are listed under
[Authored boundary identifiers](05-execution-engine.md#authored-boundary-identifiers).

## Artifact downloads

`GET /runs/{id}/artifacts/{artifactId}` returns the artifact's verified content, with SHA-256 checked before decoding. Missing artifact metadata or content returns `404 ARTIFACT_NOT_FOUND`; bytes that do not match the reference return `500 ARTIFACT_CORRUPT`, without serving partial or corrupt content. `ARTIFACT_CORRUPT` is an API problem code, not a run failure code. A publication failure during a run is the resumable run failure `ARTIFACT_WRITE_FAILED`, with the artifact `ref` in its details; resuming the run continues the recorded provider session (docs/05).

## Loop deletion

`DELETE /loops/{id}` commits the loop, versions, runs and their dependent rows together
(see [domain model](03-domain-model.md#deleting-a-loop-decided)). It returns 204 with no body
on success, 404 `LOOP_NOT_FOUND` for a missing or unowned loop, and 409 `LOOP_IN_USE` while any
run of the loop is queued, running, waiting or paused, or an active run or pending webhook
admission can still start it. The problem detail gives the reason and asks the user to cancel
the run or resolve the pending admission first. Refusals leave the loop, history and triggers
unchanged. References from other published definitions remain authored; their existence alone
does not block deletion.

## Loop definition inputs

Loop settings have model and effort defaults only. Select `config.harness` on each inference
node; omission defaults to Codex. Create, draft save, and validate request bodies use the
canonical `LoopDefinitionSchema`. `settings.defaults.harness` is rejected as an unknown key,
with its field path, regardless of its value.

`POST /loops/import` admits current-format bare definitions and portable exports. Its
`201` response contains `loop`, `draft` and validation `issues`. A document that
declares another format (an export's `formatVersion`, its loop's `schemaVersion`, or a
bare definition's `schemaVersion`) is refused with `400 LOOP_FORMAT_UNSUPPORTED`,
`errors: { foundFormat, requiredFormat }` and a detail saying it is not converted;
nothing is saved ([ADR-0042](decisions/ADR-0042-explicit-resets-replace-conversion.md),
[old exports](guide/08-offline-upgrade.md#old-exports)). Other envelope errors retain
paths such as `loop.settings.defaults.harness`, `formatVersion` or `exportedAt` under
`LOOP_IMPORT_ERROR`. Ordinary bodies use `VALIDATION_FAILED`.

Create, draft save, import and template draft creation return
`409 LOOP_NAME_CONFLICT` when another loop for the authenticated owner already has a
case- and whitespace-equivalent name. The problem's `suggestedName` is an available name
at the time of refusal. A client can retry an import with the same body and an explicit
`name` query parameter, or a template request with `name` in its body. Admission is
checked again on retry. An obsolete draft token retains the ordinary `DRAFT_CONFLICT`
behavior and its server token.
Names containing NUL or malformed UTF-16 receive `400 LOOP_NAME_INVALID` before a write.

Responses and exports use format 4. A store in another format stops startup before
ordinary migrations or recovery; no tolerant runtime reader exists.

## Current thread and resumed history (#116)

`GET /runs/{id}/thread` and MCP `get_run_thread` reconstruct the current thread through
the observed durable event tail, using verified snapshots only as a cache. A delayed snapshot
cannot hide completed patches or an unfinished node's visit count. These reads do not write
snapshots or execution state. `GET /runs/{id}` and MCP `get_run` retain the run-record
projection (status, position, result and failure); the record contains no context-thread
snapshot. Separate reads can observe different event prefixes while execution advances.

An authoritative SSE completion closes that observed tail, not the lifetime of a resumable failed run.
Observers following all attempts first catch up with JSON event pages after their stored
cursor through an observed `lastEventSeq`, then open a new SSE tail if execution is active.
Historical terminal events in JSON pages do not end this catch-up. Lifecycle events determine
whether to follow a live tail when a page overtakes the captured run record. Terminal observation
checks a lagging run record until its status agrees and refreshes metadata without needing another
event. A resumable failure continues checks because another client may resume it; other terminal
outcomes stop once the run record agrees. This leaves return-delivery finalization separate.

### Bounded current-thread reads (#116)

Each checkpoint writer records the thread, its sequence and the domain `ReplayState`
(`{ openNodeId?: string; strict: boolean }`) together. Executor parking records that visit open;
its own matching completion records no open visit. Recovery computes `replayStateAt(events, seq)`
from the full durable history. A `node.finished` boundary alone cannot prove a closed visit:
a delayed duplicate for A can leave B open. Readers never infer state from event types.

When stored state is present, current-thread reads request only the checkpoint boundary and its
tail using `events.read(runId, checkpoint.seq - 1)` and require the first returned sequence to be
the checkpoint's. Domain `reconcileThread` carries the recorded state through the tail. Missing
boundaries, unsequenced snapshots and snapshots without stored state use the full admitted
seed/history. Execution's `loadThread` retains its full history for its other recovery needs.
No read writes or repairs a checkpoint.

SQL migration `0018_thread_checkpoint_replay_state` adds nullable JSON text
`runs.thread_snapshot_replay_state`. Existing snapshots retain NULL and use full-prefix replay
until a writer saves the next checkpoint; no state is guessed or backfilled. Snapshot, sequence
and state are replaced in one repository update. The required `RunRepository.saveThread` port
arguments are `(runId, thread, seq, replayState)`.

A fresh round-3 Node 22.14.0 loopback-HTTP measurement on 2026-10-24 used physical SQLite
with 10,008 events (an admitted minimal run followed by synthetic started/completed node pairs).
Each case had one warm-up and five measured reads, comparing the complete returned thread with
full replay. The lagging checkpoint omitted 200 events. The machine was loaded, including other
validation work; these elapsed samples describe this fixture, not an SLA or a speedup caused by
persisting state.

| Checkpoint         | Decoded rows per read | Round-3 median (ms) | Observed range (ms) |
| ------------------ | --------------------: | ------------------: | ------------------: |
| current            |                     1 |              11.357 |        5.206-86.185 |
| lagging-200-events |                   201 |              11.291 |        9.350-26.730 |

The structural result remains one decoded boundary row for a current checkpoint and boundary
plus 200 tail rows for the lagging case. The earlier round-2 full-history measurements decoded
10,008 rows per read (medians 311.421/222.919 ms); its bounded implementation decoded 1/201 rows
(medians 25.814/21.827 ms), but its event-type proof failed the delayed-duplicate case. The
persisted-state correction restores replay equivalence while keeping that bound. Timing samples
from different loaded runs are observations, not a controlled comparison of the state fix.

Fresh samples and counted port reads: `docs/qa/2026-10-23-wp-g1-116/round-3-measure.json`.
Historical round-2 samples remain in `docs/qa/2026-10-23-wp-g1-116/measure-before.json` and
`docs/qa/2026-10-23-wp-g1-116/measure-after.json`. The repeatable script is
`apps/api/scripts/thread-read-measure.ts`.

## Browser history reads (#186 round 2)

The existing JSON `GET /runs/{id}/events?after=N&limit=L` remains a forward read; SSE and `stream.complete` are unchanged. Browser navigation adds mutually exclusive seek `around=N` (a page ending at or before N, inclusive) or opaque `cursor=C` (strictly older or newer than its encoded sequence). Pages remain ascending by sequence, with unchanged event payloads, `nextAfter` and `hasMore`; navigation responses also supply nullable `olderCursor` and `newerCursor`. An empty page still splits the history at its position, so its cursors lead to every event on the side it did not read: `around=0` returns no events, `nextAfter: 0` and a newer cursor that starts at event 1, and an empty page past the tail returns an older cursor that ends at the last event. These cursors are bound to the run, canonical base64url JSON, validated within 256 characters, and treated as opaque by clients. They are distinct from #367's Runs/inbound Events cursors. Ownership is checked before decoding or reading history. No timestamp ordering or client-side cursor construction is used.

`GET /runs/{id}/thread?at=N` resolves the exact context after boundary N (zero is the admitted seed). The current read without `at` keeps #116's behavior. Historical reconstruction uses 128-event pages and carries the domain open-visit/strict replay state across pages, retaining only the thread and one page, and yields between reads. It uses a verified preceding checkpoint when available and never writes execution state. Neither a page nor the checkpoint read decodes anything recorded after N, so damage to a later event or a later checkpoint fails only reads at or after it (D-016). Work is proportional to the prefix after that checkpoint; the requested thread's intrinsic size remains supported. The executor rewrites the run's checkpoint after every node completion, so a boundary behind the newest completion replays from the admitted seed: the read costs time proportional to the history before the boundary. The inspector therefore issues it only for an explicitly selected event and never while following live, which reads only the run record, `/observation` and the current thread, coalesced to at most one refresh every 500 ms (#186 acceptance fix; docs/09 "Live following").

When the outgoing response closes before completion, the gateway lets any pending historical read
settle and stops before starting another repository read or replay page. A completed incoming GET
can still receive its full historical response.

`GET /runs/{id}/observation` returns the latest durable lifecycle, exit, gate decision and finish evidence, the latest `run.cancelled` and the `run.cancel_requested` that led to it (one a later `run.resumed` answered does not; each field optional), and `freshSessionChoices`, the latest 20 `run.resumed` events that record a fresh-session choice (#265), oldest first, independently of browser retention. Type-indexed latest reads select exact events. The last gate and the fresh-session choices each seek a partial index (`run_events_gate_idx`, `run_events_fresh_session_idx`, migration 0021) that holds only the decisions carrying gate evidence or the resumes recording a fresh-session choice, plus rows whose JSON is malformed so a read of the newest one reports the corruption. Neither read grows with the run's ungated decisions or other resumes: an ungated cyclic loop is valid and can record any number of them (#186 review round 1). The reads name their index (`INDEXED BY`) and repeat its condition word for word, which SQLite requires before it uses a partial index. Run status/result/delivery authority remains the run record, and this read does not change stream completion or delivery finality.

## SSE protocol (Decided)

- Endpoint: `GET /runs/{id}/events` with `Accept: text/event-stream`. The query parameter `after` or the `Last-Event-ID` header sets the starting sequence.
- Each persisted run-event message has `id: <seq>`, `event: <run event type>`, and `data: <JSON event>`. Stream controls have no id.
- `node.progress` is validated against the strict `RunEventSchema` payload contract. Inference item variants expose only the bounded summary and allowlisted command/status fields; script progress has its own `{ exitCode, stderr, stdoutBytes }` shape. Invalid progress fields are rejected by clients and are absent from the OpenAPI schema.
- A `: heartbeat` comment is sent every 15 seconds so proxies and browsers keep the connection open.
- A terminal event is history, not a completion signal: an earlier `run.failed`, `run.finished`, or `run.cancelled` can be superseded by `run.started` or `run.resumed`. Replay continues through those markers and through already-durable delivery audits after the final outcome.
- After catching up, confirm that the current lifecycle is terminal and the existing durable finalizedAt acknowledgement is present (#185, ADR-0057). Pending finalization keeps the stream live; a single 250 ms timer rechecks its eventless marker write (heartbeats do not recheck sooner) and is cancelled on disconnect. This check runs whatever the run's status said when the stream opened, because the status write can lag a durable outcome the cursor already holds; replay that delivers a started or resumed marker skips it until a later terminal event arrives. A lifecycle notification at or below the cursor (a cursor past the durable tail) is not delivered but still starts a confirmation, and any lifecycle notification that arrives while a confirmation is in progress makes it start over, so such a cursor neither waits forever after a later outcome nor completes while a resume is active. Then read the durable tail again while retaining the single writer. If more rows or held notifications exist, deliver them and repeat confirmation. Once caught up to that read's snapshot, send id-less `event: stream.complete` with `data: {"after":<written cursor>}` and close. This control also completes an empty response opened at or past the terminal cursor; it confirms the cursor without advancing it. Future appends after the completion snapshot require another subscription from that cursor.
- Confirmation uses the indexed lifecycle tail, with five fixed type seeks and one row read, including the pre-header check for an empty terminal replay; it never scans the history. The terminal event precedes its status write, including crash recovery, but delivery audits may follow it. If no current terminal marker is visible, the stream allows up to 2 seconds for late subscription delivery, then closes without `stream.complete`. This defensive grace remains for inconsistent logs and is unconfirmed EOF, so clients retry it.
- Reconnecting with the last seen `seq` replays everything missed, because the stream is a tail of the persisted log.
- Replay reads at most 128 events per repository page, writes that page before reading the next,
  and yields to the event loop between pages. Stored history and execution context stay complete.
  Replay/catch-up ignores live notifications: subsequent log pages return their committed events.
  After a short page, live notifications are enabled before another cursor read, closing the
  read/switch race. Full pages continue catch-up; a short confirmation page hands off to live.
  The live queue is capped at 256 events or 1 MiB of encoded UTF-8 frames. Overflow, an oversized
  live event or a live sequence gap clears that queue and resumes paged reads on this connection,
  without a failure or dropped durable history. Overlap is deduplicated and handoff is sorted.
  Contiguity is checked only for live notifications; replay follows authoritative repository order.
- Every write honours backpressure: after `write` returns false, no more payload or heartbeat
  bytes are written until `drain`. Large event frames are written in 16 KiB chunks; normal Node
  pending writes are capped at 256 KiB. Event payloads are not truncated. A page still occupies
  the intrinsic memory of its events, plus one serialized event; these bounds control incidental
  buffering, not supported stored-value size. Heartbeats are skipped while replay/drain is busy.
- An outstanding-write ceiling or 5 seconds without `drain` sends an id-less
  `event: stream.error` with Problem Details: status `503`, code `SSE_SLOW_CONSUMER`, and detail
  "The reader fell behind; reconnecting from the last received event." This ends the response.
  The one bounded control frame may exceed the normal write ceiling; a peer that never drains
  is destroyed after another 2 seconds. A severed connection may prevent the control frame from
  arriving; clients must report a network/premature-close error and resume from their own cursor.
  These are engineering parameters, justified in ADR-0050, not owner-approved latency limits.
- Normal frames place `id` after `data`. On failure an unfinished frame receives an invalid
  data suffix and its id is reset to the previous complete event before the problem control.
  This also handles complete JSON followed by an unfinished id, including a newline on a write
  boundary. A wholly accepted frame is left intact. Invalid partial data can be reported as a
  parse error; the complete-event cursor remains unchanged.
  `after` and `Last-Event-ID` remain exclusive sequence cursors and control frames carry no id.
  The API client surfaces controls as `GraphGoblinApiError`; `SSE_SLOW_CONSUMER` and `SSE_REPLAY_FAILED` retry
  automatically with the existing exponential backoff. It reports via `onError` before retry,
  resets backoff on event progress, and rejects `done` when `maxAttempts` is exhausted. A later
  page corruption ends with fatal `STORED_EVENT_INVALID`; this code is also fatal when returned
  as HTTP Problem Details before SSE headers, whether from the first page or lifecycle lookup.
  Other read failures end with retryable `SSE_REPLAY_FAILED`, matching transient HTTP 5xx handling.
  The helper resolves `done` only on valid `stream.complete` (or explicit close/abort), continues
  past historical terminal events, and retries EOF without completion even after a terminal event.
  Malformed completion controls reject with `RunEventParseError`. Controls never advance the cursor.
  The client's `onEvent(event, jsonBytes)` supplies the received JSON's estimated UTF-16 byte size
  for batching without another serialization. Browser history reads are documented above.
- `GET /events/stream` (Draft) offers a multiplexed stream of run status changes across all runs for dashboards.

## Evaluation events

JSON event pages and SSE carry the same strict `RunEvent` contract, also advertised in
`/openapi.json`. Both preserve execution evidence before the run's terminal event.

| Event            | Evidence                                                                                                                                                                                                                                                                                             |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `exit.evaluated` | Terminal `{nodeId,outcome}`; no criteria or routing result. Appended atomically with completion.                                                                                                                                                                                                     |
| `decision.made`  | Stable `portId`, resolved `provenance`, evaluator-specific `observation`, and at most three factual `diagnostics`. Fresh route/classifier decisions have empty diagnostics. Gates additionally record `gate` with previous/current passes, repeat route, limits, elapsed seconds and stopping limit. |

Inference turns add harness evidence on the same stream:

| Event              | Evidence                                                                                                                                                                                                                                                                                                                                                                                   |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `harness.turn`     | Besides the prompt and identities, optional `instructions` (the rendered text), `tools` (`configured` and the selected MCP server ids) and `fallbackIndex` (the fallback entry the turn runs on), recorded before the harness is invoked.                                                                                                                                                  |
| `harness.tools`    | `nodeId`, `visitId`, `turnId` and `reported`: the MCP servers the provider reported for that turn, each as `{ name, status }` in the provider's words. Claude reports them when its launch can load MCP servers; Codex reports none.                                                                                                                                                       |
| `harness.fallback` | `nodeId`, `visitId`, `reason` (`HARNESS_QUOTA_EXHAUSTED`, `HARNESS_NOT_AUTHENTICATED`, `HARNESS_NOT_INSTALLED`, `HARNESS_CLI_INCOMPATIBLE`, `HARNESS_MODEL_UNAVAILABLE` or `MODEL_UNAVAILABLE`), `from` and `to` (`harness`, optional `model` and `effort`) and `fallbackIndex` (0 to 2) of the entry tried next ([ADR-0100](decisions/ADR-0100-harness-fallback-for-inference-steps.md)). |
| `harness.usage`    | Optional `harness` and `model` name who consumed the usage, so a step that fell back attributes each attempt.                                                                                                                                                                                                                                                                              |

A run failure after at least one switch carries `failure.details.fallback`, every attempt in order
as `{ harness, model?, effort?, code }`.

Skip messages and failure diagnostics use fixed summaries and allowlisted codes; provider
error bodies, credential values, and raw response payloads are excluded. Codex reasoning
is its returned short justification, capped at 2,048 characters. Clients consuming the
strict contract must upgrade with the server; migration `0007` supplies empty skip lists
for historical decisions, whose missing evidence cannot be recovered.

SQLite reads validate every stored row against `RunEventSchema`. A non-conforming row fails
the entire requested page; it is neither repaired nor converted into a synthetic event.
JSON and SSE replay return HTTP 500 Problem Details with code `STORED_EVENT_INVALID` and
the run id, sequence, and event type in `detail`, without payloads or provider diagnostics.
SSE validates the first page (and an empty terminal-cursor recheck) before sending headers;
a failure there still returns HTTP Problem Details. Once headers are sent, a later unreadable
page sends an id-less `stream.error` Problem Details control and releases the subscription.
No event cursor advances for a rejected page. Migration `0007`, rather than the reader,
repairs historical decisions missing `skipped`.

## Authentication (Decided for 1.0)

- **Local trusted mode**: the API binds to `127.0.0.1` and the browser app on the same machine needs no credentials. A warning is logged if the bind address is changed without API keys enabled.
- **API keys**: other applications and the MCP server authenticate with a bearer key. Keys are shown once, stored hashed, and carry scopes (`loops:read`, `runs:write`, and so on).
- **Scopes (Decided by implementation, WP-G, 2026-10-03)**: every private route, read or write, needs a scope, checked in the same `onRequest` hook that authenticates the key, before the body is parsed or any data is read (`requiredScope` in `apps/api/src/plugins/auth.ts`). The scope is `<resource>:read` for `GET` and `HEAD` and `<resource>:write` for everything else, where the resource is the route's first path segment: `loops`, `runs`, `settings`, `secrets`, `api-keys`, `events`, and `system`. `/model-catalog` and `/classifier-models` share `settings`, and `/harness/preflight` shares `system` with `/system/preflight`. Three routes are overridden: `POST /loops/{id}/runs` needs `runs:write`, and `POST /loops/{id}/validate`, which saves nothing, needs `loops:read`; `POST /triggers/cron/preview` also saves nothing and needs `loops:read`. A write scope implies the read scope of the same resource, so a `runs:write` key can follow the runs it starts. `*` grants everything, and local trusted mode (no key presented, keys not required) acts with `*`. A key without the scope gets `403 FORBIDDEN`, even when the request would also fail validation. A request that matches no route gets its `404` regardless of scopes. The adversarial API suite holds a table of every advertised route and its scope; adding a route means adding it there.
- **Current API key**: `GET /api-keys` adds a required `current: boolean` to every item. It is true only when keys are required and the authenticated API-key actor id matches that row. Exactly the key authenticating this request is flagged; revoked keys cannot authenticate, and other owners' keys are not listed; a list request already accepted can report its own key as both current and revoked. In trusted mode every row is false, with or without a valid bearer key. The flag is a response snapshot, never persisted or included in the creation response; tokens and hashes are never listed. Headers (including `x-graphgoblin-client`), query parameters, bodies, and labels cannot choose the flag.
- **API-key delegation**: `POST /api-keys` requires `api-keys:write`. Local trusted mode and callers holding `*` may grant any scopes; omitting `scopes` defaults to `["*"]` only for them. A scoped caller must list `scopes` explicitly or gets `400 VALIDATION_FAILED` with a message explaining that requirement. It may grant only scopes it holds, including reads implied by its write scopes, and may never grant `*`. A request containing unheld scopes or `*` gets `403 SCOPE_NOT_DELEGABLE`, listing all offending scopes in `detail` and `errors.scopes`, without creating a key. An `api-keys:write` key can still list and revoke every key for the local owner, including `*` keys. See [ADR-0016](decisions/ADR-0016-api-key-scope-delegation.md).
- **Path ids**: resource ids in paths (loop, version, run, API key) must be ULIDs. A malformed id is a `400 VALIDATION_FAILED`, not a lookup that ends in `404`. Node names, signal names, secret names, model names, setting keys, artifact ids, and webhook tokens keep their own formats.
- **Required keys** (`GG_REQUIRE_API_KEY=true`): every route outside the [public route list](#public-routes-decided-by-implementation-2026-10-03) needs a key. On the first 401 the web app asks for a key, keeps it in the browser's `localStorage`, and sends it on every request and event stream. Settings can forget it.
- **Post-1.0**: an `AuthProvider` interface in `apps/api` with OIDC as the first hosted implementation. Every handler already receives an `ownerId` from the auth layer; in 1.0 it is always `local`.

PUT `/classifier-models/{id}` also requires `secrets:write` when its validated body supplies `secretRef`, because the registered endpoint will receive that secret as a bearer. This additional check returns `403 FORBIDDEN` before persistence or secret resolution. `secrets:read` is insufficient; local trusted mode and `*` retain access. A settings-only metadata edit may omit `secretRef`, which clears authentication. Changing an existing entry's endpoint with `settings:write` alone is an accepted capability of that scope: no secret travels to the new endpoint, but later decisions that select the entry send their context (the rendered question, labels, and state) there, as that scope already decides which models and defaults runs use.

### Public routes (Decided by implementation, 2026-10-03)

The authentication hook treats these six prefixes (`PUBLIC_PREFIXES` in `apps/api/src/plugins/auth.ts`) as public: `/healthz`, `/version`, `/openapi.json`, `/docs`, `/hooks/`, and `/app/`. The four without a trailing slash match the path itself, the path with a trailing slash, and every path beneath it, so `/docs/static/...` is public but `/healthzX` is not. `/hooks/` and `/app/` match every path that starts with them, such as `/hooks/<token>` and `/app/assets/...`; `/hooks` without the slash is private. The two exact public paths (`PUBLIC_EXACT`) are `/` and `/app`. The query string is ignored.

Public paths bypass API-key authentication. If no route handles a public path, the response is `404`, never `401`.

The `/docs` prefix is on the public list, but the Swagger UI is registered there only when `GG_SWAGGER_UI` is true (the default). With `GG_SWAGGER_UI=false`, nothing is registered under `/docs`, so `/docs` and every path beneath it return `404` without asking for a key; `/openapi.json` is always served.

`/hooks/<token>` needs no API key because the HMAC signature is the credential; see [webhook signing](08-triggers-and-integrations.md). `/app/`, `/`, and `/app` stay public because the web shell holds no data and every API call it makes is still authenticated.

Everything outside these public prefixes and exact paths is private. With `GG_REQUIRE_API_KEY=true`, it needs a bearer API key. When keys are not required, a request without a key runs in local trusted mode; a request that presents a key is still authenticated and limited to that key's scopes.

## Cron preview (Decided, #20)

`POST /triggers/cron/preview` requires `loops:read` (also implied by `loops:write`).
Its JSON body is `{ expression, timezone, count?, from? }`: expression at most 256
characters, timezone at most 64, count an integer from 1 to 10 (default 5), and
from an ISO timestamp with a UTC marker or offset (default the server clock).
The response is 200 `{ next: [timestamps] }`, containing UTC ISO timestamps
strictly after from. Each slot is computed through `CronScheduler.nextFire`,
including daylight-saving changes. A finite or impossible schedule can return
fewer slots or an empty array. The route creates no schedules and starts no runs.

An invalid expression or timezone returns 400 Problem Details with code
`CRON_INVALID`, with `errors: [{ path, message }]` naming `/expression` or
`/timezone`, following the request body's JSON-pointer convention used by
`VALIDATION_FAILED` for malformed fields or bounds.
There is no server summary: the web control describes the preset model, and labels
other expressions as custom without rewriting them. Validate and publish retain
their `CRON_INVALID` issues, with nodeId and node-relative `config.expression` or
`config.timezone` paths.
Following an expression issue opens Advanced and focuses the raw expression;
following a timezone issue focuses the time zone control.

## Return delivery (Decided)

Run snapshots include optional `deliveries` for outbound webhooks, with separate pending,
delivered or failed state, stable identity, attempts/budget, next attempt and typed last error.
REST run detail/list, the generated api-client, MCP `get_run` and `wait_for_run` preserve it.
`wait_for_run.finished` requires terminal execution and durable finalization. Pending delivery
returns `finished:false` at the deadline with the execution status and delivery snapshot; a final
failed delivery returns `finished:true` with its failed snapshot. The inspector polls once per
second while finalization is pending. SSE stays open through delivery and sends `stream.complete`
only after finalization and durable-tail confirmation. Both SSE and JSON event pages expose
`delivery.queued`, `delivery.attempted`, `delivery.attempt_finished` and `delivery.finished`.
Unknown acknowledgement is never represented as non-delivery. The required
`acknowledgementUncertain` flag in each delivery snapshot retains earlier uncertainty even
when `lastError` is a later rejection and the final acknowledgement is accepted. The inspector
keeps its possible-duplicate warning in that case; rejection-only retries do not set the flag.
An invalid HTTP response status is a retryable `transport` error with unknown acknowledgement
and no `httpStatus`. See ADR-0043.

The `caller` return channel resolves at delivery time:

| Invocation source                                     | Delivery                                                                                      |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `manual.ui`, `manual.api`, `cron`, `webhook`, `event` | `result` on the run snapshot and `run.finished` event                                         |
| `manual.mcp`                                          | Also returned as the MCP tool result when the client waited; otherwise fetched with `get_run` |
| `subloop`                                             | Handed to the parent run's subloop output mapping                                             |

The file and log channels are delivered by the engine after the run finishes, with one `return.delivered` or `return.failed` event each; webhooks use the delivery journal above. There is no Event channel: a loop that needs another loop's result calls it as an awaited subloop (ADR-0044).

## Execution and finalization reads (#185)

Run snapshots expose optional finalizedAt from the existing finalization marker.
Its absence after terminal execution means finalization is pending; it is not inferred
from EOF, result availability or the execution status. Once present, inspect deliveries
for each webhook's delivered/failed outcome, and return.failed events for other sinks.
A pending webhook snapshot always keeps observation open, even if it carries a marker
from a read racing resume. Finalization does not imply execution success or successful delivery. No store migration
is required. waitForRun and MCP wait_for_run require terminal execution plus this marker;
a timeout returns finished:false with pending delivery snapshots even if status is succeeded.

## MCP server (Decided)

[Diagram 4, harness integrations](diagrams/04-harness-integrations.drawio.svg), shows the MCP server's transports, what the Codex and Claude Code plugins register, and how MCP calls reach the API ([reading notes](diagrams/README.md#4-codex-claude-and-ollama-integrations)).

`apps/mcp` (`@graphgoblin/mcp`) is a thin client over the REST API through `@graphgoblin/api-client`, built on `@modelcontextprotocol/sdk` 1.31. It identifies itself with `client: 'mcp'`, so runs it starts record the `manual.mcp` invocation source.

`describe_loop` and `start_run` resolve an exact loop ID first. Only `LOOP_NOT_FOUND`
falls back to name lookup among the authenticated owner's visible loops. Both the
requested name and stored display name use the shared `@graphgoblin/domain` comparison
from ADR-0073: ECMAScript trim, collapse each whitespace run to one space, then
locale-independent lowercase, with no Unicode normalization or full case folding.
SQLite name admission, current-store verification and web refusal guidance use the
same pure rule; display names remain verbatim. Multiple equivalent matches from an
inconsistent upstream return `AMBIGUOUS_LOOP_NAME` and require an ID. No match returns
`LOOP_NOT_FOUND` with `list_loops` guidance; authentication, scope and other API failures
remain their original errors. Both Codex and Claude plugins use this resolver.
The optional `list_loops.query` remains a case-insensitive substring filter.

- **Configuration**: `GG_API_URL` or `--api-url` (default `http://127.0.0.1:4747`); `GG_API_KEY` or `--api-key`, sent as a bearer key and optional in local trusted mode.
- **Transports**: stdio by default (the `graphgoblin-mcp` binary, `node apps/mcp/dist/main.js`); Streamable HTTP with `--http [--port <n>] [--host <addr>]` (or `GG_MCP_PORT`, `GG_MCP_HOST`; default `127.0.0.1:4748`) at `POST /mcp`. HTTP is stateless: each POST gets its own server and transport, `GET` and `DELETE` answer 405, and when bound to a loopback address a request whose `Host` is not a loopback name is refused with 403.

Tools (each with a Zod input schema; descriptions tell the agent when to call it and what to do next):

| Tool                                    | Input                                                                                             | Behaviour                                                                                                                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list_loops`                            | `query?`                                                                                          | Loops with `id`, `name`, `description`, `published`, `hasDraft`; `query` filters names and descriptions                                                                                                                                    |
| `describe_loop`                         | `loopId` (id or equivalent name)                                                                  | The published version (or the draft, with a note): triggers with type, `inputSchema`, and `startableFromMcp`; input waits with prompt and schema; exits with `default`, `returnMapping`, channel kinds                                     |
| `start_run`                             | `loopId`, `input?`, `triggerNodeId?`, `allowDraft?`                                               | Starts a manual trigger and returns `runId`, `versionId`, `definition` (the pin label) and `pinned` immediately; `allowDraft` runs a snapshot of the draft of an unpublished loop                                                          |
| `wait_for_run`                          | `runId`, `timeoutSeconds?` (1 to 600, default 60)                                                 | Returns `{ finished: true, run }` after terminal execution and durable finalization, or `{ finished: false, status?, cursor?, waiting?, next }`; returns early when the run waits for input or is paused; `cursor` is the last event `seq` |
| `get_run`                               | `runId`                                                                                           | Run snapshot                                                                                                                                                                                                                               |
| `get_run_thread`                        | `runId`                                                                                           | Context thread                                                                                                                                                                                                                             |
| `list_runs`                             | `loopId?`, `status[]?`, `parentRunId?`, `cursor?`, `limit?`                                       | `{ items, nextCursor }`: compact runs, newest first; pass the opaque `nextCursor` as `cursor` with the same filters, even when `items` is empty; null ends the listing                                                                     |
| `read_run_events`                       | `runId`, `after?`, `limit?` (default 100)                                                         | `{ items, nextAfter, hasMore }`                                                                                                                                                                                                            |
| `cancel_run`, `pause_run`, `resume_run` | `runId`; Resume also requires reviewed `observedSeq`, with explicit `retryUncertainScript?: true` | Control; return the compact run. A run paused while parked resumes to `waiting` on the same wait, otherwise to `running` (05)                                                                                                              |
| `provide_input`                         | `runId`, `waitId`, `input`                                                                        | Answers the observed input wait                                                                                                                                                                                                            |
| `send_signal`                           | `runId`, `name`, `waitId`, `payload?`                                                             | `{ woke, run }`                                                                                                                                                                                                                            |
| `replay_run`                            | `runId`, `nodeId`, reviewed `observedSeq`, explicit `retryUncertainScript?: true`                 | Forks a new run at `nodeId` with the thread from just before that node (`POST /runs/{id}/replay`); returns the compact fork with `replayOf` and a hint to call `wait_for_run`                                                              |

`wait_for_run` uses the client's shared `observeRun` polling implementation, once a second,
with early returns for input and paused runs and MCP progress notifications when the caller
supplies a progress token. Its deadline covers pending HTTP requests, response bodies,
progress notification delivery and sleeps. At the deadline it returns `finished: false`
with the latest timely status and cursor. If no snapshot arrived, it omits status/waiting
and cursor fields and asks the caller to check again. `timeoutSeconds` must be an
integer from 1 to 600 (default 60). MCP request cancellation interrupts observation through the SDK's
cancellation error; it never calls the run cancellation endpoint. MCP clients have their
own tool timeouts (the plugin sets Codex's `tool_timeout_sec` to 660); agents keep calling
until `finished` is true.

Resources: the templates `graphgoblin://runs/{id}/events` (the whole log as JSON, up to 10,000 events, with `truncated` and `nextAfter`) and `graphgoblin://runs/{id}/thread`; listing them returns the 20 most recent runs.

Errors: an API problem becomes a tool result with `isError: true` and the text `GraphGoblin API error <code> (HTTP <status>): <detail>`, followed by the validation `errors` when present; an unreachable gateway is `NETWORK_ERROR (HTTP 0)`. Errors raised by the MCP layer start with their code, for example `LOOP_NOT_FOUND: ...` or `AMBIGUOUS_LOOP_NAME: ...`. Resource reads reject with the API error message, which also starts with the code.

Stdio clients may explicitly enable `--draft-tools`. The Claude Code plugin requests this capability. HTTP rejects the flag. The tools use the gateway's owner checks, scopes and validation.

| Opt-in tool                | Input                                | Behavior                                                           | Gateway scope |
| -------------------------- | ------------------------------------ | ------------------------------------------------------------------ | ------------- |
| `create_loop_draft`        | `definition`                         | Create a loop and its unpublished draft. Return validation issues. | `loops:write` |
| `get_loop_draft`           | `loopId`                             | Read the draft or published base and return its `draftToken`.      | `loops:read`  |
| `validate_loop_definition` | `loopId`, `definition`               | Return issues and `publishable` without saving.                    | `loops:read`  |
| `save_loop_draft`          | `loopId`, `definition`, `draftToken` | Save the draft only if the supplied base token matches.            | `loops:write` |

The token is the exact 16-character hexadecimal value from a read or save. After `DRAFT_CONFLICT`, refresh the draft and reconcile the edits before applying them again.

## Codex plugin (Decided)

`apps/plugin-codex` packages the MCP server registration and three skills so a Codex user can drive loops from inside a session:

- `run-loop`: find a loop, build input from `describe_loop`, `start_run`, then `wait_for_run` until finished, answering input requests with `provide_input`, and report the result.
- `design-loop`: draft a definition from a description using a summary of the nine node kinds, validate it through `POST /loops`, `PUT /loops/{id}/draft`, or `POST /loops/{id}/validate` and read `issues`, and save it as a draft; never publish unless asked.
- `inspect-run`: summarise a run's event log and thread.

The user invokes a skill by name (`$run-loop`), which is the slash-command style the owner asked for. The layout, verified against Codex CLI 0.160.0 and the plugins installed on the development machine:

```
apps/plugin-codex/plugin/graphgoblin/   the plugin root
  .codex-plugin/plugin.json              name, version, description, author, "skills": "./skills/",
                                         "mcpServers": "./.mcp.json", interface { displayName, ... }
  .mcp.json                              { "mcpServers": { "graphgoblin": { "command": "node",
                                           "args": ["${GRAPHGOBLIN_MCP_ENTRY}"],
                                           "env_vars": ["GG_API_URL", "GG_API_KEY"], timeouts } } }
  skills/<name>/SKILL.md                 frontmatter name and description, then instructions
apps/plugin-codex/dist/marketplace/      assembled by pnpm build
  .agents/plugins/marketplace.json       { "name": "graphgoblin-local", "plugins": [{ "name": "graphgoblin",
                                           "source": { "source": "local", "path": "./plugins/graphgoblin" } }] }
  plugins/graphgoblin/                   the plugin with the absolute apps/mcp/dist/main.js path filled in
```

Codex installs a plugin by copying it into `~/.codex/plugins/cache/<marketplace>/<plugin>/<version>`, so the source `.mcp.json` carries the placeholder `${GRAPHGOBLIN_MCP_ENTRY}` and the build writes the absolute path. Install with `codex plugin marketplace add <repo>/apps/plugin-codex/dist/marketplace` and `codex plugin add graphgoblin@graphgoblin-local`; `codex mcp list` then shows the server. `env_vars` passes `GG_API_URL` and `GG_API_KEY` through from the environment Codex runs in. See `apps/plugin-codex/README.md`.

The builder packages a finite inventory. Its inputs are the manifest, the MCP file the manifest names and one `SKILL.md` for each skill folder it discovers. Any other file, folder or link under `plugin/graphgoblin` stops assembly before the output is touched, and the error lists those entries; links are refused, not followed. Its output is the marketplace file, those plugin files with the absolute MCP path, and the ownership marker `.graphgoblin-plugin-output.json`, which records a SHA-256 hash of each generated file.

Rebuilding stages the complete marketplace in the sibling `.<name>.graphgoblin-build` directory. It replaces an existing output only if that output is empty or holds exactly the builder's current inventory with the hashes its marker recorded at the previous build. The current file list, not the marker, decides what may be replaced or removed; the marker only verifies those names. A linked path or an overlapping input directory is refused. Every other refusal names the destination and the affected entries:

- a marker from this builder that lists a different file inventory, for example after a skill is added or removed, lists the names that differ;
- an unexpected or modified entry, or a missing or invalid marker, is named;
- missing generated files or folders are listed.

Choose an unused `--out`, or inspect the old output and move it aside, then assemble again. A failed replacement restores the previous output when the destination is still vacant and reports the original failure unchanged. Otherwise, or if any cleanup step fails, the builder still attempts its other cleanup steps and rejects with an `AggregateError`: `cause` is the original failure and `errors` adds each cleanup failure. Its message states what remains, such as the previous output at `.../previous`, an unpublished tree at `.../next` or the staging directory itself. If publication completed before cleanup failed, the message says that the complete new artifact is published. A remaining staging directory blocks later builds of that destination until you keep what you need from it and move it aside.

## Claude Code plugin

`apps/plugin-claude` builds a local Claude Code plugin at `dist/plugin/graphgoblin`. Its manifest is `.claude-plugin/plugin.json`. The skills live under `skills/` and the stdio registration is in `.mcp.json`. Use `claude --plugin-dir <artifact>` for a session, or explicitly copy the complete artifact into the Claude Code skills directory for local installation.

The registration invokes Node with separate arguments for a bundled runtime check and the absolute `apps/mcp/dist/main.js` entry. The MCP process reads `GG_API_URL` and `GG_API_KEY` from the Claude Code process environment. Use `GG_NODE_BINARY` or PATH to select Node 22.22.2 or later in major 22. A rebuilt or relocated checkout needs a refreshed artifact and, for an installed copy, a refreshed copy. See [local build and installation](../apps/plugin-claude/README.md) and [ADR-0072](decisions/ADR-0072-claude-code-loop-plugin.md).

The Claude builder reads a finite set of inputs: `.claude-plugin/plugin.json`, `check-runtime.cjs` and `design-draft.md` from its `plugin` folder, the three shared `SKILL.md` files from the Codex plugin's `skills` folder, and the package `README.md`, which it copies verbatim. It generates `.mcp.json`. Any other entry in those two folders, or a README that is not a regular file, stops assembly before the output is touched. The run-loop adaptation needs both shared anchors, the `## 1. Find the loop` heading and the draft-consent sentence ending `only if they agree.`; if either is missing, assembly fails and names it before writing any output. Rebuilding follows the Codex builder's output, refusal and cleanup rules.

Replacing an existing plugin output also requires the platform metadata check before and after staging the old tree. It checks the root, expected directories and files, and the ownership marker. Windows refuses named data streams through its in-box Windows PowerShell and Win32 APIs. macOS uses `/usr/bin/xattr` and Linux uses system Python 3.8 or later at `/usr/bin/python3` to refuse extended attributes visible to the invoking user. An unsuccessful inspection preserves the old tree. These tools run as the invoking user during replacement and do not read metadata contents.

## Client (Decided)

`packages/api-client` (`@graphgoblin/api-client`) is the one HTTP client for the web app and the MCP server. It depends only on `contracts` and `openapi-fetch`, and uses nothing but `fetch`, web streams, and `TextDecoderStream`, so it runs in browsers and Node 18+.

- **Generated types.** `openapi.json` (the API's document) and `src/generated/schema.ts` (from `openapi-typescript`) are committed. `pnpm --filter @graphgoblin/api-client generate` re-emits both from the API's source; a test fails with that instruction when either drifts from the live API. The API emits large and recursive contract schemas (`JsonValue`, `LoopDefinition`, `RunRecord`, `RunEvent`, `ContextThread`, ...) as named components from a dedicated registry in `apps/api/src/openapi-registry.ts`; request-side components carry an `Input` suffix. `RunEvent` includes the discriminated strict progress variants, including inference item types and the script shape documented above.
- **Factory.** `createGraphGoblinClient({ baseUrl, apiKey?, fetch?, client? })` returns a typed openapi-fetch client. `apiKey` becomes `authorization: Bearer ...`; `client: 'ui' | 'mcp'` becomes `x-graphgoblin-client`, which the API maps to the `manual.ui` or `manual.mcp` invocation source.
- **Errors.** Non-2xx responses throw `GraphGoblinApiError` with the problem's `status`, `code`, `detail`, and `errors`; a `fetch` failure before any response headers throws it with `status: 0` and `code: 'NETWORK_ERROR'`. `unwrap(result)` does the same for raw openapi-fetch calls. `runs.get` and `runs.observation` (#561) also read their successful body themselves from the original native `Response`, with the caller's signal: when a 2xx GET body stops arriving before it is complete, they throw `status: 0` with the distinct `code: 'RESPONSE_INTERRUPTED'` and the native read error as `cause`. Only a rejected body read of a `basic` or `cors` response qualifies, and only while the caller's signal is not aborted; an abort rethrows the identical rejection. Complete malformed JSON stays a `SyntaxError`, a refusal whose own body was cut short stays the raw error, 204, HEAD, `Content-Length: 0` and an empty body resolve to `undefined`, and a constructed or re-wrapped `Response` or a body already locked or read keeps its own error. Nothing is retried and no error text is inspected. Scope limit: raw `client.GET`, every other resource wrapper, every write (a 2xx header already proves acceptance), `parseAs: 'stream'` callers and `subscribeRunEvents` still surface a body failure after headers as the native error, not as `status: 0`.
- **Resource wrappers.** `loops`, `runs`, `settings`, `secrets`, `apiKeys`, `modelCatalog`, `classifierModels`, `events`, and `system` take the client first and return the response body, for example `await runs.start(client, loopId, { input })` or `await runs.replay(client, runId, nodeId)`. Classifier helpers are `list(client)`, `upsert(client, id, metadata)`, `create(client, id, metadata)` (the same PUT with `If-None-Match: *`, refused with `CLASSIFIER_EXISTS` when the id exists), `setEnabled(client, id, enabled)`, and `remove(client, id)`; ids are encoded and API problems propagate unchanged.
- **Live events.** `subscribeRunEvents({ client, runId, after?, onEvent, signal? })` reads `GET /runs/{id}/events` as SSE, validates each frame with `RunEventSchema`, and calls `onEvent` in `seq` order. It remembers the last delivered `seq`; if the connection drops before `run.finished`, `run.failed`, or `run.cancelled`, it reconnects with `after=<lastSeq>` after an exponential backoff (500 ms doubling, capped at 30 s, reset after a connection that makes progress) and discards replayed events it has already delivered. 408, 425, 429, 5xx, and network errors are retried; other statuses reject `done`. A frame that fails validation is reported through `onError` and skipped. It returns `{ close(), done, lastSeq }`.
- **Waiting.** `waitForRun(client, runId, { timeoutMs, pollMs?, signal? })` polls `GET /runs/{id}` until terminal execution is durably finalized with no pending webhook, or the deadline. Every GET and sleep receives a signal combining caller cancellation and the total observation budget. Caller abort rejects promptly with the signal's exact reason, including before the first request. The deadline resolves `{ finished: false, run? }` without waiting for an in-flight request or sleep, retaining only the last snapshot received before the deadline; when none arrived, `run` is omitted. The deadline result carries the last timely snapshot, which can be up to one poll interval old during normal polling (older if a request stalls). A zero budget makes no request. A timely terminal, fully finalized snapshot returns `{ finished: true, run }`. Late responses and rejections cannot change the settled result or trigger another poll. The first cancellation cause wins; a caller signal already aborted at entry wins over a zero deadline. Timers and caller listeners are removed on completion. `observeRun(client, runId, options, { stopWhen?, onPoll? })` shares these semantics while supporting MCP's early returns and progress reporting.
- **Observation and run cancellation.** Aborting a client wait or MCP request, reaching its deadline, or closing/aborting an SSE subscription stops observation only. The run continues. Cancelling the run requires the explicit `POST /runs/{id}/cancel` endpoint (`runs.cancel` / MCP `cancel_run`). SSE already passes its subscription signal into the fetch and body reader, including reconnects; closing or aborting resolves its `done` promise.

Both input and signal paths require the opaque `waitId` from `GET /runs/{id}` at `waiting.waitId`, or the `run.waiting` event at `wait.waitId`. The matching input or signal-mode answer is consumed once. Stale, unknown or already consumed identities return RFC 9457 409 `WAIT_MISMATCH` without appending another answer or replacing the accepted payload. A retry can finish the status acknowledgement and enqueue an earlier durable answer. A matching identity on a paused run returns 409 `INVALID_STATE` with a paused-run message; resume first, then answer the same observed wait. Missing identities are 400 validation errors. Input and signal acceptance retry at most ten conditional-append conflicts; a saturated caller receives `WAIT_MISMATCH` and must refresh its observed snapshot. Heartbeat signals are observations within the current logical visit; every accepted signal is counted once, and each new park has a new identity. The browser submits the identity associated with its displayed form. MCP callers obtain it from `get_run` or `wait_for_run`.

## Error responses (Decided)

Problem Details, RFC 9457, with a stable `code` field drawn from `contracts`. Validation errors include the Zod issue path. Request errors Fastify raises itself use stable codes too: `MALFORMED_BODY` (invalid or empty JSON, 400), `BODY_TOO_LARGE` (over the 8 MB limit, 413), `UNSUPPORTED_MEDIA_TYPE` (415); other framework errors are `BAD_REQUEST`, so no `FST_ERR_*` code reaches a client.

Request schema `VALIDATION_FAILED` errors encode each original issue-path segment as RFC 6901:
`~` becomes `~0` and `/` becomes `~1`. A literal member `review/~key` is therefore one segment,
`review~1~0key`; an array index remains its own segment. Paths come from the structured schema
issue, never by splitting or decoding a provider's unescaped path string. Unknown fields use the
same encoding for both their containing path and each reported member. Existing ordinary field
paths, messages, error codes and the root-path convention `/` are unchanged. This request-body
convention does not change the separate dotted import, editor or publication issue formats.

### Model catalog (Decided, ADR-0018)

Entries include `source: 'harness' | 'litellm'`. GET requires `settings:read`; all mutations require `settings:write`. PATCH accepts only `{ enabled: boolean }` and returns the full entry with 200; repeated toggles are safe. Use `modelCatalog.setEnabled(client, harness, model, enabled)` in the client. Existing `upsert` and `remove` helpers remain for LiteLLM rows; no client helper was removed.

PUT retains displayName, efforts, defaultEffort, and optional enabled (omitting it preserves the entry's current value), adding optional source. Existing source governs ownership and cannot be changed. An omitted source on creation means harness, so old scripts creating harness models are now refused. Requesting `source: 'litellm'` on a new entry is also refused until LiteLLM configuration ships. Existing LiteLLM entries may be edited without specifying source. Scripts that previously PUT a complete harness entry to toggle enabled must use PATCH instead. MCP tools and Codex plugin skills do not call these catalog routes.

| Code                       | HTTP | Meaning                                                                                                                                                                                                 |
| -------------------------- | ---- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MODEL_MANAGED_BY_HARNESS` | 409  | Existing harness edit/delete: "Harness models can only be enabled or disabled". Harness creation: "Models for this harness come from the harness and cannot be added". Includes hand-added legacy rows. |
| `LITELLM_NOT_CONFIGURED`   | 409  | LiteLLM creation: "LiteLLM is not configured; adding local models is not available yet". Settings Add model requests this source.                                                                       |
| `MODEL_NOT_FOUND`          | 404  | PATCH or DELETE of a missing entry.                                                                                                                                                                     |
| `INVALID_INPUT`            | 400  | LiteLLM PUT changes source or defaultEffort is absent from efforts.                                                                                                                                     |
| `VALIDATION_FAILED`        | 400  | Invalid body, including a missing/non-boolean enabled or extra PATCH fields.                                                                                                                            |

### Classifier catalog (Decided, ADR-0021)

`/classifier-models` shares the `settings` scope alias: GET needs `settings:read`; PUT/PATCH/DELETE need `settings:write`, checked before body parsing. PUT additionally requires `secrets:write` when the validated body carries `secretRef`; otherwise it returns `403 FORBIDDEN`. Trusted mode and `*` have both scopes. Secret-read scope is not required to see configuration status. Entries expose id, displayName, source (`builtin`/`custom`), provider (`typesafe`/`http`), providerModel, unique nonempty primitives (`choice`, `noul`, `score`), endpoint, optional secretRef, and enabled. Summaries add configured and an optional configurationReason naming a missing/blank or unreadable secret and the Settings, Secrets remedy. GET makes no provider request and does not establish reachability or valid provider authentication. GET orders built-in Jev first, then custom entries by id.

PUT requires strict custom HTTP metadata, including provider `http`; it rejects id, source, enabled, status fields, and credentials in the body. Creation starts disabled; replacement preserves enabled and clears an omitted secretRef. A PUT carrying `If-None-Match: *` creates only: when the id already exists it answers 409 `CLASSIFIER_EXISTS` and changes nothing, so a client that has not seen the current catalog (a list still loading, a stale tab) cannot replace an entry by adding one with the same id. Settings' Add sends it; Edit and scripts that mean to replace do not. Any other `If-None-Match` value is a 400 `VALIDATION_FAILED`. PUTs for one owner and id are serialized in the API process, so of two concurrent create-only requests exactly one creates the entry. PATCH accepts exactly enabled, even when a required secret is absent. Built-in `jev` is enable-only, seeded before recovery; restart refreshes managed metadata and preserves enabled. DELETE leaves secrets and published loop references intact. Classifier id syntax is `[a-z][a-z0-9_.-]{0,63}`; uppercase variants are rejected. Endpoint roots require HTTP(S) with no credentials, query, fragment, whitespace, port 0, or terminal `/v1/systemone` path. Authenticated endpoints require HTTPS except on loopback (`localhost`, `127.0.0.0/8`, `[::1]`); secretRef follows the Secrets name syntax.

| Code                           | HTTP | Meaning                                                 |
| ------------------------------ | ---- | ------------------------------------------------------- |
| `VALIDATION_FAILED`            | 400  | Invalid id or strict input, with field paths.           |
| `CLASSIFIER_MODEL_NOT_FOUND`   | 404  | Missing PATCH/DELETE target.                            |
| `CLASSIFIER_MANAGED_BY_SYSTEM` | 409  | PUT or DELETE of built-in `jev`.                        |
| `CLASSIFIER_EXISTS`            | 409  | Create-only PUT (`If-None-Match: *`) of an existing id. |

Decision events and output now use `{answer:{type:"choice",optionId,confidence,probabilities},portId,provenance:{kind,provider,classifierId,model,effort}}`. Every key is present; inapplicable or unknown historical values are null. The event additionally has `diagnostics`, limited to three entries for preserved pre-cutover skips. Fresh emissions undergo strict per-kind validation. This is a breaking contract; regenerate clients and use the offline upgrade tool for old exports and stored records.

Decision evaluation failures never retain provider raw answers, messages, stacks or secret-bearing error bodies. Decisions use typed `EVALUATION_*` failures with explicit resumability. Exits only evaluate return mappings. Classifier probabilities must cover exactly the submitted stable option IDs. Unknown choices and malformed confidence are invalid responses, not reasons to try another evaluator. Persisted diagnostics contain only fixed safe text and validated identifiers/numbers.

## Validation agreement (Decided, WP-D2)

Classifier validation joins the same issue collection for create, import, draft save, validate and publish. It applies to `config.kind: classifier` at `config.model`, requiring the declared Choice, Noul or Score capability, without an exit predicate path. Expression source issues identify `config.jsonata`; LLM issues identify `config.instructions`, `config.model.value` or `config.effort.value`. Unknown models and unsupported capability are admission errors. Disabled, missing/blank-secret and unreadable-secret selections remain visible as diagnostics and block publication. Runtime rechecks the chosen entry and fails without fallback if it is unavailable.

`POST /loops`, `POST /loops/import` and `PUT /loops/{id}/draft` report catalog/configuration issues without CLI probes. `POST /loops/{id}/validate` and `POST /loops/{id}/publish` add fresh readiness issues. All share the same base checks: the `domain` rules (`validateLoop`, which includes Liquid and JSONata syntax checks), trigger checks such as cron syntax, and subloop references, which must name a loop of the same owner with a published version (`SUBLOOP_NOT_FOUND`, `SUBLOOP_NOT_PUBLISHED`; a loop may reference itself). `publishable` from validate is true exactly when publish would accept the draft. The editor runs the `domain` rules locally and adds the API-only issues from validate.

Known node-reference errors are reported at their authored fields. Draft saves accept them for repair. Publish returns `422 LOOP_INVALID` and retains the previous published version. A potential inherited or authored output entry and a direct presence probe receive warnings. See [ADR-0075](decisions/ADR-0075-node-id-reference-repair.md).

The API validates explicit and inherited model/effort selections within the selected harness. Unknown or wrong-harness models and unsupported effective effort are errors. Disabled or unconfigured models block publication. Loop and owner defaults use `defaults.byHarness`; process defaults use the same shape through `GG_DEFAULTS`. Precise node-relative paths identify decision `evaluation` selections and inference fields; loop diagnostics identify the selected harness entry. Draft creation, import and saving allow unresolved inherited model or effort defaults, returning catalog/configuration issues for later repair. They never probe harness readiness. Explicit validate, publish and manual API/MCP trigger start probe once per referenced harness per request, concurrently across harnesses; `/harness/preflight` supplies editor readiness separately. Manual trigger start returns 422 `HARNESS_NOT_READY` with typed readiness issues before a turn starts when prerequisites fail. Replay (`POST /runs/{id}/replay`) has a separate admission policy and does not perform this preflight: it can return 202, execute preceding mutations and then fail at an unready harness. Scheduled/webhook starts, internal subloops and resumes also retain their existing execution checks; see [no-turn readiness](06-harness-integration.md#no-turn-readiness-179). Explicit invalid node or loop selections still fail admission. Publication and runtime keep enforcing the full resolution policy.

Tool access joins the same issue collection (`toolAccessIssues`, checked against the owner's
current Settings `tools`). A selected MCP server id the Settings do not declare is
`MCP_SERVER_UNKNOWN` at `settings.tools.mcpServers.<n>` or, on the inference node,
`config.tools.mcpServers.<n>`. An Ollama fallback entry of a step that selects servers, directly or
through the loop, is `TOOL_ACCESS_UNSUPPORTED` at `config.fallback.<n>.harness`. Both are errors:
draft saves return them, `publishable` is false and publish answers 422 `LOOP_INVALID`. A manual
trigger start checks every definition it pins, subloop targets included, against the tool settings
the run would pin, before readiness, and refuses with 422 `TOOL_ACCESS_INVALID` and the typed issues
(nested loops name their loop and node in the message). Native Chat admission applies the same
check and answers 409 `CHAT_NOT_READY`. Static contract rules fail the definition's schema
validation like other inference rules, at their field paths: an Ollama step with `tools` or
`instructions`; a Codex step that sets `instructions` while its raw overrides also set
`developer_instructions` (at `config.harnessOptions.configOverrides`), because Codex receives the
step instructions as `developer_instructions`; a fallback on a non-fresh session; an authored
repeated fallback entry; and a fallback harness whose policy refuses the step.

A stored `tools` setting the contract refuses (saved before the key was validated, or edited by
hand) never becomes a server error. Draft saves and validation report it as `SETTINGS_INVALID` at
`owner.tools`, an error that keeps the draft saveable and blocks publication. A manual start
answers 422 `SETTINGS_INVALID`, with `errors[0].path` `/tools` and a detail naming the first schema
problem and the repair: save a valid value with `PUT /settings`, or remove it with
`DELETE /settings/tools` to use the defaults. A new run started any other way cannot pin the
setting either; runs that already pinned their settings are unaffected. The gateway deliberately does not refuse to start
over it, so an upgrade never stops a gateway; `GET /settings` still returns the stored value.

A step with `fallback` entries is checked as a chain, in order: each entry's own model and effort
must resolve, and the step passes readiness when some harness in the chain is ready and every
unready harness before it is in a state that would fall back at run time: `cli-missing`,
`cli-incompatible`, `auth` or `quota`. A `transport` or `unknown` state, or an entry that was not
probed (its model did not resolve), still blocks when it comes before the first ready harness,
because the turn would try it first and its failure would not move on. The readiness warnings of
the entries admitted past, and of the backups after the first ready harness, are omitted; a
resolution error on a ready entry, such as an unsupported Claude effort, still applies. Manual
starts return `HARNESS_NOT_READY` with the blocking issues.

An entry that resolves, after model inheritance within its harness, to the same harness and model
as the step or an earlier entry (for example `{ harness: 'codex' }` beside a step that names the
Codex default model) is the error `FALLBACK_DUPLICATE` at `config.fallback.<n>`: draft saves return
it and publication blocks on it, checked against the owner's current defaults. A manual start
checks it against the defaults the run would pin and refuses with 422 `FALLBACK_INVALID` and the
typed issues; native Chat admission answers 409 `CHAT_NOT_READY`.

Step instructions are limited to 16,000 UTF-16 code units, because harnesses receive them on the
command line: a longer `instructions.template` fails schema validation at
`config.instructions.template`, and a rendered text over the limit fails the run with
non-resumable `TEMPLATE_ERROR` (`details.boundary: inference.instructions.template`).

Known limitation: loop-default model warnings always check the Codex catalog, the only supported
inference harness. Revisit this check when a second harness exists so a model inherited by nodes
using different harnesses can be checked against each relevant catalog.

## Draft conflicts (Decided, WP-F2, ADR-0015)

A draft has a version token, `draftToken`: a hash of the definition the next draft save replaces, which is the draft, or the published version when there is no draft. Equal content gives an equal token, so publishing (which keeps the content) does not change it. `GET /loops/{id}` returns it in the body and as the `ETag` header; `PUT /loops/{id}/draft` returns the new one the same way.

`PUT /loops/{id}/draft` with `If-Match: "<draftToken>"` saves only when the server copy still has that token; otherwise it answers 409 `DRAFT_CONFLICT` with the server's current token as the problem's `draftToken` extension member, and saves nothing. `*`, weak tags (`W/"…"`), and lists are accepted. Draft saves and publishes of one loop are serialized in the API process, so of two different saves with the same token exactly one wins; a stale save whose definition already equals the server draft is a no-op 200 rather than a conflict. Storage also refuses to modify a version row that is no longer a draft: a save racing a publish creates a new draft, and a published version never changes. A save without `If-Match` stays unconditional (last write wins), for scripts and the MCP `design-loop` flow. In the client, `loops.saveDraft(client, loopId, definition, { ifMatch })` sends the header and a conflict surfaces as `GraphGoblinApiError` with `code: 'DRAFT_CONFLICT'` and `problem.draftToken`.

`PUT /settings` validates the shared `defaults` value (`{byHarness:{codex:{model?,effort?}}}`). Catalog metadata default effort remains guidance, not a hidden resolver layer. Old owner `defaultModel` and `defaultEffort` values are converted offline. Deleting the `defaults` setting restores process defaults.

It also validates the `tools` value,
`{byHarness?:{codex?:{configured?},claude?:{configured?}},mcpServers?:[...]}`, where `configured`
is `inherit` or `isolated` and each server is
`{id, command, args?, env?, startupTimeoutSeconds?, toolTimeoutSeconds?}` (up to 32, unique ids, an
absolute `command`; see [tool access](06-harness-integration.md#tool-access-adr-0096)). An invalid
`tools` value answers 400 `VALIDATION_FAILED` with the issue paths and saves nothing; a valid one
replaces the whole stored value. Deleting the `tools` setting leaves no declared servers and the
process default `inherit`; runs already created keep their pinned copy.

## Template catalogue and ordinary drafts (#165)

`GET /templates` and `GET /templates/{id}` require `loops:read` and return entries shaped exactly as `{manifest}`. They perform no prerequisite, provider, GitHub or secret probes. `POST /templates/{id}/draft` requires `loops:write`, accepts only an optional name, and creates one owner-scoped ordinary loop and editable draft. It returns `{loop, draft, issues}` without publication, run, child or binding. Ordinary invalid-configuration admission remains; missing login does not block authoring.

The prerequisite, instantiate and template-instance endpoints and their client helpers are removed. Loop detail no longer carries `templateInstanceId`; the editor performs no instance-origin lookup. The remaining client methods are `templates.list/get/createDraft`. Unknown catalogue IDs return 404 `TEMPLATE_NOT_FOUND`; trusted installed-asset failures return the fixed sanitized 503 `TEMPLATE_PACKAGE_INVALID`. Arbitrary server errors remain 500 `INTERNAL_ERROR`.

The loader and dormant configured contracts/services are removed in the next bounded #165 split. The four current manifests still carry configured metadata during this integration-only interval. No deployment or stored-data cutover is part of this child.

### Ordinary run listing and pagination

`GET /runs` returns `{items, nextCursor}` in descending creation-time and run-ID order.
Reuse the returned opaque `nextCursor` as `cursor` with the same filters; `nextCursor: null` ends the
listing. Equal timestamps are ordered by ID; IDs follow creation order within one process through a monotonic ULID generator, so ties do not skip runs. The default page size is 100,
with `limit` from 1 to 500. The run repository fetches one extra row (at most 501)
to determine whether another page exists. Cursors are bounded to 256 characters,
canonical base64url encodings of strict `{createdAt: Timestamp, id: ULID}` JSON.
A malformed, oversized or noncanonical cursor receives `400 INVALID_CURSOR`.
The timestamp-only `before` filter is an exclusive time bound, not a paging cursor; it composes with `cursor` and stays unchanged on every page.
Accepted `before` timestamps are normalized to UTC with milliseconds before comparison,
so offsets and omitted milliseconds select the same page as the canonical timestamp.

Filters are `loopId`, comma-separated `status`, `parent` (a run ID or `none`),
`before`, `cursor` and `limit`. Strict query validation rejects unknown filters,
including the removed `repository`, `issue`, `pullRequest`, `head`, `mergeSha`
and `templateInstanceId`. Reads always remain scoped to the authenticated owner.
The exclusive `(created_at, id)` boundary keeps newer insertions between requests
out of subsequent pages.

A page reads run rows for the page, not for the whole history (migration `0030_run_metadata_reads`).
`runs_owner_history_idx (owner_id, created_at, id, status)` returns them in list order. It also
serves any `status` filter that includes a finished status, which can be most of the history: other
statuses are skipped inside the index, so a rare one can walk the whole index but not the rows.
Filters that match few runs find those and sort them: a run ID in `parent` through
`runs_parent_idx`, whatever the other filters, and only active statuses through
`runs_owner_status_idx`. `loopId` walks that loop's runs in list order through
`runs_loop_owner_history_idx`; with a `status` that few of them have, it reads the rows of that
loop's other runs too. No list or status read loads a cached thread:
`runs.thread_snapshot` can hold megabytes, SQLite follows such a value page by page to reach any
column stored after it, and libsql runs each statement on the event loop, so the column stays the
last one in the table. A migration that adds a column to `runs` must move `thread_snapshot` behind
it again; `run-metadata-reads.test.ts` fails otherwise.

Both `runs.list(client, query)` and MCP `list_runs` expose
`{items, nextCursor}`. Consumers never decode or reconstruct a cursor; repeat the active
filters and copy `nextCursor` unchanged into `cursor`. Pass it even when `items` is empty
because damaged rows were skipped; stop when `nextCursor` is null. Invalid statuses
(including empty or partly invalid comma-separated lists) receive `400 VALIDATION_FAILED`,
with a `/status` error explaining: "Use comma-separated run statuses."
MCP `list_runs` accepts `cursor` and its loop/status/parent filters; its parameters do not include `before`.

`GET /events` and `events.list(client, query)` return `{items, nextCursor}`, ordered by
`receivedAt DESC, id DESC`, using one lookahead row and the same 100 default / 500 maximum.
The opaque inbound cursor is distinct from a run-list cursor; malformed, oversized and
noncanonical values receive `400 INVALID_CURSOR`. The `type` and exclusive `before`
filters compose with `cursor`; keep them unchanged on subsequent pages. A cursor is a
position, not a snapshot: concurrent insertions ahead of it do not appear in older pages.
It encodes only a position; reusing it with different filters continues from that position
under the new filters. Inbound rows sharing a timestamp are ordered by ID, which follows
creation order within one process. Unknown query parameters return 400, and `before` must
be a timestamp. The inbound cursor has the same 256-character bound as the run cursor.

For bounded receipt updates, `anchor=<eventId>` re-reads a page starting at that event,
inclusive, with the same `type`, exclusive `before` and `limit` rules. It is mutually
exclusive with `cursor` (`400 VALIDATION_FAILED` if combined). An unknown anchor, one
owned by another reader, or one outside the filters returns an empty page. The server
uses one indexed lookup and one inclusive SQL range; only the requested rows are decoded,
and the usual opaque `nextCursor` continues strictly after the returned last row.
The Events page uses each loaded page's first ID and loaded size for this read, then merges
updates by ID without replacing its membership or continuation. Thus even a pending head
or hundredth row displaced by many tied arrivals keeps updating, without scanning history.
Manual Refresh responses are committed only by the latest request for that cached scope,
including after filter changes and remounts; an obsolete completion changes no rows or status.

`GET /runs/{id}/events` retains its sequence-number continuation, returning
`{items, nextAfter, hasMore}`. One raw lookahead row determines `hasMore`; an exactly full
final page returns false. Only requested rows are decoded and validated: malformed
lookahead cannot fail a healthy page, but requesting that event still returns
`STORED_EVENT_INVALID`, including when it is in the middle of a larger page. Inbound
event and run lists likewise decode only their requested rows. `read_run_events`
forwards that authoritative API result.
This sequence cursor remains a number; it is not interchangeable with list cursors.

Runs and Events append older rows through a new outline **Load more** button.
Filters remain part of the query key and every page request; changing a filter selects
its own history. Runs expose loop/status/parent selects; Events displays active `type` and
`before` filters from its URL. The control is busy only during a next-page fetch, so background polling does
not block it. End-of-list text appears after an append and receives keyboard focus
when that user-initiated load exhausts the list. Next-page failures retain the loaded rows and expanded details and
show an error with a retry through the same button. Runs retain their five-second polling;
Events retain pending-delivery polling for existing rows, with loaded membership and cursors
kept stable. A separate `limit=1` read announces newer arrivals; **Refresh** deliberately
reloads the newest page within the same filters. See [09](09-frontend-and-pwa.md) for the page behaviour (#240).

### Pinned definitions (ADR-0041)

Every run, draft runs included, executes one immutable definition record for its whole life.
`RunRecord.versionId` names it and `RunRecord.pinned` describes it:
`{ source: 'published' | 'draft', version, name, label, defaults: { owner, process }, classifiers, tools }`,
where `classifiers` maps each classifier id the definition uses to the catalog binding it calls
(`provider`, `providerModel`, `endpoint`, `primitives`, `secretRef?`; never the secret value), and
`tools` is `{ byHarness, mcpServers }`: the owner's configured availability per harness when the
run was created and the ids of the declared servers its subloop graph selects. The run keeps those
servers' definitions (command, arguments, environment) in storage for the engine; no run API,
event or MCP tool returns them.
The start responses (`POST /loops/{id}/runs`, `POST /runs/{id}/replay`, MCP `start_run`) return it,
and the first event of every run, `run.queued`, carries the same `versionId` and `pinned`, so the
SSE stream identifies the definition before anything runs. A draft start
(`{ versionId: <draft id>, allowDraft: true }`) answers with a new `versionId`: the draft snapshot
taken at start, readable at `GET /loops/{id}/versions/{versionId}` (status `snapshot`) and never
listed in the version history. Starting a snapshot directly answers 409 `VERSION_NOT_PUBLISHED`.
`label` and `name` are those of the pinned definition, so renaming or editing the loop later does
not change them. MCP compact runs (`list_runs`, control tools) include `definition`, the label.

`GET /loops/{id}/versions/{versionId}` serves a stored record of any status as the current
`LoopVersionRecordSchema` reads it, through the same response model (#525). A current-format record
that omits a field the schema defaults, such as an inference node's `harness` in a hand-authored
draft-run snapshot, is served with the schema's default. The stored row is not rewritten: such a
snapshot needs no edit to be read here and keeps its immutability protection. Before the record is
validated, the caller must own the loop (otherwise 404 `LOOP_NOT_FOUND`) and the version must belong
to it (otherwise 404 `VERSION_NOT_FOUND`). A retired Event destination still answers 409
`LOOP_UPGRADE_REQUIRED` (below). A record the current schema refuses answers the sanitized 500
`RESPONSE_INVALID`, which carries nothing from the stored record. The rule is this endpoint's: the
loop detail, version history and export serve their records as before.

**Stored definitions that predate ADR-0044 (#242).** A version, draft or draft-run snapshot saved
before exits stopped publishing Events can still hold an exit destination `{ kind: "event" }`.
It is refused before it is served or run, never dropped silently: `GET /loops/{id}`,
`GET /loops/{id}/versions`, `GET /loops/{id}/versions/{versionId}`, `GET /loops/{id}/export`,
`POST /loops/{id}/publish`, `POST /loops/{id}/runs` and `POST /runs/{id}/replay` answer 409
`LOOP_UPGRADE_REQUIRED` with the extension members `loopId`, `versionId`, `version` and `paths`
(JSON Pointers to each such destination); the `detail` explains the repair. A run already pinned
to such a definition fails before its next node with `failure.code` `LOOP_UPGRADE_REQUIRED`
(`resumable: false`, the same identity in `details`), and a parent whose subloop would start or
awaits such a loop fails with it at its subloop node. Repair: replace the destination with a
Subloop call and publish. A published version or draft that still holds one can be repaired by
removing the destination from its stored JSON by hand with GraphGoblin stopped; a draft-run
snapshot cannot be edited even then (migration 0014's immutability trigger), so delete the loop
once its runs are terminal (`DELETE /loops/{id}` still works and removes its runs and snapshots)
or reset the store. The store-level startup check does not refuse a definition whose only
departure from the current contract is such a destination (in the former channel's exact shape,
`{ kind: "event", eventType: <slug> }`), so the API starts and the refusal stays per loop. The
offline format cutover (`inspect`/`apply`) still converts every definition strictly: a store
holding such a destination needs explicit repair, loop deletion or a reset before a cutover.

**Stored definitions with the retired `capabilities` field (#713).** An inference node saved
before tool access replaced its capability slugs can still hold `config.capabilities`. Such a
version, draft or draft-run snapshot is refused exactly like a retired Event destination: the same
reads, publish, run starts and replays answer 409 `LOOP_UPGRADE_REQUIRED`, `paths` includes
`/nodes/<n>/config/capabilities`, and a run already pinned to it fails `LOOP_UPGRADE_REQUIRED`
before its next node. Repair: remove the field (and choose `tools` instead if the node needs tool
access) and publish; with GraphGoblin stopped, remove it from a stored version or draft by hand.
A draft-run snapshot cannot be edited, so delete its loop or reset the store. Imports and draft
saves that carry the field fail ordinary validation as an unknown field.

Run-list items and `GET /runs/{id}` return the canonical `RunRecord`, without
`templateSubject` or a template-store lookup. Regenerate strict clients for these
response and query changes. Existing template runtime subjects remain internal
until the later retirement; this paging change does not delete instances or bindings.

The source is either `{kind: 'implementation', runId}` for an authenticated
implementation attempt or `{kind: 'external'}` for a trusted standalone PR.
A standalone review may have both issue and attempt set to null; it then has no
issue-label or rework authority. QA requires one unambiguous linked issue.
Linked external originals start at attempt one. The API derives and persists
these identities during admission; authored run input cannot assert them.
Repository recipes remain unregistered in this foundation release.

Ordinary copied drafts use the ordinary engine resume behavior. The API installs no template admission, execution, resume or reporting policy. Dormant configured runtime modules await deletion in the next #165 split.

### Loop listing summaries

`GET /loops` returns `{items}` with `latestRun: {id, status, createdAt} | null` and an
exact `runCount` on each loop. One SQL statement selects each authenticated owner's
loops, joins its latest run through a correlated `ORDER BY created_at DESC, id DESC LIMIT 1`
subquery, and counts that loop's owner-scoped runs. The covering
`runs_loop_owner_history_idx (loop_id, owner_id, created_at, id)` index supports both
lookup and counting (migration `0016_loop_owner_history`). There is no global
history-page limit or N+1 API fan-out. A null summary with `runCount: 0` means no history.
The selected latest row's run record (including its pin), `initial_thread` and any
present `thread_snapshot` pass through the shared strict decoders used by run and
recovery readers before its summary is returned. An absent cached snapshot (SQL
NULL) remains valid: readers rebuild from the initial thread and event log. Damage in any
of those stored values makes `latestRun` null while its row remains counted; an
older run is never substituted. Only the selected latest row is decoded, not every
run in the loop. Its event log also passes the same strict decoder as recovery, in
batches of at most 100 rows, stopping at the first unreadable event, which likewise
makes `latestRun` null. Recovery logs
failures without retaining a reusable set; diagnostics scans on demand. The repository
therefore caches event readability by latest-run identity and event count (one entry
per loop). Each listing counts events using the run-event index; unchanged histories
need no event decoding or payload reads. Counting still walks that run's indexed
entries. An append or a different latest run invalidates the cache.
Cold validation is linear in the selected history up to its first bad event, with
bounded batch memory; it never scans older runs. Out-of-band edits or repairs that
leave the count unchanged require an API restart. Database failures remain errors,
not cached unavailability. Recovery refuses damaged records, threads and events
before repairing status; checking these boundaries here too prevents a valid but
stale status column from becoming a badge after
a damaged snapshot missed a terminal update, including after restart. The UI says
"latest run unavailable" and directs the operator to run history diagnostics (`GET /runs/diagnostics`).
Healthy loops remain available; database read failures remain errors. Loops refresh their summaries every five seconds; deletion confirmation uses
the exact server count.

## Gate admission and terminal outcomes (#164 E1)

Create, import, draft save, validate and publish share the gate and terminal-exit schemas and graph checks. A missing `maxPasses` points at `nodes.<index>.config.maxPasses`; node-relative issues use `config.maxPasses`. Multiple repeat markers identify the extra `config.routes.<index>.repeat`, `config.answer.options.<index>.repeat`, Noul side or Score band path. A noncyclic repeat is `REPEAT_ROUTE_NOT_CYCLIC`; a missing Limit reached connection is `PORT_UNCONNECTED` at `config.maxPasses`. Reserve `limit-reached` in all authored route IDs.

Exits are terminal: `{outcome, returns, destinations}`. `outcome` is `success` (default), `failure` or `exhausted`; `returns` is a JSONata expression or `none` (default); `destinations` defaults to `[{kind:"caller"}]` and supports caller, webhook, file and log (no Event channel; loops compose as awaited subloops, ADR-0044). Exits have no criteria, predicate, default routing or loop-back, and no output ports.

Success finishes `succeeded`, Failure finishes `failed`, and Exhausted finishes the distinct terminal status `exhausted`. Exhausted means the authored graph gave up further repetition; normally a gate's Limit reached output leads here. It is an outcome, not a resumable node failure. Every outcome evaluates the same return expression and delivers its value unchanged; Exhausted adds no wrapper or implicit last output. Use `outputs.<workNodeId>.value` when returning work output, because the preceding gate replaces `lastOutput`.

JSON event pages, SSE, generated clients and MCP use the same `exhausted` status. SSE and MCP waiting stop on it. `run.finished` carries status/outcome; `run.result` carries the return value, including on Failure or Exhausted. A failed exit outcome has no resumable failure object. See [ADR-0036](decisions/ADR-0036-decision-gates-terminal-exits.md).

### Targeted Event intake (#343)

`POST /events` requires `{loopId, type, payload?, dedupeKey?, triggerNodeId?}` and `events:write`, plus ownership of the loop. A new request selects one matching Event trigger of the current published version; ambiguous matches require `triggerNodeId`. There is no broadcast form. `events.publish(client, body)` uses this same generated request contract. MCP currently has no tool that publishes an Event, and the web app only lists inbound Events.

The 202 response is the saved Event with `duplicate`, durable `admissionId`, pinned `target: {loopId, versionId, triggerNodeId}` and current `delivery`. `runIds` is empty until atomic run admission. `GET /events` exposes the same target and delivery state. The Events page shows the linked target loop, entry trigger and admission identity even when no run has been admitted. Keyed retries return the original delivery, even across later publication, in owner/loop/trigger/type scope. Missing/invalid body fields are 400 `VALIDATION_FAILED`; foreign/missing loop 404 `LOOP_NOT_FOUND`; no published version 409 `VERSION_NOT_PUBLISHED`; unmatched/ambiguous entry 422 `EVENT_TRIGGER_NOT_FOUND`/`EVENT_TRIGGER_AMBIGUOUS`; failed key expression 422 `EVENT_KEY_EXPRESSION_FAILED`; excessive payload depth 422 `EVENT_PAYLOAD_TOO_DEEP`; unconfirmed persistence 503 `EVENT_ADMISSION_FAILED`; unreadable stored delivery on a keyed retry 500 `STORED_EVENT_INVALID`. See [08](08-triggers-and-integrations.md#inbound-events-decided-targeted-durable-admission-adr-0048) for retry, nesting and permanent key semantics. URL webhook acknowledgements remain exactly `{accepted:true}`.

Targeted Event request keys must contain 1 to 512 characters of well-formed Unicode without U+0000 (NUL) (400 `VALIDATION_FAILED` naming `/dedupeKey` otherwise); an authored key containing NUL or invalid Unicode is refused with 422 `EVENT_KEY_INVALID`. This prevents SQLite text normalization or NUL truncation from changing an accepted identity.

### Process model defaults (#205)

`GET /system/model-defaults` returns the configured process `HarnessDefaults` (`byHarness`), before loop and owner overrides. The editor uses these values to display effective inherited model and effort, including custom `GG_DEFAULTS`. It requires `system:read`, is read-only and contains no credentials.

## Gateway shutdown (#224)

`GET /system/shutdown` requires `system:read` and returns `phase`, `graceMs`,
`activeRunIds` (executors and queued family work), `unconfirmedRunIds` (native cleanup warnings),
`choices`, and optional `startedAt`, `choiceAt`, `error`. `POST /system/shutdown` requires
`system:write` and a strict body `{ "action": "drain" | "wait" | "force" }`.
The 202 snapshot awaits initial family capture so active identities are accurate. It
acknowledges the control, not completed cleanup. Invalid transitions return 409 with current
state: wait requires an open drain, and force cannot restart a failed drain observation.

Phases are running, draining, awaiting-choice, forcing, drain-failed, force-failed, exiting,
ready and stopped. The default grace is five minutes (`GG_SHUTDOWN_GRACE_MS`); expiry offers
`["wait", "force"]` without interruption. Wait has no hidden kill timer. Force is available
before expiry. A force cleanup failure offers `["force"]`: a further explicit force exits
code 1, keeping the recorded failure and lock for next-start reclamation. Earlier unconfirmed
terminations remain warnings without preventing normal completion. A drain observation
failure uses drain-failed. Ready/stopped/exiting may be too brief to observe over HTTP.
Shutdown responses also carry an opaque `controlToken` (#319). A client can send it
in `x-graphgoblin-shutdown-token` on POST. The gateway checks it synchronously before
dispatch and returns 409 with the current snapshot if the gateway incarnation changed, the
phase changed, or another control chose since the token was read. Every phase entry and
every accepted wait issue a new token, so a phase that recurs (draining, then
awaiting-choice, then draining after a wait) does not revive the earlier token. This
prevents a delayed force from acknowledging another request's newly failed cleanup or
overriding a later choice to keep waiting. The browser always sends this precondition and resets confirmation
when the token changes. Unconditional operator/API actions remain supported; signals
and the controller's force semantics are unchanged. The token is a concurrency value,
not an authentication credential. Reads require `system:read`; actions require
`system:write`, including conditional actions.

Existing `GET /runs/{id}` reads supply pinned loop names when permitted, with run IDs
as the fallback. See docs/09 for the app-wide notice.

Independent starts, replay and unrelated resume return 503 `SHUTTING_DOWN`. Events return
503 before saving any inbound record or dedupe key, so the same Event can be retried after
restart. Webhooks return 503 `WEBHOOK_ADMISSION_FAILED`. Independent queued runs remain
unstarted and durable. Drain waits for active executors, queued family continuations and
already-due family wakes. Durable input/signal waits, future timers, parents waiting on
parked children and pauses do not hold drain and survive force unchanged. While other work
holds drain open, input, signals, cancellation, timers and required children remain usable;
woken work holds drain until it finishes or parks again. After restart, past wall-clock waits
become eligible and paused runs remain paused.

Interrupted executing/queued work records `RUN_INTERRUPTED_BY_STOP` with node, attempt and
external-effect evidence; it is distinct from user cancellation or successful completion.
Only this shutdown's own unconfirmed native interruption blocks release in force-failed.
After applicable execution/delivery cleanup, SSE inspectors (including queued runs) close,
HTTP closes, SQLite closes and the lock is released. The explicit failed-stop exit instead
preserves ownership for dead-PID reclamation. See ADR-0049 and docs/11.

An intake accepted before drain can finish recording its durable run/receipt while shutdown
waits; independent runs admitted then remain queued for restart. A new closed intake returns
503 before recording anything. At the final quiescent handoff, mutating run commands are
sealed atomically with wake admission: a late command returns 503 `SHUTTING_DOWN` before
writing, while an earlier accepted wake keeps controls and SSE open until its runnable family
settles. Durable future parks and pauses still recover on the next start.

### Explicit missing-session action (#265)

`POST /runs/{id}/recover-session` requires `runs:write` and the run's owner. Its strict
JSON body is `{ "nodeId": "worker", "failureSeq": 17 }`, where `failureSeq` is the
sequence of the observed `run.failed` event from `GET /runs/{id}/events`. It returns
200 with the resumed run snapshot. Only the current `HARNESS_SESSION_MISSING` failure
with typed missing-session provenance at that inference node is eligible. Wrong
state/node, stale event sequence, repeated choice or a concurrent loser returns 409
`INVALID_STATE`; malformed/extra fields return 400, missing write scope 403 and a run
owned by someone else 404. The request cannot override model or context policy. When the missing
conversation belonged to one of the step's fallback entries, `failure.missingSession.fallbackIndex`
names it, eligibility checks that entry's harness, and the fresh session starts on that entry with
its recorded model and effort.

The action explicitly discards prior provider conversation and restarts the node's
authored task in a fresh session with the same model, effort and graph context.
`run.resumed.freshSession` durably records actor (on the event), timestamp, node,
visit, failed sequence, prior handle/origin, model/effort and
`priorContextCarried: false`. The event survives restart and completes an interrupted
resume. No request leaves the failure unchanged; `/resume` still refuses it.
The typed client exposes `runs.recoverSession(client, runId, { nodeId, failureSeq })`.

## Recovery eligibility (#256)

`GET /runs/{id}` includes `recovery`: the observed event sequence, Resume decision, per-node Replay decisions, unknown-node refusal, optional script-consent evidence and replay-source identity. Unavailable decisions have typed `code` and visible `message`; parent recovery names `parentRunId`. Each Replay entry also lists `effects` (`nodeId`, `label`, and `kind`: script, inference, subloop or delivery) that can run again on paths from that node. The list describes possible work, not a predicted branch.

Replay runs again from the chosen node as a separate run. Scripts, provider turns, child runs and deliveries after it run again for that new run. It preserves source effects/results and never re-sends the source's own recorded deliveries. Replay can use any source status and a reached node, including inference and subloop nodes. Missing sessions do not prohibit a deliberate Replay; named-session lookup may select the same missing session again. Resume uses main's recorded resumability/status rules, including completed script failures, plus parent ownership and the explicit fresh-session/uncertain-script choices.

HTTP and MCP commands require reviewed `observedSeq`; `retryUncertainScript: true` is required when retrying the current uncertain script, including paths into it. Stale or repeated intents return 409 `RECOVERY_STALE`; other eligibility refusals are 409, shutdown is 503 `SHUTTING_DOWN`, and absent/deleted/unowned runs are 404 `RUN_NOT_FOUND`. A repeated Replay identifies its existing fork with `replayRunId`, also present on the read's refused choice. See [ADR-0061](decisions/ADR-0061-recovery-eligibility.md) for precedence and text.

Resume returns the original ID. Replay returns a new ID linked by `replayOf`. Admission stores the observed intent on the fork in the same transaction as its row and first event, with a unique `(source run, node, observation)` constraint. A failed transaction consumes nothing; a lost acknowledgement finds the existing admitted fork. Repeated commands are refused with that ID. Migration 0024 reuses the indexed `replay_source_run_id` from 0022 and stores only the node and observation alongside it. Admission still revokes affected deletion consent through #412's triggers. The source execution log is unchanged, including its terminal/SSE/finalization boundary. Readable rows with unreadable current recovery evidence remain visible with recovery unavailable. Unrelated historical corruption is diagnosed with `STATE_UNAVAILABLE` when a command reconstructs that history.

Recovery snapshots use indexed evidence bounded independently of event-history length (migration 0025). An accepted parent Resume durably binds the exact child failure and observation; pending parent recovery retains ownership. A changed child observation refuses `RECOVERY_STALE`, and a new uncertain child failure requires fresh parent review and consent. Maintained HTTP and MCP callers must read recovery before each new command intent and send its `observedSeq`.

During lifecycle/status projection, `GET /runs/{id}` remains readable and all recovery actions can temporarily return `RECOVERY_STALE`, even when the row and observation sequences are equal. Refresh after projection completes. Unreadable or invalid pinned definitions similarly leave the run readable with `DEFINITION_UNAVAILABLE`; Resume and Replay return that same typed 409 refusal.

## Explicit deletion eligibility

`POST /runs/deletion-eligibility/preview` accepts `{ runIds }` (1 to 500 unique IDs) and returns `{ token, items: [{ runId, approval?, reasons }] }` without changing history. It requires `runs:read`. `POST /runs/deletion-eligibility` requires `runs:write` and accepts the same IDs, token, `action: "mark" | "withdraw"` and `confirmed: true`. Confirmation is atomic: missing/foreign records, protection or a stale token return 409 `DELETION_SELECTION_MISSING`, `DELETION_SELECTION_PROTECTED` or `DELETION_SELECTION_STALE`, with per-run reasons in problem `errors`; nothing is silently omitted. Malformed selections return 400. The server records the authenticated actor and its own time. Neither route deletes history.

Run list items, individual snapshots and MCP run summaries expose optional `deletionApproval`. MCP listings grant no consent. `DELETE /loops/{id}` has separate explicit consent covering its history and keeps [ADR-0033](decisions/ADR-0033-loop-deletion-removes-runs.md) semantics unchanged: active statuses and existing admission/pin guards refuse deletion; terminal runs need no eligibility mark or finalization guard. It removes only that loop's history even with cross-loop references, retains other loops' history, and clears surviving children's parent association. See [ADR-0060](decisions/ADR-0060-explicit-history-deletion-eligibility.md).

## Gateway health (ADR-0097)

`GET /system/health` requires `system:read` and starts no probe: it reads the shutdown phase,
the worker's own activity, run and receipt counts from the store, and the cached Ollama
discovery state. It returns `state` (`Healthy`, `Recovering`, `Waiting`, `Degraded`, `Blocked`
or `Stopped`), `phase`, `store` (`ok` or `error`), `worker` (`idle`, `busy`, `draining` or
`unknown`), `work` counts (running, queued, waiting, paused and uncertain), `integrations`
(the cached Ollama state and pending webhook and event receipts) and `safeToDrain`. It selects no
history, bodies, error details, owner IDs or thread contents. `uncertain` counts active runs
held for inconsistent pin or retry evidence until they are cancelled (docs/05) and runs whose
process cleanup is unconfirmed. When `store` is `error` the counts are zero placeholders,
`state` is `Blocked` and `safeToDrain` is false. The response is
`Cache-Control: no-store` and carries the `X-GraphGoblin-Launch-Identity`, `X-GraphGoblin-Pid`
and `X-GraphGoblin-Phase` headers.

On Windows, a gateway started by an enrolled launcher also returns `supervisor`, the watcher's
last bounded and redacted report from `service\health.json` in the launcher folder: its state
and reason code, last check and last ready time, the workflow adapter state, `watcherRecent`,
the current and external incidents and up to 32 resolved ones. Each incident has only a reason
code, times, a fixed impact sentence and fixed guidance. The field is omitted when the launcher
folder, its settings, enrollment, port, launch identity or store targets do not match this
gateway, or when the record is missing, unreadable or inconsistent. Reading it never blocks the
gateway.

`safeToDrain` is an observation, never authority. `POST /system/shutdown` accepts
`"idleOnly": true` with `action: "drain"` for a conditional maintenance stop: the request must
carry the current `x-graphgoblin-shutdown-token`, and the gateway re-reads health and its
synchronous idle facts (phase running, worker idle in the same activity epoch, nothing held,
unconfirmed or reconciling, no poll check and no voice turn in progress) before dispatch. Any
other case returns 409 with the current snapshot. An `idleOnly` request with another action is
refused.

A fresh manual drain or force from the running phase records the operator's intent in
`graphgoblin-stop.json` in the data directory, so the Windows launcher and watcher do not start
the gateway again on their own. Recording is best effort: if the marker cannot be written
safely, the gateway logs a warning and still performs the requested stop. A watcher that
observes the drain holds the gateway stopped as well; to keep it stopped without the marker,
disable automatic startup. Maintenance (`idleOnly`) drains, waits and refused requests never
write the marker.

## Storage pressure observation

Resource ownership and reference protection persist through migration 0023; explicit history approval persists through migration 0022.

`GET /system/storage` requires `system:read` and returns the cached `StorageStatus`: `state` (`adequate`, `pressure`, `no-eligible`, `unavailable`), `checkedAt`, labeled data/database volume capacities, `cleaning`, `deletedRuns`, `removedFileBytes`, `reusableDatabaseBytes`, `pendingResources` and `preservedResources`. It never grants consent, measures capacity or triggers deletion. Local paths and identities are not exposed.

`removedFileBytes` counts successfully unlinked file lengths in that pass, not guaranteed physical free blocks. `reusableDatabaseBytes` is SQLite `freelist_count * page_size`, which can grow without the OS file shrinking. Capacity is an observation at `checkedAt` and is not a claim that cleanup released that amount of disk space. Interrupted uncertain removals are not credited again. No eligible history or unprovable resource ownership means warn and retain; no reset or broad orphan sweep. See [ADR-0060](decisions/ADR-0060-explicit-history-deletion-eligibility.md) for thresholds, proof budgets and interruption handling.

Artifact downloads resolve only exact canonical `artifact:<lowercase kind>/<64 lowercase hex>` references returned by publication; noncanonical spellings are missing (`ARTIFACT_NOT_FOUND`), including uppercase, alternate separators/segments and trailing whitespace. Retained-resource proof uses that same canonical form after decoding JSON escapes. Arbitrary input strings are not artifact-resolution consent.

Workspace protection resolves configured fixed directories and recorded retained uses through native filesystem realpath, including junction/short-name aliases and aliases above missing descendants. Equal, enclosed or enclosing physical directories protect the owned workspace. Unknown resolution, non-directory ancestors and bounded-proof exhaustion keep it. Physical workspace references are recorded with use/definition changes and refreshed in bounded batches outside database locks. The final indexed reference and ownership recheck shares a short transaction with quarantine rename and durable generation recording. Thousands of retained workspace users do not force a global refusal; larger refresh sweeps continue across passes and defer staging until complete. Unknown resolution keeps resources, and alias changes after observation remain an external filesystem race described in ADR-0060. Inventory and entry-by-entry unlink happen outside the database lock and publication gate; new publications at the original path have separate ownership. No new event-write work is added. Both history and resource traversal wrap within a pass. `no-eligible` requires a concluding absence proof for approvals and potentially removable pending resources; bounded or unknown work keeps `pressure`. `preservedResources` counts all pending resources kept, including deferred work, independently of cursor position. The initial capacity sample precedes listening, but cleanup starts only after the listener is accepting requests. A failed capacity attempt records its new attempt time and empty volumes. Only live template runs without a recorded directory use carry a future-use obligation; terminal unused template history does not block workspace cleanup, including after migration. Literal templates are scoped to their known physical directory; unresolved dynamic templates remain conservatively unknown until use or termination. The configured data directory itself may be aliased; managed resource operations use its once-resolved physical root and still reject links inside it.

## Chat repair APIs (ADR-0068)

`GET /chat/pairings/readiness` is owner-only and reports whether enrollment is ready for this
computer or the configured network origin before creation. Device enrollment stays explicit.

`POST /chat/turns/:id/speech` returns `audio/wav` with the reply of one succeeded turn, for the audience
that can read the turn (`chat:write` for an owner key). It is made on request and never stored. Refusals:
404 `CHAT_NOT_FOUND`, 409 `CHAT_REPLY_UNAVAILABLE` (no reply), `SPEECH_EMPTY` (no words) or
`SPEECH_UNAVAILABLE` (not a Mac), 429 `SPEECH_BUSY` or `RATE_LIMITED`, 499 `SPEECH_CANCELLED` and 502
`SPEECH_FAILED`. See [ADR-0101](decisions/ADR-0101-spoken-replies.md).

`POST /chat/audio` requires a UUID `Idempotency-Key` and SHA-256 `X-Content-SHA256` for the raw body.
`GET /chat/audio/requests/:uploadId` reads the same audience-scoped operation without repeating its
upload. Identities bind exact content; different bytes or audience cannot reuse them. An audio turn
may include `caption`, which is part of the canonical request/hash and protected loop input.

Owner-only Voice routes use the contracts in `packages/contracts/src/voice.ts`: GET/PUT
`/chat/voice/config`; POST `/chat/voice/probe` and `/chat/voice/install`; GET
`/chat/voice/probes/:operationId` and `/chat/voice/installs/:operationId`; GET `/chat/voice/loops`;
POST `/chat/voice/preview` and `/chat/voice/stage`. Operation starts persist identity before work;
uncertain acknowledgements use their read-only status endpoints. Revision/hash conflicts refuse
before replacing configuration or the reviewed loop draft. Preview is pure, Stage is explicit and
atomic against the reviewed draft/configuration, and publication remains a separate ordinary loop
action. These routes neither publish all device clones nor grant devices access to gateway secrets.

Optional turn context metadata describes retained/omitted history pairs and the qualified context
allocation. It is evidence about admitted model input, not a promise of semantic model recall.
Regenerate the typed API client and route reference when changing these schemas.
