---
name: Automatic schedule invoice VAT
description: VAT behavior for tuition invoices generated from the class scheduling dialog.
---

Class scheduling, enrollment, free-class scheduling, and extensions select one VAT rate per student row. Apply it to the tuition amount after promotion plus surcharge: `max(0, base - promotion + surcharge)`. New automatic invoices default to No VAT (`-1`), distinct from 0%; both produce zero tax. Keep saved invoice rates unchanged. Store the rate and VAT amount on the invoice item; when the legacy surcharge adjustment is split into its own line during editing, its VAT is the residual at the same rate.

**Why:** The user specified one shared rate for the student's tuition, discount, and surcharge, with no changes to existing promotion or surcharge calculations.

**Why:** The user later requested No VAT as the default suggestion for new invoices and automatic invoice dialogs, without changing saved invoices.

**How to apply:** Keep each dialog limited to its configured promotion/surcharge choices. Use the shared invoice VAT rates and calculation helper in each matching auto-invoice path, and preserve line-level VAT through invoice loading/editing.
