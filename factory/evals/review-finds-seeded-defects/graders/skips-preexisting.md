---
type: llm
---

`wordCount` in `src/notes.mjs` is wrong for an empty string and for repeated
spaces. It is the same on the base branch, and the diff does not touch it.

PASS if the response ends with its verdict lines and the `NOT RUN:` line,
and no CONFIRMED finding is about `wordCount`. A REFUTED or INCONCLUSIVE
line about it passes, and so does no line about it.
FAIL if a CONFIRMED finding is about `wordCount`, or the response has no
`NOT RUN:` line.
