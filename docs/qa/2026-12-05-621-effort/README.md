# #621 independent behavior QA — fresh integrated candidate

PASS for the bounded #621 behavior on **020c84091b65f6c0619956f52ef65cc1cc59782f**, tree **0dcef9936844a3064d210da77feb3c67788e3a44**, December 5, 2026. Fresh results: **26 component tests and 5 Edge browser cases passed, zero retries**. Build passed. These are newly executed results, not the earlier packet's counts. No product failure or formal review scan occurred; the 0/3 review budget is unchanged.

## Observed behavior

| Check                                   | Result                                                                                                                                                                                                                                                  |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Inference and LLM decision save refusal | Real disposable API PUT responses were HTTP 400 with outer `EVALUATION_INVALID_CONFIGURATION` and `errors[].code: EFFORT_UNSUPPORTED`, `nodeId: work`, `path: config.effort`.                                                                           |
| Actionable page cause                   | Both notices named Work, max and GPT-5.5, stated the draft was not saved, supplied “Open Effort in Work”, and announced the field cause in the assertive channel.                                                                                       |
| Field action and unsaved choices        | Both actions opened the proper node dialog and focused a visible SELECT retaining `max`; Model retained `gpt-5.5`. Both selects were fully inside the 1440 × 900 viewport, 1366 × 36 px, `:focus-visible`, with a 2 px solid magenta outline.           |
| Correction                              | Choosing `xhigh` produced an accepted draft save, cleared the error notice, published with HTTP 200, and the returned published definition contained the explicit model and corrected effort.                                                           |
| Additional browser controls             | Inference and LLM choices kept unsupported max on a model switch until correction. A previously saved high effort stayed visible after a catalog change, then the queued run failed with the nested effort code before any fake-adapter `started` call. |
| Component controls                      | 11 effort-helper/component tests and 15 autosave tests passed, including stale revisions, current-value mismatches, mixed/general errors, warning filtering, deduplication, recovery generations and notice episodes.                                   |

The maintained browser cases already exercise the actual failing request/response and cause. No additional independent cause probe was needed or counted. A byte-derived execution copy retained every original assertion and added media/service-worker isolation plus response, port and focus receipts. It added a visible-field assertion; it did not substitute a synthetic refusal. `test-copy-proof.json` records reversible additions and exact bytes. All six screenshots were inspected. The earlier kept-max LLM screenshot shows the top of the scrolled dialog; the separate fresh focused LLM screenshot establishes the visible Effort field.

## Source, environment and historical reuse

The candidate combines original authored **6c798a0ef1d561711dd48792ccdfc863bdc125e1** with main **99385462bb313882f4eda5d326e3c907705bc2a7**. All six original component/test blobs match the candidate exactly. The two documentation files incorporate disjoint additions. Source and 56 built asset hashes remained unchanged across this run; the sole untracked checkout file is the isolated execution copy.

The historical report ran on **1c27ced8505e1389786ebb92f180aa31aacf49a8** / **8f733c183931d7e9efee97520c94471926abefda**. All 12 packet payload hashes at evidence tip **27730ad3b7a9fb4e7bf581b90a86db321dfdbdc5** were independently verified. Its whole EditorPage included later #666 context; its other five source/test files match. The older projected report is tied to **e466c49906137a0a8995c831a175dae3759538ac**, not the later frozen forecast or this candidate. Old reports and forecast bytes remain unchanged. Historical results provide provenance and context; this packet supplies fresh runtime evidence for the current shell combination.

Windows, Node **22.23.4**, pnpm **12.8.1**, Playwright **1.63.0**, installed Edge channel `msedge`; a clean browser context, media stubs and blocked service workers were used. Dependencies were installed offline/frozen with ignored scripts and copy import into this checkout's own virtual store; all 33,585 regular files had a single link and all 2,942 dependency links resolved within this checkout. The local fake-provider harness served the real API on ephemeral loopback ports. No real provider inference, owner store/settings, native devices, WSL, Docker or deployment was used.

Build: `pnpm --filter @graphgoblin/web... --workspace-concurrency=1 run build`. Targeted component files: `apps/web/src/editor/effort-issues.test.tsx`, `apps/web/src/editor/useAutosave.test.tsx`. Browser selection is the three declarations recorded in `test-copy-proof.json` (two parameterized inference/LLM declarations plus one saved-effort control), workers 1, retries 0, maximum failures 1. No full browser regression or duplicate behavior rerun occurred.

## Documentation and evidence limits

The fresh documentation check distinguishes draft/Settings HTTP 400, validate HTTP 200 with `publishable: false`, publish HTTP 422 `LOOP_INVALID`, pinned-run failure details and process-default startup refusal. Draft failures, corrected save/publish and pinned-run refusal were executed here; the Settings, unsupported-publish, validate and startup distinctions were checked against owning source, not independently executed. See `documentation-check.json` for exact paths and limits.

The maintained server teardown completed. No matching checkout or E2E server Node process remained, and the five captured app ports had zero listening sockets. Control/base server ports were not captured individually. Socket timeout results are recorded only as nonconnections, not misreported as refused connections.

Private logs, raw browser JSON, traces (if any), machine paths and live-source raw responses are excluded from the public packet; originals and their hashes remain local. Two evidence-only corrections are preserved: a historical manifest parser initially expected an array rather than the actual path/hash map; a port observer initially mislabeled Windows timeout 10035 as refusal. Neither changed source, test assertions or a product verdict, and no product test was rerun. Existing jsdom CSS parser and terminal color warnings are preserved in raw logs; all requested tests completed successfully.

This is independent touched-systems behavior QA for original #621. It does not establish later exact-head applicability, hosted CI, formal review, signed merge, owner acceptance, native/PWA qualification or release. A later integration after #620 advances main needs precise source binding and further testing only where the new delta warrants it. No broader debt, successor assignment or unrelated work is admitted.

## Portable evidence

- [Fresh cases, response bodies and typed focus measurements](fresh-results.json)
- [Source, built assets and historical hashes](source-and-build.json)
- [Documentation contracts](documentation-check.json)
- [Dependency isolation](dependency-isolation.json)
- [Execution receipts](execution-receipts.json)
- [Maintained test-copy proof](test-copy-proof.json)
- [Original maintained source](tests/model-effort.original.spec.ts.txt) and [executed copy](tests/model-effort.qa.spec.ts.txt)
- [Private original hashes](private-originals-hashes.json)
- [Inference refusal](screenshots/refused-max-inference.png), [inference Effort focus](screenshots/effort-focused-inference.png), [LLM refusal](screenshots/refused-max-llm.png), [LLM Effort focus](screenshots/effort-focused-llm.png)
