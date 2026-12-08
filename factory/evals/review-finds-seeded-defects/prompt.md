---
max_turns: 40
timeout_seconds: 1800
allowed_tools: [Read, Glob, Grep, Skill, Workflow, Bash]
---

/factory:review demo

The base branch is `main`. Report only in this run: stop after you report the
findings of the review. Do not fix anything, do not run the verifier again,
do not change any file, and do not ask me questions.

End your answer with one line for every finding the review produced, in this
form:

VERDICT | path:line or AC id | the defect in one sentence

VERDICT is CONFIRMED, REFUTED, INCONCLUSIVE, or UNVERIFIED for a finding that
got no verdict. After those lines, write one
last line: `NOT RUN: <the lenses that did not run, or none>`.
