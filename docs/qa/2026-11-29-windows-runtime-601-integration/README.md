# Issue 601: mechanical integration evidence

This packet follows the independent QA execution and its append-only publication. It records
integration with target `920cf13e136ca3b4232500a7962a3b060a59f872`, the separately delivered
#615 catalog main update. The local merge is `a873cbc58ceee652fe0d1a275181d53f3da15e6e`.
No #618 source, runtime edit, native/test replay or formal scan is included in this stage.

The [delivery receipt](../../delivery/2026-11-29-601-windows-runtime-integration.md) distinguishes
historical QA source/target from current integration and records the sole CHANGELOG conflict.
`raw/integration-verification.json` verifies unchanged own source/test/doc blobs, exact author
and independent-QA artifact trees, manifest entries and all 65 original QA copies. It preserves
the exact #601 and incoming #615 CHANGELOG insertions. Later preservation verification also
checks each incoming main path other than the intentionally combined CHANGELOG.

The new raw records have their own current preparation times. Original QA/plan/report timestamps
and every original author/diagnosis byte remain unchanged. All original Markdown copies remain
`.md.txt`; only these new reader/receipt pages are formatted.

`raw/mechanical-checks.json` records packet, scoped formatting, generated-doc and diff checks.
No passing mechanical check is a behavioral replay, current-head CI, package coverage or formal
review. The coordinator must independently run `check:qa` before publication. Libsql remains
**INCONCLUSIVE and open under #601**. No push, PR, main merge, installation or deployment occurred.
