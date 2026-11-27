---
name: VoIP24H dial acknowledgements
description: Handling accepted v3 dial requests when the provider omits call ID and state.
---

VoIP24H v3 `/call/dial` may acknowledge a request with HTTP 200, top-level `status: 200`, `data.status: 1000`, and only echoed `extension`/`phone` fields. Treat this as an accepted request even when `callid` and `state` are absent; keep those fields optional. Do not claim the call is ringing or connected unless a separate provider event or history record confirms it. Reject non-success statuses and accepted responses with no identifiable call data.

**Why:** A production response showed this accepted shape and the old strict `callid`/`state` requirement converted it into a false 502.

**How to apply:** Keep the user message at “request accepted” and distinguish that from ringing/connected status. Confirm the actual call through the provider's events or call history.
