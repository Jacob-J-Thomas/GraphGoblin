# Independent #707 touched-systems QA

**Disposition: nonpassing — confirmed repeated-hold live-status defect.** Candidate `83a4a18ba035955b5b13121ff57dc73ab57956ad`, tree `21cfc47364c852aa9e7fcc32907d4ca4b4d5a29f`, base `4c37c4cb5fc7d73a89830bdaa06bfc8c4f44e93a`.

The focused components and independent native behavior passed. After the original Edge bootstrap failures, the coordinator authorized the existing project-pinned Chromium headless shell. It rendered both actual served surfaces against an independently authored real gateway. Both repeated-hold cases failed: a new native failure hold UUID produced no new mutation in the original watching client's live-status region. This is confirmed DOM evidence; no actual assistive-technology announcement was observed.

Pinned continuation: Playwright 1.63.0, `chromium-headless-shell` revision 1243, Chromium 153.0.8010.12. The existing executable matched SHA-256 `addfa79abb060e1e514e155ed745d4bf96140bca402735958bb4e223aea0b98c`. No browser download, channel override, owner profile or host setting change was used. This establishes Chromium engine behavior, not installed Edge/PWA or native platform qualification. The sealed v1 checkpoint remains unchanged.

## Executed evidence

| Check                                     | Result                                                           | Evidence tier                                                                               |
| ----------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Chat contracts                            | 10/10 pass                                                       | Existing component tests, independently executed                                            |
| SQLite chat                               | 37/37 pass                                                       | Existing persistence tests, independently executed                                          |
| API chat, service and queue               | 58/58 pass                                                       | Existing integration/component tests, independently executed                                |
| Shared surface, controller and transport  | 225/225 pass                                                     | Existing component tests: surface 128, controller 84, client 13                             |
| Native API qualification                  | 5/5 scenario groups pass                                         | Independently authored real HTTP/API, SQLite and native Script subprocesses; fake inference |
| Owner live two-client controls            | Pass: keyboard, Remove focus, Stop/hold, reload, remote Continue | Actual served owner UI and independent real gateway; no queue response mocks                |
| Goblin live held queue / remote Continue  | Observed during Q13; broader controls remain incomplete          | Actual served Goblin UI with two clients and independent real gateway                       |
| Repeated remote Continue / failure status | 2/2 fail                                                         | Both surfaces: later hold UUID, identical status text, zero status DOM mutations            |
| Responsive enlarged-draft flow            | Incomplete                                                       | Later fixture setup injected API activity after the client became idle and timed out        |

Total focused components: **330/330**. This is not full regression or full coverage. Full hosted gates remain required; no full coverage rerun was attempted here.

Generated OpenAPI/client artifacts were supplied and hash-verified. An independent generated-contract comparison or SDK round-trip was not executed and remains an explicit coverage gap.

The native scenario verifies truthful pending/removed receipts, FIFO, one active turn, duplicate/conflicting identities, audience refusal, individual removal and tombstones, Stop hold, independent conversation progress, restart persistence, duplicate Continue, stale Stop and stale Continue, failure hold generations, a lost pending acknowledgement and a crash after a completed native Script effect. The same native run recovers with `SCRIPT_OUTCOME_UNCERTAIN`; its effect is not replayed. Accepted synthetic WAV/caption input retains its medium and content through Stop, restart and a controlled clock advance beyond its original upload expiry, then executes once. See [native-api-observations.json](../../native-api-observations.json) and [api-qualification.mjs](../../api-qualification.mjs).

Existing focused tests additionally cover admission/removal races, queued-actor/device revocation, quota changes before dispatch, independent native runs of the same loop, scheduled work, voice finalization, uncertain acknowledgements, conversation switching and controller recovery. These are supporting component/integration evidence, not a substitute for the uncompleted served-client check.

## Repeated queue hold announcements — confirmed Q13

The current `ChatSurface` effect depends on the hold UUID but sets a fixed status string. In both actual served surfaces, another client continued the queue and the next native Script failed before a successful reply. The original watcher received the later hold and correctly showed the retained unsent survivor, but its live-status region kept the original string and recorded zero mutations. The acting client's local `Queue continued` message does not change the other client's status. The prior `@eslint-react/set-state-in-effect` warning remains author evidence; the independent defect is the observed missing status DOM event. No actual assistive technology was used.

[independent-queue.spec.mjs](independent-queue.spec.mjs) executed with zero retries and failed only its final status-mutation assertion in both cases. It accepts the runner's `browser` fixture, starts its own native disposable gateway and guards media before product pages. [repeated-hold-observations.json](../../repeated-hold-observations.json) records the hold-generation change, identical before/after text, empty mutation arrays and zero enumeration/capture/display counters on all four product pages. The [owner screenshot](../../screenshots/owner-remote-failure.png) and [Goblin screenshot](../../screenshots/goblin-remote-failure.png) show truthful held input and Continue controls. Exact executed script bytes are retained in `as-run/`; current top-level comments were updated after execution.

