# #614 corrected Linux evidence and new-main applicability

**Corrected Linux discovery and coverage passed on `006da25d9e4e1afd9bc60caa090e2279b47974a3`.** The
new-main candidate `2639224c4000a4f713ca5ff234549f7aa8535724` has identical #614 source, tests,
configuration and packaged resource bytes. **Hosted CI for that candidate remains
pending.** This packet records behavior evidence and source binding, not a formal
review; formal scans consumed by this lane remain **0/3**.

## Corrected Linux execution

[Run 47559896427, attempt 1](https://github.com/Jacob-J-Thomas/GraphGoblin/actions/runs/47559896427)
checked out merge `6ad41aa0ca8ea182cb4c987b39a158b30c2a78fd` against base
`99385462bb313882f4eda5d326e3c907705bc2a7`. Its tree `c75f51d460d43758c61eb2cd6190b980ab236905`
equals the corrected head tree. The Ubuntu 26.04.1 job used Node 22.23.5 and a cache
miss, executing the unfiltered adapter suite through existing Ubuntu Coverage.

- All **25 modeled ownership** cases and **15 cleanup-protocol** cases passed.
- The unchanged real Linux **ready/auth pair** ran within all **23 passing,
  unskipped** `probe-directory.test.ts` cases. Both cases assert managed archival.
  The reporter omitted their individual fast-case lines; the unfiltered green file
  and unconditional two-case source definition bind their execution. These are real
  Linux child/filesystem controls, not aggregate Windows results.
- The adapter total was **783 passed / 8 skipped**. The skips are three actual
  Windows-only controls, four disabled opt-in live cases, and one installed-SDK CLI
  readiness case. The CLI's exact missing-binary/login reason was not printed.

| Package metric | Covered / total | Percentage | Required |
| -------------- | --------------: | ---------: | -------: |
| Statements     |     977 / 1,008 |     96.92% |      90% |
| Branches       |       752 / 798 |     94.23% |      90% |
| Functions      |       212 / 216 |     98.14% |      90% |
| Lines          |       883 / 897 |     98.43% |      90% |

All four metrics pass. All 13 uploaded package summaries meet all four thresholds.
The adapter denominators equal the first failed run; no threshold or exclusion was
weakened. [Portable coverage counters](corrected-linux-coverage.json) preserve the
per-file values. No line or branch maps were uploaded, so uncovered line ranges are
unavailable. The original [binding](corrected-linux-binding.json) and
[report](corrected-linux-report.md.txt) retain their exact historical bytes,
including the Browser-pending snapshot; a later one-time observation still found
Browser in progress. No full-workflow success is asserted.

## New-main binding

The admitted candidate is `2639224c4000a4f713ca5ff234549f7aa8535724`, tree
`0a9c2bcec3752fb957bb76933628f29d0ccc3008`, with these ordered parents:

1. Corrected Linux head `006da25d9e4e1afd9bc60caa090e2279b47974a3`.
2. Main `0d7a7dd90aedf2106afacbd0f047a06d5a1d9ccc`.

[The applicability record](new-main-applicability.json) verifies the exact mechanical
union of both parents from common ancestor `99385462bb313882f4eda5d326e3c907705bc2a7`, with no
overlapping changed paths. Every package, tooling and workflow subtree matches the
corrected Linux head. The incoming changes affect web inspector delivery and its
documentation/evidence; #614 production, tests, config, dependencies and resources
are unchanged. The record pins their Git objects and SHA-256 hashes.

The [native Windows packet](../2026-12-05-probe-release-resume/README.md) remains
attributed to `15e96aeed3889c40b65a5b597e00c33cdefd312d`: 114 source passes with one explicit
installed-CLI skip, a narrow offline build, and ten independent built-output passes.
Production bytes and the three native test bodies remain identical; only the two
documented test-only coverage corrections differ from that native head. The 32-byte
resource and its copy configuration are unchanged. This supports bounded historical
applicability, **not a fresh build or execution on the new merge**. Current-target
hosted CI must still pass after publication.

## Preserved negatives and limits

The [first CI failure](../2026-12-05-probe-release-coverage/README.md) remains at run
47557577294, attempt 1: statements 89.28%, branches 83.70%. Its original manifest
still matches. The corrected run is a new test-only candidate, not a rerun of that
failed head. The original `BLOCKED_POSIX_RETENTION` finding and subsequent safety
correction remain visible in the historical packets.

Modeled Windows ownership and helper-protocol cases on Linux do not establish native
Windows kernel behavior. The real Linux descendant retains an absolute reference
after moving its cwd; it does not hold the probe as its OS cwd. Started POSIX and
other unproved lifetimes can still accumulate without a total storage bound. Complete
same-user record/tree forgery remains an unauthenticated trust limit. **#614 remains
open for these material gaps.** No owner acceptance or deployment is claimed.

## Evidence preservation

[The manifest](MANIFEST.json) seals this formatted reader and every included file.
Raw logs and the artifact ZIP remain private, referenced only by public job/artifact
URLs and SHA-256 hashes. No account paths, credentials or private command recipes are
included. This applicability work ran no product tests, build, workflow retry or
formal review and made no production changes, commit or push. The authorized local
QA packet gate is recorded separately by the delivery orchestrator.
