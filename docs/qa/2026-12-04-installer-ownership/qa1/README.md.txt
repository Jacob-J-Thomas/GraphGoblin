# Independent #687 creation-owner supplement

**Focused local result: PASS on `65741d4ac96bd3471e85569587b145809dc173e5`: 17/17 distinct cases qualified.** The local token defaults to current-user ownership and has no owner-eligible group. Refusal of naturally group-owned roots/leaves therefore remains a required hosted observation; it is not claimed by the local pass.

This supplement follows the initial Windows CI ownership failures. It is independent native behaviour QA, not formal review, full regression or a full installer run. No ZIP or external publication was performed. [candidate-binding.json](candidate-binding.json) binds the exact source hashes and scope.

## Owner assignment and existing-entry safety

The immutable handover was clean. Launcher and installer hashes matched before and after execution. The new descriptors select the current user during new-object creation; the existing strict `CheckOwned` rule is unchanged by source readback.

| Native check             | Result                                                                                                                                                                 |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fresh root               | Public preparation creates a root owned by the current user with the exact private ACL.                                                                                |
| Six copied leaves        | All six managed replacements are current-user-owned and private. Default-stream bytes, basic metadata and replacement identity policy continue to pass.                |
| Private stage            | The exact extracted native factory creates a private current-user-owned stage under a broad synthetic parent. Parent ACL/identity remain unchanged.                    |
| Precreated executable    | The real Framework compiler writes the exact bound production source into the precreated private EXE. File identity, current-user owner and private ACL remain intact. |
| Precreated configuration | Two JSON writes retain the precreated config identity, current-user owner and private ACL.                                                                             |
| Existing create targets  | Stage/file factory collisions and `Prepare(existing, absent)` refuse without altering existing bytes, identity, owner or ACL.                                          |
| Reuse and scope          | Idempotence, mixed private/unprivate identities, wrong/replaced identities, root/parent junction refusal and unrelated parent/sibling/leaf preservation pass.          |

Only creation security descriptors used an owner field. No existing fixture owner, token or privilege was modified. All file-system operations stayed within fresh synthetic fixtures.

## Alias and publication checks

- At the native `copied` checkpoint, late aliases to all six original files retain exact original identities, bytes, ACLs and creation/write times; canonical managed names receive private copies. External aliases retain former broad access, as in the previously qualified contract.
- The exact production `Publish-LauncherArtifacts` function was extracted through PowerShell's AST, without executing installer top-level. Native publication of precreated private EXE/config outputs preserves their staged identities, bytes, private ACLs and current-user owners. Aliases and backups retain the original identities, bytes and ACLs.
- Changing the second output after preflight causes publication to restore the first exact original. The changed second file remains unchanged. Neither output's owner is taken over.

These are real Windows compiler, filesystem and helper observations. The entire installer/enrollment/next-launch flow remains hosted evidence.

## Foreign-owner limit and hosted evidence

[owner-run01-environment.json](raw/owner-run01-environment.json) records `defaultOwnerCategory: current-user` and `ownerEligibleGroupAvailable: false`. A native read-only token query found no enabled owner-eligible group. The group-owned root/leaf negative probes are present in [owner-extension.ps1](owner-extension.ps1) but did not execute. No elevation, token changes, owner reassignment or privilege enabling was used to manufacture those cases.

The parent session owns exact-head native CI monitoring and must verify its default-owner diagnostic and strict group-owned root/leaf refusals where applicable. Local current-user ownership alone does not reproduce the elevated hosted environment. Existing-owner strictness is supported here by source readback and collision/refusal observations, with that explicit runtime limit.

## Raw results and retained failure

[Run 01](raw/owner-run01-results.json) has 16 passes and one harness-scope error: a fixture helper from a sibling child scope was unavailable. The affected test had created a fresh root but had not exercised its six-copy portion. [The correction receipt](raw/owner-run01-harness-correction.json) preserves that classification. The same fixture construction was moved into the focused case, and [run 02](raw/owner-run02-results.json) reran only that case and passed.

Thus 17 distinct cases are qualified across 18 recorded attempts, with one retained harness failure and no observed candidate failure. Each run's exact three script snapshots remain in `raw/`; no result was overwritten.

Earlier evidence remains separate and unchanged:

- Rejected-head negative packet `bf419e26`, SHA-256 `109dad5b814cf660c3a157907f661c736d1fb6ac92b10dca1b289116f8b4524a`.
- Prior corrected 45-case plus EA supplement packet `c4eb85f7`, SHA-256 `589a8cd5f188b1c37b13642effc7e28087f4d6241d6c364fdf4df55d033e3194`.

Those older results are not relabelled as full regression at this head. This focused run covers the owner-creation correction and its affected reuse/alias/publication paths. Earlier Windows CI failure provenance is summarized in the binding without exposing its private log path.

## Isolation and remaining limits

No product source, Git index, GitHub data, installed app, owner profile/data, registration, provider, port, desktop or persistent OS setting was changed. TEMP/TMP were scoped to each fixture before compilation. No normal launcher/gateway/browser mode was executed. Private fixtures, binaries and exception traces are excluded from this supplemental public directory.

Full hosted native installer/launch proof, CI/coverage, group-default owner behaviour, formal review/final audit, deployment and Mac qualification remain with the parent session. The prior custom SACL, external-alias and power-loss limits remain unchanged.
