# Windows gateway operations

Use PowerShell in the built checkout as the signed-in user with the configured Node 22 runtime. Keep the same checkout, data directory, port and browser profile. The watcher runs without a console or browser. The launcher and watcher require local private NTFS installation directories.

## Check first

```powershell
./scripts/update-windows-launcher.ps1 -Action Inspect
./scripts/gateway.ps1 -Action Inspect
./scripts/gateway.ps1 -Action Status | ConvertTo-Json -Depth 8
```

The first command works before installing supervision. A missing task or guard is expected before enrollment. If `LauncherOpen` is true, let any startup finish before stopping a working gateway. A prior launcher with a matching, timestamped terminal refusal may still show a dialog. During an offline upgrade the installer can retain its mapped image under the private snapshot. A read-only directory handle is sufficient only if permissions are already exactly private, no file needs repair and the existing ownership checks pass. If `UpgradeRequired` is true or `LaunchMatches` is false, establish which process owns the listener and the store. A launcher enrolled with an older protocol is refused, by the launcher and by the update script; re-enroll it with the installer. A port alone proves nothing. Never delete locks, change ports to escape a conflict, or stop another listener.

## Install or update

For a first installation, follow the [desktop setup](01-install-and-first-run.md) and specify `-StartupTimeoutSeconds 120`. For an upgrade with an existing watcher, enter maintenance first. Wait for active work and unknown effects to clear. Use a verified idle drain before replacing binaries.

```powershell
./scripts/gateway.ps1 -Action Maintenance
./scripts/gateway.ps1 -Action Drain
```

Without a watcher use the running gateway's own managed shutdown control after verifying its identity and idle state. Wait for both ownership records and the port to be released. Preserve a matching application build for rollback. Build the intended checkout and use the existing installation's inputs.

```powershell
./scripts/update-windows-launcher.ps1 -Action Apply -Offline -StartupTimeoutSeconds 120
./scripts/gateway.ps1 -Action Install
./scripts/gateway.ps1 -Action Resume
./scripts/gateway.ps1 -Action Start
./scripts/update-windows-launcher.ps1 -Action Verify
./scripts/gateway.ps1 -Action Register
./scripts/gateway.ps1 -Action Inspect
./scripts/gateway.ps1 -Action Status | ConvertTo-Json -Depth 8
```

