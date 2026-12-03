ALTER TABLE public.finance_fund_transactions
  ADD COLUMN IF NOT EXISTS recipient_name varchar(255);
