# #628 native route-removal modal QA

**The targeted #628 criteria passed. The selected component suite remains incomplete
because one original reload case timed out.** This is independent behavior QA, not a
formal scan (**0/3**).

The current tested candidate is `bd7f75b5927965a89b19c3990fee797ce872f53a`, tree
`6bc8c9624fa0c8d56380cfe2ebdbce55b0edffb3`. The fresh web/dependency build ran on
`c5e3d410daed2a2e01836abb8e4f7891f25abf42`; the later commit changes only two inherited test
expectations. Production and built inputs are unchanged. [Source binding](source-binding.json)
pins both candidates, parents, historical objects and built frontend hashes.

## Observed behavior

All **six served Edge cases passed**, with zero test-body retries, skips or flaky
results. The real native modal appears above the dimmed step editor, starts on Cancel,
contains Tab navigation and blocks underlying focus and pointer interaction. Both
Cancel and Escape return focus to the route's ×, preserve the exact API-accepted
definition and send zero draft writes. The wording still promises one undoable edit.
Confirmed removal, Undo/Redo, surviving focus, other review presentation and shared
or colliding route IDs passed. An unconnected-route negative control removes without
an unnecessary confirmation, and one Undo restores it.

![Native modal over the dimmed editor](screenshots/native-modal.png)

[Browser cases and measurements](browser-cases.json) retain exact names, counters,
native `:modal` and backdrop observations, browser version and cancellation checks.
The screenshot was visually inspected. The real API fixture uses temporary local
storage and fake harnesses; this is not live-provider or owner-gateway qualification.

## Component result and unresolved negative

**62 distinct component cases passed:** 13 on the first integrated head, then 49
previously unexecuted cases on the test-only correction. One existing test,
`restores active device ownership across reload with unfinished ID ""`, timed out
at its unchanged **20,000 ms** deadline. The first command stopped after 13 passes and
that failure. Its log does not identify the exact suspended await; no causal claim
about machine load or a product defect is established. It was **not rerun**, and its
three sibling reload variants remain unexecuted. This is **not a complete-suite pass**.

The coordinator corrected two inherited #629 expectations that still sought an inline
region after #628 moved the confirmation into a native alertdialog. The entire corrected
test file equals the historically qualified blob. Those previously unexecuted affected
cases now pass. A selection filter also excluded the held-band restoration case; it
was subsequently executed once by name and passed. [Component cases](component-cases.json)
retain every pass, failure and filtered/unexecuted assertion, without counting filters
as product skips or erasing the original failure.

## Setup failures and corrections

All initial failures remain in the [execution records](execution-records.json):

- Private offline registry metadata was missing. Only public registry metadata and
  the policy cache were copied into the chat cache; frozen/offline policy stayed on.
- The next copy install exhausted C: space. The coordinator narrowed only new-worktree
  materialization, preserving source and evidence, before one resumed install.
- Turbo stopped before any build task because private-home global config discovery
  failed. Direct pnpm built the web dependency scope successfully in sequence.
- Edge first failed during its fixture launch: one fixture failure and five cases not
  run, with no test body executed. Restoring Windows known-folder variables **only for
  Edge**, while retaining its fresh disposable profile and private TEMP, allowed the
  first actual body execution. Browser security flags and retry policy were unchanged.

The successful install reused **857 packages**, downloaded **zero**, and ignored
lifecycle scripts. [Isolation inspection](dependency-isolation.json) checked every
installed regular file and link: **33,585 files**, all with one hard link, and **2,942
links**, all internal and unbroken. No owner dependency tree was linked or copied.
[Teardown](teardown.json) records both fixture servers exiting 0 and both pairs of
ephemeral loopback listeners closing. Ports 4747/4748 were not used.

## Provenance and limits

Old QA ran on combined `1c27ced8505e1389786ebb92f180aa31aacf49a8`; the staged old packet at
`9dd4a551bdbc9d30b95fa47866f6c4d1f8f410f1` is not this execution. Its original
canonical-edge oracle mistake remains historical: request input omitted default
`to.port: in`, so cancellation must compare the accepted server baseline. This
run uses that baseline. No historical evidence was edited or relabelled.

[The immutable report](REPORT.md.txt) states the bounded verdict. `tests/` contains
the exact executed sources, including the first DecisionAuthoring version and failed
browser-launch config. Raw logs, trace ZIPs, paths and command recipes remain private
with hash-only references. [The manifest](MANIFEST.json) seals this reader after
repository Prettier formatting. No production repair, publication, formal review,
hosted CI, owner acceptance or deployment is claimed.
