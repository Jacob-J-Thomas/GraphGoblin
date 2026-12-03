# Issue 607: installer refusal-parameter coverage

Part of [#607](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/607), under #647 / #637.

## Admission and scope

Under the owner's active implementation handoff, the coordinator admitted this bounded AIDLC-health bolt in [comment 7271844416](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/607#issuecomment-7271844416). The owner refinement is recorded in [comment 7234961587](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/607#issuecomment-7234961587). The issue was open and `aidlc-ready`, had no `blocked_by` entries, and had no competing PR in the admission snapshot. Routing is GPT-6 Luna xhigh implementation, Claude Opus 5.5 xhigh review, and separate GPT-6.1 Sol xhigh QA.

The frozen independent QA plan is `work/qa607-plan/acceptance-plan.md`, SHA-256 `7f431be96e19d28ef44b0585c073f0ad62eb5ef325e1125e5b9e9830f46c4a7e`. It was frozen before candidate access and is a QA plan, not author execution or a passing result.

The implementation checkout is `G:\ggq\gg-607\GraphGoblin`, branch `codex/607-installer-refusal-parameters`, created with `--no-hardlinks` from `G:\ggq\gg-600\GraphGoblin`. The branch started at supplied baseline `6bcd978bfe39a28f8c4c089d694ea9e2c2985883`; `origin` is the GitHub repository. The coordinator separately verified the GitHub signature for this baseline. Local `git verify-commit` found signature metadata but could not check it because this host lacks the public key. The owner checkout was not used or changed.

## Roles and gates

| Role                     | Assignment                                                | Status                                                             |
| ------------------------ | --------------------------------------------------------- | ------------------------------------------------------------------ |
| Coordinator              | Parent implementation session                             | Owns target refresh, review/QA dispatch, PR and merge gates.       |
| Implementer              | `/root/implement607`, routed for GPT-6 Luna xhigh         | Source work committed locally; execution remains pending.          |
| Opposite-family reviewer | Actual Claude Opus 5.5 xhigh                              | Not started.                                                       |
| QA planner               | Separate `/root/qa607_plan`, routed for GPT-6.1 Sol xhigh | Frozen baseline-only plan; no candidate accessed.                  |
| QA executor              | Separate independent QA agent                             | Not dispatched; must bind execution to exact candidate and target. |
| Final audit              | Fresh actual GPT-6 Astra MAX                              | Pending.                                                           |

The admitted target was main at the supplied baseline `6bcd978bfe39a28f8c4c089d694ea9e2c2985883`. The coordinator refreshed the target to signed main `55a5eea201fa51b26af2a17bdb136fbb7546000e`, fetched from `origin`; that commit has parents `6bcd978bfe39a28f8c4c089d694ea9e2c2985883` and `82d03e5e33c17c9c4050f678debfcbbca2967f87`. The coordinator's GitHub signature verification remains authoritative: local `git verify-commit` sees signature metadata but cannot check it because this host lacks the public key.

Before integration, the local candidate was `4f67781312e3343cdbbf817604fe5bd8b48a07b1`. Compared with the original base, its two changed paths did not overlap the 41 paths changed by incoming main. The exact incoming main was mechanically merged without conflicts by the `ort` strategy in merge commit `249c701f109d1f03ab6a543a7d5bd407dffdddf6`. The incoming main commit is an ancestor of that merge. The tree delta from incoming main to the merge contains only the new #607 ledger and the maintained acceptance-suite change; no incoming main path was changed or dropped.

| Role                          | Path                                              | Original base blob                         | Source commit blob                         | Incoming main blob                         | Integrated merge blob                      |
| ----------------------------- | ------------------------------------------------- | ------------------------------------------ | ------------------------------------------ | ------------------------------------------ | ------------------------------------------ |
| Installer behavior source     | `scripts/install-windows-launcher.ps1`            | `872e615000e6d73d1bcdcfa4b67de5c7ff936184` | `872e615000e6d73d1bcdcfa4b67de5c7ff936184` | `872e615000e6d73d1bcdcfa4b67de5c7ff936184` | `872e615000e6d73d1bcdcfa4b67de5c7ff936184` |
| Maintained acceptance suite   | `tooling/scripts/windows-launcher.acceptance.mjs` | `adfc30537775dfe66f42db96b2431771022d3cfb` | `3e72e54dc1e4349fe48b7482eb2277457aa9ef9f` | `adfc30537775dfe66f42db96b2431771022d3cfb` | `3e72e54dc1e4349fe48b7482eb2277457aa9ef9f` |
| Public command configuration  | `package.json`                                    | `79fa95be5cd6f8f626cf985293d51b2efbf29947` | `79fa95be5cd6f8f626cf985293d51b2efbf29947` | `79fa95be5cd6f8f626cf985293d51b2efbf29947` | `79fa95be5cd6f8f626cf985293d51b2efbf29947` |
| Windows CI configuration      | `.github/workflows/ci.yml`                        | `439abc1370d99aa95ad2529b4cceed0f6b5738a5` | `439abc1370d99aa95ad2529b4cceed0f6b5738a5` | `439abc1370d99aa95ad2529b4cceed0f6b5738a5` | `439abc1370d99aa95ad2529b4cceed0f6b5738a5` |
| Tooling package configuration | `tooling/package.json`                            | `64016bae3f152aca20291c64eb2f8773cde0c739` | `64016bae3f152aca20291c64eb2f8773cde0c739` | `64016bae3f152aca20291c64eb2f8773cde0c739` | `64016bae3f152aca20291c64eb2f8773cde0c739` |
| Workspace configuration       | `pnpm-workspace.yaml`                             | `a784037224ca4e00da67ae6e9163555dd1eb2d6a` | `a784037224ca4e00da67ae6e9163555dd1eb2d6a` | `a784037224ca4e00da67ae6e9163555dd1eb2d6a` | `a784037224ca4e00da67ae6e9163555dd1eb2d6a` |
| Frozen dependency graph       | `pnpm-lock.yaml`                                  | `f25cd1e82968da69102ec9f809f493869302982e` | `f25cd1e82968da69102ec9f809f493869302982e` | `f25cd1e82968da69102ec9f809f493869302982e` | `f25cd1e82968da69102ec9f809f493869302982e` |
| Package-manager configuration | `.npmrc`                                          | `4c2f52b3be71c9fc6c2d21cb8e25c26d151b8678` | `4c2f52b3be71c9fc6c2d21cb8e25c26d151b8678` | `4c2f52b3be71c9fc6c2d21cb8e25c26d151b8678` | `4c2f52b3be71c9fc6c2d21cb8e25c26d151b8678` |

The incoming changes remain untouched by author edits. These post-merge blob IDs and the exact tree delta preserve the qualified #607 acceptance change and the complete incoming main tree.

## Bounded implementation

The baseline installer already maps its five output slots to the intended canonical names. The acceptance test now pins the complete reparse refusal for each slot: InstallDir's executable and adjacent config independently, DesktopShortcut, StartMenuShortcut, and an explicitly supplied existing PinnedShortcut. Each expected full message places the same canonical parameter in both the “selected by” and recovery-guidance positions.

The two InstallDir cases use isolated fixture directories and `NoShortcuts` so the executable case tests slot zero and the config case must reach slot one. Existing Desktop and Pinned coverage and the collision/source guards remain in place. The test also checks exit status, absence of the success banner, target bytes and identity, output-link identity, store preservation, and absence of installer stages. No installer behavior changed; a CHANGELOG or product-document edit was not warranted.

## Verification and handoff

- Source implementation commit: `5e0d09fd2efaf1356ce88051bf49b2708479ce0d`. The ledger checkpoint is a later local commit; capture the branch's current HEAD before candidate-bound gates.
- Source inspection and `git diff --check` completed. No tests, build, install, native probe, browser action, or owner-environment change was performed under the source-only admission.
- The coordinator reports that the native Windows venue is available, but execution awaits approval of this exact plan. The pre-existing project Node 22.23.4 runtime directory and `node.exe` are present; this checkout has no `node_modules` or built `apps/windows-launcher/dist/GraphGoblin.exe`. `pnpm.cmd` resolves to `C:\nvm4w\nodejs\pnpm.cmd`, but it has not been run. After approval, select the project Node runtime only for the PowerShell session, use a branch-local pnpm store, install from the frozen lockfile, build, then run the repository's public Windows launcher test command:

  ```powershell
  Set-Location 'G:\ggq\gg-607\GraphGoblin'
  $env:PATH = 'C:\Users\98jak\.claude\codex-runs\GraphGoblin\runtime\node-v22.23.4-win-x64;' + $env:PATH
  node --version
  pnpm.cmd install --frozen-lockfile --store-dir 'G:\ggq\gg-607\GraphGoblin\.tmp\pnpm-store'
  pnpm.cmd build
  pnpm.cmd test:windows-launcher
  ```

  This requires coordinator approval to populate only the isolated checkout's dependencies/build output. It makes no NVM or global runtime change. If the frozen install, symlink fixture setup, or any probe fails, retain the first evidence and stop; do not retry or alter permissions. Preserve child output, runtime version, fixture identities, stage observations and raw failure evidence. Independent QA remains separate and must bind to the exact candidate and target using the frozen plan.

- Engineering delivery is pending author validation and required gates. Formal review, independent candidate QA, final Astra MAX audit, current-head/current-target CI, signed merge, owner acceptance, installation, and deployment remain pending. The three-scan PR cap remains in force; no scan or PR has been created by this author work.
