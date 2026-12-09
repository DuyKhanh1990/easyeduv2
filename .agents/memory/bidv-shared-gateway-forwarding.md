---
name: BIDV shared-gateway forwarding
description: Security and routing rules for the common Easyeduv2 BIDV callback host.
---

`easyeduv2.easyedu.vn` is a test-only environment and the shared BIDV callback endpoint, separate from each center's BIDV settings. Keep its callback routing, registry, and secret separate from production. Center-specific settings belong to the owning center; route each registered service ID to that center. Self-routes use the local handler, remote routes forward to the center's handler. Never trust a plain `X-Gateway-Source` marker: authenticate internal forwards with a shared secret and timestamp, then still verify BIDV's checksum at the receiving center.

For BIDV inbound callbacks, preserve the allowlist of public BIDV source IPs (`203.201.56.254`, `203.201.58.254`, `203.201.59.254`, `203.201.59.251`, `203.201.59.252`); never add cluster/private proxy IPs such as `10.42.x.x` or `172.16.0.220`. The user's reported k3s ingress fix is `externalTrafficPolicy: Local`, which preserves the external source IP and forwards it via `X-Forwarded-For`. If the app still sees a private IP or returns 403, verify ingress forwarding and Express `trust proxy`/`req.ip` handling rather than widening the allowlist. Treat any temporary PAYBILL allow-all as test-only and remove it before validating the strict allowlist.

**Why:** Easyeduv2 is a test-only shared receiver, and k3s ingress with `externalTrafficPolicy: Cluster` previously SNATed BIDV's source to an internal IP before the application allowlist. The user reports switching to `Local`; private IPs must not be added to the allowlist.

**How to apply:** Enter center-specific BIDV settings at the owning center, but keep BIDV's callback URL on the designated shared host. Test with a test target and test secret first. Do not reuse the test registry/secret in production. Map service IDs to the right centers and preserve strict public IP checks at the shared receiver.
