# Model catalog HTTP QA and CI correction — #615

Independent QA agent `qa_619` (GPT-6.1 Sol, xhigh) passed 26 public HTTP behavior
cases at corrected candidate `b5c50331a6f2957c30333c9d3a5c43f98bb42faf`, using a
separate checkout and Node 22.23.4. The [original report](independent/qa-report.md.txt),
[driver](independent/http-supplement.mjs), [raw observations](independent/http-supplement-evidence.json),
[compiled/source binding](independent/compiled-binding.json) and
[SHA-256 manifest](independent/manifest.json) retain the exact evidence.

The public catalog offers enabled GPT-6.2 Sol/Astra with low through max and no
none/ultra. Eight authored inference/decision cases and four owner-default cases
reached only injected public fake ports with the exact model/effort. Unsupported
efforts were refused before any fake call; invalid settings writes preserved the
previous settings. Fresh catalogs lacked GPT-5.5. An explicitly stored disabled
GPT-5.5 row and authored draft survived API restart, with publication correctly
refused while the model remained disabled. App/container cleanup completed.
No native/provider inference, owner store or running owner app was involved.

The earlier [four SQLite/manual-SQL scenarios](../2026-11-29-615-catalog/README.md)
remain unchanged. This supplement adds HTTP/catalog/defaults/loop admission and
restart evidence; it does not claim provider availability or owner acceptance.

## Preserved CI failure and bounded correction

Initial CI run `46331569663` failed 28 API tests in six files that implicitly
depended on the removed GPT-5.5 seed or gave new GPT-6.2 entries older effort
expectations. The [original coverage job log](ci/615-ci-coverage-141562363760.log)
is preserved. Its remaining browser run was cancelled after the known failure
and correction; it is incomplete, not a pass.

Commit `b5c50331a6f2957c30333c9d3a5c43f98bb42faf` changes eight test fixtures only.
Current default cases now use GPT-6.2. Tests about stored legacy GPT-5.5 behavior
explicitly insert that row and retain their negative assertions. Production
behavior is unchanged from implementation `092edf8ba1d2aa35d8ee639ec2a3ac9b04888409`.

Author correction checks passed: [174 API tests](author/615-followup-api-tests.log),
[24 browser cases](author/615-followup-browser-tests.log),
[web build](author/615-followup-web-build.log),
[API typecheck](author/615-followup-api-typecheck.log),
[web typecheck](author/615-followup-web-typecheck.log), scoped lint, formatting and
diff checks. A readonly fixture-array type error was corrected before the final
web typecheck passed; that earlier diagnostic was reported in the author session
and has no separately retained log. Silent lint checks likewise have no raw log.

[Earlier repository-wide static receipts](gates/static-results.json) and their
adjacent logs are retained as pre-correction evidence. The correction's relevant
type/lint/format checks above passed; final publication CI remains mandatory.

Opposite-family review, final signed audit and current-head/current-target CI are
separate gates recorded on PR #740 and the [delivery ledger](../../delivery/2026-11-29-615-shipped-models.md).
Engineering merge, owner acceptance and deployment remain distinct.
