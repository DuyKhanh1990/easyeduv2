CREATE TABLE IF NOT EXISTS "finance_fund_groups" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" varchar(255) NOT NULL,
  "is_system" boolean DEFAULT false NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS "finance_fund_groups_name_unique_idx"
  ON "finance_fund_groups" (lower("name"));
CREATE INDEX IF NOT EXISTS "finance_fund_groups_sort_order_idx"
  ON "finance_fund_groups" ("sort_order", "name");

ALTER TABLE "finance_funds"
  ADD COLUMN IF NOT EXISTS "group_id" uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint AS c
    JOIN pg_attribute AS source_column
      ON source_column.attrelid = c.conrelid
      AND source_column.attnum = ANY(c.conkey)
      AND source_column.attname = 'group_id'
      AND NOT source_column.attisdropped
    JOIN pg_attribute AS target_column
      ON target_column.attrelid = c.confrelid
      AND target_column.attnum = ANY(c.confkey)
      AND target_column.attname = 'id'
      AND NOT target_column.attisdropped
    WHERE c.contype = 'f'
      AND c.conrelid = 'public.finance_funds'::regclass
      AND c.confrelid = 'public.finance_fund_groups'::regclass
      AND c.conkey = ARRAY[source_column.attnum]::smallint[]
      AND c.confkey = ARRAY[target_column.attnum]::smallint[]
      AND c.confdeltype = 'r'
  ) THEN
    ALTER TABLE public.finance_funds
      ADD CONSTRAINT finance_funds_group_id_finance_fund_groups_id_fk
      FOREIGN KEY (group_id)
      REFERENCES public.finance_fund_groups(id)
      ON DELETE RESTRICT;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "finance_funds_group_location_idx"
  ON "finance_funds" ("group_id", "location_id");

INSERT INTO "finance_fund_groups" ("name", "is_system", "sort_order")
VALUES
  ('QUỸ NGÂN HÀNG', true, 1),
  ('QUỸ TIỀN MẶT', true, 2)
ON CONFLICT DO NOTHING;
