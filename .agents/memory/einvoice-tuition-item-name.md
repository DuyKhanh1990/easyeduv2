---
name: E-invoice tuition item name
description: How the invoice-note checkbox controls Mắt Bão tuition item names.
---

**Rule:** When “use note as tuition item name” is checked, use the full invoice note as the item name for tuition-category rows. The category is only the scope guard that keeps promotions and surcharges unchanged; it is not the source of the replacement name. Category matching must tolerate capitalization, spacing, and Vietnamese accent normalization.

**Why:** The user confirmed that a row grouped under “HỌC PHÍ” should use the invoice note as its name when the checkbox is selected; capitalization in the stored category must not silently revert to the package name.

**How to apply:** Pass the invoice note unchanged as the candidate item name. Normalize the category before matching canonical tuition categories, and preserve existing names for unchecked flags, blank notes, promotions, and surcharges.