To recheck a corrected immutable candidate, use [run-pinned-browser.mjs](../../run-pinned-browser.mjs) and [playwright.queue.config.mjs](../../as-run-v3/playwright.queue.config.mjs), explicit isolated roots and the verified existing executable/cache. Preserve the shared slot, media guards, zero retries and original failure evidence. The spec requires a fresh status mutation; it makes no screen-reader announcement claim. No production correction was made by QA.

No new independent controller unit spec was executed. Supporting assertions are in the candidate's `apps/web/src/chat/controller.test.ts` (84 passed), `ChatSurface.test.tsx` (128 passed) and `client.test.ts` (13 passed). The independent executable assertions are the native driver and the standalone served-browser driver, not those authored product tests.

## Browser bootstrap failures and limits

1. A fresh restricted browser environment rejected Playwright's generated profile with Windows PathService key 112 / non-default-data-directory diagnostics.
2. An explicit owned persistent profile launched Edge but stalled before any product artifact; only its verified owned process family was stopped.
3. A phase-instrumented, time-bounded launch with Windows bootstrap fields timed out at launch with the same PathService / LocalAppData diagnostics.
4. The coordinator's successful earlier environment allowlist was applied to both the Node driver and browser, retaining private directories and explicit profile. Launch still timed out before a product page.

All failures were retained; no host permission, browser policy or owner profile was changed. Attempts 1–3 were not individually source-frozen before their harness corrections; their original diagnostics are retained. The v1 checkpoint preserves the Edge bootstrap state. The later pinned continuation is described above, and exact pinned-run script bytes are in `as-run/`. The browser slot was again released after an empty owned-process inventory.

The pinned continuation observed both real product surfaces and confirmed Q13. The broad owner flow additionally passed Enter/Shift+Enter, pending input, removal focus, Stop/hold, reload and another client's Continue exactly once. Its first attempt submitted Enter before the composer finished initialization; the draft correctly remained intact. A readiness wait corrected that harness issue. The next attempt completed the owner controls but later injected fresh activity through the API after both clients became idle; the idle UI did not discover it, so the failure/320 setup timed out. This is an incomplete setup and possible idle-observer limitation, not another confirmed product defect without a baseline. No blind rerun was made; Goblin's broader positive controls and both responsive enlarged-draft checks remain incomplete.

Media enumeration/capture/display replacements preceded every product page, with fake-device flags as an additional fallback; no native media was used. Contexts blocked service workers. Expected guard-related registration warnings are retained, and no installation/offline/update or native PWA claim is made. Private traces contain disposable request credentials and are not published; their untouched hashes are retained.

## Setup incident

The no-install constraint was violated by automatic pnpm 12 dependency verification during scratch setup: the requested `pnpm exec` triggered `install --verify-deps-before-run-install`. The process family was stopped on detection, but its buffered log showed **849 downloads and 857 additions** had already completed. This is a QA setup failure, not product evidence.

The recorded virtual store and content store are inside the independent scratch tree. The installer replaced the scratch dependency junction with a scratch directory. Root and installed lockfile hashes match the author's isolated checkout. The author and scratch Git trees remain at the candidate with unchanged lockfile; all 1,229 author build files and all 1,229 frozen capsule files matched their recorded hashes. Author dependency metadata predates the incident, and zero author virtual-store top-level entries were modified after QA began. No install output outside the recorded scratch store locations was observed; no filesystem trace was available to prove the absence of every possible external cache write. Dependencies were preserved, with no cleanup or rollback of user dependencies.

After the incident, all execution used direct Node 22 entrypoints. No package-manager wrapper, further installation or fresh build was run. Runtime qualification used **supplied-build artifacts**, copied and verified against the immutable 1,229-file manifest. The first sparse-checkout setup attempt had also omitted tracked patch files; that pre-build failure was preserved and corrected. Raw hashes and redaction provenance are in the evidence manifest.

## Architecture, boundaries and cleanup

Read-only source inspection found ADR-0065 and diagram 03's editable labels consistent with separate unsent input, atomic Remove/admit, targeted Stop, conversation-only holds, Continue distinct from native Resume, and independent runs/schedules. Their product-intent wording keeps Create Goblin / Add device distinct from currently shipped pairing. Independent diagram rendering was not performed; the capsule contains the author's visual evidence.

Only an empty disposable store, generated fixture credentials, fake inference and synthetic input were used. No real provider/account, owner store/service/profile, microphone/camera/display device or clipboard was used. Gateway listeners used OS-assigned loopback ports and explicitly refused 4747/4748. The 32-port component pool was freshly probed before use. Native children were awaited or explicitly killed at the controlled crash boundary. Final process and listener receipts record cleanup; no deployment, push, GitHub write or formal scan occurred.

The public packet retains portable scripts, observations, sanitized diagnostic copies and hashes of the untouched private raw evidence. Public diagnostic transformations remove personal/source/work paths and ANSI presentation bytes; their own hashes are distinct from original raw hashes. This packet does not establish native microphone continuity, wake/speech, sleep/device-loss/recovery, OS privacy, installed-browser reuse or macOS qualification for #720.
