---
name: BIDV PAYBILL checksum scope
description: Security boundary when considering an IP-allowlist fallback for PAYBILL.
---

PAYBILL's current checksum covers only `trans_id` and `amount`; unlike GETBILL, it does not bind `service_id` or `customer_id`. Do not treat checksum presence alone as a safe replacement for the production source-IP allowlist.

**Why:** A proposed GETBILL-style fallback for changing proxy/NAT source IPs could let an untrusted request reach settlement logic with identity fields not authenticated by the current checksum.

**How to apply:** Prefer correcting trusted-proxy/client-IP handling or the network allowlist. Before permitting unlisted PAYBILL sources, confirm BIDV's signing contract and require authenticated binding of the routing/customer identity plus transaction replay protection.
