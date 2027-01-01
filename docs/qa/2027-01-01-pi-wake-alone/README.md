# Wake phrase alone over a television: QA

Part of #902, which stays open for the owner's real-microphone acceptance. This repairs finding S1 of
the [QA for PR #915](../2027-01-01-pi-noise-915/README.md).

**Verdict: PASS** for the touched systems (`qa:touched-systems`), by an independent QA agent that wrote
none of the code.

- Tested commit: `49bf10eab00b39b03a8a96fa7bc0a2f481f005fb`. Later commits change only documents.
- Device: Raspberry Pi 4 Model B, 8 GB, Debian 13. Synthetic clips only; no live microphone or voice.

The first QA round passed `6992b3e3`. A Codex review then found a flaw in the rule, repaired in `49bf10ea`,
and QA repeated the checks on that commit.

Wake phrase alone, television 16 to 25 dB below the talker, fed directly to the product, 15 runs each:

| Result                            | This change | Before (`2e0f902b`) |
| --------------------------------- | ----------- | ------------------- |
| Seconds of television sent        | 0           | 3 (6.6, 6.6, 7.9 s) |
| Clip of about 0.24 s sent         | 2           | 1                   |
| Still open when the clip ended    | 1           | 3                   |
| Returned to standby, nothing sent | 12          | 8                   |

Both commits gave the same totals. On `49bf10ea`, unit tests passed 253 of 253 and the hands-free browser
suite 16 of 16 without retries. Requests that start 8 to 14 dB louder than the wake phrase were whole and
on time in 10 of 10 runs. The flaw Codex found did not occur in any real recognizer run on either
commit, so its repair is proven only by a unit test. See the [first report](evidence/qa-report.md.txt)
and the [recheck](evidence/qa-recheck.md.txt).

## Findings left open

None was attributed to this change; each also occurs before it.

| Finding                                                                       | Disposition                                      |
| ----------------------------------------------------------------------------- | ------------------------------------------------ |
| Through Chromium, a television can still hold a bare wake open (5 of 10 runs) | Follow-up; ADR-0098 and the testing guide say so |
| A wake is sometimes rejected over a television although “goblin” was heard    | Follow-up; nothing is sent                       |
| A clip of about 0.24 s can be sent when a word directly follows the wake      | Follow-up; in ADR-0098                           |
| One normal request over a television stayed open through Chromium             | Known limit; **Send request now** ends it        |

## Review

Two formal rounds by a separate Claude agent that wrote none of the code, by reading only, and an automatic
Codex review when the pull request was opened. The product owner chose a Claude review for this work, a
recorded exception to review by the other model family.

| Round           | Commit     | Verdict        |
| --------------- | ---------- | -------------- |
| 1               | `6992b3e3` | Approve        |
| Automatic Codex | `4fe1fed1` | One P2 finding |
| 2               | `49bf10ea` | Approve        |

| Finding or suggestion                                                              | Disposition                                                              |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Codex: a louder start of the request raises the phrase level, and the rule kept it | Fixed in `49bf10ea`: only a later end is ignored, with a regression test |
| Keep the first level only when the drop is below about 10 dB                       | Not taken: QA found no harm with a crash or louder voice in 9 of 9 runs  |
| A wake that only the constrained final reveals can still measure quiet             | Documented in ADR-0098; follow-up                                        |
| Very short clips may remain                                                        | Counted by QA and documented                                             |
