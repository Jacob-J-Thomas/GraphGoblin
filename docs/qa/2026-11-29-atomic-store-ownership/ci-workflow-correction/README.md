# Owner-publication CI schedule correction

Hosted CI run `46355001491`, Coverage job `141637055106`, failed the exact Windows workflow schedule assertion after #618 added an anonymous owner-publication step. The observed extra `#7` step was an introduced workflow/test mismatch, not a flake. The original failure log is retained unchanged as `raw/hosted-coverage-failure.log` with SHA-256 `c1360b0a0df1599622fea306eb6950dd66ef9eb3bf1d4d10d145fd7f9ab094d2`. The earlier native owner-publication and Repository checks passed, but the full CI gate failed.

The correction gives both Windows and Ubuntu owner-publication steps the stable ID `owner_publication`. Their command and implicit `success()` scheduling stay unchanged. The existing workflow simulation now includes the step in every exact schedule and command assertion. It covers prior setup/build/check failures, owner-check failure and cancellation, and preservation of launcher evidence preparation, native execution, finalization, upload and the API-entry step. Ubuntu assertions separately require the exact command and position, skip it after build failure, and retain failure/cancellation while skipping later ordinary checks. No existing oracle is removed or weakened.

| Check                                                   | Result                                                 |
| ------------------------------------------------------- | ------------------------------------------------------ |
| Focused reproduction before correction                  | 43 passed, 1 failed; same extra `#7` schedule mismatch |
| Focused file after correction                           | 44 passed                                              |
| Scoped lint and formatting                              | Passed                                                 |
| Diff and QA packet checks                               | Passed                                                 |
| Production ownership sources and original author packet | Byte-identical to pre-correction head                  |

The pre-correction head is `41be587ef637893ecd24014ce002f1cc880cb9cc`; the admitted target is `920cf13e136ca3b4232500a7962a3b060a59f872`. `manifest.json` binds the exact workflow/test delta and unchanged ownership source blobs. The original author manifest, reports and evidence are retained unchanged; this packet is additive. The immutable author receipt is [correction-original.md.txt](correction-original.md.txt).

Only the two workflow step IDs, the workflow simulation test and this evidence packet changed. No production ownership, dependency, #601 WMI/history, owner environment or Mac work changed. Native suites were not repeated while the independent #600 QA owns that venue. No formal scan was consumed; current hosted CI and independent review remain required. This worker did not push, create a PR, merge or deploy.
