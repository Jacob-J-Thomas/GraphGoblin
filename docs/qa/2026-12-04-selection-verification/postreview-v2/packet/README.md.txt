# Corrected V2–V3 behavior QA

**The targeted V2 and V3 defects are resolved in the observed build.** Fresh build: 12/12 uncached tasks. Maintained guarded magenta suite: 20/20. Independent V2/V3 checks: 4/4. Two additional capture-only cases produced 12 privacy-checked owner-review views. No retry was enabled.

Runtime subject: `eed61c207f46ccfc5804df9f85eeab2b21f49738`, tree `8e54b58ffb92ba89e6f2be637c0a726d56ad2116`. Documentation-only follow-up: `50a6d9ec3817a2435a5ecc5434389d822964ce4f`, tree `602720c77f59708f0d6ca63e5bcf5765a69f8812`. The follow-up changes no production code or test. Browser: Windows, repository-pinned **Chromium Headless Shell 153.0.8010.12, revision 1243**, Playwright 1.63.0; one worker. This is targeted QA, not a formal review.

## Maintained magenta suite

All 20 cases passed without modifying the maintained spec. They include owner Chat and paired Goblin, both themes, narrow/desktop layouts, enlarged multiline composer spacing, shared radio and checkbox states, menu backgrounds, editor/timeline selection, search-option colors and the new retained-selection cases. Existing forced-color and reduced-motion checks are browser emulation.

Every selected case installed inert media/device enumeration APIs before navigation. No unguarded chat-copy or other media suite ran. The exact maintained source snapshot and raw result hashes are retained.

## V2 — Actual painted selection after blur

The independent probe reused the original two-line prompt and keyboard sequence to select exactly `bravo`. After Tab, the editor lost focus while `bravo` and its drawn range remained. The active content line is now transparent; the gutter still identifies the active line.

The test captured the rendered editor, decoded that screenshot through browser `createImageBitmap` and `OffscreenCanvas`, and sampled background pixels inside the retained word and outside it on the same line, avoiding glyph ink. This checks painted output rather than only CSS values.

| Theme | Retained-word pixels | Unselected same-line pixels | Measured fill contrast |
| ----- | -------------------- | --------------------------- | ---------------------: |
| Dark  | RGB 44, 11, 34       | RGB 14, 12, 10              |                1.095:1 |
| Light | RGB 253, 240, 250    | RGB 251, 250, 248           |                1.058:1 |

The selected pixels exactly match the intended selection fill and differ from the unselected background. These ratios describe the soft fill difference; no new contrast threshold was imposed. Inspected `V2-*-retained-blurred.png` images show the selected word after blur. `post-blur-paint.json` records screenshot dimensions, sample coordinates, colors, device-pixel ratio and computed contrast.

## V3 — Shared colors and controls

Both independent theme cases passed the original control flows with settled final colors:

- CodeMirror checked search options now use the selection-border accent: RGB 226,84,186 dark and 204,46,159 light. Keyboard focus remains magenta.
- The current Goblin conversation now uses the shared selection fill, edge and text. Dark: RGB 44,11,34 / 226,84,186 / 245,181,228. Light: RGB 253,240,250 / 204,46,159 / 109,21,85. Its real `aria-current=page` state and keyboard focus were retained.
- Actual narrow menu, shared Theme/Font choices, checked Runs checkbox and composer focus remain correct. The composer border stays neutral with a two-pixel magenta focus outline.
- The actual narrow-menu inverse-raised contrast pair is now present with the correct label. The prior stale green-bar label is gone.

`corrected-source-check.json` binds those source locations to Git objects. The V1 node/card styling files did not change in this correction; the prior no-glow focus comparison remains in the original packet and was not counted as a fresh V1 comparison here.

## Generated contrast-table follow-up

The initial read-only `check:contrast` on the runtime subject failed because the generated table was stale; it reported zero failing enforced pairs. That original negative is preserved in `contrast-original-negative.log.txt`.

The parent regenerated the table in `50a6d9ec`. Independent Git comparison verified that its sole change is exactly the two generated narrow-menu rows in `docs/qa/design-contrast.md`: dark 4.38:1 and light 3.89:1, now naming the actual selection-inverse marker. Independent read-only `check:contrast` then passed with zero failing enforced pairs. Both results and the exact sole-file diff are retained. No rebuild or browser rerun was needed for this documentation-only change.

## Fresh-build owner-review screenshots

[OWNER-REVIEW.md](OWNER-REVIEW.md) indexes all 12 whole-viewport views: owner Chat, paired Goblin and shared Settings selectors, dark/light, desktop 1440×1000 and narrow 360×900. None of those requested categories is missing. These are whole viewport screenshots, not full-scroll-page exports.

All 12 were visually inspected for owner data, credentials and machine paths. They contain only neutral synthetic questions/replies, disposable pairing and fixture-supplied statuses/catalog data. No masks, UI patches or product changes were applied. Paired desktop views show the corrected magenta current conversation. Cropped editor/control evidence is also included. These images support the owner's exact-build visual review; they do not record that approval.

## Isolation and cleanup

The fresh build and approved E2E composition used disposable stores, keys, devices and fake harnesses. Child processes received the explicit allowlist and empty disposable home/config/temp directories. The pinned browser came only from its authorized isolated cache, with no Edge channel, owner profile or download during these checks. Test listeners used a freshly verified dynamic loopback pool; Node and browser routing guards restricted connections to owned test origins. Mutable service-worker fixtures used an external build copy.

Capture, device enumeration and clipboard APIs were inert before every page. Recorded capture calls were zero. No native media, device metadata, owner data/service, provider, system clipboard, OS settings, GitHub writes, source edits or source overlays were used. The final receipt found no owned processes/listeners and a clean checkout at the documentation follow-up. The heavy slot was explicitly released to the next implementation worker.

The original postreview packet remains unchanged, manifest SHA-256 `661a003fb718e02e34387f1a0042505b68e25e23d089d47c278278e73dc94779`. This packet retains measurements, portable scripts, the original contrast negative, 30 screenshots, source hashes and a sealed manifest. It supplies no owner aesthetic sign-off, deployment or issue closure, and makes no fresh Edge rendering claim.
