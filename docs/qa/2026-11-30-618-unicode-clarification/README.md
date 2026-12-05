# #618 Unicode fixture clarification

The [independent clarification](encoding-clarification-original.md.txt) narrows the existing C07 path evidence. Sealed runtime records show the actual component `C07 special [q] ' caf� & $`, containing **U+FFFD**. Its native move, same-identity record, link count and releases remain observed. The intended accented **U+00E9** case is **not established**. The existing report's generic non-ASCII description is supported specifically by the observed replacement character.

Root's strict UTF-8 review-packet reader found raw byte `E9` at offset23262 in the sealed corrected QA driver; the original driver had `C3 A9`. The [observations](observations.json) distinguish those source bytes from actual worker/native-helper/final-inventory paths. No original artifact, candidate source, test expectation or prior verdict was changed, and no native command or test was rerun.

The sealed ZIP retains all six original addendum files, including its immutable manifest/checksum and byte excerpt. Root verified all four manifest members and every archive payload. All171 original corrective execution files remain unchanged. This adds a qualification limit for the required second Claude review and final audit; formal scans remain1/3 and current CI is still required. It implies no owner acceptance or deployment.
