# Corrected #710 QA packet

Read [report.md](report.md), then `binding.json`, `stages.json`, `independent-fixture-controls.json` and `hosted-windows-obligation.json`. The earlier packet/archive is a required companion and remains immutable.

For reproduction, preserve the original layout: the original `packet` and `qa710-independent-dde111a.zip` sit beside `qa-v2`, and this packet sits inside `qa-v2/packet`. Copy the included `run-v2.mjs` and portable `bootstrap.ps1` to `qa-v2`. Select the existing Node runtime by the recorded hash and supply the isolated repository path. The fixed external compiler and Git/pnpm locations are documented in the runner/bootstrap and may be rebound explicitly on another qualified host; record any such change.

The runner requires an explicit fresh execution-slot receipt in `qa-v2/execution-release.json`. Start from the included false-valued template and obtain the root coordinator's release before changing it. Do not copy a historical approval as a new execution grant. The receipt inside `binding.json` is historical evidence only.

Use the bootstrap with `-NodeRuntime <existing Node 22 runtime directory>` and `-RepoRoot <isolated candidate checkout>`. It clears inherited environment values and reconstructs the explicit allowlist. It runs only this packet's bounded installer/helper/protocol checks, with the named unavailable local symlink prerequisites excluded. Hosted qualification remains separate.
