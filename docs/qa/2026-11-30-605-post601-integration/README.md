# #605 integration after #601 delivery

Signed main `6bcd978bfe39a28f8c4c089d694ea9e2c2985883` was integrated into the fixture-writer candidate `52faebb4b81f0c042dcbfca733206bab8ecd5a3e`. [The exact preservation proof](proof.json) records every candidate and incoming Git blob check. Both shared documents retain the full incoming text plus the exact #605 insertion. The qualified fixture source, configuration and prior immutable evidence are unchanged.

Actual Claude opposite-family scan 1/3 was dispatched at the preceding head/target with passing CI run 46365598368; that source-bound review and CI remain historical for this target movement. The complete independent QA, including negative mutations and limitations, remains in [the independent packet](../2026-11-30-605-independent/README.md). New current-head/current-target CI and a fresh Astra MAX final audit remain required. This mechanical integration is not a new test run, review verdict, merge, owner acceptance or deployment.

The coordinator initially rejected the unchanged auto-merged testing document because a Python read used the Windows default encoding rather than UTF-8. Two failed verification attempts and the disproven insertion-order hypothesis are retained. Explicit UTF-8 restored the original strict byte-derived reconstruction check; no source test or acceptance criterion changed.
