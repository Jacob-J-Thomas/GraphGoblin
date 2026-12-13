# #614 correction: independent Windows QA

**77 selected test bodies passed, with 0 failures and 0 retries, on the exact source below.**
These are fresh independent behavior checks, including 12 native Windows cases. This packet is
not a formal review, complete issue qualification, owner acceptance, or a release. #614 remains
open for the deferred capacity/recovery and native hosted CI obligations. The formal review
budget remains **1 of 3 used**.

| Identity               | Value                                                         |
| ---------------------- | ------------------------------------------------------------- |
| Tested commit          | `9536a027c01fc981e5ffeb85c160cdf2eab5e7f6`                    |
| Tested tree            | `2b65aab584f32e456b030c5a03892bbf268ae278`                    |
| Correction parent      | `d516489e1e330f577e3248e997b38ea636371fad`                    |
| Actual UI stack parent | `9b890711fe8d9b226c3b50648f9eeee7a0e98b59`                    |
| Runtime                | Windows; Node 22.23.4; pnpm 12.8.1; existing own dependencies |
| Execution date         | December 5, 2026                                              |

The parents produce the tested tree through a conflict-free mechanical merge. Thirteen of the
14 authored paths have identical blobs. The remaining path, `docs/06-harness-integration.md`,
combines only the two existing #621 documentation hunks. See [subject facts](subject.json) and
the [exact documentation difference](docs06-stack-difference.patch). No product or maintained
test assertion, timeout, source, or dependency configuration changed during this QA.

## Fresh results

| Selected set                                           | Executed | Result              |
| ------------------------------------------------------ | -------: | ------------------- |
| Linked TEMP ancestor through the public preflight API  |        1 | Passed              |
| Actual Windows Job and filesystem controls             |       12 | Passed              |
| Disposable preflight callers: CLI 21, harness 5        |       26 | Passed              |
| Public preflight controls with modeled native receipts |        4 | Passed              |
| Helper protocol and lifecycle controls                 |       31 | Passed              |
| Cleanup protocol controls                              |        3 | Passed              |
| Total                                                  |       77 | 77 passed, 0 failed |

[Per-case results](independent-results.json) identify every maintained test, its actual execution
time and hashes of the original command, output, result JSON and receipt. Every process selected
exactly one approved body, used one worker and ran with private per-case TEMP, home, appdata and
data directories. Native checks used disposable fake Node CLIs and the actual Windows helper;
modeled checks are identified separately. No installed SDK CLI, provider turn, real credential,
live device, browser, port or media capture was used. No additional dependency install or build
was needed. The packaged `probe-empty.res` and source bytes both match
`5e743f477333066c29c3742cc8f9f64a8cb9c54b71dbc8c69af5025d31f8c121`.
This resource comparison does not claim a new full application build.

## What the checks establish

The following is independent source and expected-output assessment tied to the executed tests,
not an additional formal scan. Source locations refer to the tested commit.

| Finding                            | Source and observed evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Limit                                                                                                                                                                                  |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1: linked TEMP ancestor           | `probe-directory.ts:159` canonicalizes the temporary root before route capture. Case 001 uses a real Windows junction, obtains ready, retains exactly one canonical empty cwd and archive after the started opaque check, removes only a subsequent genuine no-start probe, and preserves a foreign file and earlier directory identity.                                                                                                                                      | Windows junction execution; no physical Mac or fresh Linux symlink qualification.                                                                                                      |
| F2: caller isolation               | `cli.test.ts:364–387` owns each TEMP fixture and joins tracked children before removal; `harness.test.ts:586–595` owns its fixture. All 21 selected CLI callers and 5 harness callers passed. Their inner TEMP directories were empty afterward. `live.test.ts:42–50` supplies the enabled suite fixture; inspection distinguishes MCP listing in isolation tests and mocked preflight in live collection tests.                                                              | Live and installed SDK cases were not run. Outer private runtime cache files remain private and retained.                                                                              |
| F4: truthful retention rate        | `probe-directory.ts:425–428` archives opaque and started non-Windows lifetimes. `docs/06-harness-integration.md:917–925`, the dated ADR-0086 amendment and CHANGELOG explicitly disclose a folder plus archive for each started POSIX/configured-Windows check and opaque retention. Linked-TEMP and configured/opaque public controls confirm the Windows paths.                                                                                                             | No total storage bound, reuse design or fresh POSIX execution is claimed.                                                                                                              |
| F5: no-start versus ambiguity      | Native missing-helper, missing-target and wrong-volume admission controls passed. Public modeled no-start reports the original containment failure without inventing an unstopped CLI, removes its eligible owned probe and never falls back. Ambiguous post-start failure preserves the folder and original failure. Thirty-one protocol controls also reject malformed or late corrupt release claims.                                                                      | Public cleanup decisions with modeled receipts are distinct from actual native missing-helper/target execution. A missing cleanup helper can still truthfully leave an owned folder.   |
| F7: directory sharing and identity | Runner guards at `windows-probe-runner.ts:98–102` and cleanup guards at `windows-probe-cleanup.ts:57–78` request `0xa0`, omit delete sharing and compare volume plus file index. Actual rename refusal passed while CLI cwd was elsewhere, excluding a cwd-lock explanation. An existing DELETE handle caused refusal; removal passed after its release. Wrong recorded volume with the same file index preserved ancestor, leaf and record; a bad route prevented CLI start. | The volume controls mutate recorded volume identities; they do not establish behavior for a real cross-volume file-index collision.                                                    |
| F8: intended environment           | `windows-probe-runner.ts:139–140,280` passes the intended environment to the helper and inherits it through native process creation. The wire test proves that environment values are absent from cmdlet-bound JSON. Native harmless Unicode/newline and presence/omission sentinels survived as expected.                                                                                                                                                                    | No real secret was used and no machine logging policy was inspected. This removes the identified payload surface; it does not claim that every possible logging surface is eliminated. |

