# #620 independent focus QA: negative baseline

Four served-browser paths reproduce the adverse focus finding on PR #781. This packet contains baseline evidence only; it claims no corrected-candidate pass or formal review.

- Baseline head: `04359658dfb931e1b10d03a3002a72680b3ca49b`.
- Baseline tree: `461cfbe3ae475ade3852707d9f52a3a16cdb0e8e`.
- Main/base: `99385462bb313882f4eda5d326e3c907705bc2a7`.
- Environment: Node 22.23.4, pnpm 12.8.1, disposable Edge context, the maintained real-API E2E fixture with in-memory stores and fake harnesses, loopback ephemeral ports, blocked service workers and stubbed media access.
- Build: `pnpm --filter @graphgoblin/web... build` passed.

## Observed behavior

| Scenario                                                                 | Result                                                           | Evidence                                                                                                   |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| A focused Pause command disappears during outage                         | F1 reproduced: focus on a clipped 1 × 1 px paragraph             | [Screenshot](screenshots/command-removed.png)                                                              |
| An outage closes the keyboard-opened Replay review                       | F1 reproduced: same clipped destination                          | [Screenshot](screenshots/replay-expired.png)                                                               |
| An external client pauses the run while Pause is focused                 | F1 reproduced: same clipped destination                          | [Screenshot](screenshots/externally-paused.png)                                                            |
| Keyboard dismissal of a command-failure notice while commands are absent | F1 reproduced: same clipped destination                          | [Screenshot](screenshots/failure-dismissed-offline.png)                                                    |
| Normal Replay Escape and Cancel                                          | Passed: visible enabled opener, 2 px magenta outline, no writes  | [Escape](screenshots/replay-escape.png), [Cancel](screenshots/replay-cancel.png)                           |
| Unrelated Input draft through outage and recovery                        | Passed after harness correction: same focus and draft, no writes | [During outage](screenshots/draft-during-loss.png), [After recovery](screenshots/draft-after-recovery.png) |

The failing destination has `clip-path: inset(50%)`. It owns DOM focus and even computes a 2 px outline, but the clipping prevents a visible keyboard location. The [pre-loss Pause capture](screenshots/pause-before-loss.png) and normal cancellation are positive controls. Measurements and screenshots were captured before assertions, including failures.

## Preserved harness failures

The original six-case run had one pass and five failures with zero retries. Three directly reproduce F1. Two were harness assumptions; their original results remain recorded in [measurements.json](measurements.json) and the original logs remain privately retained:

- The unrelated textarea kept focus and its exact draft, with a 440 × 64 px unclipped box and 2 px outline. Outage layout reflow put it below the viewport. That control tests no focus theft, not automatic scrolling. The corrected harness omits the viewport/hit-test requirement only for the untouched input, retaining all strict visible-destination checks for focus handoffs.
- The synthetic HTTP 409 body lacked the required problem-details `code`, so the API client correctly displayed `Conflict (HTTP_409)` before dismissal was reached. Adding `code: 'CONFLICT'` followed `packages/api-client/src/errors.ts`. The corrected fixture then reached dismissal and reproduced F1.

Only those two cases were rerun, in a separately retained execution with zero retries: the input control passed and the notice-dismissal path failed on the clipped destination. The exact [first spec](specs/baseline-v1.spec.ts) and [corrected spec](specs/baseline-v2.spec.ts) retain the distinction.

## Evidence boundary

[measurements.json](measurements.json) contains typed focus measurements, normalized commands, exact identities and outcomes. [MANIFEST.json](MANIFEST.json) hashes every selected payload. Raw browser reports, logs and traces with local paths remain private; their hashes identify the originals without publishing their contents. Screenshot bytes are copied unchanged and use disposable fixture data.

The failing baseline handoff cases stop at the invalid destination and do not establish their downstream recovery behavior. The corrected candidate must reach every recovery/no-write assertion. This packet does not establish #609 integration, complete #620 acceptance, hosted CI, final audit, deployment, native-device qualification or owner acceptance.
