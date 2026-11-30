# Independent API-key cleanup QA — #600

This additive publication keeps the original QA failure and the independent correction result as separate records. Neither report or packet is rewritten.

| Run                                 | Source                                     | Target                                     | Result                                                         |
| ----------------------------------- | ------------------------------------------ | ------------------------------------------ | -------------------------------------------------------------- |
| [QA1 original](qa1/report.md.txt)   | `27f1e91d3588bf9f8d0cd3e738c7d5bee6250267` | `920cf13e136ca3b4232500a7962a3b060a59f872` | FAIL: 45/46 cases, 224/226 assertions, plus 11 evidence checks |
| [QA2 correction](qa2/report.md.txt) | `bb447fcfd8153a06bd8b30489b2037a7a99b2eea` | `920cf13e136ca3b4232500a7962a3b060a59f872` | PASS for the bounded correction: 14 cases and 64 assertions    |

QA2 does not retroactively change QA1's FAIL. The original C15 failure showed legal retained-path U+0085, U+2028 and U+2029 characters printed raw by the physical CLI. QA2 repeated the fault path and confirmed the CLI now renders those characters as literal `\u0085`, `\u2028` and `\u2029`, exits with code 1, prints no inserted token, and retains the leases when database close fails.

## Source and build binding

QA2 tested source `bb447fcfd8153a06bd8b30489b2037a7a99b2eea`, against base `920cf13e136ca3b4232500a7962a3b060a59f872`. Its source bindings are recorded in [source-mapping.json](qa2/source-mapping.json):

| Path                                          | Git blob                                   | SHA-256                                                            |
| --------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------ |
| `apps/api/src/create-api-key.ts`              | `6b4b947089b644c7f21cbd68e1e9830be90b0730` | `0604cf07a65d292cf4cfee1f6155c46ebc44d6885a2db27536e234a673de64c0` |
| `apps/api/src/create-api-key-cleanup.test.ts` | `35f319c8ac78dce4d89d550a9b5e1b10d41c3312` | `b4c07b16f09e1c51f52fd664c45469126a80d69ac46f6e1d472d8b1a5b6833ac` |
| `apps/api/src/startup-cleanup.ts`             | `46cb8f6a827d5fcbc75b63b9867594aea7c90d56` | `b363246a96f3856b1fb9e24b67fe63f80b06f6da5fc915a905bc691b3555f7f0` |
| `apps/api/src/serve.ts`                       | `b04be3e05a564ea831b8d6a19d866299cb15984c` | `e9306888c92e073aa72ddb3c607886e430eb3c7a0136a2405e8c6a73d8cc647e` |

The current evidence head `4190a06d772066b72129e6c6a751375af994c5e8` differs from tested source `bb447...` only in five files under the earlier `docs/qa/2026-11-29-600-cli-cleanup-diagnostic-fix/` supplement. That supports production-source equivalence; QA2 did not separately build the successor or run exact-head full CI.

QA2 used project Node v22.23.4 (binary SHA-256 `dccc52de28d8df2ee22d2062424f8c563070d95d8ad70c54c4bf01d590dec14f`). The offline frozen-lockfile install passed, and the independent API build passed seven tasks with zero cache hits. No blanket suite or package-coverage run was repeated. The initial relative-path build-wrapper attempt failed before any build and is retained; a later absolute-path invocation built successfully. The first strict compiler-state comparison also failed; its raw evidence and the bounded `tsBuildInfoFile` disposition are preserved in the QA2 packet.

## Preserved packets and remaining gates

The [QA1 sealed packet](qa1/sealed-packet.zip) retains 424 manifested files, including the original negative observations and harness-preparation failures. Its report SHA-256 is `cd81782242bf140f743696b4bbe20978641376fd32beb2fcca233fd0f9b200ba`; manifest SHA-256 is `6e597b527f760a5c584f9e85940835f668a525b26d809fb2b7e5d6121a9d4c9f`; ZIP SHA-256 is `bbe183f97a1d80013bf84fc6af619f37ea4a8d57352f95d11763c0e67d4181c8`. [QA1 root verification](qa1/root-verification.json) records its independent archive check.

The [QA2 sealed packet](qa2/sealed-packet.zip) contains 117 manifest-listed files plus bundled `manifest.json` and `manifest.sha256`; `report.md.txt` is a separate, hash-matched copy. [QA2 root verification](qa2/root-verification.json) records source-copy equality and archive checks. [Source mapping](qa2/source-mapping.json) links the packet inputs to their original locations and source commits. The outer [publication manifest](publication-manifest.json) hashes this reader README and the included evidence files. Packet bytes are retained under the local `-text -whitespace` attributes.

The correction QA is limited to the behaviors described in its report. Exact-head full CI and package coverage, actual Claude review, final Astra audit, signed merge, owner acceptance, and deployment are separate gates and are not asserted here.
