export type FundImportKind = "Nhập quỹ" | "Xuất quỹ" | "Chuyển quỹ";

export type FundImportPreviewSummary = {
  totalRows: number;
  voucherCounts: Record<FundImportKind, number>;
  rowCounts: Record<FundImportKind, number>;
  fundNames: Array<{ name: string; rowCount: number }>;
  unknownTypeRows: number;
  missingVoucherRows: number;
  duplicateVoucherGroups: number;
  transferRows: number;
  transferPairs: number;
  malformedTransferGroups: number;
};

export type FundJsonPreviewSummary = FundImportPreviewSummary & {
  declaredTotal: number | null;
  totalMatches: boolean | null;
  invoiceLinkedRows: number;
  fundIdCount: number;
  locationIdCount: number;
  statusCounts: Record<string, number>;
};

const normalizeImportValue = (value: unknown) =>
  String(value ?? "")
    .trim()
    .replace(/[đĐ]/g, "d")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "");

const readField = (row: Record<string, unknown>, aliases: string[]) => {
  const wanted = new Set(aliases.map(normalizeImportValue));
  const entry = Object.entries(row).find(([key]) => wanted.has(normalizeImportValue(key)));
  return entry?.[1] ?? "";
};

function mapFundKind(value: unknown): FundImportKind | null {
  if (String(value ?? "").trim() === "-1") return "Chuyển quỹ";
  const normalized = normalizeImportValue(value);
  if (["nhapquy", "nhap", "income", "receipt", "1"].includes(normalized)) return "Nhập quỹ";
  if (["xuatquy", "xuat", "expense", "payment"].includes(normalized)) return "Xuất quỹ";
  if (["chuyenquy", "transfer"].includes(normalized)) return "Chuyển quỹ";
  return null;
}

const emptyCounts = (): Record<FundImportKind, number> => ({
  "Nhập quỹ": 0,
  "Xuất quỹ": 0,
  "Chuyển quỹ": 0,
});

