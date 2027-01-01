# Wake phrase alone over a television: QA

Part of #902, which stays open for the owner's real-microphone acceptance. This repairs finding S1 of
the [QA for PR #915](../2027-01-01-pi-noise-915/README.md).

**Verdict: PASS** for the touched systems (`qa:touched-systems`), by an independent QA agent that wrote
none of the code.

- Tested commit: `6992b3e364e92ba3fb0cde006811e207f76bd2a6`. Later commits change only documents.
- Device: Raspberry Pi 4 Model B, 8 GB, Debian 13. Synthetic clips only; no live microphone or voice.

Wake phrase alone, television 16 to 25 dB below the talker, fed directly to the product, 15 runs each:

| Result                            | This change | Before (`2e0f902b`) |
| --------------------------------- | ----------- | ------------------- |
| Seconds of television sent        | 0           | 3 (6.6, 6.6, 7.9 s) |
| Clip of about 0.24 s sent         | 2           | 1                   |
| Still open when the clip ended    | 1           | 3                   |
| Returned to standby, nothing sent | 12          | 8                   |

Unit tests passed 252 of 252 and the hands-free browser suite 16 of 16 without retries. A crash or
louder voice just before the wake, and the earlier noise fixes, behaved as before. See the
[report](evidence/qa-report.md.txt).

## Findings left open

None was attributed to this change; each also occurs before it.

| Finding                                                                       | Disposition                                      |
| ----------------------------------------------------------------------------- | ------------------------------------------------ |
| Through Chromium, a television can still hold a bare wake open (5 of 10 runs) | Follow-up; ADR-0098 and the testing guide say so |
| A wake is sometimes rejected over a television although “goblin” was heard    | Follow-up; nothing is sent                       |
| A clip of about 0.24 s can be sent when a word directly follows the wake      | Follow-up; in ADR-0098                           |
| One normal request over a television stayed open through Chromium             | Known limit; **Send request now** ends it        |

## Review

One formal round by a separate Claude agent that wrote none of the code, by reading only. The product
owner chose a Claude review for this work, a recorded exception to review by the other model family.
Verdict at `6992b3e3`: **approve**, nothing that must change.

| Suggestion                                                             | Disposition                                                             |
| ---------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Keep the first level only when the drop is below about 10 dB           | Not taken: QA found no harm with a crash or louder voice in 9 of 9 runs |
| A wake that only the constrained final reveals can still measure quiet | Documented in ADR-0098; follow-up                                       |
| Very short clips may remain                                            | Counted by QA and documented                                            |
