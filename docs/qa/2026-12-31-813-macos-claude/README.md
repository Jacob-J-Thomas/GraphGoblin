# Native macOS Claude Code qualification (#813)

This packet records native qualification of the Claude Code harness on macOS for
[#813](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/813) and unit
[#822](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/822), delivered in
[PR #905](https://github.com/Jacob-J-Thomas/GraphGoblin/pull/905). Hosted CI, merge and gateway
deployment are recorded on the PR and issue, not here.

## Host and method

The owner-approved venue: the owner's Mac mini (Apple silicon, Darwin 25.6.0), the owner's own
account in its GUI login session, Node 22.22.2, and Claude Code 2.1.358 installed by the native
installer (`~/.local/bin/claude`, a link into `~/.local/share/claude/versions/`) with a Claude.ai
login. No Homebrew copy is installed. The [probe](evidence/native-qualification.mjs) imports the
built candidate adapter (`packages/infrastructure/dist`) by absolute path, records the candidate
commit and whether `packages/` was dirty, and runs under `env -i` with a LaunchAgent-style
environment (`PATH=/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`, `HOME`, `TMPDIR`, `USER`,
`LOGNAME`, `LANG`). Home paths are recorded as `~`. Only codes, booleans and short public-safe
observations are kept.

## Final result at the candidate

[Final run](evidence/native-qualification-final.json): candidate
`09927ac94d824eeb7d9a8a6838ac4c3a26a212fe`, `packages/` clean, **12/12 cases passed**, four real
prompt submissions (all `claude-haiku-5-5` at `low`). The adapter's `dist` was rebuilt with
`turbo run build --force` from that clean candidate immediately before the run; the evidence JSON
records the source commit and cleanliness but not the build step itself.

| Case                               | Observed                                                                                                                                                                                                   |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery and identity             | Found through the documented `~/.local/bin/claude` location, which the LaunchAgent `PATH` omits, and resolved to its real path; version line `2.1.358 (Claude Code)`.                                      |
| Preflight                          | `ready`, `authMethod: claude.ai`, both launch policies (`read-only` with `Read,Glob,Grep`; `danger-full-access` adding `Edit,Write,Bash`), no problems.                                                    |
| Model admission                    | `haiku`, `claude-haiku` and `claude-haiku-4-5` refused with `HARNESS_INVALID_CONFIGURATION` and no process started.                                                                                        |
| Haiku turn                         | Read-only `claude-haiku-5-5` turn returned the structured result (`READY`), usage, and items reporting the model used.                                                                                     |
| Read-only enforcement              | Asked to create a file, the model attempted `Write`; the shared fail-closed check refused the turn (`HARNESS_UNSUPPORTED_POLICY`, "attempted an unavailable tool: Write"). No file was created, no prompt. |
| Cancellation                       | Aborted after four seconds; the abort was reported only after the turn's process group answered `ESRCH`.                                                                                                   |
| Exhausted discovery                | With `HOME` pointing at an empty directory (not `HOME=`) and a `PATH` without the CLI, preflight is `cli-missing` with the macOS wording naming `PATH`, the documented locations and `GG_CLAUDE_BINARY`.   |
| Signed-out refusal                 | With an account name that has no Keychain login, preflight is `auth`, `authMethod: null`.                                                                                                                  |
| Finder and Dock launcher env       | With only `HOME`, `PATH`, `LANG` and `TMPDIR` (no `USER`/`LOGNAME`), preflight is `ready` with `claude.ai`.                                                                                                |
| Full access under the stripped env | A `danger-full-access` turn ran `echo gg-813-shell-ok` through the Bash tool and replied with its output.                                                                                                  |

Not run natively: the Windows-native suites (`taskkill`, `claude.exe`). The Windows branches are
unedited, platform-injected unit tests cover them on every host, and hosted Windows CI is the
Windows evidence.

## Earlier runs, retained unchanged

- [Run 1](evidence/native-qualification-1.json) at an uncommitted tree: 6/8. Its read-only case
  failed because the probe then required the turn to finish without error, although the
  fail-closed refusal is the adapter's intended outcome; its cancellation case failed because the
  probe counted its own `ps` children, which share the probe's process group. Both are probe
  faults, not product failures, and nothing was written.
- [Run 2](evidence/native-qualification-2.json): those two cases rerun after the cancellation
  probe excluded its own group; cancellation passed, and the read-only refusal message was
  captured. The read-only criterion was then changed to accept either a model refusal or the
  adapter's fail-closed refusal, provided nothing is written. This change is deliberate and
  recorded here.
- [Run 3](evidence/native-qualification-3-committed.json) at committed `dea5384b`: 8/8.
- [Run 4](evidence/native-qualification-4-launcher-env.json): with the Finder and Dock launcher's
  environment, preflight reported `auth`. Claude Code finds its Keychain login by account name, and
  that launcher passes no `USER` or `LOGNAME`. This is a product defect found by qualification.
- [Run 5](evidence/native-qualification-5-launcher-env-fixed.json) at `0fce16cb`, after the
  account-name fallback: discovery and preflight pass with that environment.

## Review and independent QA

The owner waived the opposite-family review for #813 only; an independent Claude reviewer
(round 1 of 3) and a separate QA agent examined `0fce16cb`. The redacted
[review](evidence/review-905-round1-redacted.md.txt) requested changes; the redacted
[QA report](evidence/qa-905-round1-redacted.md.txt) passed all nine matrix rows with its own
probes and four prompt submissions. Both copies replace private paths and the account name with
placeholders, so they are derived pages; the originals are retained privately by SHA-256 in the
[manifest](manifest.json). The [round-1 dispositions](review-round-1-dispositions.md) map each
finding to its repair.

### Round 2

The reviewer (round 2 of 3) approved `f72ee2d0` with three P3 nits, and QA rechecked what the
repairs could change at `09927ac9` (no prompt submissions) and passed. Both found that a set but
empty `HOME` stays empty, because `os.homedir()` returns it as given, so the docs' "falls back to the
account's home" did not hold natively; the behaviour was safe (only absolute candidates). The
[round-2 dispositions](review-round-2-dispositions.md) record the wording-only repair, a new
turn-path test and the clarifications above. Redacted copies:
[review](evidence/review-905-round2-redacted.md.txt), [QA](evidence/qa-905-round2-redacted.md.txt).

## Boundaries

This packet does not establish Linux or container behaviour (Linux remains unqualified for Claude
and keeps its previous process-group behaviour), a gateway started by the LaunchAgent with the
deployed build (checked after deployment), or the mixed Codex/Claude demo (#824), which waits for
the Codex account. The exhausted-discovery case cannot fail on a host where a Homebrew copy of the
CLI exists; this host has none, which the final run records (`homebrewCliPresent: false`). No
household data, credentials, email addresses or private configuration are
included.
