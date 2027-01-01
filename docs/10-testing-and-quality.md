# 10 - Testing and quality

The API's 1,000-user retained-workspace cleanup case (#601) separates real fixture setup from
cleanup acceptance. Setup still creates and finalizes every run through its repository and
registers every workspace through the real workspace port. Its 120-second setup watchdog and
60-second acceptance watchdog provide finite deadlock protection; neither is a performance SLA
or a claim that wall time is independent of host load. Each phase prints measured milliseconds
without asserting a speed. Acceptance approves one owner, makes exactly one cleanup poll and
capacity read, checks the removed workspace and deleted row count, and verifies all 1,000 retained
run IDs through at most three 500-row pages. There is no retry-until-pass, fixture bulk-SQL shortcut
or reduced cardinality. The other cases retain the package's 20-second defaults.

The WMI exit regression cases cover main/database locks and guard markers through the public
lock APIs, with deterministic query/liveness ordering. Native evidence separately controls a
real holder's exit while the actual CIM query is scheduled, and preserves live and unavailable
identity controls. A passing bounded built-app workload does not establish that the historical
libsql fork access violation is test-only; #601 remains open for that investigation. Its original
coverage-run failures and current non-reproduction are retained separately.

The Windows launcher CI job also runs `apps/api/src/reset/reset-sidecars.test.ts` after the build,
serially and with verbose test names, under a three-minute step timeout (#602). Its Windows block
uses real hard links and the native `realpathSync.native` final-path lookup to prove which listed
SQLite sidecar is removed and which other name is kept. Refusal cases use controlled lookup
answers and changed locked plans to verify the store stays intact. The full file runs without a test-name filter, and its JSON result is
checked for one passing instance of each of the nine required Windows cases. This catches an empty
selection, a skipped mandatory case, or a misrouted file. PowerShell starts with `TEMP`, `TMP` and
`TMPDIR` on runner-owned `RUNNER_TEMP`; the requested private test-temp path is passed separately,
checked to be an absent child of `RUNNER_TEMP`, and created before those process-local variables are
switched to it. Node and pnpm probes and the test command run only after that preparation succeeds.
CI retains the JSON result, original verbose log, and a receipt binding the command, exit, timing,
tested source, runtime, runner and case summary in a separate exact-file artifact on success or
failure when the workflow can finish writing evidence. A timeout or an existing evidence
directory can prevent a complete receipt. A failed temp preflight records a preflight-not-run result with zero cases and a refusal
log, and makes no Node or pnpm calls; other evidence preflight failures also never invoke Vitest.
No fixture or temp tree is uploaded. Linux reset acceptance and the package coverage policy remain
separate and unchanged.

`pnpm test:macos-launcher` is the additional built-app acceptance entry for the **macOS
launcher** CI job on arm64 macOS 15. The job records the exact checkout and toolchain, builds
the application, runs the affected API tests, runs the Swift engine/installer/presentation
suites under full Xcode and exercises the public installer and real gateway with an alternate
bundle, disposable stores and non-owner ports. It covers malformed inherited locales during
public installation and concurrent cold launch. Native test output and failure evidence are
retained for seven days. Swift coverage follows the separate accepted policy in ADR-0083. The
`pnpm test:macos-coverage` collector/check is wired as a 10-minute step in the macOS CI job,
before native installer and gateway acceptance. Hosted execution verifies the complete source
inventory and enforces both native thresholds. The existing TypeScript/JavaScript V8 thresholds
remain unchanged.

The presentation tests use an injected clock, engine, opener and surface. Five offscreen
window tests require an available Quartz session; report their actual skips separately.
They do not establish Finder/Dock routing, real keyboard focus, VoiceOver or default-browser
activation. These remain native acceptance observations, with post-merge owner acceptance
tracked on #456 and #326. A Command Line Tools installation may require explicit compiler and
linker search paths to its installed `Testing` framework, and runtime dependencies may still
prevent test execution. A missing module, runtime-load failure or failed build is not a test
pass; a build-only check does not establish test execution.

The native helper lifetime checks (#459, ADR-0086) exercise clean completion, large stderr
floods, ordinary delayed children, invalid UTF-8, oversized/malformed protocol, natural nonzero
exit and bounded work. Each closed outcome must also carry its measured stage, outcome, elapsed
time, allowance and exact byte counts, and no helper output (ADR-0092). Four serial five-second
probes still time out at the 15-second floor. Generation-specific handshakes retain exact native
handles to nested members that ignore parent exit and broken pipes, with stdout, stderr, both or
neither inherited. The Node fixture uses detached children so Node's own child-job cleanup cannot
impersonate the launcher's collection. The checks require the launcher's distinctive job exit code within one
shared cleanup allowance, while a same-executable sentinel and a separate helper survive.
Controlled ownership fixtures verify a too-short retry window, a shortened stalled recheck and
a conclusive held-to-free transition, preserving lock bytes and file identities on refusal.
These synthetic cases are separate from the unmodified built helper's real WMI cases below.

D166 controls drive the compiled public launcher with strict ownership protocol fixtures:
duplicate decoded keys, JavaScript syntax, malformed escapes, wrong shapes, trailing material
and non-JSON outer whitespace refuse without a gateway-spawn witness. Valid producer output,
legal JSON whitespace, field order and Unicode/path escapes remain accepted. Held retries keep
their refusal guidance after an invalid sample; seeded lock/guard bytes and filesystem identities
remain intact. Compiled NativeChecks also drives the production cleanup-wait decision with a
deterministic observation/clock seam at 1,999/2,000/2,001 ms and across an observation that passes
the deadline. Those checks establish decision ordering, not a delayed kernel termination or I/O
completion. Original native evidence and its remaining limits stay distinct.

D167 controls exercise the immutable caller work cutoff through the shared production guard:
before/equal/after expiry, setup charged before helper entry, validation or return crossing the
cutoff, the retry cap and reserved cleanup interval. Under ADR-0092 they also pin the configured
allowance, `max(15, StartupTimeoutSeconds)` seconds, a retry ending at the release window less
the reserve (37,999/38,000 ms for a 40-second timeout), a smaller cap still binding
(15,999/16,000 ms), the installer's 15-second deadline and one exact measured timeout text,
counted from the retry's own admission. A compiled helper entry given an expired deadline
cannot create its marker child; a controlled-clock validation reaching equality refuses.
These establish deadline decisions and controlled entry behavior, not an OS scheduling race.
The ordinary helper, strict protocol, held-store and cleanup controls retain their own scopes.

`pnpm test:windows-launcher` runs on the **Windows launcher** CI job after the normal build. It
compiles the shipped x64 C# source with the Windows .NET Framework compiler and drives real built
gateways on disposable stores and alternate ports: concurrent cold clicks, warm PID reuse,
configuration/store/listener refusal, shared external SQLite ownership, preserved malformed locks,
detached lifetime and stdout/stderr EOF, normal drain and cold relaunch. Native shell-link readback
and HWND COM property-store checks execute the read-back relaunch command through the launcher.
The cross-process HWND case reads/exercises metadata after the stamping process has exited.
The PowerShell 5.1 installer fixture (#687) starts with an extra principal inherited from its
disposable parent and four existing bounded logs. It verifies exact private ACLs after installation,
retained log bytes and root identity through reinstall, then starts the installed launcher and
checks the gateway. `windows-installer-privacy.acceptance.mjs`, included in the same command,
also compiles the public native privacy API without building or starting a gateway. Fully isolated
fixture homes and temp directories contain new/reused roots, inherited permissions, identity
mismatches, hard-linked configuration/log files and a directory at a managed name. It checks
click-time admission, all three principals, idempotence, retained bytes/timestamps and root identity,
and unchanged ACLs on the parent and unrelated descendants. All six exclusive-handle cases refuse
before root ACL changes. Deterministic after-copy hard-link creation retains the alias's original
identity, ACL and bytes while publishing a private replacement. Named streams, read-only metadata
and copy byte limits refuse without changing the source. Injected copy/rename faults test rollback;
an unexpected entry tests retained-original recovery. Separate native subprocess exits after copy
and after original rename skip cleanup and require retained originals/private copies plus a closed
recovery refusal on retry. The actual PowerShell stage factory is extracted and called without
installer top-level, proving private creation before the compiled stage ever runs. The full install-to-launch proof remains the
hosted Windows acceptance obligation; these bounded API probes alone do not establish it.
The factory explicitly chooses current-user ownership on new directories and files, and the
compiler/serializer must retain the exact prepared output identities. Positive disposable
fixtures also choose their owner at creation, rather than assume an elevated runner's default
owner is its user SID. Native output records the token's default-owner category. When it is a
group, separate naturally group-owned root/leaf fixtures must remain refused with unchanged ACLs;
that hosted case never transfers ownership or changes token privileges. A local run whose default
owner is the current user does not qualify the elevated group-owner case.
The PowerShell 5.1 installer fixture uses native .NET ACL setup/readback rather than security-module
cmdlets, requires terminating setup errors, and proves its logs actually inherited the extra
principal before installation. Failed final readback identifies only the root or known managed
filename with owner/protection/rule-count facts; it never treats unavailable ACL inspection as a
passing privacy check.
The same hosted cohort broadens both existing current-user-owned EXE/config files with a proven
extra allow principal while retaining their bytes and identities, then reinstalls through the
real PowerShell entry. It checks private replacement/publication, stable enrollment and shortcut
bindings. A separate case seeds a retained recovery marker, invokes that entry, requires the
complete recovery guidance without generic fallback or success, and preserves root/file ACLs,
original bytes/identities and the marker. The cohort's final `--ensure-gateway` then exercises
those accepted outputs. The existing absent-root/intermediate-parent first-install cases remain
separate; these hosted scenarios are not replaced by native-API-only evidence.
Reboot/PID-reuse regressions seed a former creation identity onto a real unrelated live PID in
both locks and their UUID-marker directory guards. Three trials race five independent API lock
processes through stale recovery and retain every successful owner until all contenders report;
exactly one may acquire. Launcher clicks separately test the launcher mutex. A native case uses
an actual inaccessible SYSTEM PID with a queryable creation identity and confirms reclamation
without stopping it. Matching identities and PID-only records (including a protected PID) remain
refused with unchanged lock bytes and no gateway startup. The read-only helper names the refused
path and distinguishes live ownership from unverifiable identity with the probe's failure cause.
Contention receipts also retain each contender's PID and acquisition token, the seeded marker
token, bounded filesystem operation/code and marker identity when a removal fails, the live-owner
and final PID/token readback before refusal assertions, and final release/guard/staging checks.
Expected ownership refusals must have no structured filesystem or cleanup failures, even when
the primary message contains expected ownership wording. The assertions additionally require
clean release and preservation of an unrelated fixture file. CI's existing typed recorder and
exact-file uploader retain these
receipts without exporting stores, paths, raw stacks, command lines or environment values.
Eight repeated silent-TCP trials require refusal without a gateway log write or store acquisition.
Bounded log cases (#438, ADR-0081) use explicitly private fixture folders: a stale built entry
beside a current guard module and a missing guard refuse before spawning, in the launcher and the
staged installer; a corrupt store yields the written-diagnostic startup outcome; a direct
contender through a junction to a live gateway's log folder exits 70 without touching the pair; a
disjoint store and port sharing that folder, and a held legacy append handle, are refused without
spawning, with guidance that names no holder; a deliberately stopped gateway relaunches
immediately; oversized stopped-writer history is replaced; a hard-linked managed name is refused
with its target intact; and an isolated TEMP receives no managed log names.
`NativeChecks --bounded-log-checks` covers the closed
outcomes, rendered locations, 4 KiB records, exact 256 KiB slot edge, rotation, tail repair,
bounded mutex contention, the built-entry marker edges and NUL stdio with the retained
CreateProcess handle. The gateway writer's exact record, slot, queue, fault, rotation and 250 ms
acknowledgment edges are unit tests over its production filesystem seam, including a native
delete-sharing denial during rotation; weak references and a forced collection show that a held
multi-record write, and its rollback after a short write, keep no encoded copy beyond the counted
256 KiB. A managed gateway at trace level answers malformed wire requests with Fastify's default
status and closes them, records only the outcome, status and parser code (no canary in any string
or decoded byte array) and then serves an ordinary request; ordinary construction keeps Fastify's
default handler as the control.

The same command also runs `windows-launcher-helper.acceptance.mjs`, one file at a time to reduce
timing contention. It drives the public launcher CLI (#458, ADR-0092) with disposable stub
checkouts, helpers, stores and ports; its configurations carry an enrollment computed for their
exact inputs, so no helper runs before the click. In #458's reproduction the enrollment and
ownership checks each answer after 16 seconds under a 25-second startup timeout; the click starts
the matching stub gateway and leaves one closed slow-check note per check in `launcher.log`.
About 256 KiB of stderr before each valid answer still reaches the spawn. A valid enrollment JSON
line followed only by legal whitespace beyond the 256 KiB stdout cap is refused; its second,
ownership-mode response remains valid and its canary is sent on stderr, so removing the size guard
lets the click reach gateway startup. A malformed enrollment and an ownership helper exiting 7
also refuse at once. An ownership helper that answers and then hangs, and a descendant holding the
helper's inherited stdout and stderr after its root exits, refuse at the 15-second floor with
neither left running. Each refusal's text and launcher record name the stage, outcome, measured
time, allowance and exact byte counts, and a canary written to both streams appears in neither. A
failed held-store retry keeps the held reason and lock location and appends its own observation.
Strict ownership JSON, held-retry budgets, retained guidance after a stalled or malformed retry
and real WMI stay with the native suite and are not repeated there. The maintained evidence
classifier covers enrollment timeouts, and its command inventory assigns explicit closed modes to
the launcher and `NativeChecks` dispatch flags, including install enrollment and native enrollment
and handoff checks. Positional and default launch routes keep their existing closed fallback modes.
The public acceptance summary retains only the legacy or launcher-measured closed `helper-refused`
message; other command output remains suppressed.

Warm discovery (#566, ADR-0090) has API unit tests that pin the launch projection and digest with
a golden vector and its exhaustive `ApiConfig` decisions. They check equality across Node and
build replacement, secrets, database lookup spelling and nested key order, and inequality for the
store, database, API-key requirement, serving roots, checkout and protocol. They also keep the
protocol-2 full fingerprint bytes and the one-line helper modes, against an independent golden
text with reordered configuration keys, absent serving roots and a raw non-file database, and
show that a supplied path snapshot determines both enrollment digests and both health headers even
when a later resolution differs. Tooling tests compare the built helper's enrollment with the
built gateway's `/healthz`, with the legacy helper output and through a checkout alias. Native
fixtures enroll through the compiled launcher's `--enroll-install`, the installer's own path, and
the installer case checks the embedded record and its input digest. Every fixture child starts
from one host environment with every `GG_*` and `JEV_API_KEY` spelling removed, and every gateway
these fixtures start has `GG_OLLAMA_ENABLED=false` among its final overrides, whatever the case
overrides; the launcher fixtures assert it before enrollment and the manual start before
spawning. Native cases reuse a gateway with the runtime and checkout
paths removed and both startup mutexes held, refuse an edited configuration until re-enrollment,
reuse a matching manual start, and re-probe under the locks after an unanswered warm probe. They
refuse a configuration edited or removed during the lock wait, refuse a matching listener whose
`/app/` answers 404 or 410 at once while both startup mutexes are held (an unanswered `/app/` still
waits for the locks), and refuse without stopping a live gateway whose relative database alias
was retargeted, then reuse it once the alias is restored.
The unanswered listener reads every socket, so a client's close is observable, and waits for the
launcher's actual `GET /healthz` probe to close; every wait in these cases is bounded, and a
failed or cancelled case stops its exact click before releasing the mutex holder, whose own
acquisition and hold are bounded too. A gateway these #566/#544 cases start is drained only as its
verified owner over one private IPv4 loopback connection whose agent refuses any second
connection: enrolled identity, Windows creation identity, executable, command line, lease bytes
and the shutdown incarnation captured with the owner, revalidated before and after observing the
current token on that connection, with redirects refused. A replacement listener, a changed PID,
lease or incarnation, or an unverified start receives no shutdown request. In a controlled
handover at a test-only point after the outer drain's final proof, a separately verified real
drain closes that gateway, a replacement binds the port, and the outer drain refuses to reconnect,
so the replacement receives no request; this covers that one ordering, not a swap during an
issued request. `NativeChecks --enrollment-checks` covers the input
digest's encoding, case-insensitive duplicate refusal, the strict helper record, the one-handle
configuration snapshot and store resolution: a real case-insensitive alias of one directory is
accepted through the full `FILE_ID_INFO` of two held handles, and a controlled comparison (not a
case-sensitive directory or ReFS witness) refuses distinct case-only objects, equal low 64 ID bits
with different high bits, another volume and unavailable or unusable IDs, and accepts two equal
full IDs. `--handoff-checks` covers a
refused browser start at handoff, the PWA window mutex and the shared window deadline with
injected control points and a fake proxy that only counts its starts: a near-expired click starts
no Chrome, start preparation that crosses the last admissible threshold makes no start call, a
prepared start with exactly one poll left still starts, and sleeps never pass the deadline.

The #544 case runs the public launcher under fixture-owned outer jobs. An unlimited control must
start the gateway through the same nested creation shape, admitting the launcher, a contained
helper and the gateway in that job. Its kill-on-close job stays held by a `NativeChecks
--job-owner` broker until the gateway has been drained as its verified owner after the warm
measurement and the broker is explicitly released; the broker then reports its sibling alive and
only itself and that sibling left. Cancelling the broker, even while its gateway is still
starting, settles the launcher, the gateway and their descendants, which a separate witness
observes through exact retained handles while an unrelated process survives. One limited job then
holds an actual active-process limit of
3, read back from the job, whose exact members are the fixture and one unrelated detached sibling.
A native probe fills the one free slot with a suspended child and requires both a plain creation
and a `PROC_THREAD_ATTRIBUTE_JOB_LIST` creation to be refused. On that job's completion port each
click has its own window, ended by a fence packet and a quiet poll. The cold click's actual helper
refusal must be observed as `JOB_OBJECT_MSG_ACTIVE_PROCESS_LIMIT`; this calibrates the observer.
The warm click must then keep the same gateway PID, identity and lock bytes with no refused and no
admitted creation besides itself, and a final probe must still observe refusals. A missing
calibration, an observer failure or a fixture failure fails the case and leaves the no-attempt
gate open; warm success alone never passes it. The limited job is kill-on-close, so a stopped
fixture takes its members with it. This is headless gateway reuse; PWA window behavior under a
limit needs its own shell evidence.
The focused native entry `native Windows warm review1 owned fixture and handoff regressions` runs
the owned-cleanup, owned-control, cancellation, store-identity, sanitized-environment and
window-deadline regressions on their own, with two pooled loopback ports.

The checkout-alias case, `native Windows launcher accepts junction and directory symlink checkout
paths` (#493), runs one subtest through a genuine Windows junction to the checkout and one through
a directory symbolic link. They are distinct controls: success with one link type does not
establish the other. Each alias must read back natively as a directory reparse point of the
requested type whose canonical target is the checkout, and the direct and aliased enrollments must
give the same launch digest from different recorded inputs. Run through the alias, the built
helper must print the direct spelling's identity and a free store state, and importing it with an
invalid `GG_PORT` must print nothing and exit successfully; the store must still be empty. Each
spelling in turn then cold-starts the gateway, and launches through both spellings reuse that same
verified owner. Enrollments naming a different store or different settings are refused as a
mismatched gateway, with the owner unchanged, no gateway log of their own and the other store
still empty. Each round drains only its verified owner, and the fixture confirms that the alias
is still the same link to the checkout before unlinking it; an alias whose release was not
verified is kept. The directory-symbolic-link subtest needs a Windows venue whose test account can
already create directory symbolic links, such as the hosted `windows-latest` runner. Elsewhere
`symlink` fails at the `create-alias` stage (EPERM), before any helper or launch assertion. That is
a failed prerequisite of a required case, never a pass or a skip: run it on a capable venue rather
than changing host privileges or security policy, skipping it or substituting a junction. Hosted
CI run 43790735875 passed both link types at `6f383da7`, before the #566/#544 warm discovery, and a
later local run on a host without the capability failed the symbolic-link subtest at
`create-alias` with EPERM. Neither is native acceptance of the current source.

The installer case runs the shipped script in hidden, no-profile Windows PowerShell 5.1 on its
disposable fixture, as named subtests before the case's only gateway start (#498, #532, #520). A
public first install and same-path reinstall with an explicit disposable pinned `.lnk` change a
persisted nonsecret override (`GG_LOG_LEVEL` `warn` to `debug`) and read back the stable launcher
AppUserModelID, target, adjacent `--config` argument and icon of the Desktop, Programs and pinned
links. The PWA source and its hard link keep their bytes and file identity, the store stays empty
and no `gg-launcher-stage-*` folder remains at any output or nearest existing ancestor. Rewriting
a disposable pin is not evidence of Explorer's taskbar behavior. Another process then holds the
existing Programs link with read access and read-only sharing: the pre-publication identity and
hash reads succeed, its replacement is denied after the launcher and configuration were
published, the installer reports that the previous files were restored, and every output keeps
its bytes and identity. The compiler controls use fixture geometry, not a product rule: an
existing 174-character InstallDir gives a 241-character staged executable, which the .NET
Framework compiler refuses during resource preparation (CS1567/CS1619). A fresh install there,
and the same-path reinstall after a successful first install that staged in the shorter existing
parent while the folder was absent, are refused with `-InstallDir` guidance, keep the installed
executable, configuration and shortcuts, and leave no stage; a non-resource compiler failure
keeps the generic message without paths or compiler output. A zero-argument run binds the
script's own defaults: checkout, project Node `PATH`, `APPDATA`/`LOCALAPPDATA`, `GG_DATA_DIR` and
`TEMP`/`TMP` are fixture values, and a test-only, process-local type accelerator registered
before the script is parsed answers its two `[Environment]::GetFolderPath` lookups with fixture
Desktop and Programs folders. The child refuses before the installer runs unless those are the
script's only folder lookups and the alias resolves in a newly parsed script block. Port 4747's
app ID is derived without contacting the port. A Chrome Apps source yields separate Desktop and
Programs links, a Desktop-only source collides with the Desktop output and preserves existing
outputs, and a missing source publishes nothing. This proves default parameter binding and source
selection with an isolated resolver, not Windows folder redirection for any account; no owner
folder, registry value, Chrome install or real pin is used.
They establish native routes and ABI behavior; actual installed Chrome/taskbar pin behavior is
tracked separately with native shell evidence. No live provider turn or owner service/store is
used. The existing cross-platform coverage thresholds and general CI gates remain unchanged.

Two further subtests of the installer case use genuine file symbolic links (#499); each link must
read back natively as a file reparse point that is not a directory. `a PWA source or existing
output observed as a reparse point is refused before its digest` refuses a linked `-PwaShortcut`,
with and without `-NoShortcuts`, and linked `-DesktopShortcut` and `-PinnedShortcut` outputs with
a message naming that parameter, while another process holds the link's target without sharing.
The installer's zero-access identity read still succeeds there, but a digest or shortcut read
would fail with a different refusal, so the expected messages show that these refusals come
before any content read. No stage is created, and every output, target, link and the store keep
their state; a Desktop output linked to the source still gets the distinct-files collision refusal
first. `the late source check re-observes the original selected lexical leaf as a link to the same
target` installs once through a junction to an ordinary source, then retargets that junction when
the next run stages, so the selected leaf becomes a file link to the same previously accepted
target. The refusal, with the installed files, target and store unchanged and no stage left, shows
that the late check observed that leaf again. Because the target stays readable and identical,
this subtest cannot show whether the digest ran before the refusal: the installer source shows
that ordering, and the early no-sharing subtest is the separate evidence of refusal before content
reads. Both subtests need a Windows venue whose test account can already create file symbolic
links, such as the hosted `windows-latest` runner. On a host without `SeCreateSymbolicLinkPrivilege`
or Developer Mode, `symlink` fails with EPERM before any installer assertion. That is a failed
prerequisite of a required case, never a pass or a skip: run it on a capable venue rather than
changing host privileges or security policy, skipping the subtests or substituting another link
type. The parent case then fails as a whole, although it also carries the #498, #532, #520 and
#536 regressions and the default-discovery controls above; their own subtest results stay separate
evidence, and an EPERM at link creation is not an installer regression.

The separate-process recovery check runs with `pnpm build` followed by `pnpm test:recovery-process`. It starts the built API against disposable mixed healthy/damaged SQLite history and removes its temporary data directory on success.

`apps/api/src/pinned-run-restart.test.ts` kills and restarts the built API on a disposable store. It verifies that an admitted child and Replay retain the original published definition while a new run selects the newer publish. API subprocess fixtures collect closed native SQLite objects before deleting their stores: on Windows, closed connections and statements can retain file handles until collection, including after read-only observers close.

## Codex live-suite fixture ownership (#663)

`packages/adapter-codex/src/live-collection.test.ts` registers its finish hook before allocating
the fixture root. The hook joins the complete asynchronous collection body before removing that
root, including a late root or directory result, the controlled Vitest child's confirmed close,
and report, record and temporary-directory reads. The body checks cancellation after each awaited
phase and before starting the child. Deterministic tests hold each of those six boundaries, cancel
the fixture and start teardown while work is pending, then release the operation and verify that
no child or fixture root survives and an unrelated sibling remains intact. The child-close case
uses a real test-owned Node process. The existing child-Vitest checks still cover disabled and
enabled suites, both preflight outcomes, fixture reporting, and turn refusal through the controlled
adapter setup; they make no provider request. The cancellation driver also owns its initial root
and sentinel-write setup: an outer finish hook joins its whole body before root removal. A real
write whose side effect has completed but whose promise is withheld verifies outer abandonment
cannot remove the root early or start a late inner collection.

## TypeScript/JavaScript V8 coverage policy (Decided)

- Every package, including `apps/web` and `tooling`, inherits the V8 coverage gate from `tooling/vitest.shared.mjs`: lines, branches, functions and statements each have a numerical threshold of 90. Vitest accepts exactly 90%; results below 90 fail. Package configs extend the shared configuration without lowering these four thresholds.
- The shared denominator includes `src/**/*.ts` and `src/**/*.tsx`, including `src/testing` helpers. It excludes tests, type declarations, `src/**/__fixtures__/**` and `src/**/generated/**`. The generated OpenAPI declarations are excluded; handwritten API-client code is measured. SQL migrations are outside the TypeScript include and have migration/startup acceptance checks. No maintained source is excluded to raise its score.
- Coverage uses Vitest's V8 provider. Each package writes its own text summary, `coverage-summary.json` and LCOV; the root Turbo gate runs these package gates. There is no aggregate repository percentage or merged cross-package report. CI uploads the package summaries, including tooling's.

## Native Swift coverage policy (#456, accepted)

The owner approved at least 90% line coverage and 90% region coverage for the macOS launcher's
complete production source. The owner's 2026-11-27 rework (#642) removed the original approval's
separate requirement for explicit behavior tests of branch outcomes. Swift's current LLVM export
has no branch denominator, and the policy sets no numeric branch percentage; ordinary tests must
still establish real outcomes and invariants, and native acceptance is unchanged. This native
policy is separate from, and does not change, the V8 policy above.
See [ADR-0083](decisions/ADR-0083-swift-native-coverage.md) and the
[CI #03 evidence](qa/2026-11-16-macos-launcher/raw/macos-pr501-ci-03/README.md).

The coverage inventory includes all 25 production source files across six targets. The collector
must verify each source-to-object mapping and executable entry, combine the verified counters
across targets, and stop if any production source or entry is missing or unmapped.
Declaration-only sources with no executable regions remain inventoried with that status
established from the complete object mapping. No production source may be excluded to raise
coverage.

CI #03 predates the collector/check step and maps only 21 of the 25 production files:
2,177/3,588 lines (60.67%) and 1,015/2,040 regions (49.75%), with no branch denominator. The
declaration and entry mapping gap makes these partial measurements; they do not establish a
passing 90% result. The `pnpm test:macos-coverage` package command is now wired into the macOS
CI job before `pnpm test:macos-launcher`. CI12 at `53f41045` accounted for all 25 sources and
passed 154 Swift tests, then correctly failed the region threshold: 3,439/3,627 lines (94.82%)
and 1,775/2,056 regions (86.33%). That result establishes complete measurement, not a passing
native gate. CI13 at `4d725033` passed 168 Swift tests and the complete native gate with
3,492/3,627 lines (96.28%) and 1,868/2,056 regions (90.86%). All five CI jobs passed; this does
not establish the separate interactive Finder/Dock criteria or owner acceptance. See the
[CI13 evidence](qa/2026-11-16-macos-launcher/raw/macos-pr501-ci-13/README.md) and
[current QA record](qa/2026-11-16-macos-launcher/README.md).
The native evidence upload retains `.tmp/macos-launcher-*` and Swift `codecov` output for seven days.

## Maintained scripts and executable evidence (#264)

`tooling` uses Vitest rather than the Node test runner for ordinary unit tests, so the same V8 provider and all four shared thresholds apply without a second coverage implementation. `pnpm lint` discovers its lint script through the existing Turbo task. Tooling lint covers maintained `.mjs` scripts, perf modules and configs; declaration files and the deliberately malformed TypeScript design-token fixtures are outside that JavaScript invocation. The acceptance test suites `tooling/scripts/reset.acceptance.mjs` and `upgrade.acceptance.mjs` remain independent `node --test` checks of the built app, and are excluded as test code from tooling coverage. Their current-format migration checks remain maintained; only the historical format converters were retired.

The tooling denominator includes every runtime `.mjs` under `scripts/` and `perf/`, plus `vitest.shared.mjs`. Only `*.test.mjs`, executable `*.acceptance.mjs` test suites and the existing fixture directory are excluded. Turbo builds the API and web before tooling tests; direct package commands require `pnpm build` first. Native CLI coverage is attached with Vitest's `autoAttachSubprocess`; production helpers are loaded natively so parent and child V8 byte offsets agree. The numerical gate remains enforced even when a native or load failure prevents a full local pass.

Maintained auxiliary generators are measured explicitly: API-client `scripts/codegen.ts` and `scripts/generate.ts`, web `scripts/generate-icons.mjs`, API `scripts/check-templates.mjs`, and the API's `src/templates/copy-catalog.ts` build entry. Optional output directories let their tests generate into disposable destinations, check exact output and refuse malformed inputs or blocked paths without touching committed outputs. The web's `scripts/**/*.test.ts` include also runs integration assertions over the engine; it does not imply that one-off QA drivers are product source. `scripts/replay-seed-fixture.ts` is an integration corpus, and `scripts/replay-seed-repro.ts` is a historical disposable investigation driver; neither is maintained runtime. The adapter's `packages/adapter-codex/scripts/record.mjs` is a manually invoked provider recorder (`pnpm --filter @graphgoblin/adapter-codex record`), outside ordinary coverage because it requires an authenticated installed provider and spends usage. It is not a provider-free regression gate. No converter or recorder is silently represented as tested runtime.

The MCP lifecycle suite builds its entry first, connects a disposable stdio child with the real SDK, lists tools, calls a disposable API, and checks stdin EOF and invalid/rejected startup exit codes. Linux alone checks native SIGINT and SIGTERM: Windows Node force-kills the child for those signals without running its JavaScript handlers. Forced teardown never establishes graceful exit.

The retained browser measurement seeds historical inbound rows through the repository interface: it does not post untargeted Events or start extra runs. Its append/recovery workload follows the reopened API's returned endpoint instead of fetching from the closed listener. Both corrections have negative baseline evidence and passing bounded workload checks.

The [#264 QA record](qa/2026-10-26-wp-a5b-coverage-gaps/README.md) records exact counted files and exclusions per package, measured coverage, negative gate controls and platform/load limitations.

## QA packet pre-publication check (#524)

`pnpm check:qa --base <ref>` (`tooling/scripts/check-qa-packet.mjs`) is a local, read-only check of the QA packet paths selected for publication. The delivery orchestrator runs it before publishing a packet, under the file conventions in [15 - Issue workflow](15-issue-workflow.md#qa-packet-files-524). It is not part of `pnpm check` or CI and replaces neither: `pnpm format:check` and the CI jobs below remain the full gates, and a passing local check establishes nothing about them.

- **Selection.** The `docs/qa` paths that differ between the merge base of `--base` and `HEAD` and the working tree: committed on the branch, staged, unstaged and untracked, each listed once. Git-ignored untracked files are not selected. The report names the base ref, its commit and the merge base.
- **Checks.** Markdown, as Prettier infers it, is checked in memory with the repository Prettier configuration, even when `.gitignore` or `.prettierignore` hides it from `prettier --check .`; the report marks such pages as checked only here. Other files Prettier would check are checked as it would. Files Prettier would not check (no parser, or ignored raw evidence such as JSON) are retained untouched and listed with their SHA-256, as are `.md.txt` originals. A newly added Markdown file named as an original is refused without a format verdict, so its fix is never to format it.
- **Coverage.** Every selected path is listed as formatted, unformatted, a Prettier error, refused original, retained, deleted or unavailable, with the counts. A path on which Prettier stops with an error, such as a parse error in malformed HTML, has no format verdict: it is listed as `CHECK-ERROR` and counted as a Prettier error, apart from the completed checks and the unavailable paths, with Prettier's message, position and code frame shown under its path on lines marked with an indented bar, and the remaining paths are still checked. The result counts Prettier errors and unavailable paths as not checked. A path that existed at the merge base and is removed from the working tree or the index is a deletion. Any other selected path missing from the working tree (outside a sparse checkout's cone, marked skip-worktree, or an addition committed or staged and then removed) is unavailable: it is reported as not checked and fails the check with scope guidance.
- **Exit codes.** 0 when every selected path passed, including when none changed; 1 when any is unformatted, a Prettier error, a refused original or unavailable; 2 when the arguments, base, merge base or repository are unusable, with no partial report.
- **Content changes only.** Without its index refresh, `git diff` lists every entry whose cached stat data is stale, and no cached predicate settles whether its content changed: Git's own check, behind `git ls-files --modified`, reports a changed cached size without comparing content, as after a CRLF rewrite that `text=auto eol=lf` normalizes back to the indexed blob. An unstaged modification of a path not also staged or committed on the branch is therefore kept only when `git diff --patch` for that path is not empty. To build the patch, Git hashes the work-tree file as it would store it, applying attributes, end-of-line normalization and the index, and compares the contents. A path whose timestamp alone changed, or whose bytes normalize to the indexed blob, is not selected. A real edit or a line-ending change Git stores as it is, such as one in a `-text` original, is.
- **Read-only.** Git runs with `--no-optional-locks`, `--literal-pathspecs` and, for that command alone, `-c diff.autoRefreshIndex=false`: optional locks do not stop `git diff` from writing the index stat refresh it performs after comparing entries whose stat data is stale. Repository and global Git configuration are not changed, and the index and checked files keep their bytes. Prettier checks text in memory.

`tooling/scripts/check-qa-packet.test.mjs` drives the public command over disposable Git repositories with spaced paths and no inherited Git configuration. It covers clean new prose; malformed new Markdown and HTML from a spaced subdirectory; an unformatted CRLF raw original stored as `.md.txt`, retained with unchanged bytes and hash; formatted and unformatted new Markdown originals refused, while a historical `README-original.md`, an `original-final-audit/` page and `original-hash-verification.md` are not; malformed new Markdown under an archive ignore rule, with the control that `prettier --check` passes it; no changed QA path; a cone-mode sparse checkout lacking a selected page beside a deletion; a malformed HTML page on which Prettier stops, sorted before a formatted page, with the control that `prettier --check` stops on it with the message, position and code frame the report carries verbatim under its path, checked from a full checkout and then from a cone-mode sparse checkout whose selected README is a skip-worktree entry rather than a deletion, reporting every selected path, the formatted page after it and the counts, with the index and file bytes unchanged, and then repaired, so that only the sparse omission fails until the restored full checkout passes; staged and unstaged deletions and a removed committed addition; committed, staged, unstaged and untracked combinations and staged and unstaged renames listed once, beside a historical page and an unformatted historical original given only an older modification time, which the plumbing `git diff-files` confirms as stale stat data and which are neither selected nor refreshed, with the index and file bytes unchanged; under the repository's `* text=auto eol=lf` rule and `core.autocrlf=true`, historical pages and JSON rewritten from LF to CRLF only, including a bracketed name that as a pattern would match a changed sibling, which `git diff-files` lists as stale with a changed size while `git hash-object --path` gives the indexed and base blob, and which are not selected, beside a same-size edit given an older modification time, new content written with CRLF and a CRLF rewrite of a `-text` original, which are, with the index and file bytes unchanged and an ordinary `git diff` selecting the same paths; and refused arguments, bases, unrelated history and a directory outside any repository.

## Shared notice convention guard (#626)

`pnpm check:notices` (`tooling/scripts/check-notice-conventions.mjs`) keeps production web source on the shared notice path described under [Notices (Decided, #626)](09-frontend-and-pwa.md#notices-decided-626). The root `pnpm lint` runs it after the Turbo lint pipeline (`turbo run lint && pnpm check:notices`), so `pnpm check` and every run of `pnpm lint` include it. It needs no dependency beyond the ESLint and typescript-eslint packages the repository already uses.

- **Files.** The command reads the files a commit of the whole working tree would hold (tracked files still present plus untracked files Git does not ignore) relative to the repository's top level, whatever the working directory; `--root <repository>` names that top level. It scans their JavaScript and TypeScript source under `apps/web/src/`, except the shared library `apps/web/src/components/ui/`, any `__fixtures__`, `__tests__` or `test` folder, and `*.test.*` and `*.spec.*` files. Only a file read, parsed and policy-scanned counts as scanned.
- **What it reports.** A bounded construction rule (`tooling/scripts/notice-conventions-rule.mjs`) reports a native `<button>`, a `role` of `alert` or `status`, and an `aria-live` of `polite` or `assertive`, whether written as JSX, through React's `createElement`, or with `document.createElement` and `setAttribute` on an element taken from `document`. It resolves local `const` literals, props objects and aliases, conditional alternatives and a prop's last write. A role or live value it cannot resolve is reported for review; an unknown spread alone is not.
- **Exceptions.** `tooling/scripts/notice-conventions-exceptions.mjs` lists each allowed site by name, exact file, lexical owner, `v1:` identity, category (`domain-control`, `field-validation`, `ongoing-progress` or `control-announcement`) and the purpose a reviewer confirmed in the source. A reported construction prints its owner and identity; one without a named owner cannot be excepted. The identity hashes the parsed construction and its resolved values, not positions, comments or raw spelling, so reformatting keeps it while changed words or attributes make the entry stale. Each entry must match exactly one construction in a scanned file. Validation checks each entry's shape, that its purpose is specific (at least 20 characters and more than one word), and that `domain-control` is used exactly for a button; whether a purpose is true is the reviewer's judgement, not owner acceptance or an accessibility certification. Optional outcome prose belongs in `Notice` and is never an exception.
- **Fail closed.** The policy runs in an ESLint `Linter` of its own with inline configuration off, so no `eslint-disable` or `eslint` comment changes it; ordinary lint keeps its own directives. A construction without its exception, an exception that is stale, bound to the wrong owner, ambiguous (matching more than one construction) or of an incompatible category, a path that is not normalized, and a file that could not be read, parsed or linted are problems, and so is an exception whose file was not scanned (`unscanned`: deleted, ignored or unparsable). A malformed or duplicate registry entry, a Git failure, a root that is not its repository's top level, or a tree with no applicable file stops the check.
- **Exit codes.** 0 with no problem, after printing how many files it scanned and how many reviewed exceptions the registry holds; 1 with each problem listed as `file:line:column: [kind] message`; 2 when the check could not run, including an unknown argument.
- **Limits.** It is not a semantic DOM, rendering or accessibility audit. It does not load modules or follow calls, evaluate computed keys or object mutation, resolve JSX tag aliases, or see `createPortal`, `cloneElement`, `innerHTML`, other framework factories, inferred DOM types, `window.document`, or elements reached through parameters, refs or `let` bindings. A `const` props object that is mutated, passed on or returned keeps its known keys as uncertain rather than proven safe.
- **Regression.** `tooling/scripts/notice-conventions-rule.test.mjs` covers the rule, and `tooling/scripts/check-notice-conventions.test.mjs` drives the scan and the command over disposable Git repositories and the live production tree.

## Test layers (Decided)

| Layer                                 | Tooling                                                                             | What it proves                                                                                                      |
| ------------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| Unit: `contracts`, `domain`, `engine` | Vitest with fake ports and a fake clock                                             | Graph validation, patch application, exit criteria, state machine, every node handler, crash recovery, cancellation |
| Unit: adapters                        | Vitest with recorded fixtures and in-memory SQLite                                  | Event normalisation, repository behaviour, scheduler timing, signature verification                                 |
| Unit: `apps/api`                      | Vitest with Fastify inject and in-memory SQLite                                     | Every route, validation errors, auth, SSE framing and resume                                                        |
| Unit: `apps/web`                      | Vitest with Testing Library, jsdom, fake IndexedDB and the `FakeApi` fetch boundary | Components, hooks, stores, thread projection, editor validation, update toast                                       |
| End to end                            | Playwright against a built app with a seeded database and a fake harness            | Draw a loop, publish, run, watch events, provide input, cancel                                                      |
| Live smoke                            | Manual, separately authorized `LIVE=1` checks                                       | Small provider calls to detect SDK drift; outside the provider-free CI gate                                         |

The Codex plugin assembly tests use a fresh temporary directory per test and retry temporary-directory cleanup on Windows. MCP entry fixtures and a fake package layout keep these tests independent of build output. The three tests that copy plugin directories have a 20 s timeout: repository-wide parallel runs can exceed Vitest's 5 s default for filesystem I/O. The other tests in `plugin.test.ts` retain the default timeout.

The infrastructure HTTP tests use a local server with an unanswered route for timeout checks and destroy all accepted sockets in teardown. They assert `TimeoutError` and use a pre-aborted caller signal to check `AbortError`, avoiding races between response and abort timers. Ordinary probe and webhook requests allow 20 s for machine load; the timeout test also has a 20 s test budget.

The Codex readiness probe-directory tests (`packages/adapter-codex/src/probe-directory.test.ts`) run each case as owned work (#466). When Vitest abandons a case after a timeout or a cancelled run, it aborts the test context's signal and goes on to the case's finish hooks while the case body may still be running. The fake CLI runner passes that signal to `runCli`, so the running fake CLI is killed and no further one starts. The finish hook waits for the body, including the adapter's own probe-directory removal, and for every fake CLI process to exit; only then does it restore `TEMP`/`TMP`/`TMPDIR` and remove the case directory, so the next case sees none of its calls. A failure the body reaches after the abort is reported with the timeout. A run cancelled after a case has started but before its body runs, as during its `beforeEach` hooks, still enters the body with the signal already aborted; the case then starts nothing and throws the abort reason, so Vitest reports it as cancelled, as it does the cases it never started. The lifecycle regression cases drive a probe case through a simulated abandonment and are owned the same way: their own Vitest case's abort also abandons the simulated case, and their finish hook waits for the whole test body, including its fault restoration, and finishes the simulated case if an early failure left it unfinished, before the next case starts. A lifecycle test whose case is aborted while its body awaits, before it enters its probe case, ends with the abort reason that the probe case throws on entry: the same object Vitest reports as the case's timeout or cancellation, so the hook does not report it again, while it still reports any other late failure, even one with the same message. Further regression cases enter a probe case and a lifecycle test after their simulated Vitest case was aborted, abort a lifecycle test's own case while its fake CLI runs, and abort a lifecycle test's case while its body awaits before its probe case. The 5 s default timeout and the long-path, collision and creation-fault assertions are unchanged. Since #506 the adapter's runner waits for a killed fake CLI to close before the adapter removes its probe directory; the case's own wait for every fake CLI and its root removal remain, for a probe directory the adapter could not remove or left in place after a check that did not confirm that it stopped.

The #506 regression cases drive `runCli` in `cli.test.ts` against a controlled child under fake timers and against real Node processes. The controlled cases check that a timeout or cancellation stays the result whatever exit code or error follows, that the child gets one `SIGTERM`, then one `SIGKILL` halfway through the two-second cleanup allowance only if it has not exited, and that the call ends with `terminationUnconfirmed` when the allowance runs out. They also check that an already cancelled call spawns nothing and that a start failure is reported at once, leaving no timer, listener or termination request. The native cases check that a timed-out or cancelled process has exited when the call returns. `probe-directory.test.ts` checks natively that a timed-out fake CLI is asked to stop and closes, and that only then is its probe directory removed, with the typed timeout kept and nothing left. It checks that a missing executable is reported without waiting. With a controlled runner, it checks that a timed-out check that did not confirm that it stopped keeps its typed timeout and gains the fixed not-stopped problem while the probe directory stays in place, with no removal attempted, and that the same timeout after a confirmed close removes the probe once; the case removes a retained probe with its own root. Against the earlier preflight, which removed the probe after an unconfirmed stop, the retained-probe case fails. With an injected removal fault, it checks that the fixed removal problem follows the check's own, without paths or raw messages. `isolation.test.ts` cancels a turn while the adapter's own runner lists MCP servers on a fake CLI that never answers. The listing process closes before the turn settles, and no turn reaches the SDK's argument-recording fake CLI. With the earlier runner, 13 of these cases fail. Controlled runner results then mark the listing process as not confirmed stopped after its deadline, after another error, or after the turn was cancelled. In each case the actual harness fails the turn, and `cancel()`, with `HARNESS_TERMINATION_UNCONFIRMED` and the fixed listing message. It announces no session or submission, and no turn reaches the fake CLI. Output, path and error-text canaries reach neither the error, the events nor the log. Direct `configuredServers` cases check that the listing's error is non-retriable and not submitted, and that only this call's own deadline or cancellation wording is named. These cases supply the runner's result, so they check the adapter's mapping, not that a real process outlived its kill. With the earlier listing, all eight fail.

The Codex live smoke suite (`src/live.test.ts`) creates its working directory in a `beforeAll` hook, whose teardown removes it after the suite passes or fails (#511). Vitest runs a skipped suite's body to collect its cases but not its hooks, so an ordinary run creates nothing. `live-collection.test.ts` runs Vitest itself on that file in a child process, with the child's `TEMP`/`TMP`/`TMPDIR` in a directory the case owns. With `LIVE=0` all four cases are skipped and no `graphgoblin-live-*` directory appears; the earlier collection-time allocation fails this case. With `LIVE=1` and only the no-turn `passes preflight` case selected, exactly one fixture exists while the case runs and none after the suite, whether the case passes or fails. Each child installs `src/fixtures/live-collection-setup.ts` as a setup file. It replaces the harness's preflight with a controlled one and refuses every turn, so no Codex CLI, owner configuration or model request is reached; `CODEX_HOME` also points to an unused path. The setup file imports nothing from Vitest, so the package source gains no test-only dependency.

Domain adversarial probes run untrusted expressions in disposable native Node processes. Their shared TypeScript source loader uses `node:module.register`, available on the verified Node 22.14 baseline, and requires no prior build. Heap caps, external watchdogs, evaluator deadlines and rejection assertions remain enforced; the loader does not patch the evaluated component.

Historical conversion tests, their frozen `V2*`/`V3*` contracts and the offline format-conversion acceptance were retired on 2026-10-18 with the converters ([ADR-0042](decisions/ADR-0042-explicit-resets-replace-conversion.md)); the explicit reset is checked end to end by `pnpm test:reset` after `pnpm build`. `pnpm test:upgrade` now checks only ordinary current-format schema/data migrations and startup preservation; it does not load or convert older formats.

`apps/api/src/guide-examples.test.ts` extracts the visible `guide-example` markers in guides 02 and 03, validates their JSON with current contracts, then imports, saves, publishes and executes the loops through Fastify inject over disposable in-memory SQLite and the fake harness. It also exercises the HTTP requests represented by the command examples; it does not launch a shell. Every fenced block is inventoried in a named test. The MCP suite in `apps/mcp/src/mcp.test.ts` also extracts `start-mcp` and starts it by its exact loop name over the SDK transport against the disposable API, with the fake harness. The first-summary graph runs with a scripted fake response; its paid Codex variant is explicitly excluded from provider execution because it needs an installed authenticated provider and consumes usage. Run the check with `pnpm --filter @graphgoblin/api exec vitest run src/guide-examples.test.ts`.

The web unit and coverage suites use at most two isolated Vitest thread workers, bounding simultaneous jsdom/V8 work on shared hosts while preserving per-file isolation. Threads avoid a separate Windows fork startup for each file: a measured coverage run lost one file to Vitest's fixed 60-second fork-startup watchdog. The deterministic 300-graph routing correctness corpus keeps every seed and its more-than-3,000-route geometry/count assertions; its execution watchdog is 180 seconds after a measured 105.6-second V8 coverage run exceeded the old 60-second allowance. Other unit deadlines, all native browser performance limits, coverage thresholds and denominators stay unchanged. The #241 QA report records the pool and execution-budget evidence. CI continues to run one package at a time for repository coverage.

## Fake harness (Decided)

`packages/engine` ships a `FakeHarness` that replays scripted sessions: items, usage, a final text, an optional structured result, and optional failures. It is used by engine tests, API tests, and E2E, so the whole product is testable without tokens. The Codex adapter's fixtures are JSONL captures of real sessions used only by the adapter's own tests.

## Chat voice composer and off-turn dictation (#623)

The two clients share the composer. Check the default manual path and the opt-in dictation path separately.
Use disposable gateway stores and synthetic audio.

- In Voice message, record, finish and append a clip. Check playback, animation, reduced motion, cancellation
  and confirmation. Only Send submits the complete message. Check keyboard focus and reuse of a kept draft.
- Choose Dictation in Settings. Verify the guided route, finish a recording, edit the draft and explicitly send.
  The transcription request must create no upload, turn or run. Check cancellation, a failed response,
  a late result after a conversation change, and an unavailable guided route.
- Check gateway admission with the owner and a paired client. Verify bounded WAV input, a single transcription,
  busy and unavailable responses, route selection and cleanup. Exercise malformed and oversized input,
  unavailable provider configuration and shutdown. Compare the generated response schema with the contract.

The web tests live in `apps/web/src/chat`, `apps/web/src/lib/composition-mode.test.ts` and
`apps/web/e2e/chat-voice.spec.ts`. API tests use `apps/api/src/chat.test.ts` and `apps/api/src/chat`.
The browser cases exercise the audio worklet with public fixture audio. Controlled transcription results
exercise draft handling. Physical microphone continuity and wake and speech qualification belong to #720.
See [ADR-0094](decisions/ADR-0094-configured-off-turn-dictation.md).

## Local Goblin hands-free (#902)

[ADR-0098](decisions/ADR-0098-local-goblin-hands-free.md) defines the privacy and handoff contract.
Run automated cases on a separate origin/profile with synthetic audio, disposable pairing and a
disposable gateway store. External actions must be disabled. Record candidate and built revision,
environment, fixture identity, expected and observed result, counts and the evidence boundary.
Do not commit household audio, credentials, device IDs, private hostnames or raw recognition logs.
The matrix below is required acceptance, not a record that any row has passed.

| Boundary                     | Reproducible check and expected observation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Local privacy                | With no wake, ordinary speech/noise, near phrases such as “Hey global” or “Hey gobbling”, a wake alone and mute, inspect network, storage and logs. Expect zero audio uploads, turns and runs; no captured audio or transient recognition words in persistence/logs. Model-cache writes are identified separately.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Exact PCM                    | Feed known mono PCM with marked first/final request samples, with and without a pause after “Goblin”. Decode the resulting WAV, compare the boundary and final frame, and inspect local Whisper output. Expect no wake/pre-wake samples, preserved first/final request words and exactly one upload, one admitted request and one top-level run. A transcript alone is insufficient.                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Wake-to-request wait         | Say the wake, pause longer than the selected silence interval but less than five seconds without detected speech, then begin the request (for example a three-second pause with the 2.5-second default). Repeat before and after final wake alignment. Expect no premature finalization or upload, then one complete request. Also sustain unrecognized VAD-positive audio beyond five seconds of wall time: inactivity is counted from the later of candidate observation or the last detected-speech frame. Five seconds of inactivity with no verified request abandons the wake, while overall capture bounds and the ten-second final-ASR deadline still apply.                                                                                                                                           |
| Preceding speech             | Feed ordinary speech or noise immediately before a valid wake and a long request, including a constrained partial with preceding unknown words. Expect timely tentative capture and final aligned verification; only request PCM may upload. A suffix candidate alone never bypasses final phrase/request proof.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Recognition throughput       | Feed synthetic audio to the real engine at microphone pace on the target device, first with a new engine and again after a reset, and include near phrases. Expect standby audio to reach only the constrained recognizer, both requests to verify, near phrases to be rejected and no overload. Force more than ten seconds of recognition lag and expect the client to stop with the truthful "could not keep up" message. A verification still in progress must not count as wake inactivity. Follow a false candidate with a real wake without a five-second gap and expect the real one to be heard. Speak again after a silence longer than the limit, before a slow first verification has finished, and expect only the original request in the upload.                                                |
| Noisy endpoint               | Mix steady noise and short loud clinks with a request and continue the noise long after it, including at 12 dB below the talker, plus a television 18 to 25 dB below. Expect one automatic Send soon after the silence interval, without the trailing sound. Repeat with 3 to 15 seconds of steady noise before the wake, a crash or louder voice just before it, a loud burst inside a long request, a question 8 to 16 dB below the wake phrase, also through the browser's gain and noise processing and straight after other talk, and a sentence that fades; expect the whole request. Say the wake phrase alone over a television 16 to 25 dB below; expect no automatic Send of seconds of television. Record whether the wake returns to standby, because browser gain control can still hold it open. |
| Sample timing                | Drive the capture core with a deterministic 16-kHz clock at 2.49, 2.50 and 2.51 seconds and an adjusted silence interval. Exercise speech at the deadline and while an automatic flush acknowledgement is pending. Expect resumed speech to cancel silence finalization and continue one clip.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Single handoff               | Race automatic Send, manual Send, Cancel, double wake and repeated controls. For manual Send, continue speech while recognizers finish after the flush acknowledgement: expect all frames through the acknowledged endpoint, prompt microphone release, no later samples added, no hang and one payload. Also inject empty/stale boundaries, sequence/ack errors, nonfinite input and recording limits; expect no empty, unverified or duplicate send.                                                                                                                                                                                                                                                                                                                                                         |
| Lifecycle                    | Exercise denial, revocation, unplug, track mute/end, audio/context interruption, page termination, conversation/credential change, playback, disable and deliberate mute during capture. Expect capture/lease release, no late send, explicit truthful state and safe Resume. Restart while deliberately muted and expect no capture.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Playback removal             | Play a draft preview, then Send or Remove it while playback is active. Expect suppression during playback, reconciliation when the media element disappears, and usable hands-free controls afterward; no permanent playback pause or self-triggered request.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Stalled worklet              | Stop chunks permanently or emit processorerror while standby or capture is active. Expect a bounded interruption, truthful unavailable state, released microphone/lease and no upload; a mic indicator or stale standby label is not success.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| One microphone               | Hold setup, manual voice or dictation, then attempt hands-free in the same and a second tab, including a pending permission request. From armed standby, choose manual Voice message and Dictation separately: the first deliberate press must release this tab’s hands-free lease and start the chosen capture. Expect one origin-wide owner, correct busy guidance for another owner, no stolen stream and preserved drafts. Without Web Locks, hands-free is unavailable.                                                                                                                                                                                                                                                                                                                                   |
| Submission/recovery          | Exercise offline/reconnect, busy chat, changed readiness, an existing typed/voice draft, a lost upload or turn acknowledgement, and a waiting PWA update. Expect fixed identity, current-state eligibility, synchronous dirty/update protection, existing upload/request IDs, GET-only uncertain recovery and no automatic command replay.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Asset lifecycle              | Start with no model cache; load versioned same-origin worker/WASM/model assets, then check a warm reload and offline asset availability. Verify pinned integrity/notices, worker failure and interrupted loading. Expect no external detector/provider request and no capture after failed loading. An IndexedDB model-cache hit alone does not prove offline PWA startup.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Reload and local Resume      | Reload or open a new tab with saved enabled/unmuted preferences. Expect Paused, an immediately usable Resume explanation/button, and zero AudioContext, recognizer/model initialization or microphone capture before the local gesture. Resume starts that tab; a successful request/reply rearms within the page without another click. Separately verify saved Mute remains Muted and default-off remains Off.                                                                                                                                                                                                                                                                                                                                                                                               |
| Compact controls and reading | Retain the existing default-Off long-reply guard at 320 × 640 with 200% text. Repeat for enabled standby/Mute and paused/Resume: at least three lines of reply must remain readable in the unobscured band between the visible header and composer, with hit tests landing on the reply; status/actions stay wholly in the viewport. Check visible consent before direct Enable, open Hands-free options by keyboard, verify its privacy/blocked/startup/recovery/settings content, then close and expect focus on its trigger. These geometry and dialog cases require browser evidence.                                                                                                                                                                                                                      |
| Existing paths               | Separately exercise text, manual voice, playback and editable dictation with explicit Send; read a saved recipe and save/load an isolated recipe. Use local Whisper with cloud fallback off. Expect existing pairing, conversation identity, recipe content and draft/update behavior preserved.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

Focused code and worklet tests live under `apps/web/src/chat/hands-free/`; recorder import,
microphone arbitration and `ChatSurface` integration remain under `apps/web/src/chat/`, with
Goblin preferences and controls under `apps/web/src/goblin/`. Unit tests with injected recognition
or media prove the supplied decisions and races. Browser tests with fake capture devices prove
browser wiring and submitted bytes only. An actual local model exercised with synthetic audio
on a Mac proves that model/browser combination only. Report those three evidence types
separately from physical microphone and Raspberry Pi results.

### Required Raspberry Pi acceptance

Use the owner's consented speech or controlled playback through the actual Pi microphone. Record
Pi model/CPU architecture, OS, Chromium version, browser tab or installed-PWA mode, build revision,
selected microphone and permission state. Do not enable ambient listening merely to run tests.
With a recipe visible, speak a harmless question beginning “Hey Goblin” and verify one request-only
upload, one turn/run, the local Whisper transcript, one reply on that same client and a return to
standby. Repeat immediately after “Goblin” without a pause and with a pause; inspect decoded PCM
for clipping and wake leakage. Include wake-only, near/far speech, ordinary kitchen noise and
other audio playing. Record trial denominators, accepted wakes, misses, false triggers, clipped
requests, response latency, CPU and memory.

Run a timed foreground and hidden/background soak. Record duration, visibility transitions,
audio-frame continuity, resource use, interruptions and recovery, rather than treating a live
microphone indicator as evidence. Check mute, disable, permission revocation, unplug/reconnect,
restart while muted, unmuted reload followed by local Resume, and safe PWA update with the
existing pairing. If browser suspension fails
the requirement after supported remedies, keep the result unqualified and compare measured
runtime alternatives with the owner before changing scope.

For home routing, use dry runs only in fresh chats and after restart. Verify kitchen's implicit
room targets the main floor (kitchen and living room), bedroom's implicit room remains Office,
and each device's explicit cross-room request overrides only that request. Inspect target
membership and confirm zero device writes. These workflow checks are separate from audio/wake
acceptance; do not fire a live smart-home action to prove capture.

Repeat the applicable checks on the exact verified merged build and installed client. Record
merged, deployed, browser-tested and verified-on-Pi states separately. Actual Pi checks that have
not run remain pending and prevent claiming the full #902 device outcome complete.

## Adversarial QA (Decided)

The owner's chosen strategy for UI quality is heavy evaluation by adversarial QA agents rather than restructuring the UI for testability. Each milestone that touches the UI ends with a QA pass run by subagents equipped with the Playwright MCP server and computer use. The playbook:

1. Seed a database with representative loops: a two-node loop, a loop with every node kind, a loop with a subloop, and a loop waiting for input.
2. Give the QA agent the acceptance criteria for the milestone and the instruction to break the feature: unusual inputs, rapid repeated actions, reloads mid-flow, lost connections, narrow viewports, keyboard-only use.
3. The agent records every defect with steps, a screenshot, and the console log, and files them as issues.
4. Defects are fixed before the milestone closes. A regression test is added for each defect that can be reproduced in a unit or E2E test.

This process complements, and never replaces, the coverage gate.

The first pass (WP-D2, 2026-10-03) drove the built app with Playwright on Microsoft Edge and attacked the API directly; its defects, fixes, and open gaps are in `qa/2026-10-03-wp-d2.md`. Its regressions live in `apps/web/e2e/qa.spec.ts` and `apps/api/src/qa.test.ts`. The E2E server (`apps/web/e2e/server.ts`) has a loopback control port, published to specs as `GG_E2E_CONTROL_URL`, that scripts the fake harness (`POST /harness/script`, with `items` as a count for long streams), toggles decider availability, sets structured responses, reads the model and effort of harness requests, polls timers, and starts extra API instances (`POST /apps` with `requireApiKey`, which also mints a key; `POST /apps/live` with the real adapters). `apps/web/e2e/live.spec.ts` builds, publishes, and runs a one-turn inference loop against Codex through the UI and is skipped unless `LIVE=1`.

Exit evidence after the decision-gate redesign (#129) has a [capability inventory](qa/2026-10-18-exit-evidence-inventory.md) and a [self-contained owner review](qa/2026-10-19-wp-g4-exit-evidence/README.md). The review builds an isolated instance on port 5641 with disposable data and imports three loops from the same folder. Its browser regressions are in `apps/web/e2e/exit-primitives.spec.ts` and `apps/web/e2e/classifiers.spec.ts`.

Reset removal checks (`apps/api/src/reset/tree.test.ts` and `reset-identity.test.ts`) use real disposable temp directories, junctions on Windows and symbolic links elsewhere. They replace a planned file, the data-directory root, kept ancestors and a planned directory, with untouched replacement/outside-byte controls and an unchanged-plan control. The public `runResetCli.write` boundary changes the tree at `Removing:` or after an earlier target; exit 1 names the changed path and reports completed, partial and remaining targets, and a fresh plan on rerun finishes. Each entry carries the bigint `lstat` identities of the root, all physical ancestors (even kept database folders), and itself, captured while planning under the lock and checked root first immediately before removal. Node has no handle-relative removal: the checks narrow but cannot eliminate an external-process race between the check and `unlink`/`rmdir`. GraphGoblin itself cannot change the tree concurrently because reset holds the data-directory lock. `pnpm test:reset` remains the built CLI process control. `reset-sockets.test.ts` creates real Windows AF_UNIX reparse points with the native fixture (Node's pipe listener cannot create them on this runtime), and checks actionable refusals at the root, in a run workspace and as the database, in both modes, with all bytes and the socket preserved. Inspectable special files retain the existing `other` policy; uninspectable entries are never followed or blindly removed. `reset-copy-lifecycle.test.ts` kills real built CLI processes with Node's `child.kill()` while the dry-run or locked plan has a complete store copy. The copy owner independently supervises a SQLite worker, checks CLI liveness every 250 ms, waits for worker exit and removes its copy. The next reset reaps only exact-prefix, marked physical directories with matching identities and provably dead owner/worker PIDs, rejecting links and unexpected contents and removing the marker last. Live, malformed, unmarked and similarly named controls remain untouched. Temp housekeeping can change only proven reset copies during a dry run; no data-directory byte changes. The tests do not replace real termination with callbacks or taskkill.

Issue #611's versioned native verifier is kept in `docs/qa/2026-11-30-reset-tooling-611/`. It assigns separate physical temp directories to the real fixture seeder and the six existing built reset CLI calls, inventories all residue without filtering, and refuses incomplete candidate/source/build bindings. Its committed contract and admission examples do not authorize a run. The [independent QA record](qa/2026-11-30-611-independent/README.md) reports the single admitted native qualification as `verified:true` for candidate `79afe7d163821c563c3334d588dd3bfd028f62a2` against `0f8a1f97a3f43c4d96619b0862f9f80276e24f90` on one Windows/NTFS host: six positive reset CLI calls and one refused mismatch. The verifier changes test tooling only; no product reset change was made. The historical sidecar failure's cause remains UNKNOWN, and no other platform or filesystem is qualified.

Locked-plan safety is tested through the public `runResetCli.readStore` dependency in `reset-locked-plan.test.ts`. A readable preview followed by an unreadable locked read refuses before removal (even with no matched workspace), naming the cause and requesting a rerun. The command also refuses if the locked plan would keep a preview-selected run workspace path or its parent, including when two successful reads yield different run IDs. The acquired lock is released and a full tree snapshot proves that the database, all sidecars, artifacts, all workspaces and unrelated bytes remain unchanged. Both reads unreadable still allow the damaged-store reset, keeping unmatched workspaces; an unreadable preview followed by a readable locked read uses the locked IDs. A real built copy owner is killed using Node's `child.kill()` while its full copy exists during the locked read. A native Windows file-sharing lock exercises actionable stale-copy cleanup refusal, subsequent successful cleanup and the precise unchanged-data-directory message. UTF-8 baseline failures and gate evidence are in the [D3 record](qa/2026-10-19-wp-b3-reset/d3/README.md).

The [WP-B3 QA record](qa/2026-10-19-wp-b3-reset/README.md) holds the owner's manual check of the current-format refusals and the explicit reset (#266, #188) on port 5650 with disposable directories, its seed helper `seed-format3-store.mjs` (QA tooling that writes a format-3 store; nothing in the build or the gates imports it), and a summary of the automated evidence: the real-filesystem reset tests, the device-draft Edge spec and `pnpm test:reset`.

## CI gates (Decided)

`.github/workflows/ci.yml` runs seven jobs on pushes to `main` and pull requests. The jobs are macOS launcher, Windows launcher, Repository checks, Coverage, Gates, Browser and Template image. A failure in any job fails the workflow. Jobs use separate runners. Gates waits only for Repository checks and Coverage. The macOS launcher reports separately from that aggregate, so Gates can pass while the macOS job fails. The steps below describe the execution order within each job.

The `Gates` status is a stable aggregate context ([ADR-0084](decisions/ADR-0084-independent-ci-lanes-behind-gates.md), #488). Coverage and the repository checks run as two independent jobs, so neither one's duration can keep the other from finishing, and the final licence, docs, contrast and audit checks no longer wait for coverage.

The `repository-checks` job (**Repository checks**, 30-minute job budget) runs:

1. Install with a frozen lockfile.
2. Build every package and app (`pnpm build`).
3. Reset, recovery, atomic owner publication, Chat restart, wait restart, prompt restart, webhook retry and current-format migration acceptance (`pnpm test:reset`, `pnpm test:recovery-process`, `pnpm test:owner-publication`, `pnpm test:chat-restart`, `pnpm test:wait-restart`, `pnpm test:prompt-restart`, `pnpm test:webhook-retry`, `pnpm test:upgrade`).
4. Typecheck every TypeScript package, test files included (`pnpm typecheck`; `tooling` is JavaScript and is covered by lint and its coverage gate).
5. Lint and formatting (`pnpm lint`, which runs the Turbo lint pipeline and then `pnpm check:notices`, and `pnpm format:check`).
6. Declared workspace layer rules (`pnpm check:layers`).
7. Migration generation is a no-op (`pnpm check:migrations`): generate against a temporary copy of shipped migrations and fail if Drizzle writes SQL.
8. Design token guard: no palette classes or colour literals in web components (`pnpm check:tokens`).
9. dependency-cruiser: dependency rules and no circular imports (`pnpm check:deps`).
10. Shipped templates and deliberate-invalid refusal (`pnpm check:templates`).
11. Licence allowlist check over the full dependency tree (`pnpm check:licenses`).
12. Generated reference docs are current (`pnpm check:docs`).
13. The decision index links every ADR and gives each row a title and recorded status (`pnpm check:decisions`).
14. Every draw.io diagram opens and is linked from a doc, and no Markdown link points at a missing diagram (`pnpm check:diagrams`).
15. Design token contrast table is current and every enforced pair passes (`pnpm check:contrast`).
16. Dependency audit for known vulnerabilities, failing on high and critical (`pnpm audit --audit-level=high`). An advisory may be accepted only when the vulnerable package is test-only and unreachable from shipped code; each accepted advisory is listed under `auditConfig.ignoreGhsas` in `pnpm-workspace.yaml` with its reason and the condition for removing it, and recorded in the CHANGELOG.

A failing step stops the job and GitHub records the later steps as skipped. A failure therefore leaves the rest of that job unreported, never passed.

The `coverage` job (**Coverage**, 35-minute job budget) runs:

1. Install with a frozen lockfile.
2. Build every package and app (`pnpm build`), the same full build as Repository checks, so every suite sees the original built inputs.
3. Install the locked Chromium build for the tooling browser measurements (`pnpm --filter @graphgoblin/web exec playwright install chromium`) and verify real headless startup and shutdown.
4. Unit tests with coverage thresholds, with one package at a time (`pnpm exec turbo run test:coverage --concurrency=1 --log-order=stream --log-prefix=task`). Output streams with task prefixes so a timeout retains the active suite's available output. The step has a 30-minute cap inside the job budget.
5. Upload the package `coverage-summary.json` files as the `coverage` artifact after every outcome (a warning when none exist), and write the coverage step's outcome and the number of retained summaries to the job summary. Summaries from a failed, cancelled or timed-out step are partial and never establish a passing gate.

Coverage relies on Chromium's shared libraries already present on GitHub's hosted `ubuntu-latest` image (#794). It downloads the browser pinned by the frozen Playwright dependency without installing OS packages. The smoke uses the tooling measurement's `dependency('@playwright/test', 'web')` helper with Node's `--experimental-import-meta-resolve` flag and launches the same default Chromium executable with `headless: true`. It prints success only after `browser.close()` completes. A missing executable or shared library, or a failed launch or close, fails the step and Coverage; there is no alternate browser or skipped smoke. The separate Browser job retains its Edge installation with OS dependencies.

The workload is unchanged: the same packages, tests, thresholds, worker settings and serial order, with no sharding, retry or remote cache.

The `gates` job (**Gates**, 2 minutes) needs both jobs and runs with `always()`, so it is evaluated even when either job fails, is skipped or is cancelled. It checks out nothing, holds no token permissions, writes both results to its log and job summary, and succeeds only when both results are `success`. Any failed, cancelled, skipped or missing result fails it. It is never skippable, because a skipped job would satisfy a branch rule that requires it. A run cancelled because a newer commit superseded it therefore ends with a non-green Gates. The workflow keeps `Gates` as the one stable status context for such a rule. A read-back of `main` on 2026-11-17 found no branch protection and no rulesets, so no platform-required check is configured. Read individual command results from the Repository checks and Coverage jobs.

Budgets come from the retained #485, #487, #490 and #501 logs (summarized in ADR-0084). The original 30-minute lane budgets and 25-minute coverage cap were this change's architecture choice, made from those measurements; they are not an owner requirement. The slowest coverage step that emitted every group took 20m22s. Two attempts against the original 30-minute deadline were cut off at 20m08s and 20m16s, with tooling and both plugin groups still outstanding; tooling alone took 99 to 133 seconds in comparable runs. On those slow runners the original 25-minute cap left about 2.5 minutes, not the 4.6 minutes it left over the slowest complete run. Under that original cap, a coverage run that exceeded the limit failed Coverage and therefore Gates; its partial reports were still uploaded. Measured setup before coverage took 1 to 1.5 minutes. Exhausting a whole job budget, or losing the runner, could still prevent the upload.

On 2026-12-05, the bounded #667 amendment changed only the Coverage step cap from 25 to 30 minutes and the Coverage job budget from 30 to 35 minutes. The actual failed run 47567340754 reached the 25-minute step cap while coverage was still progressing: 223 web files had completed, 47 during the final minute, including a file completed 0.894 seconds before cutoff. The cap cancelled the run; this evidence establishes neither a specific hang nor a host cause. The unchanged head was not blindly rerun: the admitted change grants five more minutes while retaining the five-minute setup and report margin. Repository checks remains 30 minutes, Gates remains 2 minutes, and other job budgets, commands, tests, workers, thresholds and artifact behavior are unchanged. The additional five minutes is a bounded allowance, not a measured necessary duration or a pass guarantee.

The `windows-launcher` job (**Windows launcher**, 50 minutes) installs, builds and runs `pnpm test:windows-launcher` with its unchanged assertions, timeouts, TAP output and stdout records. It used to upload `.tmp/windows-launcher-*/`, which never produced an archive. The uploader's documented default excludes hidden paths, including everything below a dot-directory such as `.tmp`. The fixture trees also hold stores, keys, shortcuts, binaries, hard links and junctions to the checkout, none of which may be exported. Bounded typed evidence replaces them (#496):

- **Prepare.** After the build step, `node tooling/scripts/windows-launcher-evidence.mjs init` creates a fresh, non-hidden `windows-launcher-evidence-XXXXXX` directory directly below the runner temp folder, outside the checkout and every fixture. It needs only the checkout and Node, so it runs whenever Node setup succeeded and the run is not cancelled, including after a failed install or build, which are then recorded as not run. It writes `manifest.json`, which binds the repository, workflow reference, job key, run ID and attempt, event, ref and SHA, and the event head and base. It also binds the checked-out commit, its tree and its parents read from the commit header, so a shallow merge checkout can be compared with the event, plus the runner image and the Node version. Missing or malformed values are recorded as null and listed under `unavailable` (the event base only for a pull request). A preparation failure fails the job but cannot skip install, build or the native command: the native step runs after every successful build, then receives no evidence directory, and nothing is finalized or uploaded.
- **Record.** The native step receives only that directory, through `GG_TEST_WINDOWS_LAUNCHER_EVIDENCE_DIR`. The suite reads it once, removes it from its environment before any child starts, and appends typed records to `observations.ndjson` synchronously as they occur. The records cover the start and end of every test and subtest; every child process's tool and mode, exit code, recognised error code, signal, kill state, configured timeout, elapsed time, stdout and stderr byte counts and a closed diagnostic class recognised from its stderr; checkout-alias link type, target match, release and unlink disposition; lock-contention owner counts; gateway drain, window-fixture and contender cleanup; and each fixture root's existence and type at exit, observed with `lstat`. Fixtures are identified only by their random six-character suffix. Each top-level native test runs as one recorded case (`installer`, `launcher`, `checkout-alias`, `lock-contention`, `bounded-logs` and `warm-review1`), so its fixture and cleanup records carry that case and its subtest; such a record written outside every case has no scope and is rejected, while a child process outside every case is recorded for the suite.
- **Privacy.** A record holds closed enums, bounded integers, booleans and validated identifiers only: no path, argument, environment value, key, token, store byte, command output, error message or log text. Records with missing, extra, invalid or mutually inconsistent fields become `rejected` records. So does a second statement of a once-per-run fact (each test and subtest start and end, each link kind's alias outcome, each alias round and each contention trial), and any of the recorder's own lifecycle or fixture-state types written through the public API.
- **Bounds.** Each record is at most 1 KiB and the file at most 1,024 records and 192 KiB, with room reserved for the closing records. Records beyond that are counted as omitted after one `overflow` record. The manifest is capped at 8 KiB and the result at 16 KiB, so the archive stays below 256 KiB.
- **Failures.** A failing test or subtest also prints its typed end record and its last child record to stdout. A test or subtest ends when its body settles or as soon as node:test stops waiting for it, whichever comes first (#534). node:test stops waiting when it cancels the test (the test's own timeout, or a parent or the whole run that finished first) or when the test starts after its parent ended. Such a test is recorded as failed at that moment, as node:test reports it, with a failure kind and no error code or exit status. The first failure recorded is kept: a later return or throw of the cancelled body adds no second end and is not rejected, and a body that failed before it was cancelled keeps its own failure fields. The body keeps running, so cleanup and child records it writes afterwards stay in its own test's scope. Subtests still running when their parent ends count among the parent's failed subtests. An evidence directory that is missing, linked, outside the runner temp or not created by `init` is refused with one stdout marker; the tests still run with their own result. A write failure stops recording with one marker and never throws into a test.
- **Finalize.** After the native step, on every outcome of a successfully prepared directory, `finalize` refuses a directory that is not the `init` directory for this job. It also refuses any entry other than the two expected files, and a link, hard link, non-file or oversized file, without following, deleting or writing anything. The manifest must be exactly the bytes `init` wrote: it is rebuilt from its validated values, the fixed limits and file names, and the fields derived from them (the `unavailable` list and the checkout comparisons), then compared byte for byte, so an unknown or repeated field at any depth, a byte-order mark or other formatting is refused before any path is published. Observation bytes must be the recorder's canonical serialization without a byte-order mark. The stream must start with its one `recorder-open`, hold at most one `overflow` record and at most one final `recorder-closed` record whose counts match the stream, and state each once-per-run fact once. Any other byte or contradiction rejects the file. These checks validate shape and consistency; they do not authenticate files that a hostile runner could write. It then writes `result.json` with the install, build and native step outcomes, the observation state and counts, per-case results and the missing required observations. The upload receives only the exact file paths, as `windows-launcher-<attempt>`, with `include-hidden-files: false` and `if-no-files-found: error`.
- **Status.** `complete` means a passing native step with every required observation. Those are a closed recorder with nothing omitted or rejected; every case started and passed; every case except lock contention, which starts its contenders directly, recorded at least one child process; every started subtest ended and passed; both checkout-alias records with a matched target, no failure stage and an unlinked alias, each after owner-verified, drained releases through both the alias and the direct spelling; the single-owner contention trials 1, 2 and 3; and a final state for every fixture. Each contention trial needs its totals, a distinct result for every contender with the same seeded token and no structured filesystem or cleanup failures, exactly one acquired owner with expected refusals from the rest, a live matching owner PID/token readback with the seeded marker absent, and final clean release, absent main lock and guard, zero staging entries and intact unrelated bytes. Totals alone cannot complete a trial, and neither can a single totals row that keeps its own sum (acquired, refused and other add up to contenders) but contradicts those receipts in any count: the trial is missing (`contention-trials`) while the valid observations are still uploaded (#539). A repeated totals row is refused like any repeated fact. Alias and contention records count only from their own case. Every checkout comparison that applies to the event must also hold: a false one is a known contradiction (`binding-contradiction`) and a missing one leaves the revision unverified (`binding-unverified`). The run identity must be bound too: a missing or malformed repository, workflow reference, job key, run ID, run attempt, event or ref is reported once as `binding-identity`. The runner OS, architecture and image and the Node version are diagnostics that may stay unavailable, and a push needs no event base. A passing native step that lacks any of them, including a manifest-only directory, is `incomplete` and fails the job. A failed or cancelled native step is `native-failed`; a native step that did not run is `not-run`. Rejected observation bytes are never uploaded and fail the job. The original native failure stays in its own step and TAP output whatever the evidence steps do.
- **Retention.** Fixtures under `.tmp` and OS TEMP are left in place, including any kept because a release or unlink could not be verified. Evidence records their final state and never copies or traverses them.

After the reset sidecar tests, Windows PowerShell steps check gateway supervision (ADR-0097), each after a successful build and under its own limit. **Gateway supervision policy** (3 minutes) runs `scripts/test-gateway-policy.ps1`: it compiles `Launcher.cs` and `Supervisor.cs` with `SupervisorTests.cs`, runs the watcher's policy checks, and has Windows validate the task definition under a separate name without registering it. After locating the runner's `chrome_proxy.exe`, **Launcher update and rollback rehearsal** (5 minutes) runs `scripts/test-windows-launcher-upgrade.ps1`, and `scripts/test-gateway-reliability.ps1` runs three times: with short intervals (6 minutes), with a web build that completes late (`-LateBuild`, 5 minutes) and at the default intervals (`-Defaults`, 15 minutes). The rehearsals use disposable processes, a private port and a temporary directory; none registers the user task or sends a real alert.

The job's last step, **API built-entry startup on Windows** (#565), runs `pnpm --filter @graphgoblin/api test src/main.test.ts` against the job's build. It is the maintained Windows venue for the built-entry startup cases, including the Windows-only launcher log-folder refusal case, which Linux CI skips. It runs after every successful build that is not cancelled, whatever the native, evidence and upload steps did, and only after them, so its result cannot change their outcomes or the evidence. It has no `continue-on-error`: a failure fails the job. Its test, hook and wait limits are those of the local suite, and it shares the job's 50-minute budget.

Without `GG_TEST_WINDOWS_LAUNCHER_EVIDENCE_DIR` the local `pnpm test:windows-launcher` writes no evidence and keeps its usual output. The CI evidence binds to the checkout but does not establish a hosted result by itself: the uploaded archive, its GitHub digest and the job's own log are the evidence.

The `browser` job installs pnpm and Node 22 from the shared `.nvmrc` pin, installs the frozen dependencies and Edge (`playwright install --with-deps msedge`), builds the app, then runs `pnpm exec playwright test --retries=0 --workers=1` from `apps/web`. `GG_E2E_BROWSER_CHANNEL=msedge` matches Windows development and the existing Ubuntu routing-performance job. Windows still defaults to installed Edge; other platforms default to Playwright's bundled Chromium unless a channel is explicitly selected. Retries default to zero everywhere, so a first-attempt failure fails the job, and under `CI` a focused (`.only`) test fails the run instead of silently skipping the rest of the suite. The functional step has a 60-minute timeout inside the 75-minute job budget. The expanded serial suite took 45m32s in the Windows candidate run; the step budget leaves about 14 minutes beyond that measurement, with another 15 minutes for setup/build and evidence upload outside the test step. These are whole-job budgets; individual test and performance limits stay unchanged. On Ubuntu the Browser job took 20m47s, its test step 19m04s, for 420 passed tests and the one paid-provider skip (CI run 40184348129, 2026-10-25). A step timeout fails the step, allowing the upload with `failure() || cancelled()` to run; exhausting the whole job budget can still prevent later steps. The `browser-failure` artifact contains available `apps/web/test-results/` evidence and the HTML report at `apps/web/playwright-report/` on failure or cancellation. The default trace mode retains failure traces where tracing is enabled: `routing.spec.ts` sets `trace: 'off'`, and the custom contexts in `responsive.spec.ts` attach no trace. A failure does not guarantee a trace ZIP.

Run the same provider-free gate locally after selecting Node 22.22.2 or later (ADR-0058). On Windows PowerShell, with `$node22` the folder of that Node:

```powershell
$env:PATH = "$node22;$env:PATH"
node --version # must report v22.22.2 or later
pnpm.cmd build
$env:GG_E2E_BROWSER_CHANNEL = 'msedge'
$env:LIVE = '0'
$env:CI = 'true' # also produce the HTML report used in CI
Set-Location apps/web
pnpm.cmd exec playwright test --retries=0 --workers=1
```

On Linux, install Edge first with `pnpm --filter @graphgoblin/web exec playwright install --with-deps msedge`; use the same channel, `LIVE=0`, build and test command. The global setup starts its own API and control server over disposable storage. `GG_E2E_WEB_DIST` can point the test server at a disposable copy of `apps/web/dist` for a seeded UI regression; ordinary runs use the normal build. [The #241 restack evidence](qa/2026-10-24-wp-a2-241/README.md) records the baseline failures, regression seed and repeated full-suite results. Local Windows results do not establish an executed Ubuntu CI result.

The performance assertions in `routing.spec.ts` and the 90-second and 120-second budgets in `responsive.spec.ts` are intentional timing assertions and stay in the gate. They are distinct from synchronization waits for editor state and are not skipped or relaxed for CI.

The routing workload waits for a stable, hittable card and an observed dragging state, and observes release before starting the next drag. It sends native mouse events through Playwright's public CDP session, avoiding the repeated HTML5 drag-interception page evaluations performed by held-button mouse.move calls. It paces input at 60 Hz against absolute deadlines, independently of acknowledgements, with at most 64 commands in flight (about one second of credit at that cadence). Absolute scheduling prevents per-iteration timer and dispatch delays from accumulating into an under-driven workload. Its phase advances by elapsed time at 6 radians per second, the original 0.1-radian increment at a nominal 60 Hz. Both graph sizes travel the same bounded circuit during each five-second window; acknowledgement speed and event coalescing no longer determine how far the gesture travels. The report includes movements sent and received, queue occupancy, acknowledgement latency, sampler alignment and input duration alongside routing/frame measurements. All three five-second measurement windows, minimum sample counts and latency bounds remain enforced.

The PWA focus-update spec observes native pageshow, foreground/visibility state, registration and app update promises. It waits for an active worker and completed initial checks in each document before reloading or publishing a changed worker. The app also checks on pageshow, which can follow load and a registration-triggered check. A heading or idle counter interval did not establish that lifecycle completion. Focus/visibility detection counts, prompt deferral, activation messages and the single confirmed reload remain asserted; lifecycle diagnostics record native events without changing them.

Node-editor fixtures click the rendered card header instead of a fixed pixel offset that can miss a zoomed card. The phone reference-copy scenario explicitly uses Fit View and waits for a native header hit-test before authoring. Large-history selection checks observe caller-delivery evidence and match the completed run's durable sequence. The [#241 restack report](qa/2026-10-24-wp-a2-241/README.md) records a [terminal-history gap](qa/2026-10-24-wp-a2-241/product-terminal-history-gap.md) confirmed at the time, which #186 round 1 and #185 since fixed (the stream completes only after the durable tail and finalization). Its regression stays in the suite and passes; the first attempt of the Browser job on the merged gate passed every selected test (CI run 40184348129).

Two-tab conflict checks explicitly activate each editor before navigation, wait for its heading and for the existing server/device reconciliation notice to clear, then assert the stored draft and each conflict resolution. These waits synchronize observable state; they are not sleeps or render-speed assertions. The [WP-A2 QA report](qa/2026-10-18-wp-a2-browser-gates.md) records the pre-change modal failure, single activation A/B diagnostic and bounded repeated checks; the historical second-tab failure remains not reproduced, not disproven.

Browser exclusions and conditional modes, also written to the job summary on every run:

- `live.spec.ts`, test `LIVE: build, publish, and run an inference loop against Codex from the UI`, is skipped unless `LIVE=1`. It requires an installed Codex CLI, provider login and subscription quota. CI explicitly sets `LIVE=0`.
- No other functional spec or test is skipped or conditional on an installed provider CLI or login. The real API runs with disposable storage and scripted harness/classifier boundaries; these checks do not prove live-provider behavior.
- `GG_FORMS_QA_PHASE=before|after` enables historical captures (the `before` mode also expects the historical heartbeat preview); `GG_ROUTING_SCREENSHOTS=1` enables captures; `GG_ROUTING_PROFILE=1` enables profiling; `GG_ROUTING_STRICT_PERF=1` selects stricter manual performance bounds. These optional modes are off in CI; their ordinary tests still run, including the default routing performance checks.
- `screens.capture.ts` is a manual screenshot utility and does not match the functional suite's `*.spec.ts` pattern.

The `template-image` job builds the distributed container and checks installed template contents without network or writable storage. It runs on pull requests as well as pushes to `main`.

A separate step in the same job (#467) checks that the image's installed jsonata carries `patches/jsonata@2.2.2.patch`, whose responsibilities and upgrade obligations are in the [licence ledger](research/licenses.md#jsonata-patch). It runs the image with the same switches as the template step (no network, read-only root filesystem, all capabilities dropped, no new privileges) and a working directory of `/app/apps/api`, where `node --input-type=module` imports the compiled `@graphgoblin/domain` entry the API resolves, never source or host `node_modules`. It runs whenever the image built, even after a template failure. Each probe calls the public `observeExpression` with a finite expression:

- `a + b` over `{ "a": 1, "b": 2 }` at the default limits returns 3.
- A JSON literal holding a 250-item array and a 250-member object, wider than the default depth of 200, returns itself at the default limits. Only sequential siblings accept it.
- `1` with `maxDepth: 0` is refused with reason `depth` and the `ExpressionError` message `expression exceeded max depth 0`.
- `1` with `timeoutMs: -1`, a deadline already spent at the first evaluator entry, is refused with reason `time` and the message `expression exceeded -1ms`.
- `1` again at the default limits, the same cached source, then returns 1, so neither refusal carried over into a later evaluation.

Without the patch the symbol-keyed hooks are never bound, so both refusal probes succeed and fail their assertions at once instead of hanging. These restrictive options exist only in the probe; the evaluator's 200-level and 2,000 ms defaults are unchanged. The step prints one JSON line (`"check":"installed-jsonata-patch"`) that the job log retains. The per-evaluation timestamp has no image probe: only `packages/domain/src/expression.test.ts` covers it. The source regressions do not prove the distributed image, and this step does not replace them.

Live/paid smoke checks remain separate, manually authorized checks. CI schedules no recurring paid-provider job or Postgres matrix.

`pnpm check:migrations` runs Drizzle Kit against the current schema and a disposable copy of the shipped migration ledger and snapshots. It never changes shipped SQL, snapshots, or the ledger. Additive schema drift is covered by a tooling regression test.

The reference generator, migration check and performance summary CLI also run when invoked directly with Node from a checkout symlink or Windows junction. Tooling regression tests exercise entry dispatch through a checkout alias and verify that importing each module leaves the command idle.

Storage readiness tests cover the current-format store guard (`store-format.test.ts`, `readiness.test.ts`, `fresh-initialization.test.ts`). Before any write, a store must carry the complete format-4 marker, the SQL-derived structure of the format baseline `0013_trigger_configuration`, a timestamp-ordered prefix of the shipped ledger containing that baseline, consistent webhook signing and owner-default data and strict current definitions (with one exception: a definition whose only departure from the contract is a retired exit `event` destination passes the store guard, because that is ADR-0044's per-loop `LOOP_UPGRADE_REQUIRED` condition, not store damage); anything else is refused with `STORE_UNSUPPORTED`, naming what was found, and no stored data is changed: the database and its WAL are untouched, though SQLite may rewrite the `-shm` shared-memory index while reading. Migrations after the baseline apply normally; afterwards the full head catalogue and exact timestamp list are required. Tests cover old markers, missing or malformed markers, unfinished markers, damaged structure and ledgers, historical applied SQL hashes and a head ledger with missing additive structure after a no-op migration. Definitions are parsed once only when the preflight database is covered by the data-directory lock; external database URLs are reparsed. The explicit reset has real-filesystem and real-SQLite tests in `apps/api/src/reset/` and the built-binary check `pnpm test:reset`.

The preflight catalog fixtures (#605) record every file path opened by their SQLite writer and reject that path at both `cli()` and `storeBytes()`, comparing filesystem paths with decoded file URLs and retaining writer history after close. The committed-WAL controls write on a private source path and copy its database, WAL and shared-memory files to the separate inspection path, preserving real frames without inspecting a writer path.

A fixture that proves a data migration upgrades stored rows starts from a genuine store migrated only up to that migration (`openStoreBefore` in `@graphgoblin/infrastructure/sqlite/testing`, or `storeLoopBefore` in `@graphgoblin/api/testing` for a saved loop), seeds the older shape there, and then reopens the store, or starts a gateway on it, so the whole shipped suffix applies. Its pending count comes from that suffix (`shippedSqlMigrationsFrom`). Deleting one ledger row from a current store stops exercising the migration as soon as a later one lands, and deleting a longer suffix would replay later DDL against structures that already exist.

`pnpm check` also runs `check:tokens` after `check:layers` and `check:contrast` at the end. The token guard checks web source (`.ts`, `.tsx`, `.css`), `index.html`, and `vite.config.ts` for Tailwind palette colour utilities and colour literals in CSS declarations, style/colour properties, and arbitrary colour utilities. CSS named colours are checked only in these colour-setting contexts; prose, identifiers, URLs, and non-colour hex data are permitted. `transparent`, `current`, `currentColor`, and token references are permitted. This static check does not evaluate computed JavaScript values. Tests and `__fixtures__` are skipped. `src/styles/` is the only directory allowlist; there are no inline suppressions. The explicit `CONFIG_EXCEPTIONS` list in the script starts empty and may contain one named, exact palette declaration per config file (a theme-colour meta tag in HTML or a named constant in Vite), never a whole-file or whole-value exemption.

`pnpm docs:contrast` generates `docs/qa/design-contrast.md` from `apps/web/src/styles/tokens.css` and `tooling/scripts/design-contrast.pairs.json`; `check:contrast` rejects a missing/stale table or an enforced pair below 4.5:1 for text or 3:1 for non-text, in either theme. Focus-ring pairs cover every declared surface; decorative pairs are reported without enforcement. The approved palette uses opaque sRGB hex values; unsupported colours fail clearly. Use `--tokens <css>` or `GG_DESIGN_TOKENS` to override the input and `--output <md>` for a temporary test table. Vitest discovers the tooling unit and CLI fixture tests through the existing `tooling` test commands. The separate built-app acceptance suite still runs with `node --test`.

`pnpm check:diagrams` (`tooling/scripts/check-diagrams.mjs`, logic in `diagrams.mjs`) checks the draw.io diagrams (#624). It reads the files a commit of the whole working tree would hold: tracked files still present plus untracked files Git does not ignore, which in a clean checkout are exactly the tracked files. Every `*.drawio.svg` must open: well-formed XML with an `<svg>` root whose `content` attribute holds a well-formed `<mxfile>` with at least one `<diagram>` page, every page's graph model decoding to well-formed XML from its inline (uncompressed) or base64, raw-deflated, URI-encoded (compressed) form, and some page drawing a vertex or edge that belongs, through its parent cells, to a layer of the model's root cell. All three XML layers are held to the XML 1.0 rules for characters and character references, comments, the XML declaration and DOCTYPE, character data, tags and attributes, by a small well-formedness scanner using Node built-ins rather than a general XML parser. Every diagram must also be the target of a link that renders in a Markdown file outside `docs/diagrams/`. Markdown is parsed with micromark, a CommonMark parser, and its GFM extensions (`mdast-util-from-markdown`, `micromark-extension-gfm`, `mdast-util-gfm`), and each raw HTML node with parse5, after GFM's tag filter and with scripting off (so `<noscript>` content counts, as GitHub renders it), so block boundaries, containers, code, raw HTML and references are read as a renderer reads them. A link counts where it renders an `<a href>` or `<img src>`: an inline link or image; a full, collapsed or shortcut reference, through the first definition of its label; or an `<img src>` or `<a href>` in raw HTML. Links in a GFM footnote count only when it renders. As in cmark-gfm, the definition GFM selects for a footnote label is the first to close (so one nested inside another definition wins over it), and it renders once a call to its label is parsed anywhere in the document, even inside another footnote that does not render; each rendered footnote's body is read once, without the definitions nested in it. Nothing in code, HTML comments, raw HTML text or attributes, an image description, an unused definition, an unused footnote or a footnote definition GFM does not select counts. Destinations are read with escapes and every HTML character reference decoded. Any rendered link to a `.drawio.svg` that does not exist fails. Links with a scheme or host are not checked, and `__fixtures__` paths are skipped. A document is parsed only when "drawio" appears in it once numeric character references, percent escapes and the only two named references that can produce its letters (`&fjlig;` and `&percnt;`) are decoded; no other document can link a diagram. The one known difference from GitHub's cmark-gfm is an escaped `&` followed by a character reference in a Markdown destination (`a\&#46;drawio.svg`): cmark-gfm decodes the reference, and micromark keeps it as text. The check says nothing about whether a diagram is accurate; [Keeping the diagrams accurate](diagrams/README.md#keeping-the-diagrams-accurate) gives the review rule and owner approval that cover that.

`pnpm check:decisions` (`tooling/scripts/check-decisions.mjs`, #606) compares the ADR files in `docs/decisions/` with the relative destinations in the three-column ADR table in `docs/decisions/README.md`. Each indexed row must link to an existing ADR and include a title and nonempty recorded status; omitted and broken destinations fail. It discovers the files present at run time, so gaps in ADR numbering and later additions need no script update. Missing index or source inputs fail rather than pass an empty comparison. The check ignores rows inside fenced code and HTML comments, and it does not adjudicate status wording or infer a status taxonomy; reviewers compare each summary with its ADR, including qualifications and pending work. Broader documentation drift remains separate under #625.

### Dependency-aware task caching (#127)

`transit` has no package script; its recursive `^transit` edges hash direct and transitive workspace sources. `test`, `test:coverage`, `lint` and `typecheck` depend on local `transit`; typecheck retains `^build`. Root `eslint.config.js` and `tsconfig.base.json` are global inputs. This follows [Turbo's transit-node pattern](https://turborepo.com/docs/crafting-your-repository/configuring-tasks#dependent-tasks-that-can-be-run-in-parallel).

A test that reads files outside its package declares them as `$TURBO_ROOT$` inputs alongside `$TURBO_DEFAULT$`. API and MCP guide tests declare their guides. Tooling tests read the whole repository, so their test and coverage tasks are uncached. Package-specific task definitions restate their transit dependencies and coverage outputs.

Run gates through pnpm: calling `node_modules/.bin/turbo` directly bypasses the runtime check, and Turbo's cache key ignores the running Node version. CI retains coverage `--concurrency=1`; transit adds hash traversal without running dependency suites. Correct dependency invalidation causes more work when inputs change, while unrelated packages retain reuse.

1. Warm a selected cacheable task, then repeat it to confirm a hit.
2. Change a dependency source or declared external input; repeat the same task and confirm a miss. A covered behavioral regression must fail.
3. Restore that input, change an unrelated package and confirm the healthy task still hits. Restore the unrelated change.

## Fixture and SDK drift management (Decided)

- `@openai/codex-sdk` and `@typesafe-ai/sdk` are pinned to exact versions. Renovate opens upgrade PRs; manual, separately authorized `LIVE=1` checks and the recorded fixtures tell us whether the event shapes changed. CI schedules no recurring paid-provider job.
- A fixture is re-recorded with a small script in the adapter package, never hand-edited.

## Definition of done for any change (Decided)

- Tests added or updated, thresholds still met.
- OpenAPI document regenerated if a route changed, and the generated client rebuilt.
- Docs updated: the relevant numbered doc, and an ADR if a decision changed.
- No new dependency without a licence check and a line in `research/licenses.md`.

## Performance baseline (Decided by measurement, 2026-10-03)

The [#268 hot-path report](qa/2026-10-25-wp-e1-268/README.md) separates each admitted change.
On its shared Windows host, the rank-1-only build reduced the 10,000-pass long workload's
maximum finalization read from 3,440.123 ms to 30.730 ms and maximum event-loop delay from
3,443.524 ms to 200.933 ms (100 passes: 45.583 to 8.333 ms/read; 1,000: 714.875 to 17.848).
History remains complete and resident; reads page 256 events with yields. Normalised event/state
hashes match at all three sizes, and full replay matches each stored checkpoint. Rank 2's unused
thread decoding did not reproduce: the current metadata projection already excludes thread
columns, so it is unchanged. (Excluding them stopped the decoding, not the disk reads: SQLite still
followed each stored thread to reach the columns behind it, until migration
`0030_run_metadata_reads` stored the thread last. See
[ordinary run listing](07-api-and-streaming.md#ordinary-run-listing-and-pagination).) The separate burst/paced append controls measure commit at
45â€“50% of inclusive append time and sequence lookup at 7â€“8%, without changing append behavior.
Their complete live-plus-reconnect payload hashes and file-backed lost-finalization-marker
recovery checks pass. These observations do not define an SLA or a quiet-host speed guarantee.

The #268 fresh-entry cache also removes repeated history scans. Two interleaved public-engine
controls with fake persistence reduce 10,000-pass CPU from 117.500 to 85.297 seconds and from
101.984 to 87.422 seconds, with identical normalized events/state. Scanner samples fall from
6,713/5,659 to 14/3 samples across the new count/record methods. This is component attribution:
the file-backed long workload's CPU is 406.078 seconds before the cache and 415.016 after, so
no overall API CPU speedup is claimed. Host busy fractions differ and complete pass curves
remain in the report. The after context/1,000 case also has an unattributed 11,406 ms metadata
update and 11,425 ms loop maximum while finalization reads peak at 10.502 ms; that separate
stall is reported without a speculative fix. Coverage/equivalence evidence and the unresolved
sandbox native-process gate are recorded separately.

The #186 server/transport change has a current-baseline [before report](qa/2026-10-22-wp-e1-186-before.md)
and the same-workload [after report](qa/2026-10-22-wp-e1-186-after.md), including full/late/slow/
interrupted/reconnected exact payload hashes, event-loop delay, raw paused-socket wire bytes,
and separate heap samples. Engineering bounds are ADR-0050. API regressions exercise paged
replay with a concurrent append, bounded held live events, and a paused real socket against
SQLite followed by complete cursor recovery. Client and hook regressions cover typed failure,
resume cursor, visible retry reason and early batch flush. The tests were run red on the base.
The round-1 7,078 ms replay and 569 ms loop maximum were host contention, as established by the
reviewer's [interleaved same-host A/B](qa/2026-10-22-wp-e1-186/round-2/review-ab-bench-out.json)
(41,001 events, three rounds): base 3,525.67 ms total / 2,569.01 ms stall / 2,561.28 ms first event;
round-1 head 3,315.19 ms / 180.75 ms / 17.83 ms. The benchmark and reader source are retained
with that evidence; this comparison is separate from the original non-interleaved runs.
The [round-3 terminal-cursor evidence](qa/2026-10-22-wp-e1-186/README.md#round-3-bounded-terminal-confirmation)
compares empty replies on 42,102-event histories and verifies constant read work at/past the end,
including post-terminal delivery audits and resume invalidation. It does not repeat the full replay benchmark.
The [round-4 completion evidence](qa/2026-10-22-wp-e1-186/README.md#round-4-authoritative-stream-completion)
reproduces and fixes truncated resumed histories, omitted delivery audits, empty-cursor retries
and initial corruption retries, using the audit's real SQLite/HTTP and injection probes plus
regressions run red on the audited head. Completion checks retain bounded reads; this is
transport correctness evidence rather than a new full-replay performance comparison.
Shared-host observations are not a quiet-host performance guarantee. History browsing follows
in #186 round 2.

The sustained, file-backed baseline for #190 is recorded in [2026-10-18 sustained-run measurements](qa/2026-10-18-sustained-run-measurements.md). [The repeatable scripts](../tooling/perf/README.md) cover cyclic work, growing context, SSE replay and slow readers, transcripts, readiness, populated stores, and headless Edge. They run separately from coverage and preserve their disposable stores, JSON summaries, memory samples, and API CPU profiles. The earlier in-memory baseline below remains historical evidence.

`apps/api/src/perf.test.ts` boots the API in-process over the in-memory database with the fake harness, whose scripted turn streams 1,000 items, so one run of `trigger -> inference -> exit` appends 1,011 events (one `node.progress` per item). It is skipped unless `PERF=1`:

```
PERF=1 pnpm --filter @graphgoblin/api test -- src/perf.test.ts           # bash
$env:PERF='1'; pnpm --filter @graphgoblin/api test -- src/perf.test.ts   # PowerShell
```

It prints a `PERF { ... }` JSON summary. Baseline on the development machine (Windows 11 Pro, AMD Ryzen 5 3600 6-core / 12 threads, 64 GiB, Node 23.10.0):

| Measurement                                                          | Result                                                                                     |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 10 runs in parallel (`GG_MAX_CONCURRENT_RUNS=10`), 1,011 events each | all 10 succeeded; wall 6.7 s; each run 6.5 to 6.7 s; about 1,500 events/s appended overall |
| SSE replay of a finished run's 1,011 events over a socket            | first event 91 ms, all events and stream end 103 ms                                        |
| SSE live tail of a run started as the client connects                | first event 20 ms, all 1,011 events and stream end 747 ms (the run's own duration)         |

Finding fixed while measuring: libsql's local client does its work in native code and settles its promises without returning to the event loop, so a run appending events back to back starved every socket and timer. Before the fix the live tail's first event arrived after 755 ms, at the end of the run, and a 5 ms interval timer fired 3 times in an 800 ms run. The serialised database client (`packages/infrastructure/src/sqlite/db.ts`) now yields with `setImmediate` before a statement whenever 10 ms have passed since its last yield; throughput is unchanged. Appends cost about 0.7 ms each (one transaction per event: max `seq`, insert, update `last_event_seq`), which is far above what a real harness streams; batching appends is the lever if that ever matters.

## Disposable API process lifecycle (#317)

`apps/api/src/main.test.ts` uses `src/testing/api-subprocess.ts` against the built
`apps/api/dist/main.js`. API subprocess tests build the API first through Turbo's
`test` and `test:coverage` task dependencies. Direct package test commands bypass
Turbo, so run `pnpm build` first; a missing entry reports that command explicitly.
Each fixture creates its own temporary `gg-api-process-*` store directory, starts
children only through its `run()` and creates its API key through the binary. On
dispose it force-stops any child still running and releases its port reservation.
API Vitest workers reserve loopback ports atomically in a temporary directory
shared by the run (#407).
The reservation lasts through startup, restarts and child or listener cleanup.
Set `GG_TEST_PORT_START` and `GG_TEST_PORT_COUNT` to a free range large enough for
the fixtures active at the same time. The default is 5600 to 5699, with 5760 to 5769
for the dedicated shutdown process and startup suites. An invalid or exhausted
range fails with the range in the error. TCP bind probes check IPv4 loopback and,
on Windows and macOS, also check IPv4 and available dual-stack wildcard bindings
because overlapping addresses can bind the same port on those platforms.
Probe listeners close before startup. These probes are point-in-time availability
checks, not an OS hold. Reservations coordinate only fixtures drawing from that
range in the same Vitest run; a process outside the run can still bind a reserved
port after the check. A
listener a test owns for itself, such as the stand-in Ollama, is not reserved: it
binds `127.0.0.1` port 0 and reads back the ephemeral port the OS assigned, from
no fixed range. Each port records successive claims in separate
directories that stay until the run closes. An unfinished claim stays reserved
for that run, and the Vitest parent removes the reservation directory when
its workers have closed. Give simultaneous test invocations disjoint ranges.
CLI dispatch is proved by exit codes 0/1/2. Corrupt SQLite
refusal, occupied-port cleanup and Linux native signal shutdown are distinct
evidence. The corrupt database fails before HTTP setup; a literal `*` static asset
supplies a separate real post-container route-registration fault on POSIX.

Children get the parent environment without inherited `GG_*`, `JEV_API_KEY` and
`NODE_V8_COVERAGE`, then the fixture's own `GG_*` values (#565). These include
`GG_OLLAMA_ENABLED=false`, so ordinary startup makes no Ollama discovery request
whatever the product default or the shell sets. A test that owns a provider
endpoint opts in per child with `GG_OLLAMA_ENABLED=true` and its own
`GG_OLLAMA_URL`. The in-process `main()` case in `main.test.ts` adopts the same
fixture values through reversible `vi.stubEnv` stubs after clearing inherited
`GG_*` (other than `GG_TEST_*`) and `JEV_API_KEY`, so it cannot seed an inherited
Jev key either. This is not network isolation: children keep the host network and
the rest of the inherited environment, and only the discovery default is fixed.
`src/testing/provider-isolation.test.ts` checks both venues, a built-entry child
and in-process `main()`, against a stand-in Ollama listener that the test owns and
that lists no models; both cases point `GG_OLLAMA_URL` at it. With the fixture
default the saved connection stays disabled and idle and the listener receives no
request. With an explicit opt-in it receives exactly `GET /api/tags` and discovery
becomes ready.

Signal cases run only on Linux. Node force-kills children on SIGINT/SIGTERM on
win32 and does not execute JavaScript handlers. The literal wildcard asset also
skips win32 because Windows rejects that filename. CI on `ubuntu-latest` supplies
those native cases; captured process callbacks establish none of these claims.
A Linux FIFO at the supported master-key file path keeps startup asynchronously
pending while a real signal is handled: the shutdown log must precede readiness,
ownership remains held, and after releasing the FIFO startup completes before a
clean exit releases the lock and closes the listener. The fixture uses Ubuntu
coreutils `mkfifo`; native SQLite busy waits alone can block the JS event loop.
The harness proves listener closure, lock release, one shutdown and exit codes;
#224 extends drain/force behavior later. Forced child termination in fixture
cleanup is never counted as graceful shutdown evidence.

Subprocess waits, lifecycle cases and fixture cleanup have 60-second budgets for loaded hosts; the rest of
the API suite retains its defaults. Child V8 coverage is off by default, including
inherited `NODE_V8_COVERAGE`; `GG_API_SUBPROCESS_V8_COVERAGE=1` opts into diagnostic
reports inside the disposable directory, separate from Vitest package coverage. For #264 this separation is retained: `main.ts` stays in the denominator, no threshold is lowered, and the package must still pass all four numerical gates. Native lifecycle assertions and Linux CI establish behavior; a child report is not silently merged into parent counters.
The helper remains in the normal source denominator, with no exclusion or
threshold adjustment.

Process fixtures stop their children and best-effort remove their temporary
stores and reports, retrying native handle release. The `gg-publish-*` fixtures
use separate real SQLite connections to arrange draft/publish interleavings,
then close both clients and best-effort remove their temporary database directory.
No fixture starts, stops or opens an owner process or store. Fixture API ports come
from the reservation range above, and test-owned listeners use port 0.

## Browser history retention measurements (#186 round 2, 2026-10-24)

The same aged browser workload (`--passes=1000 --aged=2000 --profile=inspector --browser-ms=5000`) was observed before and after the browser changes with Node 22 and Edge.

| Measurement                                   |                Before |                After |
| --------------------------------------------- | --------------------: | -------------------: |
| Inspector heap first / last / peak (MiB)      | 8.05 / 69.00 / 136.38 | 8.20 / 22.18 / 36.94 |
| Persisted cache peak (estimated UTF-16 bytes) |             3,420,384 |              384,288 |
| Timeline mounted rows, peak                   |                 4,586 |                   80 |
| Timeline descendant DOM nodes, peak           |                22,930 |                  400 |
| First rows observed (ms)                      |                2334.8 |               1246.8 |
| Loaded-history readiness (ms)                 |                2422.1 |               1406.2 |
| Pre-navigation target sequence                |                  3744 |                 3724 |

The host was shared: measured busy fraction 81.1% before and 75.4% after. These are workload observations, not a quiet-host causal latency result or SLA. Heap is sampled CDP JS heap without forced per-sample GC; first-row timing is an observation upper bound. The final candidate kept executing, reached the pre-navigation cursor in its rendered tail, and reported no browser errors. The browser retains at most 512 rows / 1 MiB estimated row JSON per run, and mounts at most 80 Timeline rows. Full values and server history remain complete. Raw samples, exact commands, projection sources and capture hashes are in [the round-2 evidence](qa/2026-10-24-wp-e1-186-r2/README.md).

The required default Browser gate also discovers `e2e/script-recovery.spec.ts` (#321). Its serial test starts and stops its own built API on a disposable `gg-wp-d1-int-` store and a free port in 6320 to 6339, independently of the default E2E server. It kills the marker-producing script's API, verifies uncertainty after restart, cancels recovery without another effect, then explicitly resumes and follows running through success without reloading. A green default gate includes these checks; no separate config is needed.

## Live following measurements (#186 acceptance fix, 2026-10-26)

Acceptance found that an inspector following a long run live starved the gateway (D1). The fix's record, [docs/qa/2026-10-26-acceptance-fix-186](qa/2026-10-26-acceptance-fix-186/README.md), repeats the acceptance workload on the built product: two endless cyclic runs on one gateway, run A followed in Edge from about 5,000 and about 10,000 events, run B its unrelated neighbour. Rates are A's events per second (B's matched A's in every phase); reads are the inspector's API requests over the 30-second phase.

| Build | No inspector (from ~3,200) | Following A (from ~5,000) | No inspector (from ~8,200) | Following A (from ~10,000) | `thread?at` reads while following |
| ----- | -------------------------: | ------------------------: | -------------------------: | -------------------------: | --------------------------------: |
| Base  |                      108.9 |                       7.4 |                       98.9 |                        1.4 |                          182 / 66 |
| Fix   |                      124.9 |                     111.3 |                      119.8 |                      107.9 |                             0 / 0 |

While following, the fix issued 59 reads each of `/runs/{id}`, `/observation` and `/thread` per 30 seconds (one refresh per 500 ms); the base issued 168 of each plus 182 `thread?at` reads at about 5,000 events. The host was shared; these are workload observations, not an SLA. The regression tests count reads against bounds derived from elapsed time, never wall-clock thresholds.
