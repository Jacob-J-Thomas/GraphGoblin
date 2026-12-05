# Combined appearance and behavior QA

Behavior checks passed with a setup correction. One visual accessibility defect remains open: enlarged composer lines overlap. This packet is independent behavior QA, not formal review or owner visual acceptance.

Subject: head `e1c3cd1d23cb16296d7c57e07e4442c23378ae91`, tree `78bcadf020bd97983d1ca7ef764e3e298ce00378`. Windows, Node 22.23.4, installed headless Edge 158.0.4370.45, one worker, zero retries. Related work: #699, #680, #678 and #623. Build: 12/12 uncached tasks passed.

## Original negatives and setup correction

The maintained `magenta-focus.spec.ts` and `chat-copy.spec.ts` run finished 11 passed / 4 failed. All four paired Goblin focus cases left the optional **Set up your microphone** modal open. Original failure screenshots are retained under `screens/original-negative-*`; exact case subjects and errors are in `cases.json`.

An external copy added a **Not now** locator handler and pre-navigation media guards. Only those four Goblin cases were repeated: 4/4 passed. No production or maintained test source was changed. The raw working-copy diff and source hashes are preserved externally; this packet includes path-redacted derivative scripts/diff and the exact-original hashes in `raw-source-hashes.json`. The original suite is not represented as green.

The original unmodified run did not stub passive device enumeration. Source shows the first-run modal refresh may call the browser's filtered `enumerateDevices`; that run therefore cannot establish zero native device metadata queries. No microphone check/capture or permission grant was activated. Retained screenshots show only System default. Corrected and independent runs installed enumeration and capture stubs before navigation. No device metadata is included in this packet.

## Appearance and scroll

Eight independent owner Chat / paired Goblin cases passed their computed behavior checks in both themes at 1440 CSS px with normal text and 320 CSS px with 200% root text. Every hairline had a two-pixel absolute pseudo-element, bottom 0, left/right 0, and no pointer events. Its visible position was inspected in both themes. Focus outlines remained magenta, and Send remained green.

At the requested document bottom, both themes produced the same bounds:

| Surface | Layout | Observed scrollY | Header top/bottom | Header position | Document width |
| --- | --- | ---: | --- | --- | ---: |
| Owner Chat | 1440, 100% | 214 | -214 / -158 | relative | 1440 |
| Goblin | 1440, 100% | 222 | 0 / 61 | sticky | 1440 |
| Owner Chat | 320, 200% | 3162 | -3162 / -2994 | relative | 320 |
| Goblin | 320, 200% | 3255 | -3255 / -3018 | relative | 320 |

The owner shell scrolls away. Desktop Goblin stays sticky. Enlarged narrow Goblin deliberately scrolls its taller header away; the hairline stays attached to that header rather than floating in the viewport. No horizontal document overflow was measured in these cases. The snapshots record the observed scroll positions after a bottom-scroll request; document scrollHeight was not separately retained. This was root-text enlargement, not browser zoom.

**QA-L1: open layout defect.** Typed text visibly overlaps between lines at 320 px / 200% root text in both themes, in both owner Chat and Goblin. See `screens/negative-overlap-*`. The fixed `leading-[22px]` beside rem-scaled `text-lg` is a source-based explanation, not a retained computed font measurement. The parent independently confirmed the screenshots and routed a repair under #680. The passing behavior assertions do not close this visual defect.

The initial pairing report also becomes tall at narrow enlarged text; its wrapped screenshot is retained as a layout observation. No aesthetic approval is claimed.

## Real controls, menus and copy

The 12 independent cases passed: empty and whitespace composers omit Send; typed content reveals the real enabled control; clearing and successful submission remove it. Synthetic turns reached the fake gateway and showed their replies. Goblin chat drawer/sidebar, Settings and shared composition radios worked through their real controls.

Owner and Goblin reply controls had computed opacity 1 at rest, hover and keyboard focus in both themes/layouts. Keyboard and pointer activation wrote each reply's original Markdown to a write-only stand-in; no system clipboard read or write occurred. Four additional touch-emulated cases (two surfaces by two themes) reported coarse pointer/no hover, visible opacity 1 and successful tap-copy. These are browser emulation, not physical-device qualification. Maintained copy tests also passed secure-origin copying and the truthful insecure-origin refusal.

## Isolation and cleanup

Child processes received an explicit environment allowlist and empty disposable home/config/temp directories. API/control listeners used 96 preverified dynamic loopback ports. A Node guard refused connections outside that pool, and independent browser routing blocked non-test origins. The guard refused two unspecified-port localhost connection forms during each setup; attribution was not established, and no such connection was allowed.

All gateway stores, credentials and replies were disposable. The approved E2E setup used fake harnesses. The web build was copied externally because the fixture rewrites/restores its service worker. No provider, owner service, default service port, operating-system setting, deployment or GitHub write was used. Cleanup found no owned processes or listeners, no source overlays, and the original checkout clean at the subject head/tree. See `cleanup.json`.

Setup-only failures were retained externally: Turbo needed an explicit disposable config directory, then the existing package-manager directory on PATH; a Windows-refused candidate port range was replaced with a separately verified range. None changed candidate source.

`cases.json`, `observations.json`, `screens.json` and `MANIFEST.json` provide portable subjects, computed evidence, screenshot descriptions and hashes. A repair requires a new-head independent recheck; these results do not qualify a later revision.
