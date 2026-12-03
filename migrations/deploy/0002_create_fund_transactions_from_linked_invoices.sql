-- Keep the fund transfer lifecycle separate from the linked invoice status.
-- Invoices already linked to a fund need their first fund-side approval as well.
INSERT INTO public.finance_fund_transactions (
  fund_id,
  location_id,
  invoice_id,
  invoice_code,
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
  i.fund_id,
  i.location_id,
  i.id,
  i.code,
  CASE WHEN i.type = 'Thu' THEN 'Nhập quỹ' ELSE 'Xuất quỹ' END,
  CASE
    WHEN i.type = 'Thu' THEN 'Nhập quỹ từ hóa đơn phiếu thu: '
    ELSE 'Xuất quỹ từ hóa đơn phiếu chi: '
  END || COALESCE(NULLIF(BTRIM(i.code), ''), UPPER(LEFT(REPLACE(i.id::text, '-', ''), 8))),
  CASE
    WHEN i.type = 'Thu' THEN 'Nhập quỹ từ hóa đơn phiếu thu: '
    ELSE 'Xuất quỹ từ hóa đơn phiếu chi: '
  END || COALESCE(NULLIF(BTRIM(i.code), ''), UPPER(LEFT(REPLACE(i.id::text, '-', ''), 8))),
  i.grand_total,
  'pending',
  i.paid_by,
  COALESCE(i.paid_at, i.updated_at, i.created_at),
  i.updated_by,
  i.updated_at
FROM public.invoices i
WHERE i.fund_id IS NOT NULL
  AND i.location_id IS NOT NULL
ON CONFLICT (invoice_id) DO NOTHING;
