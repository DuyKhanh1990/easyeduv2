---
name: E-invoice tuition item name
description: How the invoice-note checkbox controls Mắt Bão tuition item names.
---

**Rule:** For an invoice line in the “Học phí” category, use its current product/package name when the checkbox is off. When the checkbox is on, use the full invoice note verbatim; prefer `note`, and fall back to `description` only when `note` is blank or missing. Do not inspect product-name or note contents to decide whether they qualify. Keep promotions and surcharges unchanged.

**Why:** The user confirmed that the category group identifies the tuition line, while the checkbox alone chooses between the existing product name and the full note. The note may contain any text and must not be filtered by its wording.

**How to apply:** Identify tuition-category rows from their category assignment, not by searching product names or note contents. Resolve the note source consistently for preview and every signing route. If checked, pass the resolved text unchanged; if unchecked, keep the current product/package name. Leave promotions and surcharges on their existing mapping.
