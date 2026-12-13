# ADR-0086: Windows launcher helpers own a private job

Status: Selected under delegated coordinator authority (D160); consolidated owner review pending.
[ADR-0090](ADR-0090-windows-launcher-warm-discovery.md) supersedes the warm-click sentences below:
warm reuse starts no helper, so an incompatible host refuses only a cold start. The job, pipe,
deadline and cleanup decisions are unchanged for every helper that still runs.
[ADR-0092](ADR-0092-configured-windows-helper-allowance.md) supersedes the fixed 15,000 ms
initial and retry caps marked below: a cold click's checks allow `max(15, StartupTimeoutSeconds)`
seconds and retries use that allowance as their cap; the installer enrollment keeps 15 seconds.

## Context

Read-only launcher identity and store checks can create PowerShell processes. Waiting for Node
before draining stdout can deadlock, unread stderr can fill, inherited writers can prevent EOF,
and descendants can survive Node with neither pipe open. Killing a PID tree cannot establish
generation-safe ownership. The detached gateway has a separate lifetime and logging contract
(ADR-0081). The independently reviewed plan is on [#459](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/459#issuecomment-7033190957).
D160 changes only the timing of that plan's human review; see the batch register.

## Decision

Each helper gets an unnamed, non-inheritable Windows job with kill-on-close and no breakaway.
One hidden `CreateProcessW` assigns it through `PROC_THREAD_ATTRIBUTE_JOB_LIST`, alongside an
explicit handle list containing only readable NUL stdin and the two writable pipe ends.
Assignment occurs before helper user code. Process/thread handles and attribute backing storage
have one owner. The gateway continues through its separate detached launch with NUL stdio.

Windows 10 or Windows Server 2016 or later and compatible enclosing jobs are required. Staged
installation validates attribute capability before replacing configuration or shortcuts. Every
click actually starts the identity helper in its job before attempting gateway reuse, so an
incompatible host refuses even a warm click; an existing gateway remains callable directly.
This avoids a user-mode suspended-process assignment gap. Windows promises no transactional
rollback for arbitrary interruption inside the creation system call.

The parent concurrently drains two random, first-instance, single-client local byte pipes with
an ACL restricted to its identity. Remote clients are rejected and the connected writer's PID
must be the launcher. Parent readers use overlapped I/O; child writers block normally. Each
reader has one fixed buffer and at most one outstanding operation. Stderr is discarded and
stdout retention is capped at 256 KiB. Strict UTF-8 and the complete stage protocol are validated
inside the work window. Success requires the exact root's natural zero exit, both EOFs and zero
active processes from private-job basic accounting. Ordinary short-lived members may quiesce
within that same window. Observers retaining handles do not change the decision rule.

Monotonic time bounds helper setup, creation, process/EOF/job observation and validation. The
caller fixes one absolute work cutoff before arguments or environment preparation and passes
that same clock/cutoff through native creation and result consumption. No inner stopwatch
rebases elapsed setup time out of the allowance. Equality at the cutoff is expired. The
initial identity and ownership checks each retain main's 15,000 ms cap. Four sequential 5,000 ms
WMI lookups across locks and guards can exceed it; a legitimate slow first check therefore still
refuses. _(Superseded by [ADR-0092](ADR-0092-configured-windows-helper-allowance.md): cold
checks allow `max(15, StartupTimeoutSeconds)` seconds; only the installer enrollment keeps
15,000 ms.)_ Exhaustion never means stale ownership. Synchronous Windows creation is charged when
it returns and cannot itself be interrupted by the launcher.

After a held result, subsequent ownership checks reserve 2,000 ms of the remaining release
window for cleanup. Their work window is the smaller of 15,000 ms and that remainder less the
reserve. A retry starts only if it can fit the previous completed sample's measured duration or
200 ms, whichever is larger, recalculated after the capped sleep and port probe. A responsive
matching gateway may be reused. The retry's absolute cutoff is the earlier of admission plus
15,000 ms or the existing release-window end minus 2,000 ms, in the same monotonic clock.
_(Superseded by [ADR-0092](ADR-0092-configured-windows-helper-allowance.md): the 15,000 ms
retry cap is the configured allowance; the reserve, sample rule and cutoff structure remain.)_
Only a valid, in-budget free sample permits a fresh startup; expiry before result consumption
cannot clear the last held outcome. Compiled shared-clock boundary checks establish that
decision, not an OS scheduling reproduction.
An inconclusive retry keeps the last held reason, bounded lock location and full refusal advice;
a late release may require another click. HTTP, log and synchronous OS calls have separate limits.

An unconditional finally runs before mutex release, logging or dialog presentation. Unsuccessful
work terminates only the private job with exit code `0xE0470459`, even after Node exits, stops
reads, cancels pending operations and observes their completion. One 2,000 ms cleanup allowance
covers root/job and I/O verification. At expiry the last job handle closes and any outstanding
operation transfers its SafeHandle, OVERLAPPED, event and buffer to a completion owner. A cancel
request alone never proves completion and storage is never freed while Windows can use it.

[D166](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/459#issuecomment-7056880570)
clarifies two boundaries after the final source audit. Ownership is parsed once as a flat strict
JSON object of the exact free/held string fields, from raw decoded output before trimming.
Property names are decoded before duplicate and allowlist checks. Legal JSON whitespace, field
order, Unicode and path escaping remain supported; no serializer round-trip equality or general
parser dependency is introduced. Identity retains its existing padding behavior. Cleanup elapsed
time is sampled after the complete root/job/stream observation pass and must be strictly below
2,000 ms to credit confirmation. Later safe disposal never upgrades an expired outcome. The
shared deterministic observation/clock checks establish that timing decision, not a kernel race.

Closed failures distinguish containment, runtime unavailability, stage timeout, natural nonzero
exit, invalid protocol and unconfirmed cleanup. At a decision point unconfirmed cleanup leads,
then retained held guidance on an inconclusive retry, expired work, known natural nonzero exit,
and invalid output. A cleanup exit is never described as a prior natural exit. No raw output,
exception or configuration value reaches the dialog, bounded log or typed native evidence.

## Consequences and evidence

WMI's service, a queried process, provider sessions and the gateway are outside this job. No
permissions, store formats, lock policy or supervision service change. Held PR #460's wider
initial allowance and slow-success diagnostics remain excluded; a later reconciliation must
rebase onto this job and ADR-0081 under its own owner decision. _(That reconciliation is
[ADR-0092](ADR-0092-configured-windows-helper-allowance.md), which also adds measured integers
to these closed failures.)_

Native acceptance uses disposable stores and ports, generation-specific exact fixture handles,
parent-death-insensitive descendants, same-executable survivors, separate stream inheritance,
protocol/flood/deadline controls, held-store transitions, actual WMI, enclosing jobs and creator
death. Job accounting is launcher self-observation; exact native handles independently witness
termination within the shared allowance. Cold WMI is claimed only with first-use-after-boot
provenance; otherwise measurements are fresh-runner observations with prior use unknown.

On the tested Windows 11 build, effective outer-job UI restrictions still permitted the
launcher's nested creation shape. [D163](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/459#issuecomment-7055986230)
refines the original UI-incompatibility acceptance case into that measured compatibility
control and a separate active-process limit that actually refuses creation. Cold and warm
refusals occur before helper execution while unrelated processes and the existing gateway
survive. UI-only nesting refusal remains unobserved on this host. This evidence refinement
does not change the private job's flags or establish behavior on every supported Windows build.
Under ADR-0090 the warm case under that limit succeeds with no admission attempt instead; its
evidence is calibrated by the actual cold refusal on the same job observer. The compatible
control's outer job is kill-on-close and held by its fixture owner until an explicit release, so a
cancelled measurement also settles that control's launcher, helpers and gateway.

Microsoft references: [process attributes](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute),
[nested jobs](https://learn.microsoft.com/en-us/windows/win32/procthread/nested-jobs),
[overlapped completion](https://learn.microsoft.com/en-us/windows/win32/api/ioapiset/nf-ioapiset-getoverlappedresult),
and [cancellation](https://learn.microsoft.com/en-us/windows/win32/api/ioapiset/nf-ioapiset-cancelioex).

## 2026-12-05 amendment: Codex readiness probes (#614)

Date: 2026-12-05. **Status: accepted engineering strategy under the owner's delegated #614 decision; implementation, independent QA, review and merge are separate.** The December 4 [issue decision](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/614) leaves strategy to engineering, requires uncertain cases retained and keeps material gaps open. No new runtime or global installation is selected.

### Context

Codex readiness creates an empty temporary cwd for four no-turn commands. Earlier cleanup ran once after the direct child/output closed, or retained the cwd after unconfirmed termination. No later check returned to it. A persistent prefix, creator PID or late root close cannot prove that every relevant descendant released the directory. The owner requires automatic safe recovery rather than asking for manual cleanup.

### Decision

Keep the implementation inside `adapter-codex`. Before admission, exclusively publish a bounded sibling ownership record binding a random token and physical identities. Inspect at most 64 fixed journal slots; never enumerate TEMP. Use a sealed released receipt for one deletion attempt on a later readiness invocation, including after gateway restart. Retain unexpected, malformed, replaced, opaque and unproved entries. Archive unproved ownership evidence without deleting its folder; ESRCH for its creator can retire only its metadata slot. No recovery sends signals to a discovered PID.

Canonicalize an ordinary TEMP alias before capturing the physical route; do not relax subsequent
identity, non-reparse or replacement refusals in that resolved route.

For Windows bundled no-turn readiness and internally qualified standard-tree fixtures, use the already-supported Windows PowerShell facility to invoke Win32 APIs. A configured binary's path/version or an injected runner does not implicitly establish that contract. Associate the actual CLI with a non-breakaway, kill-on-close Job as part of suspended process creation, before its first instruction. Observe Job accounting active count zero; root exit, EOF, termination requests and an exclusive directory handle alone are insufficient. Preserve the first deadline failure and the two-second cleanup allowance. A bounded additional five-second observer can publish a late release receipt without revising the result already returned. The outer watchdog is timeout plus eight seconds.

After release, use exclusive native directory/record handles and retained physical ancestor handles, reject every reparse attribute and unexpected identity, and remove only the empty directory plus its exact marker. Native handle deletion narrows the final Windows replacement race. Portable no-start proof supports empty-directory removal and retry. A started non-Windows command supplies no descendant release proof, even after successful root/output close: archive its ownership evidence and retain its cwd without changing readiness. Opaque injected runners and unproved lifetimes remain retained. These retained folders and archived records have no total storage bound; the fixed-slot limit bounds discovery work only.

This is an ordinary per-check rate: each started POSIX check retains one folder and one archive;
each started configured-Windows-binary or opaque-runner check likewise retains its folder/archive.
Stable reuse or another storage-bound strategy is not selected here. Interrupted reservations,
failed archive-slot retirement, foreign/malformed slots and lost proof can exhaust the fixed
slots; automatic recovery and specific capacity guidance remain unresolved on existing #614.
Released records also consume slots while native cleanup is unavailable or required handles
remain held. Physical-route inspection, supported path length, traversal/access rights,
compatible sharing and usable volume/file identities are prerequisites; their absence refuses
safely and can prevent readiness or cleanup.

No application package, shared engine port, new dependency, native installation, gateway runtime replacement or provider turn is added. The shared MCP/direct runner and its cancellation/refusal protocol remain separate. The readiness helper and CLI inherit the intended command environment through ordinary process creation; environment values do not enter cmdlet-bound JSON. Proven helper/setup/native pre-creation failure reports no-start and release; an ambiguous or post-start failure does not. Containment remains mandatory, with no opaque fallback. A failed cleanup helper can still retain a proven-no-start folder and report removal failure truthfully.

The existing ancestor guards request `FILE_TRAVERSE | FILE_READ_ATTRIBUTES` with read/write
sharing and no delete sharing. Attribute-only access does not participate in the
[MS-FSA share-delete check](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-fsa/82b364ce-6d7b-422f-8d88-4db32eea809a).
Compare both native volume serial and file index for every guard, leaf and marker. See the
[directory access constants](https://learn.microsoft.com/en-us/windows/win32/fileio/file-access-rights-constants)
and [conditional PowerShell logging surface](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_logging_windows).
No logging-policy inspection or change is required by the environment transport correction.
The CLI inherits the helper's effective environment, which PowerShell may adjust (for example,
`PSModulePath`); sparse environments or policy restrictions can prevent helper setup.

A stale eligible cleanup failure produces fixed deferred-cleanup logging, not a new provider-readiness failure. Current-check cleanup retains its existing failure precedence and wording. Ownership identities include the volume root as well as device/inode; Node-based publication and metadata retirement remain conservative non-atomic operations.

### Supported proof and limits

The package build copies a source-controlled, empty 32-byte Win32 resource beside the emitted
helpers. PowerShell passes it read-only to the existing C# compiler with the documented
[Win32Resource parameter](https://learn.microsoft.com/dotnet/api/System.CodeDom.Compiler.CompilerParameters.Win32Resource).
Supplying a resource [avoids implicit resource generation](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/compiler-messages/cs1567),
which failed at the long-TEMP boundary. The configured TEMP and probe
cwd are not shortened; no runtime resource scratch file, compiler or runtime is installed.
Author qualification includes a 226-character TEMP and 250-character probe cwd through public
readiness and native empty-directory removal. A missing packaged asset fails containment setup
conservatively rather than starting an uncontained command.

[Windows Job inheritance](https://learn.microsoft.com/en-us/windows/win32/procthread/job-objects) covers ordinary CreateProcess descendants and nested Jobs when breakaway is disabled. External brokers such as Win32_Process.Create are outside that guarantee. This is a scoped process-family lifetime proof, not a security sandbox or universal arbitrary-executable guarantee. [Creation-time Job attributes](https://learn.microsoft.com/en-us/windows/win32/api/processthreadsapi/nf-processthreadsapi-updateprocthreadattribute) avoid an uncontained execution gap. [Active-process accounting](https://learn.microsoft.com/en-us/windows/win32/api/winnt/ns-winnt-jobobject_basic_accounting_information) supplies the release observation. [Handle-based disposition](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-setfileinformationbyhandle) removes the checked filesystem object.

Loss of proof before publication, malformed or legacy unmarked entries, arbitrary broker-created users, and full POSIX descendant release remain uncovered. No root/PID-only inference fills these gaps, and the issue is not eligible for full closure on this candidate alone. Every opened POSIX ownership record must match the effective process uid and have no group/other write permission, including during revalidation before deletion or archiving. Unavailable effective identity fails closed. These checks apply in shared sticky TEMP but do not defeat a same-user actor able to forge the whole record and tree; Windows provenance still assumes a private filesystem. Node publication and portable empty removal retain a non-atomic pathname race; controlled replacements are revalidated and preserved.

### Alternatives and consequences

- A module-only retry map loses evidence on restart. It is insufficient.
- Prefix/age deletion, root PID death, pipe closure or a successful directory deletion do not establish the full supported lifetime contract.
- A directory-use guard alone misses a still-live descendant temporarily using another cwd. Pair it with Job lifetime proof.
- A general janitor, companion process manager, new runtime or privilege-changing containment would expand scope. None is selected.
- Full POSIX containment requires separate supported evidence. Preserve readiness availability and retain every started, unproved cwd, including current-call success. Unsupported retention can grow without a storage bound; keep the material lifetime and automatic-cleanup gap open.

### Verification

Public-method tests bind ordinary readiness, durable retry, late receipt publication, opaque/foreign/malformed refusal, bounded slots, diagnostics and preserved historical results. Native disposable tests must separately establish Job membership/lifetime and actual filesystem sharing behavior; controlled callbacks alone cannot qualify an operating system. Independent QA, CI, opposite-family review and the batch's final audit remain required. Owner installation, acceptance and deployment are separate.

Current hosted adapter coverage is Linux-only, and existing Windows CI jobs do not execute the
runtime-compiled readiness runner/cleanup controls. This native CI gap stays on #614; fresh
independent native QA is required after native corrections. No CI/platform expansion is selected
in this correction, and portable models or old native evidence do not close that gap.
