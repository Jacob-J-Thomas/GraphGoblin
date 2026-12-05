# #667 Coverage budget and integration QA

Independent static checks confirm the admitted correction changes only the Coverage **step from 25 to 30 minutes** and **job from 30 to 35 minutes**. The exact source is `4710e8f4df15323524667acc1fc9f91c6f350f47`, tree `23793db7698c2017869247c17e084d5012009e13`, with correction `f2527a35d9cd445fd4e230ce471002a3f6404e83` and actual parent candidate `9536a027c01fc981e5ffeb85c160cdf2eab5e7f6`. This is configuration/evidence QA, **not a formal review or a current CI pass**.

Read the [immutable QA report](QA.md.txt), [semantic workflow check](workflow-check.json), [source and packet binding](binding.json), [preserved failure diagnosis](diagnosis.json) and [author provenance](author-provenance.json).

## What was checked

YAML parsing and exact byte/semantic comparisons find only the two admitted timeout scalars. All 13 coverage packages and their scripts remain present. Four coverage metrics stay at 90%; per-test deadlines, workers, retries, test discovery, exclusions, uploads and required Gates behavior are unchanged. The first local checker launch failed before assertions because of a Windows ESM import URL; its diagnosed setup correction and retained original are disclosed in the workflow receipt.

The five historical cleanup source/test files and 22 critical inputs are unchanged. All 44 files in the [previous public packet](https://github.com/Jacob-J-Thomas/GraphGoblin/tree/d78c24041752885192619bd2a80f8017e93eab64/docs/qa/2026-12-05-667-diagnostics) remain byte-identical, and incoming paths equal the immediate parent candidate. Its broader source is not a new behavior-execution claim.

## Original evidence remains visible

The [first failed CI job](https://github.com/Jacob-J-Thomas/GraphGoblin/actions/runs/47567340754/job/145821987392) stopped at the 25-minute aggregate limit while the web suite was still completing distinct files. Its ten partial summaries are not a passing gate. The extra allowance follows recorded progress and same-blob timing comparisons; no specific hung test or host cause was proved, and five minutes is not a measured minimum or pass guarantee.

Historical **117/117 focused cases and six helpers** remain attributed to `439a3ae4587d61867a1db5152eace9d460860056`. The initial integrated subject `7e6429cff1125eca781eaa2ef239b79869f40cfe` retains **107 passes/one oracle failure**, including its **16 passing container cleanup cases**. The [initial oracle failure](https://github.com/Jacob-J-Thomas/GraphGoblin/blob/d78c24041752885192619bd2a80f8017e93eab64/docs/qa/2026-12-05-667-diagnostics/historical-packet/functional-vitest.log.txt), [first helper failure](https://github.com/Jacob-J-Thomas/GraphGoblin/blob/d78c24041752885192619bd2a80f8017e93eab64/docs/qa/2026-12-05-667-diagnostics/historical-helper/functional-controls-v1.log.txt) and [unproved Windows recursive fixture teardown](https://github.com/Jacob-J-Thomas/GraphGoblin/blob/d78c24041752885192619bd2a80f8017e93eab64/docs/qa/2026-12-05-667-diagnostics/APPLICABILITY.md) remain unchanged and unresolved where originally unresolved.

No product/runtime tests were rerun for unchanged cleanup code. Current full hosted CI must qualify the integrated candidate, with all package summaries and metrics; routed reviews remain separate. No source edits, commits, publication or formal scans occurred in this lane. Budget remains **0/3**. [MANIFEST.json](MANIFEST.json) seals only this additive packet.
