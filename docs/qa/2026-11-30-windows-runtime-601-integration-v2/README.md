# Issue 601: second current-main integration

Target `5a92e0f165694ecc08462331b7d1ee5b1e63446f` contributes the signed #642 documentation
and #665 test-only deliveries. The local merge is
`609cc71c2d52b0613e47ef7bf94223c499e466c4`. This packet is a new mechanical receipt; it does
not replace any prior author, independent-QA, preparation or CI original.

The [delivery receipt](../../delivery/2026-11-30-601-current-main-integration.md) describes the
sole documentation overlap and exact combined meaning. `raw/integration-verification.json`
records the reconstruction of `docs/10`, unchanged own runtime/test blobs and patch, 275 exact
incoming blobs, three unchanged #601 evidence trees, the old preparation seal and seven verified
historical CI log hashes. The original historical CI receipt and Mac threshold verification are
retained byte-for-byte under clearly named historical paths. Bulk old logs/artifacts remain at
their original retained workspace paths; no archive or live fixture is duplicated here.

`raw/mechanical-checks.json` records the bounded current diff, scoped format, packet and diagram
checks. No native/build/full tests or formal scans ran. The earlier seven-job CI pass applies only
to `f1f919ce4` against `920cf13`. Full CI for the resulting new head against `5a92e0f` is pending
root publication and verification; it cannot be inferred from unchanged runtime blobs.

Libsql remains **INCONCLUSIVE and open under #601**. No #618 publication source, dependency change,
runtime isolation or replacement architecture was introduced. No push, main merge, owner-store
change, installation or deployment occurred.
