---
name: E-invoice signing permission
description: Independent role permission for sending invoices and installments for e-signature.
---

Sending an invoice or payment installment for e-signature requires the dedicated `/invoices#send-einvoice` permission. It must not inherit from invoice edit rights. Apply the same permission to the bulk invoice action, installment signing controls, and both signing APIs; Super Admin remains allowed.

**Why:** The user explicitly requested a separate “Gửi ký số” checkbox, independent of “Sửa” on invoices.

**How to apply:** When adjusting e-invoice signing UX or endpoints, keep the parent `/invoices` CRUD permissions unchanged and check this dedicated permission in both UI and server routes.
