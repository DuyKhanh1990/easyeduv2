---
name: Custom score conversion scales
description: Keep custom and preset score conversions on the same scoring path and preserve configured output scales.
---

**Rule:** Preset and Custom score-conversion templates use the same scoring engine. Template type changes initial defaults and labels only; it must not change score lookup or denominator behavior. `convertedMinScore`, `convertedMaxScore`, and `convertedUnit` are explicit configuration and must remain unchanged when saving. Reject mapping scores outside that declared scale instead of silently widening the scale.

**Why:** The user expects a custom conversion to behave exactly like a preset once its sections, ranges, units, and mappings are entered. A custom template may start with a generic 0–100 default, but that default must be editable and must not override the scale the user configures.

**How to apply:** Keep calculation and score display type-agnostic. Expose raw and converted ranges/units in the shared editor, validate mappings against the configured range, and preserve assessment snapshots separately from shared template edits.
