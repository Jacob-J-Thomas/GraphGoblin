# I18 decision record: dictation in Chat (#623)

## December 3 implementation

Gateway Chat and paired Goblin now share the voice-message and dictation preference. The client posts
a single WAV to the configured transcription route and inserts the returned text in the current draft.
Sending requires a separate user action. Voice message remains the default.

[Decision](../decisions/ADR-0094-configured-off-turn-dictation.md) · [Verification scope](../10-testing-and-quality.md#chat-voice-composer-and-off-turn-dictation-623) · [Issue and delivery gates](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/623)

## November 30 implementation checkpoint

The dated record below describes the source before the client transport and draft insertion were connected.

- Intent: [#641](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/641) (I18)
- Unit: [#659 Two ways to talk in Chat](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/659) (U44)
- Bolt: [#623 Chat input: microphone on the left, hidden while typing, live recording animation](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/623) (B116)
- Decision: [ADR-0094 - Configured off-turn dictation](../decisions/ADR-0094-configured-off-turn-dictation.md)

This record is I18's decision-register entry for bolt #623's dictation decisions, as the owner
asked in comment 7234832195. It is bounded to that bolt: it does not rewrite the older
five-intent register, and it does not change the bolt's scope. The architecture choice is in
ADR-0094; this record keeps the decisions' provenance, the settled boundaries and the delivery
gates. The file name follows the established I18 intake path. The dates below are the owner's
decision dates; this record states no execution dates or results.

## Accepted decisions

| Date       | Owner decision                                                                                                                                                                                                                                                                      | Record                                                                                                      |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 2026-11-27 | Support both ways of talking, with a toggle in Settings. Voice message is the default and today's behaviour: the recording is sent, and the loop's audio settings transcribe it. Dictation transcribes the speech into the text box for the user to edit before sending.            | [#623 comment 7234759082](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/623#issuecomment-7234759082) |
| 2026-11-27 | Dictation uses GraphGoblin's own transcription, whatever Chat is configured with (on the gateway, or the chosen cloud provider), not the browser's built-in speech recognition. Transcribing outside a chat turn adds a gateway capability, recorded in ADR-0094 and this register. | [#623 comment 7234832195](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/623#issuecomment-7234832195) |

On 2026-11-28 the bolt's body was reconciled to restate both decisions; the reconciliation infers
no new decision and dispatches no implementation. Accepting these product decisions accepts no
implementation.

## Settled boundaries

- **Service.** The transcription service is settled and not reopened. No new provider, runtime or
  persistence boundary is approved.
- **Explicit Send.** Dictation fills editable text. It never starts a chat turn, sends
  automatically or creates a conversation merely to transcribe; sent text is an ordinary text turn
  under [ADR-0065](../decisions/ADR-0065-native-chat-system-loops-and-device-pairing.md).
- **Audience.** The owner's chat audience and paired devices, as in ADR-0065. A device reaches
  dictation only through the exact device-route allowlist and only while its own bound, published
  loop is ready for guided voice messages; it gains no management or voice-setup authority.
- **Upload.** Voice-message uploads, upload identities, quotas, reservations and their budget are
  unchanged. Dictation creates no upload.
- **Readiness.** Dictation is admitted only where `session.voice.ready` is true. Custom
  normalizers have no off-turn equivalent, and a built-in normalizer with authored arguments
  offers neither voice messages nor dictation.
- **Temporary audio.** The local route creates a private file exclusively. It retries transient
  removal failures and reports a fixed operator warning if the file remains. A gateway crash
  can also leave the file behind. Dictation creates no stored audio message or per-run route record.
- **Errors and privacy.** Bounded codes and fixed messages, never audio, paths, provider output or
  secrets; one dispatch on the pinned route, with no automatic retry or route fallback.
- **Interface.** The shared UI conventions in `docs/09-frontend-and-pwa.md` apply. No layout,
  visual, context or mascot approval, and no architectural approval beyond the capability, is
  inferred.

## Delivery state

The returns below are untested source, not independent QA; each author reported
`Tests: NOT_RUN`.

| Part                                                                                             | State                                                                                                 |
| ------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| A: `VoiceTranscription` contract and `VoiceService.transcribe`                                   | Returned as untested source                                                                           |
| B: `POST /chat/audio/transcribe`, dictation admission, device allowlist entry, OpenAPI component | Returned as untested source; `apps/api/src/plugins/auth.ts` was not among the supplied complete files |
| S: Settings Chat input preference                                                                | Returned as untested source                                                                           |
| C4: readiness refusal for the built-in normalizer with authored arguments                        | Returned as untested source                                                                           |
| V                                                                                                | Stopped at its provider safeguard; not retried, rephrased or reconstructed here                       |
| U2                                                                                               | Stopped; depends on V                                                                                 |
| F, G                                                                                             | Full obligations remain                                                                               |
| D1: ADR-0094, this record and the index entry                                                    | Authored without tools; `Tests: NOT_RUN`                                                              |
| D2: human documentation                                                                          | Remains                                                                                               |

Client transport for dictation is not implemented, and nothing above verifies it.

## Remaining responsibilities

### Before this change is applied

- **ADR number.** The root selected 0094 after the current target inventory and the file lists of
  all five open pull requests; PR #750 holds 0093, and neither inventory has 0094. Recheck the
  target and open pull requests before applying. If 0094 is taken, stop for explicit integration;
  never renumber or overwrite another ADR.
- **Decisions index.** PRs #750 and #766 also change `docs/decisions/README.md`, and #766 owns the
  index's completeness. This change adds only the ADR-0094 entry and duplicates neither. If the
  target moves, integrate explicitly.

### Delivery

- Updates to numbered docs 06, 09 and 10 and to the CHANGELOG remain; D1 cannot edit them. The
  bolt's original scope of 65 source files and 8 documentation sections is unchanged by this
  record. `docs/09-frontend-and-pwa.md` alone exceeds 250k and needs its own full-source
  handling, not excerpt edits.
- Generated OpenAPI, client and reference output for the new route remain (`pnpm docs:generate`
  and client generation).
- Whether ADR-0065 gains a back-link to ADR-0094 remains open; it is not edited here.
- The Settings choice changes nothing until client transport exists, so it does not ship alone.
- Findings reported by the returns and not fixed here, for routing:
  - With authored arguments on the built-in normalizer, text turns fail while text readiness
    still reports ready, the guided preview keeps the arguments, and `VOICE_HELPER_INVALID`
    projects as a generic `SCRIPT_EXIT_CODE` failure (C4).
  - The busy check is per owner across audiences; leftover temporary files have no sweeper; up to
    10 MiB is buffered before the busy check; a chunked overflow may close the connection;
    shutdown during dispatch reports 502; cancellation uses 499 (A, B).
  - Whether the error handler honours `ChatError` statuses such as 499 and the new codes is
    unverified; `apps/api/src/plugins/errors.ts` was not supplied (B).
  - B reported that admission was not rechecked after the body read. The current route source
    reauthorizes and rechecks dictation readiness before dispatch; that is untested.

### Gates

Follow [the issue workflow](../15-issue-workflow.md):

- Required routing: #623's labels name Claude Opus 5.5 at xhigh as implementer and Codex
  gpt-6.1-sol as cross-vendor reviewer; the bolt's UI work is Claude-authored with opposite-family
  review.
- Independent QA (`qa:touched-systems`) of every touched system, positive and negative: the route
  for the owner and a paired device, each readiness refusal, cancellation, temporary-file cleanup,
  the cloud route's disclosure and billing, error privacy, and unchanged voice messages with
  `apps/web/e2e/chat-voice.spec.ts` intact.
- At most three formal reviews in total, including the Astra final audit.
- CI passing on the current H/T.
- Signed merge.

### After merge

- Owner acceptance of the delivered change, separate from merge and from the product-decision
  acceptance above.
- Deployment, separate from owner acceptance.
