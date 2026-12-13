# Verification for #814 and #815

Operators learn what an export carries, what they must transfer separately, which destination paths to update, and what validation can establish before publishing.

R0 · Documentation records existing behavior. Only `docs/guide/02-build-a-loop.md` changes.

The Windows checks covered an absent command that passes import validation and fails at launch. The guide suite also detected an unmarked example in the negative control. The 2 supplemental runs passed 3 tests in total.

Two independent reviewers each passed code and behavior for the same candidate tree. The JSON files retain the six before and after receipt pairs and both verdicts. The compressed diff contains the exact reviewed change.

Moving a loop between two deployed gateways remains a recommended follow-up check.
