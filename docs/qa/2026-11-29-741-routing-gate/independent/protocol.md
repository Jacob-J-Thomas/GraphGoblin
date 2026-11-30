# Independent behavior QA preparation — #741

Status: prepared only; no candidate app or browser has been started. Await exact frozen commit and explicit release of the shared browser window from root.

Acceptance authority: live #741 plus #604 owner comments 7233964909 and 7234586821. Above is preferred when room exists; otherwise Below/current Clamp. F2 overlap is accepted only in its separate crossing fixture. F5 mobile Controls overlap remains deferred. This QA makes no product or visual decision.

Planned execution: create clean detached isolated QA checkout from the exact frozen hash; use project Node 22.23.4 for the full shell; frozen pnpm installation and fresh build; existing Edge through the repository in-memory fake-harness app on ephemeral ports. No owner store, profile, app, port 4747/4748, provider inference, download, or microphone access.

Run the eight focused routing-toolbar repository cases once with one worker and zero retries, independently of the author's report. Add a scratch-only browser observer that creates disposable loops via public API and uses rendered DOM plus trusted mouse/keyboard actions. Observe natural 320 light/dark room, explicit Above and Below after public pans, separate F2 Clamp/covers=true with 63 Remove hit probes, containment, order and wrapping. Inspect screenshots and retain measured boxes, browser identity, served source/build hashes and trace.

Negative controls are artificial DOM probes and are reported separately from ordinary behavior: cover the Remove target with an overlay, then independently shift the toolbar off-pane. The same strict 63-hit and inset observations must reject each, followed by DOM restoration. These are evidence that the independent controls remain sensitive, not evidence of a product defect. Candidate source and repository test bytes remain unchanged.

Preserve earlier hosted failure and head/base control packet in work/qa619-browser-control. Bind its existing manifest, diagnosis and retained artifacts by SHA-256 without rewriting them. Preserve every new failed command, control and screenshot. No automatic retry and no full-suite expansion. Final packet contains immutable qa-report.md.txt and SHA-256 manifest. Review, CI, final audit, owner acceptance and deployment stay separate.
