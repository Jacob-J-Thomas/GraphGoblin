# ADR-0097 — Per-user gateway supervision and restart safety

Accepted for the Windows pilot on 2026-12-12. Extends [ADR-0090](ADR-0090-windows-launcher-warm-discovery.md) and [ADR-0093](ADR-0093-atomic-store-owner-publication.md).

## Context

An installed launcher outlived its enrollment protocol. The gateway could serve the app, yet an older desktop entry refused the new listener and could not enroll on cold start. Coupling restart to an in-process timer would also leave no observer after a crash. A crash during an external operation can leave an unknown outcome.

## Decision

Keep one independently scheduled, user-level observer. Windows provides the interactive logon trigger, repeated activation and watcher recovery. Its only launch path is the versioned desktop launcher in headless mode. That preserves the startup locks, physical store checks and identity rules used by terminal and desktop clients. Installation is explicit. No background change of ports, lock removal, forced shutdown, user-session changes or speculative enrollment.

```mermaid
flowchart TD
    Task[User logon and task recovery] --> Guard[Independent observer]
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

The gateway publishes closed, aggregate health. A recommended restart requires a fresh ownership and identity proof and a conditional drain. The gateway checks the work epoch immediately before it admits a maintenance shutdown. Durable stop intent belongs to the user session. A launcher start supersedes only older stops. A separate switch disables automatic startup indefinitely. Closing a client leaves the server available.

The engine owns definition integrity, session provenance and explicit consent for retrying unknown execution. Quarantined waits stay intact. Adapters own the domain-specific reconciliation of leases, remote effects and human decisions. A dependency outage cannot authorize a restart or an external retry. A bounded display history and a separate pending-resolution queue keep unconfirmed notifications recoverable.

## Consequences

An interactive user must sign in. Closing a browser or terminal need not keep a console process alive. Unknown ownership and exhausted retries can leave the service unavailable until the underlying issue clears. App credentials stay behind gateway boundaries. OS notification delivery depends on desktop settings. Other platforms can implement the same observation and control protocol with their own user service integration.

See [Windows gateway operations](../guide/windows-gateway.md) for cutover, verification and rollback.
