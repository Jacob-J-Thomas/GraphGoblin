# #666 independent behavior QA — refused record keys

**PASS for the bounded #666 criteria on 9d155e9b3590954c5734540c8a2655d2b995f8e7**, tree **0bdf080656b229af2461eee0693186f777e4682c**, December 5, 2026. Fresh execution: **13 component tests, one maintained served Edge case and one independent served Edge probe passed, zero retries**. The web/dependency build passed. No product failure, source repair or formal review scan occurred; the review budget remains 0/3.

## Current observations

| Criterion                      | Fresh evidence                                                                                                                                                                                                                                                                                                                 |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Refused Key is held input      | Both `__proto__` entries remain visibly refused. The toolbar says “Draft saved” plus “Field input kept in this window only”, and does not say “All changes saved”.                                                                                                                                                             |
| Independent simultaneous holds | The independent browser probe corrects alpha to `renamed-alpha`, receives one real HTTP 200 draft save and keeps the beta refusal/held status. Returning beta to its accepted key removes its hold. Components also combine two refused Keys and a held Value; correcting or discarding each clears only its own contribution. |
| No refused-only save           | The independent probe observes zero PUTs over 1800 ms, three current 600 ms autosave intervals. Canonical accepted variables remain exact. After correction and duplicate-key blur, another 1800 ms produces no additional save; the sole sent definition contains the complete accepted values under the corrected key.       |
| Discard/removal/cleanup        | Current components cover duplicate blur, row removal with exact saved remainder, reload, nested node-dialog closure and unmount. The StrictMode registry case counts each reporting field once, releases removed fields and tolerates absence of a provider.                                                                   |
| Real editor integration        | The maintained served case preserves unfinished variable/schedule text across reference-repair renames, checks repaired-form focus and exact accepted draft boundaries, and exercises the refused-Key status transition in the built app. All original assertions are retained.                                                |

The two focused component files are `apps/web/src/editor/EditorPage.held-input.test.tsx` (7 tests) and `apps/web/src/editor/save-status.test.ts` (6 tests). The independent browser probe uses the real disposable API, a canonical accepted-variable baseline, measured quiet intervals and exact PUT payload/readback checks. Its three screenshots were inspected: the existing toolbar wording is visible; the second Key is near the viewport's lower edge in the first screenshot, while DOM checks and the next screenshot establish its retained refusal. No new wording or control was introduced.

## Source identity and historical attribution

The candidate is the exact automatic merge of original **8a4772d986600a04c474f80beb20355e94a0447b** and signed main **0d7a7dd90aedf2106afacbd0f047a06d5a1d9ccc**; an independent merge-tree result matches its tree. RecordKey, the held-input registry, the editor held-status region, its provider region and the selected maintained browser case all match the original and historical executed source. Current ArrayField is identical to accepted main; its differences from the earlier combined source are outside RecordKey. Main's union-picker additions also lie outside the registry.

Historical execution belongs to **1c27ced8505e1389786ebb92f180aa31aacf49a8** / **8f733c183931d7e9efee97520c94471926abefda**. Its staged packet is **d115e8a338a4ea3def919c35267bf274692384e9**, whose 13 declared payload hashes were independently verified. Its manifest SHA-256 is `0a2402c210cacbd2da17cbe4aa832096489621167a2038af9e566cc445d82b32`. Its historical count of 27 component assertions included 14 general `forms/fields.test.tsx` checks. That whole test file remains identical, but those 14 are not newly executed or counted here; the selected current suites directly establish the original #666 state and registry lifecycle.

The historical EditorPage also included #621 effort-notice handling. This isolated #666 candidate does not include that later combined feature; this packet makes no claim about a newly integrated #621+#666 shell. The historical projection at **8e710f98ce2b4a4a8e792c7f218ce5f39c3295d5**, the staged packet and the latest frozen forecast are distinct records. Their original bytes and attribution remain preserved; none is relabeled as current execution.

The historical first probe incorrectly expected the supported record key `constructor` to be refused. That was an invalid oracle, not a product failure or flaky pass. Its full original remains unchanged locally and in the staged Git object; the public [bounded original excerpt](historical-constructor-oracle.excerpt.txt) preserves that mistaken expectation, with full/excerpt hashes and source attribution in `source-and-build.json`. Fresh refusal checks use `__proto__`. The new independent probe is separately authored for current fixtures and is not a blind replay of the old multi-issue script.

## Execution and limits

Windows, Node **22.23.4**, pnpm **12.8.1**, Playwright **1.63.0**, installed Edge channel `msedge`. The isolated checkout has its own offline/frozen, ignored-script, copy-import dependency installation and local virtual store; global virtual store is disabled. Dependency inspection found 33,585 regular files without hardlinks and 2,942 links confined to this checkout. No dependency configuration was rewritten. The checkout remained sparse; no broad QA archive expansion occurred.

Build command: `pnpm --filter @graphgoblin/web... --workspace-concurrency=1 run build`. Two component files and exactly two browser cases ran with one worker, zero retries and stop-on-first-failure. The maintained browser copy adds only service-worker blocking, media stubs and a loopback-port receipt; its original assertions and selected test body are unchanged. Test-copy proof and byte-preserved sources are included below. Original jsdom CSS parse and terminal color warnings remain in private logs; both suites completed successfully.

The same 56 built assets and tracked source remained unchanged after execution. The maintained teardown completed; no matching checkout/E2E server Node process and no listeners on the two captured app ports remained. The separate control listener port was not logged individually. Clean browser contexts, blocked service workers, stubbed media and disposable real-API/fake-provider loopback fixtures used no owner data, real inference provider, native device, WSL or Docker.

This is touched-systems behavior QA for original #666. It does not certify every array/variant behavior, later merged source, hosted CI, exact-head review/final audit, signed release merge, owner acceptance, deployment or native/PWA qualification. Other accepted main behavior is source-bound here; broader current gates remain separate. No technical debt or additional ticket scope is admitted. Any later source composition needs precise applicability binding and additional checks only where its relevant delta warrants them.

## Evidence

- [Fresh case results, typed observations and request counts](fresh-results.json).
- [Exact source regions, built assets and historical payload hashes](source-and-build.json).
- [Execution receipts](execution-receipts.json) and [dependency isolation](dependency-isolation.json).
- [Maintained copy proof](test-copy-proof.json), [original maintained spec](tests/rename-references.original.spec.ts.txt), [executed maintained copy](tests/rename-held.qa.spec.ts.txt) and [independent probe](tests/held-independent.spec.ts.txt).
- [Two refusals](screenshots/two-refused.png), [first corrected while second remains held](screenshots/first-corrected-second-held.png), [resolved state after duplicate discard](screenshots/resolved-and-duplicate-discarded.png).
- [Private original hashes](private-originals-hashes.json); raw logs, browser JSON and full historical scripts with local paths remain excluded from publication.

Reader Markdown is formatted before sealing. Opaque evidence carries `-text -whitespace` attributes, preserving recorded bytes through staging.
