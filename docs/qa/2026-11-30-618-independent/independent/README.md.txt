# #618 independent QA

PASS for execution head `88dce25a64b2339e85aeab4b6e0f6f41582b2106` against target `c910c30f1cc91b7c52915bc4c25d9e45d4853fa4`. Runtime evidence applies to unchanged source blobs at metadata successor `7e6710b9da1e1723812dfafdb9ce147c6df87ad5`; that successor was independently compared, not executed again.

- [Immutable QA report](qa-original.md.txt)
- [Frozen plan](sources/acceptance-plan.frozen.md), SHA-256 `d170653e17844c7705b6fa441bd0689668827d466c6bc84f7979e1ea12bb9927`
- [Source/build binding](source-build-binding.json)
- [Successor preservation](successor-rebind.json)
- [Independent first results](raw/results-first.json)
- [Distinct supplemental first results](raw/supplemental-results-first.json)
- [Focused regression output](raw/focused-regressions-first.log): 197/197 tests across five files
- [Packet manifest](manifest.json)

The independent cases cover complete publication, no-clobber native fallback, fault cleanup, ambiguity retention, guarded live/dead/unknown recovery, directory/database exclusivity and read-only helper behavior. Three absent-directory races, one dead-owner race and one shared-database race each admitted exactly one of five native Windows contenders.

Link refusal was simulated on NTFS; the Windows move itself was real. Physical FAT/exFAT/network, native Mac and positive Unix attestation are not claimed. Arbitrary unreadable legacy ownership still lacks independent no-holder proof and remains refused safely; automatic recovery of those bytes is not claimed. CI, formal review, final audit, owner acceptance and deployment remain separate gates.

Raw logs, initial drivers, process events, failure-cleanup observations and byte inventories are preserved. This packet reports no acceptance or driver failure and uses no retry-to-green. Live scratch fixture directories remain local; their sealed inventories retain all physical file bytes without requiring publication of junctions.
