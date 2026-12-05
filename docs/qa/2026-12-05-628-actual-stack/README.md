# #628 actual-stack confirmation QA

The requested combined confirmation scenario passed at actual candidate `72b976e7e7d8ff1ae36ce515726570a223290820`, tree `6b2e16dec80dd0911c365f21b42b5af0e0e9fe0b`. **The actual browser run passed five cases: one intended integration case and four incidental compact-help cases.** This is independent functional QA, not formal review or complete CI qualification.

## Source and conflict binding

The parents are prior #628 `a1b5251b7dd087b4a2660ce318b17523a76eb14a` and actual #667 `4710e8f4df15323524667acc1fc9f91c6f350f47`. Under the existing `628-STACK-1` admission, Git's sole conflict was independently reproduced. Replacing only that blob in a private proof index reproduces the exact entire candidate tree. The actual index remained unchanged.

The complete shared confirmation file is byte-identical to historical `1c27ced8505e1389786ebb92f180aa31aacf49a8`, SHA-256 `4bfccc365a2dbc21e4bb495cefb0d2d88bbb2f16030e8ea1699de32003a85ab0`. It equals prior #628's complete runtime plus only #172's existing `text-heading` class. Other issue-owned production/test blobs are unchanged. Both parents' docs09 and loop-guide additions are retained verbatim. The [source record](SOURCE-APPLICABILITY.json) binds all nine own inputs and rehashes 43 entries across the [original packet](../2026-12-05-628-confirmation/README.md) and [retained modal-test correction](../2026-12-05-628-modal-test-correction/README.md), without changing either.

## Current observed behavior

The intended served case observes a real native route-removal modal above the editor in Light: surface `#f8f3ec`, heading `#352718` and visible magenta `#d741ad` keyboard focus. Cancel starts focused, and Tab/Shift+Tab stay among the safe and confirm choices. Keyboard Cancel and Escape each close only the confirmation and return focus to the same route removal button. Both preserve the exact API-accepted baseline; neither sends a draft PUT during the measured 1,800 ms quiet interval.

Keyboard confirmation removes the selected connected route and its edge, with focus surviving in the route field. Surviving route objects and canonical edge identities are exact. One Undo restores the original route and edge identities, and Redo restores the same surviving identities. The test uses the API-accepted canonical baseline, preserving the earlier correction to the historical edge oracle. [Measured results](BUILD-AND-RUN.json) include every actual case outcome and observation.

## Selection mistake and accounting

The private helper extracted a maintained prefix up to the first top-level `test(`. That prefix also contained earlier `test.describe` registrations, so four unrelated compact-help cases executed. This was a QA selection mistake. All five cases passed their first execution; none was retried. The four incidental passes are disclosed separately and are not relabeled as planned scope. Six incidental screenshots remain private and hash-bound; no screenshots or raw logs are duplicated into this packet.

An attempt to identify and stop the exact owned runner found that it had already exited normally, so no process was killed. The executed harness and full results remain unchanged. The remedy is evidence accounting only, described in [SELECTION-OVERRUN.json](SELECTION-OVERRUN.json); no source, assertion, deadline or threshold changed, and no passing case or successful build was repeated.

## Earlier failures and limits

The earlier component suite remains incomplete: the original reload case timed out after approximately 21 seconds against its unchanged 20,000 ms test deadline, and three sibling reload variants remain unexecuted. This task did not rerun it or the earlier full six browser cases or sixteen Dialog cases. The old hosted Dialog failure and old inline-region browser failure retain their original attribution. The separate Windows owner-publication failure remains an approximately 5,109 ms observation against its unchanged 5,000 ms helper timeout; its cause is not established here and no native probe or repair occurred. [The prior-failure record](PRIOR-FAILURES.json) is byte-preserved from the existing correction packet. This new functional pass resolves none of those qualification limits and does not replace required current CI.

A fresh scoped web/dependency build passed once. All 56 built source/private-copy assets and dependency metadata remained unchanged afterward. Existing private dependencies were verified with fresh path lstat: 33,590 regular files and 2,942 internal links, with zero external, broken or hardlinked entries. No dependency installation, copy or download occurred. The two observed ephemeral loopback fixture listeners are closed, and observed capture attempts were zero. Service workers and nonloopback requests were blocked, media enumeration/capture stubbed, provider variables removed and private browser profiles/TEMP used. No provider, owner store or device action was exercised.

Formal scans remain **0/3**, with the assigned mixed review route unchanged: Sol feature review, native Opus review of coordinator-retained test integration, and Astra final audit. Existing owner palette/Settings acceptance remains separate; computed styles and DOM focus do not complete aesthetic or physical/native qualification. Root owns full CI, formal review, staging, evidence propagation and delivery. No source fix, commit, push, publication, merge or deployment was performed by this QA task.

Reader formatting precedes the [manifest](MANIFEST.json) seal. Public summaries bind [private raw hashes](RAW-EVIDENCE.json); raw identifiers are not public file links. The exact current copied/staging/additive packet gate receipts are retained privately for root, and do not substitute for the full PR gate.
