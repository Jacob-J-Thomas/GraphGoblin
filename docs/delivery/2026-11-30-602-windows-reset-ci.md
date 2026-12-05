# #602 — Windows reset CI coverage

## Scope and admission

Issue #602 is an admitted `aidlc-ready` chore in parent #647 / intent #637, batch A, delivery
priority 0. The refreshed admission snapshot targets signed main `55a5eea201fa51b26af2a17bdb136fbb7546000e`;
it showed no native blocker, assignee or competing PR. The owner's decision is to add Windows-
specific reset cases to the Windows CI job and keep their added time to a few minutes at most
([owner comment](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/602#issuecomment-7235014156)).

The bounded implementation adds the existing `apps/api/src/reset/reset-sidecars.test.ts` to the
Windows job after a successful build. It runs the complete file serially with verbose and JSON
reporters and a three-minute step timeout. The inline workflow check requires exactly one passing
result for each frozen W1-W9 case, so an empty result, wrong file or skipped mandatory case fails.
Vitest output and evidence go to separate runner-owned directories; only `results.json`, `test.log`
and `receipt.json` are uploaded as a dedicated artifact after an attempted run. The receipt binds
the command and exit, UTC/monotonic timing, event and checked-out revision/tree, reset test and
workflow blobs/hashes, runtime, runner image, private temp root and required-case summary. No reset
behavior, Linux reset acceptance, coverage threshold, job gate or existing job timeout is changed.

## Source snapshot

- Worktree: `<isolated-checkout>`
- Branch: `codex/602-windows-reset-ci`
- Original admitted base: `55a5eea201fa51b26af2a17bdb136fbb7546000e`
- Follow-up source base: `5a8f3878e0a2fb4cf09d23b88ad71d20c02fd975`; target: `4bc0e7aa8f042d3e2642653ab47328414e76f076`
- Implementer route: GPT-6 Luna; opposite-family reviewer route: Claude Opus 5.5; QA route:
  touched systems. Root retains review, independent QA, formal scan budget, hosted CI and merge.

## 2026-11-30 temp-boundary correction

The independent QA positive workflow phase exited 1 before tests because the requested private
test-temp directory already existed when the PowerShell step began. The timestamp establishes that
the directory predated scalar start; its creator and mechanism are unproven. No reset cases ran,
and the existing refusal receipt records preflight-not-run with zero tests. This is a workflow temp
boundary failure, not evidence of a reset or platform defect. Preserve that failed attempt and its
receipt as-is.

The workflow now starts PowerShell with `TEMP`, `TMP` and `TMPDIR` on runner-owned `RUNNER_TEMP`,
passes the requested fresh test directory in `GG_RESET_TEST_TEMP`, validates its confinement and
absence, creates it, and only then sets all three process-local variables before the first Node or
pnpm command. A failed temp preflight skips both runtime probes and Vitest while retaining the
preflight-not-run, zero-case report, refusal log and receipt. The selected test path remains bound
in the receipt. This correction preserves the nine cases, exact invocation, exit propagation,
separate exact-file artifact and existing step/job time limits. It changes no reset implementation.

## Verified delivery

[PR #768](https://github.com/Jacob-J-Thomas/GraphGoblin/pull/768) merged on December 3
as signed commit `a1076392d8ee`. All seven [CI jobs](https://github.com/Jacob-J-Thomas/GraphGoblin/actions/runs/47163108568)
passed. Both uploaded artifacts were independently verified. The full reset file passed 63
tests with three existing skips. Each of the nine mandatory cases passed once. The test
and upload steps took eight seconds on that runner.

## Earlier validation and bounded plan

The preceding author execution passed 63 tests with three existing skips, including all nine
required W1-W9 Windows cases, in 10.234 seconds. The build and scoped format check also passed.
This is author evidence only, not independent QA or hosted CI. The author wrapper inherited
`%LOCALAPPDATA%\Temp` instead of a private test temp root. Because reset invokes
stale-copy housekeeping against `os.tmpdir()`, no before/after inventory proves that no eligible
marked stale-copy directory was touched. No owner store was reset or deployment performed. The
deviation is retained in the coordinator workspace record
`work/author-runner-temp-boundary-20261130.md` (outside this checkout); the passing suite is not
rerun to overwrite it.

This source-only correction did not install dependencies, build, run tests, start native helpers,
or use a Windows runner. The unchanged three-minute cap bounds the new test and result-generation
step but is not a measured duration. Actual hosted validation must include the separate artifact
upload time and confirm total introduced work stays within 180 seconds before claiming the owner's
time bound.

The hosted workflow supplies its normal explicit frozen install and the supplied Node 22 runtime.
The reset step carries `PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false` and the separate runner-owned
temp environment. Its exact Vitest invocation is:

```powershell
pnpm.cmd --filter @graphgoblin/api exec vitest run src/reset/reset-sidecars.test.ts --maxWorkers=1 --reporter=verbose --reporter=json --outputFile.json=<runner-owned-evidence>\results.json
```

The JSON report and receipt must show all nine W1-W9 required cases passed exactly once; W3's
capability skip is incomplete and cannot count as a pass. The hosted run must capture the separate
artifact upload time and keep total introduced work within 180 seconds. This correction turn did
not rerun the author suite; root owns independent QA and current-head CI.
