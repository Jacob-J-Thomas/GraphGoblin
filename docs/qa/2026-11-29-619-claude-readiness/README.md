# Claude readiness independent acceptance — #619

Independent QA agent `qa_619` (GPT-6.1 Sol, xhigh) verified implementation
`4ebbc46fd859e8bb8cc892999d626c4a36280a50` in a separate checkout on Node 22.23.4.
The [immutable report](independent/qa-report.md.txt) records 27 passing synthetic
public-interface and HTTP API scenarios, plus one successful real installed
Claude Code 2.1.326 step through a disposable published loop.

The native step returned `OK` and persisted three built-in plugin identities,
including `cc-plugin-privacy`, and 17 skill identities. It used the existing
subscription with extra usage disabled, requested Haiku 5.5 / low / read-only /
fresh, and made no retry or fallback. Effective effort remains unknown. The app
and container were closed; no owner app, store or installed configuration changed.

## Inspectable evidence

- [Synthetic driver](independent/synthetic-qa.mjs) and
  [observations](independent/synthetic-evidence.json): unknown marked names,
  unmarked or inconsistent provenance, initialization and zero-query failures,
  both supported policies, readiness, persisted evidence and error punctuation.
- [Native driver](independent/live-api-smoke.mjs),
  [HTTP evidence](independent/live-api-evidence.json),
  [launch conditions](independent/live-launch.json) and
  [usage guard](independent/usage-before-smoke.json): one real provider step.
- [Compiled/source binding](independent/compiled-binding.json) and
  [independent manifest](independent/manifest.json): exact byte identities. The
  drivers preserve the original candidate checkout and command recipe.
- [First build failure](independent/build.log) and
  [successful forced build](independent/build-force.log): missing incremental
  API-client output was regenerated without changing source. The failure remains
  part of the evidence.
- [Author handoff](author/619-implementation-handoff.json),
  [engine coverage](author/619-engine-coverage.log),
  [Windows infrastructure failure](author/619-infrastructure-coverage.log),
  [base voice control](author/619-baseline-voice-coverage.log) and
  [other base controls](author/619-baseline-other-infrastructure.log).
- [Repository static gate receipts](gates/static-results.json), with adjacent
  command logs: typecheck, lint, format, layers, migrations, tokens, dependencies,
  templates, licenses, generated docs, diagrams, contrast and packet checks passed.
- [Initial CI coverage summary](ci/619-ci-coverage-summary.json) and
  [original artifact](ci/619-ci-coverage.zip): all 13 package line/branch gates
  passed; the archive digest matches GitHub artifact `15339391111`.
- [Initial CI browser failure](ci/619-ci-browser-141561759593.log): one unchanged
  narrow dark routing-toolbar geometry case failed, with 540 passing cases.
  Preserve this failure alongside any later control or current-head CI result.

The author's focused 341 Claude, 28 API and 24 engine test results were reported
in the implementation session; separate raw logs were not retained for those
focused commands. The independent behavior evidence and coverage logs above are
retained directly.

Full engine coverage passed 2,018 tests at 97.04% lines and 91.65% branches. Local
Windows infrastructure coverage failed 52 tests: 50 reproduced on the unchanged
base, while two SQLite cleanup `EBUSY` observations did not reproduce in the
focused base control. These local failures remain recorded. Initial Linux CI
established the full infrastructure gate at 97.88% lines and 93.46% branches;
API coverage was 95.63% lines and 91.50% branches. The initial CI run was still
red because of the browser failure above. No exclusions or thresholds changed.

This packet is behavior and gate evidence. Opposite-family review, the final
signed audit, current CI, engineering merge, owner acceptance and deployment are
separate delivery records. See the [delivery ledger](../../delivery/2026-11-29-619-claude-readiness.md).

## Opposite-family review and documentation correction

[Actual Claude Opus 5.5 review](review-1/review.md.txt) returned **READY FOR FINAL
AUDIT** at `ba95de8468dc5f7bc1435b9e06342920556c989c`, after every job in CI run
46334223835 passed. This was formal scan 1 of 3. The original report, request,
result and stream are retained byte-for-byte with their hashes.

[Coordinator dispositions](review-1/coordinator-dispositions.json) record F1's
doc-only correction at `753e154ab8367cc0d5b47c96bb9c63510dcf7465`, the bounded native
state/process measurement follow-up #743, the existing #33/#205/#265 real-provider
acceptance obligations under #661, and the non-blocking readiness-action follow-up
#744. No deliberate product configuration or deployment change was made; the
current evidence does not establish absence of all CLI-managed cache, authentication
or per-project metadata effects. That uncertainty is retained explicitly.

Production source remains identical to the independently tested implementation.
Updated exact-head CI and a fresh Astra MAX final audit are still required; this
review is not merge authorization or owner acceptance.
