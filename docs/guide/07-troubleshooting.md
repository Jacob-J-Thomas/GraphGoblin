# Troubleshoot

## Goblin microphone setup

Open Goblin's sliders **Settings** control and find **Microphone on this device**. Checking is
local and remains available when the gateway voice service is unavailable. A successful local
capture does not establish gateway voice readiness. A gateway outage is not a reason to pair
again or reset microphone permission. Text chat and unsent drafts remain available when you
close setup. The check never changes deliberate mute or starts hands-free listening.

- **Permission unknown:** the browser could not report permission. This is not denial. Select
  **Check microphone** when ready. Only this action requests access.
- **Access blocked / permission denied:** review the microphone permission for the exact origin
  shown in Goblin. Chrome uses **Settings → Privacy and security → Site settings → Microphone**.
  Edge provides microphone access under site permissions. If access stays blocked on Windows 11,
  review **Settings → Privacy & security → Microphone**, including applicable app and desktop
  access. Browser policy may also restrict changes. Goblin cannot inspect these settings or tell
  from a generic browser error whether the browser, policy or OS blocked the request. Do not
  assume the installed app has a separate OS toggle from its hosting browser. See
  [Chrome microphone help](https://support.google.com/chrome/answer/2693767) and
  [Windows microphone permissions](https://support.microsoft.com/en-us/windows/privacy/turn-on-app-permissions-for-your-microphone-in-windows).
- **Selected microphone unavailable:** reconnect it or choose an available input (or **System
  default**), then check again. A saved missing choice stays selected until you change it. Hidden
  device names alone do not prove disconnection.
- **Could not open / busy:** check the device and other applications using it. Finish any Goblin
  recording or check before retrying. An unanswered browser request can keep capture reserved
  even after setup closes. Resolve that request before retrying. Closing or reloading the document
  ends its browser-owned request, but preserve unsent work first.
- **Interrupted / hidden / check ended:** input, permission, audio context or device changes can
  end a check, as can hiding the app. A check also ends after 30 seconds. Return, inspect the
  selected input and explicitly check again. Reconnection never resumes capture automatically.
- **Level stays at zero:** speak into the selected microphone and check its hardware controls.
  Zero can be silence. Granted permission is not proof of useful signal. The local meter does not
  test transcription or play audio back.

Closing a result notice hides only that notice. The current state and applicable recovery remain.
Automated synthetic-browser evidence is separate from physical microphone, installed-app,
sleep/device-loss and OS privacy qualification. macOS qualification remains with its existing
owner. These steps do not claim a verified Mac permission path.

## Windows launcher

For a version mismatch, automatic startup, an intentional stop or a watcher incident, see [Windows gateway operations](windows-gateway.md). Check for an older launcher dialog before a managed upgrade.

"Windows could not start an isolated launcher check" means the configured runtime could not be
started inside the helper's private job. Use Windows 10 or Windows Server 2016 or later and check
the enclosing shell or management tool's job policy. Only enrollment and cold starts run that
check; a click that reuses a running matching gateway starts no process. A known missing or
invalid runtime has its own Node-path guidance.

On a cold start the enrollment and initial ownership checks each allow the configured startup
timeout, at least 15 seconds (60 seconds in the default installation), followed by at most two
seconds for helper cleanup; the installer's own enrollment allows 15 seconds. Synchronous Windows
calls have separate limits. Slow but legitimate WMI work can reach that allowance; it never proves
a lock stale. Later held-store checks share the remaining store-release wait, reserve cleanup time
and keep the last held reason if another complete sample cannot fit. Let deliberate startup or
shutdown finish, then click again. Do not stop unrelated processes or delete an unverified lock.
"Windows could not confirm that all processes for this launcher check stopped" takes precedence
if cleanup could not be verified. No new gateway starts after that refusal. Raw helper output is
never displayed or copied into launcher logs. Every helper refusal ends its first sentence with a
measured observation such as
`(ownership check timed out after 60004 ms of its 60000 ms allowance; stdout 0 bytes, stderr 0 bytes)`:
the check, what happened, the time the launcher measured, the allowance and how many bytes the
launcher read from the helper's stdout and stderr (ADR-0092).

The launcher reports the failed step in a dialog (stderr with `--ensure-gateway`) and records a
closed JSON record in `launcher.log` next to its configuration. A check that succeeded but took
five seconds or more leaves a `slow-check` record there with the same integers; it is a note, not
a failure. A gateway it started writes its private server log, including run failure details, to
`gateway.log` in the same folder. The default location is `%LOCALAPPDATA%\GraphGoblin\Launcher`.
Each log keeps two files, `gateway.log` and
`gateway.log.1` (4 MiB each) and `launcher.log` and `launcher.log.1` (256 KiB each); older records
roll off. Under sustained pressure or a write fault the gateway drops log records rather than
waiting, and a `gateway log records dropped` record counts them (ADR-0081).

- **Log folder in use:** another process holds this folder's log reservation (the
  `GraphGoblin.GatewayLog.<key>` named pipe a launcher-started gateway keeps while it runs) or has
  `gateway.log` open without sharing it. The launcher cannot tell which process it is. If a
  GraphGoblin gateway still uses this folder, possibly an older version or one serving another
  port, stop it deliberately (its **Shut down** control); otherwise close the program holding the
  folder or `gateway.log`. Launch again once it is released. The launcher waits within its startup
  timeout for a holder that is releasing `gateway.log` and never stops a process itself.
- **Log folder unsafe or unavailable:** the folder must be a local NTFS folder that only your
  account, SYSTEM and Administrators can access, and `gateway.log`, `gateway.log.1`,
  `launcher.log` and `launcher.log.1` must be ordinary files you own, not links. Tools that add other
  local accounts to your profile's permissions can make an older installation non-private. Stop
  your running gateway deliberately, then rerun `scripts/install-windows-launcher.ps1` with the
  same settings. The installer removes inherited and extra principals on the verified folder,
  launcher executable/configuration and four existing logs, granting only your account, SYSTEM
  and Administrators. It checks the same privacy rule before publishing. It never changes your
  profile or other parent folders, takes ownership, or repairs unrelated contents recursively.
  If the installer still refuses, select an ordinary local NTFS folder you own with `-InstallDir`.
  Inspect and preserve a refused link, hard-linked managed file or foreign-owned entry yourself;
  the installer never follows it or changes its target. An entry held by another program must be
  released before retrying. When the launcher log itself cannot be written, the dialog or stderr
  is the only record.
  During an installer run, an active managed-log writer can also cause this refusal even when
  the folder is already private. Deliberately shut down that gateway and wait for its writer to
  close before reinstalling. A normal warm click can still reuse it; the installer never stops
  a holder on your behalf.
- **Installer privacy preparation needs recovery:** keep every `gg-launcher-private-*` file in
  the install folder. A `.previous` file is the exact original, including its original ACL;
  a `.new` file is a private copy, which may be incomplete if copying was interrupted. The
  installer never edits an original file's ACL or overwrites an unexpected entry during rollback.
  A failed rollback can leave the canonical name absent or occupied by an unexpected file.
  Ask the installation maintainer to compare the retained identities, bytes and metadata before
  restoring anything. Retained originals can still have their former broad permissions, so a
  failed install has not established privacy. Retrying refuses while these recovery files remain.
  Do not delete or rename them to force an install.
- **Unusual files or bounded privacy repair refused:** unprivate files with named streams,
  extended attributes, or attributes beyond ordinary/archive (including read-only, encrypted,
  compressed, sparse or cloud placeholders) are preserved rather than copied incompletely.
  Repair also refuses more than 16 MiB in one file or 64 MiB across the six managed files.
  Preserve the old folder and choose a new ordinary local folder with `-InstallDir`; inspect any
  files requiring recovery first.
- **Application modules could not be loaded:** the build is incomplete or was made for another
  Node runtime. Run `pnpm install` and `pnpm build` with Node 22 in the checkout. The message says
  whether a startup record was written to `gateway.log`.
- **Failed during startup:** read the last `GraphGoblin startup failed` record in `gateway.log`.
  Its `stage` (`configuration`, `store`, `recovery`, `http` or `bind`) and `cause` name the step;
  for full error text run `node apps\api\dist\main.js` in the checkout from a terminal with the same
  GG_* settings. When the message says no record could be written, use that terminal run.
- **Unrecognized startup exit:** the gateway exited before readiness without a known outcome, so
  no record is assumed. Run it from a terminal as above.
- **Built gateway does not match this launcher:** the checkout was built before this launcher
  version. Stop the running gateway, rebuild and reinstall the launcher together.
- **Installer: compilation failed while the C# compiler prepared Win32 resources (CS1567 or
  CS1619):** `install-windows-launcher.ps1` compiles the launcher in a temporary
  `gg-launcher-stage-…` folder inside the install folder, or inside its nearest existing parent
  while the install folder does not exist yet. The Windows .NET Framework C# compiler can fail to
  prepare the executable's resources when that staging path is long; the limit belongs to this
  compiler, and the installer applies no length rule of its own. A first install into a new, long
  folder can therefore succeed while a later reinstall into the same, now existing folder fails.
  Run the installer again with a shorter writable local folder passed as `-InstallDir`, such as
  the default `%LOCALAPPDATA%\GraphGoblin\Launcher` or another short folder in your own profile;
  it also holds the launcher logs, so it must stay private (see **Log folder unsafe or
  unavailable** above). The refusal leaves the installed launcher, its configuration and
  shortcuts unchanged and removes its stage; a successful install into the new folder points the
  shortcuts there, and you can then remove the old folder. Any other compiler failure reports
  only `Launcher compilation failed.`: check the checkout and the .NET Framework compiler.
- **Installer: the PWA shortcut is a link or other reparse point:** Windows reports the selected
  Chrome shortcut, passed as `-PwaShortcut` or found in the default Start-menu `Chrome Apps` or
  Desktop location, as a reparse point, such as a symbolic link or a cloud-sync placeholder. The
  installer decides from the attributes it has just read, before hashing or staging anything or
  reading the shortcut, but it cannot promise that a sync service will not download the file. It
  reads the selected path again just before publishing and refuses the same way if that path now
  reaches the same file through a link. This is not a changed file, so running again with the
  same path is refused again. Copy the Chrome app shortcut to an ordinary local folder that is not
  synced, pass that copy with `-PwaShortcut` and run the installer again; this applies with
  `-NoShortcuts` too. A file symbolic link as the source is refused even when its target is an
  ordinary shortcut. "The PWA shortcut changed during preparation" means that the selected path
  now names a different or missing file, or that its contents changed.
- **Installer: an existing launcher output is a link or other reparse point:** the message names
  the parameter that selected it, `-InstallDir`, `-DesktopShortcut`, `-StartMenuShortcut` or
  `-PinnedShortcut`, including a default Desktop or Start-menu location. Pass an ordinary local
  path that is not synced with that parameter, or name an existing ordinary local shortcut with
  `-PinnedShortcut` or omit it, then run the installer again. The refused file is left unchanged.
  A shortcut that an earlier install published into a synced folder can be refused this way on
  reinstall. The installer sees only the attribute Windows reports, not the sync service, and
  cannot promise that a service will not download a refused placeholder.

