import { isInvoiceVatRate } from "@shared/invoice-vat";

type InvoiceVatSource = {
  vatRate?: number | string | null;
  subtotal?: number | string | null;
  unitPrice?: number | string | null;
  quantity?: number | null;
};

function parseAmount(value: number | string | null | undefined): number {
  const amount = Number.parseFloat(String(value ?? "0"));
  return Number.isFinite(amount) ? amount : 0;
}

export function getUniformScheduleVatRate(items: InvoiceVatSource[]): number | null {
  const rates = new Set<number>();

  for (const item of items) {
    const lineAmount = item.subtotal === null || item.subtotal === undefined
      ? parseAmount(item.unitPrice) * (item.quantity ?? 1)
      : parseAmount(item.subtotal);
    if (lineAmount <= 0) continue;

    const rate = Number(item.vatRate ?? 0);
    if (!isInvoiceVatRate(rate)) {
      throw new Error("Tỷ lệ VAT của hóa đơn không hợp lệ.");
    }
    rates.add(rate);
  }

  if (rates.size > 1) {
    throw new Error("Hóa đơn có nhiều mức VAT; không thể ký một đợt bằng một dòng thuế suất.");
  }

  return rates.size === 1 ? [...rates][0] : null;
}

export function splitGrossScheduleAmount(
  grossAmount: number,
  vatRate: number,
): { price: number; taxAmount: number } {
  if (!Number.isFinite(grossAmount) || grossAmount < 0) {
    throw new Error("Số tiền đợt thanh toán không hợp lệ.");
  }
  if (!isInvoiceVatRate(vatRate)) {
    throw new Error("Tỷ lệ VAT của đợt thanh toán không hợp lệ.");
  }

  const gross = Math.round(grossAmount);
  if (vatRate <= 0) {
    return { price: gross, taxAmount: 0 };
  }

  const taxAmount = Math.round((gross * vatRate) / (100 + vatRate));
  return { price: gross - taxAmount, taxAmount };
}
