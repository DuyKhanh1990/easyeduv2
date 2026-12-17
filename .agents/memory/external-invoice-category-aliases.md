---
name: External invoice category aliases
description: Category-name equivalences between old-system invoice exports and EduManage.
---

For external invoice imports, map the legacy category “Ví thành viên” to “Đặt cọc” and “Phí chuyển lớp” to “Chuyển lớp”.

**Why:** The old system uses different labels for the matching default income categories in EduManage.

**How to apply:** Normalize accents and letter case when matching these exact aliases; keep other category names unchanged and continue validating against the invoice's income/expense type.
