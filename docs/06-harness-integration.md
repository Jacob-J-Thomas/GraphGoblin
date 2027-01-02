# 06 - Harness integration

Each inference node selects its harness through `config.harness`, defaulting to `codex`.
Loop settings supply per-harness model and effort defaults; loop-level harness input is rejected.
Decision routes and temporary boolean predicates use the Codex decider; structured repair uses the structured-completion port. See
[ADR-0019](decisions/ADR-0019-inference-node-harness.md) and
[ADR-0023](decisions/ADR-0023-installed-claude-code.md).

![Harness integrations: agents reach the gateway through the plugins and the MCP server; the inference handler reaches the Codex CLI, the Claude Code CLI and an Ollama server through HarnessPort and one adapter per harness](diagrams/04-harness-integrations.drawio.svg)

How agents drive GraphGoblin over MCP, and how the engine reaches Codex, Claude Code and Ollama through `HarnessPort` ([reading notes and sources](diagrams/README.md#4-codex-claude-and-ollama-integrations)).

**Current implementation note.** The diagram follows the code, and a few passages below predate it. [Jev decider](#jev-decider-decided-m4) says `packages/adapter-jev` implements `DeciderPort` (`id: 'jev'`); `JevDecider` implements `ClassifierPort` and is reached through the classifier registry, and `ports.deciders` holds only `CodexDecider` (`apps/api/src/container.ts`). [The harness port](#the-harness-port-decided) sketch omits the optional `contextWindow?()` method and shows an older `usage` event shape (`packages/engine/src/ports.ts`). The documentation refresh is tracked separately in [#625](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/625).

The [#712 static capability qualification](research/2026-12-04-harness-controls/README.md)
records installed Codex/Claude interfaces, versioned discovery fixtures and limitations.
[ADR-0096](decisions/ADR-0096-proposed-harness-capability-policy.md), accepted by the owner on
2026-12-31, decides what an inference turn may use beyond its prompt; see
[Tool access](#tool-access-adr-0096). An inference step can also name fallback harnesses
([Harness fallback](#harness-fallback-906), [ADR-0100](decisions/ADR-0100-harness-fallback-for-inference-steps.md)).

## Native Chat workflow integration (#443)

Native Chat is an entry point into the existing engine, not a second inference implementation.
The gateway seeds one system loop with **Trigger → Inference → Context mutation → Exit**. It uses normal harness
selection, model/effort defaults and readiness checks. The inference captures plain text; the
ordinary Context mutation constructs the exact response envelope deterministically.
Seeding and device pairing make no provider request and do not silently choose a discovered model.
Each turn pins the published definition and effective defaults through native admission.
Missing CLI/authentication/model prerequisites produce actionable readiness before a new turn is
admitted; there is no substitute reply, and a provider failover happens only through
[fallback entries](#harness-fallback-906) the owner adds to the inference step.
The minimal system seed can exist published before model setup; it cannot send until ready.

The seeded inference node starts a fresh session in a temporary working directory. Its prompt
receives the current text and server-built bounded conversation history. Its
[tool access](#tool-access-adr-0096) resolves like any other step: without a loop or step choice it
follows the owner's Settings, and otherwise the process default `inherit`, so Codex and Claude
load the configured tools of the gateway's account.
Owners may edit the workflow's interior, including its harness, prompt, model, effort,
scripts, decisions and awaited subloops. Native Chat does not sandbox arbitrary owner-authored
Script commands or introduce a smart-home routing provider. Guided transcription is an ordinary
Script normalizer described below; [off-turn dictation](#off-turn-dictation-623) reuses its
configured route outside a turn and starts no turn.

The loop boundary uses the canonical `graphgoblin.chat.v1` input schema from
`packages/contracts/src/chat.ts`. The server supplies `conversationId`, `requestId`, turn counter,
current input and recent valid history. A text input is `{kind: 'text', text}`. An audio input is
`{kind: 'audio', audio: {id, mimeType, bytes, path}, caption?}`; only the server can resolve the private
absolute path. A client sends an upload id, never a path or URL. The server limits history to the
most recent twelve valid completed turn pairs and 64,000 characters, dropping oldest whole pairs.

The boundary requires one manual trigger named `chat-input`, exposed to exactly UI and API, and
the canonical `chatResponse` variable schema. The deterministic Context mutation writes the
response into `/vars/chatResponse`. Every successful exit returns exactly `vars.chatResponse` to
exactly the caller. Failure/exhausted exits may return none or that same canonical response; they
never become successful assistant messages. The public response is exactly
`{protocol: 'graphgoblin.chat.v1', reply: '<nonblank text>'}`. Strings, `text`, `message` and arbitrary
JSON are not reply aliases. The chat projection validates a successful native result again on
read, so an invalid result is `CHAT_RESPONSE_INVALID` without a reply or future-history entry.

Draft saves refuse changes to the locked trigger identity/type/exposure/canonical schema and the
`chatResponse` variable schema. Other boundary wiring issues remain saveable and block
publication/admission. A generic system-loop start, draft test or Subloop accepts text-only
protocol input, even when its published loop supports audio. Only native chat admission resolves
a new audio reference. Verified immutable native replay may retain the source audio; a new start
or caller-supplied replay id cannot grant path authority.

### Configure an audio normalizer

Audio is unavailable in the default text-only loop. To enable it, replace the trigger input schema
with the exported canonical audio-capable schema and make `chat-normalize` the only node directly
after `chat-input`. Use one of these native node configurations:

| Node    | Required configuration                                                                       | Recorded text                                                                                 |
| ------- | -------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Script  | `stdin: 'thread'`, `stdout: 'last-output'`; return JSON `{text}`                             | `thread.outputs['chat-normalize'].value.text`                                                 |
| Subloop | `output.mode: 'result-only'`, `output.resultTo.lastOutput: true`; the child returns `{text}` | `thread.outputs['chat-normalize'].value.result.text`, with its envelope `status: 'succeeded'` |

Successful Script output continues to the protected check. Unhandled exit codes fail normally;
an existing explicit exit-code mapping to `out` retains its native meaning.

The normalizer must handle text pass-through as well as audio transcription. The protected chain
is `chat-input.out → chat-normalize.out → chat-normalize-check`: the canonical expression decision
continues through `valid` into the authored workflow or through `invalid` into the failure exit
`chat-normalize-invalid` (`outcome: 'failure'`, `returns: 'none'`, no destinations). Input, normalizer
and check cannot be revisited or bypassed; the failure exit accepts only that invalid edge.
The check validates the original recorded Script object or succeeded Subloop result before a
later model/action runs. It requires exactly one key, `text`, whose nonblank string is at most
16,000 UTF-16 code units. Unknown fields, blank/overlength text and a malformed Subloop envelope
fail without continuing to later actions. Expression errors fail safely too; no coercion/repair
changes transcript content.

Use the domain's `enableChatAudio(definition, normalizer)` and `disableChatAudio(definition)`
helpers to change the canonical trigger/normalizer/check/failure chain as one edit. Enabling refuses
ambiguous continuation wiring and reserved-id collisions. Disabling can also remove a partial
chain: it uses exactly one valid existing check continuation, or requires an explicit
`{continuationNodeId}` naming an ordinary nontrigger step (`SYSTEM_CHAT_CONTINUATION_REQUIRED`).
It removes reserved voice nodes/incident edges and existing trigger-outgoing edges, restores one
trigger continuation and leaves other ordinary nodes/edges intact. For the exact untouched seed prompt,
they also switch its input reference; they do not rewrite arbitrary owner prompts. Custom
interiors must consume the recorded normalized text described above. Subloops already await their
child; do not add a `wait` property or change the native subloop result envelope. The projector
selects the extractor from the pinned node kind and independently validates the recorded value.
The owner editor exposes these edits as **Set up voice messages**, **Add voice steps** and
**Turn off voice messages**. Setup stages a real Script/Subloop configuration without executing
it; publication remains a separate action.

The normalized text must contain 1–16,000 nonblank UTF-16 code units. For an audio turn, a successful raw
run without a valid recorded normalizer result becomes `CHAT_AUDIO_NORMALIZATION_INVALID` and
does not display a reply or enter future history. A model-generated guess is never a transcript.
The session's **Configured by loop** state establishes this static contract only: an unavailable
executable or malformed external result still fails at runtime. The guided preset adds tested
Whisper.cpp and OpenAI routes; arbitrary custom normalizers remain the owner’s responsibility.
There is no browser speech-recognition fallback or speech synthesis.

Audio files live in the private `<dataDir>/chat-audio/` directory and retain their bytes for the
owner's normalizer. Unused uploads expire after one hour. Consumed files remain available while
the linked native run/history can reference them and are cleaned up with history ownership,
preserving restart recovery. They are not artifacts encoded into event text or publicly served
files. Retained used/unused/in-flight audio is capped at 64 MiB per audience and 256 MiB per gateway;
exceeding the quota refuses an upload without deleting referenced inputs. Deletion of one turn
does not retroactively erase its text from later immutable native histories. See
[the Chat frontend](09-frontend-and-pwa.md#native-chat-and-the-goblin-pwa-443) and
[ADR-0065](decisions/ADR-0065-native-chat-system-loops-and-device-pairing.md).

### Plain text capture and context admission (ADR-0068)

`output.capture: 'text'` preserves `finalText` exactly as a string, including JSON-looking answers.
It cannot be combined with an output schema. Leaving this optional field unset is equivalent to
`auto`, retaining strict existing
JSON/schema validation for other workflows; malformed structured output is never salvaged by
selecting a convenient object. The standard chat seed uses text capture and an editable 300-second
inference deadline. Existing published loops are not rewritten when the seed changes; reads keep
omitted capture fields and their existing draft tokens unchanged.

Ollama admission budgets the complete rendered prompt, model wrapper and output reserve before
sending it. Only recognized standard chat prompts may omit oldest complete history pairs. The
stored input/history stays intact and the turn exposes retained/omitted counts. Custom prompts
are never truncated. Required input that cannot fit is refused before dispatch with
`INFERENCE_CONTEXT_LIMIT`; unknown context profiles produce `INFERENCE_CONTEXT_UNSUPPORTED`.

The initial qualified profile is deliberately narrow: Ollama 0.32.15, Qwen3.5 with the observed
GPT-2/Qwen35 byte tokenizer, the unmodified single-user renderer, no preset system/messages and
`none` effort. Its allocation is at most 4096 tokens, with a 1024-token reply reserve, a 512-token
wrapper allowance and a conservative UTF-8 byte ceiling for prompt/schema input. This is not an
exact tokenizer count or the model’s advertised maximum. Other discovered models remain visible
with an unsupported/unverified reason until their profile is qualified; discovery, readiness and
dispatch share the same policy. Enabled choices/defaults are preserved. Requalification is required
when the runtime/profile changes; discovery alone is not memory or performance evidence.

### Guided voice preset (ADR-0068)

Settings → Voice saves gateway-owned configuration with revision checks. A pure preview adds the
ordinary `graphgoblin-voice-normalize` Script with a non-secret configuration snapshot; explicit
staging checks the reviewed configuration revision and loop draft hash atomically. Publishing is
separate. Device clones are listed individually. A custom normalizer is opened for manual review,
never overwritten. An editor handoff refuses dirty/restored/conflicting drafts, pauses autosave
while staging and preserves Undo after the saved baseline changes.

Local transcription uses a separately qualified Whisper.cpp executable and a verified small
English model. The guided downloader installs only immutable allowlisted model bytes, with exact
size/SHA-256, disk bounds and atomic publication; it does not install a compiler, runtime or ffmpeg.
Runtime/dependency qualification is server-owned private evidence, not a browser claim or a
version-string check. Unsupported machines can use the guided cloud connection. The setup test
transcribes a short public speech sample, records latency and unused-memory telemetry and expires its
result; changing runtime/model/configuration requires another test. Test while the usual Ollama
model is running before relying on local coexistence.

The cloud adapter uses a dedicated `voice.openai.*` secret and OpenAI transcription. Setup names
provider billing and requires acknowledgement before uploading the public sample. The chosen route
is disclosed before Send and pinned before transcription. Auto prefers a suitable local route;
cloud is used only when explicitly configured/permitted. A failed or uncertain dispatch never
silently fails over to another provider or retries a command. Text needs neither route. Caption
text precedes the transcript, and the protected canonical `{text}` check validates the combined
input before inference or other workflow actions.

### Off-turn dictation (#623)

Voice message remains the default. A Settings choice also offers Dictation
([ADR-0094](decisions/ADR-0094-configured-off-turn-dictation.md)): GraphGoblin's configured Chat
transcription, on the gateway or the configured cloud provider and never browser speech
recognition, turns one recording into text for the user to edit in the message box. Transcribing
creates no conversation, turn, run, upload or stored transcript and sends nothing; only an
explicit Send admits the edited text, as an ordinary text turn under the admission, history and
recovery rules above. This is ADR-0094's bounded exception to transcribing only inside a turn's
`chat-normalize` step; voice-message uploads, the normalizer chain and its route choice are
unchanged. The gateway implements the capability recorded in ADR-0094.

`POST /chat/audio/transcribe` takes a raw WAV body and returns `200` with a `VoiceTranscription`,
`{text, route: 'local'}` or `{text, route: 'cloud', cloudProvider: 'OpenAI'}`, whose text has
1–16,000 nonblank UTF-16 code units. The owner and paired devices can call it: it is on the exact
device route allowlist beside `POST /chat/audio`, an owner API key needs `chat:write`, and it
grants no voice-setup authority. Its OpenAPI entry describes the raw body in prose only.

Before reading the body, the route refuses a media type other than WAV (415
`CHAT_MEDIA_UNSUPPORTED`) and a declared length over 10 MiB (413 `CHAT_AUDIO_TOO_LARGE`). It then
charges its own fixed-window budget per owner and audience, sized like the voice-message upload
budget but separate from it (429 `RATE_LIMITED` with `retry-after`), and only then checks
readiness, so a refused readiness check still uses the budget. Dictation needs ready audio for the
requesting audience's own bound loop (409 `CHAT_AUDIO_UNAVAILABLE` with its readiness message) and
a ready `session.voice`, which only the guided preset produces (409 `CHAT_DICTATION_UNAVAILABLE`).
Audio readiness already requires text readiness, a published preset snapshot equal to the live
voice configuration, a ready route and no authored arguments on the built-in normalizer. Custom
Script or Subloop normalizers have no off-turn equivalent.

The body is buffered in memory up to 10 MiB. An empty body is 400 `CHAT_AUDIO_EMPTY`, a body that
fails while arriving is 499 `VOICE_TRANSCRIPTION_CANCELLED`, and a chunked body with no declared
length stops at the limit, so its client may see the connection close instead of the 413. After
the body arrives and before dispatch, the authentication policy runs again and must still name the
admitted principal (otherwise 401 or 403), and dictation readiness is rechecked without charging
the budget again. Closing the request, even during admission, aborts the transcription.

`VoiceService.transcribe` allows one dictation per owner at a time across all of that owner's
audiences (429 `CHAT_AUDIO_BUSY`); voice-message transcriptions do not count toward it. It
validates the exact bytes it dispatches as a canonical 16 kHz mono PCM16 WAV of at most 120
seconds (400 `CHAT_AUDIO_INVALID_WAV`, 413 `CHAT_AUDIO_TOO_LONG`), then pins one route from the
owner's live voice configuration with the same selection voice messages use, including its
connection-test, revision, fingerprint and seven-day checks (409 `VOICE_NOT_READY` when none is
ready). It dispatches once, with no automatic retry and no other route, and aborts when the
request closes, the voice service stops or 125 seconds pass (the preset normalizer's script limit).

The local route writes a temporary `<dataDir>/voice/transcriptions/dictation-<id>.wav`, requesting
mode 0700 for the directory and 0600 for the file, runs the configured local runtime on it and
removes it after the dispatch. A failed local attempt is quarantined under the same rule as a
voice-message transcription, which asks the owner to rerun the local sample test. The cloud route
resolves the dedicated `voice.openai.*` secret at dispatch (409 `VOICE_SECRET_MISSING` when it is
absent) and sends the recording to OpenAI; the provider may bill each request, and the response
names the route and provider.

Other dispatch failures are 502 with one fixed message, never audio, paths, provider output or
secrets, and the voice adapter's code or `VOICE_TRANSCRIPTION_FAILED`.
`SCRIPT_TERMINATION_UNCONFIRMED` and `SCRIPT_OUTCOME_UNCERTAIN` mean the local helper may still be
running and outrank cancellation. Otherwise a closed request reports 499
`VOICE_TRANSCRIPTION_CANCELLED`; the 125-second limit and a voice-service stop during dispatch
report a 502 failure instead. A blank or overlength transcript is 502 `VOICE_TRANSCRIPT_INVALID`.
The error handler sends each `ChatError` with its own status and code, `/chat/` responses are
`no-store`, and an unclassified Chat failure logs only a fixed code and returns 500 `INTERNAL_ERROR`.

Dictation stores no conversation, turn, run, upload, `chat-audio/` file, transcript or per-run
`chat.voice.route.*` record and uses no upload quota. Current limits are not approved retention or
lifecycle policy. There is no idempotency key, so a lost response cannot be recovered and a retry
is a new transcription a cloud provider may bill again; clients must not retry automatically. A failed
temporary-file removal can leave audio on disk if a helper still holds it. The gateway creates
each file exclusively, retries transient removal failures and emits the fixed
`VOICE_DICTATION_CLEANUP_FAILED` warning if cleanup cannot finish. It preserves the dispatch
outcome and does not sweep unrelated files. Current source does not establish whether reset or
backup covers it, or what the requested modes enforce on Windows. Up to 10 MiB per request is held
in memory before the busy check, bounded per audience by the budget but not across the gateway.
Cancellation uses the nonstandard status 499.

Gateway Chat and paired Goblin share the browser-local microphone preference. The client posts a single WAV,
validates the route and text returned by the gateway and inserts text into the current draft. Only the user's
explicit Send creates a turn. See [Microphone choice](09-frontend-and-pwa.md#microphone-choice-623)
and the [API reference](reference/api.md).

### Inference preparation and authored failures

A visit whose earlier prompt has uncertain delivery and no usable session stops before model resolution or preparation. A recorded missing session needs the resolved model and effort for the fresh-session action. If catalogue resolution temporarily fails, its own failure can be resumed. Preparation on an eligible visit may run earlier structured transforms and write context files in order. A preparation failure carries any previous task identity and submission as information. The existing turn and retry records supply the exact task when it is eligible to retry.

An output transform or schema repair prompt can fail after GraphGoblin receives the provider result. The winning authored failure records `details.phase = "after-result"`, identifies the last actual turn and explains that the result arrived. GraphGoblin retains the conservative submission classification and refuses Resume. A provider result alone supplies no durable acceptance marker. A stronger cancellation, timeout, pinned refusal, lost session or unconfirmed termination keeps its own recovery rules. [Authored execution failures](decisions/ADR-0088-authored-execution-failures.md)

## The harness port (Decided)

```ts
interface HarnessPort {
  id: 'codex' | 'claude' | 'ollama'; // LiteLLM is a recorded later adapter idea
  preflight(): Promise<{
    state: HarnessReadinessState;
    ok: boolean;
    version?: string;
    authenticated?: boolean;
    problems: string[];
    authMethod?: 'claude.ai' | null;
    supportedPolicies?: ClaudePolicy[];
    models?: ClaudeModelCapability[];
  }>;
  start(req: HarnessStartRequest, signal: AbortSignal): HarnessSession;
  resume(sessionId: string, req: HarnessStartRequest, signal: AbortSignal): HarnessSession;
}

type HarnessStartRequest = {
  workingDirectory: string;
  model?: string;
  effort?: Effort;
  options: InferenceConfig['harnessOptions'];
  tools: ResolvedToolAccess; // resolved and pinned by the engine; see "Tool access"
  instructions?: string; // the step's rendered instructions
  turn: HarnessTurnRequest;
};
type HarnessTurnRequest = { prompt: string; outputSchema?: JsonSchema };
type ResolvedToolAccess = {
  configured: 'inherit' | 'isolated';
  mcpServers: readonly GatewayMcpServer[]; // pinned definitions, never ids to look up
};

interface HarnessSession {
  sessionId: Promise<string>; // resolves as soon as the harness reports it
  events: AsyncIterable<HarnessEvent>; // normalised, see below
  result: Promise<HarnessResult>;
  cancel(): Promise<void>;
}

type HarnessEvent =
  | { type: 'session'; sessionId: string; mode: 'fresh' | 'resumed' }
  | { type: 'tools'; reported: { name: string; status: string }[] } // provider MCP status, when reported
  | { type: 'item'; item: HarnessItem } // message, reasoning summary, command, file change, tool call, search; `inert: true` marks evidence that performs no action
  | { type: 'usage'; inputTokens: number; outputTokens: number; cached?: number }
  | {
      type: 'submitted';
      marker:
        | 'claude.assistant'
        | 'claude.result'
        | 'codex.turn.started'
        | 'ollama.response'
        | 'fake.accepted';
    }
  | { type: 'turn-complete' }
  | {
      type: 'error';
      code: string;
      message: string;
      retriable: boolean;
      submission: PromptSubmission;
    };

type HarnessResult = {
  finalText: string;
  structured?: unknown;
  usage: Usage;
  items: HarnessItem[];
};
```

Adapters translate native events into this model. The engine never sees SDK types.

## Tool access (ADR-0096)

[ADR-0096](decisions/ADR-0096-proposed-harness-capability-policy.md), accepted by the owner on
2026-12-31, decides what an inference turn may use beyond its prompt (#713, #714, #715). The
engine resolves one access per turn from three layers, pins its inputs with the run, and hands it
to the adapter as `HarnessStartRequest.tools`; an adapter applies it or refuses the turn before
dispatch, and never drops part of it. The [Codex](#codex-tool-access-714) and
[Claude](#claude-tool-access) sections give the exact arguments.

**Configured availability.** `inherit` loads the harness's effective configuration, never forcing
a disabled extension on. On Codex that is configured plugins, standalone MCP servers, ChatGPT apps,
memories, hooks, sub-agents, goals and the `notify` program; on Claude, the user scope only
(`--setting-sources user`): the managed and user settings, user MCP servers, plugins, user skills,
claude.ai connectors and user hooks. Nothing from the turn's working directory loads on Claude:
not its `.claude/settings*.json`, `.mcp.json`, project `CLAUDE.md`, skills, agents, commands or
hooks, which an earlier step or a cloned folder could have written.
`isolated` loads none of those: only the built-in tools the sandbox allows and the gateway servers
the step selects. (Codex still reads what no switch covers, such as the skills under `CODEX_HOME`
and the personal `AGENTS.md`; see [Codex tool access](#codex-tool-access-714).) The choice resolves
per harness like model and effort: the step's `tools.configured`, the loop's
`settings.tools.byHarness.<codex|claude>.configured`, the owner's Settings
`tools.byHarness.<codex|claude>.configured`, then the process default `inherit`. Explicit sandbox,
approval, network and web-search settings win in either mode.

**Gateway MCP servers.** The owner's Settings key `tools.mcpServers` declares up to 32 stdio servers
that run on the gateway host:

| Field                   | Rule                                                                                                                                                                                                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                    | A lowercase letter, then lowercase letters, digits or `-`, at most 63 characters, unique. It is one Codex TOML key (`mcp_servers.<id>`) and one Claude prefix (`mcp__<id>__`).                                                      |
| `command`               | Absolute path of the program on the gateway host (`/…`, `X:\…`, `X:/…` or `\\…`).                                                                                                                                                   |
| `args`                  | Up to 64 arguments, in order.                                                                                                                                                                                                       |
| `env`                   | Up to 32 extra environment variables. They are plain Settings, readable by anyone with settings access and copied into the stored pins of the runs that select the server; run APIs return server ids only. Never put secrets here. |
| `startupTimeoutSeconds` | 1 to 600; the harness default when absent.                                                                                                                                                                                          |
| `toolTimeoutSeconds`    | 1 to 3,600, per tool call; the harness default when absent.                                                                                                                                                                         |

A loop's `settings.tools.mcpServers` selects servers by id for all its Codex and Claude steps; a
step's `tools.mcpServers` replaces that list, and an empty list selects none. A declared server
never runs unless a loop or step selects it, and a selected one runs in both `inherit` and
`isolated`. An id that matches a server the harness already configures is refused before dispatch,
because the harness would merge or drop one of them. GraphGoblin never edits a personal Codex or
Claude configuration: declaring servers on the gateway gives every Goblin client the same tools
through the gateway's loops.

**Instructions.** An inference step's optional `instructions.template` is a Liquid template
rendered against the same thread view as the prompt (failure boundary
`inference.instructions.template`). Codex receives the text as `developer_instructions`; Claude
receives it through `--append-system-prompt` on fresh and resumed turns.

**Pinning and evidence.** A top-level run reads the owner's `tools` setting when it is created and
pins the configured availability per harness and only the declared server definitions that its
subloop graph selects. A subloop child inherits its parent's pin, narrowed again to what it
selects, and a replay fork keeps its source's, so a Settings change reaches new runs only. The
definitions stay in storage for the engine: run APIs, `run.queued` events and the MCP tools return
`pinned.tools` as `{ byHarness, mcpServers }` with server ids only, never a server's command,
arguments or environment. A run stored before this change has an empty pin, and its definition
predates `tools`, so its Codex and Claude steps resolve to `inherit` with no servers. Before the harness is invoked, each `harness.turn` records
`tools` (`configured` and the selected server ids), the rendered `instructions` and, on a fallback
attempt, `fallbackIndex`; retries, continuations and repairs reuse them exactly. When the provider
reports its MCP servers, the run records `harness.tools` with each server's name and status in the
provider's words, never its configuration. Claude reports them whenever its launch can load MCP
servers; Codex's event stream reports none.

**Ollama** is tool-free: it always resolves to `isolated` with no servers, its steps refuse
`tools.configured`, `tools.mcpServers` and `instructions`, and the editor shows no tool controls
for it.

**Structured judgments.** LLM decisions and output-transform and coerce repairs always run
`isolated` with no servers (`TOOL_FREE` in `packages/engine/src/ports.ts`), whatever the loop or
Settings say: a classification gets no configured plugin, app, memory, hook or server.

**GraphGoblin's own plugin** never loads inside a loop turn (ADR-0096 §2); the adapter sections
say how each harness excludes it. An independently configured MCP server that points at the
gateway, such as one added with `codex mcp add` or `claude mcp add --scope user`, is not the plugin: `inherit`
loads it with its service authority ([security](11-security-and-distribution.md#execution-posture-decided)).

**Validation and admission.** A stored `tools` setting the contract refuses, saved before the key
was validated or edited by hand, is reported as `SETTINGS_INVALID` at `owner.tools` on draft saves
and validation and blocks publication; a manual start answers 422 `SETTINGS_INVALID`. The gateway
still starts. Repair it with `PUT /settings` or `DELETE /settings/tools`. A Codex step that sets
`instructions` while its raw overrides also set `developer_instructions` breaks a static rule,
because Codex would receive two sets of instructions; it is refused at
`config.harnessOptions.configOverrides` like the other static harness rules. A draft save reports
a selected id the owner's Settings do not declare as `MCP_SERVER_UNKNOWN` at `settings.tools.mcpServers.<n>` (the loop's list) or
`config.tools.mcpServers.<n>` (a step's). Validation and publication block on it, and a manual start
checks every definition it pins against the tool settings it would pin and refuses with 422
`TOOL_ACCESS_INVALID`. Scheduled, webhook and other starts do not run that check: a run whose step
selects an id its pin does not declare, for example after the server was removed from Settings,
fails at that step with `EVALUATION_INVALID_CONFIGURATION` (`details.code: MCP_SERVER_UNKNOWN`)
before any provider work, and is not resumable.

## Harness fallback (#906)

An inference step may list one to three `fallback` entries, `{ harness, model?, effort? }`, tried in
order when its harness refuses the authored turn as unavailable (quota, sign-in, installation, an
incompatible CLI or an unavailable model) and the turn showed no command, file change, tool call or
search. Each entry starts a fresh session with the same rendered prompt and instructions, its model
and effort inherit within its own harness, and its tool access is resolved for its harness. The
step must use a fresh session, and every entry must pass its harness's policy for the step's
options, tools and instructions, so Codex raw `configOverrides` stay valid only in an all-Codex
chain, and an entry that resolves, after model inheritance, to the same harness and model as the
step or an earlier entry is the error `FALLBACK_DUPLICATE`. Adapters mark items that perform no
action `inert` (`HarnessItem.inert`): Claude's launch and policy evidence, its `StructuredOutput`
carrier and Codex plan updates. Those, like message, reasoning and error items, never stop the
chain; every other item is a possible effect, including a Claude inherited hook or plugin
installation and a Codex item that started but never completed. The guard sees only what a
harness reports: Codex's `exec --experimental-json` stream reports nothing about configured hooks
in an `inherit` turn, and a Claude `SessionEnd` hook emits no record, so the guard cannot see their
effects. Readiness looks at the chain in
order: a step is admitted when some harness is ready and every unready harness before it is in a
state that would fall back (`cli-missing`, `cli-incompatible`, `auth` or `quota`); a `transport`,
`unknown` or unprobed harness ahead of it still blocks. The execution and recovery rules
are in [the execution engine](05-execution-engine.md#harness-fallback-906) and
[ADR-0100](decisions/ADR-0100-harness-fallback-for-inference-steps.md).

## Native Ollama and discovered models (#443)

Ollama is a native Inference harness implemented in `packages/infrastructure/src/ollama/` through
the Node HTTP transport. It calls `/api/chat` directly with the exact selected model identifier,
the already-rendered prompt as one user message, streaming enabled and the node's JSON Schema
when present. It uses no CLI, OpenAI compatibility shim, external SDK or standalone chat worker.
The existing engine still owns prompt/context transforms, structured-output validation,
transcripts, usage, cancellation and recovery. Ollama is an Inference option; generic LLM
decision evaluation and structured repair retain their existing provider contracts.

### Connect and discover

One gateway-wide connection supplies the gateway-wide model catalog. Configure its origin and
enabled state in Settings. Before a saved connection exists, the defaults are
`GG_OLLAMA_ENABLED=true` and `GG_OLLAMA_URL=http://127.0.0.1:11434`; a saved connection takes
precedence. An origin may use HTTP or HTTPS and must contain no credentials, query, fragment or
path beyond `/`. The owner may select a local/LAN service or a trusted proxy; not every selected
server or model is necessarily local. GraphGoblin does not install/start Ollama, forward its
management key, manage proxy credentials or download/pull models.
Services requiring sign-in are unsupported by this adapter; it sends no authentication credential.

Startup schedules discovery immediately after storage is ready. Saving, enabling or changing a
connection also attempts it immediately, then an enabled gateway refreshes every five minutes
without Settings being open. **Refresh Ollama models** beside the model list requests a refresh
and coalesces with one already running. A connection save remains saved when discovery fails;
the returned discovery state explains the failure. Disabling or stopping cancels scheduled
discovery. Saving the connection off also blocks all new Ollama HTTP work and closes open gateway
discovery/preflight/inference requests; work already accepted by the remote server may continue.
No unload/remote-stop request is sent. A response/status from a prior connection revision cannot
overwrite the current catalog or discovery status.

Discovery reads `/api/tags` and bounded `/api/show` metadata. A complete snapshot reconciles the
catalog atomically. A partial/failed scan preserves the previous complete snapshot and last
success time; a successful empty list marks previously known models missing. Scans are bounded to
256 models, four concurrent detail reads, five seconds per metadata request, thirty seconds per
scan and 2 MiB per response. Cached details are invalidated when their digest or connection changes.
These operations never generate text, load/unload a model or change owner defaults.

Discovered rows use the exact server-reported names, namespaces and tags and remain harness-managed:
the owner can enable/disable them, not edit their metadata or delete them. A newly supported model
starts enabled; refreshes preserve the owner's enabled preference, stored selections and defaults.
Missing or unsupported rows remain visible with their availability reason. They cannot start new
runs, but reappearance can restore availability without losing that preference. Availability and
enablement are separate: `MODEL_UNAVAILABLE` is not `MODEL_DISABLED`. Catalog, picker, publication
and runtime resolution read the same availability facts. A server outage does not erase the last
complete catalog; service readiness can still block a run. A model removed between discovery and
dispatch fails visibly without substitution or an automatic pull. The recorded digest is discovery
metadata, not a guarantee that an Ollama tag always points to immutable weights.

After startup migrations, current connection state governs public/runtime catalog reads. Off projects **Ollama is off
in Settings**, and metadata from a different/absent connection revision projects **Not yet listed
at the new address**. Both use unavailable `missing` state while preserving the snapshot and
owner Enabled choice. An address change does not pretend old models were checked at the new
origin; only a complete current enabled-revision scan restores availability. Failed scans retain
usable last-complete availability only within the same revision, never across origins.

An explicit structurally valid Ollama process model in `GG_DEFAULTS.byHarness.ollama` defers
catalog-dependent validation, so first startup and later offline/missing/unsupported-model
restarts keep Settings available for correction. JSON/schema/effort-enum validation still applies;
an effort-only process default without a model is unresolved. A model-only default stays partial,
with no implicit effort. Owner/loop default authoring keeps its usual validation. The actual
selected inference still requires the exact enabled/available model and supported effort before
publication/admission/execution; an absent Ollama row is restorable `MODEL_UNAVAILABLE` until
discovery succeeds. No startup generation, synchronous remote probe, default substitution or
default rewrite is introduced. Codex/Claude process-default refusal semantics are unchanged.

For an existing current-format store, startup validates process defaults read-only against the
established catalog before mutable storage or additive migrations. This early view needs no
discovery tables; normal discovery-aware reads begin after migration. Existing Codex/Claude
refusals still happen before database writes, and a normal upgrade needs no reset or format conversion.

### Supported inference controls

This increment supports text and structured JSON in **fresh** conversations only. It supports no
tools/tool calls, plugins, MCP, context-file reads, web search, images or native audio. Use
`session.policy: 'fresh'`, `sandbox: 'read-only'` and `approval: 'never'`; `tools` (configured
availability and MCP servers), `instructions`, raw config overrides and context files must be
absent or empty, and tool network/web-search flags must be false. Put instructions in the prompt
instead: Ollama context admission is qualified for the prompt alone.
Those policy labels describe a tool-free model request, not OS confinement of the Ollama server.
Chat's explicit bounded history makes multi-turn Chat possible with a fresh request per turn;
audio first passes through the configured workflow normalizer and reaches Ollama as text.

Effort choices come from detected capabilities rather than the Codex effort table:

| Reported capability                                                             | Offered control                                 |
| ------------------------------------------------------------------------------- | ----------------------------------------------- |
| No thinking capability                                                          | `none`; omit `think`                            |
| Thinking metadata explicitly supports `false`                                   | `none` maps to `think: false`                   |
| Named values exactly matching `low`, `medium`, `high`, `xhigh`, `max`           | The identical canonical name                    |
| Absent/null thinking metadata, with the supported Qwen3.5 server family profile | `none` maps to `think: false`                   |
| Thinking capability without a supported explicit false/named control or profile | Unavailable, with an unsupported-control reason |

An on/off-only model offers `none` when false is explicit; `true` and unknown names are not renamed
to invented intensity levels. The catalog prefers `none` as its default when available, then an
exact supported reported default, then its first supported canonical level. This is catalog
guidance, not permission to select a model or overwrite owner defaults. Configure a model and
supported effort at the node, loop or inherited owner/process defaults as usual. The adapter
rechecks its proven control metadata before dispatch.

The bounded Qwen3.5 profile requires server-reported `qwen35` family (or explicit `qwen3.5`
renderer) plus completion/thinking capabilities; it is never guessed from a model-name substring.
Explicit thinking metadata takes precedence. Other unknown thinking-capable families without
supported controls remain unavailable. This profile follows the official
[boolean thinking API](https://ollama.com/blog/thinking) and
[Qwen3.5 renderer behavior](https://raw.githubusercontent.com/ollama/ollama/main/model/renderers/qwen35_test.go).

### Readiness, completion and recovery

Ollama preflight is a bounded service/protocol probe without generation. A ready result does not
prove every model fits the server's memory or has completed a turn; service failures use service
connection guidance rather than CLI installation/login instructions. In the system/CLI diagnostic,
unused unavailable/off Ollama is a warning; an explicit Ollama process model makes an unavailable
service a failed diagnostic. Its default-model check awaits discovery when unknown, then checks
known availability, Enabled and exact effort. An explicit Ollama process model with no Codex
process-default entry also makes unavailable Codex a warning and omits its undefined-model check;
other Codex/Claude checks retain their existing policy. These reports do not become a startup or
run-admission gate; selected-node readiness remains authoritative.

CLI preflight reads a saved Ollama connection without writes only from a current, fully migrated
readable store. For an existing pending/unsupported/unreadable store it defers the Ollama probe
with a warning and no HTTP, rather than guessing environment settings over an unread saved Off
choice. A genuinely missing database, or a missing connection row in a current store, may use
environment defaults. Preflight never initializes that row or starts discovery.

Inference requires a terminal
`done: true` frame. Malformed/truncated streams, server errors, unexpected tool calls and missing
terminal completion fail without promoting partial content to a reply. Thinking content is never
the final answer. Frames are bounded to 1 MiB and total streamed/final content to 8 MiB. Usage comes
from terminal counters; missing counters are zero rather than estimates. Native JSON Schema
format support still passes through engine validation.

The local `ollama:<id>` handle correlates native evidence; it is not a resumable provider session.
Authored `resume-own`, `resume-previous`, `resume-named` and enabled same-session schema repair are
rejected. `resume` reports `HARNESS_SESSION_MISSING`; existing explicit **Start fresh** recovery is
the available action. Invalid structured output fails normally. A transport failure after dispatch
may be delivery-uncertain and is never automatically repeated. Cancellation closes the request and
reader; it does not claim remote computation stopped or unload the model. Node/run deadlines
remain the generation limits, without a hidden total generation timeout. An origin/revision change
cannot retarget or abort a model turn already dispatched; new/unsubmitted work checks the current
revision before dispatch. Explicit owner disable closes open requests with truthful delivery
state, without a remote-stop guarantee. See
[ADR-0066](decisions/ADR-0066-native-ollama-and-model-discovery.md).

## No-turn readiness (#179)

For Codex and Claude, readiness describes CLI prerequisites, independently of catalog enablement. `ready` confirms
version, required CLI flags and local login; Claude also verifies the effective launch policy
through its zero-query initialization protocol. It never promises account access to a model.
The `models` field lists adapter identities and efforts, even when the CLI is not ready.
No probe checks entitlement through inference. Claude initializes a nonpersistent native
session with a fixed whitespace-only `shouldQuery: false` message to obtain launch metadata.
It has no meaningful prompt or synthetic/meta flag, so native noninteractive empty-input
rejection also prevents inference if the explicit field is absent.
Ollama instead probes its configured HTTP service as described above; it has no CLI/login prerequisite.

| State                 | Meaning and next action                                                                                                                                                                   |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checking` (web only) | No result exists yet. A recheck keeps the last result instead; this is not a server readiness result.                                                                                     |
| `unknown`             | Timeout, cancellation, empty/unrecognized login output (even after exit 0) or another inconclusive probe. Login stays unestablished. Check the CLI and retry; model support is undecided. |
| `ready`               | Required CLI capabilities and local authentication passed, including Claude effective launch policy; account model access remains untested.                                               |
| `cli-missing`         | Executable not found. Install it or correct the configured binary path, then retry.                                                                                                       |
| `cli-incompatible`    | Version or required CLI capability failed verification. Update the installed CLI and retry.                                                                                               |
| `auth`                | Positive sign-out, wrong Claude account method or authentication-error evidence, including explicit HTTP/API 401/403. Run `claude auth login` or `codex login`, then retry.               |
| `quota`               | Explicit HTTP/API 429 or allowance/rate-limit diagnostic, even beside incidental network advice. Check account allowance and retry when permitted; preserve the model.                    |
| `transport`           | Explicit connection or temporary provider-service failure. Check connectivity/service status and retry; preserve the model.                                                               |

Only user-disabled models (`MODEL_DISABLED`) or identities absent from GraphGoblin support
(`MODEL_NOT_IN_CATALOG`) mean model unavailable.
A failed catalog fetch is unknown, not removal. An effort or wrong-harness configuration error
is reported separately. This change adds no retirement, substitution or usage-recovery behavior.

Claude probes its configured executable (`GG_CLAUDE_BINARY`; otherwise
`%USERPROFILE%\.local\bin\claude.exe` on Windows, or the
[macOS discovery](#native-macos-813) result on macOS) in a fresh empty directory: version (minimum 2.1.358), help with the hidden `--max-turns` parser check,
and local auth status. After those prerequisites pass, it initializes each supported launch
policy with `--no-session-persistence` and native `shouldQuery: false`. The same accumulator
that checks a real turn verifies the probe's model, account source, permission mode, tools, MCP
servers, plugin provenance and skill provenance. Each probe uses `CLAUDE_MODEL` at `low`, without
`--json-schema` or the `StructuredOutput` carrier, in the empty temporary directory. Checks for
the selected turn's model identity, schema carrier and workspace remain runtime-only.
The probe requires a successful zero-turn result with zero
API duration, cost and token usage and empty model usage; incomplete or incompatible metadata
cannot report ready. Settings and `/harness/preflight` consume this same result. See the
[source qualification](research/claude-no-query-2.1.326.md). Help must advertise every launch flag, including `--model` and `--effort`, and, since tool access (#715), `--mcp-config`, `--settings`, `--append-system-prompt` and `--include-hook-events`. The probes initialize the base `isolated` launch policies.
Codex probes the SDK-bundled CLI or `GG_CODEX_BINARY`: version (bundled 0.179.0, compatibility floor 0.160.0),
`exec --help`, `exec resume --help`, then `login status`, also in a fresh empty directory.
The exec help must advertise `--json`, `--model`, `--sandbox`, `--cd`, `--skip-git-repo-check`,
`--output-schema`, and `--config` (the SDK uses the latter for reasoning effort and policy).
Each command has a 15-second deadline; none requests model inference. Advertised flags
establish syntax only; runtime verification still owns model/effort execution truth.

Draft create, template-draft create, import and save validate catalog/configuration only: they
never probe CLI readiness or wait for a provider prerequisite. Readiness cannot reject a draft.
The editor obtains readiness separately from `/harness/preflight`.
Explicit validate, publish, preflight and manual API/MCP trigger start use an operation-owned memo.
Each referenced harness is probed once per operation, including failures and multiple nodes;
distinct harnesses are probed concurrently. Concurrent requests own separate memos; nothing is
retained on the container or module. Run admission pins the checked version and rejects failed
prerequisites before starting a turn. Readiness issues use `HARNESS_READINESS_<STATE>` (hyphens
become underscores); catalog/configuration issues retain their existing codes.

Claude's ready `models` list also constrains the effective model and effort (#205). Manual
admission resolves each pinned inference/LLM selection with the run's pinned owner/process
defaults and its definition's loop defaults, rejecting `EFFORT_UNSUPPORTED` on the node before
recording the run. Request resolution in the engine checks the catalog before every adapter
request (manual and automatic starts, subloop children, resumes and recovery) and does not probe
the CLI per request: Claude's catalog rows are seeded from the adapter's own capability table, so
the catalog check enforces the same efforts. An unknown or unready probe retains the existing
readiness handling; no capability check substitutes a model or effort or claims provider
entitlement. The editor intersects the same ready capabilities with the catalog's effort choices.

Manual UI/API/MCP trigger start checks the engine's frozen root definition (published version or
draft snapshot) and every executable pinned subloop definition, recursively. Both `latest` and
numbered child references use the published records the engine prepared for this start, never a
child's draft or a publication that arrives while a probe is pending. A breadth-first walk visits
each version once at its shallowest depth, protects cycles and applies the execution handler's
configured subloop depth limit (or that node's override, at most 64). Harnesses shared by parent
and children share one probe; distinct harnesses are probed concurrently. An unready descendant
returns 422 `HARNESS_NOT_READY`, with the child loop name, loop/version ids and node id in its
issues, before any parent run, queued event, draft snapshot or mutation is committed.
The engine commits the same checked intent after probing and revalidates that its versions still
exist; slow probes do not hold the shared admission/deletion lock.

Replay, scheduled and webhook admissions, internally started subloops and resumes do not gain
this manual trigger-start preflight; their existing execution checks remain in place and can
fail after earlier nodes have run. In particular, replay can return 202 with an unready harness,
execute preceding mutations, then fail when it reaches that harness. Unresolved child references
retain their existing `SUBLOOP_NOT_FOUND` execution behavior. Readiness is an admission-time
observation, not a guarantee of later account access.

`/harness/preflight` exposes seven server states. `checking` is a web-only request state.
`authenticated` is absent if login was not checked or could not be established; false requires
positive signed-out evidence. Claude parses auth-status JSON even on
exit 1 (`loggedIn:false` or an explicit nonempty non-Claude.ai account method). During auth status,
explicit `Not logged in` text on stdout or bounded stderr confirms sign-out even on exit 0.
Empty output, `{}` or an unrecognised login response on exit 0 is `unknown`, with no `authenticated` field;
a successful exit alone establishes no login fact. A recognised Claude.ai status or Codex
"Logged in" status establishes true; an explicit signed-out status establishes false.

No-turn diagnostic precedence is CLI-syntax errors first, explicit HTTP/API 401/403 (`auth`),
429 (`quota`) or 5xx (`transport`) next, then connection errors/wording, then quota/auth keywords.
Thus incidental "network" advice cannot override 401 or 429, while connection errors such as
`ECONNREFUSED` still outrank incidental auth words in server/refresh diagnostics. Version numbers
are not HTTP status evidence. Diagnostic log records (a timestamp, a level, any spans and the
target that logged it, such as an MCP server transport's `rmcp::…` OAuth failure), with the
lines that continue them (indented, blank or `Caused by:`), are not evidence for any state, and
the `Not logged in` sign-out text above does not count inside one, on stdout or stderr: an MCP
server's own sign-in problem never marks Codex or Claude `auth`, while the CLI's own sign-out
still does. Claude's bounded stderr window keeps the last 8 KiB; once older output is dropped,
the window's first, partial line is not evidence either.
For Claude's unstructured diagnostics, recognised stderr wins
over conflicting stdout because stderr is the CLI's primary error channel; stdout is consulted
when stderr is absent or classified `unknown`, so an unrelated warning cannot hide stdout quota.
Positive Claude auth-status sign-out evidence (structured or explicit text) is handled separately;
process start, timeout, cancellation, overflow and unconfirmed termination remain authoritative.
Lost check output comes next: a check whose stdout or stderr could not be read infers no state,
sign-out included, from what it captured (#364).
None of this inference applies to
model-turn stdout or changes turn retry eligibility.
Harness checks in `/system/preflight` carry state alongside the system's `ok`/`warn`/`fail`
severity. Each problem is one detail sentence and one action ending "then retry preflight"
(`readinessMessage` in the domain package); a specific detail, such as the CLI version below the
minimum or the missing option, replaces the generic one rather than being followed by it.
Web queries retain their existing two-second stale interval and focus refresh.
[Frontend readiness behavior](09-frontend-and-pwa.md#claude-readiness-and-saved-selections)
describes first load, background rechecks, offline pauses, completed lookup failures, Retry
controls and transport wording, including the distinction between the Settings card and fields.

Process lifetime was measured with installed no-turn commands under the product runners on
native Windows. No surviving new native process was observed in the recorded before/after
listings; no orphan-process fix is prescribed. This bounded observation does not prove general
turn or descendant lifetime. See the [WP-F1 evidence](qa/2026-10-19-wp-f1-readiness/README.md).

## Codex adapter for 1.0 (Decided)

### Facts the design relies on

The [original SDK investigation](research/codex-sdk.md) dates from 2026-10-02. The [0.179.0 upgrade checks](qa/2026-12-20-846-bundled-cli/README.md) cover the adapter paths used here.

- `@openai/codex-sdk` is Apache-2.0 and requires Node 18 or newer. It is pinned exactly at 0.179.0. It depends on `@openai/codex` at the same version, which ships the native CLI, and by default runs that bundled binary (the adapter's `codexBinary` option overrides it). It exchanges JSONL events with the CLI over stdio.
- Threads persist under `~/.codex/sessions` and can be resumed with `resumeThread(id, options)`.
- `run` and `runStreamed` accept an `outputSchema` for structured output and an AbortSignal.
- `runStreamed` yields `thread.started`, `turn.started`, `item.started|updated|completed`, `turn.completed` (usage), `turn.failed`, and `error` events.
- The client accepts `codexPathOverride`, `env`, `baseUrl`, `apiKey`, `config` (flattened to dotted `--config` keys), and `configOverrides` (raw `key=value` strings). Thread options are `model`, `modelReasoningEffort`, `sandboxMode`, `approvalPolicy`, `networkAccessEnabled`, `webSearchMode`, `webSearchEnabled`, `workingDirectory`, `skipGitRepoCheck`, `additionalDirectories`, and `threadSource`.
- Reasoning effort values used are `low`, `medium`, `high`, `xhigh` and `max` (`model_reasoning_effort`), as the CLI's own model catalog lists them per model (see "Model catalog").
- Codex has a native Windows sandbox since March 2026, and plugins bundling skills, MCP servers, and connectors since CLI 0.117.0.

The SDK sends the selected model and effort on both fresh and resumed turns. For resume it appends `resume -- <thread-id>` after the thread options.

### Authentication (Decided)

GraphGoblin uses the machine's existing Codex login, which may be a ChatGPT subscription. It never stores or proxies Codex credentials. The adapter's `preflight` runs the CLI to confirm it is installed and authenticated, and the settings page shows the result. If an API key is desired later, it is passed through `env`, never persisted by GraphGoblin.

### Mapping inference config to the SDK (Decided, verified in M4)

An enabled GraphGoblin catalogue entry or a ready preflight does not establish that the selected
model is available to the API process user's actual Codex login and provider endpoint. Preflight
checks installation, supported CLI capabilities and authentication without requesting a model turn.
The bundled CLI's static model/plan metadata is not a live entitlement check. The October 2026
ChatGPT-account refusal for `gpt-5.5` in [#427](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/427)
is dated evidence, not a universal current restriction or proof that an API key always fixes it.

For a Codex inference turn's structured HTTP 400 `invalid_request_error`, the adapter keeps the provider's explanation
as `HARNESS_ARGUMENTS_REJECTED`; the run records `HARNESS_TURN_FAILED` with that adapter code and
does not offer Resume. An account/endpoint explanation is evidence for that refused request,
not a diagnosis for every unavailable model or unknown provider error. Deliberately choose a
model supported for that login/endpoint, or change the login/endpoint as the API process user;
correct the applicable definition/default, restart the API if process defaults changed, and start a new run. GraphGoblin does not substitute
another model or globally disable a seed from one account's refusal. See
[model-access troubleshooting](guide/07-troubleshooting.md#codex-model-unavailable-for-this-account-or-endpoint).

LLM decisions deliberately omit provider text: the same refusal maps to `DECIDER_HTTP_ERROR`
and a non-resumable `EVALUATION_PROVIDER_FAILED` with “Decision provider request failed.”
That run record cannot establish an account-specific cause. Diagnose the selected decision
model/login/endpoint separately; this change does not expand the decision's diagnostic boundary.

The adapter sends the supported thread settings below explicitly on every session. Their SDK CLI arguments follow `config` overrides and win over the corresponding keys in `configOverrides` or `config.toml`. Other keys, including Windows sandbox backend selection, remain inherited unless overridden. This precedence alone does not establish the enforcement effect of every other sandbox-related key.

What a turn loads from the machine's Codex configuration, and the `--config` layers that decide it, follow its tool access; see [Codex tool access](#codex-tool-access-714).

Configuration errors reported by the CLI retain their pre-submission refusal. Plugin inheritance follows normal CLI resolution, rather than checking package health: CLI 0.160.0 was observed to silently skip unknown plugin IDs and missing plugin MCP files. A successful turn does not prove every configured plugin loaded. System preflight adds an informational `plugins.codex` warning after Codex CLI/login readiness succeeds, and Settings shows the same scope notice in the Codex card (#442): loaded plugin tools are not verified by this check. Readiness, authentication, normal inheritance and node overrides remain unchanged. The notice starts no inventory, app-server or provider probe. Supported CLI inventory can help investigate, but configuration and tool lists do not establish complete loaded-plugin health; see [missing Codex tools](guide/07-troubleshooting.md#codex-plugin-tools-are-missing).

Every listed server name and every segment of a node's override key must be one plain TOML key (letters, digits, `_`, `-`), and not `__proto__`, `constructor` or `prototype`. The shared contract checks raw authored keys before record parsing, including dotted keys, nested tables and tables inside arrays. The editor and API reject an invalid key with its field path instead of discarding it; publication also checks retained drafts and reports `CODEX_CONFIG_KEY_INVALID` on the inference node. Ordinary scalar values, valid tables and dotted keys keep their existing behavior. A previously stored invalid-key draft remains unchanged when publication is refused. Such stored definitions must be corrected before restarting with this contract, because the existing store guard refuses invalid definitions (see the CHANGELOG upgrade note).

A listed server name that breaks this rule refuses the turn with `HARNESS_TURN_FAILED` (resumable once the machine's configuration is fixed). The adapter independently checks overrides with the same key rule and refuses them with `HARNESS_INVALID_CONFIGURATION`. The run records this as a non-resumable `HARNESS_TURN_FAILED` with that adapter code, so the node must change. Both are definitely not submitted. Existing HTTP reserved-key guards continue to apply before contract validation.

API request-schema paths preserve literal authored member names with RFC 6901 escaping, including
`/` and `~` and nested array positions ([API error responses](07-api-and-streaming.md#error-responses-decided)).
Recovery of a manually edited stored row needs more than removing its bad override key: if its
defaulted harness was omitted, explicitly store `harness: "codex"` in the node configuration as
part of the operator correction on the stopped target store, alongside the key repair. Normal
API writes already materialize that value. Startup and input-schema validation do not rewrite a
stored omission; key-only repair can allow startup while GET and publication still fail. The
CHANGELOG recipe identifies the target and full backup procedure, limits any copy rehearsal to
offline checks without a gateway, and requires both discovery queries plus exact stored-text
readback because SQLite's affected-row count alone does not prove a quoted member changed. Before
restart, correct applicable editable rows, resolve invalid-key discovery results and choose a
deliberate disposition for any actually incompatible snapshots. An omitted harness alone in an
immutable snapshot is accepted by definition parsing. Its explicit version read,
`GET /loops/{id}/versions/{versionId}`, serves an otherwise valid snapshot with that omission
using the current schema's default, effective `codex`, without changing the stored row (#525).
That read keeps its owner, matching-version and retired Event checks and still answers the
sanitized `500 RESPONSE_INVALID` for a record the current schema refuses. The rule is this
endpoint's: loop detail, version history and export serve their records as before
([explicit version reads](07-api-and-streaming.md#pinned-definitions-adr-0041)).
Preserve the snapshot and its history.
If recovery uses a fresh store, adopt that store's configuration and credentials and use the loop
ID returned by import. An incompatible snapshot still blocks the original database. After the
operator starts the chosen store for normal service, authenticated read-only GET verifies
its served draft/current definitions; offline checks cover other retained versions. Verification
does not publish owner drafts or start runs. Publication and restart tests use separate synthetic
fixtures with fake harnesses and timers disabled, not a copy of the owner's store. No runtime
converter or backfill is provided (ADR-0062).

Whatever its tool access, a loop turn still inherits from the machine:

- the login, the model catalog and the account's model access;
- the CLI's Windows sandbox backend selection (`windows.sandbox`), unless an explicit node
  config override supplies it. The SDK's `sandboxMode`
  becomes the separate `--sandbox` permission level; it does not select that Windows backend.
  GraphGoblin supplies no dedicated backend selection. The inheritance alone
  is not evidence that the node's sandbox permissions were weakened;
- the CLI's other built-in features at their defaults. This includes the code-mode host (`codex-code-mode-host.exe`), which is the CLI's own tool host, not an extension: without it a turn runs no command;
- the rest of `config.toml` that no node setting or isolation switch covers, such as project trust, model providers, `service_tier`, `personality`, `shell_environment_policy`, the skills under `CODEX_HOME` and the personal `AGENTS.md`. These familiar defaults are accepted by the owner's D2 decision, rather than left unresolved; `isolated` does not remove them.

| Inference config                                  | SDK mechanism (`@openai/codex-sdk` 0.179.0)                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `model`                                           | thread option `model` (`--model`); default from the engine's model resolution, else the adapter's `model` option (`gpt-6-luna`)                                                                                                                                                                                                                                                              |
| `effort`                                          | thread option `modelReasoningEffort` (`model_reasoning_effort`); every level is sent under its own name except `none`, which is sent under the model family's name for it (below); the catalog limits which a model offers                                                                                                                                                                   |
| `harnessOptions.sandbox`                          | thread option `sandboxMode` (`--sandbox`): `read-only`, `workspace-write`, `danger-full-access`                                                                                                                                                                                                                                                                                              |
| `harnessOptions.approval`                         | thread option `approvalPolicy` (`approval_policy`): `never` or `on-request`                                                                                                                                                                                                                                                                                                                  |
| `harnessOptions.networkAccess`                    | thread option `networkAccessEnabled` (`sandbox_workspace_write.network_access`), always set, default `false`                                                                                                                                                                                                                                                                                 |
| `harnessOptions.webSearch`                        | thread option `webSearchMode` (`web_search`): `live` when true, otherwise `disabled`                                                                                                                                                                                                                                                                                                         |
| `harnessOptions.configOverrides`                  | client `config` (dotted `--config` keys), layered after the tool-access defaults, declared servers and instructions and before the GraphGoblin plugin exclusion and the thread options ([layers](#codex-tool-access-714)); `mcp_servers.<name>.enabled = true` re-enables a machine server in an `isolated` turn; values that are not TOML (null, non-finite numbers, functions) are dropped |
| `tools.configured` (resolved)                     | `inherit`: no isolation switch; `isolated`: the standalone server switches and isolation defaults ([layers](#codex-tool-access-714))                                                                                                                                                                                                                                                         |
| `tools.mcpServers` (resolved, pinned definitions) | `mcp_servers.<id>.*` with `enabled=true` per declared server                                                                                                                                                                                                                                                                                                                                 |
| `instructions.template`                           | Rendered with Liquid, passed as `developer_instructions`                                                                                                                                                                                                                                                                                                                                     |
| `workingDirectory`                                | thread options `workingDirectory` (`--cd`) and `skipGitRepoCheck: true`                                                                                                                                                                                                                                                                                                                      |
| `session.policy`                                  | `fresh` starts; `resume-previous` shares the latest in this run; `resume-named` shares a key; `resume-own` keeps this node/run/harness conversation, with an optional authored reset (below).                                                                                                                                                                                                |
| `prompt.template`                                 | Rendered with Liquid, passed as the turn prompt                                                                                                                                                                                                                                                                                                                                              |
| `output.schema` with `native: true`               | `outputSchema` on the turn; the final message is parsed as JSON into `structured`, and the engine validates it                                                                                                                                                                                                                                                                               |
| cancellation                                      | abort the SDK call's signal; see "Cancellation" below                                                                                                                                                                                                                                                                                                                                        |

`HarnessPort.resume` receives the same `HarnessStartRequest` as `start`: the node's model, effort, harness options, resolved tool access, rendered instructions and working directory, plus the turn. The engine sends it for `resume-previous`, `resume-named` and `resume-own` turns, schema-repair turns, and crash-recovery continuations, so `resumeThread(id, options)` gets exactly the thread options `startThread` would, including after a restart. The adapter keeps no per-session memory.

Composition: `apps/api` builds the Codex adapters from the Codex entry of the harness-keyed process defaults (`GG_DEFAULTS`) and `GG_CODEX_BINARY`, and registers the harness, structured port, Codex structured evaluator and primitive-aware classifier registry. It also registers the Claude harness, with `GG_CLAUDE_BINARY` when set or otherwise the platform's owner-installed CLI location described below; the adapter admits only native Windows, macOS and Linux hosts and fails closed elsewhere. `GG_CODEX_BINARY` remains an optional executable or JavaScript launcher; otherwise the SDK bundled CLI is used. Constructing adapters starts no model session. Old process-default variables are rejected with migration guidance.

### Codex tool access (#714)

Each turn's `--config` arguments follow its [tool access](#tool-access-adr-0096), its rendered
instructions and the node's raw overrides (`packages/adapter-codex/src/tools.ts`), on fresh and
resumed turns and structured calls alike. A later layer wins key path by key path:

1. `isolated` only: `mcp_servers.<name>.enabled=false` for every standalone MCP server the CLI
   lists, then the isolation defaults: `features.plugins`, `features.apps`, `features.memories`,
   `features.hooks`, `features.multi_agent` (sub-agent spawning) and `features.goals` false,
   `features.multi_agent_v2=false` when the CLI's `features list` names that feature, and
   `notify=[]`.
2. Declared gateway servers, in either mode: `mcp_servers.<id>.command`, `.args`, `.env.<NAME>`,
   `.startup_timeout_sec`, `.tool_timeout_sec` and `.enabled=true`.
3. Instructions: `developer_instructions`. It replaces a `developer_instructions` value from the
   machine's configuration for the turn; `AGENTS.md` files are unaffected, and an empty rendering
   adds nothing.
4. The node's raw `harnessOptions.configOverrides`, after the defaults as ADR-0063 decided, so a
   node can deliberately turn an isolated extension back on (`{"features":{"plugins":true}}`, or
   `{"mcp_servers":{"<name>":{"enabled":true}}}` for one of the machine's servers) or adjust a
   declared server.
5. The GraphGoblin plugin exclusion, after the raw overrides so that none can undo it.
6. The SDK's thread options (model, effort, sandbox, approval, network access, web search), which
   the SDK emits last, so explicit node settings always win.

`inherit` applies no layer 1, so it forces no feature on or off: with no declared server, no
instructions and no GraphGoblin plugin installed, an `inherit` turn sends only the thread options.
Plain `--config` overrides cannot clear a table such as `mcp_servers={}`, because the CLI merges
them into the loaded configuration, so `isolated` disables standalone servers by name.

**Listings before each turn.** The adapter runs only the read-only listings the turn needs, one
after another, in the turn's working directory with the turn's CLI, environment and abort signal,
each bounded by the preflight timeout (15 s by default). None starts a server or plugin.

| Listing                                                                               | When                                                           | Used for                                                                                    |
| ------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `codex mcp list --json` with plugins and the isolated features off                    | `isolated`                                                     | Standalone server names to switch off (plugin-owned ones are covered by `features.plugins`) |
| `codex features list` (names only)                                                    | `isolated`, and every turn where plugins can load              | Whether this CLI has `multi_agent_v2` and `remote_plugin`                                   |
| `codex mcp list --json` with the turn's plugin feature                                | Declared servers, unless the turn is isolated with plugins off | Every configured server name, for the collision check                                       |
| `codex plugin list --json`, with `features.remote_plugin=false` when the CLI lists it | Every turn where plugins can load                              | GraphGoblin plugin detection                                                                |

An `inherit` turn therefore runs `features list` and then the plugin listing (0.4 to 0.6 s on the
owner's machine); an `isolated` turn runs the standalone listing and then `features list`. CLI
0.179.0 refuses a `--config` key for a feature it does not know ("unknown configuration field"),
so `multi_agent_v2` and `remote_plugin` keys go only to a CLI that lists them; without
`features.remote_plugin=false` the owner's plugin listing did not finish within 60 s. A listing
that fails or prints an unexpected shape, or a feature listing that names no `plugins` feature,
refuses the turn before dispatch.

**GraphGoblin's own plugin.** Whenever plugins can load, the plugin listing for the turn's
directory (user and trusted-project layers) identifies the plugin by its manifest name,
`graphgoblin`, and each enabled copy gets `plugins.<plugin>@<marketplace>.enabled=false`,
unquoted. CLI 0.179.0 splits `--config` keys on dots and applies that key, while it accepts and
silently ignores the quoted form `plugins."<plugin>@<marketplace>".enabled=false`. An unknown id is
also accepted silently, so the switch is added only for a plugin the listing reports.

**Declared servers.** Codex starts a declared stdio server with its own small default environment
plus the declared `env`, not the gateway's whole environment: on macOS the fixture server saw only
`HOME`, `LANG`, `PATH`, `TMPDIR`, `__CF_USER_TEXT_ENCODING` and its declared variable. Declared
env values of four characters or more are redacted from reported turn failures. Codex's event
stream reports no MCP server status, even for a server whose command fails at once, so a Codex
turn emits no `harness.tools` event and GraphGoblin cannot tell whether a declared server started.

**Launch size.** Everything this section adds travels on the CLI's
command line as `--config` overrides: each selected server's definition (command, arguments,
environment and timeouts), the rendered instructions as `developer_instructions`, and the node's
raw `configOverrides`, besides the thread options. The prompt goes to stdin and does not count.
Before the SDK spawns the CLI, the adapter rebuilds the arguments the SDK 0.179.0 would pass and
refuses a launch the operating system would not start:

- on Windows, a command line of 32,767 characters or more, counted as Node quotes it;
- on Linux, any single argument or environment string of 131,072 bytes or more, its terminating
  NUL included (`MAX_ARG_STRLEN`);
- elsewhere, and on Linux too, more than 1,000,000 bytes of arguments and environment together.

The refusal is `HARNESS_INVALID_CONFIGURATION`, definitely not submitted. It is a pinned refusal:
the run is not resumable and the step does not fall back, because without this check the spawn
would fail with a cause that reads like a missing executable. Its message names the limit and, on
Linux, only the key or variable name of the long string, never its value. To fix it, select fewer
MCP servers for the step, or shorten their definitions, the step instructions or the Codex
`configOverrides`, then publish and start a new run.

**Refusals before dispatch.** Each is definitely not submitted.

| Cause                                                                                                                                           | Adapter code                                                  | Run record                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| A declared id that is also a configured server name, standalone or plugin-owned                                                                 | `HARNESS_INVALID_CONFIGURATION`                               | `HARNESS_TURN_FAILED` with that adapter code, not resumable                               |
| Instructions while the node's raw overrides also set `developer_instructions` (authoring refuses this first; the adapter check is the backstop) | `HARNESS_INVALID_CONFIGURATION`                               | The same                                                                                  |
| Instructions, or a declared command, argument or env value, containing an unpaired UTF-16 surrogate (TOML cannot carry it)                      | `HARNESS_INVALID_CONFIGURATION`                               | The same                                                                                  |
| A declared id or env variable name that is not one plain key                                                                                    | `HARNESS_INVALID_CONFIGURATION`                               | The same                                                                                  |
| A launch the operating system would refuse to start (see **Launch size** above)                                                                 | `HARNESS_INVALID_CONFIGURATION`                               | `HARNESS_TURN_FAILED` with that adapter code, not resumable; it never triggers a fallback |
| A listing that fails or cannot be read                                                                                                          | `HARNESS_TURN_FAILED` (`HARNESS_NOT_INSTALLED` without a CLI) | Resumable once the machine's configuration is fixed                                       |
| An enabled GraphGoblin plugin whose id one dotted key cannot address                                                                            | `HARNESS_TURN_FAILED`                                         | Resumable once the plugin is disabled in the Codex configuration                          |

**Structured calls.** `CodexStructured` runs each call through the harness with the access its
caller passes. The engine always passes `isolated` with no servers, so LLM decisions and
coerce/output-transform repairs load no plugin, app, memory, hook or configured server, and each
call first runs the standalone and feature listings. The access is required: no caller or
adapter can default to inheriting configured extensions.

### Event normalisation (Decided)

| Codex event                                                       | `HarnessEvent`                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `thread.started`                                                  | `session` with `mode: 'fresh'`, as soon as it arrives. On resume, emit resumed mode only after the native ID matches and the turn succeeds.                                                                                                                                                                                                                                                                                          |
| `item.completed`                                                  | `item`; `agent_message` → `message`, `reasoning`, `command_execution` → `command`, `file_change` → `file-change`, `mcp_tool_call` → `tool-call`, `web_search` → `search`, `error`, anything else → `other` (a plan update, `todo_list`, is an `inert` `other` item), each with a one-line summary and the raw item (command output capped at 16 KiB) as `detail`                                                                     |
| `item.started`, `item.updated`                                    | not emitted for a message, reasoning, plan (`todo_list`) or error item. Any other item (a command, file change, MCP tool call, web search or other type that could act) is emitted once, with status `running`, the first time Codex reports it, so a turn that fails before the item completes still shows it to the fallback guard. The early report is not added to the turn's items, so the transcript keeps one entry per item. |
| SDK item `status`                                                 | Explicit `completed`, `failed`, and in-progress/running states normalize to `ok`, `failed`, and `running`. Command items also derive status from integer `exit_code` when present; every command has a status. Other item types include status only when the SDK reports one.                                                                                                                                                        |
| `command_execution` fields                                        | Normalized command items carry a one-line `commandPreview` (max `COMMAND_PREVIEW_MAX`, currently 160 chars), an optional integer `exitCode`, and a required status. The bounded summary is independent of these fields, so a long command cannot hide its exit code.                                                                                                                                                                 |
| `turn.completed`                                                  | `usage` (`input_tokens`, `cached_input_tokens`, `output_tokens`, `reasoning_output_tokens`), then `turn-complete`                                                                                                                                                                                                                                                                                                                    |
| `turn.failed`, thrown SDK error, stream ending without completion | `error { code, message, retriable }`, and `result` rejects with the same `code`                                                                                                                                                                                                                                                                                                                                                      |

An `error` item, such as a configuration deprecation warning, is an ordinary item and never fails a turn. A top-level `error` event only counts if the turn then fails. Codes: `HARNESS_QUOTA_EXHAUSTED` (HTTP 429, usage limit, quota; retriable only for plain rate limits), `HARNESS_NOT_AUTHENTICATED` (401, 403, not logged in), `HARNESS_NOT_INSTALLED` (binary not found), `HARNESS_TRANSPORT_FAILED` (5xx and stream disconnects), `HARNESS_ARGUMENTS_REJECTED` (the CLI rejected its arguments, or the provider refused the turn's request itself with HTTP 400 `invalid_request_error`, for example an effort the model does not accept; the message keeps the provider's text and names the refused parameter), and `HARNESS_TURN_FAILED` (other failures). The engine preserves quota and transport causes at run level; submission provenance separately controls whether any retry is safe.

When the CLI fails a turn it reports the failure in the event stream (`error`, then `turn.failed`) and then exits with code 1; the SDK then throws `Codex Exec exited with code 1: <stderr>`, and the CLI's stderr is usually only its startup banner (`Reading prompt from stdin...`). That thrown error is read as the stderr evidence it carries, piece by piece: a stderr that is one structured provider error as a whole, or else each line, read from the structured provider error it holds (also after a prefix such as `ERROR: `) and as text otherwise, so a repeated provider error never reaches a message heuristic. A piece that exactly repeats evidence the stream reported (code, message, retry flag and submission metadata) adds nothing, whatever rank its text would get. So does a structured provider error of an ordinary class (authentication, quota, transport) with the code, retry flag and submission metadata of a reported failure: its message only restates it, for example `{"status":429,"error":{"type":"usage_limit_reached",…}}` beside the stream's usage limit. A pinned refusal's message names the refused parameter, so a different one stays a different refusal. Every other typed piece joins the evidence fold in order, so a later refusal, an authentication failure or a missing session beside a repeat is ranked like any other evidence. The turn's own error decides and stderr is a fallback. The CLI's diagnostic log records on stderr (Rust `tracing` lines with a timestamp, a level, any spans such as `turn{id=1 model=x}:` and the target that logged it, such as `2026-12-21T15:52:11Z ERROR rmcp::transport::worker: … AuthRequired(…www_authenticate_header…)` from an MCP server that needs its own sign-in) are never evidence, nor are the lines that continue a record (indented, blank or `Caused by:`, such as an `anyhow` cause chain ending in `401 Unauthorized`): an MCP server's sign-in problem is not the harness being signed out. A stderr line read as text joins the fold only when it outranks the turn's failure, which is `turn.failed` and any terminal or pinned error; a tolerated top-level `error` such as `Reconnecting... 1/5` does not count, so the CLI's own `Error: Not logged in` still replaces a generic `turn.failed` beside it. A structured provider error on stderr is the provider's own answer to the turn and joins as above. A Codex usage limit ("You've hit your usage limit … try again at <time>") therefore fails `HARNESS_QUOTA_EXHAUSTED`, not retriable within the run, with the provider's message and reset time intact. When nothing new and typed remains, the wrapper adds nothing if the stream reported the turn's failure, which includes fatal stream evidence (`turn.failed`, a terminal or pinned error) also after `turn.completed`; otherwise the wrapper is the cause, classified from its stderr without the log records (#243, PR #426 audit scans 2 and 3). Only that exact SDK error is treated as a wrapper (a plain `Error` reading `Codex Exec exited with code <n>:` or `… with signal <name>:`); any other thrown error, such as the SDK's `Failed to parse item: …` for a line that is not JSON, joins the evidence fold as usual. The provider's refusal is recognised from the parsed `status` and `error.type` before any message heuristic, so provider text that happens to contain a CLI phrase such as `invalid value` or `Thread not found` stays the provider's refusal (#243, [F2 LP-5 defect D2](qa/2026-10-27-final-f2-live/README.md), [fix record](qa/2026-10-27-f2-fixes/README.md)).

Inference `node.progress` uses a strict item variant for each normalized type (`message`, `reasoning`, `command`, `file-change`, `tool-call`, `search`, `error`, and `other`): each has an id, summary (max 2,000 chars), and only allowlisted fields. Commands include a required `status` (`ok`, `failed`, or `running`), optional bounded `commandPreview` (max `COMMAND_PREVIEW_MAX`, currently 160 chars), and optional integer `exitCode`. Other item types may include the normalized status when the SDK supplies one. Error summaries are replaced with a fixed label, tool-call diagnostics are omitted, and progress never includes `detail` or command output. Script progress is a separate strict shape: integer `exitCode`, `stderr` capped at 2,000 chars, and nonnegative integer `stdoutBytes`. This build does not rewrite command items from retired formats or retain a conversion audit; unsupported stores require an explicit reset under ADR-0042.

### Cancellation (Decided, verified on Windows)

`cancel()` and the caller's AbortSignal both abort the signal passed to `runStreamed`. The SDK hands it to `child_process.spawn`, which kills the CLI. The SDK keeps the child process private, so the adapter cannot reach its pid for a `taskkill /T /F`. It does not need to on Windows: a live test (`LIVE=1`) starts a `workspace-write` session running `Start-Sleep -Seconds 120`, confirms the sleeping process exists, cancels, and confirms nothing with the marker survives, because Codex runs commands inside a job object that ends with the CLI. The same was observed with `danger-full-access`. `result` rejects with an `AbortError` once the CLI's output ends.

The SDK's event stream ends only when the CLI's stdout closes. A process the CLI started can hold that pipe after the kill, so the adapter waits at most `cancelGraceMs` (5 s, the ADR-0049 harness acknowledgement) after the abort. If the output is still open then, the turn fails `HARNESS_TERMINATION_UNCONFIRMED` (non-retriable, `delivery-uncertain`) and `cancel()` rejects with the same code, as for the Claude harness; an explicit force therefore ends in `force-failed`. The adapter cannot end that process itself (ADR-0049 N10). POSIX behaviour is unverified on the development machine.

### Codex structured completions and decider

`CodexStructured` (`StructuredPort`) starts one fresh thread per call with the schema,
sandbox `read-only`, approval `never`, no command network access and no web search, in the request's
working directory or an empty temporary directory it removes afterwards. It returns
parsed JSON (or raw text for a non-JSON reply) for the engine to validate.

The request's working directory takes precedence over the adapter's configured directory;
neither configured directory is removed. Without either, the adapter exclusively creates a
short random-suffix scratch directory with `mkdir`, avoiding `mkdtemp`'s lower Windows path
limit. It makes at most four attempts (three retries) on `EEXIST`; other creation errors propagate before the
harness starts. A colliding directory is never reused or removed, and cleanup belongs only
to a directory this call created. Cancellation and primary failures keep their existing
cleanup precedence. The pinned SDK separately writes the required output schema under the
host temporary root. Its managed patch shortens that directory's native `mkdtemp` prefix
from `codex-output-schema-` to `gg-schema-`, keeping its allocation and cleanup semantics
([ADR-0087](decisions/ADR-0087-short-codex-schema-temp-prefix.md)). Real-SDK/harmless-CLI
tests at the measured 226-character Windows temporary root observe a 249-character adapter
scratch, 243-character SDK schema directory and 255-character schema file, with normal,
error and abort cleanup. These controlled fixtures are not a provider turn or a promise of
arbitrary long-path support; ordinary OS/CLI limits still apply.

Each call applies the tool access its caller passes through the common harness, exactly as an
inference turn does ([Codex tool access](#codex-tool-access-714)). The engine's LLM decision
(`CodexDecider` forwards it) and coerce-repair callers always pass `isolated` with no servers and
supply neither a working directory nor node config overrides, so these calls start in a fresh
directory with plugins, apps, memories, hooks, sub-agents, goals, `notify` and the machine's
standalone servers switched off. The access is required (`StructuredPort.complete` and
`LlmRouteRequest` both take `tools`), so a structured call never defaults to inheriting.
`CodexDecider` (`DeciderPort`, `id: 'codex'`) asks for `{ route, confidence, reasoning }`,
where route is an enum of declared route IDs. Schemas follow strict structured-output
rules; the adapter validates the entire answer and confidence bounds without clamping
or coercion. It is always `available()`; harness health is reported by `preflight`.

The engine enforces the run's pinned `settings.structuredTimeoutMs` around LLM decision
evaluations and output-transform repairs through `StructuredPort`. Inference output-schema
repairs instead run on the node's own `HarnessPort` session and follow its explicit
`timeoutSeconds` and the run deadline; this completion limit does not bound them. Omission/null means Unlimited; a finite authored value is milliseconds
per completion, not a usage budget. The Loop tab, Settings defaults and inspector
expose it. `CodexStructured` checks abort before acquiring resources and again before
starting, passes the signal into the harness/SDK call, explicitly cancels the session
on abort and removes its temporary directory after cancellation cleanup. It never
adds its own hidden completion deadline. The engine returns the typed
`STRUCTURED_COMPLETION_TIMEOUT` without waiting forever for a port that ignores abort;
late fulfillments and non-abort rejections are logged once and cannot reach the run's thread.
Decision and structured-port repair timeouts include provider, resolved model and effort
in `details.provenance`. Explicit Cancel
remains cancellation, and an authored run deadline retains its own failure code.
See [ADR-0051](decisions/ADR-0051-structured-completion-deadlines.md).

### Wiring

```ts
import { CodexDecider, createCodexAdapters } from '@graphgoblin/adapter-codex';

const codex = createCodexAdapters({
  logger,
  model: settings.defaults.byHarness.codex?.model,
  effort: settings.defaults.byHarness.codex?.effort,
});
const structured = codex.structured; // Or an injected StructuredPort.
const decider = new CodexDecider(structured);
// ports: harnesses: { codex: codex.harness }, structured,
//        deciders: [decider], classifiers: classifierRegistry
```

The API additionally supplies `ports.classifiers: ClassifierRegistryPort`. Classifier decisions and exit predicates use `resolve(ownerId, catalogId, primitive)` and check the requested capability before dispatch. Codex supplies the structured LLM evaluator; the separate exit judge facade is removed. The registry creates SDK or HTTP clients from immutable configuration snapshots, invalidates them on catalog/referenced-secret writes and deletes, and rechecks metadata and usable secrets on every resolution. An in-flight request keeps its snapshot; subsequent decisions see the edit.

### Context injection (Decided)

A harness cannot accept conversation history as messages. The thread reaches Codex through three channels, all configured on the inferencing node:

1. **Prompt template.** The default template renders the trigger summary, selected variables, the last N messages, and `lastOutput`. Input transforms shape the view the template sees.
2. **Context files.** Optional files written under the working directory before the session starts, from templates. The default location is `.graphgoblin/context/<nodeId>.md` and the default prompt mentions it. GraphGoblin never edits the user's own `AGENTS.md`.
3. **Session resume.** The harness keeps its own history. A resumed turn receives an explicit prompt: a new authored task under its configured policy, a retained definitely-unsubmitted task, or the continuation prompt for uncertain work. See submission markers and recovery below.

### Own-session continuity (#33)

`resume-own` is opt-in; the default stays `fresh`. It uses the same adapter resume
path and complete per-turn settings as previous/named selection. Its handle is scoped
to one node/run/harness. The durable log identifies the latest completed visit's exact
attempt row; no adapter-local memory or new storage schema is required. A new adapter
instance after restart can resume that persisted native ID. Replay forks and child
runs have independent IDs/logs and start fresh.

An optional `resetAfterVisits` (positive safe integer, 1 to 9,007,199,254,740,991;
omitted means never automatically reset) starts a new provider conversation after N
completed logical visits. Retries and repairs do not count as extra visits. It never
clears the main-loop thread. Existing prompt templates, input transforms and context
files deliberately supply the current loop context to either fresh or resumed turns.
Fresh conversation isolation does not change the authored working-directory/tool policy.

Missing sessions remain `HARNESS_SESSION_MISSING`, non-resumable, without a silent
fresh fallback. A prior visit's own handle, like previous/named handles, is not proof
that a new authored task was submitted. #244/ADR-0045's acceptance and exact-task retry
rules apply unchanged; #265 provides the explicit recovery choice below.

### Structured output and repair (Decided)

Codex enforces `outputSchema` natively. GraphGoblin still validates the parsed result against the schema. On failure, the configurable repair policy applies: up to `maxAttempts` extra turns on the same session with a repair prompt that quotes the validation errors, then either `fail-run` with code `OUTPUT_SCHEMA_MISMATCH` or `continue-raw`. The same `RepairPolicy` type is used by the `coerce` mutation operation.

### Usage recording (Decided)

Usage reported by the harness is written to `harness.usage` events and rolled into `counters.usage`. It is informational. No limits, warnings, or budgets are derived from it.

### Output handling (Decided)

- Transcript: the full item list is stored as an artifact of kind `transcript` when `captureTranscript` is `artifact`.
- Messages: `final` appends one assistant message with the final text. `final-and-notes` also appends short notes for file changes and commands run, tagged `harness-note`, which later truncation and drop operations can target.
- Output transforms run before messages are appended, so redaction and truncation apply to what enters the thread.

### Model catalog (Decided)

There are two catalogs: `model_catalog` is the harness LLM catalog described below; `classifier_models` is an owner-scoped catalog of Choice/classification, Noul, and Score capabilities, with provider model ids, API roots, and optional secret references. Classifiers have no harness effort fields. See [ADR-0021](decisions/ADR-0021-classifier-model-catalog.md).

The `model_catalog` table carries `source: 'harness' | 'litellm'` and `enabled`. Harness entries are enable/disable only, using PATCH; their metadata cannot be edited or deleted through the API. Startup inserts missing seeds as harness entries and refreshes seeded display names, efforts, and default efforts from `DEFAULT_MODEL_CATALOG`, preserving enabled. The CLI passes `model_reasoning_effort` through to the request as `reasoning.effort` without checking it ([evidence](qa/2026-10-26-acceptance-fixes-319-205/README.md#task-4-205-d1-codex-max)). Each seeded Codex model offers the canonical efforts assigned to it ([`none`](qa/2026-10-28-wp-205-none/README.md)):

| Codex model                                                               | Efforts offered                                 | CLI catalog levels                                                                                 |
| ------------------------------------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `gpt-6-luna`, `gpt-5.6-luna`                                              | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `low` to `max`                                                                                     |
| `gpt-6.1-sol`, `gpt-6-sol`, `gpt-6-astra`, `gpt-5.6-sol`, `gpt-5.6-terra` | `none`, `low`, `medium`, `high`, `xhigh`, `max` | `low` to `max`, and `ultra`, which is not a GraphGoblin effort                                     |
| `gpt-6.2-sol`, `gpt-6.2-astra`                                            | `low`, `medium`, `high`, `xhigh`, `max`         | `low` to `max`, and `ultra`, which is not a GraphGoblin effort                                     |
| `gpt-6.3-astra`                                                           | `low`, `medium`, `high`, `xhigh`, `max`         | The Codex desktop catalog also lists `ultra` and `persistent`, outside GraphGoblin's effort scale  |
| `gpt-6.1-terra`                                                           | `none`, `low`, `medium`, `high`, `xhigh`, `max` | No entry found by the literal scan of Windows CLI 0.160.0; real turns accepted `none` and `medium` |

GPT-6.3 Astra starts enabled with a suggested effort of `medium` and the five
[fixed efforts](https://developers.openai.com/api/docs/models/gpt-6.3-astra).
The [#846 comparison](qa/2026-12-20-846-bundled-cli/providers.md) used the same Windows
ChatGPT login for both stable CLIs. Both passed preflight. A read-only API loop requesting
`medium` received HTTP 400 with CLI 0.160.0 and succeeded with bundled 0.179.0 and
`GG_CODEX_BINARY` unset. This establishes one working configuration. The preflight version
floor alone cannot establish Astra access. A refusal keeps the requested identity and follows
the normal diagnostic path without retrying under a different model.

GPT-6.2 Sol and Astra are seeded with `low` as their default effort. GPT-5.5 was removed from the shipped seeds in #615. New stores therefore do not include it; an older stored GPT-5.5 catalog row remains on startup, and saved loop/default values are not rewritten. The [changelog upgrade note](../CHANGELOG.md) gives the manual SQL to remove that legacy catalog row when wanted.

GPT-6.1 Terra seeds enabled after GPT-6.1 Sol, with `medium` as its catalog default-effort metadata. An unset node effort continues to inherit loop, owner and process defaults. Its six levels and default are documented on the [official Terra model page](https://developers.openai.com/api/docs/models/gpt-6.1-terra). The then-bundled CLI 0.160.0 completed one short real turn each at `none` and `medium` on 2026-11-07 ([#440 evidence](qa/2026-11-07-issue-440/README.md)). A literal scan of the Windows binary found no entry with the exact marker `"slug": "gpt-6.1-terra"`; it can miss differently formatted entries and does not establish exhaustive absence from embedded or runtime catalogs. Tests establish forwarding of all six levels through the real SDK to a controlled CLI; the other four levels were not exercised with a provider. The live record names the adapter-resolved model and effort sent to the CLI; the normalized SDK stream does not report provider-effective model or effort.

**`none` is the one lowest level (owner decision, 2026-10-27).** It means no reasoning. Model families name that level differently, `none` or `minimal`; the user sees only `none`, and GraphGoblin's scale has no `minimal`. The Codex adapter keeps one table from model family to the provider's name for `none` (`packages/adapter-codex/src/effort-names.ts`) and applies it where the thread options set `modelReasoningEffort`:

| Model family (id prefix) | `none` is sent as | Evidence                                                                                                                                                                                                                                       |
| ------------------------ | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `gpt-6`                  | `none`            | The provider accepted `none` for `gpt-6-luna` in real turns through CLI 0.160.0 ([WP-205 record](qa/2026-10-28-wp-205-none/README.md)); it listed `none` as valid when it refused `minimal` ([F2 LP-5](qa/2026-10-27-final-f2-live/README.md)) |
| `gpt-5.6`                | `none`            | Offered with GPT-6; not verified live                                                                                                                                                                                                          |
| any other model          | `none`            | No family entry: a hand-added model receives the canonical name                                                                                                                                                                                |

A family that names the level `minimal` is one more entry, `{ prefix: '<family>', none: 'minimal' }`; no seeded model needs one. Every other level is sent under its own name. The run records the canonical effort the user chose (`none`); only the CLI invocation carries the provider's name (`--config model_reasoning_effort="<name>"`), and the adapter logs both at debug level (`codex: reasoning effort sent to the CLI`). The CLI's compiled catalog lists neither `none` nor `minimal` for any model; the provider accepts `none` for GPT-6 Luna regardless. GPT-5.5 is unusable at any effort on a ChatGPT login (#427).

GPT-5.5 refuses `none` and `max`. Claude models refuse `none`. An unsupported explicit effort on a step or loop default makes `PUT /loops/{id}/draft` return HTTP 400 `EVALUATION_INVALID_CONFIGURATION` with `EFFORT_UNSUPPORTED` in `errors[].code`. When the editor identifies the refused step, the save notice names it and opens its Effort field. A `PUT /settings` refused for a default effort its model does not offer returns the same status and code, but each `errors[]` item is `{ level, harness, resolution }`, so `EFFORT_UNSUPPORTED` is in `errors[].resolution.code` (with `resolution.path` `effort`), not `errors[].code`.

`POST /loops/{id}/validate` returns HTTP 200 with `publishable: false` and `EFFORT_UNSUPPORTED` in `issues[].code`. `POST /loops/{id}/publish` returns HTTP 422 `LOOP_INVALID` with that issue in `errors[].code`. A run pinned to an unsupported effort fails before any provider request with `EVALUATION_INVALID_CONFIGURATION` and `details.code: EFFORT_UNSUPPORTED`.

A Codex/Claude `GG_DEFAULTS` effort its model does not offer stops startup before anything is written, with `EVALUATION_INVALID_CONFIGURATION` and one line per refused harness naming the code, the field, the model and the effort. `minimal` is not an effort at all: a request that names it fails validation, and a stored `minimal` is invalid data, corrected by hand on the contract's typed effort paths (CHANGELOG upgrade note, [ADR-0062](decisions/ADR-0062-stored-data-corrected-by-hand-before-1.0.md)). `details` has one shape for every source of the effort: `code` and `path` (`effort`), and when the effort comes from a default also its `level` (`loop`, `owner` or `process`) and `harness`. Settings offers a Codex default effort only from the model it applies to: the selected default model, or the server default model when none is selected, or the efforts every Codex model shares when neither is known.

Migration `0004` adds source with a harness default, preserving every legacy row. User-edited seeded rows become harness-owned and their metadata re-syncs on the next startup, while enabled stays as chosen. Hand-added legacy rows also become harness-owned: they keep their values and can be toggled, but are frozen for PUT/DELETE. Existing LiteLLM rows can be edited/deleted and are never refreshed by the harness seed. Creating LiteLLM entries returns `LITELLM_NOT_CONFIGURED` until the provider work ships; no new key convention is defined.

The model catalog is authoritative for selected and effective models. Shared admission checks reject unknown/wrong-harness models and unsupported effort, including inherited defaults; disabled or unconfigured selections remain visible in draft diagnostics and block publication. Runtime checks the chosen model again without substituting another harness or provider. Defaults share `{byHarness:{codex?:{model?,effort?},claude?:{model?,effort?},ollama?:{model?,effort?}}}` across loop, owner and process layers. Owner Settings stores this value under `defaults`; `GG_DEFAULTS` supplies the process layer. The Claude model entry is exact and its effort is recorded as requested because the native CLI does not expose effective effort.

### Windows notes

The product owner develops on Windows 11. Codex's native Windows sandbox applies. POSIX signals are not available, so process trees are killed with `taskkill /T /F` where GraphGoblin owns the process (scripts); for Codex sessions the CLI's own job object ends the tree on abort (see "Cancellation"). Every provider and tool process starts with `windowsHide: true` and piped stdio, which gives it its own hidden console: Codex preflight, Claude turns and probes, scripts, and Codex sessions. The SDK 0.179.0 spawns sessions without the option, so a pnpm patch adds it (ADR-0049 acceptance amendment); without it the CLI shared the gateway's console and a terminal Ctrl+C killed a running turn. Paths are normalised with `node:path` and never built by string concatenation.

Windows starts no process whose working directory is missing or longer than 258 characters (error 267). Node reports that refusal as spawn `ENOENT`, the code of a missing executable; the Claude adapter's [start refusals](#claude-code-adapter-26) say which operand it could establish (#364). Codex 0.160.0 reports that for a worker command as `CreateProcessWithLogonW failed: 267` (elevated sandbox) or `CreateProcessAsUserW failed: 267` (unelevated). The #102 occurrences came from per-command directories the worker model mistyped, not from GraphGoblin's `--cd`. The Claude and Codex adapters create their `gg-claude-probe-*` and `gg-codex-probe-*` check directories with `mkdir`, because Windows `fs.mkdtemp` fails from 248 characters (247 still works); a name that already exists is never reused or removed, and up to four fresh names are tried. Evidence and the launch comparison matrix: [WP-F5 launch diagnosis](qa/2026-10-19-wp-f5-launch-diagnosis.md).

Codex preflight and the listings before each turn run the CLI through one runner that settles the exact child it started (#506). Ordinary completion resolves when the child closes. A deadline or cancellation stays the call's first failure: the runner asks the child to stop, sends one stronger request (`SIGKILL`; on Windows both requests terminate the process) halfway through if the child has not exited, and waits for its close within a separate two-second cleanup allowance after the command's own deadline. It looks for no descendants, never takes a kill request as proof of exit, and a later exit code or error never replaces the first failure. A start that fails, such as a missing executable, is reported at once, and a listing whose turn is already cancelled starts nothing. On native Windows the probe directory's removal used to run before a timed-out fake CLI had closed, and failed with `EBUSY`. Preflight now removes it once, after the last check has closed, and does not retry. A check that did not confirm that it stopped may still be running with that directory as its working directory, so preflight then leaves the directory in place and attempts no removal. Either way preflight keeps the check's state, facts and problems and adds one fixed problem, followed by the `unknown` action: `Codex CLI check process did not confirm that it stopped.` when a check did not confirm that it stopped, or `Codex readiness check could not remove its temporary folder.` when the removal after the checks closed failed. A check that had passed reports `unknown` with that problem instead. A listing whose process closed keeps its existing failure messages, and a turn cancelled during it still ends as cancelled. A listing whose process did not confirm that it stopped fails the turn `HARNESS_TERMINATION_UNCONFIRMED` (non-retriable) before its output, exit code or JSON is read. This applies even when the turn was cancelled, so `cancel()` rejects with that code. The fixed message names the listing and whether it timed out after its deadline, was cancelled or failed, for example `Codex could not list the machine's MCP servers, so the turn did not start: the listing timed out after 15000 ms and its process did not confirm that it stopped; it may still be running.` It never carries the CLI's output, a path or other error text. A cancelled turn ends as cancelled, or with this listing message, when the listing's runner settles before the harness's cancellation acknowledgement bound runs out, as it does with the default `cancelGraceMs` of 5 s, longer than the runner's two-second allowance. A custom `cancelGraceMs` shorter than that allowance can let the bound run out first; the turn then fails `HARNESS_TERMINATION_UNCONFIRMED` with the harness's generic termination message instead. The listing's own error records that nothing was submitted, and no turn starts; the harness still reports the turn's submission as `delivery-uncertain`, as for every unconfirmed termination. The allowance bounds the orchestration only, not an operating-system call that stalls.

### Fixtures (Decided)

Adapter tests replay recorded JSONL event streams captured from real sessions, stored under `packages/adapter-codex/fixtures`, through a fake SDK client (`src/__fixtures__/replay.ts`), so they need no CLI or network. Record a new one with `pnpm --filter @graphgoblin/adapter-codex record -- <name> "<prompt>" [--schema file] [--sandbox workspace-write] [--seed file=text]`; it uses `gpt-6-luna` at `low`, `--ephemeral`, a fresh temporary directory, and scrubs home and temporary paths. Current fixtures: `message`, `command-and-file-change`, `structured`, `failed-invalid-model`. `LIVE=1 pnpm --filter @graphgoblin/adapter-codex test -- src/live.test.ts` runs the live smoke suite (preflight, start plus resume, cancellation on Windows, one decision); a nightly CI job behind the same flag detects SDK drift. The suite creates its temporary working directory only when it runs enabled and removes it when it ends, passed or failed; an ordinary run collects it as skipped and creates nothing (#511). The SDK version is pinned exactly and bumped deliberately.

## Codex as a decider and a repair engine (Decided)

LLM decisions send rendered Liquid instructions, `{id,label}` route declarations, prepared context and resolved model/effort to `DeciderPort.route`. Exactly `route`, `confidence` and `reasoning` are required; the schema forbids additional properties and constrains route to submitted IDs. The adapter and engine check membership and finite confidence in [0,1]. Confidence is informational with no gate; reasoning is truncated to 2,048 characters. There is one completion, without repair or fallback. Separate `evaluateBoolean` requests serve temporary exit predicates.

LLM decisions and the `coerce` operation's output-transform repairs use fresh Codex structured threads with an output schema, a read-only command sandbox, approval `never`, no command network access and no web search. They run `isolated` with no servers (`TOOL_FREE`): no configured plugin, app, memory, hook or MCP server loads, whatever the loop or Settings say. Inference output-schema repair instead continues on the inference node's own harness session and retains its options, tool access, instructions and working directory. These Codex calls use the installed account login; provider authentication and quota failures are reported normally, and they have no harness fallback. Implemented by `CodexStructured` and `CodexDecider`, with inference repair on `HarnessPort`.

## Jev decider (Decided, M4)

Classifier decisions and exit predicates require an explicit `model` catalog id; choose `jev` for the built-in. Startup seeds that built-in before run recovery and refreshes its managed metadata without resetting enabled. Its fixed provider remains the pinned TypeSafe SDK, `jev-latest`, `https://api.typesafe.ai`, and `jev-api-key`. Exit predicates may select any enabled classifier supporting their declared primitive. Configuration status is a local usable-secret check, with no provider request; it does not establish reachability or valid provider authentication.

A fresh store seeds the local owner's encrypted `jev-api-key` secret from `GG_JEV_API_KEY`, or from `JEV_API_KEY` when `GG_JEV_API_KEY` is unset. An explicitly empty `GG_JEV_API_KEY` disables seeding, including the fallback; an existing secret is never overwritten. When seeding occurs, the startup log names the variable used: `seeded jev-api-key from GG_JEV_API_KEY` or `seeded jev-api-key from JEV_API_KEY`. The key value is never logged; without a non-empty seed or when the secret already exists, there is no seed log line.

`packages/adapter-jev` implements `DeciderPort` (`id: 'jev'`) over `@typesafe-ai/sdk` 0.6.0 (MIT, no dependencies). Choice, Noul and Score call `POST https://api.typesafe.ai/v1/systemone` with a bearer key from the secret `jev-api-key`:

- `choose` sends the decision context as `state` and one `choice` question whose criteria map each stable option ID to its authored criterion. It returns the chosen stable option ID, the reported confidence (or that option's probability), and a probability map covering exactly the submitted option IDs. The engine compares classifier confidence with `minConfidence` and rejects a below-threshold answer with `EVALUATION_RESULT_REJECTED`, without fallback.
- `classifyNoul` sends a `noul` question with explicit `true` and `false` criteria and returns its true probability. The engine applies the authored truth threshold (default 0.5), then independently checks confidence in the selected side. Threshold equality passes.
- `score` sends an ordered array of rubric descriptions and preserves the fractional index, exact legend and available confidence/probabilities. The engine selects a stable authored band without rounding. Missing Score confidence is null; an authored minimum then fails with EVALUATION_INVALID_RESPONSE because its gate cannot be evaluated.

`available()` is synchronous: the decider resolves the key in the background at construction and caches a client; `init()` awaits that, and `refresh()` re-reads the secret. Without a key the chosen evaluator is unavailable and execution fails with restoration guidance. Failures carry codes: `DECIDER_UNAVAILABLE`, `DECIDER_NOT_AUTHENTICATED` (401, 403), `DECIDER_RATE_LIMITED` (429), `DECIDER_HTTP_ERROR`, `DECIDER_UNREACHABLE`, and `DECIDER_INVALID_RESPONSE` (the response is validated with Zod). Jev Choice probabilities must cover exactly the submitted stable option IDs; unknown choices are invalid responses. Jev errors use fixed messages with only numeric HTTP status, and SDK logs use fixed summaries without provider text or response headers. Decision and exit-predicate failures share the engine's safe summaries; snapshots, paged events, and streams never retain provider error bodies or stacks. Engine provider warnings carry only safe name, code, status, and strategy metadata. Existing Choice calls retain SDK retries (twice for 408, 429 and 5xx by default). New Noul/Score calls explicitly disable retries and check cancellation before dispatch. The per-attempt timeout is 10 seconds; aborts surface as `AbortError`. The base URL and model are explicit options (`baseUrl`, default `https://api.typesafe.ai`; `model`, default `jev-latest`), never read from `TYPESAFE_*` environment variables.

## HTTP classifier endpoint contract (Decided, ADR-0021)

Register a custom entry with provider `http`, displayName, providerModel, nonempty unique primitives, an HTTP(S) API root without embedded credentials/query/fragment, and optional secretRef. Roots must not include the `/v1/systemone` request path, port 0, or whitespace (including encoded whitespace). When secretRef is supplied, HTTPS is required except for loopback hosts (`localhost`, `127.0.0.0/8`, or `[::1]`). New entries are disabled; metadata edits preserve enabled. The secret reference uses the Secrets name syntax and contains no credential value. HTTP execution supports Choice, Noul and Score; catalog capabilities filter editor choices and are rechecked at admission and dispatch.

The infrastructure HTTP client sends `POST {endpoint}/v1/systemone`, `Content-Type: application/json`, and `Authorization: Bearer <resolved secret>` only when secretRef is set:

```json
{
  "model": "kev-latest",
  "state": { "task": "Review the change" },
  "questions": {
    "answer": {
      "type": "choice",
      "instructions": "Which route?",
      "criteria": { "ship": "Ready to merge", "fix": "Needs work" }
    }
  }
}
```

Minimum response:

```json
{
  "answers": {
    "answer": {
      "type": "choice",
      "choice": "ship",
      "confidence": 0.8,
      "probabilities": { "ship": 0.8, "fix": 0.2 }
    }
  }
}
```

Probabilities must cover exactly every submitted label, and all probability/confidence values must be finite and in `[0,1]`. The selected choice must be one of the submitted labels; an undeclared choice produces `DECIDER_INVALID_RESPONSE` with fixed text that does not include the value. Omitted confidence uses the selected probability. Provider model/usage and additional provider metadata may accompany the response. Requests have a 10-second deadline and respect executor cancellation. Redirects are not followed: a 3xx produces `DECIDER_REDIRECT` with "Classifier redirects are not followed". Malformed JSON or invalid answers produce `DECIDER_INVALID_RESPONSE`; 401/403 (`DECIDER_NOT_AUTHENTICATED`), 429 (`DECIDER_RATE_LIMITED`), other HTTP errors (`DECIDER_HTTP_ERROR`), connection failures (`DECIDER_UNREACHABLE`), and timeouts (`DECIDER_TIMEOUT`) have fixed diagnostics, with no credential or untrusted provider body in them. Decision provider failures use typed `EVALUATION_*` failures and retain only safe transport diagnostics; cancellation retains its existing behaviour. Unavailable configuration, rejected classifier confidence and unknown selections produce the explicit typed decision failures described in docs/05; they never invoke a different evaluator. Malformed provider answers and transport text are not retained. A valid answer rejected only by confidence retains its validated canonical primitive facts, evaluator provenance and acceptance gate in failure details; it emits no `decision.made` event and selects no route. The registry passes the engine logger to decision-time Jev SDK clients so SDK retries and errors retain fixed log summaries without raw provider text.

Noul uses the same envelope with `questions.answer = { "type": "noul", "instructions": "Is it ready?", "criteria": { "true": "All checks pass", "false": "At least one check fails" } }`. Its response is `answers.answer = { "type": "noul", "noul": 0.8 }`, where `noul` is the true probability, not selected-side confidence.

Score sends `questions.answer = { "type": "score", "instructions": "Rate the result", "criteria": ["Incomplete", "Adequate", "Excellent"] }`. Its response is `answers.answer = { "type": "score", "score": 1.6, "legend": { "0": "Incomplete", "1": "Adequate", "2": "Excellent" } }`, optionally with finite confidence in `[0,1]` and probabilities keyed by every rubric index. The legend must exactly match the submitted rubric; the score must be finite and within `[0,N-1]`. Missing confidence/probabilities remain null. No alternate evaluator is called.

Kev-4B's owner recommends `kev.serve` on CUDA or Apple Silicon MLX; the protocol and Apache-2.0 licence were inspected in owner source, with evidence in [research/jev.md](research/jev.md#kev-http-protocol-verification-2026-10-05). GraphGoblin registers an existing service; it does not install or serve models. A different native protocol needs a bridge exposing this contract. Ordinary LiteLLM chat-completion routing does not supply Choice probabilities, so it is outside this classifier path.

## Claude Code adapter (#26)

GraphGoblin calls the owner's installed Claude Code CLI directly. It adds no Anthropic SDK or
other Anthropic runtime dependency and never installs, downloads, or bundles the CLI. This
adapter supports native Windows, macOS (#813) and Linux (#919) and requires CLI `2.1.358` or newer with
all required policy and protocol flags; older versions, missing capabilities and other operating
systems fail closed. `GG_CLAUDE_BINARY` selects an
explicit executable. Otherwise Windows uses
`%USERPROFILE%\.local\bin\claude.exe`, and macOS searches for the CLI as described in
[Native macOS](#native-macos-813). See [Native Linux](#native-linux-919) for Linux discovery.
All three platforms launch with the same policy and arguments and
apply the same authentication, version, capability and model checks.

### Authentication and supported models

Preflight and each new or resumed CLI turn run `claude auth status --json` with the adapter's
restricted child environment. Only the `claude.ai` authentication category is accepted, with the
same classification on Windows, macOS and Linux. The
response exposes that category, never raw login output, account identity, or credentials. No
GraphGoblin secret stores Claude credentials. Preflight reports the detected CLI version and
missing capabilities, and checks authentication independently even if those checks fail.

The adapter requires exact model ids on all three platforms and refuses CLI aliases such as `sonnet`
or `haiku`. Each model starts enabled and uses the same technical readiness, model identity, effort and
owner catalog enablement checks (ADR-0029).

| Model id            | Catalog name      | Requested efforts                       | Verification                                                                                                                                     |
| ------------------- | ----------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `claude-opus-5-5`   | Claude Opus 5.5   | `low`, `medium`, `high`, `xhigh`, `max` | Bounded native fresh/resume turns on CLI 2.1.285 ([#26 QA report](qa/2026-10-07-issue-26.md))                                                    |
| `claude-opus-5-6`   | Claude Opus 5.6   | `low`, `medium`, `high`, `xhigh`, `max` | 2026-12-31 on CLI 2.1.358 (#913): direct turns at every level; one product turn at `high` ([QA](qa/2026-12-31-913-claude-5-6-catalog/README.md)) |
| `claude-fable-5-1`  | Claude Fable 5.1  | `low`, `medium`, `high`, `xhigh`, `max` | Same technical checks as Opus (ADR-0029)                                                                                                         |
| `claude-fable-5-2`  | Claude Fable 5.2  | `low`, `medium`, `high`, `xhigh`, `max` | CLI 2.1.352 preflight and simulated turns only                                                                                                   |
| `claude-sonnet-5-5` | Claude Sonnet 5.5 | `low`, `medium`, `high`, `xhigh`, `max` | 2026-10-18 on CLI 2.1.292 (#206): direct turns at `low` and `max`; one product turn at `high`                                                    |
| `claude-sonnet-5-6` | Claude Sonnet 5.6 | `low`, `medium`, `high`, `xhigh`, `max` | 2026-12-31 on CLI 2.1.358 (#913): direct turns at every level; one product turn at `high` ([QA](qa/2026-12-31-913-claude-5-6-catalog/README.md)) |
| `claude-haiku-5-5`  | Claude Haiku 5.5  | `low`, `medium`, `high`, `xhigh`, `max` | 2026-10-18 on CLI 2.1.292 (#206): direct turns at `low`, `xhigh` and `max`; one product turn at `high`                                           |

Claude Fable 5.2 uses Anthropic's [exact model id](https://platform.claude.com/docs/en/models/fable-5-2/overview)
and [five effort levels](https://platform.claude.com/docs/en/models/fable-5-2/whats-new-fable-5-2).
Its catalog default effort is `high`. Fable 5.1 and 5.2 have separate enable switches.

**Opus 5.6 and Sonnet 5.6 verification (2026-12-31, #913).** Installed CLI 2.1.358 with a
`claude.ai` login. Each direct turn ran `--print` with a one-line prompt, no tools, user settings
only and `--no-session-persistence` in a fresh empty temporary directory, once per level from
`low` to `max`. All ten turns succeeded, and the result `modelUsage` reported exactly the
requested id. Both rows have `high` as their default effort and their own enable switches
beside Opus 5.5 and Sonnet 5.5. The Claude default model stays `claude-opus-5-5`; adding a version does not
change a default or a saved selection. The same CLI does not recognise `claude-haiku-5-6`, so
Haiku 5.5 remains the current Haiku.
Independent QA then ran one product turn per model at `high` through the API's own adapter, where
the init record, assistant messages and result usage all reported the requested id, and tested
seeding, upgrade, dispatch, fallback and refusals ([#913 QA packet](qa/2026-12-31-913-claude-5-6-catalog/README.md)).
This covers one Claude.ai login; catalog membership does not promise account access.

`none` is not offered for any Claude model: Claude Code 2.1.308 documents `--effort` as `low`,
`medium`, `high`, `xhigh` or `max` and has no zero-reasoning level, so a saved Claude `none` is
refused like any other unsupported effort (`EFFORT_UNSUPPORTED` issue). The CLI does not report the
effective effort, so
GraphGoblin records and displays the requested effort and keeps `effectiveEffort` null. Claude
Code documents that a level a model does not support runs at the highest supported level at or
below it; GraphGoblin offers only levels documented for each model, so it expects no such
fallback, but it cannot observe one.

**Sonnet 5.5 and Haiku 5.5 verification (2026-10-18, #206).** Installed CLI 2.1.292 with a
`claude.ai` login. Each direct turn ran `--print` with a one-line prompt, the adapter's restricted
environment and suppression flags, read-only tools, `--max-turns 1` and `--no-session-persistence`
in a fresh empty temporary directory. Every turn succeeded, and the init record, the assistant
message and the result `modelUsage` all reported exactly the requested id. The product turns ran
one trigger, inference and exit loop per model through the API container's own Claude adapter
(`LIVE_CLAUDE=1 pnpm --filter @graphgoblin/api exec vitest run src/live.test.ts`) with a
disposable data directory; both runs succeeded with `harness.session` recording the requested
model and `high` effort, and the CLI's own session records reported the requested model. The
turn-by-turn results are in the [#206 QA record](qa/2026-10-18-issue-206.md).

Real turns exercised Sonnet 5.5 at `low`, `high` and `max`, and Haiku 5.5 at `low`, `high`,
`xhigh` and `max`. The remaining supported levels, `medium` for both and `xhigh` for Sonnet, rest on
documentation rather than a turn: the CLI 2.1.292 model registry lists effort, `xhigh` and `max`
capabilities for `claude-sonnet-5-5`, and Claude Code's
[model configuration page](https://code.claude.com/docs/en/model-config), checked on 2026-10-18,
lists `low`, `medium`, `high`, `xhigh` and `max` for both Sonnet 5.5 and Haiku 5.5. The same page
describes the fallback rule quoted above.

CLI 2.1.292 does not yet list `claude-haiku-5-5` in its model registry. It prints an
`unrecognized_model` notice on stderr, which the adapter does not treat as a refusal (bounded turn
stderr is matched only against the fixed refusal forms below), and treats the model as a
first-party model with every effort level. On 2026-10-23 one real Sonnet 5.5 turn and one real
Haiku 5.5 turn passed again through the built API on Claude Code 2.1.308, which lists both. The
[model configuration page](https://code.claude.com/docs/en/model-config), checked on 2026-10-18,
names Claude Code 2.1.293 as the minimum for Haiku 5.5; the turns above passed on 2.1.292, and GraphGoblin keeps its single CLI
minimum (now 2.1.358, the release on which tool access was qualified) rather than a per-model one. Not admitted: `claude-haiku-4-5-20251001`, whose
registry entry has no effort capability, so the CLI drops any requested effort (a direct turn at
`max` ran without error, which shows only that the flag is ignored); and `claude-sonnet-5`, the
previous Sonnet.

### Launch policy (native Windows, macOS and Linux)

The supported pairs are `read-only`/`never` and `danger-full-access`/`never`, with the same
policy and launch arguments on Windows, macOS and Linux. Read-only enables the built-in `Read`, `Glob`,
and `Grep` tools; danger-full-access adds `Edit`, `Write`, and `Bash`. The base launch, which
readiness probes and an `isolated` turn without declared servers uses, is
`--safe-mode --setting-sources "" --strict-mcp-config --restricted --tools Read,Glob,Grep
--permission-mode dontAsk --permission-prompts none`; danger-full-access drops `--restricted` and
adds `Edit`, `Write`, and `Bash` to `--tools` and `--allowedTools`. The turn's tool access changes
the launch as [Claude tool access](#claude-tool-access) describes. This is a tool restriction, not
filesystem-read-path or operating-system confinement: no OS sandbox applies,
and file reads and network access remain unconfined. Under danger-full-access, commands and
network access are unconfined under the API user's account. The adapter never promotes another
policy to this pair.

`workspace-write`, `on-request`, explicit `networkAccess: false` and nonempty `configOverrides`
are refused during validation and again at runtime. These settings cannot be silently dropped or
reinterpreted. `webSearch: true` is supported and adds `WebSearch` and `WebFetch`. The launch
explicitly restricts tool lists and permission prompts, and for `isolated` access also settings
sources and MCP configuration; it checks the effective model, authentication source, tools, MCP
servers, plugins, and skills reported by the CLI before accepting the session policy. Managed
policy remains in force. The two hostile-project policy canaries passed for the tested restrictions; their limits and bounded native fresh/resume evidence are recorded in the [#26 QA report](qa/2026-10-07-issue-26.md).

In `isolated` access, plugins and skills use Claude-authored provenance, without fixed name
lists. Every advertised plugin must report `path: "builtin"` and `source: "<name>@builtin"`.
Every advertised skill name must exactly match a command row marked `builtin: true` in that
process's native `initialize` response (or subsequent `commands_changed` replacement). Aliases
never grant provenance. A familiar name without its marker is refused, and a new name with the
marker is accepted. The policy evidence item records `builtinPlugins` and `builtinSkills`
identities as well as their counts; descriptions, aliases and raw initialization account metadata
are not retained. `--safe-mode` (or, with declared servers, empty setting sources and strict MCP
configuration) suppresses user customizations; unmarked plugins, skills or commands and unexpected
tools still fail with `HARNESS_UNSUPPORTED_POLICY` before session policy evidence is accepted. In
`inherit` access the owner's user-scope plugins, skills and commands are admitted as
configuration, without retaining their paths, except GraphGoblin's own plugin; inherited hooks and
plugin installations are recorded as possible effects ([Claude tool access](#claude-tool-access)).

When an inference turn requests an output schema, the supported CLI init must advertise exactly
the allowed execution tools plus one `StructuredOutput` carrier. Without a schema, that carrier
is refused. It is virtual output transport, so the CLI `--tools` list and execution-policy
`tools` evidence remain unchanged; separate policy evidence names the carrier. A correlated
carrier call/result records only bounded `other` progress with its name and status, never a
file, command, input, or result body. Duplicate advertised tools, other unexpected tools,
unmatched IDs, and non-boolean error markers fail closed. The final native
`result.structured_output` remains the sole candidate for engine validation and repair; carrier
input or final text cannot replace it. This exact carrier name/set was observed in CLI
`2.1.285` init. Bounded native fresh and same-session resume schema turns at source `3349212` verified correlated carrier calls/settlements, final structured candidates, and exact Opus 5.5 model usage. The resume returned the exact remembered synthetic nonce without that nonce in its prompt. This establishes the tested fresh/resume path, not general recall or prompt-delivery acknowledgment; safe evidence and remaining acceptance are in the
[#26 QA report](qa/2026-10-07-issue-26.md). The official
[CLI reference](https://code.claude.com/docs/en/cli-reference) documents `--json-schema`, and
[structured-output documentation](https://code.claude.com/docs/en/agent-sdk/structured-outputs)
describes the final `structured_output` field; neither establishes this internal carrier name.

### Claude tool access

The adapter applies the turn's [tool access](#tool-access-adr-0096) through its launch arguments,
a private MCP configuration file and a few environment variables, identically on Windows, macOS and Linux
(#715; `packages/infrastructure/src/claude/policy.ts` and `tool-access.ts`). The built-ins are the
sandbox set (`Read,Glob,Grep`, plus `Edit,Write,Bash` for full access); `inherit` adds `Skill` and
`Task` so configured skills and sub-agents can run, and `webSearch: true` adds `WebSearch` and
`WebFetch` in either mode. Every launch continues with `--model`, `--effort`, the stream-json
transport options and, when resuming, `--resume <id>`. Native evidence for CLI 2.1.358 on macOS is
in the [#715 packet](qa/2026-12-31-715-claude-tool-access/README.md).

| Access                                     | Arguments before the model                                                                                                                                                                                                                                   | Added environment                                                                                                        |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------ |
| `isolated`, no declared servers (the base) | `--safe-mode --setting-sources "" --strict-mcp-config` [`--restricted` when read-only] `--tools <built-ins> --permission-mode dontAsk` [`--allowedTools` with the full-access built-ins, `Bash` as `Bash(*)`, and the web tools] `--permission-prompts none` | none                                                                                                                     |
| `isolated`, declared servers               | `--setting-sources "" --strict-mcp-config` [`--restricted`] `--mcp-config <private file> --tools <built-ins> --permission-mode dontAsk --allowedTools <as above>,mcp__<id>__* --permission-prompts none`                                                     | `MCP_CONNECTION_NONBLOCKING=0`, `ENABLE_CLAUDEAI_MCP_SERVERS=false`, `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` [`MCP_TIMEOUT`] |
| `inherit`                                  | `--setting-sources user --include-hook-events` [`--mcp-config <private file>`] [`--settings <plugin exclusion>`] `--tools <built-ins> --permission-mode bypassPermissions --permission-prompts none`                                                         | `MCP_CONNECTION_NONBLOCKING=0` [`MCP_TIMEOUT`]                                                                           |
| Any access, with instructions              | `--append-system-prompt <rendered instructions>` last, on fresh and resumed turns                                                                                                                                                                            | As above                                                                                                                 |

**Safe mode and declared servers.** In Claude Code 2.1.358, `--safe-mode` ignores `--mcp-config`
servers (its debug log says "server ignored (safe mode)"). An isolated launch with declared servers
therefore replaces it with the narrower suppressions it still needs: empty setting sources (no
user, project or local settings, `CLAUDE.md`, skills, agents, commands or hooks), strict MCP
configuration, and the two environment switches for claude.ai connectors and automatic memory,
which safe mode would otherwise turn off. The built-in provenance checks above still refuse any
other plugin, skill or command.

**Why `inherit` loads only the user scope.** Print mode has no workspace trust check, so a launch
that loaded project configuration would let a file that an earlier step or a cloned repository put
in the working directory start an MCP server, run a hook or add instructions. `inherit` therefore
passes `--setting-sources user`: the managed and user settings, user MCP servers
(`~/.claude.json` `mcpServers`), user skills, claude.ai connectors and session (`--settings`) hooks
load; the working directory's `.claude/settings.json` and `.claude/settings.local.json` (hooks,
permissions, `enableAllProjectMcpServers`, `enabledPlugins`), `.mcp.json` servers, project
`CLAUDE.md`, project skills, agents and commands do not. Local-scope MCP servers
(`claude mcp add --scope local`) do not load either: they load only with the `local` source, which
would also load the working directory's `settings.local.json`. Whether a user-level
`~/.claude/CLAUDE.md` loads under the user scope is not established; native qualification did not
measure it. `--include-hook-events` puts every inherited hook in the stream (run 4 of the
[#715 packet](qa/2026-12-31-715-claude-tool-access/README.md)).

**Why `inherit` uses `bypassPermissions`.** Approval `never` must let configured and declared tools
run without prompts or hanging, as Codex does. Under `dontAsk`, anything not pre-approved is
denied; Claude skips an unanchored `mcp__*` allow rule, and configured server names, claude.ai
connectors among them, are known only after the CLI starts, while `--allowedTools` cannot change
after launch. `bypassPermissions` with `--tools` is the narrowest single launch that gives parity:
`--tools` still bounds the built-ins, sub-agents included; the owner's deny rules still apply; and
`--permission-prompts none` denies anything that would still prompt. `inherit` also runs without
`--restricted` (which would ignore user settings), so its file tools are not limited to the working
directory. `isolated` keeps `dontAsk` with explicit allow rules, because every tool is known there.

**Declared servers.** They are written to `mcp-config.json` (mode 0600) in a freshly created folder
(mode 0700) under the gateway's temporary directory, never the working directory; on Windows the
per-user temporary folder's access control applies instead of modes. The folder is removed after
the turn whatever its outcome, including failure and cancellation. `toolTimeoutSeconds` becomes the
server's documented `timeout`, in milliseconds. Claude has no per-server startup timeout, so
`startupTimeoutSeconds` sets `MCP_TIMEOUT`, which is process-wide: the longest declared value also
applies to the owner's inherited servers. The server receives its declared `env`; which other
variables Claude passes it was not recorded. A private folder that a stopped gateway left behind
is swept at preflight and before a harness's first gated turn: only folders with the exact
`gg-claude-mcp-<12 hex>` name, real directories (never links) owned by the gateway's account on
macOS (the per-user temporary folder on Windows), unchanged for more than 24 hours, and never one a
running turn of the process uses.

**Connection gate.** `MCP_CONNECTION_NONBLOCKING=0` makes Claude wait for its MCP servers at
startup, so the init record and the status reply report every server, claude.ai connectors
included. A turn with declared servers writes only the `initialize` and `mcp_status` control
requests first and writes the prompt only when every declared server reports `connected`; closing
the input without a prompt ends the CLI with nothing submitted. Every outcome of the gate is
definitely not submitted:

| Gate outcome                                                                   | Adapter code                    |
| ------------------------------------------------------------------------------ | ------------------------------- |
| A declared server reports another status (`failed`, `pending`) or is missing   | `HARNESS_INVALID_CONFIGURATION` |
| A declared server's name belongs to a server from another source (a collision) | `HARNESS_INVALID_CONFIGURATION` |
| No status within the longest declared startup timeout (default 30 s) plus 30 s | `HARNESS_TIMEOUT`               |
| The CLI exits before reporting status                                          | `HARNESS_TURN_FAILED`           |
| The CLI does not answer the status request                                     | `HARNESS_CLI_INCOMPATIBLE`      |

**Evidence.** Whenever the launch can load MCP servers (`inherit`, or declared servers), the init
record's servers are reported as a `tools` event with each name and status and recorded as
`harness.tools`; their configuration, environment, arguments, URLs, tool lists and errors are
never read. In `isolated` access only declared servers may be reported. The policy evidence item
adds `configuredTools` and `advertisedMcpToolCount`. It and the `StructuredOutput` carrier items
are marked `inert`, so they never stop a [fallback](#harness-fallback-906): a Claude refusal for
quota or sign-in during the turn still moves to the next entry when nothing else happened. In
`inherit`, each inherited hook (`hook_started`, `hook_response`, `hook_progress`) and plugin
installation becomes an item that is not inert, keeping only the hook event and the outcome word,
never the hook's name, command, output or exit details. The fallback guard counts it as a possible
effect, because a hook can act. Two consequences follow from what Claude Code 2.1.358 reports
(runs 4 and 5 of the [#715 packet](qa/2026-12-31-715-claude-tool-access/README.md)):

- A user or plugin `SessionStart` or `UserPromptSubmit` hook reports its item before the model is
  called, so with such a hook configured, a Claude quota or sign-in refusal during the turn is never
  eligible for fallback. This is the safe direction, but a Claude primary then effectively never
  falls back on quota.
- A `SessionEnd` hook runs when the CLI shuts down, after the turn's outcome is decided (including a
  failure that then falls back), and puts no record in the stream, so the fallback guard cannot see
  it.

A hook can also report after the `result` record: the CLI cancels a still-running async hook at
shutdown, and its `hook_response` (outcome `cancelled`) arrived about 3 ms after `result`. In
`inherit`, a hook or plugin-install record after the result becomes one more progress item that is
not inert, while the completed outcome (final text, usage, structured output, and the transcript as
it stood at the result) does not change. Any other record after the result still fails the turn,
and in `isolated` access any hook record fails it.

**Fail-closed tool check.** Init must advertise exactly the launch's built-ins (plus the
`StructuredOutput` carrier when the turn requests a schema) and MCP tools only under a reported
server's `mcp__<name>__` prefix, at most 4,096 tools. Every tool call must name an advertised tool.
Claude Code 2.1.358 advertises its delegation tool as `Task`, also for `--tools Agent`, while the
model calls it `Agent`, so an `Agent` call is admitted only when `Task` is advertised. A
sub-agent's calls pass the same check: a read-only child that calls `Write`, `Edit` or `Bash`
fails closed. In `inherit`, sub-agents may run on their own configured model, so a result may
report up to 16 models, which must include the requested one; `isolated` turns keep the single
requested model.

**GraphGoblin's own plugin.** Before an `inherit` launch the adapter reads, without changing
anything, the configuration the user-scope launch loads: `enabledPlugins` in the managed settings
(`/etc/claude-code/managed-settings.json` and visible `managed-settings.d/*.json` files on Linux,
`/Library/Application Support/ClaudeCode/managed-settings.json` on macOS,
`C:\Program Files\ClaudeCode\managed-settings.json` on Windows) and in `~/.claude/settings.json`,
and the plugin manifests under `~/.claude/skills` (the documented local install of
`apps/plugin-claude`, `graphgoblin@skills-dir`). Each enabled `graphgoblin@<source>` is turned off
for the session with `--settings {"enabledPlugins":{"<id>":false}}`, which Claude applies above
user settings (qualified with `--setting-sources user` too). Managed settings rank above `--settings`, so a plugin they enable refuses the turn before
launch with `HARNESS_UNSUPPORTED_POLICY` ("use isolated tool access"). If the plugin still appears
in init, command metadata or MCP status, the turn fails `HARNESS_UNSUPPORTED_POLICY`.

**Collisions.** In `inherit`, Claude keeps a declared server and silently drops a configured server
of the same name (observed with a project-scoped server), so before launch the adapter reads the
user-scope server names (`~/.claude.json` `mcpServers`) and refuses a declared id that matches one
with `HARNESS_INVALID_CONFIGURATION`. Local-scope and project servers do not load, so they cannot
collide. Only names are read. Claude settings or MCP configuration files that exist but cannot be
read refuse the turn with the same code. A declared id that matches an MCP server from managed
policy is not checked before launch: the adapter reads only the user scope's server names.

**Other refusals.** Instructions containing a NUL character, which no process argument can carry,
refuse the turn with `HARNESS_INVALID_CONFIGURATION`. So does a launch the operating system would
refuse to start, checked before spawn: on Windows a quoted command line of 32,767 characters or
more, elsewhere more than 1,000,000 bytes of arguments and environment. Long instructions or an
output schema travel on the command line; without this check the spawn failure would read like a
missing executable. Both are definitely not submitted. The run records a configuration or policy
refusal as a non-resumable `HARNESS_TURN_FAILED` with the adapter code in `details.adapterCode`;
the gate's `HARNESS_TIMEOUT` is recorded as `INFERENCE_TIMEOUT`.

**Readiness.** The CLI must also list `--mcp-config`, `--settings` and `--append-system-prompt`;
the minimum version is 2.1.358, the release on which every launch path was qualified, and older
CLIs are reported as incompatible. The readiness launch probe uses the base `isolated` launch.
Readiness also requires `--include-hook-events`.

### Native Linux (#919)

The gateway runs the installed Linux CLI as its own service account. Use an absolute `HOME` for
that account and run `claude auth login` there. A desktop session is unnecessary. An unset home
uses the account default. An empty or relative home fails closed. The adapter passes the same
case-sensitive allowlist as on macOS. It strips empty and relative `PATH` entries and takes the
discovery paths from the environment it will give the CLI. It excludes provider credentials and
`CLAUDE_CONFIG_DIR`. The service account needs its own protected, persistent login.

If set, `GG_CLAUDE_BINARY` must be absolute. Otherwise each inspection tries `claude` in absolute
`PATH` entries in order, then `~/.local/bin/claude` and `/usr/local/bin/claude`. The first
executable file resolves to the real path used for the checks and their turn. Keep these paths
under operator control. Linux limits each argument or environment string to 131,072 UTF-8 bytes
including its terminating NUL in this adapter, in addition to the aggregate POSIX limit.
Cancellation uses the existing Linux process group signal. The container image has no bundled
Claude CLI or login. See [ADR-0101](decisions/ADR-0101-native-linux-claude-code.md).

### Native macOS (#813)

macOS uses the policy, version (2.1.358 or newer), required-option, `claude.ai` authentication
and exact-model checks above unchanged. Two things differ from Windows: how the executable is
found and which variables reach the CLI. See
[ADR-0099](decisions/ADR-0099-native-macos-claude-code.md).

**Executable discovery.** `GG_CLAUDE_BINARY`, when set, is used as given. Otherwise the adapter
searches on every preflight check and every turn, so a CLI installed or upgraded after the
gateway started is found without a restart. It tries, in order:

1. `claude` in each absolute `PATH` entry, in `PATH` order. Relative entries are skipped, so the
   working directory never supplies the CLI.
2. `~/.local/bin/claude` (the native installer's location).
3. `/opt/homebrew/bin/claude` (Homebrew on Apple silicon).
4. `/usr/local/bin/claude` (Homebrew on Intel, and other manual installs).

`~` is the API's `HOME`; when `HOME` is unset, the account's home directory is used. A set but
empty `HOME` stays empty, because Node returns it as given. A home that is not absolute, including
an empty one, is never searched, so `~/.local/bin` is skipped: `/opt/homebrew/bin/claude` takes the native installer's place,
both as a candidate and in the missing-CLI report, so every candidate is an absolute path. Only
relative `PATH` entries and a non-absolute home are excluded. An absolute `PATH` entry is the
operator's own configuration and is trusted, even when it points into a checkout or workspace.

The first candidate that is a regular executable file, after following links, wins and is
resolved to its real path; every check and the turn that follows launch that same file. A
LaunchAgent's `PATH` usually omits `~/.local/bin`, which is why the documented locations follow
`PATH`. When nothing is found, `~/.local/bin/claude` is reported, so preflight says `cli-missing`
("Claude CLI was not found on PATH, in the documented install locations or at GG_CLAUDE_BINARY.")
and a turn fails `HARNESS_NOT_INSTALLED` ("The Claude executable was not found on PATH, in the
documented install locations or at GG_CLAUDE_BINARY; install the Claude CLI or set
GG_CLAUDE_BINARY"). Windows keeps its "…at the configured path" wording. Discovery establishes
only a file to run: its identity is the same version and required-option check as on Windows.
The executable-missing start refusal checks only the path itself; the `.com` and `.exe` forms are
Windows-only.

**Child environment.** The CLI receives exactly `PATH`, `HOME`, `TMPDIR`, `USER`, `LOGNAME` and
`LANG` (matched case-sensitively) from the API's environment, plus `DISABLE_AUTOUPDATER=1` and
`CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`. Provider credentials such as `ANTHROPIC_API_KEY`
are never inherited. Claude Code looks up its Keychain login by account name and reports "not
signed in" without one, so when the environment has neither `USER` nor `LOGNAME` (the Finder and
Dock launcher passes neither) both are set to the gateway process's own account name; when only
one is present, it supplies the other. Windows keeps its own case-insensitive allowlist of
runtime and profile variables.

**Login session.** Claude Code keeps the Claude.ai login in the user's macOS login Keychain,
which only processes in that user's GUI login session can reach. Run the gateway as the owner, in
the owner's GUI login session: from a terminal in that session, the
[Finder and Dock launcher](guide/01-install-and-first-run.md#optional-macos-finder-and-dock-launcher),
or a LaunchAgent loaded in that session. Run `claude auth login` as the same user in that
session. A gateway started over SSH or as a LaunchDaemon cannot reach that login, so Claude does
not become ready there.

**Process tree.** The CLI starts as the leader of its own process group. Cancellation sends
`SIGKILL` to that group and confirms termination only once the group has no members left
(checked for up to 4 seconds); otherwise the turn fails `HARNESS_TERMINATION_UNCONFIRMED`. If the
group signal itself fails with `ESRCH`, the group is already empty (for example, the CLI exited
and was reaped before its output closed), and that counts as confirmed. A descendant that left
the group with `setsid` is outside this check. The same confirmation applies to script nodes on
macOS only; Linux, including the container, still reports release once the group signal is
delivered ([execution engine](05-execution-engine.md#cancellation-decided)).

Native qualification evidence on a macOS host is recorded under
[`qa/2026-12-31-813-macos-claude/`](qa/2026-12-31-813-macos-claude/).

### Turns, defaults, and failures

Model and effort resolve only within the selected harness: node, loop, owner Settings, then
`GG_DEFAULTS`. Claude defaults use `defaults.byHarness.claude`; explicit wrong-family or unknown
catalog values fail rather than falling through. Fresh, `resume-previous`, and `resume-named`
policies keep their existing meanings. Session lookup filters by harness before selecting the
newest matching session, so a Codex session is never passed to Claude or vice versa. The same
resolved request is used for normal and structured-output repair turns. Version, help, and authentication probes run in a fresh empty temporary directory; only the actual turn uses the authored working directory.

**Start refusals (#364).** A spawn `ENOENT` does not say which operand failed: on Windows 11 with
Node 22.23.4, a missing working directory, one that is a file and an existing one longer than 258
characters are all refused with the same `ENOENT` as a missing executable, and Node attributes
each to the executable. After an actual refusal (Node created no process), the runner makes one
read-only observation of the request's own executable and working directory and returns only a
closed cause. The executable counts as missing only when its configured path is fully qualified
and that path and its `.com` and `.exe` forms, the names Windows process start tries, are all
absent or folders; an executable named without a full path is never resolved through `PATH`. A
working directory that is absent (or below a file) or is not a folder is established from its own
metadata. An existing folder establishes nothing, because it can still be unstartable, and a read
that fails for any other reason leaves the cause unknown. The adapter reports only what was
established, in fixed text without paths:

| Established                              | Preflight                                                                                                                                                       | Turn                                                                                                                                                      |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Executable missing                       | `cli-missing`: "Claude CLI was not found at the configured path." (on macOS: "…not found on PATH, in the documented install locations or at GG_CLAUDE_BINARY.") | `HARNESS_NOT_INSTALLED` (restorable), raised by the turn's own readiness check                                                                            |
| Turn working directory missing or a file | Not applicable                                                                                                                                                  | `HARNESS_INVALID_CONFIGURATION`: "Claude could not be started because the working directory does not exist" (or "is not a folder"); pinned, not resumable |
| Check folder missing or a file           | `unknown`: "Claude CLI could not be started because its temporary check folder does not exist." (or "is not a folder")                                          | The same detail as `HARNESS_TURN_FAILED`; the check folder is never configuration                                                                         |
| Nothing, path over 258 characters        | `unknown`: "... from its temporary check folder, whose path (from TEMP or TMP) is longer than the 258 characters Windows allows for a working directory."       | `HARNESS_TURN_FAILED`: "Claude could not be started (ENOENT); the working directory path is longer than the 258 characters Windows allows"                |
| Nothing                                  | `unknown`: "Claude CLI could not be started (ENOENT)." (or the `EACCES`/`UNKNOWN` code)                                                                         | `HARNESS_TURN_FAILED`: "Claude could not be started (ENOENT); check the Claude executable's path and permissions and the working directory"               |

Every refusal stays `definitely-not-submitted`, and the turn uses the working directory exactly as
given. Unconfirmed termination and cancellation keep their precedence; an abort or deadline that
arrives during the observation reports the refusal at once, without a cause and without a timeout.
Optional metadata has its own private 1,000 ms monotonic budget, starting when the runner observes
the refusal, even for a turn with no request deadline or watchdog. When that budget expires, the
actual spawn code and definite non-submission remain; the cause stays unknown, without claiming
a process timeout or cancellation. Only metadata accepted before the absolute deadline can add a
cause. No subsequent lookup starts after expiry or settlement, and late results cannot change the
returned failure. The runner releases its diagnostic timer and abort listener; an already issued
filesystem read may finish later, because the budget bounds the wait rather than cancelling native
`stat`. See [ADR-0089](decisions/ADR-0089-bounded-claude-refusal-diagnosis.md).
A later error event of a started process, such as a failed kill, is not a refusal. From 260
characters Windows also fails the refused process's stdout and stderr pipes (`read ENOTCONN`); the
runner ignores pipe faults of a process that never started, where they previously escaped as an
uncaught exception. A started process's stdout or stderr failure stops its tree and fails the turn
(`HARNESS_TURN_FAILED`, delivery uncertain, ahead of any recognised stderr refusal, because lost
output can hide acceptance) or the check ("Claude CLI check output could not be read."). The 258-character wording states the path's length against the documented limit; it is
not proof of the cause.

Turns send a stream-json `initialize` control request followed by the authored user message
(with declared servers, an `mcp_status` request first; see the [connection gate](#claude-tool-access)),
and receive JSON lines. GraphGoblin records bounded progress, usage, the transcript artifact,
and a policy-evidence item when transcript capture is enabled. Provider response bodies and raw
stderr are not included in diagnostics. Cancellation owns the CLI process tree; if termination
cannot be confirmed, the run fails with `HARNESS_TERMINATION_UNCONFIRMED` and is not reported as
cancelled. Engine and persistence failures retain their original cause and stop the active initial or repair session; unconfirmed cleanup takes precedence. Claude is not a decision evaluator: decision evaluation, exit configuration, and
the separate Codex structured port remain unchanged. Inference schema validation uses the authored repair and failure policy for either harness, preserving the native candidate (including null or a missing candidate) rather than substituting final text. API-provider support remains future work tracked by
[#100](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/100).

`system/commands_changed` and `system/ui_invalidate` can precede or follow init. UI invalidation
requires a nonempty string `event` of at most 100 characters and valid UUID-shaped `uuid` and
`session_id`. Both metadata records must use the same session as each other and init. They emit
no progress, session, prompt-delivery or execution evidence. Verified init alone announces the
session. Status, partial-message and rate-limit metadata also carry no execution evidence.
Before init, only the required validated initialize `control_response`, init and the two
validated metadata records are accepted. The initialize response must precede init; a
`control_response` after init is a protocol error. After init,
unrecognised record types and system subtypes emit no events or stored evidence. In `isolated`
access the system subtypes `hook_started`, `hook_response`, `hook_progress` and `plugin_install`
remain refused at any time; in `inherit` each becomes an item that is not inert (hook event and
outcome only), which the fallback guard counts as a possible effect. No record may follow the final
result, except an inherited hook or plugin-install record, which is reported without changing the
completed outcome ([Claude tool access](#claude-tool-access)).
The sanitised CLI `2.1.287` capture replays all five records through the JSONL parser and
accumulator, including assistant timestamps/request IDs and result timing/terminal/subagent
fields. These additional fields do not alter exact init/result model identity, integer usage,
native structured-candidate selection, tool correlation or native error checks.

Protocol refusals keep `HARNESS_PROTOCOL_ERROR` and identify an unrecognised pre-init record's `type`
and optional `subtype`; policy refusals name the unexpected plugin, skill or tool. Diagnostics
include the detected CLI version and a hint to update GraphGoblin or report that version.
Diagnostic names contain only letters, digits, `-`, `_` and `.`, with a maximum of 100
characters; other values appear as `<invalid>`. Plugin paths and source strings are never
included. Only bounded name-shaped metadata is included, never prompt, response, tool, account or
rate-limit bodies. A green preflight verifies prerequisites; it does not run a model turn or
guarantee that a future CLI stream will pass runtime verification.

The stream-json input transport supplies no acknowledgement tied to the exact prompt bytes. Session
init and writing stdin are not proof. The adapter does emit `submitted` on validated evidence
that a turn was consumed (below); it does not claim an exact-byte receipt. This is not exact-byte context-delivery proof (#38). Own-session selection follows
#33; it does not invent acceptance evidence.

The earlier [Claude Agent SDK research](research/claude-code-agent-sdk.md) records an alternative
that this adapter does not use.

## Later adapters (recorded)

### LiteLLM

A `LiteLLMPort` would provide plain completion calls for decision, coerce, and summarise operations against local or alternative models. It is not a harness: it has no tools or workspace. It would plug in as a `DeciderPort` and as the provider for the post-1.0 `summarise` operation.

### Submission markers and refusals (#244)

Initialization is session identity, not input acceptance. The engine persists exact pending
prompts and visit provenance before invoking either adapter; see [recovery](05-execution-engine.md#inference-submission-and-recovery).
The run event `harness.submission` says `submitted` with a marker on positive acceptance;
only failed or interrupted turns use the three failure classifications.

| Adapter            | Positive `submitted` marker                                                                                                                                                                                                  | What does not prove acceptance                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Claude stream-json | First validated non-error `assistant` record producing text, thinking or a tool call (`claude.assistant`); a validated successful `result` record proves consumption when no assistant content was emitted (`claude.result`) | `system/init`, the policy transcript item, commands/UI metadata, status, partial-message and rate-limit records |
| Codex SDK          | `turn.started` (`codex.turn.started`), the input-accepted turn boundary after thread initialization                                                                                                                          | `thread.started`, `resumeThread`, session identity alone, configuration/deprecation error items                 |

Markers emit once per adapter turn. Claude emits `claude.result` as soon as a successful
result record passes session, model, usage and result-text validation, before waiting for CLI exit.
The engine records that acceptance with the visit and turn IDs immediately. Usage totals,
turn completion and the final result still wait for a verified process outcome; a later
transport failure cannot retract the observed acceptance or publish the buffered result.
A lost stream after init or after a marker is uncertain;
markers never claim provider-side durability beyond the observed protocol boundary. A process
kill before the marker is durably recorded remains uncertain too.

Claude local policy/config/auth/readiness failures and confirmed spawn failures are definitely
unsubmitted. Turn stderr is bounded in memory and recognizes only fixed CLI refusal forms:
`error: unknown option` / `error: unexpected argument`, authentication-required diagnostics,
and `No conversation found with session ID:`. Raw diagnostics are discarded. Claude CLI
2.1.304 can emit a pre-init `result` with `is_error: true` and `num_turns: 0` alongside the
missing-session stderr refusal. Before init/acceptance this native refusal result is deferred
until process outcome: the fixed stderr refusal yields `HARNESS_SESSION_MISSING`, ahead of
the otherwise missing-init protocol error. Termination-unconfirmed, abort, timeout and overflow
still take precedence. Without a recognized refusal, a nonzero exit is a generic uncertain
`HARNESS_TURN_FAILED`; an otherwise successful process with an incomplete stream remains a
protocol fault. An init/result mismatch also remains a protocol fault. Once assistant acceptance was
observed, later refusal text cannot make the turn definitely unsubmitted.

Codex reports startup/auth/argument refusals as definitely unsubmitted and positively identified
missing-rollout/thread/session refusals as session missing. Other stream/process failures are
uncertain. The engine prevents later refusal from downgrading already observed acceptance.
A provider's refusal of the turn's request (HTTP 400 `invalid_request_error`, such as an effort the
model does not accept) is a pinned argument refusal, `HARNESS_ARGUMENTS_REJECTED`, with the
provider's message. It arrives after `turn.started`, when the CLI has already taken the prompt into
its conversation (its own session history records the turn), so the turn stays accepted and its
provenance stays `delivery-uncertain`; the failure keeps its own non-resumable cause,
`HARNESS_TURN_FAILED` with `details.adapterCode: HARNESS_ARGUMENTS_REJECTED`, because sending the
pinned request again would be refused again (#243; [F2 LP-5](qa/2026-10-27-final-f2-live/README.md)).
An authored/retried authored turn with only an inherited previous/named handle and no durable
acceptance is non-resumable when delivery is uncertain (ADR-0045). Accepted turns and
repair/continuation turns on the visit's own session retain continuation recovery. Unsupported
policy, invalid configuration and argument refusals remain non-resumable even if a generic
adapter error incorrectly advertises retryability. Non-pinned generic Codex failures permit
Resume even when the adapter reports `retriable: false` for a CLI exit or lost stream; generic
Claude failures require the adapter's `retriable` evidence. These eligibility rules do not
override D-022's usable-session requirement. Login, installation and quota retain their
restorable causes.
An abort during readiness probes is conservatively uncertain: the aborted/unknown probe
does not positively identify a pre-send refusal. It does not authorize a blind authored retry.
No readiness probes, probe directories, model selection or fallback policy changed.

## Execution cutoff audit (#243, ADR-0047)

| Boundary                      | Effective cutoff and disposition                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Subloop depth                 | Existing visible structural recursion limit: default 8, maximum 64; not a provider-turn/usage budget and not disabled by changing another guardrail                                                                                                                                                                                                                                                                                                                               |
| Loop visits                   | Default 10 fresh entries per node; `null` removes the GraphGoblin cap                                                                                                                                                                                                                                                                                                                                                                                                             |
| Repeat passes                 | Authored 1 to 10,000 or `null`; explicit gate elapsed-time check remains independent                                                                                                                                                                                                                                                                                                                                                                                              |
| Run deadline                  | No deadline by default (`null`); an authored number starts at first execution and includes waits/pauses/downtime                                                                                                                                                                                                                                                                                                                                                                  |
| Inference node                | Optional authored `timeoutSeconds`, absent means no node watchdog                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Claude inference CLI          | No `--max-turns`, `--max-budget-usd`, token ceiling or independent turn timeout; engine signal controls lifetime                                                                                                                                                                                                                                                                                                                                                                  |
| Claude no-turn probes         | 15-second deadline and 128 KiB output; prerequisites only. The existing no-turn compatibility probe also parses `--max-turns 1 --help`, never a turn                                                                                                                                                                                                                                                                                                                              |
| Claude output                 | 4 MiB combined process output by default; 1 MiB JSON lines, 512 Ki characters per assistant/reasoning/final text field and 10,000 transcript items remain transport resource protections; exceeding a bound fails, never succeeds with a truncated result. Final output is retained in full; stored assistant/reasoning and successful tool-output item details keep at most 16,384 characters each (16 KiB for ASCII), a storage/inspector bound independent of the final result |
| Claude process stop           | Five seconds to confirm termination, otherwise `HARNESS_TERMINATION_UNCONFIRMED`                                                                                                                                                                                                                                                                                                                                                                                                  |
| Codex inference SDK           | `runStreamed` receives explicit AbortSignal and optional outputSchema; no GraphGoblin turn/token/elapsed budget                                                                                                                                                                                                                                                                                                                                                                   |
| Codex thread options          | Model, effort, sandbox, approval, network, search, working directory, skipGitRepoCheck; none is a loop counter/budget                                                                                                                                                                                                                                                                                                                                                             |
| Codex client options          | Binary override, environment, the tool-access configuration with authored sanitized config overrides; no GraphGoblin usage budget                                                                                                                                                                                                                                                                                                                                                 |
| Codex no-turn probes / cancel | 15-second checks / five seconds after an abort for the CLI's output to end, otherwise `HARNESS_TERMINATION_UNCONFIRMED`; CLI job-object cancellation evidence has its existing platform qualification                                                                                                                                                                                                                                                                             |
| Codex transcript excerpts     | Command output detail keeps a labelled 16,384-character excerpt; display summaries are bounded. Final answer/protocol are not truncated by this excerpt                                                                                                                                                                                                                                                                                                                           |
| Structured completion         | `settings.structuredTimeoutMs`: engine-enforced per-call deadline for LLM decision evaluations and output-transform repairs through `StructuredPort`; same-session inference schema repairs follow node/run deadlines; null (default) is Unlimited. Abort cancels provider work; timeout is `STRUCTURED_COMPLETION_TIMEOUT`, and late results are discarded (#270)                                                                                                                |
| External service              | Context windows, quotas, provider/CLI internals and service failures remain external limits with truthful failures                                                                                                                                                                                                                                                                                                                                                                |

Additional bounded metadata is independent of execution: Claude invalidation names are
at most 100 characters; command-cache metadata allows 1,000 commands, names/aliases
100 characters, descriptions 16,384 and argument hints 1,000. Invalid metadata fails
protocol/policy validation. Claude keeps only an ephemeral 8,192-character stderr
classification window, not a truncated successful transcript. Both adapters use
200-character display summaries and 160-character command previews. Codex decision
reasoning is a 2,048-character excerpt; normalized command output is explicitly marked
`[truncated]` after 16,384 characters. Codex no-turn directory creation tries four fresh
names before reporting failure. Its CLI probe collector currently has no output cap.
These are display/protocol/process boundaries; none counts provider turns or usage.

Installed no-turn inspection on 2026-10-21: Claude Code 2.1.304 and Codex CLI 0.160.0.
Claude accepted `--max-turns 0 --help`; the hidden option is not documented by help.
The implementation omits the option entirely. Help advertises `--max-budget-usd`, which
GraphGoblin never sets. SDK TurnOptions/ThreadOptions and actual `codex exec --help`
were inspected; these are option evidence only, never live-provider execution evidence.
See the [plan](qa/2026-10-20-wp-f3-plan.md) and [owner recipe](qa/2026-10-20-wp-f3-unlimited-mode/README.md).

Confirmed quota exhaustion fails `HARNESS_QUOTA_EXHAUSTED`; no automatic allowance wait,
resume or model substitution exists (#335 is deferred), except the step's own authored
[fallback entries](#harness-fallback-906). `HARNESS_TRANSPORT_FAILED` stays
at run level, with F4 submission/session provenance. Only this typed code, marked retriable
by the adapter AND definitely-not-submitted, qualifies for one automatic retry (two
invocations total per logical turn). The allowlist is adapter-confirmed connection or
temporary-service failures under that code. Generic errors, authentication, policy,
protocol, timeouts, output resource limits and quota never automatically retry. Accepted
or uncertain work is never blindly resubmitted. The same exact prompt/turn identity is
retained for a positively safe retry. Other failures fail normally; explicit recovery
remains governed by provenance and resumability. Users may author script/decision nodes
for usage-aware behavior; built-in limits are execution controls only.

## Explicit node harness changes (#204)

An explicit Harness change preserves unset node model/effort inheritance. For an explicit model,
the editor chooses an enabled compatible loop default, then Settings default, then the adapter's
ecosystem default (D-023). It waits for first-time checks already in flight; failed checks preserve
authored selections. A failed catalog lookup shows **Validation unavailable**; a blocked switch
leaves an incompatible draft that cannot be saved until corrected. See [the editor's harness-change rule](09-frontend-and-pwa.md#explicit-node-harness-changes-204)
for compatibility, effort, notices and persistence. Runtime resolution is unchanged; stored values
need no migration.

### Missing-session recovery (#265)

The engine preserves a positively identified missing conversation as
`HARNESS_SESSION_MISSING`, including the requested native ID and its origin.
`HarnessPort.resume` never requests an automatic replacement. Codex waits for native
`thread.started` and a successful turn before emitting resumed mode, and rejects a different returned ID;
a requested ID alone never establishes reuse. Claude retains its fixed native
missing-session refusal and initialization-identity checks. Controlled SDK/CLI-port
fixtures establish these adapter behaviors; real unknown-session versions require
the separate D-005 orchestrator verification.

Only the explicit failed-run recovery action starts fresh. It retains the original
model, effort, harness options and configured graph context, records loss of the
old provider conversation, and restarts the authored task for that node. Plain
Resume does not start fresh. See ADR-0055 and docs/07 for the request contract.

The engine also withholds durable resumed-session announcements until that turn succeeds,
for both harnesses. Requested handles and submission evidence remain durable immediately;
a missing-session refusal after initialization therefore cannot leave a false reuse record.
