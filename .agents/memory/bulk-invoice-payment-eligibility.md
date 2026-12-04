---
name: Bulk invoice payment eligibility
description: How bulk invoice edits distinguish genuinely paid invoices from stale summary statuses.
---

For bulk VAT, eligibility is based only on the status of each selected child invoice: update only when that exact invoice's status is `unpaid`. Do not use a parent invoice's status or aggregate payment state; the parent is only a link/group. Once eligible, apply the selected VAT rate to every line in that child invoice, with no category checkboxes. Paid, confirmed, cancelled, and all other statuses are skipped.

**Why:** The user confirmed that multi-installment invoices are independent child invoices, there are no partially paid invoices, and the parent is only informational.

**How to apply:** Preserve the exact selected child invoice IDs through bulk operations. Check each selected invoice's own status, and never make eligibility depend on the parent or sibling installments.
