# #667 diagnostic QA applicability

The preserved 117/117 focused cases, six pure-helper controls and 16 earlier container cleanup cases support the bounded nested-cleanup diagnostic contract at source `98d1fc230341b92c1357877ba83ee2fe238ccb7f`, tree `bc1a15ad6d253b61c9066495f34acb68c0338465`. These are historical executions at the subjects below; this packet does not rename them as current-head runs.

The current source carries only the exact previously tested staging-path oracle correction under `667-STAGING-1`. Production diagnostics and the five historical manifest source files are unchanged from the corrected tested source. [Current applicability](APPLICABILITY.md) explains the source binding and remaining limits.

| Evidence                        | Actual subject                             | Result                                                                                |
| ------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------- |
| Initial focused run             | `7e6429cff1125eca781eaa2ef239b79869f40cfe` | 107 passed, one failed; public-file expectation contradicted accepted private staging |
| Corrected focused run           | `439a3ae4587d61867a1db5152eace9d460860056` | 117/117 passed                                                                        |
| Earlier container cleanup cases | Initial integrated subject                 | 16 passed; unchanged cases and cleanup behavior                                       |
| Pure diagnostic helpers         | Corrected subject                          | Six passed; first harness oracle failure preserved                                    |

Current offline dependency setup, API typecheck/lint, changed-source formatting, layer/decision/dependency checks and the object-backed equivalent diagram guard passed. The original filesystem diagram CLI sparse-checkout failure remains retained. See [local gates](local-gates.json). The prepublication packet gate is recorded separately after sealing. No production or test edits, new product behavior, native qualification, formal review, publication, merge, deployment or owner acceptance occurred in this applicability lane. The formal scan budget remains 0/3.

Read the [immutable functional report](historical-packet/FUNCTIONAL-QA.md.txt), [original staged packet](historical-packet/README.md), [source binding](source-binding.json) and [historical payload map](historical-evidence-map.json). The original historical subpacket retains every byte. Additional artifacts are redacted derivatives, byte-preserved copies or explicitly omitted private receipts as recorded below. The [public payload manifest](MANIFEST.json) seals the files after reader formatting. Current full-checkout hosted CI remains required.

## Publication privacy correction — derivative v2

This is a new publication derivative of the sealed, unmodified source packet. No product/test run, gate, review or CI was repeated for this privacy correction, and no source or index was changed. The historical 107-pass/1-failure run, corrected 117/117, six helper controls, sixteen earlier container cases and unresolved Windows teardown limit are unchanged.

The seven-file `historical-packet/` subpacket and its manifest are byte-preserved. Necessary log copies replace private machine roots with neutral repository/work/temp labels; current gate logs use `.log.txt` so normal staging includes them. Private command, environment-helper and cache-copy receipts are omitted. [Allowlisted command summaries](gate-command-summaries.json) and the existing structured outcomes retain the exact commands' relevant settings, timing, exits and warnings without account paths. Environment summaries disclose their omitted detail and original hashes.

[PUBLICATION-DERIVATIVES.json](PUBLICATION-DERIVATIVES.json) inventories every source file, its original SHA-256, its public counterpart and SHA-256, or the reason it was omitted. It also identifies new wrapper artifacts. Original hashes refer to untouched originals; derivatives do not masquerade as those original bytes. The retained first helper failure is now clearly a redacted derivative, with its assertion and exit result preserved. The entire original source packet remains private and unchanged. The delivery orchestrator must replace only the old uncommitted packet and verify staged bytes against this new manifest before any publication.
