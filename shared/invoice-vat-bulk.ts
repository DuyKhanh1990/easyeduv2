export const INVOICE_VAT_BULK_GROUPS = [
  "tuition",
  "promotion",
  "surcharge",
  "warehouse",
  "other",
] as const;

export type InvoiceVatBulkGroup = typeof INVOICE_VAT_BULK_GROUPS[number];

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

export interface InvoiceVatBulkItem {
  category?: string | null;
  promotionAmount?: string | number | null;
  promotionKeys?: unknown;
  manualPromotionRows?: unknown;
  subtotal?: string | number | null;
  packageType?: string | null;
  storeProductId?: string | null;
}

function toArray(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  if (typeof value !== "string" || !value.trim()) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function hasPromotion(item: InvoiceVatBulkItem): boolean {
  const amount = Number.parseFloat(String(item.promotionAmount ?? "0")) || 0;
  return amount > 0
    || toArray(item.promotionKeys).length > 0
    || toArray(item.manualPromotionRows).length > 0;
}

export function invoiceItemMatchesVatBulkGroups(
  item: InvoiceVatBulkItem,
  groups: readonly InvoiceVatBulkGroup[],
  options: {
    invoiceWidePromotionActive?: boolean;
    fallbackCategory?: string | null;
  } = {},
): boolean {
  if (groups.length === 0) return false;

  const itemCategory = String(item.category ?? "").trim();
  const category = (itemCategory || String(options.fallbackCategory ?? "").trim()).toLocaleLowerCase("vi");
  const isTuition = category.includes("học phí") || category.includes("tuition");
  const isPromotionCategory =
    category.includes("khuyến mãi") || category.includes("promotion") || category.includes("discount");
  const isSurcharge = category.includes("phụ thu") || category.startsWith("surcharge");
  const packageType = String(item.packageType ?? "").trim().toLocaleLowerCase("vi");
  const isWarehouse = category === "kho" || packageType === "kho" || Boolean(item.storeProductId);
  const hasInvoiceWidePromotion = Boolean(
    options.invoiceWidePromotionActive
    && !isSurcharge
    && (Number.parseFloat(String(item.subtotal ?? "0")) || 0) > 0,
  );

  return groups.some((group) => {
    switch (group) {
      case "tuition":
        return isTuition;
      case "promotion":
        return isPromotionCategory || hasPromotion(item) || hasInvoiceWidePromotion;
      case "surcharge":
        return isSurcharge;
      case "warehouse":
        return isWarehouse;
      case "other":
        return !isTuition && !isPromotionCategory && !isSurcharge && !isWarehouse;
      default:
        return false;
    }
  });
}
