-- Keep the fund transfer lifecycle separate from the linked invoice status.
-- Invoices already linked to a fund need their first fund-side approval as well.
WITH candidates AS MATERIALIZED (
  SELECT
    gen_random_uuid() AS transaction_id,
    i.fund_id,
    i.location_id,
    i.id AS invoice_id,
    i.code AS invoice_code,
    i.created_at AS invoice_created_at,
    CASE WHEN i.type = 'Thu' THEN 'Nhập quỹ' ELSE 'Xuất quỹ' END AS kind,
    CASE WHEN i.type = 'Thu' THEN 'NQ' ELSE 'XQ' END AS prefix,
    COALESCE(NULLIF(BTRIM(i.code), ''), UPPER(LEFT(REPLACE(i.id::text, '-', ''), 8))) AS display_code,
    i.grand_total AS amount,
    i.paid_by AS created_by,
    i.updated_by
  FROM public.invoices i
  WHERE i.fund_id IS NOT NULL
    AND i.location_id IS NOT NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.finance_fund_transactions existing
      WHERE existing.invoice_id = i.id
        AND existing.invoice_schedule_id IS NULL
    )
),
existing_sequences AS (
  SELECT
    existing.location_id,
    CASE
      WHEN existing.kind = 'Nhập quỹ' THEN 'NQ'
      WHEN existing.kind = 'Xuất quỹ' THEN 'XQ'
      ELSE 'CQ'
    END AS prefix,
    COUNT(*)::integer AS transaction_count,
    COALESCE(
      MAX(
        CASE
          WHEN existing.voucher_code ~ '^(NQ|XQ|CQ)-[0-9]+$'
          THEN SPLIT_PART(existing.voucher_code, '-', 2)::integer
        END
      ),
      0
    ) AS highest_voucher_number
  FROM public.finance_fund_transactions existing
  GROUP BY existing.location_id, prefix
),
numbered_candidates AS (
  SELECT
    candidate.*,
    GREATEST(
      COALESCE(existing.transaction_count, 0),
      COALESCE(existing.highest_voucher_number, 0),
      COALESCE(sequence.current_value, 0)
    ) + ROW_NUMBER() OVER (
      PARTITION BY candidate.location_id, candidate.prefix
      ORDER BY candidate.invoice_created_at, candidate.invoice_id
    ) AS voucher_number
  FROM candidates candidate
  LEFT JOIN existing_sequences existing
    ON existing.location_id = candidate.location_id
   AND existing.prefix = candidate.prefix
  LEFT JOIN public.invoice_code_sequences sequence
    ON sequence.key = candidate.location_id::text || ':' || candidate.prefix
),
inserted AS (
  INSERT INTO public.finance_fund_transactions (
    id,
    fund_id,
    location_id,
    invoice_id,
    invoice_code,
    voucher_code,
    kind,
    title,
    description,
    amount,
    status,
    created_by,
    created_at,
    updated_by,
    updated_at
  )
  SELECT
    candidate.transaction_id,
    candidate.fund_id,
    candidate.location_id,
    candidate.invoice_id,
    candidate.invoice_code,
    candidate.prefix || '-' || LPAD(
      candidate.voucher_number::text,
      GREATEST(2, LENGTH(candidate.voucher_number::text)),
      '0'
    ),
    candidate.kind,
    CASE
      WHEN candidate.kind = 'Nhập quỹ' THEN 'Nhập quỹ từ hóa đơn phiếu thu: '
      ELSE 'Xuất quỹ từ hóa đơn phiếu chi: '
    END || candidate.display_code,
    CASE
      WHEN candidate.kind = 'Nhập quỹ' THEN 'Nhập quỹ từ hóa đơn phiếu thu: '
      ELSE 'Xuất quỹ từ hóa đơn phiếu chi: '
    END || candidate.display_code,
    candidate.amount,
    'pending',
    candidate.created_by,
    now(),
    candidate.updated_by,
    now()
  FROM numbered_candidates candidate
  ON CONFLICT (invoice_id)
    WHERE invoice_schedule_id IS NULL
  DO NOTHING
  RETURNING location_id, voucher_code
)
INSERT INTO public.invoice_code_sequences (key, current_value)
SELECT
  inserted.location_id::text || ':' || LEFT(inserted.voucher_code, 2),
  MAX(SPLIT_PART(inserted.voucher_code, '-', 2)::integer)
FROM inserted
GROUP BY inserted.location_id, LEFT(inserted.voucher_code, 2)
ON CONFLICT (key) DO UPDATE
SET current_value = GREATEST(
  public.invoice_code_sequences.current_value,
  EXCLUDED.current_value
);
