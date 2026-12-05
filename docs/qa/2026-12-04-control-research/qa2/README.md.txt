# Independent QA correction recheck for #712

**PASS for the bounded correction** at candidate `fb63997a0d20990dadcda8bba98ba25c6a47f5cb`, checked 2026-12-04 by `qa_tools_research`. Finding `Q-SOURCE-CLAUDE-SKILLS` is resolved. This is independent QA, outside the adversarial review budget; it adopts no replacement policy.

## Corrected source coverage

The matrix, README and proposed ADR now identify Claude's documented name-based `skillOverrides` selector, all four visibility states and the omitted default. They retain the distinction between non-plugin and plugin skills, source-dependent alias behavior, managed precedence and session settings input. Installed enforcement, safe-mode interaction and reload/resume behavior remain explicitly unqualified.

The recheck used the [official skills reference](https://code.claude.com/docs/en/skills#override-skill-visibility-from-settings), [settings precedence](https://code.claude.com/docs/en/settings#settings-precedence) and [CLI reference](https://code.claude.com/docs/en/cli-reference). The source-coverage control now [passes](source-coverage-result.json); the public source hash is unchanged from the first QA run. No new CLI, model, provider account, authentication, tool or owner-settings operation ran. Public documentation GETs are the only network operations in this recheck.

## Executed checks

| Check                           | Result     | Evidence                                                                                                                                                           |
| ------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Corrected author suite          | 34/34 pass | [TAP](author-rerun.tap.txt)                                                                                                                                          |
| Independent static controls     | 45/45 pass | [Tests](independent-static.test.mjs), [TAP](independent-static.tap.txt)                                                                                                 |
| Targeted correction controls    | 8/8 pass   | [Tests](correction-targeted.test.mjs), [TAP](correction-targeted.tap.txt)                                                                                               |
| Primary-source completeness     | 1/1 pass   | [Control](source-coverage.mjs), [result](source-coverage-result.json)                                                                                                  |

All **88/88 executed checks pass**. The correction changes documentation and research evidence only; the other 21 matrix rows are unchanged. The collector, interpreter, fixtures, original installed capture, pinned configuration projection and original author output remain byte-identical. The original verification manifest is preserved separately. The entire original independent QA packet still matches its sealed manifest, whose SHA-256 is `3bf43448482c4d796cf8ec9ffcd4dfa52918dfcae3a57f43aaaf2b9dc112b520`.

The earlier 11 native/guard/schema checks are carried-forward evidence on unchanged inputs, not rerun or counted among these 88 checks. No further native collection is warranted by this documentation correction. The repository remains clean at the exact corrected candidate. ADR-0096 remains proposed and accepted ADRs remain active. CI, opposite-family review, final audit and owner decisions remain coordinator gates.

## Reproduction and integrity

From the corrected candidate root, use Node 22.23.4 to run the retained author suite, `node --test <packet>/independent-static.test.mjs`, `node --test <packet>/correction-targeted.test.mjs` and `node <packet>/source-coverage.mjs`. The targeted test defaults to the original sibling `../qa/packet`; set `QA_ORIGINAL_PACKET` to its retained location when reproducing elsewhere. The source control performs one unauthenticated public documentation GET.

[Results](results.json) bind the corrected candidate, correction file hashes and dispositions. `SHA256SUMS.json` seals every file in this packet except itself. This packet has no machine paths or private data; the first packet remains unchanged.
