# #609 exact-tree applicability supplement

The existing rehearsal observations apply to **identical source content** at candidate **ac0c87ac06fa121a431bab2af65b756623c9aab1**, tree **0169d61adff7fd61251a00a989e5bf27ce1b917e**, checked December 5, 2026. This is independent evidence binding, not formal review or a declaration of complete qualification. The result remains **165 component passes across seven files; 11 browser passes and one failed/unresolved browser case; zero retries**.

## Identity and evidence preservation

The candidate's parents are original #609 **8736a5bef830114d4b8ac914e42c7f76f7e20fa7**, then signed main **0d7a7dd90aedf2106afacbd0f047a06d5a1d9ccc**. The actually executed rehearsal is **bdde9119257c181d3f5ff5a91a14e0f20af5d582**, with parents corrected #620 **52f1ddb1e14d17cf97f1a20f12793df3dc096e41**, then original #609. The rehearsal is **not** an ancestor of the new candidate (`merge-base --is-ancestor` returned 1).

Both commits independently resolve to tree **0169d61adff7fd61251a00a989e5bf27ce1b917e**, and their raw whole-tree diff is empty. Every tracked production, test, configuration, documentation and fixture blob is therefore identical. The checkout was clean at admission. The publication adds evidence files only; those additions will produce a later commit/tree without changing this bound source.

All 30 payloads in the original packet match their recorded manifest hashes; its manifest is copied byte-for-byte too. Original manifest SHA-256: `356a9db5683fb9c5217b839f048eaaf432d3ef5aeb925423ed4827691b015c59`. Original reader SHA-256: `99ff991de6df76ac741e2db75cf10464a790cda2fc198080170680ea54e3b3f0`. Immutable report SHA-256: `1562cae70076bd7e7b36471e73a7d16abacf98524210fb77729ae1c0b0c141a0`. Original admission and disposition bytes are separately hashed in `facts.json` and remain unchanged.

## What carries forward

| Existing execution                                           | Preserved result                                                                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Seven focused component suites                               | 165 passed.                                                                                                                                 |
| First independent run                                        | First case failed; the remaining seven did not run in that execution.                                                                       |
| Separately authorized first execution of the remaining seven | Seven passed, including all six #620 visible-focus cases and own-401 copy/focus. The failed case was excluded, unchanged and never retried. |
| Four maintained credential cases                             | Four passed on their first execution, preserving unsent, pending, old-refusal and deliberate fresh-send boundaries.                         |

The aggregate is exactly **11 browser passes and one unresolved failure**, as recorded in the original evidence; the initial run is not an 8/8 pass. The six #620 cases establish the shared rendered focus/ring behavior, unrelated input retention and normal Replay Escape/Cancel return. The own-401 and four maintained cases provide the bounded original #609 compatibility observations. Earlier historical forecasts and reports retain their original attribution and do not add current passes.

The failed case reached four successful observations after a controlled prior replay send: the key-change notice acknowledged that send; outage moved focus to durable visible guidance; keyboard dismissal retained it; recovery retained the same focused element. Its final separate control opened a new unsent review after recovery and changed the key. The run section was temporarily withheld and remounted with empty default feedback instead of the expected “Nothing was sent” guidance. The whole case remains failed/unresolved. One replay POST received 409, and later-generation reads succeeded; malformed fixture data and a rejected dummy key do not explain it.

**No repair is admitted from that observation.** The original read-only admission correction remains intact: the relevant retained-outage/presentation block existed byte-identically in earlier signed main, original #609, corrected #620 and rehearsal. No introduced or worsened behavior is established. #609 F1 prohibits falsely claiming nothing was sent after a prior send; the final new review had sent nothing, so absence of its message is not directly that false claim. The known-401 F2 correction passed separately. Preservation language does not alone authorize extending message lifetime across that pre-existing unmount. This disposition does not turn the failure into a pass, prove it harmless, or authorize a broader fix.

The final focus assertion was not reached. No retained post-change active-element measurement exists for that final control, and the selected trace frames do not prove a new #620 focus defect. The proposed four-case old-main/rehearsal attribution comparison was not executed. No browser failure was repaired, weakened or retried in this applicability task.

## Environment and execution limits

The same 64 configuration/manifest blobs match across the two commits. Current module metadata and lockfile hashes equal the recorded isolated installation. That installation used Node 22.23.4, pnpm 12.8.1, offline/frozen resolution, ignored lifecycle scripts, copy import, an own virtual store and no global virtual store. The earlier full dependency inspection counted 33,585 regular files without hardlinks and 2,942 links confined to the checkout. This supplement compares existing metadata/lockfile; it does not claim a new install or repeat that full file inspection.

All 56 recorded web/Goblin asset hashes also match their existing files. Whole-tree identity includes all build inputs, so the actual earlier build/browser evidence is applicable to this identical content. **No new build or browser execution is claimed at the new commit.** Commit identity, hosted CI, formal review, final audit, signed release merge, owner acceptance and deployment remain separate from this content binding. Concurrent local gates run by the delivery agent are reported separately and are not added to these historical counts.

The original tests used disposable real-API/fake-harness loopback fixtures, clean Edge contexts, blocked service workers and media stubs. The original teardown and its port-logging limits remain as stated in the rehearsal reader. No provider inference, owner data, live devices, native/PWA qualification, WSL, Docker or deployment occurred in this task. Original preflight and console-wrapper tooling failures remain preserved in the rehearsal evidence and are separate from the unresolved browser case.

No new product tests or formal review scans were performed for this supplement; the 0/3 budget is unchanged. The packet still requires the applicable `check:qa` gate after copying into the checkout; that gate is intentionally deferred until the delivery agent's current pnpm gates finish. Reviewers should evaluate the exact failure and its original-ticket scope from the retained evidence rather than infer blanket qualification.

## Files

- [Source/tree, configuration, dependency, build and original-packet hashes](facts.json).
- [Empty original raw tree diff](tree-diff.original.txt).
- [Original admission correction](../rehearsal/ADMISSION-v2.md.txt).
- [Original first failure observations](../rehearsal/first-failure-observations.json).

New opaque artifacts use LF and explicit `-text -whitespace` attributes. Copied originals retain their exact bytes, with enclosing attributes that prevent Git normalization or CRLF whitespace reinterpretation. Reader Markdown is formatted before sealing; immutable originals are not reformatted.
