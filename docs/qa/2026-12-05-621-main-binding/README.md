# #621 evidence applicability after inspector main merge

The earlier bounded #621 evidence applies by unchanged feature source and fixtures to candidate **3b83dc103181bea1b02788053b842a73673f7718**, tree **960ea8383d2065476afdb1ff1a743143ffb31e5b**. This is an independent source/evidence binding, dated December 5, 2026. **No new product test, build or formal scan was run.** The review budget remains 0/3.

## Composition and preserved evidence

The checkout was clean at admission. Its exact parents are evidence commit **b84f29043c87e492e9be407de2cf272616fb63dc** and new main **0d7a7dd90aedf2106afacbd0f047a06d5a1d9ccc**. Their merge base is **99385462bb313882f4eda5d326e3c907705bc2a7**. An independent `git merge-tree --write-tree` produced the candidate's exact tree without conflicts. The first parent adds only the #621 QA packet to the tested source; every path brought in by main matches that parent's blob exactly. No authored conflict resolution or product change was needed.

All eight #621 paths match the tested candidate **020c84091b65f6c0619956f52ef65cc1cc59782f** / tree **0dcef9936844a3064d210da77feb3c67788e3a44**: six production/test files and the two changed documentation files. Sixteen supporting objects also match, including the entire editor, components, API, forms, app, styles and library subtrees, API application, packages, tooling, patches, browser fixtures and server setup. Sixty-three configuration/manifest blobs match; lockfile and installed dependency metadata hashes equal the original isolated copied installation. No configuration rewrite or dependency install occurred.

All **20** files in `docs/qa/2026-12-05-621-effort/` — 19 payloads plus its manifest — are byte-identical across the original local packet, the evidence commit, the candidate commit and the current checkout. The earlier packet remains sealed:

- Manifest SHA-256: `91a3b5b0a4590dac684c644c438b5875c340da74e5aeeacd4687aa5edb6893ac`.
- Formatted README and immutable report SHA-256: `4097cc19b70f0a611a78012857a7a7a4b1c187d680d6d2f419fca2bded0dd82c`.

## Applicability and limits

The earlier **26 component and 5 Edge browser passes, zero retries**, were actually executed at `020c8409`. They establish real HTTP 400 inference/LLM refusal shapes, actionable page causes, visible focused Effort fields, preserved unsaved values, accepted xhigh save/publish, and stale/mixed/general error controls. Those feature inputs and controlled API/browser fixtures are unchanged here, so no relevant delta warrants repeating those tests solely for this merge. This is source-based applicability, not a claim that those tests executed on `3b83dc10`.

Main changed `RunControls.tsx`, five inspector test files, `docs/09-frontend-and-pwa.md`, and the #620 QA archives. The inspector production change alters the whole web build input. The 56 local assets still equal the earlier build; they are **earlier build artifacts, not a fresh build of the current whole candidate**. Current-tree build/CI and exact-head review remain separate gates. This supplement does not certify the incoming inspector behavior anew or imply release, owner acceptance or deployment.

The original December 3 packet at evidence tip `27730ad3b7a9fb4e7bf581b90a86db321dfdbdc5` tested the earlier combined `1c27ced8505e1389786ebb92f180aa31aacf49a8`. Its twelve payload hashes and the older projected report were already verified in the fresh packet. They remain historical attribution; their counts are not additional current passes. The precise source and historical limits in the fresh packet remain in force.

The applicable changed-file gate is `pnpm check:qa --base 0d7a7dd90aedf2106afacbd0f047a06d5a1d9ccc`; its final execution receipt accompanies delivery after this supplemental packet is copied into the checkout. No general product test suite is being rerun. Node 22.23.4 and pnpm 12.8.1 use the existing isolated copied dependency installation, with offline mode and the global virtual store disabled.

A first read-only evidence script used the nonexistent shorthand subtree `apps/web/src/ui` and stopped. The actual source/import inventory identified `apps/web/src/components/ui`; comparison then covered the entire components subtree and the other supporting objects above. The original script and disposition are retained privately. No source mismatch, product failure, test repair or product rerun resulted.

## Evidence

- [Immutable source/tree and byte comparisons](facts.json).
- [Mechanical merge-tree result](merge-tree.original.txt).
- [Earlier fresh QA packet](../2026-12-05-621-effort/README.md).
- [Earlier measured cases and responses](../2026-12-05-621-effort/fresh-results.json).

This packet is a supplemental applicability record. Its own manifest seals the formatted reader, immutable report and facts; it does not modify the earlier evidence packet.
