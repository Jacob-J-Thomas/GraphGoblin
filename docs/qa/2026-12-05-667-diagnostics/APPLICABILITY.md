# #667 current source and historical QA

This is independent applicability and environment verification, outside formal adversarial review. The accepted ticket requires safe closed probe labels and vetted codes in the existing one-line startup cleanup summary, plus a combined-fault test. It retains the primary failure and causal evidence and excludes secondary error messages and probe paths. Existing retained-ownership path reporting remains escaped under its separate contract.

## Exact source

- Current source: `98d1fc230341b92c1357877ba83ee2fe238ccb7f`, tree `bc1a15ad6d253b61c9066495f34acb68c0338465`.
- Parent: mechanical integration `1ff3b7579a295e8dd1eba42a3b39b6ec04cb58a4`, combining published #667 `5b7f63b741e0ac68482d0902cacb5ca1d480734d` and signed main `0d7a7dd90aedf2106afacbd0f047a06d5a1d9ccc`.
- Historical corrected execution: `439a3ae4587d61867a1db5152eace9d460860056`, against then-signed main `e178169e10d42517218967c53ebecd597bd66780`.
- Historical staged QA packet: `d932f0aa47cd461a3cd20f85e482ae672a749674`. Its original seven files are preserved under [historical-packet](historical-packet/README.md).

The [source binding](source-binding.json) verifies the five historical source SHA-256 values and 22 additional relevant modules and configurations. The combined-fault test, lock implementation, cleanup formatter, shell-failure tests and container-cleanup tests match the corrected historical source. The lockfile, API package/scripts, Vitest configuration and lock/publication/rendering implementations are unchanged.

The current combined-fault test is the exact corrected blob `e7353d82`; the preceding integration had the exact formerly failed preimage. The [retained patch](staging-correction.patch) is the nine-line original-ticket reconciliation admitted before application. It captures the private staging artifact, asserts its retained bytes and explicitly verifies the public lock is absent. No production behavior changed.

## Applicability and limits

The historical focused result establishes primary/cause identity, cleanup order, safe probe projection and codes, secondary-message exclusion, private retained bytes, one guard-removal attempt, guard contents and read-only held state. Six pure-helper controls independently cover valid code boundaries, UNKNOWN fallback, ordinary text, ordered probes, diagnostic classification, flattening/identity, ordinary aggregate handling and display controls. Sixteen container cases establish the earlier controlled setup-failure cleanup matrix.

Signed main adds configuration provenance used by launch identity and unrelated chat, voice, auth, trigger and schema behavior. The new provenance accompanies the same resolved cleanup fixture fields and is not consumed by the cleanup projections or pure diagnostic helpers. The unchanged container cleanup implementations remain applicable to the controlled early-failure cases. This bounded transfer does not requalify the broader changed application graph or assert a new current-head native result. Repeating already-proven tests without a relevant acceptance delta was deliberately avoided.

The initial 107/1 result remains adverse evidence: its public-lock residue oracle was incompatible with accepted #618 atomic publication. The [redacted derivative of the first helper failure](historical-helper/functional-controls-v1.log.txt) preserves the assertion and result, with local stack-trace roots replaced: its expectation omitted ordinary `util.inspect(primary)` output for the enumerable code. The corrected helper and original harness source are byte-preserved. The [historical manifest map](historical-evidence-map.json) distinguishes original hashes from the redacted log derivative.

The Windows baseline/candidate recursive fixture teardown timeout remains unproved and unresolved. Its original assertions and deadline remain required. This packet neither assigns a product/libsql cause nor fixes #777. The [older static applicability report](historical-helper/projected-applicability.md.txt) is retained as history, with its projected subject kept distinct from this candidate.

Current API typecheck/lint, changed-source formatting, layer and decision checks, and the dependency guard passed. The dependency guard retains four no-orphans warnings with zero errors. The filesystem diagram CLI stopped because sparse Markdown was unavailable; the separately authorized object-backed equivalent passed for the exact HEAD inventory using the same unchanged pure helper, with 10 diagrams, 1,995 Markdown documents and no problems. This is not a successful filesystem CLI result. Hosted full-checkout standard CI remains required before review.

The first offline install failed because its private metadata mirror lacked `@adobe/css-tools`. Under `667-ENV-1`, only hash-verified public-registry metadata and policy files were copied from another current-chat private cache; an explicit private cache then enabled the offline frozen, ignore-scripts, copy install with 857 reused packages and zero downloads. The first dependency verifier also failed on its own YAML assumption; its v1 script remains in the private source packet and its observation is retained publicly, and the corrected JSON-aware verifier found 33,585 regular files and 2,942 internal links, with no external, broken or hardlinked files. There was no policy bypass, source edit, reinstall after verifier repair or blind retry. [Local gate records](local-gates.json) distinguish these environment failures from the historical functional results. The delivery orchestrator records `check:qa` against signed main after the packet is sealed.

No live application, device, provider, owner data store, new service, formal review or publication is authorized by this packet. Required routed Opus review, independent final audit, current hosted CI and signed integration remain separate. Formal review use remains 0/3.

This v2 document is a publication derivative: links and privacy attribution were updated without changing the evidence conclusions, counts, subjects or limits. No product, gate or test re-execution occurred during redaction. See [the per-file original/derivative map](PUBLICATION-DERIVATIVES.json).
