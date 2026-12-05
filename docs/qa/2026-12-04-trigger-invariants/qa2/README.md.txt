# #801 corrected supplemental QA

**PASS at `9a1d50ee430a08d262a13c8eb669ddfb156c07cd`: 12 native API/SQLite cases and 3 isolated Edge cases, with no retries.**

Read [report.md.txt](report.md.txt), [summary.json](summary.json), and [source-proof.json](source-proof.json). Logs, receipts, structured results and five screenshots are in `evidence/`. Screenshots show the visible security controls; exact API comparisons also cover fields below the viewport. `MANIFEST.json` lists SHA-256 hashes and byte counts.

## Reproduce

Use Windows, a clean isolated checkout at the exact head, installed supported Node 22, and the already-installed checkout dependencies and Edge. No installer or package manager is invoked. `reproduce.mjs` is the entry point actually used for this run. Supply absolute paths through your own variables:

```powershell
& $Node "$Packet/reproduce.mjs" $Checkout (Split-Path $Node) $NewOutput all
```

`$NewOutput` must be a fresh directory outside the packet and checkout. Individual stages `build`, `editor` and `backend` are also available; editor requires the build from the same output root. Existing stage logs are refused. The runner creates a child environment allowlist with LIVE=0 and isolated home/temp, builds privately with installed Vite, and uses installed tsx and Edge directly. Browser requests are limited to the ephemeral fixture origin. Private output may contain machine paths and must not be published; sanitized public output is separate. No actual webhook is called and no credential is supplied.

## Preserve the original negative

Keep the sibling `qa801-opus-original-8b2f0cb493` packet with this packet. Its manifest hash is recorded in `original-preservation.json`; all 33 listed files were independently verified unchanged. Its N1 settings loss, three successful malformed envelope paths and setup failures remain historical evidence. Both packets are self-contained except for the indicated checkout and installed dependencies; no owner profile or live service is required.

This targeted QA does not replace earlier #717 evidence, formal review, current-target CI, owner acceptance or deployment. No product source or Git index was changed. The source checkout and heavy slot were released clean with scoped process count zero.
