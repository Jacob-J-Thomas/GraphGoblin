# Hands-free requests for a real voice: QA

Part of #902, which stays open for the owner's acceptance on the paired device.

**Verdict: PASS** for the touched systems (`qa:touched-systems`), by an independent QA agent that wrote
none of the code.

- Tested commit: `57f5200273de294c0e473dcca025ef436dd70f86`. Later commits change only documents.
- Device: Raspberry Pi 4 Model B, 8 GB, Debian 13.
- The owner recorded 18 takes on the device and agreed to their use there. They are not in this
  repository, no words from them are in this packet, and they are deleted after the merge.

| Check                                                     | Result                                     |
| --------------------------------------------------------- | ------------------------------------------ |
| Real questions, 15 takes, two runs each                   | 30 of 30 sent by themselves                |
| Real wake-only takes (2) and a conversation (1), two runs | 6 of 6 sent nothing                        |
| The same on the base commit, 8 question takes             | 0 of 8 sent                                |
| Hands-free browser suite, no retries                      | 15 of 15                                   |
| Hands-free and Goblin unit tests                          | 412 of 412                                 |
| Synthetic runs through the product                        | 29 of 31 as expected; the other two are F3 |
| False wakes, QA's 30 minutes of public audiobook speech   | none                                       |

Three of the 11 takes with a television stayed open for 12 to 26 seconds and contain its sound. See the
[full report](evidence/qa-report.md.txt).

## Before QA, by the author

- The owner used the change live on the device before the review fixes: seven of seven takes did the
  right thing. Eleven takes shaped the rules; the seven from that live run came later. One of those
  later takes, a softly asked question, then set the 9 dB margin.
- An hour of LibriSpeech test-clean gave three false wakes before the final wake check, and two of them
  sent audio. With that check, the three pieces with false wakes and one other gave none, and neither
  did a second hour of other recordings by the same 40 readers.

## Findings left open

| Finding                                                                         | Disposition                                                             |
| ------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| F1: two shorter pauses around a short word can also cut a request               | Follow-up; ADR-0098 and the frontend guide now say so                   |
| F2: “hey gobbling” wakes it every time                                          | Accepted limit; wording corrected                                       |
| F3: a repeated “Hey Goblin” is sent as the request; the same before this change | Follow-up                                                               |
| F4: no false wake in one hour allows a true rate of up to about three an hour   | Recorded here; conversation and television speech remain to be measured |

## Review

Three formal rounds by a separate Claude agent that wrote none of the code, by reading only, and an automatic
Codex review when the pull request was opened. The product owner chose a Claude review for this work, a
recorded exception to review by the other model family.

| Round           | Commit     | Verdict         |
| --------------- | ---------- | --------------- |
| 1               | `4af72389` | Request changes |
| 2               | `d9972b27` | Approve         |
| Automatic Codex | `f85e2969` | No findings     |
| 3               | `3500bb8e` | Approve         |

| Finding                                                                             | Disposition                                                                  |
| ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Last words after a short pause were cut off                                         | Fixed in `d9972b27`, with tests                                              |
| Standby maintenance moved the endpoint's clock and forgot the room                  | Fixed in `d9972b27`, with a test in the runtime's order                      |
| The silence interval is shorter in practice than the setting                        | Documented: waiting for all of it held real requests open for the television |
| After a long pause, a request can end soon after one short word                     | Documented: a longer wait held a real request open 9 seconds more            |
| Documents understated that other speech can wake it                                 | Fixed in `57f52002`                                                          |
| Tests missed the 9 dB margin, the accepting side of the wake check and late replies | Fixed in `57f52002`                                                          |
