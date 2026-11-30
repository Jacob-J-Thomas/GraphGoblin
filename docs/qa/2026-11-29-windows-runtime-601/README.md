# Windows runtime reliability: issue 601

Author evidence for the bounded WMI and history-test correction. Actual implementer: GPT-6.1 Sol,
xhigh. Source commit `418e6f81373de4af7bf3b0aec25191279ee5b1b8` starts at
`c910c30f1cc91b7c52915bc4c25d9e45d4853fa4`. Node `v22.23.4`, Windows,
`@libsql/client` 0.18.0 and native libsql 0.5.29. This packet claims author verification;
independent QA, opposite-family review, current-target CI and final audit remain separate.

The owner decision is [issue 601, comment 7235014782](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/601#issuecomment-7235014782).
The coordinator first admitted diagnosis, then admitted only WMI classification and the history
test correction. Issue 601 stays open for the unresolved libsql app-versus-test investigation.
No dependency/runtime selection, test-only worker isolation, deployment or owner acceptance is claimed.

## Change and limits

After awaiting a foreign PID's WMI identity, `lockFileState` now checks PID liveness once more.
Only a confirmed `ESRCH` establishes exit. Alive and uncheckable holders retain the existing
identity decisions and refusal. The three-line classification change does not alter owner-record
publication; #618 separately owns that work. The new test file covers main/database locks and
guard markers without changing the existing publication/fault tests or shared CI.

The history test still creates/finalizes all 1,000 runs through real repositories and registers all
1,000 workspace uses through the real workspace port. A separate setup hook has a named
120-second safety watchdog; acceptance has a named 60-second safety watchdog. These provide
finite deadlock protection, with no claim that finite wall time is independent of arbitrary load.
Acceptance approves one owner and makes one cleanup poll and capacity read. It retains the original
resource assertions and checks every retained ID through at most three 500-row pages. No retries,
skips, raw-SQL shortcut, speed assertion or reduced fixture cardinality was added.

## Author verification

| Check                     | Result and retained evidence                                                                                                                                                              |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Original bounded baseline | Three named files, 77 tests passed once; `raw/focused-vitest.log.txt`                                                                                                                     |
| Final WMI/history tests   | Three files, 92 tests passed; `raw/implementation-focused-final.log.txt`                                                                                                                  |
| History phases            | Final run: setup 3,233.9 ms, acceptance 199.3 ms. Earlier phase-output run: setup 4,457.6 ms, acceptance 235.6 ms. Measured observations, not pass thresholds                             |
| Native WMI cases          | Six controlled real-child/CIM cases passed; `raw/wmi-candidate/result.json` and `raw/native-control-verdict.json`                                                                         |
| Regression mutation       | Removing only the new liveness statement in a Vite transform fails all six exit cases; 12 negative controls still pass. Product source was not mutated; `raw/mutation.log.txt` and config |
| Typecheck/lint/format     | Passed scoped checks. Initial lint found two console logging violations and an async mock without await; the original failure and corrected logs remain                                   |
| Layers/dependencies       | Passed unchanged repository gates                                                                                                                                                         |
| Package coverage          | At least 90% policy unchanged; package gate remains pending current-integration CI. The coordinator explicitly assigned that broad gate to CI rather than another local full suite        |

The native WMI schedule deliberately exits an owned holder after the initial PID liveness check
and before the actual CIM query. The baseline returns an unknown refusal although the holder is
dead; the candidate returns free and reclaims the correct stale record/guard. A live matching
holder remains refused. Real CIM queries forced to time out while their holders remain alive also
remain refused, and refused records keep their exact bytes. The timeout control overrides only
the child query timeout to 1 ms; it is a controlled unavailable-identity case, not a measurement
of the production five-second budget. These cases prove ordering and outcomes, not race frequency.

## Libsql remains inconclusive

The original negative logs are still in the
[PR576 supplementary packet](../2026-11-26-preflight-fixture-584/README.md) and
[PR596 packet](../2026-11-26-store-recovery-542-537-560/README.md).
`raw/original-manifest.json` records exact hashes of the files retained during diagnosis.
They show two Vitest fork exits with code 3221225477, in `classifiers.test.ts` and
`create-api-key.test.ts`, and the original WMI/history failures. The logs include no native stack;
they do not positively identify a faulting addon. Original PR596 contention includes three WMI
unknown refusals among 16 nonlisteners in 20 starts.

The diagnosis ran two serial real built `main()`/`serve()` lifecycles, reopening one disposable
file store. Both completed 210 local key/classifier/storage HTTP requests and exited 0, for 420
requests total. No inference ran, Ollama was disabled and provider executable paths were nonexistent
scratch paths. Owner ports 4747/4748 and the owner store were untouched. The focused Vitest run
also passed, but did not recreate the original full-suite/coverage concurrency. No matching retained
Windows application crash record was available. These are bounded non-reproductions, not evidence
that the app cannot crash or that worker isolation fixes the fault. The older Node23
worker-thread research is a different runtime/process boundary.

The next useful evidence is a native stack at an original-condition failure with exact
runtime/addon/source/process-phase binding. A demonstrated app-affecting dependency choice returns
to the owner. Missing proof alone does not select a replacement or require a new owner decision.

## Retained bytes and delivery state

`MANIFEST.json` records retained byte hashes. Raw scripts use the original local clone/scratch
paths and are not portable acceptance entry points. The immutable
`raw/diagnosis-report.md.txt` is the **pre-implementation** diagnosis; its statements that source
was untouched and proposals awaited admission describe that earlier sealed phase. This README
records the admitted implementation afterwards. Both negative and positive logs are retained.

Only the WMI/history slice is implemented. No push, PR, formal review, merge, installation or
deployment was performed by this author. The coordinator owns current-main/#618 integration,
independent QA and remaining delivery gates. Refer to issue 601 as **Part of**, never as closed
by this partial correction.
