# Targeted V1–V3 behavior QA

**V1 is not confirmed. V2 is confirmed for retained selection after blur. V3 confirms two residual green selection controls and stale contrast metadata.** Six targeted probes completed; those successful probe executions are not a no-defect verdict.

Subject: `6661d6b54716a08551d31ebd3ec4b136e020ba2f`, tree `c9968365130113647e476c560f8fec130a486df8`. Scope is only the three verification questions from PR #771 review 2. This is behavior QA and the requested source-item check, not a formal review scan or full regression.

Rendered evidence used **Chromium Headless Shell 153.0.8010.12, revision 1243**, matching repository Playwright 1.63.0. Its verified binary SHA-256 is `addfa79abb060e1e514e155ed745d4bf96140bca402735958bb4e223aea0b98c`. Current Edge attempts failed during bootstrap, before a product page, and remain retained. No current Edge rendering conclusion is claimed.

## V1 — Selected-node focus without glow

**Not confirmed as a defect.** In both themes, Enter selected the controlled node and opened its editor; Escape returned focus. Tab moved focus away while selection remained. Shift+Tab returned keyboard focus. A browser-only style removed the selected-node box shadow for both observations.

| Theme | Selected, focus elsewhere | Selected, keyboard focus returned |
| --- | --- | --- |
| Dark | solid 2 px outline, offset 0, `rgb(226,84,186)` | solid 2 px outline, offset 2, same color |
| Light | solid 2 px outline, offset 0, `rgb(204,46,159)` | solid 2 px outline, offset 2, `rgb(215,65,173)` |

The two-pixel gap provides a visible geometry cue even when the dark colors match. The wrapper does not add a competing focus outline. The paired crops in `screens/V1-*` show the difference with glow removed.

## V2 — CodeMirror active line and selected text

**Confirmed in the blurred retained-selection state, in both themes.** The focused word remains identifiable through its magenta glyph color; it is not wholly invisible while focused. After Tab leaves the editor, the same retained range has no visible distinction from the rest of its active line.

The controlled prompt was `alpha bravo charlie` followed by a second ordinary line. Ctrl+Home, six Right presses and five Shift+Right presses selected exactly `bravo`. The DOM selection still returned `bravo` after Tab; `.cm-focused` was absent and the one 37.5 px selection rectangle remained. Its fill exactly matched the full-width active line:

| Theme | Active line and selection rectangle fill |
| --- | --- |
| Dark | `rgb(44,11,34)` |
| Light | `rgb(253,240,250)` |

`code-caret`, focused-selection and blurred-selection comparisons are retained as `screens/V2-*`. Source confirms `basicSetup` is enabled, `.cm-activeLine` uses `--code-active-line`, and both that token and the drawn selection use `--selection-bg`. The combination is consistent with the observed loss of the selected-range background.

A reliable regression probe can keep this exact keyboard protocol, assert the persisted `bravo` selection after blur, then compare actual screenshot background pixels inside its retained rectangle with unselected pixels on the same active line. Sample just inside the rectangle's top edge to avoid glyph ink. Browser `createImageBitmap` and `OffscreenCanvas` can decode screenshot bytes without adding a dependency. Computed fill inequality alone is insufficient: an opaque active line can still cover a lower selection layer.

Historical source at target `3478b355` used identical green-950 tokens for dark active line and selection. Light used green-50 for the active line and green-100 for selection. Thus dark token equality predates this PR, while light equality is new. Historical painting was not replayed.

## V3 — Residual selection, menu and shared controls

**Confirmed residuals:**

- CodeMirror search checkboxes remain green when checked in both themes: actual `accent-color` is `rgb(132,199,67)`. Keyboard focus is magenta. `styles/code-theme.ts:103` still assigns `var(--accent)`.
- The current Goblin conversation remains green in both themes, with magenta keyboard focus. `goblin/GoblinChatNavigation.tsx:136` uses the green accent border, fill and text classes for `aria-current=page`. This is a residual gap on the composed subject; the check does not establish that #699 introduced it.

**Not confirmed as product defects:**

- The actual narrow menu has a magenta `#e254ba` underline and no green left bar. Its measured contrast against the selected raised fill is **4.383:1 dark / 3.886:1 light**.
- Shared Theme and Font radio choices and the Runs checkbox use magenta selection and settled magenta keyboard focus. The checked-box base colors are `rgb(226,84,186)` dark and `rgb(204,46,159)` light.
- The composer frame keeps its neutral border when focused; it gains a solid two-pixel magenta outline. No residual green focus border exists there.
- The requested Git-object search found no remaining production `glow-accent` use and no `ToggleChip`/`toggle-chip` source name. Operational Switch-on green is the documented exception. Brand, primary-action, status and token-definition matches are not treated as selection defects.

**Contrast metadata needs correction.** `tooling/scripts/design-contrast.pairs.json:172` still labels the green accent/raised pair as the narrow-menu active bar. The actual selection-inverse/raised pair is absent; line 408 covers selection-inverse only against the unraised inverse surface. The current measured underline passes 3:1, but that actual pair is not enforced by the recorded gate.

`source-residual-audit.json` retains the exact bounded queries, matches, manual source items and Git blob identities. `screens/V3-*` and `measurements.json` retain the actual menu, controls and selection states.

## Isolation, attempts and cleanup

The production web sources/config had no changes from the previously built `9d88485c71` to this subject. All 28 web and 28 Goblin build files matched byte-for-byte, so the verified output was copied into a disposable fixture build without rebuilding. The real API/test composition used fake harnesses and fresh synthetic stores, keys, device identity and text.

Every page had inert capture, device enumeration and clipboard APIs before navigation. Child processes used an explicit environment allowlist, empty disposable home/config/temp directories, a freshly verified dynamic loopback pool, a Node network guard and browser routing restricted to test origins. No native media, device metadata, clipboard, owner data/service, provider, OS setting or GitHub write was used.

Original Edge bootstrap negatives remain retained. Six Chromium probes completed. Two V3 measurement repeats waited for CSS transitions; one collection filter selected no tests, and one repeat correctly displayed the checked-hover fill while the pointer remained over the box. Moving the pointer away corrected that harness-state assertion; both final-state cases then completed. These attempts are distinguished in `attempts.json` and `cases.json`.

Cleanup found no owned processes or listeners and a clean checkout at the subject head/tree. No source overlays or product edits were made. The browser slot was explicitly handed back to the chat-queue QA. The isolated browser cache was left intact for its authorized use.

The packet contains 24 small comparison screenshots, controlled measurements, source checks, original-source hashes and a sealed manifest. This evidence does not supply owner aesthetic acceptance, deployment, closure or a verdict for a later revision.
