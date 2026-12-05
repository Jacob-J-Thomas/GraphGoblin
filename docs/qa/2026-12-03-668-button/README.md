# Independent QA for shared Button wrapping (#668)

**PASS at H `2559ae4267b14f5162f9074b8aae1b76de5c47f4` against T `fb649233953263cc9894b21752debba63fbf40dc`, with explicit matched-content and settled-focus adjudication.** This is behavioral QA, not a formal review.

Both built applications passed nine independent Edge cases and 45 visits. The candidate passed 108 public component tests in seven files. All 17 production sites and 22 logical wrapping controls are covered; positive, refusal, pending and cancellation behavior was checked through public interfaces. Native uncertain-script recovery produced one initial effect and exactly one deliberate replay effect in each owned fixture. Every completed phase closed its owned Jobs/handles and restored its native environment. See [summary](raw/summary.json), [commands](raw/command-summary.json), [baseline semantics](raw/baseline-public-semantics.json), [candidate semantics](raw/candidate-public-semantics.json) and [unit report](raw/focused-unit.json).

## Layout comparison

The [original strict comparator](raw/paired-adjudication.json) remains a recorded failure with 19 difference records. Eighteen describe the same 7.640625 px shift of the paused wide action row, its parent and description anchor: separately generated run IDs have different widths in the proportional UI font. The independent Edge probe using the exact source font and global tabular-numeral rule measured the two descriptions as **360.109375** and **352.46875 px**, exactly matching both recorded parent widths. Its equal-text duplicate measured a zero difference. The six button instances retain identical sizes and parent-relative positions. The remaining early focus snapshot preceded Timeline loading; the next retained baseline measurement and four later controls exactly match the settled candidate focus snapshot.

The [explicit matched-content adjudication](raw/matched-content-adjudication.json) accounts for those demonstrated fixture effects without rewriting original evidence or product DOM. All **169 paired control instances across 45 states have 0 px remaining geometry difference**, within the unchanged 0.5 px tolerance. This qualification combines served-product geometry with an independent text measurement; it is not represented as a second matched served-product run. See [probe measurement](raw/tabular-content-measurement.json), [probe closure](raw/tabular-content-closure.json), [baseline geometry](raw/baseline-geometry.json) and [candidate geometry](raw/candidate-geometry.json).

## Representative screenshots

- Fitting paused controls: [baseline](screenshots/baseline-paused-wide-light.png), [candidate](screenshots/candidate-paused-wide-light.png).
- Full 64-character recovery label at 320 px / 200% text: [baseline](screenshots/baseline-fresh-long-narrow-text-light.png), [candidate](screenshots/candidate-fresh-long-narrow-text-light.png).
- Dark narrow script-recovery review: [baseline](screenshots/baseline-script-narrow-text-dark.png), [candidate](screenshots/candidate-script-narrow-text-dark.png).
- Candidate [history paging](screenshots/candidate-history-narrow-text-dark.png), [mark confirmation](screenshots/candidate-mark-narrow-text-light.png) and [Start run form](screenshots/candidate-new-run-narrow-text-light.png).

These are original full-page captures; viewport-time button/label/footer geometry is retained in the JSON. Representative inspection found full wrapped labels, readable light/dark buttons and contained dialog footers; public keyboard/click tests establish reachability. Broader owner layout/visual acceptance is separate.

## Preserved diagnostics and boundaries

The [helper witness correction](raw/helper-source-verification.json) passes independent source verification: 20 pins/four closed packets, runtime-equivalent tool predicates, unchanged owned-file policy and old epochs. The expired original campaign remains expired. The [consumer register](raw/consumer-source-verification.json) verifies all 17 wrapping sites and removal of both old constants.

All failed/interrupted diagnostic episodes and traces remain retained; [the catalog](raw/diagnostic-episode-catalog.json) binds their raw streams/results. Concrete harness corrections covered project selection, visible theme-label interaction, native-versus-ARIA disabled semantics, Follow live's existing current-row contract, UTF-8 preservation, held-route cleanup, an explicit native start body and owned marker liveness. Each corrected episode used zero test retries and retained its first-failure result. No timeout, geometry tolerance or product requirement was relaxed.

No product source, Git index/commit, GitHub data, owner store/credentials/profile or owner ports 4747/4748 were changed. This Windows Edge/fake-provider evidence does not claim PWA/Mac qualification, deployment, owner acceptance or acceptance on a later target. Fresh CI/final audit and any advanced-target checks remain the delivery orchestrator's gates.

## Publication

Independent GPT-6.1 Sol xhigh (qa668_resume) produced the original packet. In this public copy the local profile name and Windows user identifiers have been replaced where present. The manifest identifies changed files and their original hashes. Embedded hashes of private evidence describe the originals.
