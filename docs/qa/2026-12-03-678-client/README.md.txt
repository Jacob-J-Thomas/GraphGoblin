# Independent functional QA: #678

PASS for the assigned change at `56397b3e6f9483879ad17df4035660bcdeb4850c` against `2e411510f92395ec116a1a7356b914fc65f96a32`. No product or checked-in test defect was found in this bounded QA run.

Live [#678](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/678) was read before execution; it remains `aidlc-ready` with `qa:touched-systems`. The coordinator explicitly released this execution. All 13 assigned source hashes matched before and after; the source worktree and index stayed clean.

## Build

`pnpm build` passed in 35.2 seconds through the coordinator runner using its scoped Node 22 runtime. This builds the gateway Chat and Goblin bundles; no installation or deployment was performed.

## Units

247/247 cases passed across seven files in 33.6 seconds, with zero failed, pending, or todo cases.

| Touched system | Cases | Result |
| --- | ---: | --- |
| `ChatMarkdown.test.tsx` | 7 | Pass |
| `ChatSurface.test.tsx` | 109 | Pass |
| `controller.test.ts` | 65 | Pass |
| `credentials.test.ts` | 14 | Pass |
| `request-id.test.ts` | 4 | Pass |
| `chat-update-guard.test.ts` | 14 | Pass |
| `notice.test.tsx` | 34 | Pass |

Copy checks include raw text, correct reply association, visible/accessible success, shared notice timing, non-secure/missing clipboard refusal, denied write followed by recovery, and stale/out-of-order writes. Request-ID checks cover the browser's native generator, 16-byte secure UUID generation with version/variant bits, distinct contract-valid IDs, and refusal without secure randomness. Pairing tests keep the 256-bit bearer token separate from the ordinary claim ID; Chat/controller and update-guard tests cover their regression paths.

## Browser

11/11 cases passed in 62.0 seconds across `chat-copy.spec.ts`, `goblin.spec.ts`, and `chat.spec.ts`; no skips, retries, or flaky outcomes. The project is called `chromium` and used the installed Edge channel with fresh Playwright contexts.

The copy scenario exercised gateway Chat and a freshly paired Goblin, two replies per client, narrow layout, the shared icon beside each reply, pointer and keyboard copy, accessible naming and polite announcements, per-reply confirmation, report expiry, retained focus, and selectable reply text. On the plain-HTTP origin, the browser itself withheld clipboard/randomUUID/Web Locks/service workers, kept `getRandomValues`, and both clients freshly paired/sent messages without uncaught errors. Copy refusal remained clear and selectable through pointer and keyboard activation. Regression scenarios also exercised pairing refusal/recovery/revocation, scoped caches, local sign-out, Chat acknowledgement recovery, layout, and settings/draft preservation.

## Evidence boundaries

These are actual built-client browser interactions against disposable loopback API instances with an in-memory database and scripted harness. The reserved non-secure address was intercepted and fulfilled by the local fixture; the copy scenario refused other destinations. A write-only clipboard stand-in was used only on loopback; the OS clipboard was neither read nor written. Microphone offers were declined. No owner account, installed app data, service, or port was used.

This establishes the assigned component and browser behavior. It does not establish native OS clipboard integration, installed-PWA/platform qualification, live model-provider behavior, or the separate #720 microphone and lifecycle requirements.

## Packet

`admission.json`, `source-manifest.json`, and `stages.json` bind the result. `unit-cases.json` and `browser-cases.json` enumerate every outcome. `raw-evidence-manifest.json` hashes original run files retained outside this privacy-safe packet; browser state, credentials, request/response bodies, clipboard contents, and owner data were not copied.

Static `static-03` checks were read as prior coordinator evidence and were not rerun or claimed as this agent's execution. There was one build/unit/browser invocation and no repeated whole suite, source edit, dependency change, formal review, GitHub write, commit, or publication.
