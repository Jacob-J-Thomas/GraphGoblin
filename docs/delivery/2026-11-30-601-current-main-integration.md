# Issue 601: current-main integration after #642 and #665

This is a versioned mechanical integration receipt. It preserves the earlier #601 source,
independent QA, preparation packet and CI as historical evidence. It records no new behavioral
acceptance, formal scan, native execution, build or test replay.

| Role                              | Exact reference                            |
| --------------------------------- | ------------------------------------------ |
| Previous #601 head                | `f1f919ce4d783a37228601db29508454b41e1239` |
| Previous target                   | `920cf13e136ca3b4232500a7962a3b060a59f872` |
| Incoming current main             | `5a92e0f165694ecc08462331b7d1ee5b1e63446f` |
| Incoming #642 documentation merge | `de05ede466bf10cf1ef48c94371485bc02d88265` |
| Local integration merge           | `609cc71c2d52b0613e47ef7bf94223c499e466c4` |
| Historical QA-executed source     | `418e6f81373de4af7bf3b0aec25191279ee5b1b8` |
| Historical QA target              | `c910c30f1cc91b7c52915bc4c25d9e45d4853fa4` |

## Exact overlap and preservation

The sole shared path was `docs/10-testing-and-quality.md`; Git merged it without a textual
conflict. The result was compared byte-for-byte with an explicit reconstruction: the exact
#601 prelude after the heading, then the complete exact incoming target body. No manual source
or test edit was made.

The #601 prelude still distinguishes real 1,000-user setup from cleanup acceptance, documents
finite 120/60-second safety watchdogs without claiming load-independent wall time, preserves the
real repository/workspace operations and states that libsql remains inconclusive. The incoming
#642 body preserves the owner-approved 90% Swift line and region thresholds and complete-source
denominator. It removes only the former separate requirement for explicit branch-outcome tests;
ordinary outcome/invariant tests and native acceptance remain, and V8 thresholds are unchanged.

All 275 other incoming paths match their exact target blobs. This includes complete #642
AGENTS/workflow/ADR/UI/diagram policies and evidence, and #665's test-only reporter controls and
evidence. The three #601 runtime/test files, `docs/11-security-and-distribution.md` and CHANGELOG
match the previous head exactly. The complete runtime/test patch against the new target is
byte-identical to its previous-target patch. All three prior #601 QA/evidence trees are unchanged.
No #618 publication source was integrated.

## Historical preparation and CI

The original preparation input remains at `work/prepare601-review/preparation-input.txt`, SHA-256
`394f4921412b9894ffe3d29a0de04a7562838ed65bf3a6f8bd82be4067465515`. All 150 sealed file checksums
were reverified without changing the packet. No formal scan had been dispatched.

CI run `46357202584` passed all seven jobs at the previous head against target `920cf13`; all
seven retained job-log hashes were verified. Its original receipt and Mac threshold verification
remain unchanged and are copied as explicitly historical receipts in the
[new integration packet](../qa/2026-11-30-windows-runtime-601-integration-v2/README.md). This old
CI pass does **not** qualify the new head/target. Root must run current checks, publish the new
head and obtain full new CI before actual Claude Opus 5.5 xhigh formal scan 1.

Only bounded diff, scoped format, packet and diagram checks run in this integration stage. No
native/build/full-test lane is used. A separate versioned review preparation will bind the
resulting head and `5a92e0f`, leaving current CI as a required root append into a newly hashed
dispatch input. No previous packet or CI timestamp is rewritten or promoted to current evidence.

Issue #601 stays **open** for **INCONCLUSIVE** libsql app-versus-test reachability. No fault cause,
test-only isolation, dependency upgrade/replacement or architecture choice is invented. This
stage authorizes no push, formal review, merge to main, installation or deployment.
