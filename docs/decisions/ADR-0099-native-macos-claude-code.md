# ADR-0099 - Native macOS Claude Code harness

Date: 2026-12-31. Status: Accepted under the owner-approved plan on
[#813](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/813). It supersedes the
native-Windows-only platform restriction of [ADR-0023](ADR-0023-installed-claude-code.md); the
rest of ADR-0023, as amended by [ADR-0029](ADR-0029-no-billing-in-the-product.md), stands. On
macOS it refines the POSIX process-group cleanup of [ADR-0049](ADR-0049-deliberate-shutdown.md). Native
macOS qualification, independent review, CI and merge are separate evidence; this ADR claims
none of them complete.

Update 2026-12-31: the launch arguments and option refusals under
[Platform admission and launch policy](#platform-admission-and-launch-policy) now describe Claude's
`isolated` launch without declared servers. [ADR-0096](ADR-0096-proposed-harness-capability-policy.md)'s
tool access (#715) adds the default `inherit` launch, gateway-declared MCP servers, web tools and
step instructions, identically on both platforms; `webSearch: true` is no longer refused and
capability slugs no longer exist ([ADR-0023](ADR-0023-installed-claude-code.md)'s note lists the
launch changes). Readiness also requires `--mcp-config`, `--settings`,
`--append-system-prompt` and `--include-hook-events`, and the minimum version below is now 2.1.358,
the release on which tool access was qualified. A turn that can load MCP servers adds `MCP_CONNECTION_NONBLOCKING=0`,
and `MCP_TIMEOUT` when a declared server sets a startup timeout, to the child environment below.
The GraphGoblin plugin exclusion reads managed settings from
`/Library/Application Support/ClaudeCode/managed-settings.json` on macOS and
`C:\Program Files\ClaudeCode\managed-settings.json` on Windows. Native qualification of tool
access ran on macOS only.

## Context

ADR-0023 admitted the owner-installed Claude Code CLI on native Windows only, and the adapter
refused every other platform. Owners also run the gateway on a Mac, from a terminal, the
[Finder and Dock launcher](ADR-0082-macos-finder-dock-launcher.md) or a LaunchAgent, where the
same CLI installs natively with the same options. Three things differ from Windows:

- There is no single install location. The native installer writes `~/.local/bin/claude`;
  Homebrew uses `/opt/homebrew/bin` on Apple silicon and `/usr/local/bin` on Intel. A gateway
  started by a LaunchAgent, or by the Finder and Dock launcher, has a short `PATH` that usually
  omits `~/.local/bin`.
- Claude Code keeps the Claude.ai login in the user's macOS login Keychain, not in a file or an
  environment variable. Only processes in that user's GUI login session can reach it.
- The shared `killTree` reported a POSIX process group, on macOS as on Linux, as released as
  soon as `SIGKILL` was delivered. A delivered signal is not an exit, so on macOS `true` meant
  less than it does on Windows, where it means the tree is gone.

## Decision

### Platform admission and launch policy

Admit `darwin` beside `win32`. Every other platform, including Linux and the container image,
keeps failing closed with "Claude policy is verified only on native Windows and macOS". The
policy and launch arguments are identical on both platforms. Read-only launches with
`--safe-mode --setting-sources "" --strict-mcp-config --restricted --tools Read,Glob,Grep
--permission-mode dontAsk --permission-prompts none`; danger-full-access drops `--restricted` and
adds `Edit`, `Write` and `Bash` to `--tools` and `--allowedTools`. The same option refusals apply
(`workspace-write`, `on-request`, `networkAccess: false`, `webSearch: true`, nonempty custom
capabilities and raw overrides). The boundary is the CLI's built-in tool restriction, not an OS
sandbox: file reads and network access remain unconfined on macOS exactly as on Windows, and the
documentation discloses this identically.

Readiness and admission are also identical: version 2.1.326 or newer, the required options, the
zero-query launch-policy probe, and `claude auth status --json` admitting only
`authMethod: "claude.ai"` under the same classification on both platforms. The exact catalog ids
(`claude-opus-5-5`, `claude-fable-5-1`, `claude-fable-5-2`, `claude-sonnet-5-5`,
`claude-haiku-5-5`) are admitted and CLI aliases are refused.

### Executable discovery

`GG_CLAUDE_BINARY`, when set, is used as given on either platform. Windows keeps its fixed
`%USERPROFILE%\.local\bin\claude.exe` default. On macOS the adapter searches on every preflight
check and every turn, so an install or upgrade after the gateway started needs no restart:

1. `claude` in each absolute `PATH` entry, in order; relative entries are skipped, so the
   working directory never supplies the CLI;
2. `~/.local/bin/claude` (native installer);
3. `/opt/homebrew/bin/claude`;
4. `/usr/local/bin/claude`.

`~` is the API's `HOME`; when `HOME` is unset, `os.homedir()` supplies the account's home. A set
but empty `HOME` stays empty, because `os.homedir()` returns it as given (review round 2 and QA
found this natively). A home that is not absolute, including an empty one, is never searched, because it would resolve against
the working directory: `/opt/homebrew/bin/claude` stands in for the native-installer candidate
and for the missing-CLI report, so every candidate is absolute.

Only relative `PATH` entries and a non-absolute home are excluded. An absolute `PATH` entry is the
operator's own configuration and is trusted even when it points into a checkout. The earlier
plan's workspace exclusion (phase-3 A4) is not carried over, because the gateway cannot reliably
tell a workspace from an install directory.

The first candidate that is a regular executable file, after following links, wins and is
resolved to its real path. Every check of one readiness inspection, and the turn that follows
it, launches that same file. When nothing is found, `~/.local/bin/claude` is reported so the
ordinary start refusal reports `cli-missing`, worded for macOS: "Claude CLI was not found on
PATH, in the documented install locations or at GG_CLAUDE_BINARY." (the turn's
`HARNESS_NOT_INSTALLED` message names the same places). Windows keeps "…at the configured path".
Discovery only chooses a file to run; its identity is the same version and required-option check
as on Windows.

### Child environment

On macOS the CLI receives exactly `PATH`, `HOME`, `TMPDIR`, `USER`, `LOGNAME` and `LANG`, matched
case-sensitively, plus `DISABLE_AUTOUPDATER=1` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`.
No provider credential, such as `ANTHROPIC_API_KEY`, is inherited. Native qualification showed
that Claude Code finds its Keychain login by account name and reports "not signed in" when
neither `USER` nor `LOGNAME` is set, which is the Finder and Dock launcher's environment. Missing
names are therefore filled from each other, then from the gateway process's own account
(`os.userInfo()`), never from another user. Windows keeps its case-insensitive allowlist of
runtime and profile variables.

### GUI login session

The gateway must run as the owner in the owner's GUI login session: from a terminal in that
session, the Finder and Dock launcher, or a LaunchAgent loaded in that session. An SSH session or
a LaunchDaemon cannot reach the Keychain login, so Claude does not become ready there.
GraphGoblin does not read, copy or unlock the Keychain and stores no Claude credential.

### Process-group exit confirmation

On macOS only, after `SIGKILL` to the child's process group, `killTree` reports release only
once `kill(-pgid, 0)` answers `ESRCH`, polling every 25 ms for at most 4 seconds, below the
5-second kill deadline of the Claude and script runners. Any other answer, including `EPERM`,
keeps waiting; at the bound it reports `false`, and callers report
`HARNESS_TERMINATION_UNCONFIRMED` or `SCRIPT_TERMINATION_UNCONFIRMED`. If the group `SIGKILL`
itself fails with `ESRCH`, the group is already empty (for example, the root exited and was reaped
before its output closed), which is exactly the release condition, so it reports `true`; another
failure still falls back to the root and reports `false`. The function is shared, so this also
changes every process the script runner starts on macOS: script nodes, script heartbeat probes and
local voice helpers. A descendant that left the group with `setsid` is outside the group and
outside this guarantee.

Linux, including the container image, keeps the previous behaviour: release is reported once the
group `SIGKILL` is delivered. In the container, started with the documented `docker run` without
`--init`, Node runs as PID 1 and never reaps orphaned grandchildren, so their zombies would keep the
group populated. Linux is not a qualified Claude platform. Windows `taskkill` behaviour is
unchanged.

## Alternatives

- **An OS sandbox through `sandbox-exec`:** rejected for now. Apple has deprecated the tool and
  its profile language is undocumented, and Windows has no equivalent boundary, so the platforms
  would differ and macOS would need its own qualification. Both platforms keep the same disclosed
  tool restriction; an OS boundary needs a separate decision.
- **Always requiring `GG_CLAUDE_BINARY` on macOS:** rejected. A LaunchAgent `PATH` omits
  `~/.local/bin`, so the native installer's default location would always need configuration.
  The documented locations make the default installs work; the override remains.
- **One fixed default path, as on Windows:** rejected, because Homebrew installs, on either
  architecture, would then always need configuration.
- **Discovering once at gateway start:** rejected, because an install or upgrade would then need
  a gateway restart before preflight saw it.
- **Darwin-specific error mappings from the earlier plan:** rejected to keep readiness and turn
  classification identical on both platforms. A login the gateway's session cannot reach is
  classified by the same rules as on Windows.
- **Keeping signal delivery as release on macOS:** rejected, because a delivered `SIGKILL` does
  not prove the group has exited, and callers treat `true` as proof.
- **Applying the wait on every POSIX host:** rejected after review found the container case. Node
  runs as PID 1 there without an init and never reaps orphaned grandchildren; their zombies keep
  the group populated, so every cancelled script with a child would become a non-resumable
  `SCRIPT_TERMINATION_UNCONFIRMED`.
- **Excluding workspace directories from discovery (earlier plan, phase-3 A4):** not carried
  over, because the gateway cannot reliably tell a workspace from an install directory. Absolute
  `PATH` entries are the operator's configuration and are trusted.

## Consequences

Claude Code works on macOS gateways that run in the owner's GUI login session, with the same
policies, models and checks as Windows. Linux, the container image, SSH sessions and
LaunchDaemons still cannot use it. Read-only remains a built-in-tool restriction on both
platforms, not filesystem-read or OS confinement.

Because discovery repeats at every check and turn, the executable can change between turns when
installs or `PATH` change; each turn still launches the file its own readiness checks verified.
Setting `GG_CLAUDE_BINARY` pins one executable.

On macOS, ending a script, heartbeat probe, voice helper or Claude CLI can take up to 4 seconds
longer and now reports unconfirmed termination when the group outlives that bound, where it
previously reported release. Linux, the container image and Windows behave as before.

No schema, stored-data, API, configuration-variable or dependency change is required, and
`GG_CLAUDE_BINARY` keeps its meaning. Unit tests cover discovery, the macOS adapter, policy
identity, the environment allowlist and process-group confirmation. Native macOS qualification
evidence is recorded under [`docs/qa/2026-12-31-813-macos-claude/`](../qa/2026-12-31-813-macos-claude/).
