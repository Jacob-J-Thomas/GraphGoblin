# Local Goblin hands-free qualification (#902)

This packet records the browser qualification and bounded repairs following the Opus 5.6
review of `0e86565d9ec75d5e38756c08acde37be87e3382c`, against base
`08e4937dea65291a920f499096d0c747ad927cce`. The repaired source is identified by
[source snapshot](evidence/review2-source-snapshot.json); the enclosing commit and PR bind that
snapshot to the candidate. Final independent Astra review and current-head hosted CI are
recorded separately on [PR #903](https://github.com/Jacob-J-Thomas/GraphGoblin/pull/903).
This packet does not establish merge, deployment or Raspberry Pi hardware acceptance.

## Final review and recording-limit repair

The final independent Astra review (round 3 of 3) of `ebe10c27600283476aa6ddc34d3cbc608e3beeeb`
found one issue, F1: a final recognized word ending beyond the 120-second recording cap could
discard the whole valid request. The [unchanged response](evidence/final-astra-review.md.txt)
and its [numeric reproduction](evidence/final-recording-limit-repro.json) are retained. The
prescribed repair, the orchestrator's assessment of the final delta and its evidence are in the
[final disposition](final-cap-disposition.md). The repaired build passed the unchanged 14-case
hands-free suite and the Settings guard, 15/15 with zero retries
([original log](evidence/final-cap-browser-15.log.txt)). The sections below record the earlier
candidate and remain unchanged evidence for it.

## Final combined browser artifact

The final compact-controls build passed **14/14 hands-free browser cases**, zero retries,
one worker, exit 0, in 1.9 minutes. The existing Settings/draft/owner-handoff case also
passed unchanged in a separate two-case focused run. The [unchanged final addendum](evidence/review2-final-browser-qa.md.txt)
binds the actual source, build, fixtures and observations; [original full-run log](evidence/review2-final-browser-14.log.txt).

The new long-reply layout check exercises standby/Mute, paused/Resume and eligible-Off/Enable
at 320×640 with 200% text. Clear reading bands were 232, 183 and 147 px respectively against
the three-line minimum of 67.5 px; every reply hit test passed and each immediate control was
fully visible. Measurements before and immediately after each screenshot were identical,
with no intervening scroll. The earlier paused-preview concern was an incomplete image view,
not a failed assertion or observed product scroll jump. The original failed narrow-screen
test and all subsequent evidence remain retained. This final run includes the strengthened
long-request late-waveform assertion and supersedes the earlier 13-case source for current
browser qualification. No physical microphone or Pi hardware was exercised.

The [local validation receipt](evidence/review2-validation.json) records the final build and
focused checks as well as the **failed** pre-layout full web run. Current-head hosted CI,
final independent review, deployment and actual Pi acceptance remain separate gates.

## Earlier capture-repair evidence

Independent QA used Chromium's file-fed synthetic microphone with the bundled Vosk model,
fvad WASM, AudioWorklet, service worker and disposable API. Gateway transcription and reply
were explicit fixtures. The [unchanged QA addendum](evidence/review-round2-browser-qa.md.txt)
records source/build/fixture hashes, observations, earlier failures and limits.

| Evidence                                  | Result                                                                                                                                                      | Boundary                                                                                                                                                            |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Full browser suite                        | **13/13 passed**, zero retries, one worker, 1.8 minutes                                                                                                     | [Original log](evidence/round2-repaired-browser-2.log.txt); full-run spec snapshot hash is in the QA addendum                                                       |
| Final strengthened long-request assertion | **1/1 passed**, zero retries, 20.9 seconds                                                                                                                  | [Original log](evidence/round2-long-late-anchor-focused.log.txt); only the late-window assertion changed after the full run; other 12 cases unchanged               |
| Upload boundaries and admission           | Request-only canonical PCM, one upload/turn/run; two successive requests reuse one AudioContext and one worklet module registration                         | Real local detector and browser capture; waveform alignment establishes retained first/late request audio independently of fixture STT                              |
| Timing and preceding speech               | A 3.1-second wake-to-request pause and a long request after ordinary speech both succeed                                                                    | Synthetic acoustic fixtures, not Pi noise/far-field qualification                                                                                                   |
| Manual and lifecycle controls             | First-press voice and dictation remain stable; reload waits for local Resume; removed playback returns standby; deliberate mute controls cross-tab transfer | Real browser with file-fed audio; no physical microphone or background soak                                                                                         |
| Negative cases and cached assets          | Wake-only and three near phrases produce no upload/turn/run; deliberate mute survives reload; cached shell/model/fvad load offline                          | No offline Pi speech claim                                                                                                                                          |
| Separate CPU Whisper                      | Both frozen repaired WAVs yield every expected request word, including first and last, without wake or preface                                              | [Unchanged receipt](evidence/review2-boundary-whisper-receipt.json) and [assessment](evidence/review2-boundary-whisper-assessment.json); file-only, outside gateway |

The full 13-case run preceded one additional late-waveform assertion. The final assertion was
then run separately against the same repaired build; this packet does not claim a second full
13-case run with that assertion. Current-head CI must supply its own exact-source evidence.
The file-only Whisper WAVs came from the first repaired run, whose original first-window
correlation assertion failed. Their independent middle/late alignment and transcripts are
retained; neither that failure nor the old-build failures were overwritten. See the addendum
for the distinction between a demonstrated pause failure and an inconclusive old long-request
metric. Synthetic fixture provenance and exact PCM splicing are in the
[fixture README](../../../apps/web/e2e/fixtures/hands-free/README.md).

## Review repairs and gates

The unchanged [Opus 5.6 report](evidence/claude-round-2-report.md.txt) requested changes at the
reviewed head. The [status receipt](evidence/review-status-receipt.json) confirms the response's
model; xhigh was requested by the CLI and could not be independently confirmed by the reviewer.
The [orchestrator dispositions](review-round-2-dispositions.md) map every finding to its bounded
repair and regression evidence. These dispositions are not another independent review. Two
of three review rounds have been consumed; the final Astra slot remains reserved at packet
assembly. Its actual response and any final delta must be retained on the PR before acceptance.

The repaired integrated build passed 12/12 tasks. Focused suites passed: 118 runtime/core/PCM,
150 microphone/recorder, 137 UI, and 36 local-engine cases (overlapping suite counts must not
be added into a total). The pre-layout full web run had 4,084 passes and one unchanged editor toolbar failure;
no passing full local coverage result or new percentages are claimed. The isolated candidate
and base-source controls reproduced it with the current dependency graph, so the hands-free
source edits are not necessary for that failure. Historical-lock dependency behavior and
stochasticity remain unproven; fresh current-head hosted gates must pass. Required hosted checks on the current candidate remain separate from local results.

Historical head `0e86565d` passed the hosted
[Coverage job](https://github.com/Jacob-J-Thomas/GraphGoblin/actions/runs/52880469247/job/163707831768):
22/22 tasks, all 13 packages above every 90% threshold; [derived receipt](evidence/ci-0e86565d-coverage.json).
The earlier local whole gate did not pass because unchanged tooling/plugin provenance guards
rejected local generated artifacts; [historical gate receipt](evidence/local-gates-receipt.json).
No threshold or provenance guard was weakened. Historical seven-case browser and two-WAV
Whisper originals remain in this packet with their hashes; they do not supersede repaired QA.
The old Whisper wrapper's case-sensitive assertion failed only on initial lowercase “how”;
the retained assessment normalizes case without rewriting original transcripts.

## Hardware and preservation boundary

No physical or ambient microphone, Pi hardware, live provider action or installed gateway was
used in browser QA. It establishes neither kitchen noise/far-field accuracy nor foreground and
background continuity, CPU/memory, soak, physical permissions or installed-client activation.
The current Mac local Whisper route and kitchen loop remain unchanged. Pairing, recipes and
room defaults have separate baseline and post-deployment checks; fake browser replies do not
establish their live integration. Actual paired request/reply and owner hardware acceptance
remain on [open issue #902](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/902).

The browser observed HTTP(S) on the disposable origin; tested phrases were absent from
console/page errors, localStorage and non-audio chat POST bodies. This is not a complete
IndexedDB or raw-memory privacy audit. No household audio, private gateway configuration,
device credentials or private host locations are included.

`manifest.json` hashes every included file except itself and classifies unchanged originals
separately from derived summaries. Immutable Markdown reports use `.md.txt`. Original private
logs, traces and synthetic recordings remain retained by hash. Format reader pages before
sealing; verify the manifest and run `pnpm check:qa --base origin/main` before publication.
That packet check does not replace ordinary format, coverage, CI or independent review gates.
