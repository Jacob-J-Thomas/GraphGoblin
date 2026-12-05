# Revised appearance and composer QA

The composer-spacing repair passes independent geometry and screenshot checks. The full magenta suite passes with the measured typography assertions corrected in an external copy. The revised candidate's original test result remains recorded as 14/18, with four incorrect font assumptions.

Subject: `9d88485c71bdfb6e63daa228a8d933692ebf7447`, tree `7429c7e28a051b316fd6936dcd9abf4dcf594653`. Windows; Node 22.23.4; installed headless Edge 158.0.4370.45; one worker; zero retries. Related scope: #699, #680, #678 and #623. Fresh uncached build: 12/12 tasks passed.

## Guarded magenta suite

The maintained suite ran all 18 cases with pre-navigation `enumerateDevices` and `getUserMedia` stubs. No unguarded chat-copy or other media suite was selected. Four new spacing cases failed at the same pre-enlargement assertion: expected 18 px font, actual 16 px. The other 14 cases passed, including the previously blocked paired Goblin focus checks.

After measuring the independent cases, an external copy changed only the two 18 px font expectations to 16 px, the one 36 px font expectation to 32 px, and the shared ratio from 1.222 to 1.375. Every other assertion, setup guard and limit remained. Its fixture import was relocated for execution, with one terminal blank line in the copied file. The full external suite passed **18/18**. The original negatives remain in `cases.json` and the externally retained raw results. The path-redacted diff and exact original hashes are included. Integrating those validated test assertions remains a delivery step.

## Independent behavior and line geometry

The independent suite passed **12/12**: eight surface/theme/layout combinations and four touch-emulated copy cases. All eight spacing observations matched:

| Text setting | Actual font | Line height | Ratio | Three-line client/scroll height |
| --- | ---: | ---: | ---: | ---: |
| 100% root | 16 px | 22 px | 1.375 | 88 / 88 px |
| 200% root | 32 px | 44 px | 1.375 | 154 / 154 px |

Total vertical textarea padding was 22 px. All three explicit lines fit without internal clipping, and line height exceeded font size. Inspected short-line and wrapped-draft crops show separated glyphs in both themes and both clients. **QA-L1 is resolved for these observed conditions.** The first packet retains the original overlap evidence; its manifest hash is linked in `summary.json`.

Empty/whitespace input omitted Send; typing revealed the enabled real control; clearing/submission removed it. Synthetic turns completed. Goblin drawer/sidebar, Settings and shared composition selectors worked. Reply-copy opacity was 1 at rest, hover and keyboard focus. Pointer, keyboard and touch-emulated activation copied original Markdown to a write-only stand-in. Instrumented native capture calls were zero.

## Hairline, layout and scroll bounds

The two-pixel, bottom-anchored, pointer-inert hairline and magenta focus remained in both themes. At the recorded bottom boundary, observed scrollY equalled maxScrollY in every case:

| Surface | Layout | scrollY / maxScrollY | Header top / bottom | Position | Document width |
| --- | --- | ---: | --- | --- | ---: |
| Owner Chat | 1440, 100% | 214 / 214 | -214 / -158 | relative | 1440 |
| Goblin | 1440, 100% | 222 / 222 | 0 / 61 | sticky | 1440 |
| Owner Chat | 320, 200% | 3184 / 3184 | -3184 / -3016 | relative | 320 |
| Goblin | 320, 200% | 3277 / 3277 | -3277 / -3040 | relative | 320 |

Both themes shared these bounds. No horizontal document overflow occurred. The owner header scrolls away; desktop Goblin stays sticky; enlarged narrow Goblin deliberately scrolls its taller header away while keeping the hairline attached. The initial pairing report remains tall at narrow enlarged text; representative whole views retain that observation. No aesthetic acceptance is inferred.

## Isolation, evidence and cleanup

All selected tests had media guards before navigation. Child processes used an explicit environment allowlist, empty disposable home/config/temp directories, 96 preverified dynamic loopback ports and the Node connection guard. Independent browser routing allowed only test origins. The guard refused six unspecified-port localhost connection forms across the three setups; no attribution or successful connection is claimed.

The approved E2E setup used disposable stores, credentials, neutral replies and fake harnesses. Its mutable web-worker build was copied externally. No native device metadata, capture, system clipboard, OS settings, owner data/service, provider, default service port or GitHub write was used. Cleanup found no owned processes/listeners, no source overlays, and a clean checkout at the subject head/tree. The heavy slot was released after this check.

`cases.json`, `line-geometry.json`, `scroll-bounds.json` and `observations.json` carry exact subjects and results. Twelve representative screenshots cover both themes, desktop/narrow layouts, shared selectors and spacing crops. Scripts/diff are portable path-redacted copies; `raw-source-hashes.json` binds their retained originals. `MANIFEST.json` seals the packet.

These are root-text enlargement and touch-emulation checks, not browser-zoom or physical-device qualification. This report supplies independent QA evidence, not formal review, owner visual sign-off, deployment or evidence for a different production revision.
