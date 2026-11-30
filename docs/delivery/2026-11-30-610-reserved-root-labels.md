# Reserved-root reset labels delivery ledger — November 30, 2026

Part of [#610](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/610), under #647 / #637.

## Admission and scope

The refreshed issue is open with `aidlc-ready`, `qa:touched-systems`,
`impl:gpt-6-luna` and `review:claude-opus-5.5`; it has no assignee, open
prerequisite, native dependency or competing PR. The November 29 manifest places
it in batch A at delivery priority 0. The owner's refinement on #610 says each
reserved root is labeled by its own path; reset removal behavior stays unchanged.

Base: signed main `55a5eea201fa51b26af2a17bdb136fbb7546000e`.
Branch: `codex/610-reserved-root-labels` in the isolated checkout
`G:\ggq\gg-610\GraphGoblin`.
Implementation checkpoint: commit `3aa976eb4777e22affc00f478195d89ab9b72a81`,
tree `8fb97f8573349d5cedc6f827d2bac7569cda1b6c`. Target at admission was `main`
at the base above; refresh the target before review and merge.
Test-observation correction: commit `7b61f30b5b05189dbdd9ba7fd81ee1eb7cf1df3f`,
tree `bb3ea30e43a50799d3c461fa5d9deef4d61b8ad8`. It changes only how the test
records the order actually supplied by its filesystem mock; no product source changed.

The bounded change corrects dry-run `Keeps` labels for regular files occupying
`workspaces`, `artifacts` or `chat-audio` when a hard-link alias is listed first.
Exact reserved paths take precedence. If the reserved spelling resolves through
a case-equivalent or short-name alias, the filesystem's canonical spelling is
used when it identifies one of the same-identity listed entries. Ambiguous
canonical naming falls back to the reserved path label; it does not select an
unrelated hard-link name. Removal eligibility, identities, lock behavior,
refusals and physical alias handling are unchanged.

## Roles and gates

| Role                     | Identity and status                                           |
| ------------------------ | ------------------------------------------------------------- |
| Coordinator              | Root delivery session                                         |
| Implementer              | GPT-6 Luna, xhigh; source-only checkpoint prepared            |
| Opposite-family reviewer | Actual Claude Opus 5.5, xhigh; not dispatched                 |
| Independent QA           | Separately routed; root-frozen plan; execution not authorized |
| Final auditor            | Fresh GPT-6 Astra, max; not dispatched                        |

Formal adversarial scans used: **0 of 3**. Review, independent QA, all current
CI gates, final audit and signed merge remain open. This ledger does not claim
engineering delivery, owner acceptance or deployment.

## Source checkpoint

The source change prioritizes an exact listed reserved-root name, and resolves a
case-equivalent spelling through the queried path's canonical name when multiple
hard links share the identity. Regression tests cover all three reserved roots
with the alias forced to the first directory-listing position, both dry-run and
confirmed manifest output, unchanged tree bytes, and a case-equivalent reserved
path whose stored spelling differs. The numbered security/distribution guide
and Unreleased changelog describe the display-only behavior.

`git diff --check` passed. The coordinator's author-check receipts are retained
under `work/author610-validation-4a1ca6b/coordinator-run-01` and
`coordinator-run-02`:

- Run 01 selected Node 22.23.4 and completed an explicit frozen offline install
  in 50.609 seconds. It stopped at the first Prettier check because this ledger
  needed formatting; the original stderr SHA-256 is
  `32c6d96242f27ef43a0e3f5e974f2bc3b78fc58efb5d65e2c38fd5b516a7259b`.
- Run 02 passed the corrected ledger format check, touched-file ESLint, API
  typecheck and build. Its focused reset command reported 166 passed, 2 failed
  and 4 skipped. Both failures were at the new tests' forced-order observation:
  `controlOrder` recorded the host's original listing in `seen`, then supplied
  the test-controlled alias-first listing. The assertion inspected the original
  order, which happened to put the alias first for `workspaces` but not for
  `artifacts` or `chat-audio`. The reserved-root label and unchanged-tree
  assertions before that line passed; no post-correction test run has occurred,
  so behavior is not claimed verified. The original focused stdout and stderr
  SHA-256 values are `8ba9bc8f6ad6f3d29c9acc751a9973c1fad9bcd33e72c5a3eaa4839d06e7db6b`
  and `ede7c7004024a2a7261f876371f2e983b7ad30cb277a9be977a142f51a8ade43`.
- After correcting the test's observation, scoped Prettier write reported the
  TypeScript file unchanged and its check passed. The focused tests were not
  rerun; execution remains subject to a separate grant.

No public reset, helper/provider/browser invocation or native runtime setup was
performed. No owner app, store, installed configuration, ports 4747/4748 or
Mac-owned work was changed.

## Author validation plan

After execution is authorized, use the supplied project-scoped Node 22.23.4 for
the entire shell and confirm `node --version`. Do not use `nvm`; do not change
global Node, pnpm or configuration. First establish whether the isolated checkout
already has its pinned dependencies. If not, obtain explicit setup authorization
and run the frozen install as an explicit command; do not let pnpm start an
implicit install. After setup, use only the process-scoped
`PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false` setting specified by the handoff.

After dependencies are available, set the process-only
`PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false` setting to prevent an implicit setup.
Run these author checks:

```powershell
pnpm.cmd --filter @graphgoblin/api test -- src/reset/reset-sidecars.test.ts src/reset/reset.test.ts src/reset/reset-ownership.test.ts
pnpm.cmd --filter @graphgoblin/api typecheck
pnpm.cmd --filter @graphgoblin/api exec eslint src/reset/reset.ts src/reset/reset-sidecars.test.ts
pnpm.cmd exec prettier --check CHANGELOG.md apps/api/src/reset/reset.ts apps/api/src/reset/reset-sidecars.test.ts docs/11-security-and-distribution.md docs/delivery/2026-11-30-610-reserved-root-labels.md
```

Preserve every original failure and log. The coordinator owns the separately
frozen independent public-interface QA, actual opposite-family review, current
repository CI, scan budget and final audit. No public or owner-store reset is in
this author plan.

## Delivery boundaries

Current status: source candidate only. No PR, push, merge, owner acceptance,
deployment or owner-environment activity is claimed. #611 and all unrelated
issue, reset, runtime and delivery scopes remain outside this checkpoint.
