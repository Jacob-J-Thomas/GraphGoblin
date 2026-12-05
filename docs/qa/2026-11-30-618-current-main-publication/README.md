# #618 current-main integration and workflow QA publication

This publication integrates exact signed main `5a92e0f165694ecc08462331b7d1ee5b1e63446f` into candidate `fb287b1501a3ea06b5ab4fd1194939ac5ed5b041`. Main brings the approved #642 policies/documentation and #665 PWA test controls. This is the authorized source/target and evidence integration, not an artificial commit to rerun CI.

The only overlapping path was `docs/decisions/README.md`; Git merged it cleanly. Its final bytes are exactly main's index followed by #618's source-only ADR-0093 addition. Main's corrected ADR-0083 meaning and #618's ADR-0093 entry both remain. [Source/target binding](source-target-binding.json) proves that all other 210 source-side paths and 275 target-side paths retain their exact Git blobs and checkout bytes. No manual runtime, CI or test changes were made. New policies, test controls, ownership source and existing evidence remain intact.

## Independent workflow QA supplement

The independently authored supplement passed **44/44 focused tests and 17/17 YAML matrix cases** at `fb287b1501a3ea06b5ab4fd1194939ac5ed5b041` against target `920cf13e136ca3b4232500a7962a3b060a59f872`. Those exact tested workflow/test/ownership bytes are preserved by this integration. The supplement was not rerun, rewritten or presented as a new formal review. Its original limitations remain. [Original PR receipt](https://github.com/Jacob-J-Thomas/GraphGoblin/pull/750#issuecomment-7269788152).

- [Immutable QA report](workflow-qa/qa-supplement-original.md.txt), SHA-256 `cb060475d859063447708768d676a3cb443d0d9afb92ee2bab834ad35c10c821`.
- [Original QA manifest](workflow-qa/manifest.json), SHA-256 `3f49968a367df7458e76d482799046c76c2efdf8f8ece0600b62790964507d29`.
- [Exact evidence ZIP](workflow-qa/evidence.zip), SHA-256 `b6e97b3ce21e6b66df83be9c4536c6a15976ea5f2060de3c6a42b5e48a350f95`.
- [Original root verification](workflow-qa/root-verification.json).

The compact publication keeps these four originals; the ZIP contains the manifest and all 25 files it seals, including the matrix, source binding, drivers and every negative setup log. All archived pins and the archived manifest were verified against the supplied originals before publication.

## Original Mac failure remains failed

[CI run 46358665653](https://github.com/Jacob-J-Thomas/GraphGoblin/actions/runs/46358665653) had six passing jobs and a failed macOS launcher job. The Swift run recorded two issues in `committedChildExitProducesItsBoundedDiagnosticCategory`, codes 72 and 75: the unchanged `LoopbackTests.swift:58` pre-engine refusal witness observed `ambiguous` rather than `refused`. Its cause is **unproven**. Unchanged source does not establish a host cause, repair, waiver or flaky-test classification. The full original gate remains failed. [Original PR failure receipt](https://github.com/Jacob-J-Thomas/GraphGoblin/pull/750#issuecomment-7269657633), [existing Mac #456 ownership receipt](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/456#issuecomment-7269657977).

| Original local artifact                                             | SHA-256                                                            |
| ------------------------------------------------------------------- | ------------------------------------------------------------------ |
| [macOS artifact ZIP](mac-failure/618-macos-failure-46358665653.zip) | `1de7ad89252dd22646496944882a75f8f5fc81ec71c8cde5c34278f6e42c5a0a` |
| [Original job log](mac-failure/618-macos-failure-141648581136.log)  | `e8f80b748a09d009bb17020876aab7c3327582f40a869c88001901614b4b094a` |
| [Swift stdout](mac-failure/618-macos-failure-swift.stdout)          | `048b7ec0d483ea2491afae9488856f279c7d1e72adb2caa2d31d8234fd49299c` |

The [original disposition](mac-failure/disposition-original.json) is preserved unchanged. No Mac fix, restart, rerun or reassignment was performed. This publication does not close the failure or manufacture a passing current gate.

## Integration limits

[Publication manifest](manifest.json) seals the copied bytes and binding; [immutable integration receipt](integration-original.md.txt) records the bounded work. Only scoped reader formatting and diff checks were run. No native/build/heavy tests were run while #605 held the host venue. Root independent packet and committed-byte checks, exact-head CI and the existing delivery gates remain. No formal scan was consumed, and nothing was pushed, merged remotely, installed or deployed by this worker.
