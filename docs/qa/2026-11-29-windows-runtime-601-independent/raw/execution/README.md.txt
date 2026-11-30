# Independent #601 behavioral QA

Bounded WMI and history-test work passed at source `418e6f81373de4af7bf3b0aec25191279ee5b1b8` against QA target `c910c30f1cc91b7c52915bc4c25d9e45d4853fa4`.

- [Immutable report](report.md.txt): observations, scope, limits and cleanup.
- [Manifest](manifest.json): provenance, adaptations and source hashes.
- [Primary identity results](identity-results.json), [shape/guard results](identity-shape-results.json), and [own-identity failure result](identity-self-failure-results.json): 41 passed scenarios.
- [History results](history-results.json): three independent scenarios passed with 1,000 real users.
- [Focused candidate test](focused-history.vitest.json): one passed test; 24 skipped by filter.
- [Cleanup receipt](cleanup-receipt.json): exact temporary root removed after fixture archive.
- [Packet checksums](SHA256SUMS.txt): immutable file hashes.

Libsql remains **INCONCLUSIVE and open** under #601. Current-main CI, integration, formal review, signed merge, owner acceptance and deployment remain separate.
