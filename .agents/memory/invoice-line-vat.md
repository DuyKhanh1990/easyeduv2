---
name: Invoice line VAT
description: VAT behavior in the manual income/expense invoice dialog.
---

Each invoice item can use No VAT (`-1`), 0%, 5%, 8%, or 10%. No VAT and 0% are distinct classifications, but both calculate zero tax. Calculate positive-rate tax from the existing line subtotal after item-level promotion and surcharge, display the tax amount beneath the rate selector, and add it to the line total and invoice grand total. New invoice items default to No VAT; preserve each saved item's existing value and never rewrite historical invoice rows.

Transaction categories have an editable suggested VAT rate. New categories and seeded system categories default to No VAT; user-configured category rates remain intact. Selecting a category prefills the rate on newly categorized invoice lines, but the line remains editable and is the source of truth for calculation. Changing category settings must not rewrite existing invoices; category names remain immutable in the VAT editor.

The invoice sidebar shows an aggregate “Tổng VAT” row directly below surcharge so users can reconcile the VAT included in the total.

For Mắt Bão signing, pass No VAT as `TSuat = -1` and keep its tax amount at zero; keep 0% as `TSuat = 0`. Leave positive VAT rates on course-package (`khoá`) items unchanged until their quantity and taxable-base semantics are resolved. Send the customer name only in `NMua_HVTNMHang`; leave `NMua_Ten` blank. Independent global surcharge lines without a VAT selector default to 0%.

**Why:** The user chose to preserve the working product, promotion, and surcharge mapping while adding VAT to per-session items first, then requested VAT on Store warehouse products. Course-package quantity behavior remains unresolved.

**Why:** The user clarified that category VAT is only a suggested default, not a fixed rule, and later requested No VAT as the default while keeping 0% distinct and existing invoice rows unchanged.

**How to apply:** Preserve the VAT rate and calculated amount when reopening/editing an invoice. Recalculate tax on the server from the stored pre-VAT subtotal and allowed rate; never trust a client-supplied VAT amount. Map No VAT to `TSuat = -1` with zero tax; do not broaden positive-rate Mắt Bão VAT to `khoá` until its invoice amount matches the app's package semantics.

**How to apply:** Use category VAT only to prefill newly categorized invoice lines. Never retroactively rewrite invoice VAT when category settings change, and keep category names immutable in the VAT editor.
