# Independent QA for #712

Candidate `4ebab27179882fad4823ae587bc71afda2fe0089`, checked 2026-12-04 by separately named agent `qa_tools_research`. **Result: changes required for one primary-source coverage gap.** This is independent QA, outside the adversarial scan budget. It does not adopt ADR-0096 or qualify provider execution.

## Finding Q-SOURCE-CLAUDE-SKILLS

The `claude-skills` matrix row and summary omit the documented `skillOverrides` setting. The [official skills reference](https://code.claude.com/docs/en/skills#override-skill-visibility-from-settings) describes name-based visibility states including `off`, which hides a personal/project skill and refuses explicit invocation. Plugin skills use separate plugin policy. The [CLI reference](https://code.claude.com/docs/en/cli-reference) documents session settings input.

Include that documented selector, its plugin/alias and settings-precedence limits, and its unqualified installed-binary/session behavior. Keep the no-runtime-evidence boundary. This correction requires no provider turn, owner settings change or newly adopted policy. [The independent source control fails on this candidate](source-coverage-result.json); it is a documentation completeness failure, not evidence of a provider runtime failure.

## Static discovery and fault controls

| Check | Result | Evidence |
| --- | --- | --- |
| Author suite rerun with Node 22.23.4 | 33/33 pass | [TAP](author-rerun.tap.txt) |
| Independent positives and fault controls | 45/45 pass | [Tests](independent-static.test.mjs), [TAP](independent-static.tap.txt) |
| Independent native capture, collector guards and pinned primary schema | 11/11 pass | [Driver](native-and-guards.mjs), [results](native-and-guards-results.json) |
| Claude skills primary-source completeness | 0/1 pass | [Control](source-coverage.mjs), [result](source-coverage-result.json) |

The independent controls cover each required command's exit failure, terminating signal, timeout error, missing/duplicate record, empty/malformed output; disabled feature observations; malformed/duplicate/missing feature rows; all sealed file and stream hashes; static-only classification; proposed-policy boundaries; and the command allowlist. Guard controls reject reused scratch/output, relative paths, nested output, unknown and duplicate options before provider launch.

The actual collector ran only version/help, local feature listing and offline schema generation, using disposable homes and the reviewed fixed environment allowlist. Codex 0.160.0 and Claude 2.1.332 executable hashes, discovered features, all selected schema projections and the schema bundle hash match retained evidence. The [portable native capture](native-static-capture.json) replaces executable/scratch paths and recomputes stream hashes; its original private capture hash preserves provenance. No model turn, listening server, account/auth operation, tool invocation or owner profile inspection ran. Network/process side effects were not instrumented.

## Policy and primary-source checks

Live #278 and its delivery-register comment, the #712 intake, current workflow, canonical vision and accepted ADRs were read. The candidate clearly separates intended and shipped behavior. ADR-0096 remains proposed; ADR-0063/0067/0072 remain active. Current source supports the documented Codex isolation/plugin inheritance, rejected plugin-key shape, ignored capability slugs, separate structured-call scope, Claude suppression policy and unchanged tool-free Ollama contract. No production importer of the research interpreter was found. The checkout remained clean at the exact candidate.

[Primary-source checks](primary-sources.json) support the other material cautions: plugin inventory under development, path/name skill identity, direct versus plugin MCP policy, layered instructions, managed hooks, app tool policy, Claude tool availability versus permission rules, persistent-context limits, managed instructions, background-memory defaults and connector surface limits. Rolling documents remain distinct from installed help and version-pinned source. No live tool registration, entitlement, policy enforcement, descendant/resume behavior or other-platform result is established.

## Reproduction and packet integrity

From the exact candidate root, use Node 22.23.4 to run `node --test <packet>/independent-static.test.mjs`, the retained author suite, and `node <packet>/source-coverage.mjs`. The source control performs a public documentation GET and exits 1 while the omission remains. To recollect native evidence, use the candidate's documented collector with explicit direct executable paths and new sibling scratch/output paths, then run `node <packet>/native-and-guards.mjs <capture.json> <scratch-directory>`. The driver uses only static collector guard calls and one public pinned-schema GET.

[Results](results.json) bind the candidate and test dispositions. `SHA256SUMS.json` binds every public packet file except itself. Local private scratch is excluded. Required repository CI, opposite-family review, final audit and owner decisions remain with the delivery coordinator.
