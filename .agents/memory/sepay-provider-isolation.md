---
name: SePay provider isolation
description: Project scope for integrating SePay as an independent payment provider.
---

SePay is a separate payment provider and must remain independent of BIDV's configuration and callback flow.

**Why:** The user explicitly said SePay is independent and unrelated to BIDV.

**How to apply:** Keep SePay's account connection, webhook authentication, transaction matching, and tests provider-specific; do not reuse BIDV's service IDs, IP allowlist, checksum, or shared callback registry. Support multiple SePay profiles, each assigned to one or more locations, so shared and per-location accounts both work. End-to-end payment verification must use an app-generated QR with its EDU reference; SePay's setup QR tests bank API connectivity only.

The user approved supporting both a shared SePay connection and separate connections per location.

**Why:** SePay registration may be shared across locations or independently owned by each location.

Test-environment SePay callbacks are recorded for diagnosis only; only live profiles may update invoice payment status.

**Why:** Simulated or test transfers must not change financial records.

**How to apply:** Before matching a SePay event, verify the profile is live; keep the event visible as unmatched in test mode.
