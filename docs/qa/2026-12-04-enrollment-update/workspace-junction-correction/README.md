# Copied workspace dependency correction for #710

The third hosted Windows run isolates a copied-checkout dependency fault. The helper, its known
relative modules, generated assets and package manifests have identical source/copy hashes.
Contracts and infrastructure resolve in the original API dependency directory but are absent
through its junction in the copy; `zod` still resolves to the same physical target. The inherited
`NODE_PATH` correctly prevented the optional reproduction from executing. Its guard is unchanged.

The update fixture now creates absolute junctions for the six workspace packages needed by API
enrollment and gateway startup: adapter-codex, adapter-jev, contracts, domain, engine and
infrastructure. These restore the `packages/*` paths traversed by pnpm's relative workspace links.
Before compiling or enrolling, it asserts every new junction's exact physical target and identical
source/copy resolution for those six dependencies and `zod`, through API-local or root-hoisted
dependency directories. Cleanup unlinks only the exact disposable junctions it created.

One filesystem-only test passed in a private HOME/AppData/temp environment. It exercises both
dependency layouts, verifies target equality and confirms cleanup preserves source sentinel files.
The local package links are absolute junctions; this test establishes construction, lookup and
cleanup, while the hosted observation supplies evidence about relative workspace traversal.
Syntax, focused lint, formatting and whitespace checks passed. No native launcher, real API,
provider, port, full suite or owner setting was exercised. Hosted/native retesting remains pending.

The previous diagnostic packet is retained unchanged. `manifest.json` seals this additive packet,
the acceptance source and the raw/sanitized proof-log relationship.
