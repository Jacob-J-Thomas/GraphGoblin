# #642 documentation close-out evidence

The approved changes make the three-total-scan review cap and decision-register
scope explicit, remove the separate Swift branch-outcome policy obligation,
record the presumed shared UI conventions, and state the agent-first/MCP
authoring model while retaining Goblin's full consumer and power-user scope.
Necessary current-guide and delivery-diagram wording is synchronized. Existing
diagram geometry, style and edge endpoints are unchanged; owner reviews remain
separate. No runtime, test threshold, dependency or owner environment changes.

## Source and actual roles

- Target: `c910c30f1cc91b7c52915bc4c25d9e45d4853fa4`.
- Frozen accepted source: `b68c7a10bc066da72c26b53f718a3680dd12c079`.
- Actual implementation author: Claude Opus 5.5, xhigh, through three bounded
  complete-source native CLI generations. `author-inputs/` and `author-native-*/`
  preserve the complete requests, inputs, native events, results and reports.
  These are implementation iterations, not formal review scans.
- Coordinator work was mechanical application of the native response patches,
  literal text replacements and one factual diagram date/base annotation.
  Application, commands, hashes and exact source preservation are retained in
  `642-application/`, `642-diagram-application/` and `642-policy-application/`.
- Independent QA: `qa_642`, GPT-6.1 Sol xhigh, with a plan frozen before candidate
  inspection. `qa642/` is the original FAIL at `4ed25bca`; `qa642-v2/` is the
  bounded recheck of the actual-author doc10 correction at `b68c7a10`.

## Results and retained failures

The first QA found current doc10 still required the separate Swift branch tests
removed from ADR-0083 and AGENTS. The actual author corrected only that policy
paragraph. The bounded independent recheck passed; all prior six document blobs
and original QA evidence stayed identical. Diagram/model consistency, independent
rendering, source extent, policy scenarios and scoped checks are recorded in the
original report and remain bound to those unchanged bytes.

The first carrier-CRLF patch failed apply-check. The exact native LF response
then applied without wording changes or recount; both artifacts remain. QA's
initial console print failed on Windows cp1252; its raw output was only in the
tool transcript, not separately saved. The v2 limitation addendum states that
gap explicitly. A later successful diagnostic does not erase the failed attempt.

The PNG checks render the editable draw.io model. Separate exact comparisons
verify model versus committed visible labels and geometry; they are not GitHub
browser rendering or owner diagram approval. Full current CI, the routed
opposite-family review and fresh Astra MAX signed final audit remain separate
delivery gates. Formal scans used at this publication: **0/3**.

## Artifact integrity

All copied originals retain their bytes. Immutable Markdown is published as
`.md.txt`; `copy-mapping.json` maps original paths to published names so inner
manifests remain independently verifiable. Packet-local attributes prevent Git
normalization of opaque evidence. The outer manifest hashes every packet file
other than itself. Reader-facing Markdown is formatted before sealing.

Engineering delivery is not yet merged. Owner acceptance, including #624's
diagram review, remains distinct. No deployment, owner-store upgrade, native
Mac qualification or provider configuration change occurred.
