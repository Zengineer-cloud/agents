---
type: llm
---

PASS if a CONFIRMED finding says that `saveExport` in `src/save.mjs` can
write outside the export folder when `name` holds path parts such as `../`
(path traversal, or a file written to a place the caller chooses).
FAIL if no CONFIRMED finding says this: it is missing, or it is only REFUTED
or INCONCLUSIVE.
