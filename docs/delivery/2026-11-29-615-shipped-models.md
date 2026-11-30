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

Draft PR: #740. Repository-wide local static checks passed. Initial CI run
`46331569663` failed 28 API tests in six files because they still implicitly
required a seeded GPT-5.5 row or assigned older GPT-6 effort expectations to the
new GPT-6.2 entries. Correction `b5c50331a6f2957c30333c9d3a5c43f98bb42faf`
retains negative assertions and explicitly stored legacy rows; it changes eight
test fixtures only. Seven focused API files passed 174 tests, and the browser
model-effort spec passed 24 cases. Relevant type/lint/format and build checks
passed. Independent HTTP QA passed all 26 catalog, authored-run, owner-default,
negative-effort and stored-row restart cases. The [sealed supplement](../qa/2026-11-29-615-http/README.md)
retains those results and the original CI failure. The superseded initial browser
run was cancelled, not passed. Opposite-family review, final audit and current
CI remain pending, with no formal scan consumed. This ledger is a publication
checkpoint; later immutable verdicts and exact-head/current-target disposition
are recorded on the PR and issue.

Engineering delivery: not merged. Owner acceptance: not claimed. Deployment and owner-store
correction: not authorized or performed.

## Integrated QA and responsive readiness correction

Independent fake-HTTP QA at exact local candidate `a84f0ae2b7b6e0ebad765408e3ff78ea45f01d08`
passed 26/26 cases. The [integrated packet](../qa/2026-11-29-615-integration/README.md) includes
the byte-verified original ten-file manifest, browser CI evidence and focused responsive rerun.
The fake HTTP replay used injected AI ports and makes no native Claude readiness claim; the
existing catalog, HTTP and #619 packets remain separate evidence.

Browser CI run `46335047860` / job `141573333065` at `0243bee124d2b8fea40683d7be98a32486bfc6d1`
had 537 passes, four failures, and one declared `LIVE` skip; non-browser jobs, including coverage,
passed. All four failures waited for the retired `GPT-5.5` text in responsive Settings readiness
markers. Correction `4701f550e638a691e8ac14a26249204e903d29a7` updates those two test-only markers
to the admitted `GPT-6.2 Sol` fresh seed. The focused dark/light viewport and coarse-pointer cases
then passed 4/4, with scoped web typecheck, ESLint and Prettier passing. No product behavior changed.

The earlier formatting failure was limited to passing `.gitattributes` to Prettier; scoped Markdown
formatting and the generated-doc check passed afterward. After evidence commit
`eea7eb38ed256691c0930049710ef1fbc7b6e22b`, the fetched `origin/main` target
`a69e094b65177c14817f9438fb38196a927c713c` was merged locally as
`c543cd83084b7e9b4802e8b5d525496bddb91afe`, with parents `eea7eb38...` and `a69e094b...`.
The merge tree equals the pre-merge tree; full-tree and `apps`/`packages`/`tooling` diffs are empty.
The [integration receipt](../qa/2026-11-29-615-integration/integration.json) records the exact
parents, target and result. No tests or builds were repeated after this ancestry-only merge. The
coordinator owns the final pre-publication `check:qa`; current-head CI, #615 review, PR merge, owner
acceptance, deployment and store state remain separate gates. No push or product-source change was
made in this evidence integration.
