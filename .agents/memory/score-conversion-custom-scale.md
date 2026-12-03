---
name: Custom score conversion scales
description: Keep custom and preset score conversions on the same scoring path and preserve configured output scales.
---

**Rule:** Preset and Custom score-conversion templates use the same scoring engine. New templates carry an explicit scale version, and their configured converted range is authoritative. Older unversioned Custom templates used a hidden 0–100 default; derive their effective maximum from the saved mapping values at read time, including old assessment snapshots, without writing the normalized values back to a customer database.

**Why:** The user expects custom conversions to behave like presets and old customer records to work after a code deployment, while production databases remain untouched by the code fix.

**How to apply:** Keep calculation and score display type-agnostic. Expose raw and converted ranges/units in the shared editor, validate mappings against the configured range, and normalize legacy configuration and snapshots only in read responses.
