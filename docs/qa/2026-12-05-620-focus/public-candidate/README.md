# #620 visible-focus correction: independent QA

**6 independent and 13 maintained browser cases passed, with zero retries.** The exact candidate is `f550999c514d6dc3f094b695eafe9412c8bd343a`, tree `3901555b3dac3ce663a28e7a30dd1069e89dc9b3`, against main `99385462bb313882f4eda5d326e3c907705bc2a7`.

The four baseline failures now return focus to a visible Run heading with a 2 px magenta outline. Recovery keeps focus on the same element. Normal Replay cancellation and unrelated draft input also retain their expected focus and request behavior.

| Verified path                                      | Candidate evidence                                                                                                          |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Focused command removed during outage              | [During outage](screenshots/command-removed.png), [After recovery](screenshots/command-recovered.png)                       |
| Replay closed by outage                            | [Closed review](screenshots/replay-expired.png), [After recovery](screenshots/replay-recovered.png)                         |
| Pause removed by another client                    | [External pause](screenshots/externally-paused.png), [External resume](screenshots/externally-resumed.png)                  |
| Command notice dismissed while commands are absent | [After dismissal](screenshots/failure-dismissed-offline.png), [After recovery](screenshots/failure-dismissal-recovered.png) |
| Normal Replay cancellation                         | [Escape](screenshots/replay-escape.png), [Cancel](screenshots/replay-cancel.png)                                            |
| Unrelated input                                    | [During outage](screenshots/draft-during-loss.png), [After recovery](screenshots/draft-after-recovery.png)                  |

[Immutable QA report](REPORT.md.txt) · [Typed measurements and all results](measurements.json) · [Source/build linkage](source-linkage.json) · [Exact independent spec](specs/focus-independent.spec.ts) · [Payload hashes](MANIFEST.json)

The companion negative-baseline packet preserves four direct reproductions and both initial harness failures with their corrections. The [original adverse review](https://github.com/Jacob-J-Thomas/GraphGoblin/pull/781#issuecomment-7442873685) remains separate. No evidence was overwritten. This candidate used the same corrected six-case independent spec. The maintained cases exercised availability, status truthfulness and credential boundaries on the same build.

Evidence uses disposable fixture data and establishes the bounded #620 behavior. It does not establish a #609 rehearsal, hosted CI, final audit, signed merge, owner acceptance, live devices or deployment.
