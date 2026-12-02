import { isTuitionInvoiceItemCategory } from "@shared/einvoice-item-mapping";

export { isTuitionInvoiceItemCategory } from "@shared/einvoice-item-mapping";

export type TuitionWalletInvoiceItem = {
  category?: string | null;
  subtotal?: string | number | null;
};

export function sumTuitionInvoiceItemSubtotals(items: TuitionWalletInvoiceItem[]): number {
  return (items ?? []).reduce((sum, item) => {
    if (!isTuitionInvoiceItemCategory(item.category)) return sum;
    const amount = Number.parseFloat(String(item.subtotal ?? "0"));
    return sum + (Number.isFinite(amount) ? amount : 0);
  }, 0);
}

export function computeTuitionWalletAmount(
  grandTotal: number,
  items: TuitionWalletInvoiceItem[],
): number {
  const nonTuitionTotal = (items ?? []).reduce((sum, item) => {
    if (isTuitionInvoiceItemCategory(item.category)) return sum;
    const amount = Number.parseFloat(String(item.subtotal ?? "0"));
    return sum + (Number.isFinite(amount) ? amount : 0);
  }, 0);
  return Math.max(0, grandTotal - nonTuitionTotal);
}
