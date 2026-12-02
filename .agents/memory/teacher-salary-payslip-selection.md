---
name: Teacher salary payslip selection
description: Visibility and row scope for exporting a teacher's salary slip.
---

**Rule:** Show the payslip export button only when exactly one teacher is selected in the teacher filter and at least one salary row checkbox is selected. Location and salary-package filters do not affect button visibility. Export only the checked rows. The printout uses Times New Roman, lists only rows with positive pay, and calculates class/session/hour/student totals only from paid work. Keep print output monochrome.

**Why:** The user explicitly separated the teacher filter from row selection and defined the payslip as a confirmation of compensation actually earned; zero-pay work should not appear or inflate the summary.

**How to apply:** Gate visibility on the teacher-filter selection count and nonempty checked-row selection. Build the export from checked row keys only; do not infer export scope from location/package filters or every visible row. Derive printable lines and summary cards from sessions/classes with positive salary, and reset all backgrounds to white with black text in print media.
