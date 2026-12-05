# #712 installed harness controls research delivery

Part of [#712](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/712), under #654. Scope is the bounded packet after #619, not policy implementation. Live #278 was read on 2026-12-04; approved vision and docs/15 apply. Prerequisites, owner boundaries, held work and architecture gates remain.

## Candidate

- Isolated checkout `<isolated-checkout>`, branch `codex/712-provider-controls`, baseline `bc25feb68d12b08dc02308838aa398f0cbc0c87e`.
- [Packet](../research/2026-12-04-harness-controls/README.md): 22-row matrix, exact help/features, executable hashes, schema projections, primary sources and static discovery fixtures.
- [ADR-0096](../decisions/ADR-0096-proposed-harness-capability-policy.md) is proposed for owner review only; 0094/0095 now exist as accepted ADRs after integration; all accepted policies remain in force.
- Disposable static discovery only; no provider/account/MCP/app action, third-party install, owner configuration or protected port touched.
- Vision criterion: capability controls describe observable provider behavior so agents can build repeatable loops and people can inspect the policy. Intended replacement is distinct from shipped behavior and unsupported controls.

## Verification and remaining gates

Author checks passed **33/33**: [verification and hashes](../research/2026-12-04-harness-controls/verification.v1.json) and [raw tests](../research/2026-12-04-harness-controls/author-tests.tap.txt). Scoped Prettier and `git diff --check` passed. Fixtures classify retained installed evidence and deterministic missing/old/new/malformed output; they are neither live provider nor independent QA evidence. No production package imports the research interpreter. Runtime/process boundaries are unchanged; no diagram update applies.

Formal adversarial scans used by this author: **0 of 3**. Actual Claude Opus 5.5 xhigh review, separately named `qa_tools_research`, current-head CI and final independent Astra MAX audit remain with the coordinator under the existing combined cap. No review reset, GitHub write/push/merge, plan approval or deployment is performed by this author. Engineering completion/acceptance remain pending those gates; runtime policy additionally awaits the owner.

## Independent QA correction 1

QA finding `Q-SOURCE-CLAUDE-SKILLS` identified omitted primary documentation for `skillOverrides`. Revision `712-static-2` adds its name-based states, plugin/alias scope, settings precedence and unqualified installed/session behavior to the matrix, README, ADR and a static completeness control. Corrected author checks pass **34/34**; current evidence is [resealed](../research/2026-12-04-harness-controls/verification.v1.json). Original capture/TAP and [original manifest](../research/2026-12-04-harness-controls/verification.original-4ebab2717.json) are retained; the independent QA packet is untouched. No new CLI/provider session or environment change is required. Independent QA recheck remains pending.

## Formal review correction 2

Scan 1 returned CHANGES REQUIRED for B1: the packet incorrectly claimed `--setting-sources` absent despite both retained Claude help declarations. Revision `712-static-3` corrects that claim and adjacent static-surface omissions, retains schema/type/source excerpts with explicit evidence tiers, and anchors help classification to declaration names rather than prose substrings. Public artifacts now use portable paths; original bytes/digests remain private. No original private capture was changed and no new CLI/provider/account discovery ran.

[New correction verification](../research/2026-12-04-harness-controls/verification.v2.json) binds the current tree. Earlier verification files are historical metadata projections; the earlier docs/06 hash described the baseline, not integrated docs/06. Supplied hosted CI does not show execution of the local research suite. Formal review usage is now 1/3 under the existing combined cap; independent QA, targeted review recheck and current-head CI remain with the coordinator. No budget reset or policy adoption is implied.
