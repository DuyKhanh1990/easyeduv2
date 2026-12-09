---
name: SePay provider isolation
description: Project scope for integrating SePay as an independent payment provider.
---

SePay is a separate payment provider and must remain independent of BIDV's configuration and callback flow.

**Why:** The user explicitly said SePay is independent and unrelated to BIDV.

**How to apply:** Keep SePay's account connection, webhook authentication, transaction matching, and tests provider-specific; do not reuse BIDV's service IDs, IP allowlist, checksum, or shared callback registry.
