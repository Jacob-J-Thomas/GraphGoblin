# ADR-0094 - Configured off-turn dictation

Date: 2026-11-27, the date of both owner decisions. Status: Accepted as a product decision by the
owner on 2026-11-27 (#623). Accepting the decision is separate from implementation, independent
QA, review, CI, merge, owner acceptance of the delivered change and deployment. This ADR records
none of those as done; the [I18 dictation record](../delivery/2026-11-30-i18-chat-dictation.md)
tracks them.

## Context

Both modes use the existing browser, gateway and optional voice transcription service in the
[system context diagram](../diagrams/01-system-context.drawio.svg). Dictation finishes before
the [chat turn shown in run execution](../diagrams/03-run-execution.drawio.svg) begins.
Only an explicit Send starts that turn.

Under [ADR-0065](ADR-0065-native-chat-system-loops-and-device-pairing.md), Chat audio is a voice
message: the browser uploads a recording, and the published system loop's `chat-normalize` step
turns it into text inside the chat turn. The guided voice preset is one such normalizer. Its
built-in `graphgoblin-voice-normalize` command transcribes through the owner's voice
configuration, on a local runtime on the gateway or with the configured cloud provider, using the
route that passed the owner's connection test.

Bolt #623 (unit #659, intent #641) redesigns the Chat microphone. The owner chose to add a second
way of talking, dictation, in which speech becomes editable text before anything is sent. No chat
turn exists while the user is still editing, so the in-turn normalizer cannot produce that text.
Transcribing outside a chat turn is therefore a new gateway capability.

## Decision

### Accepted by the owner

On 2026-11-27 the owner decided to "support both ways of talking, with a toggle in Settings"
([#623 comment 7234759082](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/623#issuecomment-7234759082)).
**Voice message** is "the default and today's behaviour. The recording is sent, and the loop's
audio settings transcribe it." In **Dictation**, "the speech is transcribed into the text box for
the user to edit before sending." The same comment also settles voice-message interface details
(the volume-reactive animation, **Done** and **×**, several recordings before sending, the
microphone reappearing once the input is empty, and a steady level bar with reduced motion). They
belong to the bolt's interface work, not to this ADR.

The same day the owner settled the transcription service
([#623 comment 7234832195](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/623#issuecomment-7234832195)):
"dictation uses GraphGoblin's own transcription, whatever Chat is configured with (on the
gateway, or the chosen cloud provider), not the browser's built-in speech recognition. Both modes
then handle audio the same way." The comment asks for the off-turn capability to be recorded in
an ADR and in the intent's decision register.

### The off-turn capability

1. **One configured transcription.** Dictation uses the same configured voice route as the
   requesting audience's voice messages: the owner's voice configuration and its tested local or
   cloud route. No browser speech-recognition API is used, as the primary path or as a fallback.
   Dictation adds no provider, model, runtime, credential, setting or durable store of its own.
2. **Text only, outside a turn.** The gateway transcribes one recording and returns its text.
   Transcribing creates no conversation, turn, run, upload or stored transcript, and sends
   nothing. The text goes into the message box for the user to edit. Only an explicit **Send**
   admits it, as an ordinary text turn under ADR-0065's admission, idempotency, history and
   recovery rules.
3. **The existing chat audiences.** The capability belongs to the gateway owner's chat audience
   and to paired devices, like `POST /chat/audio`. Devices reach it only through ADR-0065's exact
   device-route allowlist, and it grants no management or voice-setup authority. It is available
   only where the requesting audience can send guided voice messages (`session.voice.ready`). A
   loop with a custom Script or Subloop normalizer has no off-turn equivalent, so dictation is
   refused there.
4. **Bounded and private.** One canonical recording within the voice-message bounds is
   transcribed once, on the route pinned before dispatch, with no automatic retry and no fallback
   to another route. Errors carry bounded codes and fixed messages, never audio, paths, provider
   output or secrets. Dictation audio is not kept after the dispatch, apart from the limit below.

The owner accepted the capability, not the details of the current source below: its route shape,
budgets, concurrency, timeouts and error codes remain subject to review.

### Current source

- `POST /chat/audio/transcribe` (`apps/api/src/routes/chat.ts`) takes a raw `audio/wav` body: one
  canonical 16 kHz mono PCM16 WAV of at most 120 seconds and 10 MiB (`CHAT_MAX_AUDIO_BYTES`). It
  returns `200` with a `VoiceTranscription` (`packages/contracts/src/voice.ts`): the text, bounded
  like Chat text, and the route, `local` or `cloud`, with `cloudProvider: 'OpenAI'` for cloud.
- Before reading any bytes, the route refuses a non-WAV media type (415) and a declared length
  over the limit (413), charges its own budget per owner and audience at the upload limit (429
  with `retry-after`), and calls `ChatService.assertDictationReady` (409 `CHAT_AUDIO_UNAVAILABLE`
  or `CHAT_DICTATION_UNAVAILABLE`). Voice-message upload budgets, quotas, reservations and upload
  identities are unchanged.
- The body is buffered in memory within the limit, and an empty body is refused (400). After the
  body arrives, the credential is reauthorized and dictation readiness is checked again before
  dispatch.
- `VoiceService.transcribe` (`apps/api/src/chat/voice-service.ts`) allows one transcription per
  owner at a time (429 `CHAT_AUDIO_BUSY`), validates the canonical WAV, and pins the owner's route
  once through the same `route` check that voice messages use, with its connection-test,
  fingerprint, seven-day and quarantine rules. It makes one dispatch, aborted if the request
  closes, the service stops or 125 seconds pass.
- On the local route it writes a temporary `<dataDir>/voice/transcriptions/dictation-<id>.wav`
  (directory mode 0700, file mode 0600) and removes it after the dispatch. A failed local attempt
  quarantines the local route's qualification, as a failed voice-message turn does. The cloud
  route uses the configured `voice.openai.*` secret, provider billing applies, and the result
  names the route and provider.
- Unlike a voice-message turn, dictation writes no per-run `chat.voice.route.*` record.
- Readiness reports audio unavailable when the built-in normalizer has authored arguments, which
  its command refuses on every turn, so such a loop offers neither voice messages nor dictation.
- Gateway Settings and the paired Goblin settings sheet share a browser-local **Chat input** preference.
  Voice message is the default. The dictation recorder has a separate in-memory lifetime. Finishing one
  capture requests one transcription and validates its route and text. Only the still-current draft can accept
  the result, subject to Chat's text bound. Switching context cancels the attempt and ignores late completion.

### Rejected by this choice

- **The browser's built-in speech recognition**, as the dictation service or as a fallback
  (comment 7234832195).
- **A dictation-only transcription service or provider.** Dictation uses "whatever Chat is
  configured with" (comment 7234832195).
- **Voice messages only, or Dictation as the default.** Comment 7234759082 supports both, with
  Voice message as the default and today's behaviour.
- **Sending dictated text automatically.** The text is for "the user to edit before sending"
  (comment 7234759082).
- **Getting the transcript from a chat turn**, by admitting a conversation, turn or run only to
  transcribe. Comment 7234832195 places dictation's transcription outside a chat turn.

### Not decided here

- The transcription service is settled and not reopened. This ADR approves no new provider,
  runtime or persistence boundary.
- No layout, visual, context or mascot approval, and no architectural approval beyond the
  capability above, is inferred from the owner's comments.

## Consequences and limits

- ADR-0065 sends recorded audio only through the published workflow's normalizer. Dictation is a
  bounded exception for this one operation: the gateway transcribes outside a turn through the
  configured voice route, and the text reaches the workflow only as an ordinary text turn after
  an explicit Send. Voice messages and ADR-0065's admission, audience, upload and recovery rules
  are unchanged. ADR-0065 is not edited in this change, so it does not yet link back here.
- Each dictation is a cloud request that the provider may bill, or a run of the local runtime. Its
  budget is separate from voice-message uploads.
- One transcription per owner at a time spans audiences, so a paired device can receive
  `CHAT_AUDIO_BUSY` while the owner or another device is dictating.
- There is no idempotency key. A lost response cannot be recovered, and a retry is a new
  transcription that the cloud provider may bill again. Clients must not retry automatically.
- The gateway creates each temporary file exclusively. It retries transient removal failures
  briefly and reports `VOICE_DICTATION_CLEANUP_FAILED` without audio, path or owner details if
  the file remains. This preserves the dispatch outcome. A persistent refusal or a gateway
  crash may leave audio under `voice/transcriptions`. No automatic sweep is performed.
- Up to 10 MiB per request is held in memory before the per-owner busy check. The per-audience
  budget bounds it; nothing bounds it across the gateway.
- A chunked body over the limit may close the connection instead of returning 413. A shutdown
  during dispatch reports a transcription failure (502), not a cancellation, and cancellation
  uses the non-standard status 499.
- Dictation needs Chat text readiness as well as audio readiness, as voice messages do.
- OpenAPI cannot describe the raw request body, as with `POST /chat/audio`.
- Verification and limitations are recorded in [Chat voice composer and off-turn dictation](../10-testing-and-quality.md#chat-voice-composer-and-off-turn-dictation-623).
