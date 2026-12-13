# #614 integrated Windows QA

**Selected Windows controls passed. Hosted Linux execution remains pending.** This
independent behavior QA consumed no formal review scan.

The candidate is `15e96aeed3889c40b65a5b597e00c33cdefd312d`, tree
`2837090e7e587d9162f0da8e959396f1e31ac6ac`, tested on native Windows with Node
`v22.23.4` on December 5, 2026.

## Fresh execution

- The four focused source files passed **114 tests**, with **one explicit skip**:
  `Codex no-turn executable boundaries probes the actual installed SDK CLI without a model turn`.
  [All test names and results](focused-results.json) retain that exclusion.
- The narrow offline dependency build passed. Six emitted modules matched current
  TypeScript emission. Both resource copies were 32 bytes with SHA-256
  `5e743f477333066c29c3742cc8f9f64a8cb9c54b71dbc8c69af5025d31f8c121`.
  [Build and preflight receipts](launcher-receipts.json) and
  [source attestation](source-attestation.json) bind those checks.
- **Ten independent built-output controls passed**, with ten workers, zero skips and
  zero retries: long-path native readiness, opaque/foreign retention, three-process
  refused-then-recovered cleanup, auth precedence, Job descendant release, cwd-holder
  refusal, replacements and a controlled public-validation race.
  [Native results](native-summary.json) record each observation.
- Every worker close was observed, none of their exact PIDs remained at the scoped
  postcheck, built bytes still matched, and Git stayed clean at the same head/tree.
  [Post-run evidence](post-run-state.json) records the scope of that check.

## Historical evidence and limits

The original `BLOCKED_POSIX_RETENTION` verdict and bounded-slot harness failure remain
preserved. The later static correction removed unsafe current-call POSIX deletion;
it did not supply Linux execution evidence. Historical observations remain attributed
to their original heads. The [immutable report](REPORT.md.txt) explains applicability.

The ready/auth descendant pair passed locally through Windows' **opaque** branch.
Both must still run in existing hosted Ubuntu Coverage on the admitted artifact,
including the **managed** archive assertion. The child uses a retained absolute
reference after moving its cwd; the test does not claim a live OS cwd holder.

Started POSIX and other unproved lifetimes can accumulate without a total storage
bound. Complete same-user record/tree forgery remains a demonstrated trust limit.
Full CI, routed review, final audit, signed merge, owner acceptance and deployment
remain separate gates. This packet does not close #614 or authorize cleanup of
unproved folders.

## Packet provenance

[The immutable report](REPORT.md.txt) contains the exact execution record and
boundaries. [The dated preparation](PLAN.md.txt) preserves the original plan;
its preparation-only status is historical. [Source hashes](source-binding.json)
and [execution harness hashes](execution-harness-hashes.json) preserve provenance.
The latter includes a hash-only reference to the private local command recipe,
which is intentionally absent from this portable packet. `scripts/` preserves the
executed harness bytes as evidence; run admission and private paths remain with the
delivery parent. [The packet manifest](MANIFEST.json) seals all included files.

Raw logs, absolute-path fixtures and local command recipes stay in private scratch.
The preflight attestation's `testExecuted: false` and `buildExecuted: false` describe
that read-only function, not the full sequence reported here.
