# #615 integrated QA and browser correction

## Integrated fake HTTP QA

At exact candidate `a84f0ae2b7b6e0ebad765408e3ff78ea45f01d08`, independent behavior QA passed all 26 existing public HTTP cases. The [QA report](independent/qa-report.md.txt), [original 10-file manifest](independent/manifest.json), and [publication manifest](manifest.json) bind the copied packet and supplemental records. The ten original files were verified byte-for-byte against their source manifest before and after copying. Scratch databases and transcript directories were excluded.

The HTTP driver used fake inference and decision ports. It did not invoke a native provider or native Claude adapter; this packet makes no native Claude readiness or entitlement claim. The earlier [catalog QA](../2026-11-29-615-catalog/README.md), [HTTP QA and API correction](../2026-11-29-615-http/README.md), and [#619 readiness evidence](../2026-11-29-619-claude-readiness/README.md) remain separate records.

## Browser CI and bounded correction

CI run `46335047860`, browser job `141573333065`, ran at `0243bee124d2b8fea40683d7be98a32486bfc6d1`: 537 passed, four failed, and one declared `LIVE` case was skipped. The non-browser jobs, including coverage, passed. All four browser failures waited for the removed `GPT-5.5` Settings readiness text in the dark/light viewport and coarse-pointer matrices; they did not identify an application behavior regression.

Source commit `4701f550e638a691e8ac14a26249204e903d29a7` changed only those two fresh-catalog readiness markers in [`responsive.spec.ts`](../../../apps/web/e2e/responsive.spec.ts) to the admitted seeded `GPT-6.2 Sol`. The focused rerun passed all four dark/light viewport and coarse-pointer cases. [Browser run output](independent/ci/615-ci-browser-141573333065.log), [focused responsive output](independent/author/615-responsive-focused.log), and its [exit marker](independent/author/615-responsive-focused.exit.txt) preserve the separate results. Scoped [typecheck](independent/author/615-responsive-typecheck.log), [ESLint output](independent/author/615-responsive-eslint.log) and [exit marker](independent/author/615-responsive-eslint.exit.txt), and [Prettier output](independent/author/615-responsive-prettier.log) and [exit marker](independent/author/615-responsive-prettier.exit.txt) are included.

The initial integration formatting attempt failed because it passed `.gitattributes` to Prettier, which has no parser for that file. The [original failure](independent/author/615-integration-format.log), [corrected Markdown formatting output](independent/author/615-integration-format-markdown.log), and [generated-doc check](independent/author/615-integration-check-docs.log) are retained. No product source changed in this evidence update.

Full current-head CI, opposite-family review, the #619 exact-target audit, merge, owner acceptance, and deployment remain separate gates. The 26-case fake HTTP result and focused four-case browser rerun do not substitute for those gates.
