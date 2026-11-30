# `--create-api-key` cleanup author evidence — November 29, 2026

Part of [#600](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/600), under #645 / #637.

## Scope and admission

The live issue is open and carries `aidlc-ready`, `qa:touched-systems`,
`impl:gpt-6-luna`, and `review:claude-opus-5.5`. The owner’s comment
[7234508282](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/600#issuecomment-7234508282)
approves applying #560’s cleanup policy to `--create-api-key` with controlled-fault tests.
The updated #278 register lists #600 in finite AIDLC-health batch A at priority 0. The
manifest records no native prerequisites and no separate plan; this issue does not select
an architecture or alter #560’s cleanup policy.

The contract is to keep an earlier operation error primary and attach cleanup failures with
the existing tagged error; retain every acquired writer lease after an unconfirmed SQLite
close; and, after close succeeds, attempt the database lease then the data-directory lease
once each. A close-only or lease-release failure fails the command, so the token is printed
only after cleanup settles.

## Author validation

The frozen source candidate is `27f1e91d3588bf9f8d0cd3e738c7d5bee6250267`, parent and
target `920cf13e136ca3b4232500a7962a3b060a59f872`. The checkout is
`G:\ggq\gg-600\GraphGoblin`, branch `codex/600-api-key-cleanup`. GitHub’s merge-commit
verification was reported valid by the coordinator; this isolated clone lacks the public
key needed for local `git verify-commit`, which therefore could not check the signature.

Use the project Node runtime 22.23.4 and pnpm 12.8.1. The focused source tests ran against
real disposable SQLite handles and lock files, with close and lease-release failures injected
at their public methods. The close fault is reported after the fixture closes the real handle;
the application must still treat that close as unconfirmed. The log
[`author-vitest-output.txt`](author-vitest-output.txt) records both the five cleanup cases and
the existing API-key CLI regressions: **17/17 tests passed**.

Other author checks passed: API typecheck, API build, scoped ESLint for both changed TypeScript
files, Prettier for all changed source/docs, and `git diff --check`. An initial command setup
left Node 23.10.0 first on `PATH`; pnpm rejected it with `ERR_PNPM_BAD_RUNTIME_VERSION` before
any check ran. The shell was corrected to Node 22.23.4 and no runtime-policy bypass was used.

## Gate status

Independent QA `qa_600` is dispatched against the frozen source candidate; its result is
pending and is not claimed here. Actual Claude Opus 5.5 review, fresh Astra MAX audit, and
current CI are pending. Formal scans used: **0 of 3**. No PR, push, merge, deployment, owner
acceptance, installation, or owner-store change was performed. The source hash and file
bindings plus the author run summary are recorded in [`author-validation.json`](author-validation.json).
