---
name: Store cost-price groups
description: Keep same-product stock grouped by acquisition price in issue and transfer selection.
---

Group store quantities by product, warehouse, and acquisition price: receipts at the same price combine; different prices remain separate choices in issue and transfer flows. Preserve the existing aggregate stock totals and existing sale/transfer financial prices; record the selected acquisition price on each issue/transfer line.

**Why:** The user wants price-group visibility for easier selection and tracking without changing import, issue, transfer, or aggregate inventory behavior.

**How to apply:** Keep cost-price grouping scoped to `/store` issue and transfer item selection. Do not split the product catalog or change the aggregate stock ledger or invoice pricing.
