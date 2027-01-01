# Hands-free on a Raspberry Pi 4: QA for PR #912

Part of #902, which stays open for the owner's real-microphone acceptance.

**Verdict: PASS** for the touched systems, by an independent QA agent that wrote none of the code.

- Tested commit: `8967ecfdbcd809d9c26a63936f6c66cee41c366e`. Later commits change only documents.
- Device: Raspberry Pi 4 Model B, 8 GB, Debian 13, with its normal background programs running.
- Synthetic clips only. No physical microphone, real Goblin profile or owner gateway was used.

## First round: FAIL

QA of `45fe8d5d` found that speech after the silence limit could be sent with a slow first request,
that “Hey gobbling” could be accepted, that a missed deadline was reported wrongly, and that a real
wake soon after a false one was lost. See the
[first report](evidence/qa-report-1.md.txt).

## Second round: PASS

| Area                                                    | Result                                 |
| ------------------------------------------------------- | -------------------------------------- |
| Focused unit tests                                      | 227 of 227                             |
| Hands-free browser suite                                | 14 of 14                               |
| Three timing-sensitive browser cases, five repeats each | 15 of 15                               |
| Other speech after 2.9 to 6 s of silence is not sent    | 9 of 9                                 |
| Wake recognized about 5 s late sends only the request   | 2 of 2                                 |
| False trigger, real request, other speech               | 4 of 4 sent only the request           |
| Recognition blocked 8 to 9 s                            | 3 of 3 reported overload, nothing sent |
| Genuine wakes accepted                                  | 26 of 26                               |
| Consecutive requests                                    | 28 of 28 engine, 10 of 10 runtime      |
| Wake alone and three near phrases, runtime              | 0 of 4 sent                            |
| Memory                                                  | Flat after warm-up, about 250–282 MiB  |

See the [second report](evidence/qa-report-2.md.txt).

## Findings left open

| Finding                                                        | On base | Disposition                                    |
| -------------------------------------------------------------- | ------- | ---------------------------------------------- |
| “Hey gobbling” is accepted at about one start offset in eight  | Yes     | Follow-up; no worse than before                |
| A very slow device can lose a request it had finished          | Worse   | Accepted: nothing is sent, message is true     |
| “Hey Goblin” said twice counts as a request                    | Yes     | Follow-up                                      |
| The long-request browser test tolerates 60 ms of browser drift | Changed | Follow-up: compare with the audio the page got |
| ADR-0098 overstated that reuse gives the same words            | New     | Corrected after QA                             |

The drift limit was raised from 20 ms because Chromium inserts or skips 10 ms blocks on a busy host,
also on a page without Goblin. QA reproduced that, and every payload it located was an exact,
unbroken slice of the audio the product received.

## Not established

Real voices and microphones, room noise, music, the installed app, a hidden tab, and sessions longer
than about 75 seconds of audio. Long requests still need some spare processor time. Review findings
are in [review-dispositions.md](review-dispositions.md).
