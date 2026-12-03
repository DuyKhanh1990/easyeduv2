import {
  getMatBaoInvoiceItemName,
  getMatBaoInvoiceNote,
  getMatBaoInvoiceQuantity,
  getMatBaoInvoiceSourceName,
} from "@shared/einvoice-item-mapping";

export type EInvoicePreviewInvoice = {
  id: string;
  code?: string | null;
  category?: string | null;
  description?: string | null;
  note?: string | null;
  totalAmount?: string | null;
  grandTotal?: string | null;
  invoicePromotionAmount?: string | null;
  invoicePromotionName?: string | null;
  invoicePromotionKeys?: string[] | null;
  invoiceSurchargeAmount?: string | null;
  invoiceSurchargeKeys?: string[] | null;
  items?: EInvoicePreviewItem[];
};

type EInvoicePreviewItem = {
  packageName: string;
  packageType?: string | null;
  category?: string | null;
  currentPackageName?: string | null;
  unitPrice?: string | null;
  quantity?: number | null;
  promotionAmount?: string | null;
  promotionKeys?: string[] | null;
  surchargeAmount?: string | null;
  surchargeKeys?: string[] | null;
};

export type EInvoicePreviewPromotion = {
  id: string;
  name: string;
  type: string;
  valueAmount?: string | null;
  valueType?: string | null;
};

export type EInvoicePreviewTarget = {
  key: string;
  invoiceId: string;
  scheduleLabel?: string | null;
};

type PreviewLine = {
  kind: "Hàng hóa" | "Khuyến mãi" | "Phụ thu";
  name: string;
};

function parseAmount(value: string | number | null | undefined): number {
  const parsed = Number.parseFloat(String(value ?? "0"));
  return Number.isFinite(parsed) ? parsed : 0;
}

function stringKeys(keys: string[] | null | undefined): string[] {
  return Array.isArray(keys) ? keys.filter(Boolean) : [];
}

function getAdjustmentNames(
  keys: string[] | null | undefined,
  type: "promotion" | "surcharge",
  totalAmount: number,
  baseAmount: number,
  promotions: EInvoicePreviewPromotion[],
): string[] {
  const codes = stringKeys(keys);
  if (codes.length === 0 || totalAmount <= 0) return [];

  const matched = codes
    .map((code) => promotions.find((promotion) => promotion.id === code))
    .filter((promotion): promotion is EInvoicePreviewPromotion => Boolean(promotion) && promotion!.type === type);

  if (matched.length === 0) {
    return [type === "promotion" ? "Khuyến mãi" : "Phụ thu"];
  }

  const result = matched.map((promotion) => {
    const value = parseAmount(promotion.valueAmount);
    const amount = promotion.valueType === "vnd"
      ? value
      : (baseAmount * value) / 100;
    return { name: promotion.name, amount: Math.max(0, Math.round(amount)) };
  });
  const sum = result.reduce((total, item) => total + item.amount, 0);
  const diff = Math.round(totalAmount) - sum;
  if (diff !== 0 && result.length > 0) {
    result[result.length - 1].amount = Math.max(0, result[result.length - 1].amount + diff);
  }
  return result.filter((item) => item.amount > 0).map((item) => item.name);
}

function buildInvoiceLines(
  invoice: EInvoicePreviewInvoice,
  useNoteAsTuitionItemName: boolean,
  promotions: EInvoicePreviewPromotion[],
): PreviewLine[] {
  const lines: PreviewLine[] = [];
  const items = invoice.items ?? [];

  if (items.length > 0) {
    for (const item of items) {
      const category = item.category || invoice.category;
      const unitPrice = parseAmount(item.unitPrice);
      const isSurchargeLine = String(item.category ?? "").toLowerCase() === "phụ thu";
      const quantity = isSurchargeLine ? 1 : getMatBaoInvoiceQuantity(item.packageType, item.quantity);
      const baseAmount = unitPrice * quantity;
      lines.push({
        kind: "Hàng hóa",
        name: getMatBaoInvoiceItemName(
          category,
          getMatBaoInvoiceSourceName(category, item.packageName, item.currentPackageName),
          getMatBaoInvoiceNote(invoice.note, invoice.description),
          useNoteAsTuitionItemName,
        ),
      });

      const itemPromotions = getAdjustmentNames(
        item.promotionKeys,
        "promotion",
        parseAmount(item.promotionAmount),
        baseAmount,
        promotions,
      );
      for (const name of itemPromotions) {
        lines.push({ kind: "Khuyến mãi", name: `Khuyến mãi: ${name}` });
      }

      const itemSurcharges = getAdjustmentNames(
        item.surchargeKeys,
        "surcharge",
        Math.max(0, parseAmount(item.surchargeAmount)),
        baseAmount,
        promotions,
      );
      for (const name of itemSurcharges) {
        lines.push({ kind: "Phụ thu", name: `Phụ thu: ${name}` });
      }
    }
  } else {
    const fallbackName = invoice.category || invoice.description || "Học phí";
    lines.push({
      kind: "Hàng hóa",
      name: getMatBaoInvoiceItemName(
        fallbackName,
        fallbackName,
          getMatBaoInvoiceNote(invoice.note, invoice.description),
        useNoteAsTuitionItemName,
      ),
    });
  }

  const invoicePromotionAmount = parseAmount(invoice.invoicePromotionAmount);
  if (invoicePromotionAmount > 0) {
    if (invoice.invoicePromotionName) {
      lines.push({ kind: "Khuyến mãi", name: invoice.invoicePromotionName });
    } else {
      const names = getAdjustmentNames(
        invoice.invoicePromotionKeys,
        "promotion",
        invoicePromotionAmount,
        parseAmount(invoice.totalAmount),
        promotions,
      );
      lines.push(...names.map((name) => ({ kind: "Khuyến mãi" as const, name })));
    }
  }

  const invoiceSurcharges = getAdjustmentNames(
    invoice.invoiceSurchargeKeys,
    "surcharge",
    parseAmount(invoice.invoiceSurchargeAmount),
    parseAmount(invoice.totalAmount),
    promotions,
  );
  lines.push(...invoiceSurcharges.map((name) => ({
    kind: "Phụ thu" as const,
    name: `Phụ thu: ${name}`,
  })));

  return lines;
}

