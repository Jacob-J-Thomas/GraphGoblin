# Claude readiness delivery ledger — November 29, 2026

Part of [#619](https://github.com/Jacob-J-Thomas/GraphGoblin/issues/619), under #643 / #636.

## Admission and scope

The owner authorized already-admitted implementation through the November 29 handoff,
with AIDLC health first, then active Goblin work and its prerequisites. The live issue
was open with `aidlc-ready`, `qa:touched-systems`, `impl:gpt-6.1-sol` and
`review:claude-opus-5.5`; no plan hold, assignee, issue comment or open PR claimed it.
Its native prerequisite list was empty and its native parent was #643.
The live #278 register retained the handoff's ordering and approval boundaries.

Base and initial target: `1e5d71515c6c1b5456276fcba897bd0df3defec3`.
Branch: `codex/619-claude-readiness`. Implementation uses an isolated checkout.

The contract is to accept Claude-owned plugins and skills from actual provider
provenance, record those identities in turn evidence, make non-spending readiness
use the same launch-policy validation as execution, correct the doubled sentence
punctuation, and update the harness documentation. Unknown names with valid
provider provenance must pass; absent or inconsistent provenance must fail with
the offending name. Actual Claude Code 2.1.326 execution is an acceptance criterion.

No fixed allowlist replacement, fabricated skill marker, user-plugin permission
expansion, tool-policy replacement (#632), runtime selection, owner installation
or store change belongs to this contract. If the installed provider cannot prove
the required skill provenance, retain the fail-closed boundary and report the
qualification limitation rather than silently weakening it.

## Roles and gates

| Role                     | Identity and status                                                       |
| ------------------------ | ------------------------------------------------------------------------- |
| Coordinator              | Current implementation chat                                               |
| Implementer              | `implement_619`, GPT-6.1 Sol, xhigh                                       |
| Opposite-family reviewer | Actual Claude Code Opus 5.5, xhigh; not dispatched                        |
| Independent QA           | `qa_619`, GPT-6.1 Sol, xhigh; 27 synthetic cases and one real loop passed |
| Final auditor            | Fresh GPT-6 Astra, max; not dispatched                                    |

Formal adversarial scans used: **0 of 3**. Opposite-family review and final audit
count together; new commits and reviewers do not reset this budget. Preserve all
original verdicts. D-035/D-042 govern any capped disposition; no known in-scope
blocker is waived. No merge before the applicable exact-head/target disposition,
independent QA and current CI pass.

Use project-scoped Node 22.23.4 for the entire shell. Verify the affected public
interfaces with positive and negative tests, then required type, lint, formatting,
layer, dependency, license, generated-document and coverage gates. Keep package
line/branch coverage at 90% or higher. Serialize heavy suites.

## Evidence and progress

- Native prerequisites refreshed: none. Native parent: #643, open.
- Remote main refreshed: same as the base above. No open PRs at admission.
- Installed Claude: 2.1.326, authenticated through the existing Max subscription.
- Native provider-provenance qualification: control initialization exposes
  `builtin: true` command metadata, matched by exact skill name. A native
  `shouldQuery: false` input returned the complete effective launch policy,
  three built-in plugins (including `cc-plugin-privacy`) and 17 marked skills.
  The result recorded zero turns, tokens, API duration and cost. Qualification
  does not claim a successful inference; that remains an acceptance gate.
- A read-only provider usage check confirmed ordinary Max authentication and
  disabled extra usage. Refresh immediately before any inference. No paid
  fallback, purchases or account changes were made.
- Implementation committed: `4ebbc46fd859e8bb8cc892999d626c4a36280a50`.
- Focused author verification: 341 Claude tests, 28 API readiness tests and 24
  engine refusal tests passed. Affected lint and test typechecks passed.
- Full engine coverage: 2,018 tests passed; 97.04% lines and 91.65% branches.
- Local Windows infrastructure coverage failed: 52 failures, 1,258 passes; no
  coverage table was produced. Unchanged-base controls reproduced 46 voice
  failures (symlink permissions and POSIX modes) plus four chat-audio failures
  (symlink permissions and a newline filename). Two SQLite cleanup `EBUSY`
  observations did not reproduce in the focused baseline control; they remain
  recorded failures. No exclusions, thresholds or unrelated source were changed.
  Exact-head Linux CI must establish the full infrastructure coverage gate.
- All repository-wide local static gates passed. Independent QA passed 27 public
  harness/HTTP scenarios and one real disposable Claude Code 2.1.326 published
  loop: `OK`, three built-in plugins including `cc-plugin-privacy`, 17 skills.
  The [sealed packet](../qa/2026-11-29-619-claude-readiness/README.md) preserves the
  original observations, build failure/recovery, source bindings and hashes.
- Draft PR: #739. Initial CI `46331382627` passed repository checks, Linux package
  coverage, both native launchers and the template image. Infrastructure passed
  1,296 tests and API passed 2,492 tests. The browser job failed one unchanged
  narrow dark routing-toolbar geometry assertion (#479), with 540 tests passed.
  That failure is preserved and undergoing a focused independent control; it is
  not described as a green CI run or as introduced by this patch without proof.
  The queued formal review did not dispatch. Formal scans remain 0/3.
- Opposite-family review, fresh final audit and current all-green CI remain
  mandatory. This ledger is a publication checkpoint; later immutable verdicts
  and exact-head/current-target disposition are recorded on the PR and issue.

## Delivery boundaries

Engineering delivery: **not merged**. Owner acceptance: **not claimed**; downstream
real-provider checks #33/#205/#265 remain separate. Deployment: **not authorized
or performed**. No owner app, store, installed configuration or ports 4747/4748
are changed. Paid API fallback, overages and automatic purchases are prohibited.

Pending plans and D2–D5 stay pending. Owner context/layout approval and
visual/mascot review stay with the original refinement chat. Mac ownership and
existing review budgets are preserved. Deferred #738 is not admitted.

## Owner correction: PWA qualification transferred

The owner subsequently directed the originating refinement chat to hand the
remaining #720 PWA qualification to this implementation chat. The actual owner
message was independently read back before consuming the transfer. The corrected
handoff, live issue and manifest now admit #720 as research in batch B at
`delivery_priority: 1`. This supersedes the earlier ownership restriction, without
interrupting #619.

Continue from retained Windows synthetic-input evidence; it is not a native
microphone, wake/speech, sign-in, sleep/recovery or macOS qualification pass.
Coordinate disruptive native tests with the owner and Mac evidence with its
existing owner. Missing evidence stays inconclusive. #721 still needs plan
approval. A material runtime/platform choice still returns to the owner; no
replacement runtime, deployment, plan approval or deferred #738 work is admitted.

## Review checkpoint

Actual Claude Opus 5.5 at xhigh returned **READY FOR FINAL AUDIT** after all jobs
passed in CI run 46334223835 for `ba95de8468dc5f7bc1435b9e06342920556c989c`. The
[original review](../qa/2026-11-29-619-claude-readiness/review-1/review.md.txt) is
retained unchanged. Formal scans consumed: 1 of 3.

F1's protocol/readiness documentation correction is committed as
`753e154ab8367cc0d5b47c96bb9c63510dcf7465`; doc generation, formatting and diff checks
passed. Production code is unchanged. [Dispositions](../qa/2026-11-29-619-claude-readiness/review-1/coordinator-dispositions.json)
retain non-blocking follow-ups #743/#744 and existing real-provider acceptance in
#33/#205/#265 under #661. No repeated native side-effect qualification or broader
live turn-shape acceptance is claimed. #743/#744 do not enlarge the initial finite
priority-0 health pool or hold independent Goblin work.

The next publication requires current exact-head CI and fresh independent Astra
MAX sign-off. Later verdicts and the final current-head/target disposition are
recorded on the PR without rewriting the original reports. Engineering merge,
owner acceptance and deployment remain separate; none is claimed here.
