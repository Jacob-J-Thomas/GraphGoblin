# Independent #614 N1/R1 delta QA

Seven selected bodies passed once at head `3df81dbfcf3e8c56b5b17dc7ea577eba08809df8`.

- [Immutable QA report](REPORT.md.txt)
- [Case accounting](case-accounting.json)
- [Source and build bindings](source-bindings.json)
- [Exact dynamic selection proof](selection-proof.json)
- [Launcher transport negative](launcher-negative.md.txt)
- [Privacy transformation and original hashes](artifact-map.json)

The report is an unchanged privacy-clean original. Other artifacts are individually
labeled as unchanged or privacy-derived in the artifact map. Named placeholders replace
absolute local paths in derived copies; those copies are not raw original streams.

The private Vitest child passed four bodies before its enclosing Python launcher failed
while printing Unicode through cp1252. No passed body was replayed. Only the remaining
three bodies used UTF-8 launcher output, and they passed. Modeled POSIX identity and
uncertain-receipt controls are distinct from observed Node child closes. Real POSIX
qualification and current hosted CI remain coordinator gates. Formal review remains 2/3;
the remaining Astra MAX scan, owner acceptance, merge and deployment are not claimed.