function buildScheduleLine(
  invoice: EInvoicePreviewInvoice,
  scheduleLabel: string,
  useNoteAsTuitionItemName: boolean,
): PreviewLine[] {
  const baseName = invoice.category || invoice.description || "Học phí";
  const name = getMatBaoInvoiceItemName(
    baseName,
    baseName,
    getMatBaoInvoiceNote(invoice.note, invoice.description),
    useNoteAsTuitionItemName,
  );
  return [{ kind: "Hàng hóa", name: `${name} — ${scheduleLabel}` }];
}

export function EInvoiceSigningPreview({
  targets,
  invoicesById,
  promotions,
  useNoteAsTuitionItemName,
  isLoading,
  error,
}: {
  targets: EInvoicePreviewTarget[];
  invoicesById: Record<string, EInvoicePreviewInvoice>;
  promotions: EInvoicePreviewPromotion[];
  useNoteAsTuitionItemName: boolean;
  isLoading: boolean;
  error: boolean;
}) {
  return (
    <section className="min-h-[220px] rounded-md border bg-muted/20 p-3" data-testid="einvoice-name-preview">
      <h3 className="mb-2 text-sm font-semibold">Thông tin danh mục/hàng hóa</h3>
      {isLoading ? (
        <p className="text-xs text-muted-foreground">Đang tải nội dung sẽ gửi sang Mắt Bão...</p>
      ) : error ? (
        <p className="text-xs text-destructive">Không tải được dữ liệu xem trước. Vui lòng thử lại trước khi gửi.</p>
      ) : targets.length === 0 ? (
        <p className="text-xs text-muted-foreground">Chưa xác định được hóa đơn đã chọn.</p>
      ) : (
        <div className="max-h-[360px] space-y-3 overflow-y-auto pr-1">
          {targets.map((target) => {
            const invoice = invoicesById[target.invoiceId];
            const lines = invoice
              ? target.scheduleLabel
                ? buildScheduleLine(invoice, target.scheduleLabel, useNoteAsTuitionItemName)
                : buildInvoiceLines(invoice, useNoteAsTuitionItemName, promotions)
              : [];

            return (
              <div key={target.key} className="border-b pb-2 last:border-b-0 last:pb-0">
                <div className="mb-1 text-xs font-medium text-foreground">
                  {invoice?.code || target.invoiceId}
                  {target.scheduleLabel ? ` · ${target.scheduleLabel}` : ""}
                </div>
                {!invoice ? (
                  <p className="text-xs text-destructive">Không tìm thấy chi tiết hóa đơn.</p>
                ) : (
                  <ol className="list-decimal space-y-1 pl-5 text-xs">
                    {lines.map((line, index) => (
                      <li key={`${target.key}-${index}`}>
                        <span className="mr-1 inline-block rounded bg-muted px-1 py-0.5 text-[10px] text-muted-foreground">
                          {line.kind}
                        </span>
                        <span className="break-words">{line.name}</span>
                      </li>
                    ))}
                  </ol>
                )}
              </div>
            );
          })}
        </div>
      )}
      {useNoteAsTuitionItemName && !isLoading && !error && (
        <p className="mt-2 border-t pt-2 text-[11px] text-muted-foreground">
          Dòng học phí dùng nội dung ghi chú; khuyến mãi và phụ thu giữ nguyên tên.
        </p>
      )}
    </section>
  );
}
