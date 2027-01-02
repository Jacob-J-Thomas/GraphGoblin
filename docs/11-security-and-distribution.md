# 11 - Security and distribution

Windows launcher's read-only identity and ownership helpers each enter a private kill-on-close
job at process creation (ADR-0086). Only their own descendants are collected; queried owners,
WMI's service, providers and the detached gateway are outside that lifetime. This needs Windows
10 or Windows Server 2016 or later and compatible nested jobs. Staged installation checks API
capability and enrolls the gateway's launch identity through one contained helper run. A warm
click that reuses a matching gateway starts no helper and creates no process (ADR-0090); every
cold start verifies actual containment again. Failure refuses a fresh spawn with closed text. Both output streams drain concurrently, stdout is capped
at 256 KiB and strict protocol validation, root exit, EOFs and empty-job accounting share one work
budget per check: `max(15, StartupTimeoutSeconds)` seconds on a cold click (60 seconds in the
default installation) and 15 seconds for the installer's enrollment inside its 40-second stage
(ADR-0092). Failed checks use one further two-second cleanup allowance before operator
presentation; synchronous OS calls can exceed the observed wall-clock bound. Held-store rechecks
share the remaining release wait, are capped by the same allowance, reserve that cleanup time and
retain prior held guidance when no conclusive free sample fits. These limits do not relax the
shared WMI creation-identity policy or prove staleness.

Helper refusals keep their closed codes and guidance and add one measured observation: the stage
(enrollment or ownership), the outcome (timed out, exit code, invalid or oversized output, or
unconfirmed cleanup), the launcher-measured elapsed time, the check's allowance and the stdout and
stderr byte counts. Raw helper output never appears. A held refusal after an inconclusive retry
keeps its owner reason and safety advice and appends that retry's observation. A successful check
that takes at least five seconds leaves one closed `slow-check` record with the same integers in
`launcher.log`; a note that cannot be written never affects the launch. Helper checks, the
existing-store release wait, gateway readiness and the PWA window are separate phases, so
`StartupTimeoutSeconds` is not one end-to-end launch deadline. No ownership or stored-data
protocol changes.

Caller admission fixes an absolute monotonic work cutoff before argument/environment preparation.
Native setup, creation admission, reads, validation and result consumption use that same cutoff;
equality refuses. Held retries cannot restart a clock after setup or accept a free result inside
the two-second cleanup reserve. Cleanup itself retains its independent allowance (D167).

The ownership response is one strict JSON object, parsed once from raw decoded output before
trimming. Only the exact free/held string fields are accepted; duplicate decoded names, unknown
fields, JavaScript syntax and trailing material refuse. Legal JSON whitespace, Unicode and path
escapes remain valid. Cleanup credit requires a complete process/job/stream observation before
2,000 ms; equality or later completion remains unconfirmed even when resources can now be safely
disposed. This preserves refusal precedence and pending-I/O resource ownership (D166).

## Licensing (Decided)

- Allowed licences in the dependency tree: MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC, 0BSD, Unlicense, CC0. Anything else fails the CI allowlist check and needs an ADR to add.
- Rejected: AGPL, SSPL, BSL, Elastic, Commons Clause, Sustainable Use, and any "source-available" licence. No code is copied from n8n, Dify, or similar products.
- Agent harnesses are external engines. Codex CLI is Apache-2.0 and the owner installs it; it is not bundled. Claude Code is an owner-installed external CLI used directly by the native Windows, macOS and Linux adapter. GraphGoblin does not bundle it or add an Anthropic SDK dependency; Claude Code's own terms apply. See [ADR-0023](decisions/ADR-0023-installed-claude-code.md).
- The full audit of the proposed dependencies is in `research/licenses.md`.

`pnpm check:licenses` evaluates the reported production dependency metadata against `tooling/license-allowlist.json`: parentheses preserve grouping, `WITH` binds before `AND`, and `AND` before `OR`; an alternative needs one allowed branch, while a conjunction needs both. A `WITH` pair requires that exact `licence WITH exception` entry in `allowed`; approving the base licence alone, or a package metadata exception, does not approve the pair. Any `*`-suffixed guessed licence is a distinct violation unless `allowGuessed` is explicitly true, including markers on unused alternatives. Malformed expressions always fail with a parse-error reason. Operators must be uppercase and IDs match case-sensitively; the gate fails closed on anything else. Package exceptions apply only to unallowlisted licence IDs. Failures retain package name, reported versions and original expression. This is a metadata policy check, not legal certification.

## Credentials (Decided)

- Codex: GraphGoblin relies on the machine's `codex login` state. It never stores, reads, or proxies Codex credentials. Subscription login is the expected mode for 1.0.
- Claude Code: the local adapter accepts only the installed CLI's `claude.ai` login category. It checks before every turn, stores no credential, and exposes no raw auth response. Hosted API-provider support is separate future work tracked by [#100](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/100).
- Jev: an API key stored in the secret store as `jev-api-key`. At API startup, after migration and before Jev initialization, a non-empty `GG_JEV_API_KEY` seeds that secret for the local owner only if it is absent. When `GG_JEV_API_KEY` is unset, `JEV_API_KEY` is the fallback name; an explicitly empty `GG_JEV_API_KEY` disables seeding even if the fallback is set. The secret store wins: an existing secret is never overwritten, and later environment changes do not rotate it. The seed is encrypted by the same secret store, with no plaintext file or logged value; the seed log names the variable actually used: `seeded jev-api-key from GG_JEV_API_KEY` or `seeded jev-api-key from JEV_API_KEY`. Without a non-empty seed or when the secret already exists, there is no seed log line.
- GraphGoblin API keys: generated for other applications and the MCP server, hashed at rest, shown once. Every private route, reads included, requires the key's scope for that resource (07), so a key minted for one job, such as `runs:write` for the MCP server, cannot list loops, settings, secrets, or other keys. Through HTTP, a scoped key with `api-keys:write` may mint only keys with explicitly listed scopes it holds itself (write implies read), and may never grant `*`; escalation returns `403 SCOPE_NOT_DELEGABLE` listing the offending scopes, and omitted scopes return `400 VALIDATION_FAILED`. Local trusted mode and callers holding `*` may grant any scopes and may omit scopes to default to `*` ([ADR-0016](decisions/ADR-0016-api-key-scope-delegation.md)). Administrative key creation outside HTTP is unchanged. The first key in required-key mode comes from `node apps/api/dist/main.js --create-api-key <name> [--scopes a,b]` (see "First API key" below).
- Current-key metadata: `GET /api-keys` retains owner scoping and returns no tokens or hashes. Its required `current` boolean identifies only the key that authenticated this list request when keys are required, using the actor id already verified by the auth plugin. It is never stored or returned on key creation. Trusted mode flags no rows, even when a valid bearer key is supplied; the flag changes neither scope checks nor delegation rules.
- Post-1.0 hosted: users bring their own harness API keys per the harness vendor's terms; subscription logins cannot be offered inside a hosted product.