- **Not enrolled for its current Repo, Node, DataDir, Port and `GG_*` overrides:** the launcher JSON
  was edited, or was written by an earlier installer. Rerun `install-windows-launcher.ps1` with the
  intended values; the launcher never updates its enrollment itself.
- **Configured gateway inputs or resolved store differ from this launcher's enrollment:** a cold start
  found different explicit settings or store targets. Ordinary build-default or instance-protocol
  changes preserve enrollment. Rerun the installer only to enroll intended inputs or store targets
  deliberately. This cutover's old v1 records require one enrollment in format 2.
  For a manually started gateway, match the installer's explicit settings, including `GG_WEB_DIST`;
  matching effective defaults alone does not make its configured inputs the same.
- **Gateway no longer resolves to the enrolled store:** the gateway on the port has the enrolled
  settings, but the configured data directory or database path now leads elsewhere (a moved store
  or a retargeted junction or link). Restore the path, or stop that gateway deliberately and rerun
  the installer for the intended store. The running gateway is never stopped by the launcher.
- **Gateway answers but its built web app is unavailable:** the gateway on the port has the
  enrolled settings, but its `/app/` shell is missing (404 or 410) or not an ordinary page. The
  click refuses at once, without waiting for other launches; rebuild the web app with the checkout
  and restart that gateway deliberately. The launcher never stops it.
- **Configuration changed, replaced or removed while this click waited:** another launch held the
  startup locks while the JSON was edited. Launch again to use the current file.
- **Port is occupied but the configured gateway is not ready:** something accepts connections on
  the port without answering as GraphGoblin, even after the launcher waited for other clicks.
  Check what listens there; the launcher never starts a second gateway or stops that process.
- **Read-only enrollment or ownership check exceeded its work budget:** the observation names the
  check that timed out, the time the launcher measured and its allowance. A slow machine can spend
  much of it loading Node modules before an ownership check queries PowerShell. Check system load
  and the configured runtime, and for an ownership check also PowerShell and Windows Management
  Instrumentation. A timeout never proves a store is free.
- **Store remains held after an inconclusive recheck:** the launcher keeps the last verified owner
  and its lock location, refuses a second gateway and appends the failed recheck's observation.
  Let that owner's deliberate shutdown finish or inspect it; do not stop unrelated processes or
  delete unverified locks. An incomplete final retry can simply mean the release wait ended,
  rather than a PowerShell or WMI failure.
- **Check exited with a code or returned an invalid or oversized response:** the observation names
  the check, the exit code where there is one and how many bytes it wrote. Check the supported
  Node runtime, the built checkout and the `GG_*` settings. The helper's output itself is never
  shown or logged, and no gateway starts when a check's result cannot be validated.
- **Port belongs to another or differently configured service:** check the configured checkout,
  Node runtime, port, `GG_DB_URL`, store and GG_* overrides. The launcher refuses plain health from
  older builds too, including a gateway from before the launch identity: stop it once through its
  deliberate shutdown before launching the new build. It never stops an unrelated listener.
- **Existing process owns the store:** it may be starting, serving another port or releasing its
  store. Wait for it or correct the configuration. Do not delete ownership files to make it start.
- **Store ownership is held or cannot be verified after a reboot:** Windows can reuse a process
  number for an unrelated program. New Windows ownership records also contain the process's
  creation identity, so the gateway can safely recover those abandoned records. An older PID-only
  record or an unavailable identity check remains protected. Inspect both `graphgoblin.lock` in
  the data directory and `<database-file>.graphgoblin.lock`, including `.reclaim` guards. Current guards are directories containing one UUID owner marker;
  old regular-file guards are refused and must be independently verified before manual cleanup. Confirm
  the recorded owner is gone using independent process/boot evidence, and that all GraphGoblin
  processes using this data directory or the same database (including from other data directories)
  have stopped. Only then back up the named stale owner record or `.reclaim` guard (including its
  owner marker) and remove that record or guard alone. Preserve the data directory, database and
  SQLite journal files. Do not kill the process that inherited its number, change permissions,
  or reset your data. Rebuild the API and reinstall the launcher together for this fix.
- **Cannot establish Windows process identity:** check Windows PowerShell and Windows Management
  Instrumentation availability. The cached self query retries once (twenty seconds per attempt);
  foreign-PID queries remain bounded to five seconds. Refusals name the exact path and probe cause.
  A denied, failed or timed-out query does not bypass ownership.
- **Exited during startup:** read the startup record in `gateway.log`; common causes are a
  held/malformed store lock, invalid settings or unsupported stored data. Correct the stated cause
  and retry. No reset is implicit in a launch.
- **Readiness deadline elapsed:** the process is left running. Check its log and launch again to
  observe readiness; there is no automatic kill/restart loop.
- **PWA belongs to another origin:** install the Chrome app from the exact configured
  `http://127.0.0.1:<port>/app/` and configure the launcher with its original shortcut. `localhost`
  and `127.0.0.1`, or two ports, are different PWA identities.
- **Gateway ready but PWA did not open:** check Chrome's installed app, profile and executable;
  rerun the configuration script. The gateway keeps running.
- **Gateway already running but Chrome could not be started:** the installed app's
  `chrome_proxy.exe` is missing or Windows refused to start it. The message names the gateway's
  address; open it in Chrome, or reinstall the Chrome app and rerun the installer. The gateway
  keeps running.
- **Another click is still opening the Chrome app window:** simultaneous clicks wait for each
  other while the window opens. A click whose window time is nearly spent when its turn comes does
  not start Chrome late, so it cannot open a second window. Try again in a moment; the gateway
  keeps running.
- **Taskbar cold click opens disconnected Chrome directly:** remove the old direct Chrome pin,
  open through the new desktop launcher and pin that running GraphGoblin button. Verify the cold
  taskbar route; rewriting a pin file alone may leave Explorer's cached direct Chrome command.

For a readiness diagnostic, run
`GraphGoblin.exe --config <absolute-config.json> --ensure-gateway`. It starts/reuses the configured
gateway without opening a PWA and reports failures to stderr instead of a dialog. It obeys the same
ownership and readiness rules. A normal click during a drain reopens the PWA for existing shutdown
controls; closing that PWA leaves execution running.

## macOS Finder and Dock launcher

