# Routing toolbar browser gate correction — #741

The source candidate is `94d18910804942932b5f1e97151818e3795b5226`, based on
`1e5d71515c6c1b5456276fcba897bd0df3defec3`. Only the routing-toolbar browser
specification changes product-adjacent code. Public geometry establishes the
initial placement; trusted panning establishes explicit Above and Below cases.
The separate F2 fixture retains the owner-accepted Clamp overlap from
[#604](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/604#issuecomment-7233964909).
Ordinary cases still require uncovered handles, and containment, target size,
63-point Remove hits, wrapping, semantic order and undo checks remain.

## Evidence

- [Author report](author-report.md.txt), [raw observations](author-evidence.json),
  [browser output](author-browser.log) and [static receipt](author-static-receipt.json).
  Eight focused Edge cases passed once, with one worker and zero retries.
- [Previous diagnosis](previous-diagnosis.md.txt) preserves the hosted F2 failure
  and the distinct unchanged-base/head local opening failure. Neither is erased
  by the later passing candidate. The initial transform difference was not isolated.
- [Full author artifact manifest](author-full-artifact-manifest.json) identifies
  the original local 104 MB packet, including traces and screenshots. Those binary
  originals remain in the delivery workspace; this repository packet retains the
  reports, raw geometry, results, driver and exact hashes. Linux CI produces its
  own downloadable browser evidence if a case fails.

[Independent QA](independent/qa-report.md.txt) passed all eight focused cases
on the first attempt and completed 13 separate public DOM observations, including
explicit Above/Below/F2 behavior and artificial overlay/off-pane negative controls.
The observer's first ESM-loader startup failure and one authorized scratch-only
recovery remain separate retained outcomes. All owned processes stopped and the
candidate checkout stayed clean. Only four screenshots were visually inspected.

Same-platform opening camera variance was observed: the author's Windows run
opened Below, while the earlier local controls and QA observer opened Above.
Causal attribution remains unproven. No product defect or initial-Fit race has
been established. [#746](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/746)
tracks bounded diagnosis outside the initial finite priority-0 pool.

The independent subdirectory retains all original text, JSON, scripts and images.
Its two original trace ZIPs remain sealed under `work/qa741` in the delivery
workspace and are listed in the original and publication manifests; they are
explicitly omitted from this repository packet, not claimed to be present here.

## Review and publication

[Actual Claude Opus 5.5 at xhigh](review-1/review.md.txt) returned **READY FOR FINAL
AUDIT** at `4b637675c364d93696b3704dc07fce90e51a3814`, formal scan **1 of 3**.
The original five raw files and their manifest are retained byte-for-byte in
`review-1`; the review was tool-free and is not merge authorization.
[Coordinator dispositions](review-1/dispositions.json) defer F1 to #746 and retain
F2 as an optional diagnostic with no change. Product and specification bytes are
unchanged by this review publication.

The [prepublication check receipt](prepublication-check.log) preserves the earlier
successful check of 100 selected packet paths, before review publication. The
original source, author and independent QA counts above remain historical results;
at that evidence publication the formal scan count was 0 of 3. The current count
is 1 of 3, and a new publication head does not reset the cap.

Current CI, opposite-family review, final exact-head sign-off and engineering
delivery are recorded on the PR and issue. This packet grants no owner acceptance
or deployment and changes no production placement rule or deferred mobile scope.
