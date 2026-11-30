# Issue 607: installer refusal-parameter coverage

Part of [#607](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/607), under #647 / #637.

## Admission and scope

The owner admitted this bounded AIDLC-health bolt in [comment 7271844416](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/607#issuecomment-7271844416), preserving the existing refinement in [comment 7234961587](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/607#issuecomment-7234961587). The issue was open and `aidlc-ready`, had no `blocked_by` entries, and had no competing PR in the admission snapshot. Routing is GPT-6 Luna xhigh implementation, Claude Opus 5.5 xhigh review, and separate GPT-6.1 Sol xhigh QA.

The frozen independent QA plan is `work/qa607-plan/acceptance-plan.md`, SHA-256 `7f431be96e19d28ef44b0585c073f0ad62eb5ef325e1125e5b9e9830f46c4a7e`. It was frozen before candidate access and is a QA plan, not author execution or a passing result.

The implementation checkout is `G:\ggq\gg-607\GraphGoblin`, branch `codex/607-installer-refusal-parameters`, created with `--no-hardlinks` from `G:\ggq\gg-600\GraphGoblin`. The branch starts at supplied baseline `6bcd978bfe39a28f8c4c089d694ea9e2c2985883`; `origin` is the GitHub repository. The commit contains a signature, but this host lacks its public key, so local `git verify-commit` could not validate the signer. The owner checkout was not used or changed.

## Roles and gates

| Role | Assignment | Status |
| --- | --- | --- |
| Coordinator | Parent implementation session | Owns target refresh, review/QA dispatch, PR and merge gates. |
| Implementer | `/root/implement607`, routed for GPT-6 Luna xhigh | Source work committed locally; execution remains pending. |
| Opposite-family reviewer | Actual Claude Opus 5.5 xhigh | Not started. |
| QA planner | Separate `/root/qa607_plan`, routed for GPT-6.1 Sol xhigh | Frozen baseline-only plan; no candidate accessed. |
| QA executor | Separate independent QA agent | Not dispatched; must bind execution to exact candidate and target. |
| Final audit | Fresh actual GPT-6 Astra MAX | Pending. |

The admitted target was main at the supplied baseline `6bcd978bfe39a28f8c4c089d694ea9e2c2985883`. No live main refresh was performed during source-only implementation; the coordinator must refresh and record the exact target and candidate HEAD before review, QA, or CI.

## Bounded implementation

The baseline installer already maps its five output slots to the intended canonical names. The acceptance test now pins the complete reparse refusal for each slot: InstallDir's executable and adjacent config independently, DesktopShortcut, StartMenuShortcut, and an explicitly supplied existing PinnedShortcut. Each expected full message places the same canonical parameter in both the “selected by” and recovery-guidance positions.

The two InstallDir cases use isolated fixture directories and `NoShortcuts` so the executable case tests slot zero and the config case must reach slot one. Existing Desktop and Pinned coverage and the collision/source guards remain in place. The test also checks exit status, absence of the success banner, target bytes and identity, output-link identity, store preservation, and absence of installer stages. No installer behavior changed; a CHANGELOG or product-document edit was not warranted.

## Verification and handoff

- Source implementation commit: `5e0d09fd2efaf1356ce88051bf49b2708479ce0d`. The ledger checkpoint is a later local commit; capture the branch's current HEAD before candidate-bound gates.
- Source inspection and `git diff --check` completed. No tests, build, install, native probe, browser action, or owner-environment change was performed under the source-only admission.
- Proposed author validation after the coordinator grants a test venue: select the project-scoped Node 22 runtime for the entire shell, use `pnpm.cmd`, build the current Windows launcher inputs as required by CI, then run `pnpm.cmd test:windows-launcher`. Keep independent QA execution separate and bind it to the exact candidate and target using the frozen plan.
- Engineering delivery is pending author validation and required gates. Formal review, independent candidate QA, final Astra MAX audit, current-head/current-target CI, signed merge, owner acceptance, installation, and deployment remain pending. The three-scan PR cap remains in force; no scan or PR has been created by this author work.
