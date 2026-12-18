---
name: External invoice zero-net rows
description: How legacy invoice imports represent fully discounted invoices.
---

In the legacy invoice import file, “Số tiền” is the amount after discount and surcharge. A zero value can represent a legitimate invoice where the pre-discount amount is fully offset by a discount (for example, 149,000 VND gross minus a 149,000 VND discount).

**Why:** the user clarified that these rows are valid and should not be lost merely because the net amount is zero.

**How to apply:** keep the reconstructed gross and discount on the invoice, preserve a zero final total and zero collected amount, and only reject zero-net rows when the adjustment data does not reconcile or the row is otherwise invalid.
