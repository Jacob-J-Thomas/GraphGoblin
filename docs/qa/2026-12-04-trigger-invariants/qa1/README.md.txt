# #801 original supplemental QA

**FAIL at `8b2f0cb493c1a67e69efbda895d3c0b6f54cc07f`: N1 security settings are lost on editor resume; three valid automatic paths succeed with invalid reply envelopes.**

Read [the baseline report](report.md.txt), [summary](summary.json), and `evidence/`. Original setup failures, corrected fixtures and product negatives are preserved. Screenshots show paused/remounted and resumed settings. Public output contains hashes of synthetic endpoint paths, with no raw hook token.

`reproduce.mjs` uses installed Node/Vite/tsx/Edge directly. Give it a clean isolated checkout at this head, a supported Node22 directory, a new output root outside the packet/checkout, and stage `build`, then `editor` or `backend`. Existing dependencies are required; no install occurs. The output guard preserves prior stage logs. No source overlay is needed. This entry point is syntax-checked; original executed commands are in the receipts.

The source checkout and heavy slot were released clean to the author. Corrected-head QA will be a separate packet. This is synthetic behavior evidence, not real-provider, owner, deployment or formal-review acceptance.
