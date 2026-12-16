ALTER TABLE "finance_funds"
  ADD COLUMN "parent_fund_id" uuid REFERENCES "finance_funds"("id") ON DELETE RESTRICT;

CREATE INDEX "finance_funds_parent_fund_idx"
  ON "finance_funds" ("parent_fund_id");
