import * as XLSX from "xlsx";

export type ExternalInvoiceRecord = Record<string, unknown>;

export type ExternalInvoiceMatch = {
  id: string;
  code: string;
  name: string;
  kind: "student" | "staff";
};

export type ExternalInvoiceExistingCode = {
  code: string | null;
  type: string;
  locationId: string | null;
};

export type ExternalInvoiceLookup = {
  people: ExternalInvoiceMatch[];
  existingInvoices: ExternalInvoiceExistingCode[];
};

export type ExternalInvoiceLookupBatch = {
  personCodes: string[];
  invoiceCodes: string[];
};

export function createExternalInvoiceLookupBatches(
  personCodes: string[],
  invoiceCodes: string[],
  batchSize = 1000,
): ExternalInvoiceLookupBatch[] {
  if (!Number.isInteger(batchSize) || batchSize < 1) {
    throw new Error("Kích thước lô đối chiếu phải là số nguyên dương.");
  }
  const batchCount = Math.max(
    Math.ceil(personCodes.length / batchSize),
    Math.ceil(invoiceCodes.length / batchSize),
  );
  return Array.from({ length: batchCount }, (_, index) => ({
    personCodes: personCodes.slice(index * batchSize, (index + 1) * batchSize),
    invoiceCodes: invoiceCodes.slice(index * batchSize, (index + 1) * batchSize),
  }));
}

export type QuickAdjustmentDraft = {
  id: string;
  sourceLabels: string[];
  code: string;
  name: string;
  valueAmount: string;
  valueType: "percent" | "vnd" | "";
  quantity: string;
  fromDate: string;
  toDate: string;
  needsReview: boolean;
};

export type ExternalInvoiceMissingReference = {
  field:
    | "Mã người dùng"
    | "Cơ sở"
    | "Danh mục thu"
    | "Danh mục chi"
    | "Danh mục chưa rõ loại"
    | "Giảm trừ / Khuyến mãi"
    | "Phụ thu"
    | "Lớp học";
  value: string;
};

export type AdjustmentResolution = {
  amount: number;
  keys: string[];
  unmatchedValues?: string[];
  manualRows?: {
    id: string;
    optionKey?: string;
    name: string;
    valueType: "amount";
    value: number;
    manualType: "direct" | "named";
  }[];
  error?: string;
  warning?: string;
};

