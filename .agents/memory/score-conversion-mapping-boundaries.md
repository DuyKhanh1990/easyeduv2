---
name: Score conversion mapping boundaries
description: Inclusive/exclusive endpoint behavior for displayed raw-score conversion ranges.
---

Configured mapping ranges should be non-overlapping and cover the valid raw-score scale. For integer scores, the next range starts one point after the previous upper bound: use 0–10 then 11–20. If the configured minimum is 0, a mapping may start at 0 or 1. A fractional increment is inferred from the entered score values. Do not present a shared displayed endpoint as a contiguous range.

**Why:** Users read displayed “Từ–Đến” bounds as inclusive, so repeating an endpoint looks overlapping. The section's “Bước điểm thô” is only a convenience for generating mappings; users may edit ranges manually, so it must not determine readiness. Missing valid raw scores have no conversion and must not silently become zero.

**How to apply:** Readiness checks should require full coverage from rawMinScore through rawMaxScore based on entered bounds and actual score granularity, with no gaps or overlaps. Use rawStep only when generating ranges. Preserve deterministic lookup for legacy records that share an endpoint unless a separate migration is requested.