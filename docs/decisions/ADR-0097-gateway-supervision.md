# ADR-0097 — Per-user gateway supervision and restart safety

Accepted for the Windows pilot on 2026-12-12. Extends [ADR-0090](ADR-0090-windows-launcher-warm-discovery.md) and [ADR-0093](ADR-0093-atomic-store-owner-publication.md).

## Context

An installed launcher outlived its enrollment protocol. The gateway could serve the app, yet an older desktop entry refused the new listener and could not enroll on cold start. Coupling restart to an in-process timer would also leave no observer after a crash. A crash during an external operation can leave an unknown outcome.

## Decision

Keep one independently scheduled, user-level observer. A per-user scheduled task starts the watcher at sign-in and relaunches it within a minute of any exit, including a crash or a non-zero exit code: it has a logon trigger and a clock trigger that repeats every minute indefinitely, and it ignores a launch while a watcher is running. Restart on failure covers only a watcher that Windows could not launch, and a logon trigger's own repetition starts only after a sign-in it observed, so neither alone keeps the watcher alive. Registering again converges an existing task to this policy without replacing a running watcher. Its only launch path is the versioned desktop launcher in headless mode. That preserves the startup locks, physical store checks and identity rules used by terminal and desktop clients. Installation is explicit. No background change of ports, lock removal, forced shutdown, user-session changes or speculative enrollment.

```mermaid
flowchart TD
    Task[Sign-in and one-minute task clock] --> Guard[Independent observer]
    Guard --> Check{Session controls and observation}
    Check -->|Stop, maintenance, disable or wake| Wait[Wait and reassess]
    Check -->|Verified absence within budget| Launcher[Enrolled launcher]
    Clients[Desktop, CLI and agents] --> Launcher
    Launcher -->|Reuse or serialize cold startup| Gateway[Gateway and durable run manager]
    Gateway --> Health[System Health]
    Health --> Guard
    Check -->|Confirmed idle and safe| Drain[Conditional managed drain]
    Drain --> Wait
    Check -->|Ambiguous owner or exhausted retries| Incident[Local incident and guidance]
    Guard --> Adapter[Optional integration adapter]
    Adapter -->|Durable readback| External[Managed incident]
    Adapter -->|Primary unavailable| Incident
```

The gateway publishes closed, aggregate health. A recommended restart requires a fresh ownership and identity proof and a conditional drain. The gateway checks the work epoch immediately before it admits a maintenance shutdown. Durable stop intent belongs to the user session. A launcher start supersedes only older stops. Recording the intent never blocks the stop: if the gateway cannot write its record, the requested shutdown proceeds and the gateway logs a warning. A watcher that observes a shutdown it did not request records its own stop and holds the gateway stopped. A gateway that exits between two checks without a record looks like a crash and is restarted. A separate switch disables automatic startup indefinitely. Closing a client leaves the server available.

The engine owns definition integrity, session provenance and explicit consent for retrying unknown execution. Quarantined waits stay intact. Adapters own the domain-specific reconciliation of leases, remote effects and human decisions. A dependency outage cannot authorize a restart or an external retry. A record written before a watcher started never acts on its own: the new watcher reconfirms an outage over the configured misses before a native notice, and the adapter must report Blocked for that many consecutive checks before an incident is opened, changed or retried. A bounded display history and a separate pending-resolution queue keep unconfirmed notifications recoverable.

No single failed check ends the watcher. A failed check or status write is recorded in a small rotating local log, with closed event names, exception types and HRESULTs only, and retried at the next check. A start or drain proceeds only after its attempt reservation is written, so a crash cannot exceed the launch budget. The status record is not authority: an unreadable or invalid record is set aside and replaced rather than preventing the watcher from starting, at the cost of its launch budget and pending incident receipts.

The integration adapter is the owner's code, not GraphGoblin's. Install writes the absolute paths of a Python interpreter and a script into `service\settings.json`, inside the launcher folder whose private access it checks. The watcher runs that script as the signed-in user, in Python's isolated mode and with no other sandbox, both to read the integration's state and to deliver each incident opening, change and resolution. Whoever can change the settings file, the interpreter or the script can therefore run code as that user. The watcher checks only the launcher folder, so the owner keeps the interpreter and script where only that user can write. The adapter's reply is bounded and closed: at most 2,048 characters of JSON, a fixed set of states and a lowercase reason code. Each call has a deadline, at which the watcher ends the adapter process it started; that is the only process the watcher ends, and it does not end processes the adapter starts. While an adapter it could not end still runs, it starts no other call. It is authority only for the external incident. It never starts, drains or stops the gateway, and none of its text reaches a notice or System Health, which show fixed guidance.

With supervision installed, a `service` folder beside the launcher, the launcher treats a draining gateway as closing: it waits for that gateway to exit within its release bounds and then starts a fresh one. Without the folder, ADR-0090 still applies and a matching draining gateway is reopened for observation. A drain on a supervised installation is usually the watcher repairing a stale web build, whose draining gateway already answers 404 for the app, so reopening it would refuse the click. A click during any other drain, including one started in the app, waits the same way and is refused as still releasing if that drain outlasts the bounds. The launcher and the update script refuse enrollment version 1 with re-enrollment guidance and convert nothing.

## Consequences

An interactive user must sign in. Closing a browser or terminal need not keep a console process alive. Unknown ownership and exhausted retries can leave the service unavailable until the underlying issue clears. App credentials stay behind gateway boundaries. OS notification delivery depends on desktop settings. Other platforms can implement the same observation and control protocol with their own user service integration.

A gateway that the watcher starts descends from the scheduled task's process, and the launcher does not ask Windows to move it out of any job object that process belongs to. The rehearsals run the watcher outside Task Scheduler, so two things are not yet verified: that such a gateway keeps running when the watcher exits, and that Windows still relaunches the watcher within a minute while that gateway runs. Check both on the first registered installation, with a gateway the watcher started, before relying on automatic restart.

See [Windows gateway operations](../guide/windows-gateway.md) for cutover, verification and rollback.
