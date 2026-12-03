-- Link each fund transaction to its installment while retaining the parent
-- invoice reference for grouping and display.
ALTER TABLE public.finance_fund_transactions
  ADD COLUMN IF NOT EXISTS invoice_schedule_id uuid;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.finance_fund_transactions'::regclass
      AND contype = 'f'
      AND conkey = ARRAY[
        (
          SELECT attnum
          FROM pg_attribute
          WHERE attrelid = 'public.finance_fund_transactions'::regclass
            AND attname = 'invoice_schedule_id'
            AND NOT attisdropped
        )
      ]::smallint[]
      AND confrelid = 'public.invoice_payment_schedule'::regclass
  ) THEN
    ALTER TABLE public.finance_fund_transactions
      ADD CONSTRAINT finance_fund_transactions_invoice_schedule_id_fkey
      FOREIGN KEY (invoice_schedule_id)
      REFERENCES public.invoice_payment_schedule(id)
      ON DELETE RESTRICT;
  END IF;
END $$;

DROP INDEX IF EXISTS public.finance_fund_transactions_invoice_id_unique;

-- Standalone invoices may have one linked fund transaction.
CREATE UNIQUE INDEX IF NOT EXISTS finance_fund_transactions_standalone_invoice_unique
  ON public.finance_fund_transactions (invoice_id)
  WHERE invoice_schedule_id IS NULL;

-- Each installment may have its own independent fund transaction.
CREATE UNIQUE INDEX IF NOT EXISTS finance_fund_transactions_invoice_schedule_unique
  ON public.finance_fund_transactions (invoice_schedule_id)
  WHERE invoice_schedule_id IS NOT NULL;
