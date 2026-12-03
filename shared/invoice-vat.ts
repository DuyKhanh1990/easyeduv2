export const NO_VAT_RATE = -1 as const;
export const TAXABLE_INVOICE_VAT_RATES = [0, 5, 8, 10] as const;
export const INVOICE_VAT_RATES = [NO_VAT_RATE, ...TAXABLE_INVOICE_VAT_RATES] as const;

export type InvoiceVatRate = typeof INVOICE_VAT_RATES[number];

export function formatInvoiceVatRate(value: number): string {
  return value === NO_VAT_RATE ? "No VAT" : `${value}%`;
}

export function isInvoiceVatRate(value: number): value is InvoiceVatRate {
  return INVOICE_VAT_RATES.includes(value as InvoiceVatRate);
}

export function isTaxableInvoiceVatRate(value: number): value is typeof TAXABLE_INVOICE_VAT_RATES[number] {
  return TAXABLE_INVOICE_VAT_RATES.includes(value as typeof TAXABLE_INVOICE_VAT_RATES[number]);
}

export function calculateInvoiceVatAmount(taxableAmount: number, rate: number): number {
  if (!isInvoiceVatRate(rate)) {
    throw new Error("Tỷ lệ VAT không hợp lệ.");
  }
  if (rate === NO_VAT_RATE) return 0;
  return Math.round(Math.max(0, Number(taxableAmount) || 0) * rate / 100);
}
