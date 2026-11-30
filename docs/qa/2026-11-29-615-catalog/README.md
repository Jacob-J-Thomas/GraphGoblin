# Independent catalog QA for #615

Independent agent `qa_619` (GPT-6.1 Sol, xhigh) verified candidate
`092edf8ba1d2aa35d8ee639ec2a3ac9b04888409` through the built public SQLite exports.
It was separate from the implementer and code reviewer. No provider inference,
owner-store change or installation was performed.

All four cases passed: fresh defaults, reopen preservation, adding missing new
models to an existing store, and the exact manual correction SQL with negative
controls. The candidate-only defaults and compiled-file hashes bind the result
to the tested implementation; this is not a provider-effective availability claim.

- [Original QA report](qa-report.md.txt)
- [Public-interface driver](catalog-qa.mjs)
- [Raw observations](catalog-qa-evidence.json)
- [Executed-artifact binding](compiled-binding.json)
- [SHA-256 manifest](manifest.json)

Raw files retain their original bytes, including line endings. The driver is the
recorded candidate-bound recipe; it names its original isolated checkout and
refuses a different commit. Full repository checks, CI, opposite-family review
and final audit are separate gates recorded in the delivery ledger and PR.
