# Claude 2.1.326 no-query launch qualification (#619)

Qualified on native Windows, 2026-11-29 (capture timestamp 2026-11-30T00:33:47Z).
This records local protocol evidence, not a provider model turn or a general model entitlement
claim. The installed executable reported `2.1.326`, with SHA-256
`44e85ac6d3e36b924a0d631d3f69c13a6907491115d71e97c8eb6160c82b2aed`.

## Input and process boundary

The executable ran hidden, with piped stdio, in an exclusively created empty temporary
directory. Its environment contained only the adapter's operating-system/path/home variables,
`DISABLE_AUTOUPDATER=1` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1`; provider credentials,
provider overrides and API-key variables were absent. No account setting was changed.

The qualification used these exact argument values (the empty setting-sources argument is
significant):

```json
[
  "--safe-mode",
  "--setting-sources",
  "",
  "--strict-mcp-config",
  "--restricted",
  "--tools",
  "Read,Glob,Grep",
  "--permission-mode",
  "dontAsk",
  "--permission-prompts",
  "none",
  "--model",
  "claude-haiku-5-5",
  "--effort",
  "low",
  "--output-format",
  "stream-json",
  "--verbose",
  "--input-format",
  "stream-json",
  "--no-session-persistence",
  "--print"
]
```

Stdin contained these two JSONL records and then EOF:

```jsonl
{"type":"control_request","request_id":"initialize","request":{"subtype":"initialize"}}
{"type":"user","session_id":"","parent_tool_use_id":null,"shouldQuery":false,"message":{"role":"user","content":" "}}
```

`shouldQuery: false` is an actual native input field. Content is exactly one ASCII space
(`U+0020`), with no synthetic/meta flag. No slash command or meaningful prompt is involved. Production
uses the same shape with correlation id `graphgoblin-initialize`; preflight checks both declared
policies, with the adapter's existing catalog model at `low`. Turns omit `shouldQuery`, preserving authored prompt content. They obtain provenance from their own
initialize response, rather than reusing the preflight process's metadata.

## Installed-source route

The executable includes its JavaScript source. Byte offsets below refer to the executable
identified by the hash above, decoded as Latin-1 (one character per byte), and are locating aids
rather than an API across versions:

- At `314948241`, the command-row schema documents `builtin: true` as Claude Code's own
  command; the marker describes the row's exact name, not its aliases. Init skills remain a
  string array, so the adapter correlates names with these marked command rows.
- At `346138950`, native stdin intake builds the queued prompt with
  `shouldQuery: V.shouldQuery`. In generator `Ta`, input processing passes that value to `son`.
- At `344812501`, `Ta` derives its query decision with
  `At = M?.inPlaceOfFirstRequest !== "nothing" && (pt || js && M?.shouldQuery !== false)`.
  The ordinary metadata input takes `pt = false`, so `shouldQuery: false` prevents inference.
- From `344816150`, `Ta` emits its native init through `Ps`/`sa`/`i$t`. It then takes the
  `if (!At)` branch, emits a result containing `duration_api_ms: 0` and `num_turns: 0`, and
  returns. The model-query construction and execution follow that return.
- `i$t` at `333546588` constructs the ordinary `system/init` metadata, including effective
  tools, model, permission mode, account-key source, MCP servers, plugin provenance and skills.

- At `334085098`, `Kr` also rejects ordinary noninteractive whitespace input before query:
  `typeof e === "string" && e !== "" && e.trim() === "" &&
r.options.isNonInteractiveSession && !G && J !== false` returns `shouldQuery: false`.
  Here `G` is the meta flag and `J` is the propagated explicit query choice. Thus the same
  whitespace input is non-inferencing when the explicit field is honored and when it is
  absent. An empty string is excluded from this rejection, and synthetic input becomes meta
  input and bypasses it. Neither is used as a fallback guard.

This is why an initialize control request alone is insufficient: it provides command markers,
but the non-query message is needed to emit the same full init checked by a real turn.
`--max-turns 0` is not used; native code treats only positive max-turn values as limits.

## Observed result and limits

The process exited `0` with zero stderr bytes. The
[sanitized native projection](claude-no-query-2.1.326.json) has SHA-256
`7fd7af7ca15321517b7b717643639802e07d052a844bc06d19fce90f68de59ed`.
It retains protocol identities and zero-use counters, removing account metadata, session UUIDs,
host paths and credential-expiry metadata. It is a projection, not raw stdout.

The init advertised the expected three read-only tools, no MCP servers, three plugins with
matching `builtin` provenance (including `cc-plugin-privacy`), and 17 skills whose exact command
rows were marked `builtin: true`. Its result reported:

- `num_turns: 0`, `duration_api_ms: 0`, `total_cost_usd: 0` and `modelUsage: {}`;
- zero input, output, cache-read, cache-creation and thinking tokens;
- zero web-search/web-fetch requests, no iterations and zero spawned/requested subagents.

The adapter minimum is raised to this source-qualified release before sending no-query input.
Later versions are expected to preserve the native no-query and noninteractive whitespace
semantics; that is protocol trust, not source qualification of every future binary. Rejecting a nonzero result detects a broken
contract and prevents reporting ready; it cannot undo spending if a future CLI ignores the
field and changes empty-input handling. Missing markers, incomplete init, malformed control responses and nonzero or missing
zero-query counters fail closed. The change adds no API, overage or provider fallback.

Reproduce the adapter's non-inferencing readiness boundary from an installed, signed-in native
Windows environment using:

```powershell
pnpm.cmd --filter @graphgoblin/infrastructure exec vitest run src/claude/readiness.test.ts -t 'probes the actual installed native Claude without a model turn'
```

That test creates only disposable probe directories and no persistent native session. Separate
independent QA owns the live inference acceptance and the final reviewed-head evidence.