The remaining native controls also passed for long cwd limits, a real closed-pipe cwd holder,
and a Job descendant that outlives root/output close. Together they establish the bounded
behavior exercised here, not universal process containment or delayed-kernel-release coverage.

## Preserved negatives and history

The first selector invocation exited successfully while filtering all 24 collected cases: it
executed **zero test bodies** and supplies no qualification. Vitest 5 filters names joined with
`>`, whereas its JSON reporter joins titles with spaces. The private selector correction was
logged before execution and checked against the installed name-construction function: each of
the 77 approved names matched exactly once. See the byte-preserved
[selector correction](selector-correction.json). No test body was retried.

[Preserved negatives](preserved-negatives.json) also record private admission and post-run
bookkeeping assertions, and a pre-execution ESM helper import error. These were corrected only
in private QA bookkeeping or selection. The product subject and maintained assertions stayed
unchanged. No setup failure is relabeled as a product pass.

All **47,070 prior sealed QA blobs** present in the correction parent remain identical. Two
mutable QA metadata files match the actual UI stack parent; those are not old evidence packets.
[Prior evidence](prior-evidence.json) links the relevant immutable manifests. The
[original adverse review](originals/adverse-review.md.txt) still says **CHANGES REQUIRED** on
its earlier subject. The [original author report](originals/author-implementation.txt) retains
its separate 182-pass focused and 806-pass full-coverage results and original negatives. None
of those results is included in this packet's 77 independent passes.

## Teardown, publication and remaining obligations

All 78 private case TEMP directories, including the zero-body attempt, were empty after the
maintained hooks. A read-only process query found no command line matching the exact private
fixture roots or Vitest launcher. This bounded query complements the test assertions and child
joins; it is not a global lifetime proof. Private outer runtime homes, including their cache
and runtime-token files, remain retained. Token contents were not read or published. No owner
TEMP inspection or cleanup occurred. See [teardown facts](teardown.json).

This is a small additive public selection. Structured derivatives omit machine paths and raw
environment/command receipts; their private original hashes and case-level hashes remain
available in [the hash ledger](private-original-hashes.json). Author and adverse-review originals
are copied byte for byte. [The publication map](publication-map.json) distinguishes these copies
from derivatives. No prior sealed packet was rewritten and publication preparation reran no
product test. Reader formatting precedes [the manifest](MANIFEST.json).

F3 remains open: interrupted reservations, archive retirement failure and foreign, malformed
or unproved records can consume the fixed 64 slots and produce misleading generic readiness
guidance. No automatic capacity recovery or storage-bound design is supplied here. F6 also
remains open: hosted Windows CI does not yet run these native adapter controls. Fresh hosted
CI and the two remaining formal reviews are separate gates.

Other material limits remain the documented same-user provenance boundary, pathname archive
publication/retirement race, broker-created processes outside the Job, preservation after loss
of proof, and ordinary retained-folder growth. No physical Mac, owner installation, deployment,
provider or device qualification is claimed. The delivery remains **Part of #614**, not closure.