export const normalizeImportText = (value: unknown) =>
  String(value ?? "")
    .replace(/[đĐ]/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

const legacyInvoiceCategoryAliases: Record<string, string> = {
  [normalizeImportText("Ví thành viên")]: "Đặt cọc",
  [normalizeImportText("Phí chuyển lớp")]: "Chuyển lớp",
};

export function mapExternalInvoiceCategory(value: string): string {
  const trimmed = value.trim();
  return legacyInvoiceCategoryAliases[normalizeImportText(trimmed)] ?? trimmed;
}

export function resolveExternalInvoiceCategory(
  value: string,
  invoiceType: "Thu" | "Chi" | null,
  categories: Array<{ name: string; type?: string | null }>,
) {
  const lookupName = mapExternalInvoiceCategory(value);
  if (!lookupName) return { lookupName, category: null, matchCount: 0 };
  const expectedType = invoiceType === "Thu" ? "income" : invoiceType === "Chi" ? "expense" : null;
  const matches = categories.filter(category =>
    normalizeImportText(category.name) === normalizeImportText(lookupName)
    && (!expectedType || !category.type || category.type === expectedType),
  );
  return {
    lookupName,
    category: matches.length === 1 ? matches[0] : null,
    matchCount: matches.length,
  };
}

export function aggregateMissingInvoiceReferences(
  rows: Array<{ references: ExternalInvoiceMissingReference[] }>,
): Array<{ field: ExternalInvoiceMissingReference["field"]; values: string[]; optional: boolean }> {
  const grouped = new Map<
    ExternalInvoiceMissingReference["field"],
    { field: ExternalInvoiceMissingReference["field"]; values: string[]; seen: Set<string>; optional: boolean }
  >();

  for (const { references } of rows) {
    for (const { field, value } of references) {
      if (!value) continue;
      let group = grouped.get(field);
      if (!group) {
        group = { field, values: [], seen: new Set<string>(), optional: field === "Lớp học" };
        grouped.set(field, group);
      }
      // Keep source spelling and punctuation intact; only exact duplicate values collapse.
      if (!group.seen.has(value)) {
        group.seen.add(value);
        group.values.push(value);
      }
    }
  }

  const fieldOrder: ExternalInvoiceMissingReference["field"][] = [
    "Mã người dùng",
    "Cơ sở",
    "Danh mục thu",
    "Danh mục chi",
    "Danh mục chưa rõ loại",
    "Giảm trừ / Khuyến mãi",
    "Phụ thu",
    "Lớp học",
  ];
  return [...grouped.values()]
    .map(({ field, values, optional }) => ({ field, values, optional }))
    .sort((a, b) => fieldOrder.indexOf(a.field) - fieldOrder.indexOf(b.field));
}

export function readExternalCell(record: ExternalInvoiceRecord, aliases: string[]) {
  const wanted = new Set(aliases.map(normalizeImportText));
  const found = Object.entries(record).find(([key]) => wanted.has(normalizeImportText(key)));
  return found?.[1] ?? "";
}

export function parseImportMoney(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(value);
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const cleaned = raw.replace(/[^\d-]/g, "");
  if (!cleaned || cleaned === "-") return null;
  const parsed = Number.parseInt(cleaned, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseQuickAdjustment(value: string) {
  const suffixMatch = value.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
  const suffixAmount = suffixMatch ? parseImportMoney(suffixMatch[2]) : null;
  const name = suffixAmount !== null && suffixMatch?.[1].trim()
    ? suffixMatch[1].trim()
    : value.trim();
  const percentMatch = name.match(/(\d+(?:[.,]\d+)?)\s*%/);
  if (percentMatch) {
    return {
      name,
      valueAmount: percentMatch[1].replace(",", "."),
      valueType: "percent" as const,
    };
  }
  if (suffixAmount !== null) {
    return { name, valueAmount: String(suffixAmount), valueType: "vnd" as const };
  }
  return { name, valueAmount: "", valueType: "" as const };
}

export function buildQuickAdjustmentDrafts(
  values: string[],
  type: "promotion" | "surcharge",
  existingCodes: string[],
): QuickAdjustmentDraft[] {
  const grouped = new Map<string, QuickAdjustmentDraft>();
  const usedCodes = new Set(existingCodes.map(code => code.trim().toUpperCase()).filter(Boolean));
  const prefix = type === "promotion" ? "IMP-KM" : "IMP-PT";

  for (const sourceLabel of values) {
    const parsed = parseQuickAdjustment(sourceLabel);
    const key = normalizeImportText(parsed.name) || parsed.name.trim().toLocaleLowerCase();
    if (!key) continue;
    const existing = grouped.get(key);
    if (existing) {
      if (!existing.sourceLabels.includes(sourceLabel)) existing.sourceLabels.push(sourceLabel);
      if (existing.valueAmount !== parsed.valueAmount || existing.valueType !== parsed.valueType) {
        existing.valueAmount = "";
        existing.valueType = "";
        existing.needsReview = true;
      }
      continue;
    }

    const stem = normalizeImportText(parsed.name).toUpperCase().slice(0, 24) || "MUC";
    let code = `${prefix}-${stem}`;
    let suffix = 2;
    while (usedCodes.has(code.toUpperCase())) {
      const tail = `-${suffix++}`;
      code = `${prefix}-${stem.slice(0, 50 - prefix.length - tail.length)}${tail}`;
    }
    usedCodes.add(code.toUpperCase());
    grouped.set(key, {
      id: `${type}-${grouped.size + 1}`,
      sourceLabels: [sourceLabel],
      code,
      name: parsed.name,
      valueAmount: parsed.valueAmount,
      valueType: parsed.valueType,
      quantity: "",
      fromDate: "",
      toDate: "",
      needsReview: false,
    });
  }

  return [...grouped.values()];
}

export function parseImportDate(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    const parts = [
      value.getFullYear(),
      String(value.getMonth() + 1).padStart(2, "0"),
      String(value.getDate()).padStart(2, "0"),
      String(value.getHours()).padStart(2, "0"),
      String(value.getMinutes()).padStart(2, "0"),
    ];
    return `${parts[0]}-${parts[1]}-${parts[2]}T${parts[3]}:${parts[4]}:00+07:00`;
  }
  const raw = String(value ?? "").trim();
  if (!raw) return null;
  const ymd = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (ymd) {
    const [, y, m, d, hh = "0", mm = "0", ss = "0"] = ymd;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}T${hh.padStart(2, "0")}:${mm.padStart(2, "0")}:${ss.padStart(2, "0")}+07:00`;
  }
  const dmy = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?/);
  if (dmy) {
    const [, d, m, y, hh = "0", mm = "0", ss = "0"] = dmy;
    return `${y}-${m.padStart(2, "0")}-${d.padStart(2, "0")}T${hh.padStart(2, "0")}:${mm.padStart(2, "0")}:${ss.padStart(2, "0")}+07:00`;
  }
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const parsed = XLSX.SSF.parse_date_code(Number(raw));
    if (parsed) {
      return `${parsed.y}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}T${String(parsed.H ?? 0).padStart(2, "0")}:${String(parsed.M ?? 0).padStart(2, "0")}:${String(Math.floor(parsed.S ?? 0)).padStart(2, "0")}+07:00`;
    }
  }
  return null;
}

export function mapInvoiceType(value: unknown): "Thu" | "Chi" | null {
  const normalized = normalizeImportText(value);
  if (["phieuthu", "thu", "income", "receipt"].includes(normalized)) return "Thu";
  if (["phieuchi", "chi", "expense", "payment"].includes(normalized)) return "Chi";
  return null;
}

export function mapPaymentMethod(value: unknown): "cash" | "transfer" | "deposit_wallet" | "card" | "installment" | null {
  const normalized = normalizeImportText(value);
  if (!normalized) return null;
  if (normalized.includes("chuyenkhoan") || ["transfer", "bank"].includes(normalized)) return "transfer";
  if (normalized.includes("tienmat") || normalized === "cash") return "cash";
  if (normalized.includes("vidatcoc") || normalized === "depositwallet") return "deposit_wallet";
  if (normalized.includes("quetthe") || ["card", "creditcard"].includes(normalized)) return "card";
  if (normalized.includes("tragop") || normalized.includes("installment")) return "installment";
  return null;
}

export function mapInvoiceStatus(value: unknown): "paid" | "confirmed" | "unpaid" | null {
  const normalized = normalizeImportText(value);
  if (normalized === "dathanhtoan" || normalized === "paid") return "paid";
  if (normalized === "daxacnhan" || normalized === "confirmed") return "confirmed";
  if (normalized === "chuathanhtoan" || normalized === "unpaid") return "unpaid";
  return null;
}

function configuredAmount(option: any, baseAmount: number) {
  const value = Number.parseFloat(String(option?.valueAmount ?? "0")) || 0;
  return normalizeImportText(option?.valueType) === "percent"
    ? Math.round(baseAmount * value / 100)
    : Math.round(value);
}

export function resolveImportedAdjustment(
  value: unknown,
  options: any[],
  baseAmount: number,
): AdjustmentResolution {
  const raw = String(value ?? "").trim();
  if (!raw) return { amount: 0, keys: [], manualRows: [] };

  const wholeValueIsNumeric = /^[\d\s.,₫đ-]+$/i.test(raw);
  const segments = (wholeValueIsNumeric ? [raw] : raw.split(/[,，;；|\n]+/))
    .map(part => part.trim())
    .filter(Boolean);
  const matched = new Map<string, { option: any; amount: number }>();
  const unresolved: string[] = [];
  const manualRows: {
    id: string;
    optionKey?: string;
    name: string;
    valueType: "amount";
    value: number;
    manualType: "direct" | "named";
  }[] = [];

  for (const segment of segments) {
    const normalizedSegment = normalizeImportText(segment);
    const option = [...options].sort((a, b) =>
      normalizeImportText(b?.name).length - normalizeImportText(a?.name).length,
    ).find((item) => {
      const name = normalizeImportText(item?.name);
      return name && normalizedSegment.includes(name);
    });
    if (!option) {
      if (/^[\d\s.,₫đ-]+$/i.test(segment)) {
        const manualAmount = parseImportMoney(segment);
        if (manualAmount !== null && manualAmount > 0) {
          manualRows.push({
            id: `manual-adjustment-${manualRows.length + 1}`,
            name: "Nhập tay",
            valueType: "amount",
            value: manualAmount,
            manualType: "direct",
          });
        }
      } else unresolved.push(segment);
      continue;
    }

    const inside = segment.match(/\(([^)]*)\)/)?.[1];
    const numeric = inside ? parseImportMoney(inside) : null;
    const configured = configuredAmount(option, baseAmount);
    let amount = configured;
    if (numeric !== null) {
      const configuredValue = Number.parseFloat(String(option?.valueAmount ?? "0")) || 0;
      const isSmallQuantity = numeric >= 0 && numeric <= 100
        && normalizeImportText(option?.valueType) !== "percent"
        && configuredValue > 1000;
      if (!isSmallQuantity) {
        if (numeric !== configured) {
          manualRows.push({
            id: `manual-adjustment-${manualRows.length + 1}`,
            name: String(option.name ?? "Điều chỉnh"),
            valueType: "amount",
            value: numeric,
            manualType: "named",
          });
          continue;
        }
        amount = numeric;
      } else {
        amount = configured * numeric;
      }
    }
    const previous = matched.get(String(option.id));
    if (previous) {
      manualRows.push({
        id: `manual-adjustment-${manualRows.length + 1}`,
        name: String(option.name ?? "Điều chỉnh"),
        valueType: "amount",
        value: amount,
        manualType: "named",
      });
    } else {
      matched.set(String(option.id), { option, amount });
    }
  }

  if (unresolved.length > 0) {
    return {
      amount: 0,
      keys: [],
      unmatchedValues: unresolved,
      error: `Không đối chiếu được cấu hình: ${unresolved.join(", ")}`,
    };
  }

  const amount = [...matched.values()].reduce((sum, entry) => sum + entry.amount, 0);
  const manualAmount = manualRows.reduce((sum, row) => sum + row.value, 0);
  if (matched.size > 0 || manualRows.length > 0) {
    return {
      amount: amount + manualAmount,
      keys: [...matched.keys()].filter(Boolean),
      manualRows,
      warning: manualRows.length ? "Đã giữ riêng các khoản có số tiền ghi trực tiếp trong file." : undefined,
    };
  }

  return { amount: 0, keys: [], error: `Không nhận diện được dữ liệu: ${raw}` };
}

export function resolveImportedAdjustmentsForNetTotal(
  netTotal: number,
  promotionValue: unknown,
  promotionOptions: any[],
  surchargeValue: unknown,
  surchargeOptions: any[],
) {
  let promotion = resolveImportedAdjustment(promotionValue, promotionOptions, netTotal);
  let surcharge = resolveImportedAdjustment(surchargeValue, surchargeOptions, netTotal);
  if (promotion.error || surcharge.error) {
    return { baseAmount: netTotal, promotion, surcharge, error: promotion.error || surcharge.error };
  }

  for (let attempt = 0; attempt < 30; attempt += 1) {
    const baseAmount = Math.round(netTotal + promotion.amount - surcharge.amount);
    if (baseAmount < 0) {
      return {
        baseAmount,
        promotion,
        surcharge,
        error: "Số tiền sau điều chỉnh không thể quy đổi thành số tiền trước giảm trừ/phụ phí.",
      };
    }

    const nextPromotion = resolveImportedAdjustment(promotionValue, promotionOptions, baseAmount);
    const nextSurcharge = resolveImportedAdjustment(surchargeValue, surchargeOptions, baseAmount);
    if (nextPromotion.error || nextSurcharge.error) {
      return { baseAmount, promotion: nextPromotion, surcharge: nextSurcharge, error: nextPromotion.error || nextSurcharge.error };
    }

    if (nextPromotion.amount === promotion.amount && nextSurcharge.amount === surcharge.amount) {
      return { baseAmount, promotion: nextPromotion, surcharge: nextSurcharge };
    }

    promotion = nextPromotion;
    surcharge = nextSurcharge;
  }

  return {
    baseAmount: Math.round(netTotal + promotion.amount - surcharge.amount),
    promotion,
    surcharge,
    error: "Không thể ổn định số tiền giảm trừ/phụ phí theo cấu hình phần trăm.",
  };
}

export function calculateImportedInvoiceAllocation(
  netTotal: number,
  promotionAmount: number,
  configuredSurchargeAmount: number,
  surchargeLineAmounts: number[],
) {
  const totalAmount = Math.round(netTotal + promotionAmount - configuredSurchargeAmount);
  const surchargeLineTotal = surchargeLineAmounts.reduce((sum, amount) => sum + amount, 0);
  const mainItemAmount = totalAmount - surchargeLineTotal;
  const error = totalAmount < 0
    ? "Không thể tính số tiền trước giảm trừ/phụ phí."
    : mainItemAmount < 0
      ? "Phụ phí nhập trực tiếp lớn hơn số tiền gốc sau đối chiếu."
      : promotionAmount > mainItemAmount
        ? "Giảm trừ lớn hơn đơn giá của dòng chính sau khi tách phụ phí nhập trực tiếp."
        : undefined;
  return { totalAmount, surchargeLineTotal, mainItemAmount, error };
}