The optional [macOS launcher](01-install-and-first-run.md#optional-macos-finder-and-dock-launcher)
supports Apple Silicon on macOS 15 or later, a built checkout, native Node 22.22.2 or later within
major 22, and Swift 6 for installer updates. The saved checkout and Node paths must remain in place;
after either moves, rebuild if needed and run the installer again. There is no automatic retry or
updater.

If launch waits at **Checking GraphGoblin…**, look for a pending macOS folder-access prompt.
A checkout under Documents, Desktop or Downloads can require this decision, including after a
replacement rebuild. Review the request yourself or use a stable checkout outside those personal
folders and reinstall from it. Do not remove the existing store or its lock files to resolve a
folder permission. The launcher does not grant permission or change system security settings.
The check has a one-minute admission budget and a short cleanup tail. If a system call is still
blocked, the launcher reports that it cannot verify the result; system scheduling can delay the
message. Dismiss the error before trying again after the pending system decision is resolved.
A committed gateway may still be running, and an inaccessible log location can leave no new
diagnostic or **Show Log in Finder** action.

### Resolve a launch outcome

The launcher uses a closed outcome and exit code for headless diagnostics. The progress window uses
plain-language guidance and never displays raw paths, exceptions, or environment values. If it
offers **Show Log in Finder**, use that to inspect the private log; the action is available only
after the log location has been revalidated.

| Outcome and exit                                                     | Action                                                                                                                                                                                 |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `installation-invalid` (10)                                          | Confirm the saved checkout still exists and is built, then run the installer from that checkout.                                                                                       |
| `runtime-unavailable` (11)                                           | Install or select Node 22.22.2 or later within major 22, then rerun the installer with that executable.                                                                                |
| `assets-unavailable` (12)                                            | Build the checkout with Node 22, then open the launcher again.                                                                                                                         |
| `key-source-unavailable` (13)                                        | Preserve the data directory. The Mac launcher requires its owned regular `master.key` beside the local database; shell-only key overrides and external database paths are unsupported. |
| `port-in-use` (20)                                                   | Identify the listener. Stop a recognized GraphGoblin through its normal controls, or configure a verified free port in the installer. The launcher never stops an unrelated listener.  |
| `store-blocked` (21)                                                 | Another GraphGoblin may be starting, running, or shutting down with the same data or database. Wait or stop a recognized session normally; do not remove lock or data files.           |
| `cannot-verify` (22), `launch-busy` (23), `release-unconfirmed` (24) | Wait and open the app again after the current check or shutdown settles. Do not start another process or force a release while ownership is uncertain.                                 |
| `diagnostics-unavailable` (25)                                       | Check that the Mac has free disk space, then try again. If it persists, rerun the installer and preserve the existing installation.                                                    |
| `start-failed` (30)                                                  | Confirm the saved checkout and Node executable still exist, then open the app again.                                                                                                   |
| `child-exited` (31)                                                  | Read the latest gateway startup record, correct its stated cause, and launch again.                                                                                                    |
| `start-timed-out` (32), `startup-unverified` (33)                    | The gateway may still be running. Wait, inspect the log, and verify the matching gateway before trying again; the launcher does not kill it or repeat the spawn.                       |
| `cancelled` (40)                                                     | Quit was accepted before start committed; no failure action is needed. A committed start is not stopped by Quit.                                                                       |
| `unexpected` (70)                                                    | Inspect the launcher log. Nothing is stopped; if it repeats, keep the log for diagnosis.                                                                                               |

The numeric outcomes above belong to the native launcher. They are separate from the managed
gateway's internal exit codes, even though both use the number 70 for different meanings.

### Read gateway startup records

The gateway records a closed startup `stage` and `cause`; the stages are `import`,
`configuration`, `store`, `recovery`, `http`, and `bind`. Causes identify conditions such as a
missing or incompatible module, invalid configuration, held or refused store, missing local key,
recovery failure, or a port that cannot be bound. The record contains no raw exception, path,
configuration, or environment value. Correct the reported condition before another launch. If no
record was written, use the launcher outcome and preserve the logs; do not infer that the gateway
stopped.

Managed gateway exits before readiness are: 70, log destination already in use; 71, destination
unsafe or unavailable; 72/73, application import failed with/without a written diagnostic; and
74/75, startup failed with/without a written diagnostic. These codes are internal to the detached
gateway; interpret them with the launcher outcome and the last gateway record, not as native
launcher exit codes.

The default private logs are `~/Library/Logs/GraphGoblin/Launcher`. An alternate app uses
`~/Library/Logs/GraphGoblin/LauncherInstances/<installation-id>`. The gateway retains
`gateway.log` and `gateway.log.1`, 4 MiB each; the native launcher retains `launcher.log` and
`launcher.log.1`, 256 KiB each. Old records roll off. The native launcher also takes private
per-user coordination locks under `~/Library/Application Support/GraphGoblin/LauncherLocks`; the
API's data-directory and database writer leases remain authoritative. Do not delete log, lock,
lease, key, database, or receipt files to clear an error.

The launcher gives a gateway up to 60 seconds to be admitted as ready. After an eligible failed
attempt, it may make one best-effort final diagnostic write with a separate wait of at most 250 ms.
That bounded log wait does not extend the 60-second admission deadline or trigger another spawn.
Quit cancels pre-commit work; after a start is committed, quitting or closing the browser only
ends observation. Stop the gateway through the existing authenticated shutdown API. The browser's
Wait and Force choices are available only after an externally initiated drain reaches its choice
phase; they do not start a drain. See [Gateway shutdown](../07-api-and-streaming.md#gateway-shutdown-224).

### Refused bundle or fresh store

The installer accepts only the managed bundle layout: `Contents` with exactly `Info.plist`,
`MacOS`, and `Resources`; `MacOS` with exactly `GraphGoblin`; and `Resources` with exactly
`launcher.json`. Finder additions such as `Icon\r`, `.DS_Store`, or any unknown file, link, owner,
identity, mode, or ACL make the bundle untrusted. Do not remove unexpected contents to force an
update; preserve the app and ask a maintainer to inspect it.

The data directory must be owned by the current user and must not be group- or world-writable. An
existing store needs its owned local regular `master.key`; the launcher uses the local SQLite
database at `<data-directory>/graphgoblin.db`. First-key creation is allowed only for a genuinely
empty directory after both writer leases are held. Finder metadata such as `.DS_Store` in a keyless
directory means it is not fresh, so startup refuses instead of creating a key. Preserve every entry
and the existing key/data together; inspect the directory or choose another verified empty location
through the installer. The launcher does not support shell key overrides or external SQLite paths.

### Installer receipt inspection and repair

Installer recovery is a maintainer procedure, not a user cleanup step. Preserve the app, receipt,
and every stage while gathering evidence. Never delete a receipt, invent a witness, rename an
unverified stage, or use a blanket cleanup command. A receipt is selected only by a validated
32-hex `GraphGoblinInstallationID` in the app's `Info.plist`, then read from
`~/Library/Application Support/GraphGoblin/LauncherInstalls/<id>.json`. Authenticate the private,
ACL-free receipt and its physical parent before interpreting its canonical compact, sorted JSON.
Its exact keys are `version`, `id`, `name`, `applications`, and `installed`, with optional
`staged` and `stageName`. The `applications` identity and each witness's `bundle` identity are
decimal-string device/inode pairs; witness `executable`, `plist`, and `configuration` values are
SHA-256 hashes of the three managed files.

An update stage is named `.graphgoblin-launcher-stage-<32-hex>` under the same physical
`~/Applications` directory and contains the app name at the opposite generation. While both
pending fields exist, the next installer requires the stage to match the witness opposite the live
target. A missing or mismatching stage is a safe refusal. Runtime can verify either witnessed
target generation without consulting the stage. A first-install pending receipt can have
`stageName` without `staged`; once its target matches `installed`, the next installer does not need
that stage.

Only a qualified maintainer may repair a receipt, and only while holding the installer's exclusive
lock on the physical Applications directory. Save the original metadata first. Independently
verify the private ACL-free canonical receipt, its parent and Applications identities, strict target
layout and ownership, and all three file hashes and identities against exactly one existing
witness. Confirm that the other stage is positively absent at its recorded name. Then the stable
receipt may put the verified live witness in `installed`, omit both `staged` and `stageName`, and
retain the same ID, app name, and Applications identity in the same private ACL-free canonical
format. If the target or stage is unknown, foreign, present but not matched to the opposite witness,
or otherwise ambiguous, stop and preserve all bytes for inspection. If a valid opposite stage is
present, preserve both generations and rerun the normal installer; do not manually remove it.

An alternate name such as `GraphGoblin Support.app` can provide temporary access only when the
problem is limited to the managed app bundle. Use the same explicit Node, data directory, and port
with the installer's existing options. The alternate app has a distinct installation ID and log
directory, while the per-user locks still prevent a parallel writer or listener bypass. It does not
repair a missing key, a blocked store, or an unknown listener.

Read the run's failure banner and event log first. Record the run ID, failing node, code, and message before changing anything. Use the [failure-code reference](03-run-and-observe.md#act-on-failure-reasons) for every contract code.

## Inference prompt delivery

Inspect `failure.inference.submission` and the visit's `harness.turn` / `harness.submission`
events. A session ID or init announcement alone proves no prompt acceptance.

For non-pinned generic failures, Codex permits Resume even when the adapter reports
`retriable: false` for an exit or lost stream. Claude requires the adapter's `retriable`
evidence. Both still need a usable session for uncertain recovery; pinned unsupported-policy,
configuration and argument refusals remain non-resumable.

| Case                                                                                                                                                                                                         | Action                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Definitely not submitted (`definitely-not-submitted`)                                                                                                                                                        | Fix the external cause and Resume when eligible: the exact saved authored/repair task uses its original session selection. Unsupported policy, invalid configuration and rejected arguments need a corrected definition and a new run; the failed run's definition is pinned.                                                                                                                                                                         |
| Delivery uncertain (`HARNESS_DELIVERY_UNCERTAIN`, or a specific timeout/quota/storage cause with `delivery-uncertain`)                                                                                       | When eligible, Resume continues a usable recorded session. An inherited previous/named ID without authored-task acceptance is insufficient. When non-resumable, inspect possible effects and use **Replay from the node** for a deliberate attempt. Stop an unconfirmed native process first.                                                                                                                                                         |
| The provider refused the request (`HARNESS_TURN_FAILED` with `details.adapterCode: HARNESS_ARGUMENTS_REJECTED`; the message starts `The provider refused the request (HTTP 400, …)` and quotes the provider) | The provider refused a value the run's pinned definition sends, such as an effort or model it does not accept for this model or account. The failure keeps this cause even when the provenance says `delivery-uncertain` (Codex had already taken the prompt into its conversation). Resume is never offered, because the same request would be refused again. Correct the node, decision or default the message names, publish, and start a new run. |
| Session missing (`HARNESS_SESSION_MISSING`)                                                                                                                                                                  | Preserve and inspect the failed run. Resume is refused. Use **Replay from the node** for a deliberate attempt; named-session lookup can still select the same missing conversation. To change that policy, correct the definition and start a new run. For eligible failures use the explicit Start fresh session control described below (#265).                                                                                                     |

## Codex cannot start a shell command on Windows

If Codex reports “app runtime provisioning service is unavailable” when a turn tries to
start a command, check how you started the gateway. In the
[#846 checks](../qa/2026-12-20-846-bundled-cli/providers.md), the adapter test inherited
the environment of a Codex desktop agent session. Text replies
worked, but the sleeping command used to test cancellation never started.

Start the gateway from a normal terminal outside the agent session or use the
[Windows launcher](01-install-and-first-run.md#optional-windows-desktop-and-taskbar-launcher)
under the same signed-in user. Keep the configured sandbox and approvals. Try a harmless
command in a fresh run to check that the CLI can start a process.

## Codex model unavailable for this account or endpoint

For a Codex inference turn, check the failed run's message, not just its top-level code. A structured provider refusal
(`HTTP 400`, `invalid_request_error`) appears as `HARNESS_TURN_FAILED` with
`details.adapterCode: HARNESS_ARGUMENTS_REJECTED`, followed by the provider's explanation.
When that explanation says the selected model is unavailable for the account or endpoint,
it identifies the cause of that request. A generic failure, malformed output, or an
unknown/transient error does not by itself establish an account restriction.

An enabled catalogue row and a successful **Retry preflight** do not test model access.
Preflight checks installation, CLI capabilities and login without sending a model turn.
Shipped model definitions and the bundled CLI's static plan information do not measure current
access; GraphGoblin's catalogue has no account-plan field. The `gpt-5.5` ChatGPT-account refusal reported in
[October 2026](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/427) is historical evidence,
not a current availability claim for your account. An API-key login is not a guaranteed remedy.

Choose a model the provider supports for the login and endpoint used by the API process, or
deliberately change that user's Codex login/provider configuration to a supported choice.
Correct the affected inference node or default, publish if the definition changed, and restart
the API if process defaults changed before starting a new run. This pinned argument refusal has no Resume: repeating its saved request would send
the same rejected choice. Keep the original run and its delivery provenance; do not infer
that no effects occurred from the top-level failure alone. GraphGoblin does not fall back to
another model, repeatedly retry the refusal, or disable a shipped model for every account.

An LLM decision deliberately omits provider text. A refused Codex route request instead records
`EVALUATION_PROVIDER_FAILED`, `details.code: DECIDER_HTTP_ERROR`, and “Decision provider request
failed,” with no Resume. That safe category cannot establish an account restriction. Check the
decision's selected model against the login and endpoint, choose a supported combination,
correct and publish the decision, and start a new run. Keep the original failure; do not infer
an account-specific explanation from that generic category.

## Find the symptom

For `SCRIPT_OUTCOME_UNCERTAIN`, the previous script attempt may already have produced its effect before its result was recorded. Recovery leaves it failed. Inspect the external system, then choose **Recover script**: **Resume** runs it again in the same run; **Replay** runs it in a new run from the failed node; **Cancel** leaves the run failed. Either retry may repeat the effect. `SCRIPT_START_FAILED` instead means the runner proved the command did not start. Restore an external prerequisite, such as a missing executable, then explicitly Resume. To change the command, arguments or working-directory configuration, start a fresh run from the corrected definition: use a published version for the UI's **New run**, or test the saved draft [through the API](03-run-and-observe.md#start-through-the-api) with the editable draft's `versionId` and `allowDraft: true`. Neither Resume nor Replay applies the change because both keep the pinned version. See [Windows batch commands](#windows-batch-commands). Nonzero completed exits retain `SCRIPT_EXIT_CODE`. The failure's `script` fields identify the visit, dispatch, state and known exit code.

After upgrading, an unfinished script visit from an earlier build may have no dispatch marker even though it already produced an effect. Recovery classifies it as `SCRIPT_OUTCOME_UNCERTAIN` with a visit ID and no dispatch ID; it does not run the command. The same failure and recovery choices remain available if writing a dispatched script's progress or completion failed. Repair the storage fault, inspect any external effect, then choose Resume or Replay knowingly, or leave the run failed with Cancel. No store reset or migration is required.

| Symptom                                                                                                                                                                                                                                                                                                                                                                                                                                      | Likely cause                                                                                                                                                                                                                                                                                                                                                                                                  | Fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Harness preflight says not authenticated; a run fails with `HARNESS_NOT_AUTHENTICATED`                                                                                                                                                                                                                                                                                                                                                       | The selected harness login is missing or expired for the API process user.                                                                                                                                                                                                                                                                                                                                    | Run `codex login` or `claude auth login` as that user, check preflight again, and resume only a resumable failure.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| A Codex run fails with `HARNESS_QUOTA_EXHAUSTED`: `You've hit your usage limit … try again at <time>`                                                                                                                                                                                                                                                                                                                                        | The Codex usage limit of the ChatGPT plan that the API process user is signed in with has been reached. The message is the provider's own and says when the limit resets. MCP server sign-in errors that Codex logs beside it are not the cause, and the harness is not signed out.                                                                                                                           | Wait until the time the message names, or add credits as it says, then Resume the run if it is offered. Signing in again does not help.                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Codex cannot be started                                                                                                                                                                                                                                                                                                                                                                                                                      | Missing executable, platform binary, or wrong `GG_CODEX_BINARY`.                                                                                                                                                                                                                                                                                                                                              | Check preflight's message; correct the native executable override or reinstall the needed CLI/dependencies. Turn errors can appear as `HARNESS_TURN_FAILED`.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| A Codex turn fails before it starts: `Codex could not list the machine's MCP servers` (or `its features`, or `the machine's plugins`), `so the turn did not start`                                                                                                                                                                                                                                                                           | Before a turn GraphGoblin runs the read-only listings its tool access needs in the turn's working directory: `codex mcp list --json` (isolated turns, and turns with declared servers), `codex features list`, and `codex plugin list --json` (whenever plugins can load). That call failed, usually because your Codex `config.toml` does not load.                                                          | Run the named command in a terminal in that directory to see the CLI error, fix the configuration it names, then Resume. A server name with characters other than letters, digits, `_` and `-`, or named `__proto__`, `constructor` or `prototype`, cannot be switched off through `--config`: rename it.                                                                                                                                                                                                                                                                                                   |
| `HARNESS_TURN_FAILED` with `details.adapterCode: HARNESS_INVALID_CONFIGURATION`: `The Codex config override key "…" cannot be passed through --config`                                                                                                                                                                                                                                                                                       | A key in the node's Config overrides has a segment that is not one plain key (letters, digits, `_`, `-`), or is `__proto__`, `constructor` or `prototype` (ADR-0063).                                                                                                                                                                                                                                         | Edit the node: write each key as plain segments, for example `{"mcp_servers": {"docs": {"enabled": true}}}`, publish, and start a new run. Resume repeats the same pinned overrides and is not offered.                                                                                                                                                                                                                                                                                                                                                                                                     |
| Claude preflight fails or Claude cannot be started                                                                                                                                                                                                                                                                                                                                                                                           | The owner-installed CLI is missing, not signed in with Claude.ai, older than 2.1.358 (the release tool access was qualified on), missing a required option such as `--include-hook-events`, or is running on an unsupported platform (only native Windows, macOS and Linux are supported).                                                                                                                    | On native Windows, run `claude --version`, sign in with `claude auth login` as the API user, and check `GG_CLAUDE_BINARY` or `%USERPROFILE%\.local\bin\claude.exe`. On Linux, check the service `HOME`, CLI path and Claude.ai login. On macOS, run `claude --version` and `claude auth login` as the API user in that user's GUI login session. If the CLI is not in an absolute entry of the API's own `PATH` or in `~/.local/bin`, `/opt/homebrew/bin` or `/usr/local/bin`, set `GG_CLAUDE_BINARY` to its full path. Read the safe problem shown by preflight; do not share raw auth output.             |
| On macOS, Claude preflight says `CLI not found` ("Claude CLI was not found on PATH, in the documented install locations or at GG_CLAUDE_BINARY.") although `claude --version` works in Terminal                                                                                                                                                                                                                                              | The API does not search where the CLI is installed. It looks only in the absolute entries of its own `PATH`, which for a LaunchAgent is usually just system folders, then in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`.                                                                                                                                                                        | Run `command -v claude` in Terminal and set `GG_CLAUDE_BINARY` to that full path in the API's environment (for the Finder and Dock launcher, rerun its installer with `--claude-binary`), then retry preflight.                                                                                                                                                                                                                                                                                                                                                                                             |
| On macOS, Claude preflight does not become ready although `claude auth status` works in Terminal                                                                                                                                                                                                                                                                                                                                             | The API runs outside your GUI login session (over SSH, as a LaunchDaemon, or as another user), so the CLI cannot reach the Claude.ai login in your login Keychain.                                                                                                                                                                                                                                            | Start the API as yourself in your GUI login session: from Terminal, the Finder and Dock launcher, or a LaunchAgent loaded in that session. Run `claude auth login` there if needed, then retry preflight.                                                                                                                                                                                                                                                                                                                                                                                                   |
| Claude reports `HARNESS_UNSUPPORTED_POLICY`                                                                                                                                                                                                                                                                                                                                                                                                  | The requested policy is unsupported, runtime init/tool evidence advertises an unexpected plugin, skill or tool (in `isolated` access), the model called a tool the session did not advertise, or GraphGoblin's own plugin loaded.                                                                                                                                                                             | Select `read-only`/`never` or `danger-full-access`/`never`; remove explicit `networkAccess: false` and raw `configOverrides`. A read-only turn whose model tried `Write`, `Edit` or `Bash` is refused by design. For a named unexpected component, update GraphGoblin or report the CLI version and the safe error name. Keep the policy checks enabled.                                                                                                                                                                                                                                                    |
| A draft or publish reports `MCP_SERVER_UNKNOWN`: `MCP server "…" is not declared in Settings`                                                                                                                                                                                                                                                                                                                                                | The loop's or a step's `mcpServers` selects an id that the owner's Settings `tools.mcpServers` do not declare.                                                                                                                                                                                                                                                                                                | Declare the server ([Declare tools on the gateway](06-settings-and-secrets.md#declare-tools-on-the-gateway)) or remove the id from the selection, then publish.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| A manual start answers 422 `TOOL_ACCESS_INVALID`: `Tool access checks failed against the Settings this run would pin`                                                                                                                                                                                                                                                                                                                        | A definition the run would pin, a subloop target included, selects an undeclared server, or has an Ollama fallback for a step that selects servers. The listed issues name the loop, node and path.                                                                                                                                                                                                           | Fix each listed issue: declare the server or change the selection, then start again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| A draft or validation reports `SETTINGS_INVALID` at `owner.tools`, or a manual start answers 422 `SETTINGS_INVALID`: `Settings key "tools" does not hold a valid value (…)`                                                                                                                                                                                                                                                                  | The stored owner `tools` setting does not match the current contract, for example a value saved before the key was validated or edited by hand. New runs cannot pin it and publication waits for it; the gateway still starts and `GET /settings` still shows the value.                                                                                                                                      | Save a valid value with `PUT /settings` ([Declare tools on the gateway](06-settings-and-secrets.md#declare-tools-on-the-gateway)), or remove it with `DELETE /settings/tools` to use the defaults, then start again.                                                                                                                                                                                                                                                                                                                                                                                        |
| A draft or validation reports `FALLBACK_DUPLICATE`: `Fallback N resolves to <harness> <model>, the same harness and model as …`, or a manual start answers 422 `FALLBACK_INVALID`                                                                                                                                                                                                                                                            | After model inheritance, a fallback entry resolves to the same harness and model as the step or an earlier entry, for example `{"harness": "codex"}` beside a step that names the Codex default model. Trying it again would meet the same refusal.                                                                                                                                                           | Give the entry a different `model`, change the step's model, or remove the entry, then publish and start again. A manual start checks against the defaults the run would pin, so a changed owner or process default can produce it too.                                                                                                                                                                                                                                                                                                                                                                     |
| A run fails `EVALUATION_INVALID_CONFIGURATION` with `details.code: MCP_SERVER_UNKNOWN`                                                                                                                                                                                                                                                                                                                                                       | The run, started by a schedule, webhook or another non-manual path, pinned owner tool settings that do not declare a server its step selects, for example after the server was removed from Settings.                                                                                                                                                                                                         | Declare the server again or change the loop, publish, and start a new run. The failed run keeps its pin and is not resumable.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| A draft or publish reports `TOOL_ACCESS_UNSUPPORTED`: `Fallback N cannot run this step: Ollama is tool-free, but the step selects MCP servers`                                                                                                                                                                                                                                                                                               | An Ollama fallback entry cannot use the servers the step selects, directly or from the loop.                                                                                                                                                                                                                                                                                                                  | Remove the Ollama entry, choose another harness, or give the step `"mcpServers": []`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Saving an inference step fails with `Fallback needs a fresh session`, `Fallback N repeats …` or `Fallback N cannot run this step: …`                                                                                                                                                                                                                                                                                                         | A step with `fallback` must use `session.policy: "fresh"`, no entry may repeat an earlier harness and model, and every entry must accept the step's options, tool access and instructions (Claude and Ollama refuse `workspace-write`, approval prompts and raw overrides; Ollama also refuses tool access and instructions).                                                                                 | Choose a fresh session, remove the repeated entry, or change the step's options so every entry supports them, for example `read-only` with approval `never`.                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Saving an Ollama step fails: `Ollama has no configured tools; remove tool access`, `Ollama MCP servers are unsupported` or `Ollama instructions are unsupported; include them in the prompt`                                                                                                                                                                                                                                                 | Ollama runs fresh, tool-free turns with only the rendered prompt.                                                                                                                                                                                                                                                                                                                                             | Remove `tools` and `instructions` (**Use Ollama limits** in the editor does this), and put instructions in the prompt.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| A run reports `harness.fallback` events, or fails with `details.fallback`                                                                                                                                                                                                                                                                                                                                                                    | The step's harness was out of quota, signed out, not installed, incompatible or missing its model before doing any work, so the next fallback entry ran. `details.fallback` lists every attempt and its code when the whole chain failed.                                                                                                                                                                     | Nothing is needed when a fallback answered. When the chain failed, fix the listed causes (sign in, wait for quota, install), then Resume: the chain starts again from the step's own harness.                                                                                                                                                                                                                                                                                                                                                                                                               |
| A step with `fallback` failed for quota or sign-in without trying its fallback                                                                                                                                                                                                                                                                                                                                                               | The turn had already started a command, file change, tool call, search or other action (a Codex item counts as soon as it starts, even if it never completed), or the failure came from a schema repair, a continuation or after the result. Moving on could repeat that effect, so the failure stays on the harness. Message, reasoning, plan updates and the harness's own evidence never block a fallback. | Inspect the turn's progress for what it started, then Resume or Replay deliberately once the harness is available again.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `HARNESS_TURN_FAILED` with `details.adapterCode: HARNESS_INVALID_CONFIGURATION`: `The gateway MCP server "…" has the same name as an MCP server in the machine's Codex configuration` (Codex) or `Claude declared MCP server … collides with a configured MCP server of the same name` (Claude)                                                                                                                                              | A declared gateway server's id matches a server the harness already configures, standalone or plugin-owned. Codex would merge the two and Claude would drop yours.                                                                                                                                                                                                                                            | Rename the gateway server in Settings (and in the selections that use it), publish, and start a new run; or remove the harness's own server.                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Saving a Codex step fails at `config.harnessOptions.configOverrides`: `Codex receives the step instructions as developer_instructions; remove developer_instructions from the raw overrides or remove the step instructions` (a run pinned to such a step fails `HARNESS_TURN_FAILED` with `details.adapterCode: HARNESS_INVALID_CONFIGURATION`: `The step sets instructions and its Codex configOverrides also set developer_instructions`) | Codex receives the step's instructions as `developer_instructions`, so it would get two sets of instructions.                                                                                                                                                                                                                                                                                                 | Keep one: remove `developer_instructions` from the overrides or remove the step's instructions, publish, and start a new run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `HARNESS_TURN_FAILED`: `Codex would load GraphGoblin's own plugin "…" from the machine's configuration and cannot switch it off for this turn`                                                                                                                                                                                                                                                                                               | GraphGoblin keeps its own plugin out of loop turns, and this plugin id cannot be addressed by one `--config` key.                                                                                                                                                                                                                                                                                             | Disable that plugin in the Codex configuration, or give the step `isolated` tool access, then Resume.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `HARNESS_TURN_FAILED` with `details.adapterCode: HARNESS_UNSUPPORTED_POLICY`: `GraphGoblin's own Claude plugin is enabled by managed settings and cannot be excluded from loop turns`                                                                                                                                                                                                                                                        | Managed settings outrank the session settings GraphGoblin uses to turn its plugin off.                                                                                                                                                                                                                                                                                                                        | Ask whoever manages the machine's Claude settings to stop enabling the plugin, or give the step `isolated` tool access.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `HARNESS_TURN_FAILED` with `details.adapterCode: HARNESS_INVALID_CONFIGURATION`: `Claude declared MCP server … did not connect (startup status failed)` (or `pending`)                                                                                                                                                                                                                                                                       | A declared gateway server did not start before Claude's MCP startup timeout. Nothing was submitted.                                                                                                                                                                                                                                                                                                           | Check the server's `command`, `args` and `env` by running it yourself as the gateway's user, raise its `startupTimeoutSeconds`, then start a new run. `Claude declared MCP servers did not report their status before the startup deadline` is the same problem reported as `INFERENCE_TIMEOUT`.                                                                                                                                                                                                                                                                                                            |
| `HARNESS_TURN_FAILED` with `details.adapterCode: HARNESS_INVALID_CONFIGURATION`: `Claude configuration files could not be read to apply tool access`                                                                                                                                                                                                                                                                                         | An inherited Claude turn reads the managed settings, `~/.claude/settings.json`, `~/.claude.json` and `~/.claude/skills` to exclude GraphGoblin's plugin and check server names, and one exists but cannot be read by the gateway's user.                                                                                                                                                                      | Fix that file's permissions, then start a new run, or give the step `isolated` tool access.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `HARNESS_TURN_FAILED` with `details.adapterCode: HARNESS_INVALID_CONFIGURATION`: `Claude launch is too long for the Windows command line (…)` or `Claude launch arguments are too long (…)`                                                                                                                                                                                                                                                  | The step's instructions or output schema made the Claude command line longer than the operating system accepts (on Windows 32,767 characters, elsewhere about 1,000,000 bytes of arguments and environment). Nothing was started or submitted.                                                                                                                                                                | Shorten the step instructions or the output schema, publish, and start a new run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `HARNESS_TURN_FAILED` with `details.adapterCode: HARNESS_INVALID_CONFIGURATION`: `The Codex command line would be too long for Windows (…)`, `The Codex launch argument "…" would be too long for Linux (…)` or `The Codex launch arguments and environment would be too long (…)`                                                                                                                                                           | A Codex turn's `--config` overrides (each selected MCP server's definition, the rendered instructions and the node's raw `configOverrides`) made a command line the operating system would not start: 32,767 characters on Windows, one string of 131,072 bytes on Linux, or 1,000,000 bytes of arguments and environment. Nothing was started or submitted, and the step does not fall back.                 | Select fewer MCP servers for the step, or shorten their definitions, the step instructions or the `configOverrides`, then publish and start a new run.                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| A Claude step that inherits configured tools does not see a server, hook, skill or `CLAUDE.md` from its working directory, or a server added with `claude mcp add`                                                                                                                                                                                                                                                                           | Inherited Claude turns load the user scope only (`--setting-sources user`). The working directory's `.claude/settings*.json`, `.mcp.json`, project `CLAUDE.md`, skills, agents and commands never load, and `claude mcp add` stores servers in the local scope by default, which does not load either.                                                                                                        | Add the server to your user scope (`claude mcp add --scope user …`) or declare it on the gateway and select it ([Declare tools on the gateway](06-settings-and-secrets.md#declare-tools-on-the-gateway)). Put step-specific instructions in the step's **Instructions**.                                                                                                                                                                                                                                                                                                                                    |
| A run fails `TEMPLATE_ERROR`: `The rendered instructions are N characters; at most 16000 can be sent to a harness`                                                                                                                                                                                                                                                                                                                           | The step's instructions rendered to more than 16,000 UTF-16 code units, which harnesses cannot receive on the command line. Nothing was sent.                                                                                                                                                                                                                                                                 | Shorten the instructions template or what it includes, publish, and start a new run; Resume repeats the pinned template and is not offered.                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| A loop read, publish or start answers 409 `LOOP_UPGRADE_REQUIRED` naming `/nodes/<n>/config/capabilities`                                                                                                                                                                                                                                                                                                                                    | The stored definition still carries the retired inference `capabilities` field, which tool access replaced (#713).                                                                                                                                                                                                                                                                                            | Remove the field and choose `tools` instead if the step needs tools; see the CHANGELOG upgrade note for the SQL. A draft-run snapshot cannot be edited: delete its loop once its runs are terminal, or reset the store.                                                                                                                                                                                                                                                                                                                                                                                     |
| Claude reports `HARNESS_PROTOCOL_ERROR` after green preflight                                                                                                                                                                                                                                                                                                                                                                                | Unknown pre-init record, malformed metadata/evidence, inconsistent session or incomplete result. Unknown post-init status records are ignored.                                                                                                                                                                                                                                                                | Preflight checks prerequisites without a model turn. Read the detected CLI version and record `type`/`subtype` in the safe diagnostic. Update GraphGoblin or report this Claude CLI version and the safe error. CLI 2.1.287 UI metadata and bundled plugin-authoring components are supported. Do not share raw streams, auth output or account rate-limit details.                                                                                                                                                                                                                                         |
| Claude cancellation reports `HARNESS_TERMINATION_UNCONFIRMED`                                                                                                                                                                                                                                                                                                                                                                                | The adapter could not confirm that the Claude CLI process tree stopped. On macOS this includes a process group that still had members 4 seconds after `SIGKILL`.                                                                                                                                                                                                                                              | Treat the run as a failed, nonresumable termination, not as cancelled. Stop any remaining CLI process, inspect the run and workspace effects, then start a new run only after confirming it is safe.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Claude model `claude-fable-5-1` is unavailable                                                                                                                                                                                                                                                                                                                                                                                               | The model is explicitly disabled (`MODEL_DISABLED`) or absent from the supported catalog (`MODEL_NOT_IN_CATALOG`).                                                                                                                                                                                                                                                                                            | Enable the catalog entry if disabled, or choose a supported identity if absent. Auth, quota and transport failures are separate prerequisite/execution errors; inspect Harness preflight and choose Retry preflight.                                                                                                                                                                                                                                                                                                                                                                                        |
| Draft saves, Settings, and runs fail with `EVALUATION_INVALID_CONFIGURATION`. Publish returns `LOOP_INVALID`. Each reports `EFFORT_UNSUPPORTED` as the reason.                                                                                                                                                                                                                                                                               | The effort is not one the selected or inherited model offers: for example `none` or `max` on GPT-5.5, or `none` with Claude. The Effort field names the model that does not support it, and the node shows the issue. A run pinned to such an effort fails before any provider request.                                                                                                                       | Choose an effort the model offers, or Default, in the node, LLM decision, loop defaults, Settings or `GG_DEFAULTS`. Publish and start a new run; the failed run's definition is pinned.                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Codex rejects the model ID                                                                                                                                                                                                                                                                                                                                                                                                                   | Execution rejected the selected ID for this account, or the ID is misspelled.                                                                                                                                                                                                                                                                                                                                 | Correct the node model or `defaults.byHarness.codex.model` in the loop, owner settings, or `GG_DEFAULTS`. The catalog does not verify account access; see [model-access troubleshooting](#codex-model-unavailable-for-this-account-or-endpoint) for inference and decision diagnostics. Publish a new version for node/loop changes; restart for process defaults.                                                                                                                                                                                                                                          |
| A Codex command fails with `CreateProcessWithLogonW failed: 267`                                                                                                                                                                                                                                                                                                                                                                             | The command's working directory is missing or longer than 258 characters (`CreateProcessAsUserW failed: 267` in the unelevated sandbox).                                                                                                                                                                                                                                                                      | The run transcript does not show a command's own directory. Open the worker's Codex session log (`%USERPROFILE%\.codex\sessions`, file name containing the node's session ID) and read that tool call's `workdir`. Check that this `workdir` exists and has at most 258 characters, whether or not it matches the node's working directory (a command may use another directory on purpose). A `workdir` that drops a segment of the node's directory is a probable typo by the worker, as in the diagnosed case, and needs no GraphGoblin change. [Diagnosis](../qa/2026-10-19-wp-f5-launch-diagnosis.md). |
| Claude preflight says `Claude CLI could not be started (ENOENT)`, perhaps naming its temporary check folder; `claude --version` works                                                                                                                                                                                                                                                                                                        | Preflight could not start the CLI or establish why (#364). A working `claude --version` may use another executable or account. If the problem names the check folder, the API's `TEMP`/`TMP` has 234 characters or more.                                                                                                                                                                                      | First check, for the account running the API, the executable it uses (`GG_CLAUDE_BINARY`, else `%USERPROFILE%\.local\bin\claude.exe` on Windows or the first match of the macOS or Linux search), that this account is signed in, and the API's `TEMP` and `TMP`. If those paths have 234 characters or more, the Claude check directory exceeds the Windows 258-character working-directory limit: set both to a shorter directory and retry preflight. `CLI not found` means the configured full path and its `.com`/`.exe` forms are absent; a name without a full path is not looked up.                |
| A Claude run fails: `Claude could not be started because the working directory does not exist` (or `is not a folder`, or is longer than 258 characters)                                                                                                                                                                                                                                                                                      | When the CLI was started, the node's working directory was missing, a file, or longer than the 258 characters Windows allows (#364). Nothing was submitted.                                                                                                                                                                                                                                                   | Correct the loop's working-directory setting so that the folder exists and its full path has at most 258 characters; for a temporary workspace, use a shorter `GG_DATA_DIR`. These failures are not resumable: start a new run. `Claude could not be started (ENOENT); check the Claude executable's path and permissions and the working directory` establishes neither cause: check both.                                                                                                                                                                                                                 |
| Codex reports denied writes                                                                                                                                                                                                                                                                                                                                                                                                                  | The node uses a read-only sandbox, or writes outside its allowed workspace.                                                                                                                                                                                                                                                                                                                                   | Choose the intended fixed working directory and `workspace-write` for a node that should edit it. Publish and start the corrected version. Check actual target permissions; full access is not required for ordinary workspace edits.                                                                                                                                                                                                                                                                                                                                                                       |
| A run stays waiting                                                                                                                                                                                                                                                                                                                                                                                                                          | It needs input, a matching signal, a timer, a heartbeat condition, or a child result.                                                                                                                                                                                                                                                                                                                         | Read `waiting.kind`. Submit the form or use `provide_input`/`send_signal`; inspect the child or probe. Resume is for paused/failed runs, not answering a wait.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| A paused run does not accept input                                                                                                                                                                                                                                                                                                                                                                                                           | Pause holds execution; the input endpoint requires waiting status.                                                                                                                                                                                                                                                                                                                                            | Resume first, then answer when the input wait appears.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| SSE disconnects or arrives in bursts behind a proxy                                                                                                                                                                                                                                                                                                                                                                                          | Proxy buffering or idle timeout.                                                                                                                                                                                                                                                                                                                                                                              | Disable buffering, allow streaming and heartbeat traffic, extend the idle timeout, and reconnect with the last sequence. See the curl commands below.                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Webhook returns 401 `TIMESTAMP_MISSING`                                                                                                                                                                                                                                                                                                                                                                                                      | Timestamp/body HMAC has a missing, ambiguous or invalid timestamp header.                                                                                                                                                                                                                                                                                                                                     | Send one `x-graphgoblin-timestamp` header as ISO 8601 or Unix seconds.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Webhook returns 401 `TIMESTAMP_OUT_OF_WINDOW`                                                                                                                                                                                                                                                                                                                                                                                                | Clock skew or an old/future timestamp for timestamp/body HMAC.                                                                                                                                                                                                                                                                                                                                                | Synchronise clocks and sign a fresh delivery inside `authentication.windowSeconds`. Freshness applies only to authentication.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Webhook returns 401 `SIGNATURE_INVALID`                                                                                                                                                                                                                                                                                                                                                                                                      | Wrong secret, header, digest format, or changed body bytes.                                                                                                                                                                                                                                                                                                                                                   | Use the worked signing example, the configured header, and the exact body bytes sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Webhook returns 202 but no run appears                                                                                                                                                                                                                                                                                                                                                                                                       | The input is saved, pending, a historical filtered delivery, failed admission or already consumed by an explicit key.                                                                                                                                                                                                                                                                                         | Inspect Events delivery state and run links. Pending admission recovers with the same intent/run ID. Identical unkeyed bodies may start separate runs; authored-key duplicates remain acknowledged.                                                                                                                                                                                                                                                                                                                                                                                                         |
| Webhook returns 404 `HOOK_NOT_FOUND` or 503 `HOOK_NOT_READY`                                                                                                                                                                                                                                                                                                                                                                                 | Disabled/unknown endpoint, absent HMAC secret, or endpoint authentication differs from its pinned definition.                                                                                                                                                                                                                                                                                                 | Fetch enabled trigger paths after publishing, check the safe configuration summary and set the referenced secret for HMAC. None needs no secret.                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Webhook returns 429 `RATE_LIMITED`                                                                                                                                                                                                                                                                                                                                                                                                           | Endpoint rate limit exceeded.                                                                                                                                                                                                                                                                                                                                                                                 | Honour `retry-after` and reduce sender traffic.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Webhook returns 400 `BODY_INVALID`, 413, or 422 `EXPRESSION_FAILED`                                                                                                                                                                                                                                                                                                                                                                          | Invalid UTF-8/JSON for the chosen body mode, over 1 MiB raw bytes, or an expression failure.                                                                                                                                                                                                                                                                                                                  | JSON must be nonempty valid JSON (literal null is valid); Text allows empty UTF-8 and Bytes accepts arbitrary bytes. Keep raw input within 1 MiB and test authored expressions.                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Webhook returns 422 `KEY_INVALID`                                                                                                                                                                                                                                                                                                                                                                                                            | An explicit key expression returned null, undefined, empty string or more than 512 characters.                                                                                                                                                                                                                                                                                                                | Correct the expression and resend. Invalid keys save no input. Whitespace strings remain literal; omit the expression when each delivery should be independent.                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Webhook returns 400 `EVENT_TYPE_AMBIGUOUS` or 422 `EVENT_TYPE_INVALID`                                                                                                                                                                                                                                                                                                                                                                       | Repeated event headers, or control/overlong scalar event metadata.                                                                                                                                                                                                                                                                                                                                            | Send a single header and a control-free event name up to 128 characters. Missing/blank/nonscalar extraction uses the configured fallback.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Starting a run returns 400 `INVALID_INPUT`                                                                                                                                                                                                                                                                                                                                                                                                   | The input does not match the manual trigger's `inputSchema`.                                                                                                                                                                                                                                                                                                                                                  | Read the `errors` in the response and correct the input.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Starting a run returns 404 `LOOP_NOT_FOUND` or 409 `VERSION_NOT_PUBLISHED`                                                                                                                                                                                                                                                                                                                                                                   | Wrong loop ID, no published version, or a draft version without `allowDraft`.                                                                                                                                                                                                                                                                                                                                 | Check the ID, publish, or pass `allowDraft` true with the draft's `versionId`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| A run fails with `MAX_ITERATIONS`                                                                                                                                                                                                                                                                                                                                                                                                            | A node was about to start more often than the loop's `maxIterations`, usually a decision routing back without an exit.                                                                                                                                                                                                                                                                                        | Fix the routing, or raise `maxIterations` in a new version if the repeats are intended.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| The editor says "The draft changed on the server"                                                                                                                                                                                                                                                                                                                                                                                            | Another tab, device, or API client saved this loop's draft after the editor loaded it.                                                                                                                                                                                                                                                                                                                        | Choose **Reload server draft** to take theirs or **Overwrite with this copy** to keep yours.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| The editor says "Another loop already has this name", or Create, Import or a template card says another loop has the name                                                                                                                                                                                                                                                                                                                    | Another of your loops has the same name apart from letter case or spacing. Nothing was created, renamed or overwritten.                                                                                                                                                                                                                                                                                       | Choose a different name: use the suggested name, edit the name yourself, or rename the other loop and choose **Try again**. In the editor your changes stay on this device until a name is accepted.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Loops and runs are missing after an update                                                                                                                                                                                                                                                                                                                                                                                                   | The default data directory moved from `./data` to `~/.graphgoblin`.                                                                                                                                                                                                                                                                                                                                           | Set `GG_DATA_DIR` to the old directory, or stop the API and move its contents. With `%` in the data directory path, see [Default database location](08-offline-upgrade.md#same-format-upgrade-default-database-location).                                                                                                                                                                                                                                                                                                                                                                                   |
| Startup says `GraphGoblin did not start: this build cannot open the store`                                                                                                                                                                                                                                                                                                                                                                   | The store is in an older format, has no valid format marker, or is a damaged format-4 store. No stored data was changed.                                                                                                                                                                                                                                                                                      | Keep running the build that wrote it, repair a damaged store by hand, or start fresh with the reset the message prints; see [Reset and start fresh](08-offline-upgrade.md).                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Import returns 400 `LOOP_FORMAT_UNSUPPORTED`                                                                                                                                                                                                                                                                                                                                                                                                 | The file is a loop export or definition in another format; this build does not convert it.                                                                                                                                                                                                                                                                                                                    | Re-create the loop, or export it again from a build that writes format 4; see [Old exports](08-offline-upgrade.md#old-exports).                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| The editor shows **Unsupported device draft**                                                                                                                                                                                                                                                                                                                                                                                                | This browser holds a draft of the loop from an older build. It is not converted or overwritten.                                                                                                                                                                                                                                                                                                               | Export it if you want its contents, then **Discard this device draft**; only this browser's copy is removed.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--preflight` or the install script reports `FAIL`                                                                                                                                                                                                                                                                                                                                                                                           | A check that blocks runs failed: Node is not 22.x, data directory not writable, broken master key or database, or Codex missing or logged out.                                                                                                                                                                                                                                                                | Read the check's detail, fix it, and run the command again; `WARN` lines do not block a start.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| PowerShell reports that `pnpm.ps1` cannot be loaded                                                                                                                                                                                                                                                                                                                                                                                          | The execution policy blocks npm's PowerShell shims.                                                                                                                                                                                                                                                                                                                                                           | Call `pnpm.cmd` (or `codex.cmd`) instead.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `another GraphGoblin process holds <path>` or `Store ownership could not be verified (<reason>): <path>`                                                                                                                                                                                                                                                                                                                                     | An API, reset or key-creation command owns the data-directory or SQLite-file lock, or its owner record is malformed or cannot be verified. The shell API startup refusal is one line without a stack.                                                                                                                                                                                                         | For a live owner, check its port/configuration and wait for the owning process to finish or stop it before retrying; changing ports does not bypass ownership. For uncertain ownership, [independently verify the owner is gone and all store users have stopped](#windows-launcher), then back up and remove only the named stale owner record or `.reclaim` guard. Locks and `.reclaim` sidecars with a confirmed dead PID, or this process's own PID without an in-process hold, are reclaimed automatically. Compose forwards signals through an init and allows one hour for shutdown.                 |
| API fails with `EADDRINUSE`                                                                                                                                                                                                                                                                                                                                                                                                                  | Another process occupies `GG_PORT`, often an existing API.                                                                                                                                                                                                                                                                                                                                                    | Stop the older process or choose a free port and update your UI URL and `GG_API_URL` for MCP.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| SQLite reports locked/busy                                                                                                                                                                                                                                                                                                                                                                                                                   | Another API or database tool is holding a write lock.                                                                                                                                                                                                                                                                                                                                                         | Close the other writer and run one API per database. Back up before investigating; preserve the database and its journal files. The connection config uses a five-second busy timeout.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| The UI is stale after a backend update                                                                                                                                                                                                                                                                                                                                                                                                       | A waiting service worker or cached app shell.                                                                                                                                                                                                                                                                                                                                                                 | Click **Update** in **A new version is available**. If no toast appears, confirm the served build and follow the stale-UI steps below.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| The UI asks for an API key                                                                                                                                                                                                                                                                                                                                                                                                                   | `GG_REQUIRE_API_KEY=true`; this browser has no key, or its key was revoked.                                                                                                                                                                                                                                                                                                                                   | Paste a key. For the first key, stop the API, run `node apps/api/dist/main.js --create-api-key <name>` with the server's environment, then restart (see [Settings](06-settings-and-secrets.md#the-first-key-from-the-command-line)).                                                                                                                                                                                                                                                                                                                                                                        |
| The UI returns 404                                                                                                                                                                                                                                                                                                                                                                                                                           | `GG_WEB_DIST` is empty or points at a missing build, or the checkout was not built.                                                                                                                                                                                                                                                                                                                           | Run `pnpm build`, or set `GG_WEB_DIST` to a built web directory containing `index.html`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Settings defaults change but a run uses another model                                                                                                                                                                                                                                                                                                                                                                                        | A node value or loop default wins over the owner default.                                                                                                                                                                                                                                                                                                                                                     | Clear the node or loop value, or change it; owner defaults apply from the next run start or resume.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

### Windows batch commands

Script commands run without an implicit shell. On Windows, naming a `.cmd` or `.bat` file as
the command fails with `SCRIPT_START_FAILED`: the process runner proved that it did not start.
This is distinct from `SCRIPT_OUTCOME_UNCERTAIN`, which needs explicit recovery consent because
an earlier attempt may have produced effects. A proven start refusal permits ordinary Resume,
but Resume and Replay both use the failed run's pinned command, arguments and working-directory
configuration.

To run a batch file, explicitly choose `C:\Windows\System32\cmd.exe` (use your Windows
installation's actual path), set its arguments to `/d`, `/c` and the intended batch command,
and choose the working directory deliberately. `/d` disables the command processor's AutoRun
commands. The command string after `/c` is interpreted by that shell; keep it authored and
quote paths and arguments for `cmd.exe`, rather than inserting untrusted text. For example,
with a working directory containing `build.cmd`, the arguments are `["/d", "/c", "build.cmd"]`.
Start a fresh run from the corrected definition. The UI's **New run** uses a published version,
so publish the correction before starting it there. To test an unpublished saved draft, use
`POST /loops/{id}/runs` with the editable draft's `versionId` and `allowDraft: true`; the run
freezes a new snapshot without publication. Publishing can arm the new version's cron and
webhook triggers and disable the earlier version's registrations; see
[trigger arming](../08-triggers-and-integrations.md#arming-decided-shipped-in-m6).
Neither Resume nor Replay applies a definition change; both retain the old batch-file command.
If only an external prerequisite changed, such as
restoring a missing executable, Resume can use the existing pinned definition.

## HTTP probe exceeds 64 KiB

HTTP polls and heartbeat probes fail above 65,536 decompressed response bytes with
`HTTP_PROBE_BODY_OVERFLOW`; partial JSON is never presented as success. Find polls
in API log warnings named `poll trigger failed` with that code and the loop/trigger
identity. Find heartbeat failures by the same run failure code in the inspector.

Single-result HTTP probes formerly parsed the full JSON while slicing the body
preview, so a previously working query can now fail. GitHub REST pages containing
30–100 issues can exceed the cap. Narrow query parameters such as the page size,
or use a single-result script probe, which keeps its 10 MiB capture and full JSON
parsing. Items-mode script probes remain limited to 64 KiB. See
[Polling and heartbeat probes](04-triggers.md#poll-without-inbound-access).

## Check harnesses and the gateway

Run in PowerShell:

```powershell
codex --version
codex login
codex login status
Invoke-RestMethod 'http://127.0.0.1:4747/healthz'
Invoke-RestMethod 'http://127.0.0.1:4747/harness/preflight'
```

For Claude Code on native Windows, macOS or Linux, run `claude --version`, use `claude auth login` if
needed, and inspect the safe result from the same `/harness/preflight` endpoint. On macOS, run
both as the API user in that user's GUI login session: the Claude.ai login lives in the login
Keychain, which an API started over SSH or as a LaunchDaemon cannot reach. The adapter requires
version 2.1.358 or newer with the required capabilities and accepts only Claude.ai account
authentication on all three platforms.

Runtime verification accepts built-in plugin names only when their path and source also
identify them as built-in. A diagnostic name containing path separators or email syntax
appears as `<invalid>`; plugin paths and source strings are omitted from diagnostics.

In Bash, replace the last two lines with:

```bash
curl -sS http://127.0.0.1:4747/healthz
curl -sS http://127.0.0.1:4747/harness/preflight
```

The harness preflight checks the executable selected by the API. Codex defaults to the SDK's bundled CLI. Claude defaults to `%USERPROFILE%\.local\bin\claude.exe` on Windows; on macOS it uses the first `claude` executable in the absolute entries of the API's `PATH`, then in `~/.local/bin`, `/opt/homebrew/bin` and `/usr/local/bin`, searched again at every check and turn. A LaunchAgent's `PATH` usually leaves out `~/.local/bin`, which is why those folders follow it. Set `GG_CODEX_BINARY` or `GG_CLAUDE_BINARY` to select another executable. In API-key mode, include a bearer header for preflight.

Change a conflicting port before restarting:

```powershell
$env:GG_PORT = '4749'
pnpm.cmd --filter @graphgoblin/api start
```

```bash
GG_PORT=4749 pnpm --filter @graphgoblin/api start
```

Then open the new UI URL and set the MCP gateway origin in the terminal that launches Codex or MCP:

```text
http://127.0.0.1:4749/app/
```

```powershell
$env:GG_API_URL = 'http://127.0.0.1:4749'
```

## Read harness readiness

`GET /harness/preflight` reports the seven server states below; `checking` is client-only while
no result exists yet. Settings shows the label on each returned harness badge, then the problem
with its next step. After fixing the cause, choose
**Retry preflight** in that card (or **Retry Claude preflight** / **Retry Codex preflight** in the
node editor). See [readiness lookup behavior](../09-frontend-and-pwa.md#claude-readiness-and-saved-selections)
for first load, background rechecks, offline pauses, completed lookup failures and transport wording.

| State              | Label             | What to do                                                                                                                                                                                                                                                                    |
| ------------------ | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checking`         | Checking…         | The first check has not answered yet. Wait for it.                                                                                                                                                                                                                            |
| `unknown`          | Unknown           | The check timed out, returned empty/unrecognised login output even with exit 0, or found no cause for a failed start. Sign-out is not established. Check that the CLI starts and responds, then retry preflight.                                                              |
| `ready`            | Ready             | CLI version, required flags and local login passed. Account access to a model is not verified.                                                                                                                                                                                |
| `cli-missing`      | CLI not found     | Install the CLI or set `GG_CLAUDE_BINARY` / `GG_CODEX_BINARY`, then retry preflight.                                                                                                                                                                                          |
| `cli-incompatible` | CLI update needed | Update that CLI; the problem names the version or missing option. Then retry preflight.                                                                                                                                                                                       |
| `auth`             | Sign-in needed    | The CLI reported sign-out, a wrong Claude account method or an authentication failure (including HTTP/API 401/403). Run `claude auth login` / `codex login` as the API's operating-system user (for Claude on macOS, in that user's GUI login session), then retry preflight. |
| `quota`            | Usage limit       | The CLI reported HTTP/API 429 or an account allowance limit, even if it also mentions network settings. Wait for the allowance to reset, then retry preflight; keep the selected model.                                                                                       |
| `transport`        | Connection failed | Check the connection and provider service status, then retry preflight; keep the model.                                                                                                                                                                                       |

Model unavailable is reserved for a disabled model or an identity removed from GraphGoblin's
supported catalog. Enable a deliberately disabled entry or choose a supported entry. A failed
catalog lookup says unknown and preserves the saved choice. Catalog listings and requested effort
choices do not establish provider entitlement. Draft create, import, template draft and save do
not probe readiness; validate, publish, preflight and run start do, sharing one probe per harness
within the operation and checking distinct harnesses concurrently (D-017). Publication is blocked
with the specific readiness reason when prerequisites are not ready.

`authenticated` omitted from a preflight response means login was not established, rather than
signed out. A confirmed signed-out Claude status is `auth`, including JSON on stdout with exit 1.
An empty response or `{}` on exit 0 instead shows "Unknown" with
"Claude readiness could not be confirmed. Check that the Claude CLI starts and responds, then retry preflight."
(or Codex).
The unknown result omits `authenticated`; it does not ask you to log in based only on missing output.
The [no-turn evidence precedence](../06-harness-integration.md#no-turn-readiness-179)
keeps explicit status evidence ahead of incidental network wording and explains Claude's
stderr/stdout conflict rule. No model turn is used to resolve an uncertain login.
An MCP server that needs its own sign-in can make the CLI log a line such as
`… ERROR rmcp::transport::worker: … AuthRequired …`, sometimes followed by indented or
`Caused by:` lines such as `1: HTTP status client error (401 Unauthorized)`. Those lines are not
evidence: they never show "Sign-in needed" in preflight or fail a run as
`HARNESS_NOT_AUTHENTICATED`. Sign that server in
only if a loop needs its tools; the harness login is unaffected.

No readiness check starts a model turn. Native no-turn process evidence and disposable QA steps
are recorded in the [WP-F1 report](../qa/2026-10-19-wp-f1-readiness/README.md).

## Codex plugin tools are missing

**Ready** confirms CLI prerequisites and sign-in. The Codex Settings card also says **Loaded
plugin tools are not verified by this check.** The system `--preflight` command and
`GET /system/preflight` show that limit as a `Codex plugins` warning after the Codex check passes.
The warning is informational even for healthy or intentionally disabled plugins: it does not
change readiness, start a plugin probe, or prevent execution. **Retry preflight** repeats the
prerequisite check; it does not test every plugin tool.

Use the same Codex executable GraphGoblin runs (`GG_CODEX_BINARY`, or the SDK's bundled CLI) in
the worker's working directory to inspect its effective configuration:

```text
codex plugin list --json
codex mcp list --json
```

These are inventory commands, not proof that every enabled plugin loaded. For example, CLI 0.160.0
can silently ignore an unknown enabled plugin ID or omit a plugin's tools when its MCP file is
missing, while the turn still succeeds. Compare the inventory with the tools you expect that
plugin to provide, review its intended enabled state and installation in Codex, then verify an
expected tool in the worker before relying on it. An individual plugin disable, an inference
node's `features.plugins=false` override or `isolated` tool access (which switches every plugin
off) can intentionally remove those tools, and GraphGoblin's own plugin is always switched off in
loop turns. GraphGoblin does not install, repair, enable or replace plugins as part of this check.

## Recover a disconnected stream

Reconnect with the last event ID, using your actual run ID and cursor. In Bash:

```bash
RUN_ID='<run-id>'
LAST_SEQ=12
curl -N -H 'Accept: text/event-stream' -H "Last-Event-ID: $LAST_SEQ" \
  "http://127.0.0.1:4747/runs/$RUN_ID/events"
```

In PowerShell:

```powershell
$runId = '<run-id>'
curl.exe -N -H 'Accept: text/event-stream' -H 'Last-Event-ID: 12' "http://127.0.0.1:4747/runs/$runId/events"
```

Add the bearer header when required. A stream ending after a terminal event is normal. Return-delivery events arrive after completion and need a subsequent JSON event-page request, as explained in [Run and observe](03-run-and-observe.md#read-returns-and-child-runs).

## Refresh a stale UI

Confirm the API serves the web build you expect, then reload and accept the update toast. If it remains stale, open the browser's developer tools, inspect the service worker, unregister it, and reload. Preserve or sync local drafts before clearing site storage: drafts live in IndexedDB. The service worker caches the app shell, not API responses.

The served shell and worker are:

```text
<GG_WEB_DIST>/index.html
http://127.0.0.1:4747/app/sw.js
```

## Collect logs

The API writes structured Pino logs, one JSON object per line, to standard output; there is no automatic log file. Set `GG_LOG_LEVEL` before startup to select `fatal`, `error`, `warn`, `info`, `debug`, `trace`, or `silent`. To capture output while viewing it, run from the repository root with the same installation environment. In PowerShell:

```powershell
node apps/api/dist/main.js | Tee-Object -FilePath graphgoblin-api.log
```

In Bash, which also captures startup errors written to standard error:

```bash
node apps/api/dist/main.js 2>&1 | tee graphgoblin-api.log
```

Run events are stored in SQLite and available in the inspector, through `read_run_events`, and through the event endpoint. The current thread and harness sessions can also be fetched:

```http
GET /runs/{id}/events?after=0
GET /runs/{id}/thread
GET /runs/{id}/sessions
```

Transcript artifacts live under the data directory and can be fetched using an artifact ID from the thread:

```text
<data-directory>/artifacts/transcript/<content-hash>
```

```http
GET /runs/{id}/artifacts/{artifactId}
```

MCP writes diagnostics to stderr; inspect your MCP client's captured server logs. Include the failure details and relevant event sequences when reporting a defect. Check output for sensitive values before sharing it.

## Unreadable run history

Startup can log `HISTORY_UNREADABLE` with a run ID and a reason such as a malformed
JSON field or the sequence and type of an invalid event. Healthy current-format runs
continue recovery. Startup checks active runs and terminal runs awaiting finalization,
so its log names damaged recovery candidates only. `GET /runs/diagnostics` also checks
finalized terminal history. The ordinary `GET /runs` list and the web Runs page silently omit unreadable run rows; if an expected run is missing, check diagnostics.

`GET /runs/:id` and MCP `get_run` decode only the run row, so a snapshot can look normal
while its events or thread are damaged. An unreadable run row or stored thread yields
`500 STORED_RUN_INVALID`; an unreadable event page yields `500 STORED_EVENT_INVALID`
(MCP reports the same codes as tool errors). If events or thread reads fail this way,
query `GET /runs/diagnostics` with a key holding `runs:read` to identify the damaged
history, then repair or delete it explicitly as described below. Diagnostics covers
all runs belonging to that key's owner. Follow `nextCursor` until null; each request
checks at most 20 runs and 2,000 events. The diagnostic does not change a stored status;
a damaged run's snapshot may still say queued, running, or waiting. No execution is
recovered for that damaged run.

**Manual disposition:** Stop the API before editing SQLite. Repair the specifically named
row by hand to match the current contract, then restart and check `GET /runs/diagnostics`
again. Deletion of unrelated loops works while the damaged run is isolated. Alternatively,
explicitly delete the containing loop using the existing
`DELETE /loops/:id` path once all its runs are terminal. That deletion removes the loop
and all its history, not just the damaged run; there is currently no individual-run
deletion endpoint. If a damaged row still represents active work, manually repair it to
a valid terminal run record before choosing loop deletion. Recovery never repairs,
archives, reconstructs, deletes, or resets damaged data automatically.

An unsupported whole-store format or a database/schema/I/O failure is a separate startup
error. Do not reset the whole store to dispose of one damaged run.

Return to the [User guide](README.md), or read [API, streaming, and MCP](../07-api-and-streaming.md) and [Frontend and PWA](../09-frontend-and-pwa.md) for design context.

## Structured completion timeout

`STRUCTURED_COMPLETION_TIMEOUT` means an LLM decision evaluation or output-transform
repair through the structured port exceeded
the loop's **Structured completion milliseconds** limit. The failure names that limit
and stores it in `details.timeoutMs`; the inspector shows the pinned value. The provider
is aborted, the run slot is released and a late result cannot update the thread. Inspect
the external cause and use Resume for a deliberate attempt when appropriate, or change
the loop limit and start a new run. Choose Unlimited to remove this completion cutoff;
run deadlines and node timeouts still apply. Explicit Cancel ends as `cancelled`, with
no timeout failure. This limit measures elapsed time, not tokens or provider allowance.

## Gateway is draining (#224)

A first Ctrl+C (SIGINT) or SIGTERM stops independent starts. Active work can still finish,
including children created during drain and timer/input/signal continuations that wake while
other work still holds the drain. A future timer, input/signal wait, parent waiting on a parked
child or paused run does not hold shutdown: its durable state recovers unchanged at restart.
Past wall-clock waits become eligible after restart; paused runs stay paused. The API and inspector
remain available. After five minutes by default, the log says to keep waiting or explicitly
force. Read `GET /system/shutdown` for phase and active run IDs; configure the notification
with `GG_SHUTDOWN_GRACE_MS`. With an API key, use `system:read` / `system:write` scopes.

Send `POST /system/shutdown` with JSON `{ "action": "wait" }` to acknowledge waiting,
or `{ "action": "force" }` to interrupt. A second Ctrl+C or SIGTERM at least one second after the first also explicitly forces.
Signals inside the second after each accepted signal are coalesced because pnpm may forward a duplicate of one
keypress.
Wait has no hidden kill timer. Cancelling a particular run remains a separate command.
Every browser page now shows the drain notice (#319), active runs linked to their
inspectors, and **Keep waiting** / **Force stop**. Force requires confirmation naming
the work and warning that external effects may be uncertain. Closing, reloading or
navigating a tab only changes observation; none sends a shutdown action. Starting a
drain remains a terminal/API operation.

If another tab acts first, a 409 shows the current gateway state. A changed phase
or restarted gateway closes any open force confirmation and requires a fresh choice. A lost action
response has an unknown outcome and is never automatically retried. After HTTP
closes, **Gateway stopped or disconnected** keeps the last state without repeated
shutdown polling; **Check gateway state** explicitly checks after restart. This
message alone does not prove process exit or resource release. Read access needs
`system:read`; actions need `system:write`; optional run names use `runs:read`.

Forced runs show `RUN_INTERRUPTED_BY_STOP`, the node and attempt, and possible external
effects. They do not automatically resume. Inspect what happened before explicitly replaying.
An unconfirmed termination caused by this force leaves the listener, store and lock held in
`force-failed`. Inspect logs and native processes. For a Codex turn this is
`HARNESS_TERMINATION_UNCONFIRMED`: GraphGoblin asked the Codex CLI to stop, but the turn did not
end within five seconds. Usually a process the CLI started still holds its output open; the CLI
itself or that process may still be running, and GraphGoblin cannot reach a process the CLI
started. Find any remaining process by its command line (for example in Task Manager's Details
tab with the Command line column shown) and end it yourself, before or after **Force exit**. A further force request or deliberate later
signal exits with code 1 after a 100 ms response-flush allowance, retains the failure and leaves
the lock for next-start reclamation. Earlier unconfirmed failures appear in `unconfirmedRunIds`
but do not trap a later normal stop. A drain observation failure uses `drain-failed`; invalid
controls (including wait before drain and force after a drain failure) return 409 with current phase. An orderly stop releases the lock
only after executor cleanup, stream/listener closure and SQLite closure.

Docker Compose still imposes its own one-hour hard deadline. To wait indefinitely, initiate
API drain while the service is running, then stop Compose after the API exits. A Docker
SIGKILL cannot record managed force evidence.

On Windows, use the API controls when stopping from another process. Windows `taskkill`
and Node's programmatic `child.kill('SIGINT'/'SIGTERM')` bypass JavaScript signal handlers;
they cannot establish managed drain/force evidence. The real signal cases run on Linux CI.
Ctrl+C in the gateway's own terminal window does work on Windows: scripts, the Claude CLI and
the Codex CLI each run with their own hidden console, so the keypress reaches only the gateway,
which drains while their work continues. A Windows-only test drives this with a real console
Ctrl+C (`apps/api/src/shutdown-console.test.ts`).

## A provider conversation is missing

`HARNESS_SESSION_MISSING` means the provider no longer has the selected conversation,
for example after removal, expiry or changing the provider's home directory. The
failure names the harness, handle and origin. Plain Resume cannot restore it.

In the run inspector choose **Start fresh session for <node>** only when you want
to repeat that node's authored task without its prior provider conversation. Selected
loop inputs and the configured context mode, model and effort stay the same. Earlier
provider actions are not undone. Leaving the choice untouched keeps the run failed;
reload and gateway restart preserve it. The recovery note records who chose and when.

API callers read the failed event's sequence and post `{ "nodeId": "worker",
"failureSeq": 17 }` to `/runs/{id}/recover-session` with `runs:write`. A stale or
repeated choice returns 409: inspect the current failure before acting again.
Failures recorded by an older gateway without the new typed provenance require a
deliberate new run/replay; upgrading does not rewrite historical failures.

A containing subloop run retains the original non-resumable failure in history.
Recover the failed inference child via its child-run link, then use the API Resume
on the containing run. The gateway verifies the same owned child's later durable
resume and current absence of a runtime failure; before that recovery it rejects Resume.

## Recovery eligibility and Replay (#256)

Read the inspector's explanation for the current action. Resume retains the run ID and follows its next attempt. A completed `SCRIPT_EXIT_CODE` failure remains resumable: fix the program, then Resume. Non-resumable stop/deadline/unconfirmed-termination failures stay unavailable for Resume. A failed child directs recovery to its exact parent, which retries the same child.

Replay is a deliberate new run at a reached node, including inference and subloop nodes, across source run statuses. It runs scripts, provider turns, child runs and deliveries on the new path again; the picker names knowable nodes on possible paths. It never undoes source effects or re-sends source-owned delivery records; the fork performs its own deliveries. A missing session does not prohibit Replay, although a named policy may look up the same missing session again. Use Start fresh session for #265's explicit same-run recovery. A path into the current uncertain script also needs explicit consent that its effect may already have happened.

If `RECOVERY_STALE` names an existing replay ID, open that run. The admitted fork and its observed intent are one transaction; there is no separate consumed-intent-without-fork window. Otherwise refresh and review current eligibility. API/MCP commands send `observedSeq` from that read, and `retryUncertainScript: true` only after deliberate uncertain-script consent. See [ADR-0061](../decisions/ADR-0061-recovery-eligibility.md).

If a child says recovery belongs to its parent, open that exact parent even while a previously accepted Resume is pending. A new uncertain child failure needs fresh review and consent. A `RECOVERY_STALE` response means read the current recovery choices again before submitting a new intent; do not automatically retry an earlier consent.
