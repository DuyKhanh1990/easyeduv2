---
name: Teacher salary payslip selection
description: Visibility and row scope for exporting a teacher's salary slip.
---

**Rule:** Show the payslip export button only when exactly one teacher is selected in the teacher filter and at least one salary row checkbox is selected. Location and salary-package filters do not affect button visibility. Export only the checked rows.

**Why:** The user explicitly separated the teacher filter from row selection: a single teacher scopes the payslip, while selected rows determine which classes or salary lines are included.

**How to apply:** Gate visibility on the teacher-filter selection count and nonempty checked-row selection. Build the export from checked row keys only; do not infer export scope from location/package filters or every visible row.
