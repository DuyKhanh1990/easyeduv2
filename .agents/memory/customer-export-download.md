---
name: Customer export download
description: User experience and reliability requirements for Customers Excel downloads.
---

Customers should be able to click Download at any time and receive the current export without seeing or managing temporary tokens. Preserve streamed workbook delivery for large exports. Any short-lived handoff state must be shared by all app processes serving the same production database, bound to the requesting user, expire, and be consumed once.

**Why:** Users reported intermittent expiry errors because export tickets existed only in one process's memory.

**How to apply:** Keep ticket state in the tenant's shared database, not process-local memory. Apply the additive ticket table to each customer database before rolling out code that reads it. Do not change export filters, permissions, selected columns, or workbook contents as part of a reliability fix.

For streamed XLSX downloads, estimate capped column widths from the header and first output batch before committing the header, then wrap later overlong cells rather than rescanning or buffering the full export.

**Why:** Exact auto-fit requires a second full data pass or holding the workbook in memory, which adds avoidable load for large customer lists.

**How to apply:** Keep workbook streaming and batch sizes intact; use a practical maximum width so exceptionally long values wrap instead of creating unusably wide columns.
