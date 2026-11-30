# Archived diagram evidence linkage (#642)

CI run [46352853423](https://github.com/Jacob-J-Thomas/GraphGoblin/actions/runs/46352853423), Repository checks job 141630081813, failed at `pnpm check:diagrams` for publication head `4f989cc97712508072364c16f6ee87c595dc166b`. Four archived evidence diagrams were valid files but had no Markdown link after publication. The earlier source-only diagram check did not cover these subsequently added archive files. This is a real publication-gate failure, retained separately from the prior intentionally cancelled run.

The four originals are now explicitly indexed:

- [Diagram before text synchronization](../642-diagram-application/before-docs__diagrams__06-aidlc-delivery.drawio.svg).
- [Native candidate export](../642-diagram-application/render/candidate-export.drawio.svg).
- [Independent QA candidate snapshot](../qa642/candidate.drawio.svg).
- [Independent QA target snapshot](../qa642/target.drawio.svg).

These are historical evidence snapshots, not competing current policy diagrams. Their exact bytes and both existing packet manifests remain unchanged. The [current delivery diagram](../../../diagrams/06-aidlc-delivery.drawio.svg) remains the maintained source.

The [original connector result](original-job-tool-result.json) retains the exact decoded GitHub log string; [decoded log](original-decoded-job.log) is its UTF-8 byte representation without newline rewriting. The original failure is not replaced by a later pass. `manifest.json` binds these artifacts, the prior packet files and all eight source-document hashes.

This coordinator correction adds only evidence reading links and retained failure receipts. It changes no authored policy, diagram, runtime, test or CI gate. Formal scans remain 0/3; routed review and fresh final audit start only after current CI passes. Owner reviews and deployment remain separate.
