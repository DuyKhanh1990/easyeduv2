---
name: BIDV reconciliation boundary
description: Reconciliation must be an additive read-only finance surface until the bank flow and reconciliation samples are formally validated.
---

The existing BIDV getbill/paybill routes, checksum behavior, invoice settlement side effects, and provider settings are a protected boundary. New reconciliation work should read existing transaction, virtual-account, and invoice data through separate services/routes and must not alter those flows.

The BIDV small-merchant/Terminal product is a separate integration, not an extension of the enterprise invoice callback. Keep the existing enterprise flow unchanged; use separate terminal lifecycle, configuration, webhook parsing, and storage. Reuse cryptographic helpers only after confirming they match the new BIDV specification.

**Why:** The user explicitly confirmed that the current BIDV connection and payment flow are stable and must not be changed while reconciliation is introduced.

**How to apply:** Keep enterprise `/api/bidv/getbill` and `/api/bidv/paybill` behavior intact. For any small-merchant work, first verify the new callback and invoice-matching contract with BIDV, then isolate its routes and data. Reconciliation remains read-only until separately reviewed and approved.