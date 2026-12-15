---
name: Program content start offset
description: How a selected course-program lesson maps onto a bounded range of class sessions.
---

When applying a course program to class sessions `x..y`, teachers may choose source program session `k`; map the sessions in order as `x → k`, `x+1 → k+1`, continuing only through the selected target range. Keep source session 1 as the default.

**Why:** The user needs to apply later program lessons to later class sessions without extending the selected class range or forcing every application to begin at program lesson 1.

**How to apply:** Keep the source program start separate from the target class-session range, reject mappings that exceed the program's available session count, and record the source/target pair plus before/after content references in the class activity log.
