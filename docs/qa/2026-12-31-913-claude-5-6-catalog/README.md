# Claude Opus 5.6 and Sonnet 5.6 catalog QA (#913)

Independent QA of [PR #914](https://github.com/Jacob-J-Thomas/GraphGoblin/pull/914) for
[#913](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/913): Claude Opus 5.6
(`claude-opus-5-6`) and Claude Sonnet 5.6 (`claude-sonnet-5-6`) added to the Claude model catalog.
The tester did not write the change and tested only through public interfaces: the HTTP API, the
built web app and the installed Claude Code CLI.

**Result: every acceptance criterion passed.** 21 of 21 API cases, 5 of 5 browser cases and 2 of
2 real product turns passed. QA found one product defect, [QA-1](#qa-1-p2-macos-stream-failures-can-become-harness_termination_unconfirmed).
It is pre-existing, outside this PR's diff and not specific to the new models, so it does not
block #913.

## Candidate and venue

- Candidate `ae486166d27c79b45d71a36170d11df94d0cf765` on `claude/913-claude-5-6-catalog`. Base
  (merge base with `origin/main`) `5318388875e497d1e8a80cd1346229697b849fec`.
- The owner's Mac: Apple silicon, macOS 26.6.2 (Darwin 25.6.0), Node 22.22.2. Claude Code 2.1.358
  from the native installer with a Claude.ai login. Playwright Chromium (headless) from
  `apps/web`.
- Built packages: `turbo run build --filter=@graphgoblin/api...` reported a cache hit for all
  seven API dependencies, so the `dist` output matched the candidate's sources. The web app was
  rebuilt from the same sources. The full `pnpm build` stops in `@graphgoblin/plugin-claude`
  because an extended attribute is set on that package's output folder on this host. That
  package has nothing to do with the API or the catalog.
- Shared worktree: while QA ran, another party had uncommitted edits in
  `apps/web/e2e/server.ts`, `docs/06-harness-integration.md`,
  `docs/decisions/ADR-0099-native-macos-claude-code.md` and
  `docs/guide/06-settings-and-secrets.md`. Those files are docs and the e2e test server. No
  runtime source was modified: `packages/`, `apps/api/` and `apps/web/src/` matched the
  candidate. [fixture-run.json](evidence/fixture-run.json) records this as `uncommittedPaths`
  and `runtimeSourcesClean: true`.

## Method

Every API start is a separate `node apps/api/dist/main.js` process. It listens on a free
loopback port (never 4747 or 7443) over a disposable data directory in a fresh temporary root.
Its environment is built from scratch:

- `HOME` and `TMPDIR` inside the temporary root;
- no provider credentials;
- Ollama off;
- `GG_CODEX_BINARY` pointed at a missing file;
- `GG_CLAUDE_BINARY` pointed at a wrapper for the chosen CLI.

A restart stops the process with `SIGTERM` and starts a new one on the same data directory.
Each script removes its temporary root when it finishes.

- [verify.mjs](scripts/verify.mjs) runs the API cases against the controlled fixture CLI
  [claude-fixture.mjs](scripts/claude-fixture.mjs). The fixture answers the adapter's version,
  option, sign-in and zero-query launch checks like CLI 2.1.358. It completes prompt turns
  without contacting a provider and records the exact `--model` and `--effort` of every launch.
  On request it fails chosen models with a native `usage_limit` record, or reports a different
  model than the one requested. Evidence: [fixture-run.json](evidence/fixture-run.json).
- [ui.mjs](scripts/ui.mjs) runs the browser cases: the same fixture API also serves
  `apps/web/dist`. Evidence: [ui-run.json](evidence/ui-run.json).
- [live.mjs](scripts/live.mjs) runs the real turns: the same API shape, with the owner's `HOME`
  (the CLI keeps its login there) and the installed CLI behind
  [cli-recorder.mjs](scripts/cli-recorder.mjs). The recorder passes everything through and keeps
  only the models the CLI itself reported. Evidence: [live-turns.json](evidence/live-turns.json).
- [termination-race.mjs](scripts/termination-race.mjs) reproduces QA-1. Evidence:
  [termination-race.json](evidence/termination-race.json).

Steps use isolated tool access and the read-only sandbox. The "upgrade" case builds a store
with the candidate, with owner switches, defaults and loops on the prior models. It stops the
API, deletes the two new rows with SQL and restarts. This is equivalent to a store written by
the base build: the PR adds no migration, and startup seeding inserts any shipped row that is
missing while keeping each stored row's switch.

## Results: API (21 of 21 passed)

| Case | What was checked                                  | Observed                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1   | Fresh store                                       | pass. `GET /model-catalog` has exactly one row each: `{harness: claude, source: harness, displayName: "Claude Opus 5.6" / "Claude Sonnet 5.6", efforts: low…max, defaultEffort: high, enabled: true, ecosystemDefault: false}`. All seven Claude rows are enabled. `claude-opus-5-5` is the only Claude `ecosystemDefault`.                                                                                                                                             |
| F2   | Claude capabilities                               | pass. `GET /harness/preflight` returns Claude `ready` with models in this order: `claude-opus-5-5`, `claude-opus-5-6`, `claude-fable-5-1`, `claude-fable-5-2`, `claude-sonnet-5-5`, `claude-sonnet-5-6`, `claude-haiku-5-5`. Each new id lists exactly `low, medium, high, xhigh, max`. `claude-haiku-5-6` is absent. Preflight started no turn. Its zero-query launch probes used `--model claude-opus-5-5 --effort low`.                                              |
| F3   | Defaults unchanged, suggested effort not implicit | pass. Process defaults are still only `codex: gpt-6-luna/low`. There is no owner Claude default, so a Claude step without a model gets `MODEL_UNRESOLVED` and no 5.6 model is chosen for it. A step naming either 5.6 model without an effort gets `EFFORT_UNRESOLVED`, and publish answers 422 `LOOP_INVALID`: the suggested `high` is guidance, never applied implicitly.                                                                                             |
| F4   | Harness rows are switch-only                      | pass. `PUT` and `DELETE` on either new row answer 409 `MODEL_MANAGED_BY_HARNESS`. `PATCH /model-catalog/claude/claude-haiku-5-6` answers 404 `MODEL_NOT_FOUND`, and `PUT` of it answers 409 (harness models cannot be added). Both rows were unchanged afterwards.                                                                                                                                                                                                      |
| F5   | Selection, persistence, dispatch at every effort  | pass, 10 runs. For each model × `low`, `medium`, `high`, `xhigh`, `max`: create (201, no issues), `validate` (`publishable: true`, no issues), publish, `GET /loops/:id` returns the exact model and effort. The run succeeded with exactly one launch carrying `--model <id> --effort <level>`. The `harness.session` event, the `harness.usage` model and the transcript's `claude-policy` item (`requestedModel`, `requestedEffort`) all name the same id and level. |
| F6   | Inherited selections                              | pass. Owner default `claude-sonnet-5-6/max` (`PUT /settings`): a step without a model or effort launched `claude-sonnet-5-6 max`. A loop default `claude-opus-5-6/medium` overrode it: `claude-opus-5-6 medium`.                                                                                                                                                                                                                                                        |
| F7   | Fallback entries                                  | pass. Primary `claude-opus-5-5/high` with fallbacks `[claude-sonnet-5-6/high, claude-opus-5-6/xhigh]`. The fixture returned quota for Opus 5.5 and Sonnet 5.6. Launches were exactly `opus-5-5 high`, `sonnet-5-6 high`, `opus-5-6 xhigh`. There were two `harness.fallback` events (`HARNESS_QUOTA_EXHAUSTED`, indexes 0 and 1, with exact from/to identities). The run succeeded, and `harness.usage` names only `claude-opus-5-6`.                                   |
| F8   | New model as step, new model as fallback          | pass. `claude-opus-5-6/medium` (quota) fell back to `claude-sonnet-5-6/low`. Launches were exactly those two; usage `claude-sonnet-5-6`.                                                                                                                                                                                                                                                                                                                                |
| F9   | `none` refused                                    | pass. Each model with `none` as the step effort, and as a fallback entry's effort, answers 400 `EVALUATION_INVALID_CONFIGURATION` with `EFFORT_UNSUPPORTED` at `config.effort` or `config.fallback.0.effort`. No launch.                                                                                                                                                                                                                                                |
| F10  | Unlisted neighbours and aliases                   | pass. `claude-haiku-5-6`, `opus`, `sonnet`, `claude-opus-5.6`, `claude-opus-5-6-20261231`, `Claude-Opus-5-6`, `claude-sonnet-5-6[1m]` and `claude-opus-5-7` each answer 400 with `MODEL_NOT_IN_CATALOG` at `config.model`. `claude-haiku-5-6` as a fallback entry is refused at `config.fallback.0.model`. No launch.                                                                                                                                                   |
| F11  | Other harnesses                                   | pass. A Codex step, a Codex fallback entry and a Codex LLM decision naming a 5.6 id each answer 400 `MODEL_HARNESS_MISMATCH`.                                                                                                                                                                                                                                                                                                                                           |
| F12  | Drafts, validation, owner defaults                | pass. A draft save with `claude-haiku-5-6` answers 400 (`MODEL_NOT_IN_CATALOG`). `validate` with `claude-sonnet-5-6/none` returns `publishable: false` (`EFFORT_UNSUPPORTED`). Owner defaults `claude-opus-5-6/none`, `claude-haiku-5-6/high` and `opus/high` answer 400 (`EFFORT_UNSUPPORTED`, `MODEL_NOT_IN_CATALOG`, `MODEL_NOT_IN_CATALOG`). Settings and the published loop were unchanged.                                                                        |
| F13  | Disabled new model                                | pass. After `PATCH {enabled:false}` on Opus 5.6, a new loop with it is created with a `MODEL_DISABLED` issue, `validate` returns `publishable: false` and publish answers 422. The same holds for it as a fallback entry (`config.fallback.0.model`). A loop published before the switch fails its run with `MODEL_DISABLED` and zero launches.                                                                                                                         |
| R1   | Switch survives restart                           | pass. After restart Opus 5.6 is still disabled, Sonnet 5.6 is enabled and every other row's switch is identical.                                                                                                                                                                                                                                                                                                                                                        |
| R2   | Selections survive restart                        | pass. The owner default, the loop default and all 11 published 5.6 step configurations (10 efforts plus the fallback loop) are deep-equal to before. Sonnet 5.6 `xhigh` and the owner-inherited `max` launch the same arguments. The disabled Opus 5.6 run is still refused with no launch.                                                                                                                                                                             |
| R3   | Re-enable survives restart                        | pass. Re-enabled, restarted, then `claude-opus-5-6 low` and the loop default `claude-opus-5-6 medium` launch exactly.                                                                                                                                                                                                                                                                                                                                                   |
| R4   | Reported-model check                              | pass. When the CLI reports `claude-opus-5-5` for an Opus 5.6 turn, or `claude-sonnet-5-5` for a Sonnet 5.6 turn, the run fails `HARNESS_TURN_FAILED` with adapter code `HARNESS_UNSUPPORTED_POLICY`, not resumable.                                                                                                                                                                                                                                                     |
| U1   | Upgrade adds the rows and keeps switches          | pass. Before the upgrade the owner disabled `claude-opus-5-5`, `claude-haiku-5-5`, `claude-fable-5-2` and `codex/gpt-6.3-astra`. With the two new rows removed from the stopped store (16 rows), restart restores 18. Both new rows are `enabled: true` with suggested `high`, and every one of the 16 switches is unchanged.                                                                                                                                           |
| U2   | Upgrade keeps defaults and authored selections    | pass. Owner default `claude-sonnet-5-5/medium` and four published loops are unchanged: `sonnet-5-5 low` launched as authored, an inherited step launched `sonnet-5-5 medium`, and `fable-5-1 xhigh` launched under a loop default of `haiku-5-5/low`. The disabled `opus-5-5` loop is still refused with no launch.                                                                                                                                                     |
| U3   | Upgraded store uses the new rows                  | pass. New loops on `claude-opus-5-6 high` and `claude-sonnet-5-6 high` publish and launch exactly. Disabling Sonnet 5.6 and restarting keeps the switch, with no duplicate rows (still 18).                                                                                                                                                                                                                                                                             |

The fixture CLI recorded 28 prompt-turn launches, and each matched its case.

## Results: browser (5 of 5 passed)

| Case | What was checked                  | Observed                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ---- | --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| UI1  | Settings                          | pass. The Model catalog rows read `Claude Opus 5.6 claude/claude-opus-5-6 low, medium, high, xhigh, max (default high)` and the same for Sonnet, with **Enable** switches on. Harness preflight lists both ids as "listed by adapter". The owner default picker offers both (value = exact id).                                                                                                                                                       |
| UI2  | Step picker, publish, reopen, run | pass for each model. The step's Model picker offers the enabled option `Claude Opus 5.6 (claude-opus-5-6)` / `Claude Sonnet 5.6 (claude-sonnet-5-6)` and no `claude-haiku-5-6` or Codex models. Effort offers exactly `low…max`. Switching from Opus 5.5 keeps `low`. After choosing `xhigh` / `medium`, publishing (“Published version 1.”), the API shows the exact selection and it survives a reload. The run launched exactly that id and level. |
| UI3  | Disabled in the picker            | pass. Turning off **Enable Claude Sonnet 5.6** in Settings sends `PATCH` with `enabled: false`. The saved step then shows `Claude Sonnet 5.6 (claude-sonnet-5-6) (disabled in the catalog)` as a disabled option, and Opus 5.6 stays selectable.                                                                                                                                                                                                      |
| UI4  | Claude default in the editor      | pass. Switching a `codex/gpt-6-luna low` step to **claude** selects `claude-opus-5-5` (effort `low` kept), not a 5.6 model.                                                                                                                                                                                                                                                                                                                           |

## Real turns (2 of 2 succeeded)

There were two prompt submissions, one trigger → inference → exit run per new model, at the
catalog's suggested effort `high`. The zero-query readiness launches start no inference and are
not counted. Both runs answered `OK` in about 2 s.

| Model               | Gateway (`harness.session`, `claude-policy`, `harness.usage`)                                                                                            | CLI itself (init, assistant messages, result `modelUsage`)                                           |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `claude-opus-5-6`   | `fresh`, `claude-opus-5-6` / `high`; `requestedModel` and `requestedEffort` match, `authMethod: claude.ai`, `isolated`, read-only; usage 5061 in / 4 out | `claude-opus-5-6` in all three; `permissionMode: dontAsk`, `apiKeySource: none`, `success`, 1 turn   |
| `claude-sonnet-5-6` | `fresh`, `claude-sonnet-5-6` / `high`; same policy facts; usage 5408 in / 4 out                                                                          | `claude-sonnet-5-6` in all three; `permissionMode: dontAsk`, `apiKeySource: none`, `success`, 1 turn |

Cleanup: the runs created one `~/.claude/projects` folder, named after this run's unique
temporary working directory. It was the only new folder, and the script deleted it. The
temporary root was removed. `~/.claude/settings.json` had the same SHA-256 before and after, and
there is no `~/.claude/settings.local.json`.

## Findings

### QA-1 (P2): macOS stream failures can become `HARNESS_TERMINATION_UNCONFIRMED`

Pre-existing. Outside this PR's diff and not specific to the new models, so it does not block
#913; recommended as a separate issue.

**Reproduction.** From the worktree root, with the packages built:

```sh
node docs/qa/2026-12-31-913-claude-5-6-catalog/scripts/termination-race.mjs --runs 20
```

The script publishes loops on `claude-opus-5-5` (no fallback), and on `claude-opus-5-6` and
`claude-sonnet-5-6` with a `claude-haiku-5-5/low` fallback entry. The fixture CLI fails each
primary with a native `usage_limit` record. It then either exits at once or lingers 500 ms
before exiting.

| Primary model       | Fallback         | CLI exit after failure | Outcome of 20 runs                                                    |
| ------------------- | ---------------- | ---------------------- | --------------------------------------------------------------------- |
| `claude-opus-5-5`   | none             | immediate              | 16 `HARNESS_QUOTA_EXHAUSTED`, **4 `HARNESS_TERMINATION_UNCONFIRMED`** |
| `claude-opus-5-6`   | Haiku 5.5, `low` | immediate              | 7 fell back and succeeded, **13 `HARNESS_TERMINATION_UNCONFIRMED`**   |
| `claude-sonnet-5-6` | Haiku 5.5, `low` | immediate              | 6 fell back and succeeded, **14 `HARNESS_TERMINATION_UNCONFIRMED`**   |
| all three           | as above         | after 500 ms           | 60 of 60 as expected (20 quota, 40 fallbacks succeeded)               |

**Observed.** An intermittent `HARNESS_TERMINATION_UNCONFIRMED` ("stop the installed CLI
before retrying"): not resumable, and the fallback entry is skipped. The CLI process had
already exited.

**Expected.** `HARNESS_QUOTA_EXHAUSTED` every time, with the fallback entry tried next.

**Cause.** The cause is in `killTree`, `packages/infrastructure/src/process/scripts.ts`, on
darwin. When the adapter's stream parser throws on the failure record, the runner kills the
process group. If the CLI has just exited and Node has not reaped it yet, the group's only
member is a zombie. macOS then answers `kill(-pgid, SIGKILL)` with `EPERM`, not `ESRCH`. The
script's kernel probe shows this 10 of 10 times; after the reap the answer is `ESRCH`. `killTree`
treats any error other than `ESRCH` as unconfirmed and returns `false` at once. It does not wait,
although `waitForProcessGroupExit` already keeps waiting through `EPERM` until the reap.

**Why it is not blocking.** The code path is the same for every Claude model: it reproduces on
`claude-opus-5-5`, and the PR does not touch it.

**Untested.** Whether the real CLI exits fast enough to hit this window. A real quota failure
cannot be induced on demand.

**Suggested fix.** On darwin, handle a non-`ESRCH` error from the group signal by waiting for
the group to empty, as after a delivered signal.

QA-1 also affected the first runs of `verify.mjs`: F7, F8 and R4 failed intermittently until
the fixture lingered after failure records (`LINGER_MS` in the script). The acceptance cases
therefore do not depend on the race.

No other defect was found.

## Limits

- The API and browser cases use a controlled fixture in place of the CLI. They prove
  GraphGoblin's admission, persistence, launch arguments, fallback and checks on the reported
  model. They do not prove provider behaviour. Only the two real turns reached the provider,
  each at `high` only. The PR's own provider evidence covers every level.
- Catalog membership and a successful turn do not promise account access for other accounts or
  later dates.
- The upgrade is simulated by deleting the two rows from a store written by the candidate. The
  store was not written by a build of the base commit (see [Method](#method)).
- The browser cases cover the step picker, Settings and the owner default picker. Fallback
  entries are authored as JSON, so they were exercised through the API only. LLM decisions are
  Codex-only by contract, so only their refusal of the new ids was tested (F11).
- Only macOS was tested. Windows and the Linux container were not.

## Reproduce

From a checkout of the candidate with the packet present, dependencies installed, packages built
(`pnpm build`, or at least `pnpm turbo run build --filter=@graphgoblin/api... --filter=@graphgoblin/web`)
and Node 22:

```sh
node docs/qa/2026-12-31-913-claude-5-6-catalog/scripts/verify.mjs --out fixture-run.json
node docs/qa/2026-12-31-913-claude-5-6-catalog/scripts/ui.mjs --out ui-run.json
node docs/qa/2026-12-31-913-claude-5-6-catalog/scripts/termination-race.mjs --out termination-race.json
# Costs two subscription turns on the installed CLI's Claude.ai login:
node docs/qa/2026-12-31-913-claude-5-6-catalog/scripts/live.mjs --out live-turns.json
```

Evidence files replace the temporary root, the repository path, the home directory, the host
name and the account name with `<tmp>`, `<repo>`, `<home>`, `<host>` and `<user>`. They keep no
session id, prompt beyond the fixed test prompt, credential or account detail.
