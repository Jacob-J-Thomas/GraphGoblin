# Linux gateway harness checks for #919

Tested product revision `42fda5974a475f69bddc390e072d43bd220c8d2c` against
`1a20e6c42fe2eccc7d0fdac3ca370955f883078c`. The separate EC2 observation below used
`c10e6d3242cef35117ddd4353b421f1adce706fb`, before the additional UID fallback guard.

## Linux

The independent Linux QA agent exercised the compiled
[public adapter](../../../packages/infrastructure/src/claude/harness.ts) on Ubuntu in WSL,
x86-64, as an unprivileged account with Node 22.24.0. The test process had an isolated home
and temporary directory. The built `dist/claude/harness.js` had SHA-256
`df78b95c5133de5ab96007642786d00c7268f3048eb57478316ad0555b471e27`.

A temporary CLI emulator ran in real subprocesses. The driver called `preflight()`,
`start()` and the session's `cancel()`. A final rerun passed all 18 checks.

| Case                     | Expected and observed                                                                                                                                                                                                                                       |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Discovery (7)            | Missing executable, then hot installation under the home directory, absolute PATH and absolute explicit executable. A relative binary or home was refused. Changing the caller's environment object after construction left the service identity unchanged. |
| Admission (4)            | Old CLI and unsupported OS returned incompatible. Signed-out and non-subscription accounts returned auth.                                                                                                                                                   |
| Turn refusals (5)        | Unlisted model, unsupported write policy, oversized ASCII and multibyte arguments, and an excessive advertised tool list were refused.                                                                                                                      |
| Structured execution (1) | Isolated read-only launch used the expected tools and stripped ambient credentials. The emulator returned the requested structured value and the session emitted submission, session and completion events.                                                 |
| Cancellation (1)         | The driver verified the direct child and its own child under `/proc`, cancelled the session, observed an abort without a completion event and confirmed both PIDs disappeared.                                                                              |

With the real [publisher-signed release](https://code.claude.com/docs/en/setup) of Linux x64
CLI 2.1.358, the file hash matched the signed manifest
(`b4867406bbf4053e627d466a46dde08b509962e4f0cd240deefc08ed440617d5`).
The executable reported its version and advertised all 21 required flags. In an empty home,
the public adapter reported `auth`, `authenticated: false` and the correct version.

The release operator also built the earlier revision on EC2. With a real signed-out Linux
CLI 2.1.358, each of the five affected publication checks reached authentication instead of
the platform refusal. No authenticated Linux turn, delivery, release or merge was attempted
during this check.

## Portable checks and Windows

Run from the repository root with the pinned runtime and workspace dependencies.

```sh
pnpm --filter @graphgoblin/infrastructure typecheck
pnpm --filter @graphgoblin/infrastructure exec eslint src/claude
pnpm --filter @graphgoblin/infrastructure exec vitest run src/claude --maxWorkers=1
pnpm check:layers
pnpm check:deps
pnpm check:decisions
pnpm check:qa --base origin/main
```

The first Windows run found that CLI 2.1.352 was below the minimum version already required
on main. Both real executable checks reported incompatible. The working installation was left
unchanged. In a clean, signed-out Windows home with the manifest-verified, Authenticode-valid
2.1.358 executable and Node 22.23.4, all 18 test files passed. Of 490 cases, 487 passed
and three skipped under their existing conditions (POSIX executable mode, POSIX ownership
and an authenticated real account). No test condition or threshold was relaxed.

The [public harness tests](../../../packages/infrastructure/src/claude/darwin-harness.test.ts)
include direct start and resume refusals without a prior preflight. The
[launch tests](../../../packages/infrastructure/src/claude/tool-access.test.ts) cover Linux
lengths and managed policy sources. Typecheck, harness lint, dependency checks, the ADR index,
layer checks and changed-file formatting passed. The dependency checker reported three warnings
outside the changed sources.

## Limits

The emulator confirmed the adapter's protocol and process behavior. A real authenticated Linux
turn still requires an enrolled service account. macOS behavior was checked through existing
portable tests. The hosted repository checks report separately.
