# Shipped Codex models delivery ledger — November 29, 2026

Part of [#615](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/615), under #644 / #636.

## Scope and admission

The owner admitted this catalogue correction in the November 29 delivery handoff.
Fresh intake found `aidlc-ready`, no native prerequisites, no existing claim or PR,
and unchanged routing: GPT-6 Luna xhigh implementation, Claude Opus 5.5 review.
[Admission receipt](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/615#issuecomment-7265254010).

Base/initial target: `1e5d71515c6c1b5456276fcba897bd0df3defec3`.
Isolated branch: `codex/615-shipped-codex-models`. Worker: `implement_615`.
#619 remains the first delivery priority; this correction can proceed independently.

Remove `gpt-5.5` from shipped defaults; add GPT-6.2 Sol and Astra with low default
effort and the existing low/medium/high/xhigh/max vocabulary. Update directly
affected tests/docs and give accurate manual SQL upgrade guidance. Existing
authored rows remain untouched. No automatic store rewrite, owner upgrade,
`ultra` (#633), discovery (#616), early retirement removal or scheduled mutation
is admitted.

## Gates and status

Formal adversarial scans: **0/3**, combining opposite-family review and the fresh
GPT-6 Astra MAX final audit. Independent QA is `qa_619`, GPT-6.1 Sol xhigh. Preserve all
negative verdicts and D-035/D-042 finite-correction rules. No merge before the
applicable exact-head/target audit disposition, independent QA and green current CI.

Use project-scoped Node 22.23.4 and pnpm; run relevant public persistence tests,
required type/lint/format/layer/dependency/license/generated-document checks and
90% package line/branch coverage. Serialize heavy suites with #619.

Implementation: `092edf8ba1d2aa35d8ee639ec2a3ac9b04888409`. Focused storage tests
passed 45/45; infrastructure typecheck, scoped lint and formatting passed. An
initial accidentally broad test command was cancelled and is incomplete, not a
pass. Independent public-interface QA passed all four fresh/reopen/preservation
and exact-SQL cases; [sealed evidence](../qa/2026-11-29-615-catalog/README.md).

PR, opposite-family review, final audit and CI remain pending. Engineering
delivery: not merged. Owner acceptance: not claimed. Deployment and owner-store
correction: not authorized or performed.
