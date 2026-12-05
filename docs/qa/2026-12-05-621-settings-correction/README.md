# #621 Settings documentation correction

The corrected paragraph matches the Settings response: unsupported default effort appears at `errors[].resolution.code`, with `errors[].resolution.path` equal to `effort`. Draft saves separately use `errors[].code`. Both refusals use HTTP 400 `EVALUATION_INVALID_CONFIGURATION`.

This is independent documentation/evidence QA for admitted `621-DOC-1`, **not a formal scan or final sign-off**. See the [QA report](QA.md.txt), [precise assertion correction](documentation-correction.json) and [current source binding](current-binding.json).

## Preserved adverse evidence

Scan 2 found one P2 documentation defect and returned **CHANGES REQUIRED**. Its [immutable report](AUDIT.md.txt) and [published finding](https://github.com/Jacob-J-Thomas/GraphGoblin/pull/780#issuecomment-7445457969) remain intact. The sealed [original documentation check](https://github.com/Jacob-J-Thomas/GraphGoblin/blob/cca4c063c627b4fd1af366643e7500b9d4245b56/docs/qa/2026-12-05-621-effort/documentation-check.json) incorrectly described the Settings member as `errors[].code`. This supplement withdraws only that assertion and its claim of correct source checking. Both prior packets and their original bytes remain unchanged.

## Source proof and authorship

At `a9169f877b8815a1fc5226e7d04771a7330985e9`, [Settings](https://github.com/Jacob-J-Thomas/GraphGoblin/blob/a9169f877b8815a1fc5226e7d04771a7330985e9/apps/api/src/routes/settings.ts#L83) passes the issues returned by [validateHarnessDefaults](https://github.com/Jacob-J-Thomas/GraphGoblin/blob/a9169f877b8815a1fc5226e7d04771a7330985e9/packages/domain/src/model-resolution.ts#L128) as `errors`; [problem()](https://github.com/Jacob-J-Thomas/GraphGoblin/blob/a9169f877b8815a1fc5226e7d04771a7330985e9/apps/api/src/plugins/errors.ts#L38) preserves that member. Each issue contains `level`, `harness` and `resolution`. The draft route instead receives mapped `LoopIssue` objects whose code is directly on each item.

Actual native Claude Opus 5.5, requested xhigh, authored only the paragraph correction. Its [output](AUTHOR.json.txt) and [provenance](author-provenance.json) are retained. The retained [draft source chain](source-chain.json) names intermediate `a08c9571c1f7aafbea3adfc17c91dbddf65b628b`; [current binding](current-binding.json) independently establishes that `a9169f877b8815a1fc5226e7d04771a7330985e9` has the identical tree `0c106a21aff940369d7caf3201c0bddafb13d0a4`, with signed main `5a6376aee2a528e3e5ed0d7cb4697178dae2669b` as its second parent.

## Evidence limits

The source chain and existing test assertions were inspected. No product runtime test was added or run for this documentation-only delta. The maintained Settings test checks HTTP 400 and the presence of `EFFORT_UNSUPPORTED`, while the domain test explicitly asserts the nested `resolution` member.

The original **26 component and five Edge browser passes, zero retries**, remain attributed to `020c84091b65f6c0619956f52ef65cc1cc59782f`. The six feature/test blobs, troubleshooting document, 16 supporting objects and 63 configuration blobs match that source. Incoming #609 paths equal accepted signed main; this packet claims no new execution of them. The whole current tree and prior hosted CI tree differ, so prior CI is not relabeled as current-candidate CI.

Root owns publication, current hosted CI and the remaining targeted final scan. The formal budget remains **2/3**, with zero scans consumed here. [MANIFEST.json](MANIFEST.json) seals this additive packet.
