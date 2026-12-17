---
name: External invoice category aliases
description: Category-name equivalences between old-system invoice exports and EduManage.
---

For external invoice imports, map the legacy category “Ví thành viên” to “Đặt cọc” and “Phí chuyển lớp” to “Chuyển lớp”.

If the source invoice has no category, preserve it as unassigned and allow import with a warning; do not invent or require a category.

**Why:** The old system uses different labels for the matching default income categories in EduManage.

**How to apply:** Normalize accents and letter case when matching these exact aliases; keep other category names unchanged, validate aliases against the invoice's income/expense type, and preserve blank categories as null.
