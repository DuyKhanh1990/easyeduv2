---
name: Shared production and workspace database
description: Production and the Replit workspace share data, even when they run different code versions.
---

The workspace `DATABASE_URL` is the testing database for this project; do not assume it is the production database.

**Why:** The user corrected the earlier assumption and confirmed that `DATABASE_URL` is connected for testing.

**How to apply:** Use `DATABASE_URL` for authorized test schema changes. Continue to confirm the production target separately and follow the documented tenant rollout workflow before production schema changes.
