# Additional qualification for #846 after review

## Independent provider checks

The independent QA agent `bundled_qa` tested `de8ce864c34eeaf2ab4649e97098cac3b2337ce4`
on Windows x64 with Node 22.23.4 on 2026-12-20. This supplements the
[offline QA](README.md) and the [implementer's provider checks](providers.md).
The implementation and dependency files were identical to those on
`a6e1a764113e5b7c5baef1e7d4fe0c5f5cc04297`. The following command returned no differences.

```sh
git diff --exit-code a6e1a764 de8ce864 -- . ':!docs/qa'
```

Both native CLIs reported a ChatGPT login for the same user. QA used separate
temporary data and working directories, in-memory databases and an otherwise
identical [built API loop](providers.md#built-api-comparison) in each case.
The process had no `GG_CODEX_BINARY`, OpenAI API key or transient desktop Codex session
settings. The sole override was in the control's disposable gateway configuration.

| API run                                      | Observed result                                                                                                                                                                                                                    |
| -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| SDK 0.179.0 with native CLI 0.160.0 override | One Codex session and one turn for `gpt-6.3-astra` at `medium`. HTTP 400 named the model and the ChatGPT account restriction. The non-resumable run reported `HARNESS_TURN_FAILED` with `HARNESS_ARGUMENTS_REJECTED` and no usage. |
| SDK 0.179.0 with bundled CLI 0.179.0         | One Codex session and one turn for `gpt-6.3-astra` at `medium`. The run succeeded with one usage event and one assistant message containing exactly `OK`.                                                                          |

QA checked both versions and login status, injected create, publish and run through
Fastify, waited for idle and read the run, events and thread. With a new empty home,
the bundled CLI's `login status` instead exited 1 with “Not logged in.”

In a dedicated shell for authorized provider tests, QA then ran the
[live suite](../../../packages/adapter-codex/src/live.test.ts) on the default bundle.

```powershell
$env:LIVE = '1'
$env:GG_LIVE_CODEX_ASTRA = '1'
pnpm.cmd --filter @graphgoblin/adapter-codex exec vitest run src/live.test.ts --reporter=verbose --no-color
```

All four cases passed. Preflight was ready and authenticated on 0.179.0. The first reply
was `OK` and the same session recalled `PUMPKIN`. Both turns reported input usage.
Cancellation produced `AbortError` and reduced the two matching processes to zero.
The structured decision selected `ready` with confidence 1.

This verifies one working combination on this login. The run events identify what the
gateway requested. They do not reveal provider-internal routing or other accounts' access.

## Additional compatibility checks by the implementer

- With the updated SDK and a real 0.160.0 native override, `gpt-6-luna` at `low` in a
  read-only sandbox replied `OK` and recalled `HAZELNUT` on resume. Both turns reported
  usage and used the same thread ID. The general CLI version floor remains separate
  from individual model availability.
- On a disposable empty home the built adapter's real 0.179.0 preflight returned
  `state: auth`, `ok: false` and `authenticated: false` with sign-in guidance.
- For each real CLI the built adapter also used a temporary Codex configuration
  pointing only to a local HTTP Responses fixture. The fixture received one unauthenticated
  POST per case and returned status 400. With an envelope containing `type: error`,
  `status: 400` and an `invalid_request_error`, both versions preserved the model-specific
  explanation and reported non-retriable `HARNESS_ARGUMENTS_REJECTED`. With only the inner
  error object under `error`, the original expectation of a structured refusal failed on
  both versions. Both kept the explanation as a non-retriable `HARNESS_TURN_FAILED` without
  HTTP status. The CLI's error shape limits what the adapter can classify. Neither case
  made a second request.
