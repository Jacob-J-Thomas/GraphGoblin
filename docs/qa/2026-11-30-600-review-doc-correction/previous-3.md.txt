# `--create-api-key` cleanup diagnostic fix — November 29, 2026

Follow-up for [#600](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/600), implementing
the escaped cleanup-detail rendering already required by #560 and ADR-0091.

## Correction

Independent QA found that a physical `--create-api-key` migration failure followed by a SQLite
close fault retained both writer leases, but the CLI printed U+0085, U+2028 and U+2029 from the
retained paths directly. This candidate reuses the existing `escapeDisplayControls` policy for
both startup and key-creation cleanup output. The CLI keeps its ordinary primary message, puts
the closed cleanup labels, vetted codes and retained paths on a second escaped line, and never
prints secondary error messages.

The implementation commit is `bb447fcfd8153a06bd8b30489b2037a7a99b2eea`, parent
`1770523a70813d06fd44c6880b4b2ca7f8e12158`. It only changes key-creation output, shares the
existing display escaping helper from the API-private cleanup module, and leaves startup output
unchanged.

## Author checks

- The new CLI regression injected a migration failure plus a close fault using a disposable
  store path containing U+0085/U+2028 and U+2029. It passed **1/1**, confirmed exit code 1,
  no stdout token, escaped retained paths, no secondary close message, and both leases retained.
- Existing `serve-failure-output.test.ts` passed **25/25**, exercising the shared escape policy
  and unchanged startup formatting.
- Node 22.23.4 / pnpm 12.8.1 API typecheck and build, scoped ESLint, Prettier, and
  `git diff --check` passed. No broad suite or coverage run was performed.

The two focused test logs are retained here; [`author-validation.json`](author-validation.json)
binds the source blobs and log hashes. The original independent QA failure remains sealed and
unchanged at `work/qa600-execution/sealed-packet-01/report.md.txt` (SHA-256
`cd81782242bf140f743696b4bbe20978641376fd32beb2fcca233fd0f9b200ba`), with the original QA
archive SHA-256 `bbe183f97a1d80013bf84fc6af619f37ea4a8d57352f95d11763c0e67d4181c8`.

## Pending gates

Independent QA’s targeted rerun on this candidate and exact-head CI are pending. Actual Claude
review and fresh Astra MAX audit are pending; formal scans remain **0 of 3**. No push, PR update,
merge, deployment, or owner acceptance was performed by this worker.
