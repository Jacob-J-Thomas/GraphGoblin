# 15 - Issue workflow

GitHub issues are the shared work queue for this repository's development pipeline. Every non-epic issue carries at least one gate label. A triager sets the type, area, gate, QA, and routing labels from the issue and its dependencies.

![AIDLC delivery: role swimlanes with numbered steps from approval and triage, through an optional plan, implementation, CI, opposite-family review, QA and an optional batch sign-off, to merge and post-merge human QA, with the issue hierarchy, labels and model routing tiers below](diagrams/06-aidlc-delivery.drawio.svg)

Who does what as a bolt moves from triage to merge and closure, with its gates, rework loops and model routing ([reading notes and sources](diagrams/README.md#6-aidlc-delivery-flow)).

## Apply the product vision

Use the [approved product vision](01-vision-and-scope.md) when a change affects its promises. MCP is the recommended agent route for authoring and running loops. Goblins are full consumer and power-user clients. Carry relevant acceptance criteria through existing intent, plan, PR and QA records, as directed in [#624](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/624) and [#625](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/625). Keep the existing approval process and limit records to the promises a change affects.

- During **refinement and planning**, identify the affected person or agent, the repeatable task, the decision rules and programmatic checks enforcing its output, what can be inspected or edited, and who owns affected state and access. Turn relevant promises into observable criteria. Record intended behaviour, current behaviour and gaps.
- During **implementation**, trace each criterion to behaviour and checks. Preserve shared or independent state and authorization boundaries. Record remaining gaps in the existing issue and PR.
- During **independent review and QA**, trace the same criteria to positive and negative evidence. Use tests through public interfaces, API, native process or browser observations as required. State what the evidence establishes and its limits. Record results under the existing routing, QA scope and gates.

When a proposal changes the [shared engine](01-vision-and-scope.md#shared-engine), describe the operation in terms another workflow could use. Check whether an unrelated loop could still run without configuring the new workflow's services. Keep domain rules such as risk tiers and pull request gates in the delivery workflow.

Bring material product or architecture conflicts to the owner with evidence, viable alternatives and their consequences. Retain existing architecture approvals and prerequisites.

### Create Goblin and Add device example

Use the intended behaviour below as acceptance criteria.

1. Selecting **Create Goblin** provisions Goblin A's editable loop from the canonical template on the gateway. Creating B gives it an independent loop. Edit A and confirm B and the template retain their definitions. Each Goblin keeps its edits when the template changes.
2. Selecting **Add device** connects two devices to Goblin A through the same existing gateway, which may run on another device. Both reach A's same loop and state. Edit A's loop and confirm both devices use it. Pairing adds device access while gateway, Goblin, loop, history and schedule identities stay the same. B remains independent.
3. Exercise **retry, revocation and local permissions**. Failed and retried pairing must preserve existing bindings, edits and history. Retrying one claim grants device access once. Revoke one device and confirm its requests are refused while the other still reaches A. Keep Goblin ownership, device credentials and each device's microphone permission separate. Limit pairing authorization to the selected Goblin.

Trace these criteria to creation, binding and authorization paths in implementation. Inspect those boundaries in independent review. Retain QA evidence for two devices on A, independent B, retry and revocation. Document authorization and schema changes before implementation. Bring material privacy or migration trade-offs to the owner. Keep existing data intact.

The current [pairing storage](../packages/infrastructure/src/sqlite/chat.ts) clones the gateway's loop definition and binds the copy to a device. [#718](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/718) and [#685](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/685) track the gap to canonical-template creation and multiple devices accessing one selected Goblin. These criteria describe intended behaviour and require implementation and qualification evidence.

Carry this guidance into any successor AIDLC document and keep entry-point links current when consolidating the workflow.

## Gates

- `aidlc-ready`: the issue may enter this repository's agent-led development pipeline. Its approved behaviour is accepted through independent agent review, tests appropriate to the acceptance criteria and independent QA: tests through public methods that directly establish a criterion are sufficient for that criterion, and API, native-process or browser evidence is added where a criterion needs it. Use for bug fixes, maintainability, chores, backend work and ordinary testable feature and UI work.
- `human-in-the-loop`: the work is implemented, reviewed, tested and merged through the same agent gates, and in addition a human exercises the merged build afterwards and records what they observed. Reserve it for feature work with substantial ambiguity, or behaviour whose correctness agents cannot readily verify with confidence. A UI change does not qualify merely because it changes a screen; a missing or failing test, or a known defect, is engineering work, not a reason for the label. Before applying it, record on the issue the feature, the specific ambiguity or verification limit, what public-interface tests and other agent evidence establish, and a concrete post-merge human QA checklist with expected observations. The label does not require a human review before merge and waives no technical gate.
- `needs-plan-approval`: for architecture changes and cutovers. An agent posts a written plan as an issue comment. A human approves by replacing this label with `plan-approved` and adding `aidlc-ready`, keeping `human-in-the-loop` when it applies.
- `plan-approved`: set by a human only, after reviewing the written plan.

`aidlc-ready` describes delivery eligibility and `human-in-the-loop` describes a later human QA obligation, so the two may coexist; `needs-plan-approval` may be combined with either. Until 2026-10-21 this file described `human-in-the-loop` as a human review of the running product before merge, classified UI work under it as a whole and said it never combined with `aidlc-ready`. That wording was this repository's own metadata, not an owner requirement for objectively verifiable behaviour; the owner's clarification of 2026-10-21 (recorded in [#279](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/279)) supersedes it.

## Post-merge human QA

Every pull request for a `human-in-the-loop` issue carries a post-merge human QA checklist with expected observations and names an open tracking item (the issue itself or a linked QA item). The PR references that item as "Part of", never with a closing keyword, so the pipeline never closes it. After the merge a human exercises the merged build, records the commit or build, their observations and the outcome on the tracking item, and closes it. Human QA is tracked separately from implementation, review, agent QA, CI and merge, as one of: not required, pending merge, pending human QA, or completed with an evidence link. Agent evidence never completes the human step, and the human step never permits merging a known defect or bypassing a gate. A product decision that is needed to define correct behaviour goes to the owner as a concrete question with evidence, separately from post-merge QA.

A delivery batch may carry an additional pre-merge sign-off gate (for example, a designated independent review session that must approve each PR at an exact head). Such a gate is recorded in the batch's register under `docs/delivery/` and is separate from post-merge human QA.

## Parking markers

Two labels take an issue out of the queue; neither is a gate, and an issue carrying one has no gate label until a human unparks it.

- `backlog`: parked until further notice. Agents do not plan or implement it.
- `needs-refinement`: the problem itself still needs human-driven refinement in a working session with the owner before any plan or implementation.

## QA scope

- `qa:touched-systems`: enumerate every system the change touches, test each with positive and negative cases, and record pass/fail results with evidence in both the PR and issue.
- `qa:full-regression`: also retest the whole application end to end, covering positive and negative scenarios, and catalogue the results.

Name the QA agent in the issue body's Delivery section, not with a label.

Retain QA evidence under `docs/qa/` with repository-relative citations and preserve raw JSON, YAML and JavaScript/TypeScript bytes so recorded hashes remain valid; `.prettierignore` excludes those artifacts while QA Markdown remains formatted.

### QA packet files (#524)

- Reader-facing pages (READMEs, summaries, reading notes) are formatted `.md`, authored formatted before their hashes are sealed.
- An immutable Markdown original (a reviewer's, QA agent's or tool's report kept as evidence) is stored byte-for-byte as `<name>.md.txt`, with its SHA-256 in the packet manifest, and a formatted `.md` page summarizes or links it for readers. Prettier infers no parser for `.txt`, so `pnpm format` and `pnpm format:check` leave it untouched without an ignore rule. When the original contains CRLF line endings or trailing whitespace, give it a `-text -whitespace` entry in `.gitattributes`, as earlier packets do, so Git's `text=auto eol=lf` normalization cannot change the recorded bytes.
- A newly added Markdown file whose name, without its extension, ends in the word `original` (`original.md`, `report.original.md`, `review-original.md`, `QA original.md`; case-insensitive, after the start of the name, a space, `.`, `-` or `_`) is refused. Its name says it is an immutable original, while its Markdown extension exposes it to formatters. The rule judges only the file names of paths added since the base: historical paths, directory names such as `original-final-audit/` and other uses of the word, such as `original-hash-verification.md`, are unaffected.
- Historical QA artifacts keep their bytes and names: they are not renamed, reformatted or given new ignore rules.

Before publishing a packet, the delivery orchestrator runs `pnpm check:qa --base <base ref>` (for example `--base origin/main`) in the delivery checkout and resolves every failure. It selects the `docs/qa` paths changed from the merge base of that ref and `HEAD` to the working tree (committed, staged, unstaged and untracked; Git-ignored files excluded), checks their Markdown with the repository Prettier configuration even where an archive ignore rule hides it from `pnpm format:check`, retains opaque originals with their SHA-256, refuses new Markdown originals by the rule above, and fails on selected paths missing from a sparse checkout. It is read-only and local: it does not replace `pnpm format:check` or CI, which remain the full gates ([10 - Testing and quality](10-testing-and-quality.md#qa-packet-pre-publication-check-524)).

## Model routing

The triager sets one `impl:<model>` label and one `review:<model>` label. Use the following tiers, with xhigh reasoning:

| Tier | Model             | Use                         |
| ---- | ----------------- | --------------------------- |
| 1    | `gpt-6-luna`      | Mundane work                |
| 2    | `gpt-6.1-sol`     | Default work                |
| 3    | `claude-opus-5.5` | Harder work and sign-off    |
| 4    | `gpt-6-astra`     | Hardest work and escalation |

Whatever model family implements the change, the other family reviews it: OpenAI models are reviewed by Claude, and Claude is reviewed by an OpenAI model. If a worker cannot finish, escalate to the next tier.

## Types, areas, and milestones

Every issue has one type: `type:bug`, `type:feature`, `type:ui-polish`, `type:architecture`, `type:chore`, `type:research`, or `type:epic`. Area labels locate the affected part of the product: `area:web`, `area:editor`, `area:settings`, `area:api`, `area:engine`, `area:contracts`, `area:design-system`, `area:templates`, `area:integrations`, `area:installer`, or `area:harness`.

Milestones are `Pre-merge #151` for work that must land before the feature PR merges, `After merge: evaluate and stabilise` for product evaluation, the architecture sweep and the cutovers they require (this milestone blocks further feature work), and `Later` for queued and long-term work, with most items parked under `backlog`.

Epics carry `type:epic` and area labels only; pipelines ignore them. Each child issue starts its body with `Part of #<epic-number>`, and the epic lists its child issues.

## Development pipeline

An issue is picked up according to its gate label. The implementer named by its `impl:` label works in an isolated branch. The reviewer named by its `review:` label reviews the diff and comes from the opposite model family. A QA agent tests according to the `qa:` label and records results in the PR and the issue. `human-in-the-loop` issues additionally get human QA of the merged build, tracked as described above. `needs-plan-approval` issues get a human-approved plan before implementation. When a human QA step is required before an issue closes (by the label, or by the owner in a comment on the issue), its pull requests reference it as "Part of" rather than "Closes", the pipeline never closes it, and the human who exercised the merged build closes it with a comment saying what was checked.

The label names and this process are specific to this repository and are not used by the product's template loops, which users run against their own repositories with their own configurable trigger label and role models (tracked in [the AIDLC template loops epic on GitHub](https://github.com/Jacob-J-Thomas/GraphGoblin/issues?q=is%3Aissue%20label%3Atype%3Aepic%20label%3Aarea%3Atemplates)).

### Capped review route

Owner-confirmed standing rule (T9): formal adversarial reviews by the opposite model family, together with any applicable final audits, total at most three per pull request. A new head commit or a different reviewer never resets the count. A batch sign-off review counts within the same cap; the batch's register under `docs/delivery/` records what its sign-off requires.

At the cap there is no fourth scan. The delivery orchestrator fixes and reviews in-contract blockers itself, independent behaviour QA and the required CI on the current head must pass, and every finding and its disposition stays recorded; the pull request then merges under its existing authority. The cap waives no known blocker, approval, sign-off or plan gate and adds no new pre-merge human approval.

QA is not a review scan and sits outside the cap: after a fix it rechecks what the fix could change. Being outside the cap never justifies blind retries, and original evidence is never changed.

## Decision registers

Decision registers record architecture and product trade-offs only, never process choices. Record architecture trade-offs there far more often: test architecture and strategy, layer boundaries and how layers communicate, dependencies, and CI design, wherever a choice has genuine alternatives and consequences. Process choices, such as review routing, the review cap, sign-off overlays and QA procedure, belong in this workflow guide or in delivery records under `docs/delivery/`. Owner decisions and process records already in a register stay as historical records, and the standing gates they authorize remain in force.
