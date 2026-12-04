---
name: Bulk invoice payment eligibility
description: How bulk invoice edits distinguish genuinely paid invoices from stale summary statuses.
---

Bulk finance operations that are restricted to unpaid invoices must check recorded paid amounts and paid/confirmed installments, not rely on the invoice's summary status alone. A stale `partial` status with zero paid amount and only unpaid installments remains eligible; actual partial payments, paid installments, and paid/confirmed invoices must be skipped.

**Why:** Invoice list rows may derive their visible payment status from installment records, while bulk handlers inspect the stored invoice status. The two can diverge and incorrectly skip an unpaid invoice.

**How to apply:** For bulk changes to unpaid invoices, lock and inspect the invoice and its schedules together, then decide eligibility from actual payment records before changing totals or schedules.
