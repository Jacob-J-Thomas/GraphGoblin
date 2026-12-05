# Failure-only copied-helper diagnostic for #710

The second hosted Windows run failed before the update test's first enrollment completed: exit 1,
157 ms of a 15000 ms helper allowance, zero stdout bytes and 964 stderr bytes. The earlier
dependency-layout correction did not resolve this hosted failure. Its exact cause remains unknown.
The helper entry/default modifications happen later in the test and had not run at this failure.

## Diagnostic boundary

Only a failed native enrollment triggers the optional reproduction. It invokes the disposable
copy's read-only `--launch-enrollment` mode with the launcher helper fields, a 15-second probe
bound and 64 KiB output cap. Unowned store/runtime inputs and inherited Node customization refuse
execution; the known inert `NODE_TEST_CONTEXT=child-v8` harness marker is allowed. It never starts
the gateway or touches native owner settings. The original enrollment
exception is rethrown unchanged even if diagnosis or reporting fails; no assertion or production
deadline is relaxed.

The report contains closed error codes, known source/dependency labels and byte counts. It compares
known relative modules and generated assets by presence, size, SHA-256, line endings, BOM and marker
flags; package metadata reports expected identity, module type, alias/import/export counts. Package
lookup states compare the source and copied dependency locations without publishing their paths.
Environment values, arbitrary error strings, helper stdout/stderr and file contents are not emitted.

## Local evidence and limits

Thirteen focused tests passed in a private home/AppData/temp environment. They cover failure-only
execution, original-error preservation, closed classification, raw-output/canary suppression,
relative module labels, package/asset/line-ending observations, scope/customization refusal and a
tiny benign synthetic Node helper. Syntax, formatting, lint and whitespace checks passed.

The local generated-state snapshot found the expected helper closure and serving assets present,
with no declared npm aliases or package import maps in the root, API, contracts or infrastructure
manifests. This is local static evidence, not a statement about the hosted copy. The initial
synthetic URL vector was corrected to use a platform-native file URL; its failed run remains in
the private source evidence. The final log is sanitized and has its own hash.

No native launcher, real API, provider, full suite or hosted check was run for this diagnostic
change. Root must inspect the next exact-head hosted result. The existing API coverage and
platform-qualification limitations are unchanged. `manifest.json` binds this packet's published
bytes and the diagnostic source files; it does not qualify the hosted failure as fixed.
