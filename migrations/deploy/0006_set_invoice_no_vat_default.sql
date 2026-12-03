-- New customer invoice rows and transaction-category suggestions default to No VAT.
ALTER TABLE public.invoice_items
  ALTER COLUMN vat_rate SET DEFAULT -1;

ALTER TABLE public.finance_transaction_categories
  ALTER COLUMN vat_rate SET DEFAULT -1;

-- Update only seeded system suggestions; historical invoice item tax rates remain untouched.
UPDATE public.finance_transaction_categories
SET vat_rate = -1
WHERE is_default = true
  AND vat_rate = 0;
