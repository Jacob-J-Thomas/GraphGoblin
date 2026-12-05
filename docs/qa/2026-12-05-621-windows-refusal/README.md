# #621 Windows ownership-refusal supplement

Independent GPT-6.1 Sol xhigh QA of `cc70c6d777e109392f73bfcf13d61c640045c1bd`, tree `37db6199733902a0a6ef9df7fdfc2679be5d88bf`, after the routed Claude Opus5.5 xhigh correction. This is qualification of the admitted Windows error-classification delta, not a formal review or whole-issue acceptance.

The initial reclaim-directory `readdir` alone converts Windows `EPERM` into the existing ownership-unverified refusal and retains its exact cause. The two-file patch changes no retry, deadline, publication, release, dependency or CI policy. [Source/configuration bindings](SOURCE-BINDING.json) retain the original identities and identify both changed blobs.

- API typecheck, lint and direct filtered build passed once.
- All **169 unique maintained cases** passed across two executions. There were **191 passing executions**, including **22 unintended repeats**; the first environment failure remains recorded.
- **23 independent public controls passed**: directory/database acquisition and read-only queries, exact cause and safe operator classification, foreign bytes/identities, zero query writes, other OS/code/site boundaries, normal exclusion/release and secondary cleanup evidence. Linux boundaries were modeled on Windows.
- The **unchanged native suite ran once: 3 passed, 0 failed, 0 skipped**. Its 18 recorded combinations include actual MoveFileExW absent/existing behavior, all 12 contention combinations with one owner/four refusals and unchanged identity/release/residue assertions, and four crash/recovery combinations. Hard-link capability refusal is simulated; the fallback move is native Windows.

[Per-case results](RESULTS.json) distinguish controlled errors from native observations. Private public-control and native fixture roots were removed; maintained tests intentionally leave empty directories only inside their disposable private TEMP.

## Preserved failures and execution deviations

The [original CI failure](https://github.com/Jacob-J-Thomas/GraphGoblin/actions/runs/47572081202/job/145836971943) remains: one acquired, three refused and one raw EPERM scandir. The failed trial did not reach winner identity, release or residue assertions. Its log SHA256 is `c23cf1cacf6fe5f2030e786f12f766def4a03f928ad86d769e3fd3fd4e26a86c`. The underlying denial cause is **unproved**.

The first local focused run had 62 passes and one failure: its unchanged whole-path `.tmp` exclusion disabled the intended unlink fault because the private TEMP ancestry contained that name. Admission 621-QA-TEMP-1 changed only the private allocation parent to ignored `.turbo/`, preserving source/assertions/build/timeouts.

The continuation passed 129 cases but filtered only 40 previous passes. The selector incorrectly used JSON reporter nesting instead of Vitest's `>` matcher, unintentionally repeating 22 nested cases. Its zero-repeat preflight claim is invalidated, not overwritten. [Exact repeated identities and accounting](CASE-ACCOUNTING.json) preserve the deviation under 621-QA-SELECT-2; this is disclosure, not retrospective authorization. No further maintained rerun occurred. Automatic retries were zero, which does not mean zero repeats.

A read-only accounting helper then expected the wrong skipped-status label and failed. The independent controls were mistakenly launched before that helper was corrected; this sequencing deviation was reported immediately. All 23 passed without a rerun. Native execution waited for successful complete accounting proof. These helper failures and originals remain private with hashes in [publication provenance](PUBLICATION-DERIVATIVES.json).

## Limits and delivery gates

The separate Mac-owned failure remains unresolved. This patch does not explain or fix #628's earlier five-second publication timeout. No live provider, owner store, default TEMP, device or logging-policy change was used. Machine commands/configuration/cache inventories remain private; this packet contains sanitized derivatives.

Fresh complete hosted CI and the remaining Astra MAX final scan3 are still required. Formal budget remains **2/3**. No source change, commit, push, PR mutation, merge or owner acceptance is performed by this QA role.
