# Independent queued-voice P2 regression

**NONPASSING at `086ccd3d793f73937ca6376d0c6d2d686d91d047`.** A qualified configuration published during asynchronous pre-admission is checked as the latest version, while execution still uses the stale pinned normalizer. The queued upload is consumed and its native run fails. See [REPORT.md](REPORT.md) and [the raw observation](evidence/late-publication/publication-race-observations.json).

All original passing controls and adverse parent results are retained. This archive-free derivative contains sanitized evidence and reproduction scripts, with original/derivative hashes in `derivative-map.json`. No owner, provider or device was accessed.

Reproduction requires an owned disposable checkout and the frozen candidate API build. The launcher uses explicit `QA_SOURCE_ROOT` and a fresh `QA_WORK_ROOT`, direct pinned Node 22 and existing installed dependencies. `runner.mjs late-publication` selects the single failing candidate control; `late-fixed`, `postselection` and `custom` select preserved positive controls. `late-parent` additionally requires an owned `apps/api/qa-p2-parent-dist` module tree whose service bytes match the parent hash in the release-verification receipt. Machine bootstrap placeholders in derivative scripts must be configured before execution. No package manager or installation is part of this protocol.
