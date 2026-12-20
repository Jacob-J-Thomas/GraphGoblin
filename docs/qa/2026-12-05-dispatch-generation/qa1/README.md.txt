# #707 same-hold and cross-Continue QA supplement

Read [REPORT.md](REPORT.md) first. Candidate `1c1f01407cdc649f2931841201a891a1098e0045` is **nonpassing for the remaining cross-Continue control**. Its same-hold diagnostic correction passes. No effect on an already admitted active native run was observed.

- `outcome.json` records source identity, counts, isolated execution, lock hashes and cleanup.
- `evidence/parent/` preserves the original same-hold adverse result.
- `evidence/corrected/` preserves all five independent observations and the remaining failing assertion, plus the passing existing FIFO cases.
- `scripts/qa-held-diagnostic.test.ts` and `scripts/vitest.config.mjs` retain the independent controls and exact workspace-source resolution. The parent spec is separately retained; its unexecuted active-run helper used a method name corrected before that control's first execution. No behavioral assertion changed.
- `source/` contains exact parent/corrected SQL subjects.
- `derivative-map.json` maps redacted derivatives to unchanged local raw hashes. `files.json` seals this packet. No archives or prior evidence were replaced.

To reproduce in a separately authorized disposable fixture, extract the candidate's contracts, domain, engine, infrastructure and tooling sources and manifests. Use already installed, matching dependencies read-only; do not install. Place the independent spec beside the SQLite sources and the configuration/runner beside the extracted `source/` root. Resolve workspace packages to extracted TypeScript, use the fork pool with one worker and `--expose-gc`, and retain the allowlisted private environment and network guard. The published runner contains redacted platform/path values; supply verified private system/profile paths before execution. The parent control overlays only the parent SQL and selects `same hold keeps the first refusal`; the corrected control restores exact candidate SQL and selects `QA held-diagnostic|durable conversation FIFO`. Never execute changed SQL through old dist artifacts.

No new runtime execution is authorized by this packet. Existing owner, provider, media, port, heavy-slot and formal-review boundaries remain applicable.
