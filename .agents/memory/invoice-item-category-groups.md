---
name: Invoice item category groups
description: Presentation-only grouping of invoice item rows by transaction category in the create/edit dialog.
---

Show each distinct category as one header row and place its product rows beneath it. The green plus next to a category lets the user choose another category; if it already exists, reuse that group, otherwise create a group with a blank item. The product plus adds a row to that category. Keep each product's category ID on its item, and do not reorder the underlying item array merely to render groups. Existing invoices should group from their saved item categories; when a legacy item's category is blank, the edit form uses the invoice's category as its display fallback. Bulk VAT is intentionally not category-filtered: one chosen rate applies to every line in each selected unpaid invoice.

Every saved invoice item must have a nonblank name. When a category has no product selector, default new and legacy-empty item names to the category name (for example, “Giấy thi”). Course and warehouse rows get their names from the selected package/product. Manual surcharge rows default to the localized “Phụ thu” label, while selecting a configured surcharge uses its configured name. Keep this behavior consistent for create and edit.

Use underline-style controls in product rows rather than rounded input boxes.
For course packages, keep the explanatory note inside the same product row, directly beneath the package name; do not render it as a separate table row. Align monetary values consistently to the right within their columns.

**Why:** The user requires identifiable invoice lines and specified category-derived defaults while preserving the existing package, inventory, and surcharge selection flows. A legacy invoice can display a line under its invoice-level category even when that line has no saved category.

**How to apply:** Derive groups for display only. Preserve existing item IDs, category values, and array order in save payloads; category selection on a group header changes the category for every item in that group. If a future bulk action specifically filters by category, use an item's saved category first and the invoice category only when the item category is blank.
