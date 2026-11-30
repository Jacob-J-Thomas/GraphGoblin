# #602 — Windows reset CI coverage

## Scope and admission

Issue #602 is an admitted `aidlc-ready` chore in parent #647 / intent #637, batch A, delivery
priority 0. The refreshed admission snapshot targets signed main `55a5eea201fa51b26af2a17bdb136fbb7546000e`;
it showed no native blocker, assignee or competing PR. The owner's decision is to add Windows-
specific reset cases to the Windows CI job and keep their added time to a few minutes at most
([owner comment](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/602#issuecomment-7235014156)).

The bounded implementation adds the existing `apps/api/src/reset/reset-sidecars.test.ts` to the
Windows job after a successful build. It runs the complete file serially with verbose names and a
three-minute step timeout. This file contains the real Windows sidecar final-path tests, hard-link
and case-alias assertions, and refusal controls. Running the file without a name filter avoids an
empty selection silently passing. No reset behavior, Linux reset acceptance, coverage threshold,
job gate or existing job timeout is changed.

## Source snapshot

- Worktree: `G:\ggq\gg-602\GraphGoblin`
- Branch: `codex/602-windows-reset-ci`
- Base: `55a5eea201fa51b26af2a17bdb136fbb7546000e`
- Implementer route: GPT-6 Luna; opposite-family reviewer route: Claude Opus 5.5; QA route:
  touched systems. Root retains review, independent QA, formal scan budget, hosted CI and merge.

## Validation status and bounded plan

This source-only turn did not install dependencies, build, run tests, start native helpers, or use a
Windows runner. The three-minute timeout bounds the added test step but is not a measured duration;
the next authorized Windows validation must record the actual step runtime before claiming the
owner's time bound.

After a separate venue grant, use the admitted committed package and lock context with the supplied
Node 22 runtime. After the explicitly authorized frozen install, set
`PNPM_CONFIG_VERIFY_DEPS_BEFORE_RUN=false` for later commands, then run the same CI command:

```powershell
pnpm --filter @graphgoblin/api exec vitest run src/reset/reset-sidecars.test.ts --maxWorkers=1 --reporter=verbose
```

Capture the named pass/skip/fail summary and elapsed wall time. Confirm the native Windows block
ran, the real NTFS final-path assertions executed, and the command completed successfully within
180 seconds. Preserve any environment-dependent skip as a qualification rather than counting it as
one of the mandatory final-path cases. Run independent QA and all repository/current-head CI only
under root's subsequent authorization.
