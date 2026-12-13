# #614 first Linux CI result and coverage correction

**Both real Linux descendant-retention controls passed. The first required Coverage
gate failed.** The failed run was preserved without a rerun, threshold change, or
exclusion. This supplement is behavior evidence and test binding, not a formal review.

## First hosted result

[CI run 47557577294, attempt 1](https://github.com/Jacob-J-Thomas/GraphGoblin/actions/runs/47557577294)
tested PR head `cae7be837c0209bb5106e3d8342520c49482b2a9`, based on
`99385462bb313882f4eda5d326e3c907705bc2a7`. The observed merge checkout
`d3f98d0e5645d07e7538c989d0f3bff814e979a8` had the same tree as that head:
`db7751997d2143060d98207a8825e2406701b570`.

The Ubuntu 26.04.1 job used Node 22.23.5 and executed the adapter task without a cache
hit. `probe-directory.test.ts` passed all 23 cases with no skips, including its green
two-case `real closed-output descendant retention (#614)` group. Immutable source
unconditionally defines exactly `ready` and `auth`; both assert a **managed** archive
off Windows. The default reporter printed `ready` separately and omitted the faster
`auth` case's individual line. [The binding record](binding.json) records that evidence
limit and the exact source/configuration objects.

The adapter suite passed 743 tests and skipped 33: 28 Windows-only recovery cases,
four opt-in live cases, and the installed-SDK readiness case. Neither Linux descendant
control was skipped.

| Package metric | Covered / total | Percentage | Required |
| -------------- | --------------: | ---------: | -------: |
| Statements     |     900 / 1,008 |     89.28% |      90% |
| Branches       |       668 / 798 |     83.70% |      90% |
| Functions      |       197 / 216 |     91.20% |      90% |
| Lines          |       821 / 897 |     91.52% |      90% |

Statements and branches failed the existing package gate. The largest relevant gaps
were in `probe-directory.ts`, `windows-probe-cleanup.ts`, and `cli.ts`.
[Per-file counters](per-file-coverage.json) preserve the actual numbers. The uploaded
artifact contains six summary JSON files and **no line or branch maps**; uncovered
line ranges are unavailable and have not been inferred.

## Test-only correction

Commit `f4c043d383b174964ddb4037211e3cc9c909c2d3`, tree
`2dcce5d4bfa6d148ebbc6b0c22e386dd88f1c066`, changes exactly two test files. It enables
25 existing modeled ownership cases on every host and adds 15 cleanup-protocol
controls. The three actual native Windows controls are byte-identical. Production,
packaged resources, dependencies, workflow, thresholds, and exclusions are unchanged.
[The immutable applicability note](test-correction-applicability.md.txt) and
[source binding](test-correction-binding.json) record the scope and limits.

The final [author-focused check](author-focused-results.json) passed **40 cases** and
deliberately skipped **three native Windows cases**. Those modeled results are not
fresh native proof or Linux coverage. Earlier lint failed on a type-import convention;
the correction and passing final checks are recorded without erasing that failure.
The author confirmed no edits after the final check batch, but its runner did not
capture source hashes at execution time; the note distinguishes that chronology from
a cryptographic runtime source seal.

Next Ubuntu Coverage must execute all 25 ownership cases, all 15 protocol cases, and
the unchanged real Linux ready/auth pair. The three native Windows controls remain
skipped on Linux. The **actual corrected coverage percentages must pass the existing
90% gates**; this supplement makes no forecast pass claim and triggers no new run.

## Evidence and private originals

[The immutable binding report](binding-report.md.txt) preserves the first result and
its limits byte-for-byte. Its scratch filenames identify the original private evidence
store, not additional files in this supplement.

- [Coverage job log](https://github.com/Jacob-J-Thomas/GraphGoblin/actions/runs/47557577294/job/145791225634):
  retained decoded log SHA-256
  `3302fffda0cf428ac981b84a8ac4a37238a13fef124e181201741f6ece88232d`.
- [Coverage artifact metadata](https://api.github.com/repos/Jacob-J-Thomas/GraphGoblin/actions/artifacts/15948875949):
  the retained 8,274-byte ZIP matches GitHub's digest,
  `c8b55d7ae962eae02e328f0071338afd06c27975a20a7acef7ffb7ba31f3e218`.

The raw log and ZIP stay in private scratch. No credentials or local account paths
are included here. [The manifest](MANIFEST.json) seals included files and records the
external evidence hashes.

## Remaining limits

The original `BLOCKED_POSIX_RETENTION` verdict and its later correction remain
preserved. This run supplies Linux safety evidence for its exact source; it does not
complete automatic POSIX reclamation. Started POSIX and other unproved lifetimes may
accumulate without a total storage bound, and complete same-user record/tree forgery
remains unauthenticated. Full current CI, routed review, final audit, signed delivery,
owner acceptance, and deployment remain separate obligations. #614 stays open.