Record the returned snapshot name. Online Verify checks the app HTML, script and stylesheet bytes against the checkout in addition to matching enrollment. Finish building the web app before starting a cutover. Preserve intentional stops and disabled startup during updates. Omit Start if the operator wants a stopped gateway. Register once after first verifying a running gateway. Registering again updates an existing task to the current triggers and settings, keeps a running watcher, and starts the watcher if none is running. Reinstall the watcher after a launcher change so it reloads the new enrollment. Supply an optional trusted [integration adapter](#integration-adapter) using `-Adapter` and `-Python` with absolute paths during Install. Update both when the integration moves. Previously selected options survive installation. There is no credential in the task definition. A task that an administrator disabled separately stays disabled.

Use `./scripts/gateway.ps1 -Action Start` for a terminal or agent launch. The desktop shortcut adds the app window. Both use the same launcher. Closing the window leaves the service running. The process that owns a cold startup waits on the store and port mutexes and validates startup through the contained helper. A matching warm launch reuses the existing service.

| Control                | Effect                                                                                                                                                                                                                                                                                                                                                                                        |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stop                   | Requests an idle managed drain and suppresses automatic start until a deliberate start or the next sign-in. A stop requested in the app is recorded in `graphgoblin-stop.json` in the data directory. If that record cannot be written, the stop still proceeds and the gateway logs a warning; a watcher that saw the shutdown holds it as stopped. Disable automatic startup to be certain. |
| Disable                | Keeps automatic startup off across updates and sign-ins. A manually started gateway can still run.                                                                                                                                                                                                                                                                                            |
| Enable                 | Restores automatic startup subject to stops and maintenance.                                                                                                                                                                                                                                                                                                                                  |
| Maintenance and Resume | Fence and release startup for an upgrade. Neither grants permission to restart work.                                                                                                                                                                                                                                                                                                          |
| Probe                  | Samples the current gateway even when the watcher is stopped.                                                                                                                                                                                                                                                                                                                                 |
| Status                 | Combines the live probe, watcher heartbeat, holds, pending resolutions and the last 32 incidents.                                                                                                                                                                                                                                                                                             |
| Inspect                | Checks the registered task and interactive principal. `current` is false when the task predates the current triggers; Register updates it.                                                                                                                                                                                                                                                    |
| Retire                 | Asks the watcher to exit. While the `retire` file exists in the `service` folder, every relaunch exits at once. Delete it to resume supervision.                                                                                                                                                                                                                                              |

The task starts the watcher at sign-in and has a clock trigger that repeats every minute without end, so Windows relaunches the watcher within a minute of any exit while the user is signed in. It ignores a launch while a watcher runs, has no runtime deadline or forced termination, and its restart-on-failure setting covers only a watcher that Windows could not launch. Install accepts `-CheckSeconds`, `-Misses`, `-BackoffSeconds`, `-Limit` and `-WindowSeconds`. Defaults are 15 seconds, three misses, delays of 5, 15, 30, 60 and 120 seconds, and five attempts in 900 seconds. The launcher supplies the startup allowance. A long gap resets consecutive misses. The rolling attempt budget survives watcher restart. A watcher start also resets consecutive misses, so the first check after a start only observes. A native notice needs the configured misses, all observed by the running watcher.

## Integration adapter

An optional adapter connects watcher incidents to another system, such as an issue tracker. It is your own script, and the watcher runs it as you with no sandbox, so keep the script and its interpreter where only you can write ([ADR-0097](../decisions/ADR-0097-gateway-supervision.md)). The watcher runs it only while the gateway is running (ready, busy or degraded by a dependency) and no stop, maintenance or disable hold applies. It checks the adapter's state at the first such check after it starts, then once four check intervals or one minute have passed since the last run, whichever is shorter: once a minute at the default 15 seconds.

- **State.** `<python> -I -B <script> --status`, with no input and a 10 second limit. Print one JSON object with `ok`, `actionable`, `state` and `code`, where `code` is 1 to 56 lowercase letters or hyphens. `actionable: true` with `state: "Blocked"` reports a problem. `actionable: false` with `ok: true` reports `Healthy`, `Waiting` or `Degraded`. Anything else, a timeout or more than 2,048 characters reads as Degraded. The exit code is ignored.
- **Delivery.** `<python> -I -B <script>` with one JSON line on standard input: `id`, `code`, `startedAt`, `updatedAt`, `attempts`, `state` (`Blocked` or `Healthy`) and `actionable`, with a 55 second limit. Exit with code 0 and print a JSON object with `ok: true` to confirm it. An unconfirmed delivery is retried with the same `id` and `updatedAt` after 1, 2, 4 and 8 minutes, then every 15 minutes, so treat a repeat as the same event.

A reported problem opens or changes the incident only after it is reported for the configured misses in a row, all seen by the running watcher. A resolution is delivered at once. If delivering an opened or changed incident fails and notices are on, the watcher also shows one native notice with fixed guidance.

## Diagnose and recover

Open **System Health** in the main navigation. The page reports the last successful read, current observations, recent incidents and guidance. It polls every 15 seconds. An older observation or failed request cannot stand in for live readiness.

The local API exposes `GET /system/health` with gateway phase, worker, store, work counts, integration observations and conditional drain readiness. A read does not grant shutdown authority. Inspect System Health with the CLI while the gateway is unavailable. Healthy, Recovering, Waiting, Degraded, Blocked and Stopped are internal observations. A dependency error can coexist with a working app. A deliberate hold is separate from live readiness. A pending integration or a routine wait does not need an owner alert.

For ownership errors, compare the registered path and owner, verify the port and wait for legitimate startup or shutdown. For a hung or unverified process, preserve the store and inspect local diagnostics before a managed stop. A known missing gateway with a complete build may start within budget. If the server returns a definite 404 or 410 for the app or a required entry while a complete build exists, the observer verifies the idle worker, store ownership, current enrollment, build and absence of newer controls before asking for a conditional drain. It reserves room for both operations and limits repair to once per affected build in that outage. Silent listeners, incomplete assets, ambiguous responses, active work and unconfirmed effects cannot authorize that repair. Uncertain external execution stays fenced even after a successful restart. Keep local logs private. The watcher appends to `service\watcher.log` in the launcher folder and rotates it to `watcher.log.1` at 256 KB. Each line has the time, the watcher's process ID and an event: start, retirement, a failed or recovered check, a failed or recovered `health.json` write, a deferred, started or refused action, a launcher exit code, a notice or a state change. Failures carry only the exception type and HRESULT, for example `0x80070070` for a full disk or `0x80070020` for a file in use. If `health.json` cannot be read or holds an invalid record, the watcher keeps it as `health.json.invalid`, logs `health-replaced` and starts a fresh record; the launch budget, open incident and pending resolutions in the old record are not carried over. A redirected `health.json` is still refused. A failed check or write never ends supervision. The next check retries it, and a start or drain waits until its reservation has been written. The watcher records closed reasons and counters, never copies raw exceptions into alerts, and keeps retrying unconfirmed primary incident updates independently of native fallback. Operating system policy can suppress native notices.

If a staged publication fails, inspect its verified restoration result. After a completed upgrade enter maintenance, drain and restore the matching application build before using `./scripts/update-windows-launcher.ps1 -Action Rollback -Offline -Snapshot <id>`. Rollback restores only a v2 pair. Use `./scripts/gateway.ps1 -Action Rollback` for the previous watcher pair, verify, resume, then start only when appropriate. Never copy an old database over the current store.

## Isolated verification

Run `scripts/test-gateway-policy.ps1`, `scripts/test-windows-launcher-upgrade.ps1` and `scripts/test-gateway-reliability.ps1`. The last test uses a private temporary directory, port and real processes. It exercises crashes only on verified disposable processes. Use `-Defaults` on the last test to measure recovery at normal intervals, or `-LateBuild` to prove it waits for a viable build and recovers through one managed drain. `-LateBuild` links `checkout\apps\api` in its temporary fixture to the checkout's own `apps\api` with a directory junction and removes the junction when it finishes. If that run is killed, remove the junction on its own, for example with `cmd /c rmdir <fixture>\checkout\apps\api`, before deleting the fixture folder: a recursive delete that follows the junction would delete the checkout's `apps\api`. None of these commands registers the user task or sends a real alert. A next-sign-in check requires an actual later sign-in.

None of these runs the watcher under Task Scheduler. The first time a registered watcher restarts the gateway, check that the gateway keeps running after `Retire`, and that once the `retire` file is deleted Task Scheduler starts the watcher again within a minute while that gateway runs. Until then, automatic restart is unverified for a gateway the watcher started (ADR-0097).
