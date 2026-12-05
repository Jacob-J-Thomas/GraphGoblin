# #801 review 2 targeted QA

**E1–E5 behavior passes at `dbad15e69f37d10a7d4df0266938e46c5c6ca14b`.** See [report.md.txt](report.md.txt), [results.json](results.json) and `evidence/`. The diagram/documentation update condition is reported separately.

## Reproduce

Use a clean isolated checkout at the exact head, installed supported Node 22, installed checkout dependencies and Edge. Supply your own absolute paths:

```powershell
& $Node "$Packet/reproduce.mjs" $Checkout (Split-Path $Node) $FreshOutput all
```

Output must be outside the packet and checkout. The runner uses installed tools directly, an environment allowlist with LIVE=0 and isolated home/temp. It does not install packages. It refuses existing stage logs. Synthetic public HTTP requests use in-process injection or ephemeral loopback only. The held poll's HTTP port is replaced and never contacts its configured dummy address. Uploaded audio is synthetic transport data handled by a native fixture script, not microphone/model qualification.

The recorded execution built once in attempt1. The private build was copied into fresh attempt2 output; only the three previously unresolved native cases and previously unstarted browser cases ran there. The corrected scripts can reproduce all cases in a fresh output directory. `backend` optionally accepts a comma-separated case-ID list as the next argument. Existing successful controls were not rerun to erase first-attempt setup failures. Private output can contain machine paths and must not be published; this packet contains safe public output only.

Keep both attempt directories and initial driver snapshots. The earlier original and corrected supplemental packets remain unchanged and retain their own tested-head scope. No product edit, formal scan, CI mutation, deployment or owner acceptance is represented here.