## Secret store (Decided)

- Values are encrypted directly with the 32-byte master key using AES-256-GCM, with a fresh random IV and authentication tag for each value. The master key comes from `GG_MASTER_KEY` (base64) or `<dataDir>/master.key`, generated on first start with owner-only permissions. There are no per-secret data keys or envelope wrapping, and no `@napi-rs/keyring` dependency in 1.0. An OS-keyring master-key source and per-secret envelope keys are post-1.0 work (12, "Product gaps known at 1.0").
- Secrets are referenced from configs by name, for example `secret:jev-api-key`, and resolved only inside the process at execution time. They never appear in events, logs, exports, or API responses.
- The `redact` mutation operation exists partly so that values that reach the thread from scripts or harness output can be masked before they go anywhere else.

## Inbound exposure (Decided)

- The API binds to localhost by default. Changing the bind address without API keys enabled logs a prominent warning.
- Webhook endpoints need no API key; they are protected by HMAC signatures, size limits and rate limits. Timestamp signing uses a replay window; body signing consumes exact raw content indefinitely across versions, including filtered deliveries, and enforces authored business keys separately inside receipt admission (see 08). The other public routes are listed in [Public routes](07-api-and-streaming.md#public-routes-decided-by-implementation-2026-10-03).
- Development tunnels are limited to the hooks prefix and must authenticate at the tunnel. Polling triggers are the recommended no-inbound alternative.

## Execution posture (Decided)

- The script node executes arbitrary user programs by design. In 1.0 they run as the GraphGoblin process user on the user's own machine. This is acceptable for a single-user tool and is stated plainly in the UI.
- Codex sessions run under Codex's own sandbox with the mode set on the node. The default is `workspace-write`. `danger-full-access` is allowed but highlighted in the editor.
- Claude Code runs on native Windows, macOS and Linux with either `read-only`/`never` or the explicitly selected `danger-full-access`/`never` pair, with identical launch arguments. Read-only restricts built-in tools but does not confine filesystem reads or provide an OS sandbox. Its child environment is an allowlist that excludes provider credentials such as `ANTHROPIC_API_KEY`; on macOS the Claude.ai login stays in the owner's login Keychain, so the gateway must run in the owner's GUI login session ([ADR-0099](decisions/ADR-0099-native-macos-claude-code.md)). On Linux the gateway uses its own account and absolute home ([ADR-0101](decisions/ADR-0101-native-linux-claude-code.md)). Full access adds `Edit`, `Write`, and `Bash`; commands and network access are unconfined as the API user. Claude rejects workspace-write, approval prompts, explicit network isolation and raw config overrides; `webSearch: true` adds `WebSearch` and `WebFetch`. It never upgrades an unsupported request to full access.
- **Tool access (ADR-0096).** Each Codex and Claude inference step runs `inherit` or `isolated` ([06](06-harness-integration.md#tool-access-adr-0096)); `inherit` is the process default, so a step, loop or owner Settings must choose `isolated` to avoid it.
  - Under `inherit`, everything configured for the gateway's account runs with the gateway owner's authority and without per-call prompts: on Codex the configured plugins, standalone MCP servers, ChatGPT apps, memories, hooks, sub-agents, goals and `notify`; on Claude the managed and user-scope settings, user MCP servers, plugins, user skills, claude.ai connectors (including tools that send or delete mail or calendar events) and user hooks. Claude's `inherit` launch loads the user scope only (`--setting-sources user`): nothing from the turn's working directory (project or local settings and hooks, `.mcp.json` servers, project `CLAUDE.md`, skills, agents or commands) and no local-scope MCP server loads, so a file an earlier step or a cloned repository wrote there cannot start a server, run a hook or add instructions. Whether a user-level `~/.claude/CLAUDE.md` loads is not established. Inherited hooks appear in the stream and count as possible effects for harness fallback. Claude runs it with `bypassPermissions` and `--permission-prompts none`, matching Codex approval `never`. Sub-agents inherit the same tools. The owner's Claude deny rules still apply, and `--tools` still bounds Claude's built-ins (and its sub-agents') to the sandbox set plus `Skill` and `Task`. A read-only sandbox does not limit what a configured service can do, and Claude's `inherit` launch runs without `--restricted`, so its read-only file tools (`Read`, `Glob`, `Grep`) are not confined to the working directory.
  - Gateway-declared MCP servers run on the gateway host, as the gateway's user, for every turn that selects them, in either mode. Their `env` values are plain Settings, readable by anyone with settings access, and copied into the stored pins of runs that select the server; run APIs, `run.queued` events and MCP tools return only server ids, never a definition. Never put secrets in them. Claude's private server configuration is written to a 0600 file in a 0700 temporary folder and removed after each turn; Codex redacts declared env values from reported failures.
  - GraphGoblin's own Codex and Claude plugins are excluded from loop turns, and a Claude plugin enabled by managed settings refuses the turn. An independently configured MCP server that points at the gateway (for example `codex mcp add` or `claude mcp add --scope user`) is not excluded: under `inherit` it can read and control runs with whatever authority the gateway grants it, including recursive run starts. Require gateway API keys with scoped credentials, or remove that server from the harness configuration, to limit it.
  - LLM decisions and output-transform and coerce repairs are always tool-free (`isolated`, no servers).
- Post-1.0 multi-tenant hosting requires per-run isolation, which is why the runner abstraction exists: a remote runner can be a container.
- Expressions and templates run in-process. JSONata evaluation has a cooperative time and depth budget (05), and Liquid has no filesystem access. Neither can interrupt a native regular-expression match, so regexes are checked statically before they run: JSONata regex literals and the patterns of the `redact` and `replace` mutations are rejected when they contain a back-reference, a repeated group that contains another repetition, or a repeated group whose body can match the empty string or split the same text two ways, looking through nested groups (`packages/domain/src/regex-safety.ts`, ADV-007). JSONata cannot turn a string into a regex except through `$eval`, which compiles a string at run time; it is shadowed by a binding that checks the string the same way and then runs it through JSONata's own `$eval`, in the caller's environment and budget. The check is conservative and syntactic: it can reject a harmless pattern (rewrite it, for example without an optional part that overlaps what follows), and it is a heuristic, not a proof that every accepted pattern is linear. Residual risk: polynomial backtracking (several adjacent unbounded wildcards such as `.*.*.*x` against a very large string) and memory exhaustion are not bounded in-process, and Liquid has no CPU or output-size ceiling. For a single-user local tool the author of the expression is the owner; a hosted product needs evaluation in a worker or child process with an external deadline and bounded input and output, behind an evaluation port so the domain stays pure.

## Probe resource bounds (#117)

Outbound HTTP probes retain at most 65,536 decompressed body bytes before decoding
or JSON parsing (`PROBE_MAX_BODY_BYTES` in `packages/engine/src/ports.ts`).
Oversized identity-encoded declared lengths refuse before reading; encoded wire
lengths are not compared with the decompressed cap. Streamed/no-length bodies stop
on the first over-limit chunk. The reader is cancelled and its lock released on
overflow, abort or timeout. Overflow is the safe typed `HTTP_PROBE_BODY_OVERFLOW`
failure, never a successful truncated response. HEAD and body-less 204/304 metadata
are exempt because there is no response body. This budget matches strict poll-script stdout and also
applies to heartbeat and single-result HTTP probes (08).

## Retention (Decided)

1.0 keeps all runs, events, and artifacts, matching the harness defaults, which keep sessions on disk indefinitely. Settings has no purge action. Retention policies, scheduled purges, and the manual run and loop purge controls are post-1.0 work (12, "Residual risks and post-1.0 backlog").

A refused store is never removed implicitly. A store this build cannot open (another format, no valid marker, or damaged) stops startup with an explanation and is left as it is; nothing converts it ([ADR-0042](decisions/ADR-0042-explicit-resets-replace-conversion.md)). Removing a whole store is an explicit operator action, `node apps/api/dist/main.js --reset`: without `--yes` it lists what it would remove and changes nothing; `--yes --data-dir <path>` naming the configured data directory takes the data-directory lock and removes exactly the listed run workspaces (names that are stored run IDs), `artifacts/`, private chat audio under `chat-audio/`, the database and its SQLite sidecars, then the lock file. It keeps `master.key` and every other entry, never follows links, never removes anything outside the data directory, refuses when the database is elsewhere or the directory is in use, and reports exactly what it removed if it stops part of the way. Only physical `artifacts/` and `chat-audio/` directories are removed: a top-level link or non-directory is kept with a reason, and its target is never followed. A kept non-directory reserved root is labeled by its own listed path, even when another name for the same file is a hard link. Browser device drafts are discarded per loop in the editor. See the [reset guide](guide/08-offline-upgrade.md).

Artifacts use unchanged `artifact:<kind>/<sha256>` references. Publication writes a unique temporary file in the final file's directory, flushes its bytes with `fsync`, closes it, then atomically renames it over the final path. Readers verify SHA-256 over the raw bytes before UTF-8 decoding; a mismatch throws typed `ArtifactStoreError` with the API-only code `ARTIFACT_CORRUPT` (HTTP 500 on download), while missing content remains `undefined` (HTTP 404). A repeated `put` verifies existing content and atomically replaces a corrupt file; concurrent writers of identical content converge on the same verified bytes.

As an engineering parameter, Windows publication uses six attempts with five delays of 10, 20, 40, 80 and 160 ms (310 ms total backoff, plus I/O time), only for `EPERM`/`EBUSY`, to tolerate brief scanner/indexer locks without unlinking the final path. After failed publication, `put` re-reads the final reference: if another identical writer already published verified content, it succeeds despite the replacement failure. Otherwise it fails explicitly as `ARTIFACT_WRITE_FAILED`. Longer scanner locks remain a residual when no correct, readable final file exists. Interrupted `.tmp` files are ignored by reference reads and are not swept; a startup sweep is a possible later bolt. This protects publication from interrupted writes; it does not promise power-loss durability of the directory entry or change retention.

## Distribution (Decided)

![Install and launch: checkout install, optional Windows and macOS launchers, a shell start on Linux and the Docker Compose service all start the same apps/api gateway, which keeps its data in a per-platform data directory](diagrams/05-install-and-launch.drawio.svg)

How GraphGoblin is installed and started on Windows, macOS, Linux and in a container, where each keeps its data, and what stops a second gateway on the same store ([reading notes and sources](diagrams/README.md#5-installation-and-launch-on-windows-macos-and-linux)).

- The product ships as a container image and as a plain Node application installed with pnpm. Both serve the PWA from the API process.
- Run exactly one API process per data directory and SQLite database file. Before opening SQLite or running migrations, recovery, timers, or scheduling, the API atomically publishes complete `<dataDir>/graphgoblin.lock` and `<database-file>.graphgoblin.lock` records with its PID and start time. Canonical database ownership also protects an external `GG_DB_URL` reached from another data directory or a directory junction/symlink alias. A database with multiple hard links is refused before its database lock is taken, because file-name locks cannot establish one owner across those aliases. Under any of its names, shell API startup prints the refusal as one stack-free line, `database <canonical-path> has multiple hard links; use one ordinary SQLite file so GraphGoblin can establish exclusive ownership`, and exits with code 1, leaving the file's bytes unchanged and no writer lock or reclamation guard behind; the Windows launcher's managed gateway keeps its existing closed store-stage startup record (`store-unavailable`, exit 74). A live owner causes `another GraphGoblin process holds <path>` and exit code 1, even on a different port. For shell API startup this is a single, stack-free line with guidance to check the owner's port/configuration, wait for the owning process to finish or stop it before retrying. Uncertain ownership names the lock or reclamation guard and retains the verification reason; inspect the owner record and running GraphGoblin processes, then resolve the uncertainty before retrying. Control characters and line separators are escaped in these ownership and hard-link explanations. Unexpected shell startup failures, including other filesystem errors and errors whose text merely matches one of these refusals, keep their existing diagnostics and stack. A lock is replaced when its PID is confirmed dead or equals this process's own PID without an in-process hold; malformed locks and uncheckable PIDs are refused. Clean shutdown, SIGINT, and SIGTERM release ownership after active runs settle and SQLite closes. `--create-api-key` takes both writer locks; stop the server first. A confirmed `--reset` takes them too, and its dry run checks ownership without taking it. Its manifest lists both lock files, and any stale lock file or `.reclaim` guard that taking them reclaims, as the reset's own rather than as kept data, once each under the name the directory lists, matched by filesystem identity rather than letter case (a hard link under another name stays kept, and hard links the filesystem cannot tell apart refuse the reset); its output says what releasing each lock did. The confirmed manifest and a refusal after taking the locks say a stale entry was reclaimed only when the lock module reports that this acquisition removed it, and otherwise that a stale entry the preview found was already gone when the lock was taken, without saying who removed it; a failed attempt to take either lock is never reported as no change, but names that lock and lists its file and guard as found before and after the attempt. Read-only `--preflight` can run alongside the server. Keep the same `GG_DATA_DIR` with an external database to preserve its master key/artifact association. There is no execution or scheduler lease between processes (05, "One run manager per store").
- Preflight on first run checks Node version, harnesses, the data directory, and the master key source. Claude requires the owner-installed native Windows, macOS or Linux CLI version 2.1.358 or newer, required capabilities and Claude.ai login; without a Claude default configured, its absence is a warning. See "First-run preflight" below.
- Updates to the PWA are delivered through the service worker prompt. Updates to the backend are a new image or a `pnpm install` plus restart; migrations run at boot.

### Install from a checkout (Decided by implementation, WP-F2)

The optional [macOS Finder/Dock launcher](decisions/ADR-0082-macos-finder-dock-launcher.md)
installs per user from a built checkout, for native Apple Silicon macOS 15 or later. It saves
the canonical checkout and Node 22.22.2+ path, local store and typed options. It uses direct
detached process creation and opens the default browser after verifying the intended gateway
and both web shells. The launcher never stops the gateway. Shutdown begins through the
existing authenticated API. Browser Wait and Force are available only after an externally
initiated drain reaches its choice phase. Installation and replacement require private descriptor-verified
bundle/receipt state and same-volume publication. Foreign destinations and uncertain ownership
refuse. The private APFS log root is independently reserved by the API before loading the
application; the same bounded writer serves Windows and Mac adapters. The Mac launch also
rechecks its local key source after both writer leases, before SQLite or key creation.
The [installation guide](guide/01-install-and-first-run.md#optional-macos-finder-and-dock-launcher)
describes alternate app names and log locations. No automatic update or login item is installed.

Read-only store inspection escapes the physical path for both libsql's URL parser and SQLite's
URI parser. Literal percent signs, query or fragment characters cannot select another file or
override `mode=ro`. A missing database is refused rather than created. An existing WAL database
is read with its live WAL contents; SQLite may still create or update its normal WAL sidecars.
The default database URL independently encodes the data-directory path. No Unicode normalization
or stored-content conversion is applied by these path encoders.

The Windows launcher refuses explicit `GG_MASTER_KEY` and `GG_JEV_API_KEY` overrides,
case-insensitively, before the installer writes any configuration, including temporary staging
files. Empty values are refused too. The native launcher also refuses these keys in manually
edited JSON before starting or reusing a gateway. Refusals never print their values. Use the
data directory's `master.key` and GraphGoblin's encrypted secret store instead. Ordinary
non-secret overrides remain supported; inherited `GG_*` variables are still cleared rather
than copied into launcher configuration or its child environment
([ADR-0085](decisions/ADR-0085-refuse-launcher-secret-overrides.md)).

The installer enrolls the gateway's public v2 launch identity: a SHA-256 of explicit non-secret
settings, canonical checkout, network location and resolved store targets, bound to a digest of the
launcher's exact Repo, Node, DataDir, Port and `GG_*` inputs. Build-derived defaults, the instance
protocol, implicit bundled serving roots, secrets, raw database URLs and runtime/build bytes do
not enter it. An ordinary build update preserves enrollment; cold readiness still requires the
new helper's full fingerprint and the spawned child's PID. Enrollment format 2 needs one deliberate
installer enrollment at this cutover; old records are refused without conversion or runtime writes. A warm click reuses only a gateway publishing that identity whose
configured data directory and database still resolve to the enrolled targets; a target that
differs only in letter case must open to the same file-system object, so distinct case-only
objects in a case-sensitive directory are never confused and an unverifiable one is refused. Any
other listener is refused and never stopped. The identity detects ordinary wrong listeners and changed settings;
it is not a credential and does not authenticate the peer
([ADR-0090](decisions/ADR-0090-windows-launcher-warm-discovery.md)).

A gateway started by the Windows launcher keeps its private server log in the launcher folder,
which must be a local NTFS folder accessible only to the operator, SYSTEM and Administrators.
Retention is bounded to two 4 MiB gateway files and two 256 KiB launcher files. The gateway log
keeps engine diagnostics such as run failure stacks; its HTTP access records carry only the
method, route template and status, records of malformed requests only their status and Node's
error code, and launcher messages and new startup records use fixed text with validated
locations (ADR-0081).

On Windows, ownership files also record the OS process creation identity (`windowsCreationTime`).
A successfully observed different identity proves that a PID has been reused and permits the
same guarded reclamation as a dead PID. After each foreign-PID identity query, the API checks
liveness again: a confirmed `ESRCH` means the holder exited during the query and permits the
same guarded reclamation, including when WMI returned no identity. A failed, empty or timed-out
WMI query alone never proves exit, and denied or otherwise uncheckable liveness stays refused.
Recovery guards are nonempty directories with immutable
UUID owner markers, published by atomic rename; stale readers can remove only the observed marker
and an empty directory, never a successor owner. Old regular-file guards are refused and need
independent verification before manual cleanup. Stop old writers before updating both binaries. The API and desktop launcher share this read-only policy
for both locks and their `.reclaim` guards. Unavailable, denied or malformed identities remain
held unless the process is independently confirmed dead. Windows PowerShell and WMI must be available to establish a new writer's identity; the
query is hidden and profile-free; foreign-PID probes are bounded to five seconds, while
the cached self probe retries once with a twenty-second limit per attempt. Refusals distinguish
verified live ownership from unverifiable ownership and retain the probe failure cause. PID-only abandoned records cannot
prove reuse and need independent inspection if their PID now belongs to another process.
See [ADR-0069](decisions/ADR-0069-windows-lock-process-identity.md).

When an enumerated recovery marker disappears during a read, acquisition and read-only ownership
checks re-observe the guard within their attempt limits. This distinguishes a surviving empty
directory, a successor and a guard already removed by another contender. If the marker disappears
during a read or removal on the final acquisition attempt, ownership remains unverified. If the
read reports `EPERM` on Windows, a separate `lstat` must establish that the exact UUID path is
absent before re-observing. An unreadable marker that still exists fails as
`observed-marker-read`, and an unreadable own marker during release as `recovery-marker-read`
(#537). Each such failure names the marker path, its UUID as `markerToken`, a vetted Node error
code or `UNKNOWN`, and keeps the original error as its cause. Reads of the main owner record keep
their errors unchanged.

Concurrent Windows deletion can report `EPERM` after another contender has removed the same
stale UUID marker or empty guard directory. A separate `lstat` can establish that the exact path
is absent, without crediting this acquisition with removing it. Acquisition publishes its guard
directly after observing absence and checks the shared path again when another contender removes
the observed stale marker first. If removing a stale guard directory reports `EPERM`, a read-only
check can report ordinary contention when it verifies a different physical directory with one new
UUID marker whose record matches a live process and its OS creation identity. The check confirms
that the directory and marker still match after the process probe. Otherwise a guard whose
absence cannot be confirmed keeps the filesystem error naming the operation and code. No deletion
is retried. If releasing the recovery guard fails after the main lock was acquired, acquisition
rolls back the main lock and reports the cleanup failure.
A failed rollback explicitly reports retained ownership. Failed releases keep their in-process
holds, and additional cleanup failures retain the original refusal rather than replacing it.

Releasing this process's own guard makes the same distinction once (#542). Right after
publication, while the guard holds only this process's marker, a Windows acquisition captures the
guard's physical identity: `lstat`, a listing that shows only its own marker, and `lstat` again,
consistent with the staged directory it renamed. A capture failure changes nothing else. Only if
this release removed its own exact marker, and removing the emptied guard then reports `EPERM`,
does it check whether a different physical directory now holds a verified live successor by the
criteria above. If so, the release completes: the main lock stays this process's, the successor
keeps its guard, and no extra reclamation is counted. The main lock's exclusive record, not the
released guard, keeps another writer out meanwhile. An unknown, unstable or inconsistent
captured identity, an unchanged or empty directory, or a successor that cannot be verified keeps
the filesystem error and takes the rollback above; other platforms and the existing `ENOENT`,
`ENOTEMPTY` and `EEXIST` release outcomes are unchanged. During either check, a failed read-only
probe is attached to that `recovery-directory-remove` error as `probeFailures`, each entry with a
closed label (`recovery-directory-lookup`, `successor-inspection`, `successor-liveness` or
`successor-identity`) and a vetted code. Printed output shows each entry's label and code wherever
the error is nested, including inside a rollback's cause, but never the probe's own text. A credible
mismatch, such as a different creation identity, is a decision rather than a failed probe and adds
no entry. These checks are observations, not an atomic compare-and-delete. Each observed removal
opportunity gets one `rmdir` attempt, and a successor is protected by its nonempty guard with an
immutable UUID marker, not by any promise against arbitrary concurrent changes to the path.

Both owner records are now written and closed under unique sibling staging names before atomic
exclusive publication (#618, [ADR-0093](decisions/ADR-0093-atomic-store-owner-publication.md)).
The existing reclamation guard serializes conforming writers; the publication operation itself
also refuses an unexpected destination. Hard-link publication is followed by one staging unlink.
On Windows, link failures other than existing or missing names may use a hidden, profile-free system PowerShell helper calling
`MoveFileExW` with flags zero: neither replacement nor cross-volume copy is allowed. Paths travel
through environment values, not command text; the helper has a five-second timeout and a
128-byte response limit. The native wrapper captures a failed move's error immediately in C#;
success and failure have disjoint exact markers, including failure with error zero. A moved
record's exact public bytes must match this acquisition before a lease is granted. Link and
helper failures remain inspectable causes, and native failures retain their numeric code.
Other platforms refuse unavailable hard-link publication with the configured path and guidance
to use hard-link-capable storage or move the stopped store there. Both the data directory and
the database's directory require that support, including after an upgrade; actual filesystem
and mount configuration determine it. Keep the database, master key and artifacts associated
when changing storage and configured paths.
These filesystem operations do not add power-loss durability guarantees.

Startup keeps its original failure first when cleanup also fails (#560,
[ADR-0091](decisions/ADR-0091-bounded-startup-ownership-cleanup.md)). If writing, attesting or
closing a staged record fails, its handle closes once and only that unpublished file is removed,
after identity proof for partial bytes or exact-token proof for complete bytes, without following
links. Retained staging debris is named but does not reserve the public owner path. Failed or
ambiguous publication checks both paths by complete-token bytes and never removes a foreign
replacement or retries a failed unlink. An unverified or unremoved final record retains its
reservation. The existing `main-record-*` cleanup labels also identify staged-record failures;
the reported path distinguishes them. Checks and removals are not atomic; the guard protects
against conforming writers, not arbitrary concurrent filesystem mutation. A malformed legacy
record remains protected because the current protocol cannot independently prove who holds that
store or that nobody does. The refusal gives the path and uncertainty, without asking the owner
to delete a file. In container setup, a failed
read-only or mutable SQLite close keeps both acquired store leases until the process exits,
because the connection may still be open, and a read-only close failure no longer replaces a
store-format, guard or catalog refusal. Otherwise the database lease and then the data-directory
lease are each released once, even if the first release fails. When cleanup leaves something to
report, startup fails with one tagged error holding the original failure, each failed cleanup
step with its label and vetted code, and the ownership it kept. Shell startup prints the original
failure as it would alone, then one escaped line such as `cleanup also failed:
database-close (EIO); ownership retained: database lease <file>, data-directory lease <dir>`;
cleanup error messages are not printed. The launcher's managed record keeps the original failure's
closed cause. When cleanup settles, the original error is thrown unchanged. Disposal of a returned
container, shutdown and `serve` stop keep their existing cleanup. Controlled filesystem faults
establish these decisions; they do not establish the cause or frequency of earlier Windows
recovery failures.

`scripts/install.ps1` (Windows PowerShell 5.1 or PowerShell 7) and `scripts/install.sh` (bash, including Git Bash on Windows) check Node 22 LTS (22.x only) and pnpm, print Codex login status, run `pnpm install --frozen-lockfile` and `pnpm build`, create the data directory (`GG_DATA_DIR`, default `~/.graphgoblin`), run `node apps/api/dist/main.js --preflight` against it, and print the start command, UI URL, and `--create-api-key` command. Claude Code remains separately installed by the owner; its missing or logged-out state is a warning while no Claude defaults are configured, and becomes a failure when a Claude default is selected. Their summary reports whether `GG_JEV_API_KEY` and `JEV_API_KEY` are present or absent/empty, never their values. They are idempotent, need no elevation, and exit non-zero when a prerequisite is missing, a step fails, or a preflight check fails.

`pnpm start` at the root runs the built API. When `GG_WEB_DIST` is unset the API serves the checkout's `apps/web/dist` if it has been built; an empty `GG_WEB_DIST` turns the UI off. The data directory defaults to `~/.graphgoblin` rather than a directory relative to the working directory, so `pnpm start` and `pnpm --filter @graphgoblin/api start` share one database.

### Container image (Decided by implementation, WP-F2)

- `Dockerfile` (multi-stage on `node:22-bookworm-slim`): the build stage copies only the root manifests, the lockfile, `tooling/`, `packages/`, and `apps/` (`.dockerignore` also drops build output, data directories, keys, SQLite files, `.tmp/`, `.claude/`, and `.env*` inside them; `tooling/scripts/dockerignore.test.mjs` checks the rules against sample and tracked paths), installs pnpm 12.10.0, runs `pnpm install --frozen-lockfile`, builds the API with its workspace dependencies and the web app, and runs `pnpm --filter @graphgoblin/api deploy --prod --legacy` for a self-contained API with production dependencies only. The runtime stage holds that API under `/app/apps/api`, the web app under `/app/apps/web/dist`, and a `codex` wrapper on `PATH` for the Linux Codex binary that `@openai/codex-sdk` pulls in (`codex --version` runs during the build). It runs as the non-root `node` user (uid 1000) with `GG_HOST=0.0.0.0`, `GG_DATA_DIR=/data` (a `VOLUME`), `GG_WEB_DIST=/app/apps/web/dist`, a `HEALTHCHECK` on `/healthz`, and `CMD ["node", "apps/api/dist/main.js"]`. The image ships without the Claude Code CLI and without a Claude.ai login.
- `docker-compose.yml` publishes port 4747 on the host's loopback only, keeps `/data` in a named volume, mounts the host's Codex login (`~/.codex` to `/home/node/.codex`, read-write because Codex refreshes its tokens), and leaves `GG_REQUIRE_API_KEY` and `OPENAI_API_KEY` commented. Codex credentials are never part of the image: mount the login or pass an API key at run time. On a Linux host the mounted directory must be readable and writable by uid 1000.
- The image is for a single user on a trusted network. `GG_HOST=0.0.0.0` is needed inside the container, so the API logs its beyond-localhost warning unless `GG_REQUIRE_API_KEY=true`; publishing the port beyond the host's loopback without keys exposes every route, including script execution.
- Codex's own sandbox (`workspace-write` and `read-only`) relies on Linux kernel features that a default container may not grant; inference nodes inside the container were not exercised live in WP-F2.
- Size (2026-10-03, linux/amd64): 1.04 GB unpacked as Docker Desktop reports it, 259 MB compressed. The Codex binary package (`@openai/codex@0.160.0-linux-x64`) is 427 MB of it, the rest of `node_modules` about 70 MB, and the web app 8 MB.
- Smoke test before the data-directory lock (Docker Desktop 29.1.5): the container starts and reports healthy, `/healthz` answers 200, `/app/` serves the UI shell and `/` redirects to it, `node apps/api/dist/main.js --preflight` inside the container passes every check with the host's Codex login mounted read-only (without it only the harness check fails, as expected), and `--create-api-key` worked through `docker exec`. With the lock, stop the API and use `docker compose run --rm graphgoblin node apps/api/dist/main.js --create-api-key <name>` before restarting it.

The lock lives on the data volume at `/data/graphgoblin.lock` and can survive an unclean container exit. On restart, the API reclaims locks and `.reclaim` sidecars whose recorded PID is dead, or matches its own PID without an in-process hold; a second acquisition held by this process is refused, and the random ownership token prevents release from deleting a replacement file. Compose uses `init: true` to forward signals to Node and `stop_grace_period: 1h` to leave time for drain and an explicit operator choice before Docker SIGKILL. If a start is refused, stop the owning API or key-creation command and wait for shutdown; a malformed or unverifiable lock or sidecar remains protected, and the refusal identifies its path and missing ownership evidence. Do not infer that malformed bytes mean a dead owner; supported complete dead-owner records recover automatically.

## First-run preflight (Decided by implementation, 2026-10-03)

`apps/api/src/preflight.ts` runs a fixed list of checks and reports each as `ok`, `warn` (works, but something is missing, deferred, or not verified by this check), or `fail` (runs will not work until it is fixed). Nothing in it changes stored state or starts a harness session: an existing store is inspected through the same read-only connection as startup's guard, so a refused or healthy store keeps its database bytes, stored rows and any existing write-ahead log bytes. SQLite's read-only open may still create or update the `-shm` shared-memory index and, if a WAL-mode store has no `-wal` file, create an empty one; it holds no frames, so no stored data changes.

For an existing current store, offline model admission uses startup's catalog projection: stored
rows come first, with shipped seeds appended in memory only when their `(harness, model)` pair is
absent. A store with pending migrations is read as startup reads it before migrating, without the
discovery tables later migrations add; a migrated store keeps the discovery-aware catalog. A newly
shipped seed can therefore satisfy `GG_DEFAULTS` before the first upgrade start without being
inserted by preflight, and a stored-only model is admitted as startup admits it. Stored metadata and
disabled rows still take precedence; preflight does not refresh them. Codex's disabled default
remains a warning and Claude's a failure; disabled models stay unavailable to execution. Missing and
empty stores use the shipped catalog their first start seeds. An unsupported or unreadable store
fails its database check, and the Codex and Claude default checks warn that they were not checked
instead of reporting a result from the shipped catalog; Jev and Ollama stay deferred as before.

The Codex default applies startup's `GG_DEFAULTS` validation (#545): an effort the model does not
offer fails with `EFFORT_UNSUPPORTED`, as start refuses it. An omitted Codex effort is a warning:
start accepts it, but a run then needs a supported effort from its loop or Settings defaults.

| Check          | ok                                                                                                                                                                             | warn                                                                                                                                                 | fail                                                                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Node.js        | major version 22 only                                                                                                                                                          |                                                                                                                                                      | any major other than 22                                                                                                                                                     |
| Data directory | exists and a new probe file can be created (exclusively, random name) and removed                                                                                              | does not exist yet (created on first start)                                                                                                          | not a directory, unreadable, or not writable                                                                                                                                |
| Master key     | `GG_MASTER_KEY` or `<dataDir>/master.key` decodes to 32 bytes                                                                                                                  | no key yet (generated on first start; back it up)                                                                                                    | present but not a base64 32-byte key, or unreadable                                                                                                                         |
| Database       | reachable, no pending migrations                                                                                                                                               | file does not exist yet but its nearest existing ancestor is a writable directory (start creates the rest), or migrations pending (applied at start) | cannot be opened, read, or queried, or its file cannot be created                                                                                                           |
| Harness `<id>` | `HarnessPort.preflight()` ok (Codex checks its executable and login; Claude checks native Windows, macOS or Linux CLI 2.1.358 or newer, supported flags, and Claude.ai login)  | Claude is unavailable or not logged in while no Claude default is configured                                                                         | required harness not installed, not logged in, unsupported, or no harness is registered                                                                                     |
| Codex plugins  |                                                                                                                                                                                | loaded plugin tools are not verified by this check; inspect inventory and verify expected worker tools                                               |                                                                                                                                                                             |
| Jev            | `jev-api-key` secret set                                                                                                                                                       | no key (Jev is optional; a decision selecting it cannot run), or not checkable before the database is migrated                                       |                                                                                                                                                                             |
| Default model  | Codex model is in its enabled catalog with a supported effort; a configured Claude default is the exact enabled model with a supported effort (no Claude default: not checked) | Codex default is in the catalog but disabled, or sets no effort; not checked while the database check fails                                          | Codex model is missing or its effort is unsupported; a configured Claude default has a missing, unknown, wrong-family or disabled model, or a missing or unsupported effort |

- **HTTP**: `GET /system/preflight` returns `{ ok, checks: [{ id, label, status, message }] }` for the running installation; `ok` is false when any check failed. It is not a public route: it needs a key whenever keys are required, like every other [non-public route](07-api-and-streaming.md#public-routes-decided-by-implementation-2026-10-03). `GET /harness/preflight` remains for the harness check alone.
- **CLI**: `node apps/api/dist/main.js --preflight` (or `pnpm --filter @graphgoblin/api preflight` after `pnpm build`) reads the same environment as the server, prints the checks as a table, and exits 0 when no check failed and 1 otherwise, without starting the server. It opens the database only when its file exists, and never creates the data directory, the key, or the database, so it is safe before the first start. `GG_DB_URL` is parsed the way libsql parses it (percent-decoded, relative, `file:///C:/...`), and the server's start creates the database file's directory as well as the data directory. The writability probe opens a new randomly named file with `wx`, so it never truncates an existing file, never follows a symlink, and removes only the file it created.

After a successful Codex CLI/login check, system preflight includes the fixed `plugins.codex`
warning. It states a limit of the check even when a plugin works or is intentionally disabled;
it does not mark a plugin broken, change harness readiness or prevent starting. Settings shows
the same scope notice in its Codex preflight card. No inventory, app-server or provider probe is
added. In the worker directory, `codex plugin list --json` and `codex mcp list --json` help inspect
configuration, but neither proves that every enabled plugin loaded. Verify an expected tool in
the worker before relying on it. See [missing Codex tools](guide/07-troubleshooting.md#codex-plugin-tools-are-missing).

## First API key (Decided, WP-F2, ADR-0015)

With `GG_REQUIRE_API_KEY=true`, `POST /api-keys` needs a key, so the first one cannot come from the API. Stop any API using the data directory first. `graphgoblin-api --create-api-key <name> [--scopes a,b]` (`node apps/api/dist/main.js ...`) reads the same environment as the server, takes its data-directory lock, creates the database if needed and applies migrations (as a start would), inserts a key for the local owner, prints the token once to standard output, releases the lock, and exits without starting the HTTP server. A held lock exits 1 before any database work. Nothing is logged; only the SHA-256 hash is stored. Scopes default to `*` only when `--scopes` is absent: an unknown or repeated option, a stray argument, a missing value, or a malformed scope exits 2 with the usage before anything is written. The install scripts print the command; in the container use `docker compose run --rm` with the API stopped, as shown in the guide.

After creating the key, the command closes SQLite before releasing ownership. If the close fails,
it fails without trying another close and keeps every acquired writer lease until the process exits,
because the connection may still be open. The close failure is primary when key creation succeeded;
when an earlier operation failed, that original error remains primary and the close failure is
attached by its bounded operation label and code. Once close succeeds, the database lease and then
the data-directory lease are each released once, even if the first release fails. A failed release
is reported with the ownership retained. When key creation succeeded, the first cleanup failure is
the primary error and prints its ordinary message; later cleanup failures appear only as operation
labels and codes, without their messages. The command prints the token only after close and lease
cleanup both settle successfully. If cleanup fails after the key row was committed, only its hash
remains stored and the token is not returned.

## Trigger credential boundaries (#29)

Body-signature verification uses the exact raw bytes before decoding or parsing. The configured signing header is excluded case-insensitively from the shared `$headers` binding before dedupe and filter expressions run. Receipts and run invocations store content/signature hashes or authored business keys, never that request credential. Unsigned event and delivery headers cannot authorize a GitHub action: presets check the signed repository/object/action fields. HTTP probes remove authorization, cookie, set-cookie and API-key response headers before returning a result that may be persisted. Transport and process errors use safe diagnostic codes. This does not redact arbitrary application payload fields or make untrusted script execution safe.

## Multi-tenant checklist for later (recorded)

Owner scoping enforced in every repository method, auth provider with OIDC, per-user secret keys, remote runners with isolation, Postgres, scheduler lease and run-execution lease (1.0 supports one API process, with one run manager and one scheduler, per data directory: a second process over the same database would execute queued and recovered runs twice and fire schedules twice), rate limits per owner, audit log of control actions.

## Template runtime retirement (#165)

The API composition root installs no private template authority, credential resolver, script wrapper, reporter, admission wrapper, transition callback or finalization wrapper. Ordinary script environments, secret references, return delivery and the durable `markFinalized` lifecycle remain available. Catalogue HTTP reads return manifests without provider, repository, secret or prerequisite probes. Configured prerequisite, instantiate and instance endpoints are removed. A template copy is an owner-scoped ordinary draft; later ordinary nodes carry any explicit effects.

The live catalogue loads only the declared draft export, validates its current format and graph, and returns `{manifest, draft}` internally. Every creation receives a clone. Shipped drafts require manual triggers, exclude scripts, subloops and heartbeat nodes, and return only to the caller. Containment, canonical-root, link, regular-file and size checks remain. No configured graph or private support file is opened or hashed by the live catalogue. Asset faults return the fixed sanitized 503 `TEMPLATE_PACKAGE_INVALID`; unknown IDs return 404 `TEMPLATE_NOT_FOUND`.

Step 06 is complete with steps 07 and 08 folded into the same child. Configured services, the temporary configured-catalogue fixture and their tests are deleted. The engine has no template execution/resume policies or private script execution identity. Run transitions and trigger admission have no template callback; their transactions, compare-and-swap, identity validation, pins and post-commit notifications remain. Ordinary script environments, stdin/stdout, cancellation, timeouts and output bounds remain unchanged. The API build and image have no private template support entries; generic GitHub polling remains an ordinary recipe.

Step 09 removed configured contracts and the `container.templates.store` facade. Migration `0012_retire_template_instances` drops `template_instances`, `runs.template_subject` and the six template expression indexes; format-4 readiness requires it already applied. Step 10 reduced the catalogue to four manifests and ordinary drafts; the live loader opens no configured graphs or support files.

The accepted end state is recorded in [ADR-0034](decisions/ADR-0034-retire-template-runtime-authority.md). The shared stopped-store format-4 cutover deletes configured instances, their loops and runs, with no archive or private-report exception. This child performs no installed data conversion, journal reconciliation, credential rotation or physical cleanup. Ordinary authored scripts retain the API account's filesystem access; templates provide no operating-system confinement.

## Managed stop controls (#224)

The first SIGINT or SIGTERM requests normal drain. Signals within 1,000 ms of the preceding accepted signal are ignored to coalesce foreground-group and pnpm
forwarding of one Ctrl+C. A later SIGINT or SIGTERM explicitly forces interruption through the same container controller as
`POST /system/shutdown` with `{ "action": "force" }`. Signal handlers remain installed
through drain; repeated signals during startup are remembered until recovery settles.
`{ "action": "drain" }` starts normal stop and `{ "action": "wait" }` acknowledges the
choice without a new deadline. `GET /system/shutdown` exposes phase and active identities.
Controls require `system:write` (`system:read` for status) in API-key mode.

The engineering default `GG_SHUTDOWN_GRACE_MS=300000` gives five minutes before an operator
warning offers wait or force; expiry has no kill action. Durable parks and paused runs recover on restart and do not hold drain. Drain checks
active executors, queued family work and due wakes at
50 ms; script termination has a five-second acknowledgement/close reporting deadline only
after explicit interruption. Native kill failure, including a nonzero `taskkill /T /F`,
during this stop's explicit interruption retains listener, SQLite and lock in `force-failed`.
Earlier unconfirmed terminations are visible in `unconfirmedRunIds` but do not block normal
stop. Inspect the recorded failure and native processes; a further force request or later
signal explicitly exits with code 1, preserving that failure and leaving the lock for the
next process to reclaim. A 100 ms response-flush delay precedes this emergency exit; it
performs no cleanup. Drain observation failures use `drain-failed`; invalid controls return
409 with current phase. Force interruption is
recorded as a non-resumable failed run with node/attempt evidence and possible external effects.

The supplied Compose example allows one hour (an engineering allowance for deliberation
beyond the five-minute notice). Docker's subsequent SIGKILL is an external hard deadline
and cannot record managed interruption. For indefinite normal waiting, request drain through
the API while Compose remains running and stop the service after it exits; configure other
supervisors accordingly. HTTP and SSE remain usable throughout drain. Streams close after
executor/delivery cleanup; HTTP closes next, then SQLite, then the directory lock is released.

On Windows, use the API controls when stopping from another process. Windows `taskkill`
and Node's programmatic `child.kill('SIGINT'/'SIGTERM')` bypass JavaScript signal handlers;
they cannot establish managed drain/force evidence. The real signal cases run on Linux CI.
A Ctrl+C in the gateway's own console is covered on Windows by
`apps/api/src/shutdown-console.test.ts`, which delivers a real console control event; every
provider and tool process has its own hidden console, so only the gateway receives it.

## Chat voice and pairing boundaries (ADR-0068)

Voice configuration, provider probes, model installation, pure loop previews and guarded staging
require wildcard owner authority; device tokens cannot call those routes. Generic settings writes
cannot replace reserved voice configuration. A dedicated `voice.openai.*` encrypted gateway secret
is selected explicitly; inference credentials are never inferred to be transcription credentials.
Cloud setup states sample upload and billing before execution. Audio route selection happens
before dispatch and is recorded; uncertain provider outcomes are not retried or sent elsewhere.

Canonical WAV is validated for byte length, PCM format, sample rate, channels, frame alignment and
sample-derived duration. Durable upload identities bind audience, MIME type, body hash and bytes;
status reads cannot grant another audience's file. Restart/expiry leaves recovery evidence or a
retired tombstone rather than reusing an identity. Caption text participates in turn identity and
canonical input validation. Neither shell caches microphone bytes, transcripts, tokens or API
responses in its service worker; unsent voice remains bounded in app memory.

Local transcription requires a private server-owned runtime qualification record. The inspector
checks the executable and dependency real paths/hashes and complete loadable backend inventory.
Public settings/probe requests cannot attest a runtime. Model-only downloads use immutable official
allowlisted assets, verified length/SHA-256, HTTPS redirect host restrictions, bounds and atomic
rename. Compiler/runtime source installation and ffmpeg are outside the preset. The exact permissive
`Apache-2.0 WITH LLVM-exception` pair is allowed for the reviewed LLVM runtime; no broad exception
approval is implied. See the [licence evidence](research/licenses.md#guided-voice-assets-and-existing-runtime-qualification-adr-0068).

Pairing authority comes from explicit public URL configuration, or strict configured-and-bound
loopback for same-machine use. It never comes from request Host or Forwarded headers. Local fallback
requires required-key mode and the actual bound port; explicit invalid public configuration refuses.
LAN enrollment uses the trusted HTTPS gateway origin and never embeds an owner credential.
