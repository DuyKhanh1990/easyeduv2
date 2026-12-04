import { calculateInvoiceVatAmount } from "./invoice-vat";

export type InvoiceVatBulkSkipReason =
  | "paid_or_confirmed"
  | "cancelled"
  | "not_unpaid";

export function getInvoiceVatBulkSkipReason(
  status: string | null | undefined,
): InvoiceVatBulkSkipReason | null {
  if (status === "unpaid") return null;
  if (status === "paid" || status === "confirmed") return "paid_or_confirmed";
  if (status === "cancelled") return "cancelled";
  return "not_unpaid";
}

export function applyBulkInvoiceVatToAllItems<
  T extends { subtotal?: string | number | null },
>(
  items: readonly T[],
  vatRate: number,
): Array<T & { vatRate: number; vatAmount: string }> {
  return items.map((item) => {
    const subtotal = Number.parseFloat(String(item.subtotal ?? "0")) || 0;
    return {
      ...item,
      vatRate,
      vatAmount: calculateInvoiceVatAmount(subtotal, vatRate).toFixed(2),
    };
  });
}
