# API key cleanup delivery ledger — updated November 30, 2026

Part of [#600](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/600), under #645 / #637.

## Admission and scope

The admitted contract applies #560's cleanup policy to `--create-api-key`: preserve the original
operation failure, close before releasing ownership, retain acquired leases when close is
unconfirmed, and prove the behavior with controlled faults. The [owner refinement](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/600#issuecomment-7234508282)
and AIDLC-health priority 0 remain unchanged.

Initial target: `920cf13e136ca3b4232500a7962a3b060a59f872`. Current target:
`5a92e0f165694ecc08462331b7d1ee5b1e63446f`. Isolated branch:
`codex/600-api-key-cleanup`. [PR #752](https://github.com/Jacob-J-Thomas/GraphGoblin/pull/752)
is published. Its runtime/test source was reviewed at `c0fe1ef94f7655a6ff48930dfda27d360720a0ee`;
this ledger accompanies the subsequent documentation-only correction. The PR records its latest
head and required CI; an earlier head's green run is not a claim about the corrected head.

## Source and independent QA

The first source `27f1e91d3588bf9f8d0cd3e738c7d5bee6250267` implemented the cleanup ordering and
primary-error policy. Independent QA1 found that legal Unicode control/separator characters in
retained paths were not escaped. That original FAIL remains unchanged. Correction
`bb447fcfd8153a06bd8b30489b2037a7a99b2eea` reuses the existing display-escaping policy while
preserving ordinary primary-error rendering. Independent QA2 passed 14 native cases and 64
assertions, including the unchanged original failing case.

Read the [original author evidence](../qa/2026-11-29-600-create-api-key-cleanup/README.md),
[diagnostic correction](../qa/2026-11-29-600-cli-cleanup-diagnostic-fix/README.md), and
[complete independent QA publication](../qa/2026-11-30-600-independent/README.md).
The coordinator verified all 424 QA1 and 117 QA2 manifest-listed originals, archive bytes,
source bindings and committed publication hashes. Initial reader-formatting failure remains
preserved with its bounded correction. The source/evidence integration with current main is
documented in [the PR receipt](https://github.com/Jacob-J-Thomas/GraphGoblin/pull/752#issuecomment-7270168185).

## Review and CI

| Role                     | Identity and status                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------- |
| Implementer              | `implement_600`, actual GPT-6 Luna xhigh                                                          |
| Independent QA           | `qa_600`, actual GPT-6.1 Sol xhigh; original FAIL retained, correction PASS                       |
| Opposite-family reviewer | Actual Claude Opus 5.5 xhigh; READY FOR FINAL AUDIT at `c0fe1ef94f7655a6ff48930dfda27d360720a0ee` |
| Final auditor            | Fresh independent GPT-6 Astra MAX; pending                                                        |

Formal scans used: **1 of 3**. The [complete first review and coordinator triage](https://github.com/Jacob-J-Thomas/GraphGoblin/pull/752#issuecomment-7270899247)
record no blocking code findings. F1 corrects the security documentation: a cleanup-only primary
prints its ordinary message; secondary cleanup failures use bounded labels/codes. F2 updates this
ledger and replaces a workspace-only QA citation with the published repository path. Original
QA packets, runtime/test sources and historical reports remain unchanged. The
[documentation-correction packet](../qa/2026-11-30-600-review-doc-correction/README.md) preserves
the review and former reader pages.

[CI 46363038868](https://github.com/Jacob-J-Thomas/GraphGoblin/actions/runs/46363038868) passed all
seven jobs at the reviewed head and current target, attempt 1: browser 543 passed with one existing
live-provider skip; all 13 V8 packages passed unchanged line/branch thresholds; Swift covered
96.3776% of lines and 91.2617% of regions with all 25 production files accounted for. This result
precedes the documentation correction. New-head CI and exact-head final audit remain required.

## Delivery boundaries

Engineering: **published; not merged**. Owner acceptance: **not claimed**. Deployment and
installation: **not performed**. The owner checkout, store, running app, browser profile, ports
4747/4748 and existing Mac ownership remain untouched. Reviews use confirmed included allowance
with paid extra usage disabled.
