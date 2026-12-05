# Corrected independent touched-systems QA for #687

**Local native result: PASS on `c4eb85f7eb1b367f1eee1105cb56aabf8448770e`.** All 45 cases passed on the first corrected run. A targeted EA preservation supplement passed 1/1. The six former exclusive-file failures are corrected; late-alias tests establish the replacement design's actual effects. Full hosted installer-to-next-launch acceptance remains a separate gate.

The [exact-head binding](candidate-binding.json), [45-case raw receipt](raw/corrected-run01-results.json), [native subprocess outputs](raw/corrected-run01-native-process-results.json), and [EA supplement](raw/ea-supplement-results.json) are retained. This is independent behaviour QA, not a formal review. No product source, Git index or GitHub data was changed.

## Contract and evidence

[Issue #687](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/687) requires the installer to make its launcher root and existing bounded logs private, validate the same rule as a click, prove native reinstall/launch behaviour and update the guides. The author supplied an explicit immutable corrected handover. Git was clean and both production file hashes matched before and after qualification.

The harness compiled the exact production `Launcher.cs` with the .NET Framework compiler and called its public `InstallerLogRoot.Prepare/Validate` methods. File identity came from an independent Win32 reader. ACLs, byte digests and metadata were observed through native Windows APIs. Deterministic callbacks used the public native checkpoint overload, without modifying product code. Separate native processes exercised real abrupt exits and the public repair CLI.

## Repair and reinstallation

| Area                    | Result                                                                                                                                                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| New/reused roots        | Inherited and explicit extra access removed. Root and all six repaired leaves have protected ACLs with exactly current user, SYSTEM and Administrators full-control allow entries. Native click-time admission passes. |
| Copy semantics          | All six unprivate leaves receive fresh private inodes with identical default-stream bytes, attributes, creation times and write times. The root identity stays fixed.                                                  |
| Idempotence/mixed state | Repeat preparation preserves already-private identities, bytes and ACLs. Mixed private/unprivate fixtures retain or replace identities according to that policy.                                                       |
| Identity refusal        | Existing-as-absent, wrong identity and replaced-root cases refuse without ACL effects.                                                                                                                                 |
| Unsafe entries          | Existing hard links at each of six managed names, directory/reparse leaves, root/parent junctions and file-as-root refuse with target preservation.                                                                    |
| Exclusive leaves        | All six ReadWrite/FileShare.None cases now refuse before root DACL mutation; original bytes, ACLs and identities remain unchanged.                                                                                     |
| Exact scope/parity      | Parent, sibling and protected unmanaged leaf remain unchanged. Later root/log permission broadening is refused by both installer validation and click-time admission.                                                  |

The six bounded names are `GraphGoblin.exe`, `GraphGoblin.exe.json`, `launcher.log`, `launcher.log.1`, `gateway.log` and `gateway.log.1`.

## Alias effects and ACL preservation

The original sharing premise remains disproven: a native control still creates a new hard link while the former security-only handle is held. The corrected design does not rely on that premise.

At the actual `copied` checkpoint, independent QA added outside aliases to all six original files. Preparation then succeeded. Every alias retained the exact original file identity, byte digest, ACL, ordinary attributes, creation time and write time. Every canonical managed name received a different, private inode containing identical bytes. Successful repair left no recovery artifacts.

External aliases retain their original bytes and ACLs, including former broad access. This result qualifies canonical install paths and preserves external alias effects; it does not erase external aliases or retrofit their privacy.

## Crash safety and recovery

| Boundary                                   | Native observation                                                                                                                                                                             |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Exception at `preflight`                   | All original leaf identities/bytes/ACLs and root ACL restored or unchanged; no work artifacts. A later normal preparation succeeds.                                                            |
| Exception at `copied`                      | Exact originals restored/unchanged; private copies cleaned; a later preparation succeeds.                                                                                                      |
| Exception at `original-moved`              | Exact originals restored to canonical names; no work artifacts; a later preparation succeeds.                                                                                                  |
| Unexpected canonical entry during rollback | The injected entry is never overwritten. The exact original `.previous` and a private `.new` are retained. Typed recovery refusal preserves every file/ACL/identity on retry.                  |
| Abrupt process exit after `copied`         | Native child exits 77 at the checkpoint. Original canonical file and its ACL/bytes/identity remain intact; completed private copy remains.                                                     |
| Abrupt process exit after `original-moved` | Native child exits 77 with the canonical name absent. Exact original `.previous` and private `.new` remain.                                                                                    |
| Retry after either abrupt exit             | Public method refuses with `InstallerPrivacyRecovery`; public CLI exits 1, prints no stdout and emits only the fixed recovery guidance. File set, bytes, identities and ACLs remain unchanged. |

Retained originals can still have their former broad ACLs. Failed/interrupted preparation is not a completed privacy installation. The read-only `Validate` method checks actual root/managed-name admission; by the declared contract it ignores recovery artifacts and is not a recovery-clearance signal. `Prepare` supplies the mandatory refusal while any work artifact remains.

These are process-termination and deterministic rollback observations. Power loss, arbitrary interruption during storage I/O and filesystem corruption were not qualified.

## Streams, flags and bounded-copy refusals

All of the following unprivate fixtures refused before root mutation, without changing original identity, ACL or default-stream bytes, and left no work artifacts:

- Alternate data stream: stream contents retained byte-for-byte.
- Native extended attribute: set successfully without privilege. The targeted supplement used independent `NtQueryEaFile` observations before/after and confirmed identical EA bytes.
- Read-only, hidden, system and native sparse-file attributes: flags retained.
- One file larger than 16 MiB, and five individually allowed files totalling 65 MiB: byte-limit refusal with no partial repair.

Compressed, encrypted, cloud-placeholder and arbitrary custom audit SACL preservation were not exercised. No privilege was enabled and no encryption certificate/profile setup was performed. The documented copy policy preserves ordinary default-stream data/basic metadata; it does not claim arbitrary SACL preservation.

## Installer factory, public CLI and docs

The exact `Initialize-InstallerPaths` function was extracted through PowerShell's AST from the hash-bound installer, without running installer top-level. Its real native factory created an already-private stage beneath a broad synthetic parent; its first file passed native admission. The parent ACL and identity stayed unchanged. This proves the bounded factory component, not the entire installer flow.

Native preparation CLI success returns the observed identity; validation CLI success is quiet. Recovery CLI outputs were exact fixed text and carried no synthetic private canary. Only repair/validation modes were executed; no normal launch, gateway or browser was started.

Source readback of the changed CHANGELOG and installation/troubleshooting guide sections matches replacement identities, bounded-copy refusals, retained broad originals and deliberate recovery. Mac qualification remains explicitly with its existing owner. This readback is documentation evidence, not macOS or full installer acceptance.

## Original negatives and isolation

The [original negative packet](history/687-independent-qa-negative-bf419e26.zip) is included unchanged. SHA-256 remains `109dad5b814cf660c3a157907f661c736d1fb6ac92b10dca1b289116f8b4524a`. Its initial setup failures, first behavioural negatives and sharing matrix were not replaced or reclassified as corrected evidence.

All corrected mutations targeted fresh same-user synthetic fixtures. TEMP/TMP were scoped to each fixture before compilation. No owner installation, profile ACL, registration, provider, port, desktop, elevation or persistent OS setting was touched. Native children exited and all handles were disposed; no server or background watcher was started. Private fixture directories and binaries are excluded from this packet.

The corrected [base harness](native-probes.ps1) and [extension](corrected-extension.ps1) are reproducible under native Windows PowerShell with exact source hashes, an explicit packet root and a new fixture output child. The raw folder retains the exact script snapshots for each recorded run. `ProbeFilter` allowed the EA supplement to rerun only the strengthened EA case.

Current CI/coverage, hosted native installer/reinstall/next-launch evidence, formal review/final audit, deployment and macOS qualification remain with the delivery orchestrator. Local QA found no remaining blocker within the exercised corrected contract.
