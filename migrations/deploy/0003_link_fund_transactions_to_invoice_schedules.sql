-- Link each fund transaction to its installment while retaining the parent
-- invoice reference for grouping and display.
ALTER TABLE public.finance_fund_transactions
  ADD COLUMN invoice_schedule_id uuid
  REFERENCES public.invoice_payment_schedule(id) ON DELETE RESTRICT;

DROP INDEX IF EXISTS public.finance_fund_transactions_invoice_id_unique;

-- Standalone invoices may have one linked fund transaction.
CREATE UNIQUE INDEX finance_fund_transactions_standalone_invoice_unique
  ON public.finance_fund_transactions (invoice_id)
  WHERE invoice_schedule_id IS NULL;

-- Each installment may have its own independent fund transaction.
CREATE UNIQUE INDEX finance_fund_transactions_invoice_schedule_unique
  ON public.finance_fund_transactions (invoice_schedule_id)
  WHERE invoice_schedule_id IS NOT NULL;
