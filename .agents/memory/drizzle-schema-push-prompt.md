---
name: Drizzle schema push prompt
description: Schema pushes can hang on drift or add duplicate foreign keys when legacy names differ.
---

## Rule
When `drizzle-kit push` detects an unrelated destructive change and requires an interactive confirmation, do not approve truncation just to apply an additive schema change. Keep the Drizzle schema as the source of truth and apply only the verified additive development DDL through the database migration workflow.

**Why:** The project database may contain existing rows that are unrelated to the requested change; accepting the prompt can destroy them. The CLI can also stall at “Pulling schema from database” while the managed development database remains reachable through the database SQL tool.

**How to apply:** First inspect the proposed drift and confirm the target columns/table are absent. If `drizzle-kit push` stalls while pulling the full schema, confirm the development target and use `scripts/push-db-direct.ts --only-table=<new-table>` to sync only the requested additive table and its indexes; verify the result before restarting. Never force unrelated destructive changes or target production through this shortcut.

## Legacy foreign-key name drift
The table-limited direct push helper checks foreign keys by generated constraint name. On a legacy table where the same relationship exists under an older name, it can add a duplicate foreign-key constraint.

**Why:** A development push of an additive fund-transfer column added equivalent constraints alongside existing legacy constraints.

**How to apply:** Before using the direct helper on an existing table, inspect its live foreign-key definitions and compare column/reference/action definitions, not just constraint names. Prefer a push path that skips equivalent constraints; do not rerun the helper blindly.