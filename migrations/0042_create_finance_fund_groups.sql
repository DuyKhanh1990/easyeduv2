CREATE TABLE "finance_fund_groups" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" varchar(255) NOT NULL,
  "is_system" boolean DEFAULT false NOT NULL,
  "sort_order" integer DEFAULT 0 NOT NULL,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX "finance_fund_groups_name_unique_idx"
  ON "finance_fund_groups" (lower("name"));
CREATE INDEX "finance_fund_groups_sort_order_idx"
  ON "finance_fund_groups" ("sort_order", "name");

ALTER TABLE "finance_funds"
  ADD COLUMN "group_id" uuid REFERENCES "finance_fund_groups"("id") ON DELETE RESTRICT;
CREATE INDEX "finance_funds_group_location_idx"
  ON "finance_funds" ("group_id", "location_id");

INSERT INTO "finance_fund_groups" ("name", "is_system", "sort_order")
VALUES
  ('QUỸ NGÂN HÀNG', true, 1),
  ('QUỸ TIỀN MẶT', true, 2)
ON CONFLICT DO NOTHING;
