# Verification for #820 and #823

Name the recorded Exit, its incoming decision route when present, and a limit only when that decision recorded it on limit-reached. Show the result and run id. Otherwise attribute no cause.

R0 · Documentation records existing behavior. Only `apps/plugin-codex/plugin/graphgoblin/skills/run-loop/SKILL.md` changes.

Engine tests covered a direct Exit and pass and duration limits. A separate attribution test distinguished an earlier unrelated limit. A historical exhausted run took an authored decision without a recorded limit. The 4 supplemental runs passed 142 tests in total.

Two independent reviewers each passed code and behavior for the same candidate tree. The JSON files retain the six before and after receipt pairs and both verdicts. The compressed diff contains the exact reviewed change.

How an agent follows the updated skill on a deployed build remains a recommended follow-up check.
