# PR #912 review findings and dispositions

The implementation is by Claude. The repository normally asks for a reviewer from the other model
family. The product owner expected a Claude review for this pull request, so this is a recorded
one-time exception. One independent Claude agent, which wrote none of the code, did three rounds,
the maximum. The automatic Codex review on GitHub did not run because of its usage limit.

| Round | Commit     | Verdict         |
| ----- | ---------- | --------------- |
| 1     | `45fe8d5d` | Request changes |
| 2     | `f3702734` | Request changes |
| 3     | `f772ed73` | Approve         |

## Round 1

| Finding                                                       | Disposition                                                       |
| ------------------------------------------------------------- | ----------------------------------------------------------------- |
| Standby stays deaf while a false candidate is pending         | Fixed: a disproved candidate returns to standby and replays audio |
| Replay can start after a phrase that only a late final shows  | Fixed: replay starts two seconds before the phrase                |
| Five-second pre-roll is shorter than the ten-second lag bound | Fixed: twelve-second pre-roll                                     |
| A missed final deadline says recognition could not load       | Fixed: reported as a device that cannot keep up                   |
| Abandoned and replayed work counts as live lag                | Fixed                                                             |
| Leak tests use implausible times                              | Fixed: stale words now map to plausible times                     |
| Resuming after an overload starts cold                        | Accepted: the first request after it is slower                    |
| Long standby speech reaches a word limit                      | Fixed: unrelated standby words are not kept                       |

## Round 2

| Finding                                                                   | Disposition                                                    |
| ------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Blocker: a late-recognized wake can include speech from after its request | Fixed: silences are tracked for all retained audio             |
| Quiet speech the voice detector misses can be cut from a late request     | Accepted: it only sends less audio; follow-up                  |
| The lag bound does not hold after a rejection                             | Fixed: bounded by stream position; abandoned work is withdrawn |
| The changelog says what is sent is unchanged                              | Fixed                                                          |
| A wake straddling a forced final can be split                             | Fixed: standby resumes where the false partial was heard       |
| A manual Send on an unverifiable wake mutes without an explanation        | Existed before this change; follow-up                          |

## Round 3

The reviewer repeated both blocker sequences against the real capture core. The request now ends at
its own silence in each. It found nothing that must change before merge. Its missing-test and ADR
wording suggestions are applied. A harmless duplicate entry in the silence list is left as is.
