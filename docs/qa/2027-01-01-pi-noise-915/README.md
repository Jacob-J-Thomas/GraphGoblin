# Hands-free Send in a noisy room: QA for PR #915

Part of #902, which stays open for the owner's real-microphone acceptance.

**Verdict: PASS, with one medium follow-up (S1)**, for the touched systems (`qa:touched-systems`), by an
independent QA agent that wrote none of the code.

- Tested commit: `2e0f902b2c174067bfec9fda053d1a2022fe573e`. Later commits change only documents.
- Device: Raspberry Pi 4 Model B, 8 GB, Debian 13.
- Synthetic clips, and local mixes of one room recording that the owner allowed. That recording is not
  published, and no speech in it was described or logged. No live microphone was used.

Levels below are relative to the talker.

## First round: FAIL

QA of `24f36ab7` found that a question softer than the wake phrase could be cut short and sent, and
that the two new browser cases failed half the time. See the
[first report](evidence/qa-report-1.md.txt).

## Second round: FAIL

QA of `6cd59e66` found those fixed, but several seconds of steady noise before the wake phrase kept the
request open, and a softer question straight after other talk was still cut. See the
[second report](evidence/qa-report-2.md.txt).

## Third round: PASS

| Area                                                        | Result                                |
| ----------------------------------------------------------- | ------------------------------------- |
| Unit tests                                                  | 251 of 251                            |
| Hands-free browser suite, no retries                        | 16 of 16                              |
| Two noise browser cases, repeated, no retries               | 8 of 8                                |
| 3 to 20 s of steady noise first, direct                     | 14 of 14 ended, one about 2 s late    |
| The same through Chromium                                   | 3 of 5; the other 2 misheard the wake |
| Softer question after other talk, direct / Chromium         | 6 of 6 / 5 of 5 whole                 |
| Television 25, 20 and 16 dB below                           | 13 of 15 sent; base 0 of 15           |
| Mixes of the owner's room                                   | 4 of 4 sent                           |
| Near phrases, background speech, wake alone in steady noise | Nothing sent                          |

See the [third report](evidence/qa-report-3.md.txt).

## Findings left open

| Finding                                                                 | On base                        | Disposition                 |
| ----------------------------------------------------------------------- | ------------------------------ | --------------------------- |
| S1: a wake phrase said alone can send a television (2 of 9 runs)        | Held open in 5 of 8, none sent | Follow-up PR, next          |
| S2: a wake within about 0.5 s of listening starting, with sound playing | Yes                            | Follow-up; **Send** ends it |
| S3: a question 14 dB below the wake phrase, after quieter talk, is cut  | No, sent whole                 | Accepted and documented     |
| S4: the wake phrase is sometimes misheard in noise                      | Yes                            | Accepted: nothing is sent   |
| R3: the quietest room mix carries up to 2 s of extra room sound         | Not sent at all                | Accepted                    |

S1 is a privacy matter, because room sound is uploaded to the owner's own gateway without a request.
It does not block this change because base holds such a request open more often and can still send it.

## Not established

Live voices, a real microphone and room echo, real television sound, and slowly spoken wake phrases.
Review findings are in [review-dispositions.md](review-dispositions.md).
