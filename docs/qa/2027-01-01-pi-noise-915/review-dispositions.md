# PR #915 review findings and dispositions

The implementation is by Claude. The product owner chose a Claude review for this pull request, so this
is a recorded exception to review by the other model family. One independent Claude agent, which wrote
none of the code, did three rounds, the maximum. An automatic Codex review also ran when the pull
request was opened.

| Round           | Commit     | Verdict         |
| --------------- | ---------- | --------------- |
| Automatic Codex | `2eaf3289` | Two P2 findings |
| 1               | `c8547d0a` | Request changes |
| 2               | `e976cf2d` | Approve         |
| 3               | `24f36ab7` | Approve         |

**No formal review covers the commits after `24f36ab7`.** `6cd59e66` and `2e0f902b` repair the QA
findings below. The review budget was used, so the implementer assessed them, and the QA agent read each
change as well as testing it. Its opinions are in the second and third reports.

## Automatic Codex

| Finding                                                 | Disposition                                                         |
| ------------------------------------------------------- | ------------------------------------------------------------------- |
| Long even speech teaches the room level and stops       | Fixed in `6cd59e66`: that level is not used while a request is open |
| A clink before the wake sets the wake phrase's loudness | Fixed in `e976cf2d`: the level is a sustained one over the phrase   |

## Round 1

| Finding                                                        | Disposition                                                    |
| -------------------------------------------------------------- | -------------------------------------------------------------- |
| A crash or louder voice before the wake erases the request     | Fixed in `e976cf2d`                                            |
| A short loud voice during the request truncates or discards it | Fixed: the reference is the wake phrase and does not move      |
| A television 18 dB below still holds the request open          | Fixed: one reference for the endpoint and the recognizer       |
| A request much quieter than the wake is lost                   | Improved in `6cd59e66` and `2e0f902b`; the limit is documented |
| Live audio is silenced in 100 ms steps                         | Accepted: uploaded audio is unaffected                         |
| The wake timeout discards without asking for a final           | Existed before this change; follow-up                          |
| Documentation and test numbers disagree                        | Fixed                                                          |

## Rounds 2 and 3

| Finding                                                               | Disposition                                                  |
| --------------------------------------------------------------------- | ------------------------------------------------------------ |
| A late partial followed by a pause measures the phrase too quiet      | Fixed in `24f36ab7`; S1 is a remaining form of it            |
| “Hey” placed too early over a louder sound                            | Fixed in `2e0f902b`: measured back from the end of “goblin”  |
| A phrase older than the retained audio measures unrelated sound       | Accepted: needs about 12 s of lag, beyond the overload limit |
| No committed test of a burst inside a long request through all stages | Follow-up; QA exercised it                                   |

## QA findings

| Finding                                                           | Disposition                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------------ |
| F1: a softer question is cut and sent                             | Fixed in `6cd59e66`; QA confirmed                            |
| F2: the new browser cases are unreliable                          | Fixed in `6cd59e66`; QA confirmed                            |
| F3: very even speech is taken for room noise                      | Fixed in `6cd59e66`; QA confirmed                            |
| F4: a bang over the wake, or a pause after it in noise            | Same on base; accepted                                       |
| R1: steady noise before the wake keeps the request open           | Fixed in `2e0f902b`; QA confirmed                            |
| R2: a softer question after other talk is cut                     | Fixed in `2e0f902b`; QA confirmed, except S3                 |
| R3: up to 2 s of room sound after the request in the quietest mix | Accepted                                                     |
| R4: a request is dropped after 12 s or more of steady noise       | Fixed in `2e0f902b`; also failed on base                     |
| R5: a television that starts after the wake                       | Accepted and documented                                      |
| S1 to S4                                                          | See [README.md](README.md); ADR-0098 now describes S1 and S2 |
