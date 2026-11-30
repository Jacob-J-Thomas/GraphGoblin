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

Author review ran `git diff --check`; it passed. No dependency installation,
formatting, build, test, public reset, helper/provider/browser invocation or
native runtime setup was performed in this checkpoint. No owner app, store,
installed configuration, ports 4747/4748 or Mac-owned work was changed.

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
