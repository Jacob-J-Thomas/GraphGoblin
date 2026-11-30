# Guarded-update reporter controls — #665

Frozen source: `ac2fc3cd573d92673cca551fcac2bdd781aae8d2`; base:
`1e5d71515c6c1b5456276fcba897bd0df3defec3`. Only the existing Playwright PWA
specification changes. The added control forces a rejecting secondary reporter
and oversized cleanup diagnostic, preserving the original body error and limiting
both diagnostic outputs. Production behavior and #555's remaining product diagnosis
are separate.

## Verification

- [Author evidence](author/implementation-evidence.md.txt) records scoped checks,
  one selected case and a later five-case run. Initial lint/typecheck/direct-build
  failures remain explicit; the first typecheck diagnostic is a transcription
  because its raw capture was overwritten. Successful commands are not substituted
  for that missing raw output.
- [Independent QA](independent/qa-report.md.txt) passed all five frozen controls,
  zero retries, through the repository harness and public Playwright reporter.
  Two separate test-only mutations failed at the intended assertions: removing
  the cap exposed 7,315 characters; removing the reporter catch replaced the
  original error. Those expected failures demonstrate control sensitivity.
- [Source/build bindings](independent/source-build-binding.json),
  [public observations](independent/observations.json), complete raw reports,
  exact mutant diffs and their trace ZIPs are retained with hashes. Temporary
  bindings were removed and the independent checkout was clean.

The actual author checkout was `G:/gg-665/GraphGoblin`. An earlier coordinator
message supplied a nonexistent `G:/ggq/gg-665/GraphGoblin` path to QA; it failed
before execution and was corrected after verifying the actual location and hash.
No checkout was moved. Original author and QA reports are preserved as written.
[Author copy mapping](author-copy-mapping.json) identifies immutable Markdown
reports renamed with a `.md.txt` suffix while preserving their bytes.

Current CI, actual opposite-family review and fresh Astra MAX final audit are
pending at publication (formal scans 0/3). Engineering delivery is not merged;
owner acceptance is not required for these test controls; deployment is not
authorized or performed. No provider or native device was used.
