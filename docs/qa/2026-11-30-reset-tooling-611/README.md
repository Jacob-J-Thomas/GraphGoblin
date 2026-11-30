# Reset verifier preparation for #611

## Status and boundary

This packet contains a bounded, issue-specific source implementation. Native execution is **NOT RUN**. It does not claim that the verifier passes, that the sidecar failure was fixed, or that a product reset change is needed. This source task used no formal review scans and ran no Node, pnpm, build, test, native process, provider, browser, or owner-environment operation. A later native run requires a fresh external #611 contract and root admission bound to the exact post-commit candidate, built artifacts, worktree, evidence directory, and one invocation. The committed examples are deliberately non-authorizing and must never be passed to the verifier.

The v2 verifier is import-safe and limited to #611. It keeps the existing three disposable cases and six built public CLI calls with the original strict reset verdicts. The fixture seeder receives a physical `seeder-temp`; each reset process receives a separate physical `reset-temp`. Every reset-temp entry is inventoried in full after each call, including unknown names and nested contents. Nothing is deleted, ignored by name, retried, or filtered to obtain a pass. The actual seeder cache is inventoried and retained. If it is not observable, the evidence records that limit and the verdict fails.

The external grant is checked before fixture creation or child spawn. It must bind issue 611, the signed target, exact candidate HEAD and branch, contract and verifier hashes, every protected source and built artifact hash, this isolated worktree, an allowed evidence root, a fresh unused evidence destination, and a single invocation. Old #538/FUP083 inputs do not satisfy the v2 schema. The script requires Node v22.23.4 on Windows and retains the 60-second child bounds. The root orchestrator must independently select and verify a disposable NTFS location. The later root-owned suspended Job wrapper remains a separate process-containment gate.

The verifier's import-safe inspection and verdict routines have a sibling test for an empty temp, real unknown/private-copy-shaped residue, a changed sacrificial witness file, obsolete #538 authority, and child-environment handling. The test is source only here; root owns execution after reading the patch.

## Historical evidence and bounded diagnosis

The #538 verifier assigned the same scratch directory to the tsx seeder and reset children, then required that directory to be empty. The retained #538 result reports all six reset calls successful and every reset criterion met, with `tsx-98jak` as the only residue. The cache had been written before the first store existed, so this supports a verifier false negative caused by mixed scratch ownership; it is not a fresh pass or evidence for changing product reset behavior.

| Historical record | SHA-256 | Use |
| --- | --- | --- |
| [Archived verifier copies](../2026-11-26-reset-sidecars-538/raw/author/verify-native-candidate.mjs) | `cd49e1af1684c2d0bebb1ea3bfb1d458d1a26b289dbc13790c3d117af6d33989` | Identifies the unchanged #538 verifier inputs |
| [Original native result](../2026-11-26-reset-sidecars-538/raw/author/NATIVE-CANDIDATE-RESULT.json) | `1f7fa1fd38c032412118098394963c0b79cd44cf1a9042f9cdda9092df49e2a1` | Records `verified:false`, source untouched, six successful calls, and tsx cache residue |
| [Sidecar failure log](../2026-11-26-reset-sidecars-538/raw/review-qa/focused-reset-tests.log.txt) | `881138bb3e879de4c3ceff6c3d2078af28dfb9de67d77ca39e58a4ec36221a20` | Records one confirmed reset exit 1 |
| [Sidecar failure context](../2026-11-26-reset-sidecars-538/raw/review-qa/focused-reset-tests.FAILURE-CONTEXT.txt) | `64dba6af59db91418afe94f2837caa19af01e2f1db15258038fee7a62f3db368` | Records that stderr and the removed fixture were not retained |
| [Labelled diagnostic rerun](../2026-11-26-reset-sidecars-538/raw/review-qa/focused-reset-tests.diagnostic-rerun-01.log.txt) | `7012fb0ce43ccadd75321eee3c2e8310878cd207abb212311775806ffe3160c2` | One later pass; does not establish a cause or fix |
| [D1 isolated loop](../2026-11-26-reset-sidecars-538/raw/review-qa/DIAG-D1-loop-alone.json) | `2f8773bc56663d60c27bc6cfb43766376e415e8b2dd35d4a0eab4fe644494cce` | 80 historical source calls without recurrence |
| [D2 with reader churn](../2026-11-26-reset-sidecars-538/raw/review-qa/DIAG-D2-loop-with-reader-churn.json) | `5d80d9206d7748069cd986b54af44aeb95aef1ac1a78a9444ab98d5971a9fde1` | 240 historical calls alongside reader activity without recurrence |

The single sidecar failure's cause remains **UNKNOWN**. The original assertion checked the exit code before stderr, and `afterEach` removed its fixture. Concurrent API coverage was recorded as context, not proof of causation. Later reruns and diagnostic loops passed but did not recover the missing error or establish a fix. The existing assertion now retains `{ code, err }`. There is no basis here for a production change, timeout increase, retry, threshold reduction, or claim that host load caused the failure. This was not the #489 rename-EPERM signature.

Historical files under `docs/qa/2026-11-26-reset-sidecars-538/` remain unchanged. No copied native results, full packet manifest, or formatted evidence publication is included before the later exact-candidate review, QA, and publication steps.

## Later evidence needed

The root orchestrator must issue the external contract and admission only after it has the committed candidate hash, exact verifier hash, protected source hashes, and built artifact hashes. It owns the suspended Job wrapper and the one native run. That run must retain the cache, show the two physical temp roots, record each of the six positive child outcomes and full reset-temp inventory, and include the separate mismatch refusal with its unchanged fixture. The product sidecar cause stays unknown unless a specific diagnostic is recovered under separate authorized scope. Review, independent QA, CI, and any owner acceptance remain separate gates.
