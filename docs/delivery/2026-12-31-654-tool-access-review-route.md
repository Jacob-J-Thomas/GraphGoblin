# #654 tool access and harness fallback review route

Part of [#654](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/654). This note records the
owner's delivery direction of 2026-12-31 for
[#713](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/713),
[#714](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/714),
[#715](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/715),
[#716](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/716) and
[#906](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/906). It is a process record under
[docs/15](../15-issue-workflow.md#decision-registers); the architecture decisions are
[ADR-0096](../decisions/ADR-0096-proposed-harness-capability-policy.md) and
[ADR-0100](../decisions/ADR-0100-harness-fallback-for-inference-steps.md).

## Scope

- PR A: #713 (contract), #714 (Codex), #715 (Claude) and #906 (harness fallback), covering the
  contracts, domain, engine, both adapters, the API and the documentation.
- PR B: #716, the web controls for tool access, the gateway MCP server registry and fallback
  entries.

## Owner direction (2026-12-31)

- Claude implements.
- An independent Claude reviewer and a separately named QA agent replace the opposite-family
  (OpenAI) review that [model routing](../15-issue-workflow.md#model-routing) would assign and the
  final audit, because Codex is usage-limited until 2027-01-05. The direction applies to this
  delivery while Codex is unavailable.
- The [capped review route](../15-issue-workflow.md#capped-review-route) is unchanged: at most three
  formal reviews per pull request, a new head or reviewer never resets the count, and QA stays
  outside the cap.
- CI, the guarded signed merge and the gateway deployment remain separate gates for each pull
  request.

Review, QA and CI results are recorded on the pull requests and their QA packets, not here.
