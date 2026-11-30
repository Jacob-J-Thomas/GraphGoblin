# Issue 601: independent QA and current-main integration

This is a current mechanical delivery receipt, prepared after the independent QA execution. It
does not change the original report's target or timestamps and records no new behavioral test,
formal scan, CI pass, merge approval, owner acceptance or deployment.

## Source and integration

| Role                                   | Immutable reference                        |
| -------------------------------------- | ------------------------------------------ |
| Authored and QA-executed source        | `418e6f81373de4af7bf3b0aec25191279ee5b1b8` |
| Original QA target                     | `c910c30f1cc91b7c52915bc4c25d9e45d4853fa4` |
| Author evidence successor              | `c79f6531353186ec70fc5a0161b72d1c7d3ef11d` |
| Append-only independent QA publication | `72f7c464d60065666561d55cb3ac030eb2f55128` |
| Incoming current-main snapshot         | `920cf13e136ca3b4232500a7962a3b060a59f872` |
| Local integration merge                | `a873cbc58ceee652fe0d1a275181d53f3da15e6e` |

The incoming main update is the separately delivered #615 catalog change. It is distinct from
the #601 QA execution. No #618 source was integrated. No runtime or test source was edited during this
publication step. Relative to the incoming target, the authored WMI/history change remains the
same six source/test/doc paths.

The only merge conflict was `CHANGELOG.md`. Resolution retained the exact 522-byte #601 insertion
and exact 957-byte incoming #615 insertion above their unchanged common tail. Their SHA-256 values
are `0608b66e5b8095fbe9ed0dbacde248ca0b99abdf4949219acc41cf44327eaac9` and
`2b617af265853373d737ddf6f46b56026a7f678bf5e23c807f0594b5e4a3875e`. Neither entry was reworded.

The fresh verification receipt records the exact unchanged blobs for the three authored
runtime/test paths and both numbered docs. It also verifies the unchanged author-packet tree,
the unchanged newly published QA tree, all 42 author-manifest entries, all 70 independent
publication-manifest entries and all 65 copied QA originals. Incoming main artifacts are
preserved separately; source compatibility is not a replay of behavioral acceptance.

## Independent QA and retained originals

The [independent QA publication](../qa/2026-11-29-windows-runtime-601-independent/README.md)
retains 28 frozen-plan files and 37 execution files. Original checksum lists verify 27 and 36
entries respectively. Every copied Markdown file has a `.md.txt` name with identical bytes;
the explicit copy mapping retains all original names and hashes. The sealed fixture ZIP is
opaque archived evidence. No live fixture, junction or symlink was copied or extracted.

The independent result is PASS for the bounded WMI/history slice at the unchanged source:
41 identity/ownership scenarios and three history scenarios passed. One focused test passed,
with 24 omitted by its name filter. The original QA manifest and report remain sealed at their
historical times; the plan preceded candidate access. All author and diagnosis originals are
unchanged.

Libsql remains **INCONCLUSIVE and open under #601**. The admitted change introduces no dependency
or worker-architecture choice. Refer to this delivery as **Part of #601**, without a closing
keyword. Missing app-versus-test proof is not a new owner decision or permission to select a fix.

## Checks and remaining gates

This mechanical stage runs only packet, scoped formatting, generated-doc and diff checks. It
performs no install/build of the API, native/test replay, coverage run or formal scan. The
generated-doc gate may rebuild its unchanged contracts prerequisite as the repository command
requires. Results and preservation bindings are retained in the
[integration packet](../qa/2026-11-29-windows-runtime-601-integration/README.md).

Scoped formatting, generated docs, `check:qa --base 920cf13e136ca3b4232500a7962a3b060a59f872`
and the diff whitespace check passed. Preservation additionally confirmed all 79 incoming main
paths other than the intentionally combined CHANGELOG against their target blobs. These are
current mechanical results; they do not extend the historical QA execution to new behavior.

The coordinator must independently run `check:qa` before publication. Actual opposite-family
review, the existing final-audit/coordinator route, exact-head/current-target CI and unchanged
package coverage thresholds remain required. This stage neither resets nor spends a formal
review scan. No push, PR, main merge, installation, owner-store change or deployment occurred.
