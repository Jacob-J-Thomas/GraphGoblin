# #605 fixture-writer invariant — author evidence

Implementation candidate: [`e7e9f6eea746ad42621410c8ba5c2a181179e76e`](../../../apps/api/src/preflight-catalog.test.ts) on
`codex/605-fixture-writer-invariant`, based on `920cf13e136ca3b4232500a7962a3b060a59f872`.
The [packet manifest](manifest.json) binds the focused logs, negative-case record and exact source
patch.

## Change

`apps/api/src/preflight-catalog.test.ts` records the normalized filesystem path before every
fixture `openDatabase` call. Its `cli()` and `storeBytes()` test sinks reject a matching path with
the sink name and writer path. A source contract also rejects another infrastructure SQLite
import or another imported `openDatabase` binding, including a direct-writer bypass outside
`stagedStore`.

The byte-sensitivity test now writes committed WAL frames to a private source and copies its DB,
WAL and SHM files to the inspected destination while the writer remains open. The destination is
then snapshotted after the writer closes. Existing frame, DB-byte, WAL-byte, removal and truncation
assertions remain. The implementation changes only the test file, `docs/10-testing-and-quality.md`,
and `CHANGELOG.md`; it changes no production preflight or SQLite behavior.

## Author checks

On Node 22.23.4, the focused API file passed all 34 tests. API typecheck, API lint and Prettier
checks passed. The command output and exit records are in [`author/`](author/), with hashes in
`manifest.json`.

The first packet check passed but excluded the command logs because the repository ignores `*.log`.
I retained them as `.log.txt` and reran `check:qa`; the final run selected all 13 packet paths.

The first focused attempt was red because the new source contract expected two references to the
tracked writer import, while its import, parameter type and wrapper call make three. That assertion
was corrected to three and the full focused file then passed. The first attempt's observation is
recorded in [`author/negative-attempts.json`](author/negative-attempts.json); it was not retained as
a raw log.

The direct-writer negative cases exercise `storeBytes()` and `cli()` independently. Each verifies
rejection while the writer is open and again after close and the optional explicit-GC hook; the CLI case uses a
percent-encoded file URL. These are author tests, not independent QA.

## Remaining gates

Independent QA has a frozen plan separate from this packet. Its full positive and negative matrix,
the nine mutation cases, API coverage, current-target CI, opposite-family review and final audit
remain unrun here. This packet makes no independent QA, CI, review, merge, owner-acceptance or
deployment claim.
