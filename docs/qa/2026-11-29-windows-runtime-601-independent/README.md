# Issue 601: independent QA publication

Independent behavioral QA **passed the bounded WMI/history slice** at source
`418e6f81373de4af7bf3b0aec25191279ee5b1b8` against historical QA target
`c910c30f1cc91b7c52915bc4c25d9e45d4853fa4`. The author metadata successor
`c79f6531353186ec70fc5a0161b72d1c7d3ef11d` has the same exact blobs for all six authored
source/test/doc paths. This append-only publication changes no runtime or test code.

The separate QA agent froze its plan before candidate access. Its report records 35 primary
ownership/identity scenarios, five supplemental shape/guard scenarios, one own-identity failure
scenario and three independent history scenarios passing. The history fixtures retained 1,000
real repository creates, finalizations and workspace registrations, and fetched every retained ID
after cleanup. One focused candidate test passed; 24 cases were omitted by its name filter.

Libsql remains **INCONCLUSIVE and open under #601**. This QA does not establish test-only crash
reachability, current-main integration, coverage, formal review, merge approval, owner acceptance
or deployment. The QA report explicitly identifies `920cf13e136ca3b4232500a7962a3b060a59f872`
as known newer main that it did not execute. Current integration evidence is recorded separately
in the delivery receipt; the historical target and timestamps below are unchanged.

## Immutable originals

- [Original QA report](raw/execution/report.md.txt), SHA-256
  `4b43c35a3e05f2f3435627f5ca95c6644c8881dbebd3342d3ceec6472334f6e0`.
- [Original execution manifest](raw/execution/manifest.json), SHA-256
  `946cc8cc7a07340bdcdca623f7d24717e760ff0430e55169063a4eb51ba1d94c`.
- [Frozen acceptance plan](raw/plan/acceptance-plan.md.txt), SHA-256
  `6cd5f7bb449c741e2dca2624cf46f2c453ae56739f4d119362e02ae2869d9526`.
- [Plan provenance](raw/plan/provenance.json) retains the pre-candidate baseline and freeze time.
- [Execution provenance](raw/execution/execution-provenance.json) retains the exact executed
  candidate, historical target, toolchain and candidate-access time.
- [Original plan checksums](raw/plan/SHA256SUMS.txt) bind 27 entries;
  [original execution checksums](raw/execution/SHA256SUMS.txt) bind 36 entries.

## Copy and byte verification

The [copy mapping](copy-mapping.json) records every source-relative and destination-relative name,
size and SHA-256. It copies 28 plan files and 37 execution files, including the checksum lists,
for **65 original files**. All original checksum entries were verified before copying, and every
copy was verified afterwards. Copied Markdown is named `.md.txt` without changing its bytes,
including source snapshots and the original QA README. The checksum lists retain their original
names; use the mapping for the publication paths.

No live fixture directory, junction or symlink was copied or traversed. The sealed fixture ZIP is
retained opaquely and was never extracted. Its original archive and cleanup receipt remain
historical QA evidence. The new publication script/receipt under `raw/publication/` are distinct
mechanical-copy provenance. This formatted page is a new reader; no original report, manifest,
plan, source snapshot or author/diagnosis artifact was rewritten. Packet-local attributes retain
all opaque raw bytes, and `MANIFEST.json` seals the publication inventory.

No native/test replay or formal scan occurred while publishing this packet. Independent review,
current-target CI and package coverage remain separate delivery gates. The coordinator must run
its own `check:qa` before publication. Nothing in this packet closes issue 601 or authorizes a push,
merge, installation or deployment.
