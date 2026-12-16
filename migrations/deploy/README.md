# Deploy SQL migrations

`shared/schema.ts` is the source of truth for database tables and columns. The
Argo `db-setup` job runs `sync-schema-additive.ts` before
`apply-deploy-migrations.ts`, so a migration must work when schema objects
already exist.

## Rules

- Declare new tables and columns in `shared/schema.ts`.
- Use `IF NOT EXISTS` for migration DDL that creates tables, columns, and indexes.
- PostgreSQL does not support `ADD CONSTRAINT IF NOT EXISTS`. Use a `DO $$` block
  that checks `pg_constraint` by source column and referenced table/column before
  adding a foreign key; do not rely only on a constraint name.
- Make seed and backfill statements safe to run repeatedly, using
  `ON CONFLICT DO NOTHING` or `NOT EXISTS`.
- Never edit a migration already applied to production. Add a new migration with
  the next sequence number instead.

`npm run build` runs `lint:migrations`. Migrations `0001–0009` are a legacy
baseline: findings are warnings and do not fail the build. Migrations `0010`
and later fail the build when unsafe DDL is found.
