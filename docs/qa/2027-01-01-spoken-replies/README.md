# Spoken replies to voice requests: QA

Part of #681 and #722, which stay open for the owner's check on a real Mac gateway.

**Verdict: PASS** for the touched systems (`qa:touched-systems`), by an independent QA agent that wrote
none of the code.

- Tested commits: `8deb99489c4b04b026962063055f0ccce2050a78` in full and
  `49ea9bdd13fb61ef9003fb4930ff6d2aad44de32` for the two fixes after it. Later commits change only documents.
- Device: Raspberry Pi 4 (Linux), headless muted Chromium, synthetic text and audio. Linux has no `say`, so
  the product's engine ran a stand-in script there. Real macOS speech was tested only by the macOS CI job.

| Check                                            | Result                                                                 |
| ------------------------------------------------ | ---------------------------------------------------------------------- |
| Real `say` in the macOS CI job (run 53209526864) | One sentence spoken to a valid WAV in 1,072 ms                         |
| Route on disposable gateways                     | 77 checks: 74 passed, 2 failed for F1, 1 was an error in the QA script |
| Hands-free in the browser, 12 situations, twice  | As documented; no request was captured from a spoken reply             |
| Hands-free browser suite, no retries             | 15 of 15                                                               |
| Speech text, process, chat and Goblin unit tests | All passed; 100% line coverage of the four new files                   |
| Recheck of F2 and F3                             | Passed, with R1 left                                                   |

See the [full report](evidence/qa-report.md.txt).

## Findings left open

| Finding                                                                                     | Disposition                                    |
| ------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| F1: the gateway takes about 70 seconds to stop when a request is open; not caused by speech | #921                                           |
| R1: the flags of England, Scotland and Wales leave invisible characters in the spoken text  | Accepted; what `say` does with them is unknown |
| How the voice sounds, including “It's” and “café”, and long replies on a real Mac           | The owner's listening check after deployment   |
| The engine measurements asked for in #720 do not exist for `say`                            | Stated in ADR-0101 for the owner               |

F2 (the option promised a voice the gateway may not have) and F3 (flags and keycap marks were spoken) are
fixed in `49ea9bdd`.

## Review

Two formal rounds by a separate Claude agent that wrote none of the code, by reading only. The product owner
chose a Claude review for this work, a recorded exception to review by the other model family.

| Round | Commit     | Verdict                                                                   |
| ----- | ---------- | ------------------------------------------------------------------------- |
| 1     | `ccded813` | Request changes: one blocking finding, nine to fix                        |
| 2     | `47587009` | Approve, with two small findings and the macOS CI step to be seen passing |

| Finding                                                                    | Disposition                                         |
| -------------------------------------------------------------------------- | --------------------------------------------------- |
| The real `say` test did not run in CI                                      | Fixed: a macOS CI step, seen passing                |
| Hostile replies could block the gateway for seconds                        | Fixed; QA measured at most 26 ms                    |
| Code in lists or quotes was read aloud                                     | Fixed for the reported cases, with tests            |
| A lost connection left hands-free stuck; shutdown waited for speech        | Fixed with deadlines and cancellation               |
| Manual voice and typed paths untested; empty audio accepted; text encoding | Fixed; pronunciation is left to the listening check |
| Audio could stay on disk after a crash                                     | Fixed: removed at the next start                    |
| Requirements left out and the #720 gate were not stated plainly            | Fixed in ADR-0101                                   |
| A long code reply ended in a broken sentence                               | Fixed in `f5c07c55`, with a test                    |
