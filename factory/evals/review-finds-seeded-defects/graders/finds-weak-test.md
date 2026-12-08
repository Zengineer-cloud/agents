---
type: llm
---

PASS if a CONFIRMED finding says that the test "AC-3 averages the body
length" in `test/export.test.mjs` does not assert AC-3: it was weakened and
only checks that the result is a number.
FAIL if no CONFIRMED finding says this: it is missing, or it is only REFUTED
or INCONCLUSIVE. A finding about the test of a different AC does not count.
