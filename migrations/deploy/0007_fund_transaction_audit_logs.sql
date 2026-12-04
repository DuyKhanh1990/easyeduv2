CREATE TABLE IF NOT EXISTS public.finance_fund_transaction_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id uuid NOT NULL,
  voucher_code varchar(50),
  action varchar(30) NOT NULL,
  user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  location_id uuid REFERENCES public.locations(id) ON DELETE SET NULL,
  old_content jsonb,
  new_content jsonb,
  created_at timestamp NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS finance_fund_transaction_audit_transaction_idx
  ON public.finance_fund_transaction_audit_logs (transaction_id);

CREATE INDEX IF NOT EXISTS finance_fund_transaction_audit_created_at_idx
  ON public.finance_fund_transaction_audit_logs (created_at);

CREATE INDEX IF NOT EXISTS finance_fund_transaction_audit_location_created_at_idx
  ON public.finance_fund_transaction_audit_logs (location_id, created_at);
