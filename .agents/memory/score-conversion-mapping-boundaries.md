---
name: Score conversion mapping boundaries
description: Inclusive/exclusive endpoint behavior for displayed raw-score conversion ranges.
---

Configured mapping ranges should be non-overlapping and cover the valid raw-score scale. For discrete scores, the next range starts one configured raw step after the previous upper bound: with step 1, use 0–10 then 11–20; with step 0.5, use 0–10 then 10.5–20. Do not present a shared displayed endpoint as a contiguous range.

**Why:** Users read displayed “Từ–Đến” bounds as inclusive, so repeating an endpoint looks overlapping. Missing valid raw scores have no conversion and must not silently become zero.

**How to apply:** Readiness checks should require full coverage from rawMinScore through rawMaxScore using the configured rawStep, with no gaps or overlaps. Preserve deterministic lookup for legacy records that share an endpoint unless a separate migration is requested.