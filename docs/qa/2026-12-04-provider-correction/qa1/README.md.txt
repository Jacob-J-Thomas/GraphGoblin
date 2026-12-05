# Independent targeted QA for #712 correction 2

**PASS on local candidate `9aaf17d12f4747d6e90f170837e683ba41108bc9`.** B1 and the adjacent correction scope are supported by the retained evidence. The existing PR #803 remains at its earlier head; this packet is prepared for the coordinator's clean replacement publication. This QA adds no formal scan and does not reset the recorded 1-of-3 review usage.

| Check | Result |
| --- | --- |
| Requested static suite, Node 22.23.4 | **81/81 pass** |
| Independent positive, negative and evidence controls | **12/12 pass** |
| Full proposed publication path privacy scan | **51/51 paths pass** |
| Preserved private originals | **17/17 hashes match** |
| Existing published QA dossier | **Unchanged; all 22 manifest hashes match** |

**B1:** independent checks find exact `--setting-sources` declarations in both retained Claude root and agents help. The README, ADR and unresolved list now agree. Parser acceptance, safe-mode interaction and runtime/session effects remain unqualified. Negative controls remove declarations while retaining prose mentions and reject suffix/wrong-section lookalikes.

**Adjacent notes:** restricted-mode help, plugin component details, hook-trust bypass and the experimental skill-discovery switch are recorded without invocation. Schema descriptions and goal-method declarations match their retained original files. Repository excerpts match their exact source bytes/line ranges; SDK 0.160.0 evidence is explicitly a type declaration, and the code-mode-host execution report remains historical. ADR-0094/0095 are recognized as accepted, while ADR-0096 remains proposed. The delivery notes explicitly distinguish local research tests from hosted CI and distinguish historical document bindings from the new correction seal.

**Privacy and preservation:** every candidate path relative to the integration base was scanned, including the delivery record, harness guide, historical metadata projections, all TAP files and the complete QA dossier. Raw and decoded JSON strings were checked for drive paths, retained private executable/profile components, machine-host patterns and credential-like markers; no matches were found. The public capture exactly reproduces the portable projection of the unchanged private original, with valid projected stream hashes. Historical public metadata is a labeled projection; original bytes and digests remain private. This is a current-file check: prior Git history is not scrubbed by a correction commit. Keep those prior objects out of the clean replacement branch as the coordinator plans.

Evidence: [81-test output](static-81.tap.txt), [independent results and candidate file hashes](results.json), [read-only verifier](verify.mjs). `SHA256SUMS.json` seals this packet. To reproduce from the candidate root, run `node --test docs/research/2026-12-04-harness-controls/static-discovery.test.mjs` and `node <packet>/verify.mjs <preserved-original-directory>` with Node 22.23.4. The verifier emits only public-safe paths, hashes and dispositions.

No provider command, account/authentication operation, network request, owner-setting access or production edit occurred. The collector and source-coverage network helper were inspected but never run. New-head CI, the formal targeted recheck, the final audit and clean-branch publication remain coordinator gates. No runtime qualification, policy adoption, issue closure or deployment is implied.
