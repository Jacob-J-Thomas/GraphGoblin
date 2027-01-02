# ADR-0101 - Native Linux Claude Code harness

Date 2027-01-01. Owner direction for [#919](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/919).
This extends [ADR-0099](ADR-0099-native-macos-claude-code.md) to Linux. The existing
[tool policy](ADR-0096-proposed-harness-capability-policy.md) applies unchanged.

## Context

A headless Linux gateway can launch and supervise native processes. Its platform check refused
Claude steps before testing whether a suitable executable and a subscription login were present.
Depending on another computer for those steps would split execution and credentials across hosts.

## Decision

Admit Linux through the same native harness as Windows and macOS. Share POSIX discovery and the
limited child environment. Search the Linux native install and system locations after absolute
`PATH` entries. Keep the CLI login and configuration in the gateway account's absolute home.
Check Linux [managed policy files](https://code.claude.com/docs/en/managed-settings) for
GraphGoblin plugin activation before any inherited turn. An enabled plugin in any managed source
refuses the turn even if a later file could override it. A Linux process has a
[per-string argument bound](https://man7.org/linux/man-pages/man2/execve.2.html). Use the
same conservative 32-page bound as the Codex adapter on hosts with 4 KiB pages.

[Harness integration](../06-harness-integration.md#native-linux-919) specifies the search order,
credentials, readiness checks and refusal behavior. Keep the existing Linux process-group
cancellation semantics. A successful signal does not prove that every descendant exited.

## Consequences

The gateway operator provisions and protects the executable, account, login and workload
isolation. Read-only limits built-in tools. The account's filesystem reads and network remain
unconfined. Isolation from inherited tools requires the existing `isolated` tool setting.
The container image continues to omit the CLI and credentials. Controlled subprocess evidence
and the operator's authenticated end-to-end test establish different facts.
