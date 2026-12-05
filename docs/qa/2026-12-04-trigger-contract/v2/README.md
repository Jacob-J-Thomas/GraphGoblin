# #717 QA evidence

The corrected candidate `5ff050b43a61e180ec99ba89fd75e9a7407f9089` passes all five affected browser scenarios and the independent native Event completion check: **6/6, no retries, skips or flaky outcomes**. The old option-list failures are resolved for this head.

The v1 candidate retains 354 passing non-browser tests, two passing existing browser cases, two failing existing browser cases, and two passing independent browser scenarios. Its initial QA matcher error and setup failures remain recorded. Those non-browser tests were not rerun for the correction, which changes only one browser spec; all 41 original source bindings and 87 v1 packet files were verified unchanged.

Read `results.json` for exact corrected-head outcomes and `native-event-observation.json` for the admitted payload/source and completed synthetic run. The `screenshots/` directory shows inactive, invalid, configured and completed states. `reproduce.mjs` runs the six cases in an isolated checkout using the explicit allowlist and a new evidence directory.

`publication-selection.json` lists the reduced PR selection, original hashes and destination names. In that selection, the v1 and v2 QA reports are retained byte-for-byte as `report.original.md.txt`, following the repository's immutable-original policy. This README is the formatted entry point. Full manifests remain archival records rather than claims that the reduced set includes every archival file.

No owner environment, live providers, full coverage, current-target CI, formal review or post-merge owner acceptance is claimed. The test checkout was released clean and the temporary QA spec removed.