export function summarizeFundImportRows(
  records: Array<Record<string, unknown>>,
  options: { jsonTypeCodes?: boolean; declaredTotal?: number | null } = {},
): FundJsonPreviewSummary {
  const rowCounts = emptyCounts();
  const voucherSets: Record<FundImportKind, Set<string>> = {
    "Nhập quỹ": new Set(),
    "Xuất quỹ": new Set(),
    "Chuyển quỹ": new Set(),
  };
  const kindVoucherRows = new Map<string, Map<FundImportKind, number>>();
  const transferGroups = new Map<string, { rows: number; funds: Set<string> }>();
  const allVouchers = new Map<string, number>();
  const statusCounts: Record<string, number> = {};
  const fundIds = new Set<string>();
  const locationIds = new Set<string>();
  const fundNameCounts = new Map<string, { name: string; rowCount: number }>();
  let unknownTypeRows = 0;
  let missingVoucherRows = 0;
  let invoiceLinkedRows = 0;
  let transferRows = 0;

  for (const record of records) {
    if (!options.jsonTypeCodes) {
      const fundName = String(readField(record, ["Quỹ", "fundName", "fund_name"]) ?? "").trim();
      if (fundName) {
        const key = normalizeImportValue(fundName);
        const existing = fundNameCounts.get(key);
        fundNameCounts.set(key, { name: existing?.name ?? fundName, rowCount: (existing?.rowCount ?? 0) + 1 });
      }
    }

    if (options.jsonTypeCodes) {
      const status = String(readField(record, ["status"]) ?? "").trim() || "(trống)";
      statusCounts[status] = (statusCounts[status] ?? 0) + 1;
      const invoices = (record as any).invoices;
      if (Array.isArray(invoices) && invoices.length > 0) invoiceLinkedRows += 1;
      const fundId = String(readField(record, ["fund"]) ?? "").trim();
      const locationId = String(readField(record, ["location"]) ?? "").trim();
      if (fundId) fundIds.add(fundId);
      if (locationId) locationIds.add(locationId);
    }

    const kindRaw = readField(record, options.jsonTypeCodes ? ["type"] : ["Loại", "type"]);
    const kind = mapFundKind(kindRaw);
    if (!kind) {
      unknownTypeRows += 1;
      continue;
    }

    rowCounts[kind] += 1;
    const voucherRaw = readField(record, options.jsonTypeCodes
      ? ["procedureNumber", "Số phiếu"]
      : ["Số phiếu", "Mã phiếu", "voucherCode"]);
    const voucher = String(voucherRaw ?? "").trim();
    if (!voucher) {
      missingVoucherRows += 1;
    } else {
      const voucherKey = normalizeImportValue(voucher);
      voucherSets[kind].add(voucherKey);
      allVouchers.set(voucherKey, (allVouchers.get(voucherKey) ?? 0) + 1);
      const perKind = kindVoucherRows.get(voucherKey) ?? new Map<FundImportKind, number>();
      perKind.set(kind, (perKind.get(kind) ?? 0) + 1);
      kindVoucherRows.set(voucherKey, perKind);

      if (kind === "Chuyển quỹ") {
        transferRows += 1;
        const group = transferGroups.get(voucherKey) ?? { rows: 0, funds: new Set<string>() };
        group.rows += 1;
        const fund = readField(record, options.jsonTypeCodes ? ["fund"] : ["Quỹ", "fund"]);
        if (String(fund ?? "").trim()) group.funds.add(normalizeImportValue(fund));
        transferGroups.set(voucherKey, group);
      }
    }

  }

  const duplicateVoucherGroups = [...kindVoucherRows.values()]
    .filter(perKind => {
      const rowCount = [...perKind.values()].reduce((sum, count) => sum + count, 0);
      return rowCount > 1 && !(perKind.size === 1 && perKind.has("Chuyển quỹ"));
    }).length;
  const transferPairs = [...transferGroups.values()]
    .filter(group => group.rows === 2 && group.funds.size === 2).length;
  const malformedTransferGroups = [...transferGroups.values()]
    .filter(group => group.rows !== 2 || group.funds.size !== 2).length;
  const declaredTotal = options.declaredTotal ?? null;

  return {
    totalRows: records.length,
    rowCounts,
    fundNames: [...fundNameCounts.values()].sort((a, b) => a.name.localeCompare(b.name, "vi")),
    voucherCounts: {
      "Nhập quỹ": voucherSets["Nhập quỹ"].size,
      "Xuất quỹ": voucherSets["Xuất quỹ"].size,
      "Chuyển quỹ": voucherSets["Chuyển quỹ"].size,
    },
    unknownTypeRows,
    missingVoucherRows,
    duplicateVoucherGroups,
    transferRows,
    transferPairs,
    malformedTransferGroups,
    declaredTotal,
    totalMatches: declaredTotal === null ? null : declaredTotal === records.length,
    invoiceLinkedRows,
    fundIdCount: fundIds.size,
    locationIdCount: locationIds.size,
    statusCounts,
  };
}

export function readFundImportJson(text: string) {
  const parsed = JSON.parse(text.replace(/^\uFEFF/, "")) as any;
  const records = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.data?.data)
      ? parsed.data.data
      : Array.isArray(parsed?.data)
        ? parsed.data
        : null;
  if (!records || records.some((record: unknown) => !record || typeof record !== "object" || Array.isArray(record))) {
    throw new Error("JSON phải chứa danh sách phiếu trong data.data hoặc một mảng bản ghi.");
  }

  const declaredValue = parsed?.data?.total ?? parsed?.total;
  const declaredTotal = Number.isInteger(Number(declaredValue)) && declaredValue !== null && declaredValue !== undefined
    ? Number(declaredValue)
    : null;
  return {
    records: records as Array<Record<string, unknown>>,
    summary: summarizeFundImportRows(records, { jsonTypeCodes: true, declaredTotal }),
  };
}
