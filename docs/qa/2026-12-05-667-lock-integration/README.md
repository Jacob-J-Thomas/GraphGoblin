# #667 lock integration QA

The propagated candidate passed **12 selected cases**, with **89 filtered skips** and no retries. The composed source matches the prior merge prediction and retains both #667 diagnostic reporting and the incoming #621 Windows enumeration refusal.

- [Execution results](results.json) list every executed case and distinguish filtered skips.
- [Source binding](binding.json) records the exact head, tree, parents and checked inputs.
- [Independent report](QA.md.txt) states the evidence and its limits.
- [Historical preservation](history-preservation.json) hashes all 52 unchanged prior packet files and preserves the original failures.
- [Manifest](MANIFEST.json) seals this additive packet.

The historical 117/117 and six helper passes were not rerun. The earlier 107/1 oracle failure, original CI failures and unresolved Windows recursive fixture teardown remain visible in the retained evidence. Current full hosted CI is still required. This execution adds no native, browser, container or Mac qualification and consumes no formal scan.

The first seal failed its staged-byte comparison because Git normalized the new attribute file from CRLF to LF. That packet is preserved privately; the attribute file now uses explicit LF, and the packet was resealed without rerunning tests or changing the immutable report.
