ALTER TABLE public.finance_fund_transactions
  ADD COLUMN IF NOT EXISTS voucher_code varchar(50);

WITH numbered AS (
  SELECT
    id,
    location_id,
    CASE
      WHEN kind = 'Nhập quỹ' THEN 'NQ'
      WHEN kind = 'Xuất quỹ' THEN 'XQ'
      ELSE 'CQ'
    END AS prefix,
    ROW_NUMBER() OVER (
      PARTITION BY location_id,
        CASE
          WHEN kind = 'Nhập quỹ' THEN 'NQ'
          WHEN kind = 'Xuất quỹ' THEN 'XQ'
          ELSE 'CQ'
        END
      ORDER BY created_at, id
    ) AS sequence_number
  FROM public.finance_fund_transactions
)
UPDATE public.finance_fund_transactions AS transaction
SET voucher_code = numbered.prefix || '-' || LPAD(
  numbered.sequence_number::text,
  GREATEST(2, LENGTH(numbered.sequence_number::text)),
  '0'
)
FROM numbered
WHERE transaction.id = numbered.id
  AND transaction.voucher_code IS NULL;

INSERT INTO public.invoice_code_sequences (key, current_value)
SELECT
  numbered.location_id::text || ':' || numbered.prefix,
  GREATEST(
    MAX(numbered.sequence_number)::integer,
    COALESCE(
      MAX(
        CASE
          WHEN numbered.voucher_code ~ ('^' || numbered.prefix || '-[0-9]+$')
          THEN SPLIT_PART(numbered.voucher_code, '-', 2)::integer
        END
      ),
      0
    )
  )
FROM (
  SELECT
    location_id,
    voucher_code,
    CASE
      WHEN kind = 'Nhập quỹ' THEN 'NQ'
      WHEN kind = 'Xuất quỹ' THEN 'XQ'
      ELSE 'CQ'
    END AS prefix,
    ROW_NUMBER() OVER (
      PARTITION BY location_id,
        CASE
          WHEN kind = 'Nhập quỹ' THEN 'NQ'
          WHEN kind = 'Xuất quỹ' THEN 'XQ'
          ELSE 'CQ'
        END
      ORDER BY created_at, id
    ) AS sequence_number
  FROM public.finance_fund_transactions
) AS numbered
GROUP BY numbered.location_id, numbered.prefix
ON CONFLICT (key) DO UPDATE
SET current_value = GREATEST(
  public.invoice_code_sequences.current_value,
  EXCLUDED.current_value
);

ALTER TABLE public.finance_fund_transactions
  ALTER COLUMN voucher_code SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS finance_fund_transactions_location_voucher_code_unique
  ON public.finance_fund_transactions (location_id, voucher_code);
