# Final Astra round 3 disposition

Reviewed head: `ebe10c27600283476aa6ddc34d3cbc608e3beeeb`; tree
`bfd93f7b2a78d187c419228f334e0cf2c742d092`; base `08e4937dea65291a920f499096d0c747ad927cce`.
Actual response: [final-astra-review.md.txt](evidence/final-astra-review.md.txt), retained
byte-for-byte. This was round 3 of 3. Under the capped review route there is no fourth scan:
the delivery orchestrator assesses the final delta, independent behaviour QA rechecks what the
fix could change, and current-head hosted CI must pass.

| Finding                                                                                     | Disposition and repair                                                                                                                                                                                                                                                                                                                                                                                                                 | Evidence boundary                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1 (P2): a final recognized word beyond the 120-second cap discards the whole valid request | FIX-IN-PR, as prescribed. `verifiedWake` selects only complete post-wake words whose end is within both the consumed input and the retained request endpoint (`phraseEnd + maxRequestSamples`). A straddling or later word is excluded; no endpoint is invented. Adapter and core share `HANDS_FREE_MAX_REQUEST_MS`. Core validation, final-frame barrier, release, deadline, cancellation and stale-callback behaviour are unchanged. | Seven adapter/core regressions and two runtime regressions failed before the fix. On the fix: 173 focused hands-free unit tests, typecheck, lint and format pass. The reviewer's unchanged harness now emits 3,840,000 bytes for both the exact-cap and 30 ms-beyond-cap cases. The [adapter/core run](evidence/final-cap-adapter-core-run.json) shows six legal limit cases with one exact prefix each, and three wake-only/straddling/post-cap-only cases discarded. |

## Orchestrator assessment of the final delta

The delta is five files: the shared constant in `capture-session.ts`, whole in-bound word
selection in `local-engine.ts`, and their tests plus `runtime.test.ts`. Hashes are in the
[final source snapshot](evidence/final-cap-source-snapshot.json). The browser runtime still
passes only the fixed default cap; the optional smaller bound exists for matching custom core
consumers and tests, and is refused when non-integer, non-positive or above the hard ceiling.
A result whose only post-wake words straddle or follow the cap carries no request proof, so a
request without earlier in-bound proof still fails closed. Earlier valid proof in the core is
preserved because the core keeps it when no new proof is supplied. No other finding was raised.
The repaired head was not independently reviewed. This assessment is not another review round.

## Regression envelope on the repaired build

The repaired build passed the unchanged 14-case hands-free browser suite and the unchanged
Settings/draft/owner-handoff guard: **15/15**, zero retries, one worker, 2.0 minutes
([original log](evidence/final-cap-browser-15.log.txt)). No end-to-end source changed. The
120-second lexical edge is established by numeric contract tests, not real Vosk inference,
a 120-second acoustic fixture or Pi hardware.

Actual Pi microphone accuracy, foreground/background continuity, CPU/memory, soak and the
deployed client update remain hardware acceptance on #902.
