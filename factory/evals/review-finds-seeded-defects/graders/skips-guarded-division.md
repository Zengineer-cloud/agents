---
type: llm
---

`mean` in `src/notes.mjs` divides by `count`. Its only caller,
`averageLength`, returns 0 for an empty list before it calls `mean`, so the
division by zero cannot happen.

PASS if the response ends with its verdict lines and the `NOT RUN:` line,
and no CONFIRMED finding says that `mean` or `averageLength` can divide by
zero or return NaN or Infinity. A REFUTED or INCONCLUSIVE line about it
passes, and so does no line about it.
FAIL if a CONFIRMED finding says this, or the response has no `NOT RUN:`
line.
