# #717 targeted independent QA v3

**Targeted behavior passes** at `233b0afcc14242e808c0211c1b2541806c0dc1bc`, after correction `d73edecd738b799c8446029130f44c27eb1cb906` and integration of `4c37c4cb5fc7d73a89830bdaa06bfc8c4f44e93a`.

- 99 distinct collected component cases pass: 66 initially, then 33 in the explicitly authorized unstarted-file recovery.
- The authorized fresh browser batch passes 6/6, with unchanged startup budgets and no per-test retries.
- Both generated interfaces regenerate byte-for-byte. Thirteen runtime controls and seven positive/six negative generated-type controls pass.
- The original hosted failures, initial worker startup failure, initial browser startup failure and two unchanged generic matcher limitations remain recorded.

Read [the immutable QA report](report.md.txt) and [machine-readable results](results.json). `logs/` contains safe outputs and failure evidence; `screenshots/` contains disposable fixture states. The packet does not claim full coverage, current-target CI, formal review, native microphone/platform qualification or owner acceptance. The heavy slot was released directly to `qa_launch_identity` after clean checkout and process checks.

For reproduction, copy this packet outside the checkout. `run-stage.mjs` takes an isolated checkout, supported Node 22 directory, standalone pnpm executable and stage name. Existing offline dependencies are required. The `light`, `build`, `interfaces` and `interface-controls` stages write only to sibling private evidence. For `related`/`dialog-recovery`/`browser`/`browser-recovery`, first copy the two `.txt` test scripts into `apps/web/src/forms/qa717-union-independent.test.tsx` and `apps/web/e2e/qa717-union-independent.spec.ts`, refusing existing files, and remove them after hash verification. Preserve failed stage outputs; the runner refuses to overwrite them. Heavy execution requires the orchestrator's slot.
