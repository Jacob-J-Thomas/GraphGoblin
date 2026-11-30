# #642 decision-index correction supplement

This is append-only evidence for coordinator finding **C642-2**, corrected source
`268d3df048f88c54ea0cd4fdfd93f513f006ead3` against target
`c910c30f1cc91b7c52915bc4c25d9e45d4853fa4`. The actual author corrected the
ADR-0083 decision-index paragraph so it agrees with the approved Swift-policy
amendment. No product, runtime, test, coverage configuration or other source
change is made by this evidence publication.

## Dated evidence and source binding

The [outer packet](../README.md) remains immutable dated evidence published at
`b97f33bb6053babea9c2147292f8b022d46aea76`; its manifest records source
`b68c7a10bc066da72c26b53f718a3680dd12c079`. Its original 162-artifact manifest
SHA-256 remains
`38afba2cdc96061217169797a0e8180805c3f38a40ad8faeccc5f60cbcf499ba`.
[Predecessor verification](predecessor-verification.json) rehashes all 162
listed files plus the manifest itself and confirms identical Git blobs at the
dated publication and corrected source. The original negative QA and later v2
PASS remain historical outcomes with their original bytes.

[Source bindings](source-binding.json) record the current eight source-document
Git blobs, byte counts and SHA-256 values. This supplement changes none of them.
Its new manifest is independent of the unchanged outer manifest.

## Actual author, application and independent QA3

- [Author input](author-inputs/author642-index-followup-packet.txt), its manifest
  and [actual Claude native files](author-native-4/implementation.md.txt) preserve
  the fourth bounded implementation generation. It is an implementation
  follow-up, not a formal review scan.
- [Mechanical application](642-index-application/receipt.json) preserves the exact
  native diff, application checks, formatting and commit result. The author's
  original validation-limit wording remains unchanged; the receipt identifies
  its abbreviated identifier and binds the actual application to the parent.
- [Independent QA3](qa642-v3/REPORT.md.txt), by `qa_642` using GPT-6.1 Sol xhigh,
  returned **PASS** for the exact corrected source and target above. Its manifest
  lists 14 artifacts; both that manifest and its hash sidecar are also retained.
  Report SHA-256:
  `5641258d3a995db62802560028954766a867a698c2ee9a5b0f1e7168934eea66`.
  QA manifest SHA-256:
  `90faa7580dd37d634798e566d9c739215da99b3a43244f09bb37eaf179f2f6d6`.

All 43 copied originals retain their bytes. [Copy mapping](copy-mapping.json)
records their original paths and published names; original Markdown uses
`.md.txt`. Packet-local attributes preserve opaque files, while this reading
note is formatted before sealing. No old report or packet was overwritten.

## Gate limits

The coordinator's [finalized cancellation receipt](obsolete-ci-cancellation.json)
binds CI run `46350306747`, attempt 1, to obsolete head
`b97f33bb6053babea9c2147292f8b022d46aea76`. Its overall conclusion is **cancelled**.
Template image succeeded; Windows launcher, Coverage, Repository checks, macOS
launcher and Browser were cancelled. Aggregate Gates failed because required jobs
were cancelled. These statuses establish no all-green or product-failure verdict;
no new CI has run for the corrected candidate. Current CI, routed formal review,
exact-head final sign-off,
owner reviews, merge and deployment remain separate. This supplement adds no
formal review or QA execution and grants no merge, owner acceptance or
deployment approval.
