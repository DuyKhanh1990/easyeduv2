import React, { useEffect, useMemo, useState } from "react";
import * as XLSX from "xlsx";
import { AlertTriangle, ChevronDown, ChevronUp, Download, FileSpreadsheet, Loader2, Plus, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { apiRequest, queryClient } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { formatInvoiceVatRate, INVOICE_VAT_RATES, NO_VAT_RATE } from "@shared/invoice-vat";
import {
  mapInvoiceStatus,
  mapInvoiceType,
  mapPaymentMethod,
  resolveExternalInvoiceCategory,
  normalizeImportText,
  buildQuickAdjustmentDrafts,
  aggregateMissingInvoiceReferences,
  calculateImportedInvoiceAllocation,
  createExternalInvoiceLookupBatches,
  parseImportDate,
  parseImportMoney,
  readExternalCell,
  resolveImportedAdjustmentsForNetTotal,
  type ExternalInvoiceMissingReference,
  type ExternalInvoiceLookup,
  type ExternalInvoiceRecord,
  type QuickAdjustmentDraft,
} from "./externalInvoiceImportUtils";

type ImportedInvoiceRow = {
  rowNumber: number;
  sourceCode: string;
  personCode: string;
  label: string;
  typeLabel: string;
  locationLabel: string;
  categoryLabel: string;
  amount: number | null;
  promotion: number;
  surcharge: number;
  promotionSourceLabel: string;
  surchargeSourceLabel: string;
  grandTotal: number;
  invoiceDate: string;
  paidAtLabel: string;
  dueDateLabel: string;
  paymentMethodLabel: string;
  classLabel: string;
  descriptionLabel: string;
  statusLabel: string;
  payload: any;
  linkedPerson: boolean;
  unlinkedPerson: boolean;
  alreadyImported: boolean;
  errors: string[];
  warnings: string[];
  cellErrors: Partial<Record<ImportColumnKey, string[]>>;
  cellWarnings: Partial<Record<ImportColumnKey, string[]>>;
  missingReferences: ExternalInvoiceMissingReference[];
  savedCode?: string;
};

type ImportColumnKey =
  | "sourceCode"
  | "person"
  | "type"
  | "location"
  | "category"
  | "amount"
  | "promotion"
  | "surcharge"
  | "invoiceDate"
  | "paidAt"
  | "dueDate"
  | "paymentMethod"
  | "class"
  | "description"
  | "status";

type Props = {
  locations: any[];
  categories: any[];
  classes: any[];
  promotionOptions: any[];
  surchargeOptions: any[];
  lookupsLoading: boolean;
  lookupsError: boolean;
};

const numberText = (value: number | null) =>
  value === null ? "—" : `${Math.round(value).toLocaleString("vi-VN")} đ`;

const formatPerson = (kind: "student" | "staff", code: string, name: string) =>
  kind === "staff" ? `[${code}] ${name}` : name;

const formatUnlinkedPerson = (code: string, name: string) =>
  [code, name].filter(Boolean).join(" · ");

export function ExternalInvoiceImportTab({
  locations,
  categories,
  classes,
  promotionOptions,
  surchargeOptions,
  lookupsLoading,
  lookupsError,
}: Props) {
  const { toast } = useToast();
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<ImportedInvoiceRow[]>([]);
  const [missingReferencesExpanded, setMissingReferencesExpanded] = useState(false);
  const [reading, setReading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [unlinkedImportConfirmationOpen, setUnlinkedImportConfirmationOpen] = useState(false);
  const [showAlreadyImportedRows, setShowAlreadyImportedRows] = useState(false);
  const [sourceRecords, setSourceRecords] = useState<ExternalInvoiceRecord[]>([]);
  const [sourceLookup, setSourceLookup] = useState<ExternalInvoiceLookup | null>(null);
  const [categoryTypeToCreate, setCategoryTypeToCreate] = useState<"income" | "expense" | null>(null);
  const [selectedCategoryNames, setSelectedCategoryNames] = useState<string[]>([]);
  const [availableCategoryNames, setAvailableCategoryNames] = useState<string[]>([]);
  const [categoryVatRate, setCategoryVatRate] = useState(String(NO_VAT_RATE));
  const [creatingCategories, setCreatingCategories] = useState(false);
  const [adjustmentTypeToCreate, setAdjustmentTypeToCreate] = useState<"promotion" | "surcharge" | null>(null);
  const [adjustmentDrafts, setAdjustmentDrafts] = useState<QuickAdjustmentDraft[]>([]);
  const [selectedAdjustmentDraftIds, setSelectedAdjustmentDraftIds] = useState<string[]>([]);
  const [creatingAdjustments, setCreatingAdjustments] = useState(false);

  const alreadyImportedCount = useMemo(() => rows.filter(row => row.alreadyImported).length, [rows]);
  const displayRows = useMemo(
    () => showAlreadyImportedRows ? rows : rows.filter(row => !row.alreadyImported),
    [rows, showAlreadyImportedRows],
  );
  const pendingRows = useMemo(() => rows.filter(row => !row.alreadyImported), [rows]);
  const errorCount = useMemo(() => pendingRows.filter(row => row.errors.length > 0).length, [pendingRows]);
  const warningCount = useMemo(() => pendingRows.filter(row => row.warnings.length > 0).length, [pendingRows]);
  const readyRows = useMemo(
    () => pendingRows.filter(row => row.errors.length === 0 && !row.savedCode),
    [pendingRows],
  );
  const readyCount = readyRows.length;
  const unlinkedCount = useMemo(
    () => pendingRows.filter(row => !row.linkedPerson && !row.savedCode).length,
    [pendingRows],
  );
  const linkedReadyRows = useMemo(
    () => readyRows.filter(row => row.linkedPerson),
    [readyRows],
  );
  const unlinkedReadyRows = useMemo(
    () => readyRows.filter(row => !row.linkedPerson),
    [readyRows],
  );
  const linkedReadyTotal = useMemo(
    () => linkedReadyRows.reduce((total, row) => total + row.grandTotal, 0),
    [linkedReadyRows],
  );
  const unlinkedReadyTotal = useMemo(
    () => unlinkedReadyRows.reduce((total, row) => total + row.grandTotal, 0),
    [unlinkedReadyRows],
  );
  const missingReferenceSummary = useMemo(
    () => aggregateMissingInvoiceReferences(pendingRows.map(row => ({ references: row.missingReferences }))),
    [pendingRows],
  );
  const missingReferenceValueCount = missingReferenceSummary.reduce(
    (count, group) => count + group.values.length,
    0,
  );
  const uniqueSelectedCategoryCount = new Set(selectedCategoryNames.map(normalizeImportText).filter(Boolean)).size;
  const selectedAdjustmentDrafts = adjustmentDrafts.filter(draft => selectedAdjustmentDraftIds.includes(draft.id));
  const cellTone = (row: ImportedInvoiceRow, column: ImportColumnKey) => {
    if (row.cellErrors[column]) {
      return "rounded-sm bg-red-50 text-red-700 ring-1 ring-inset ring-red-200";
    }
    if (row.cellWarnings[column]) {
      return "rounded-sm bg-amber-50 text-amber-800 ring-1 ring-inset ring-amber-200";
    }
    return "";
  };
  const cellTitle = (row: ImportedInvoiceRow, column: ImportColumnKey) =>
    (row.cellErrors[column] ?? row.cellWarnings[column] ?? []).join("\n");
  const handleDownloadMissingReferences = () => {
    const reportRows: string[][] = [
      ["Cột trong file", "Giá trị cần bổ sung (nguyên văn trong file)"],
    ];
    for (const group of missingReferenceSummary) {
      for (const value of group.values) reportRows.push([group.field, value]);
    }
    const worksheet = XLSX.utils.aoa_to_sheet(reportRows);
    worksheet["!cols"] = [{ wch: 28 }, { wch: 64 }];
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, "Du lieu can bo sung");
    XLSX.writeFile(workbook, "du-lieu-can-bo-sung-import-hoa-don.xlsx");
  };

  const parseRecord = (
    record: ExternalInvoiceRecord,
    index: number,
    lookup: ExternalInvoiceLookup,
  ): ImportedInvoiceRow => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const cellErrors: Partial<Record<ImportColumnKey, string[]>> = {};
    const cellWarnings: Partial<Record<ImportColumnKey, string[]>> = {};
    const addError = (column: ImportColumnKey, message: string) => {
      errors.push(message);
      (cellErrors[column] ??= []).push(message);
    };
    const addWarning = (column: ImportColumnKey, message: string) => {
      warnings.push(message);
      (cellWarnings[column] ??= []).push(message);
    };
    const addMismatchWarning = (column: ImportColumnKey, message: string) => {
      warnings.push(message);
      (cellErrors[column] ??= []).push(message);
    };
    const missingReferences: ExternalInvoiceMissingReference[] = [];
    const sourceCode = String(readExternalCell(record, ["Số hóa đơn", "Mã hóa đơn", "invoiceCode", "code"]) ?? "").trim();
    const personCode = String(readExternalCell(record, ["Mã người dùng", "Mã học viên", "Mã nhân sự", "Mã khách hàng", "userCode", "studentCode", "staffCode"]) ?? "").trim();
    const name = String(readExternalCell(record, ["Tên", "Họ và tên", "Tên đối tượng", "subjectName", "studentName"]) ?? "").trim();
    const typeLabel = String(readExternalCell(record, ["Loại", "Loại phiếu", "type"]) ?? "").trim();
    const type = mapInvoiceType(typeLabel);
    if (!type) addError("type", `Không nhận diện được loại phiếu "${typeLabel || "trống"}".`);

    const locationRaw = String(readExternalCell(record, ["Cơ sở", "Mã cơ sở", "location", "locationName", "locationCode"]) ?? "").trim();
    const locationMatches = locations.filter(location =>
      [location.name, location.code, location.id].some(value =>
        normalizeImportText(value) === normalizeImportText(locationRaw),
      ),
    );
    const location = locationMatches.length === 1 ? locationMatches[0] : null;
    if (!locationRaw) addError("location", "Thiếu Cơ sở.");
    else if (locationMatches.length === 0) {
      addError("location", `Không tìm thấy Cơ sở "${locationRaw}".`);
      missingReferences.push({ field: "Cơ sở", value: locationRaw });
    }
    else if (locationMatches.length > 1) addError("location", `Cơ sở "${locationRaw}" khớp nhiều mục.`);

    const categoryRaw = String(readExternalCell(record, ["Danh mục", "category", "categoryName"]) ?? "").trim();
    const categoryResolution = resolveExternalInvoiceCategory(categoryRaw, type, categories);
    const { lookupName: categoryLookupName, category, matchCount: categoryMatchCount } = categoryResolution;
    if (!categoryRaw) addWarning("category", "Danh mục trống trong file; hóa đơn sẽ được nhập mà không gán danh mục.");
    else if (categoryMatchCount === 0) {
      addWarning("category", categoryLookupName === categoryRaw
        ? `Không tìm thấy Danh mục "${categoryRaw}" cho loại phiếu này.`
        : `Danh mục "${categoryRaw}" được ánh xạ thành "${categoryLookupName}" nhưng không tìm thấy danh mục đích cho loại phiếu này.`);
      missingReferences.push({
        field: type === "Thu"
          ? "Danh mục thu"
          : type === "Chi"
            ? "Danh mục chi"
            : "Danh mục chưa rõ loại",
        value: categoryLookupName,
      });
    } else if (categoryMatchCount > 1) {
      addWarning("category", `Danh mục "${categoryLookupName}" khớp nhiều mục; hóa đơn sẽ không gán danh mục.`);
    }
    const resolvedCategory = categoryMatchCount === 1 ? category?.name ?? null : null;

    const personMatches = personCode
      ? lookup.people.filter(person => normalizeImportText(person.code) === normalizeImportText(personCode))
      : [];
    let studentId = "";
    let subjectName = name;
    let displayPersonName = name;
    let linkedPerson = false;
    let unlinkedPerson = false;
    if (personCode) {
      if (personMatches.length === 0) {
        unlinkedPerson = true;
        subjectName = formatUnlinkedPerson(personCode, name);
        addWarning(
          "person",
          `Không đối chiếu được Mã người dùng "${personCode}" trong phạm vi dữ liệu bạn có quyền truy cập; mã và tên sẽ được lưu dạng text, không liên kết hồ sơ.`,
        );
        missingReferences.push({ field: "Mã người dùng", value: personCode });
      }
      else if (personMatches.length > 1) addError("person", `Mã người dùng "${personCode}" khớp nhiều hồ sơ.`);
      else {
        const person = personMatches[0];
        linkedPerson = true;
        displayPersonName = name || person.name;
        if (person.kind === "student") {
          studentId = person.id;
          subjectName = "";
        } else {
          subjectName = formatPerson("staff", person.code, person.name);
        }
      }
    } else if (name) {
      unlinkedPerson = true;
      addWarning("person", "Không có Mã người dùng; chỉ lưu tên đối tượng, không liên kết hồ sơ.");
    } else {
      unlinkedPerson = true;
      addWarning("person", "Thiếu Mã người dùng và Tên; hóa đơn sẽ được nhập không liên kết hồ sơ.");
    }
    if (unlinkedPerson && subjectName.length > 255) {
      addError("person", "Mã và tên đối tượng vượt quá giới hạn 255 ký tự của hóa đơn.");
    }

    const amount = parseImportMoney(readExternalCell(record, ["Số tiền", "Tổng tiền", "totalAmount", "amount"]));
    if (amount === null || amount < 0) addError("amount", "Số tiền trống hoặc không hợp lệ.");

    const promotionRaw = readExternalCell(record, ["Giảm trừ", "Khuyến mãi", "Khuyến mại", "promotion"]);
    const surchargeRaw = readExternalCell(record, ["Phụ phí", "Phụ thu", "surcharge"]);
    const promotionSourceLabel = String(promotionRaw ?? "").trim() || "—";
    const surchargeSourceLabel = String(surchargeRaw ?? "").trim() || "—";
    const adjustments = resolveImportedAdjustmentsForNetTotal(
      amount ?? 0,
      promotionRaw,
      promotionOptions,
      surchargeRaw,
      surchargeOptions,
    );
    const { promotion, surcharge } = adjustments;
    if (promotion.error) addError("promotion", `Giảm trừ: ${promotion.error}`);
    if (surcharge.error) addError("surcharge", `Phụ phí: ${surcharge.error}`);
    for (const value of promotion.unmatchedValues ?? []) {
      missingReferences.push({ field: "Giảm trừ / Khuyến mãi", value });
    }
    for (const value of surcharge.unmatchedValues ?? []) {
      missingReferences.push({ field: "Phụ thu", value });
    }
    if (adjustments.error && !promotion.error && !surcharge.error) {
      addError("amount", `Giảm trừ/Phụ phí: ${adjustments.error}`);
    }
    if (promotion.warning) addWarning("promotion", `Giảm trừ: ${promotion.warning}`);
    if (surcharge.warning) addWarning("surcharge", `Phụ phí: ${surcharge.warning}`);

    const grandTotal = Math.max(0, amount ?? 0);
    const surchargeLineRows = surcharge.manualRows ?? [];
    const surchargeLineTotal = surchargeLineRows.reduce((sum, row) => sum + row.value, 0);
    const configuredSurchargeAmount = Math.max(0, surcharge.amount - surchargeLineTotal);
    const allocation = calculateImportedInvoiceAllocation(
      grandTotal,
      promotion.amount,
      configuredSurchargeAmount,
      surchargeLineRows.map(row => row.value),
    );
    const baseAmount = allocation.totalAmount;
    const mainItemBase = allocation.mainItemAmount;
    if (allocation.error) addError("amount", allocation.error);
    if (amount === 0 && !(promotion.amount > 0 && baseAmount > 0 && !allocation.error)) {
      addError(
        "amount",
        "Số tiền bằng 0 chỉ được chấp nhận khi khoản giảm trừ hợp lệ giải thích được tổng sau điều chỉnh bằng 0.",
      );
    }

    const statusLabel = String(readExternalCell(record, ["Trạng thái", "status"]) ?? "").trim();
    let status = mapInvoiceStatus(statusLabel);
    const paidAtRaw = readExternalCell(record, ["Paid date", "Ngày thanh toán", "paidAt", "paymentDate"]);
    const paidAt = parseImportDate(paidAtRaw);
    const paidAtLabel = paidAt
      ? paidAt.replace("T", " ").replace(/:00\+07:00$/, "").replace(/\+07:00$/, "")
      : String(paidAtRaw ?? "").trim() || "—";
    const createdAt = parseImportDate(readExternalCell(record, ["Ngày tạo", "createdAt", "invoiceDate"]));
    const dueDateRaw = readExternalCell(record, ["Ngày phải trả", "Hạn thanh toán", "dueDate"]);
    const dueDate = parseImportDate(dueDateRaw)?.slice(0, 10) ?? null;
    const dueDateLabel = dueDate ?? (String(dueDateRaw ?? "").trim() || "—");
    if (!status && statusLabel) addError("status", `Không nhận diện được Trạng thái "${statusLabel}".`);
    if (!status && !statusLabel && paidAt) {
      status = "paid";
      addWarning("status", "Thiếu Trạng thái; tạm xác định đã thanh toán theo Paid date.");
    }
    if (!status && !statusLabel) {
      status = "unpaid";
      addWarning("status", "Thiếu Trạng thái; mặc định Chưa thanh toán.");
    }
    if (status !== "unpaid" && !paidAt && !createdAt) {
      addWarning("paidAt", "Thiếu Paid date và Ngày tạo; hệ thống sẽ dùng thời điểm nhập làm ngày thanh toán.");
    } else if (status !== "unpaid" && !paidAt && createdAt) {
      addWarning("paidAt", "Thiếu Paid date; dùng Ngày tạo làm ngày thanh toán.");
    }
    if (status === "unpaid" && paidAt) addWarning("paidAt", "Có Paid date nhưng Trạng thái là Chưa thanh toán; ngày thanh toán sẽ không được dùng.");
    if (!createdAt) addWarning("invoiceDate", "Thiếu Ngày tạo; báo cáo sẽ ghi nhận theo ngày nhập.");

    const paymentRaw = readExternalCell(record, ["Hình thức thanh toán", "paymentMethod"]);
    const paymentMethod = mapPaymentMethod(paymentRaw);
    const paymentMethodNames = {
      cash: "Tiền mặt",
      transfer: "Chuyển khoản",
      deposit_wallet: "Ví Đặt cọc",
      card: "Quẹt thẻ",
      installment: "Trả góp",
    } as const;
    const paymentMethodSource = String(paymentRaw ?? "").trim();
    const paymentMethodLabel = paymentMethodSource
      ? `${paymentMethodSource} → ${paymentMethod ? paymentMethodNames[paymentMethod] : "Không nhận diện"}`
      : "—";
    if (!paymentMethod) addWarning("paymentMethod", "Hình thức thanh toán trống/không nhận diện; sẽ để trống.");

    const classRaw = String(readExternalCell(record, ["Lớp học", "Mã lớp", "className", "classCode", "classId"]) ?? "").trim();
    const classLabel = classRaw || "—";
    const classMatches = classRaw
      ? classes.filter(classRow => [classRow.name, classRow.classCode, classRow.id].some(value =>
          normalizeImportText(value) === normalizeImportText(classRaw),
        ))
      : [];
    const classRow = classMatches.length === 1 ? classMatches[0] : null;
    if (classRaw && classMatches.length === 0) addMismatchWarning("class", `Không tìm thấy lớp "${classRaw}"; bỏ qua liên kết lớp.`);
    if (classRaw && classMatches.length === 0) missingReferences.push({ field: "Lớp học", value: classRaw });
    if (classRaw && classMatches.length > 1) addMismatchWarning("class", `Lớp "${classRaw}" khớp nhiều mục; bỏ qua liên kết lớp.`);
    if (normalizeImportText(category?.name) === "kho") {
      addWarning("category", "Danh mục Kho sẽ được nhập như hóa đơn tài chính; file không có dữ liệu hàng hóa/kho để tạo phiếu xuất.");
    }

    const sourceCodeConflicts = lookup.existingInvoices.filter(existing =>
      normalizeImportText(existing.code) === normalizeImportText(sourceCode)
      && existing.type === type
      && existing.locationId === location?.id,
    );
    const alreadyImported = Boolean(sourceCode && sourceCodeConflicts.length > 0);

    const description = String(readExternalCell(record, ["Mô tả", "description", "Ghi chú"]) ?? "").trim();
    const hasUnsupportedValues = [
      ["Quỹ", ["Quỹ", "Quỹ tiền", "fund"]],
      ["Người thao tác", ["Thu ngân", "Người thực hiện", "Được tạo bởi", "Cập nhật bởi", "Xác nhận bởi"]],
      ["Thông tin phụ", ["Địa chỉ", "Lịch học", "Ngày xác nhận", "Ngày bắt đầu", "Ngày kết thúc"]],
    ].some(([, aliases]) => Boolean(String(readExternalCell(record, aliases as string[]) ?? "").trim()));
    if (hasUnsupportedValues) addWarning("description", "Một số cột phụ của file không có trường tương ứng và sẽ được bỏ qua.");

    const totalPaid = status === "paid" || status === "confirmed" ? grandTotal : 0;
    const payload = {
      ...(sourceCode ? { code: sourceCode } : {}),
      type,
      locationId: location?.id ?? null,
      studentId: studentId || null,
      subjectName: subjectName || null,
      classId: classRow?.id ?? null,
      category: resolvedCategory,
      description: description || null,
      paymentMethod,
      dueDate,
      createdAt: createdAt ?? undefined,
      paidAt: status === "unpaid" ? null : (paidAt ?? createdAt ?? undefined),
      totalAmount: String(baseAmount),
      totalPromotion: String(promotion.amount),
      totalSurcharge: String(configuredSurchargeAmount),
      invoicePromotionName: null,
      invoicePromotionAmount: "0",
      invoicePromotionKeys: [],
      invoiceSurchargeKeys: [],
      invoiceSurchargeAmount: "0",
      grandTotal: String(grandTotal),
      deduction: "0",
      paidAmount: String(totalPaid),
      remainingAmount: String(Math.max(0, grandTotal - totalPaid)),
      status: status ?? "unpaid",
      items: [
        {
          packageName: description || category?.name || categoryLookupName || "Hóa đơn nhập từ file",
          unitPrice: String(mainItemBase),
          quantity: 1,
          promotionKeys: promotion.keys,
          manualPromotionRows: promotion.manualRows ?? [],
          surchargeKeys: surcharge.keys,
          promotionAmount: String(promotion.amount),
          surchargeAmount: String(configuredSurchargeAmount),
          subtotal: String(Math.max(0, mainItemBase - promotion.amount + configuredSurchargeAmount)),
          category: resolvedCategory,
        },
        ...surchargeLineRows.map((adjustment) => ({
          packageName: adjustment.manualType === "named" ? adjustment.name : "Phụ thu",
          unitPrice: String(adjustment.value),
          quantity: 1,
          promotionKeys: [],
          manualPromotionRows: [],
          surchargeKeys: [],
          promotionAmount: "0",
          surchargeAmount: "0",
          subtotal: String(adjustment.value),
          category: "Phụ thu",
        })),
      ],
      paymentSchedule: [],
    };

    return {
      rowNumber: index + 2,
      sourceCode,
      personCode,
      label: displayPersonName || "—",
      typeLabel: typeLabel || "—",
      locationLabel: locationRaw || "—",
      categoryLabel: category?.name || categoryLookupName || "—",
      amount,
      promotion: promotion.amount,
      surcharge: surcharge.amount,
      promotionSourceLabel,
      surchargeSourceLabel,
      grandTotal,
      invoiceDate: String(readExternalCell(record, ["Ngày tạo", "createdAt", "invoiceDate"]) ?? "").trim() || "—",
      paidAtLabel,
      dueDateLabel,
      paymentMethodLabel,
      classLabel,
      descriptionLabel: description || "—",
      statusLabel: statusLabel || status || "—",
      payload,
      linkedPerson,
      unlinkedPerson,
      alreadyImported,
      errors,
      warnings,
      cellErrors,
      cellWarnings,
      missingReferences,
    };
  };

  const parseRecords = (records: ExternalInvoiceRecord[], lookup: ExternalInvoiceLookup) => {
    const parsedRows = records.map((record, index) => parseRecord(record, index, lookup));
    const seen = new Set<string>();
    for (const row of parsedRows) {
      if (row.alreadyImported) continue;
      if (!row.sourceCode || !row.payload.locationId || !row.payload.type) continue;
      const key = `${row.payload.locationId}|${row.payload.type}|${normalizeImportText(row.sourceCode)}`;
      if (seen.has(key)) row.errors.push(`Mã hóa đơn "${row.sourceCode}" bị trùng trong cùng cơ sở và loại phiếu.`);
      seen.add(key);
    }
    return parsedRows;
  };

  useEffect(() => {
    if (!sourceRecords.length || !sourceLookup) return;
    setRows(parseRecords(sourceRecords, sourceLookup));
    // Re-run the current workbook after its lookup data changes, such as after
    // adding missing transaction categories.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sourceRecords, sourceLookup, locations, categories, classes, promotionOptions, surchargeOptions]);

  const openCategoryCreator = (field: string, values: string[]) => {
    setCategoryTypeToCreate(field === "Danh mục thu" ? "income" : "expense");
    setSelectedCategoryNames(values);
    setAvailableCategoryNames(values);
    setCategoryVatRate(String(NO_VAT_RATE));
  };

  const handleCreateMissingCategories = async () => {
    if (!categoryTypeToCreate || selectedCategoryNames.length === 0) return;
    const uniqueNames = new Map<string, string>();
    for (const name of selectedCategoryNames) {
      const normalized = normalizeImportText(name);
      if (normalized && !uniqueNames.has(normalized)) uniqueNames.set(normalized, name);
    }
    const namesToCreate = [...uniqueNames.values()];
    if (namesToCreate.length === 0) return;

    setCreatingCategories(true);
    const outcomes: Array<{ name: string; ok: boolean; error?: string }> = [];
    try {
      for (let offset = 0; offset < namesToCreate.length; offset += 10) {
        const batch = namesToCreate.slice(offset, offset + 10);
        const batchOutcomes = await Promise.all(batch.map(async name => {
          try {
            const response = await apiRequest("POST", "/api/finance/transaction-categories", {
              name,
              type: categoryTypeToCreate,
              vatRate: Number(categoryVatRate),
            });
            if (!response.ok) {
              const body = await response.json().catch(() => ({}));
              throw new Error(body.message ?? response.statusText);
            }
            return { name, ok: true };
          } catch (error: any) {
            return { name, ok: false, error: error?.message ?? "Không tạo được danh mục." };
          }
        }));
        outcomes.push(...batchOutcomes);
      }

      const createdCount = outcomes.filter(outcome => outcome.ok).length;
      const failed = outcomes.filter(outcome => !outcome.ok);
      if (createdCount > 0) {
        await queryClient.invalidateQueries({ queryKey: ["/api/finance/transaction-categories"] });
      }
      setCategoryTypeToCreate(null);
      setSelectedCategoryNames([]);
      setAvailableCategoryNames([]);
      toast({
        title: failed.length === 0 ? "Đã tạo danh mục" : "Đã tạo một phần danh mục",
        description: failed.length === 0
          ? `Đã tạo ${createdCount} danh mục. File đang mở sẽ được đối chiếu lại.`
          : `Đã tạo ${createdCount}/${outcomes.length}. Lỗi đầu tiên: ${failed[0]?.error}`,
        variant: createdCount > 0 ? "default" : "destructive",
      });
    } finally {
      setCreatingCategories(false);
    }
  };

  const openAdjustmentCreator = (field: string, values: string[]) => {
    const type = field === "Giảm trừ / Khuyến mãi" ? "promotion" : "surcharge";
    const existingCodes = [...promotionOptions, ...surchargeOptions]
      .map(option => String(option?.code ?? ""));
    const drafts = buildQuickAdjustmentDrafts(values, type, existingCodes);
    setAdjustmentTypeToCreate(type);
    setAdjustmentDrafts(drafts);
    setSelectedAdjustmentDraftIds(drafts.map(draft => draft.id));
  };

  const updateAdjustmentDraft = (id: string, patch: Partial<QuickAdjustmentDraft>) => {
    setAdjustmentDrafts(current => current.map(draft =>
      draft.id === id ? { ...draft, ...patch } : draft,
    ));
  };

  const handleCreateMissingAdjustments = async () => {
    if (!adjustmentTypeToCreate || selectedAdjustmentDrafts.length === 0) return;
    const draftsToCreate = selectedAdjustmentDrafts;
    const invalid = draftsToCreate.find(draft =>
      !draft.name.trim()
      || !draft.code.trim()
      || (draft.valueAmount.trim() && (
        !draft.valueType
        || !Number.isFinite(Number(draft.valueAmount))
        || Number(draft.valueAmount) < 0
      ))
      || (draft.quantity.trim() && (!Number.isInteger(Number(draft.quantity)) || Number(draft.quantity) < 0)),
    );
    if (invalid) {
      toast({
        title: "Kiểm tra thông tin chưa hợp lệ",
        description: `Vui lòng kiểm tra mã, tên, số tiền/kiểu tính hoặc số lượng của "${invalid.name}".`,
        variant: "destructive",
      });
      return;
    }

    setCreatingAdjustments(true);
    const outcomes: Array<{ name: string; ok: boolean; error?: string }> = [];
    try {
      for (let offset = 0; offset < draftsToCreate.length; offset += 10) {
        const batch = draftsToCreate.slice(offset, offset + 10);
        const batchOutcomes = await Promise.all(batch.map(async draft => {
          try {
            const response = await apiRequest("POST", "/api/finance/promotions", {
              code: draft.code.trim(),
              name: draft.name.trim(),
              type: adjustmentTypeToCreate,
              valueAmount: draft.valueAmount.trim() || null,
              valueType: draft.valueType || null,
              quantity: draft.quantity.trim() ? Number(draft.quantity) : null,
              fromDate: draft.fromDate || null,
              toDate: draft.toDate || null,
            });
            if (!response.ok) {
              const body = await response.json().catch(() => ({}));
              throw new Error(body.message ?? response.statusText);
            }
            return { name: draft.name, ok: true };
          } catch (error: any) {
            return { name: draft.name, ok: false, error: error?.message ?? "Không tạo được cấu hình." };
          }
        }));
        outcomes.push(...batchOutcomes);
      }

      const createdCount = outcomes.filter(outcome => outcome.ok).length;
      const failed = outcomes.filter(outcome => !outcome.ok);
      if (createdCount > 0) {
        await queryClient.invalidateQueries({ queryKey: ["/api/finance/promotions"] });
      }
      setAdjustmentTypeToCreate(null);
      setAdjustmentDrafts([]);
      setSelectedAdjustmentDraftIds([]);
      toast({
        title: failed.length === 0 ? "Đã tạo cấu hình" : "Đã tạo một phần cấu hình",
        description: failed.length === 0
          ? `Đã tạo ${createdCount} mục. File đang mở sẽ được đối chiếu lại.`
          : `Đã tạo ${createdCount}/${outcomes.length}. Lỗi đầu tiên: ${failed[0]?.error}`,
        variant: createdCount > 0 ? "default" : "destructive",
      });
    } finally {
      setCreatingAdjustments(false);
    }
  };

  const handleFile = async (file: File | null) => {
    if (!file) return;
    setUnlinkedImportConfirmationOpen(false);
    setMissingReferencesExpanded(false);
    setShowAlreadyImportedRows(false);
    setFileName(file.name);
    setRows([]);
    setSourceRecords([]);
    setSourceLookup(null);
    setReading(true);
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: "array", cellDates: true });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const records = sheet
        ? XLSX.utils.sheet_to_json<ExternalInvoiceRecord>(sheet, { defval: "" })
        : [];
      if (records.length === 0) {
        toast({ title: "File không có dòng dữ liệu", description: "Hãy kiểm tra sheet đầu tiên và dòng tiêu đề.", variant: "destructive" });
        return;
      }

      const personCodes = [...new Set(records.map(row =>
        String(readExternalCell(row, ["Mã người dùng", "Mã học viên", "Mã nhân sự", "Mã khách hàng", "userCode", "studentCode", "staffCode"]) ?? "").trim(),
      ).filter(Boolean))];
      const invoiceCodes = [...new Set(records.map(row =>
        String(readExternalCell(row, ["Số hóa đơn", "Mã hóa đơn", "invoiceCode", "code"]) ?? "").trim(),
      ).filter(Boolean))];
      const lookup: ExternalInvoiceLookup = { people: [], existingInvoices: [] };
      const lookupBatches = createExternalInvoiceLookupBatches(personCodes, invoiceCodes);
      for (const batch of lookupBatches) {
        const response = await apiRequest("POST", "/api/finance/invoices/import-lookups", batch);
        if (!response.ok) {
          const body = await response.json().catch(() => ({}));
          throw new Error(body.message ?? "Không đối chiếu được mã hồ sơ.");
        }
        const batchLookup = await response.json() as ExternalInvoiceLookup;
        lookup.people.push(...batchLookup.people);
        lookup.existingInvoices.push(...batchLookup.existingInvoices);
      }
      const parsedRows = parseRecords(records, lookup);
      setSourceRecords(records);
      setSourceLookup(lookup);
      setRows(parsedRows);
      toast({
        title: "Đã đọc file",
        description: `Đã nhận ${parsedRows.length} dòng; ${parsedRows.filter(row => row.alreadyImported).length} dòng đã có sẽ được bỏ qua.`,
      });
    } catch (error: any) {
      toast({ title: "Không thể đọc file", description: error?.message ?? "Vui lòng chọn file Excel hợp lệ.", variant: "destructive" });
    } finally {
      setReading(false);
    }
  };

  const performImport = async (mode: "linked" | "all") => {
    const ready = mode === "linked" ? linkedReadyRows : readyRows;
    if (ready.length === 0) return;
    setSaving(true);
    let imported = 0;
    const nextRows = [...rows];
    try {
      for (let offset = 0; offset < ready.length; offset += 300) {
        const batch = ready.slice(offset, offset + 300);
        const response = await apiRequest("POST", "/api/finance/invoices/bulk", {
          invoices: batch.map(row => row.payload),
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(body.message ?? response.statusText);
        const results = body.results ?? [];
        for (const result of results) {
          const row = batch[result.index];
          if (!row) continue;
          const target = nextRows.find(item => item.rowNumber === row.rowNumber);
          if (!target) continue;
          if (result.ok) {
            target.savedCode = result.code ?? target.sourceCode ?? "Đã tạo";
            imported += 1;
          } else {
            const message = `Lưu thất bại: ${result.error ?? "Lỗi không xác định"}`;
            target.errors.push(message);
            (target.cellErrors.sourceCode ??= []).push(message);
          }
        }
      }
      setRows(nextRows);
      if (imported > 0) {
        queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
        queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices/summary"] });
      }
      toast({
        title: imported ? "Đã nhập hóa đơn" : "Chưa nhập được hóa đơn",
        description: `Đã tạo ${imported}/${ready.length} hóa đơn. Dòng lỗi vẫn được giữ để kiểm tra.`,
        variant: imported ? "default" : "destructive",
      });
    } catch (error: any) {
      setRows(nextRows);
      toast({ title: "Lỗi khi nhập file", description: error?.message ?? "Hệ thống không hoàn tất được đợt nhập.", variant: "destructive" });
    } finally {
      setSaving(false);
    }
  };

  const handleImport = () => {
    if (unlinkedReadyRows.length > 0) {
      setUnlinkedImportConfirmationOpen(true);
      return;
    }
    void performImport("all");
  };

  const confirmImportLinkedRows = () => {
    setUnlinkedImportConfirmationOpen(false);
    void performImport("linked");
  };

  const confirmImportAllRows = () => {
    setUnlinkedImportConfirmationOpen(false);
    void performImport("all");
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-hidden p-3" data-testid="external-invoice-import-tab">
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <p>
            Cột <b>Số tiền</b> đã gồm khuyến mãi và phụ thu; hệ thống giữ nguyên tổng này, không trừ/cộng lần hai. Hóa đơn được tạo như bình thường và báo cáo dùng <b>Ngày tạo</b> trong file.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <label className={`inline-flex items-center gap-2 rounded-md border px-3 py-2 text-sm ${lookupsLoading || lookupsError ? "cursor-not-allowed opacity-60" : "cursor-pointer hover:bg-muted"}`}>
          <Upload className="h-4 w-4" />
          {lookupsError
            ? "Không tải được dữ liệu đối chiếu"
            : lookupsLoading
              ? "Đang tải dữ liệu đối chiếu..."
              : reading
                ? "Đang đọc file..."
                : fileName || "Chọn file Excel hệ thống khác"}
          <input
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            disabled={lookupsLoading || lookupsError || reading || saving}
            onChange={(event) => {
              const file = event.target.files?.[0] ?? null;
              event.target.value = "";
              void handleFile(file);
            }}
          />
        </label>
        {rows.length > 0 && (
          <div className="flex flex-wrap gap-2 text-xs">
            <Badge variant="secondary">{rows.length} dòng</Badge>
            {alreadyImportedCount > 0 && (
              <Badge variant="outline">{alreadyImportedCount} đã có, sẽ bỏ qua</Badge>
            )}
            <Badge variant={errorCount ? "destructive" : "secondary"}>{errorCount} lỗi cần sửa</Badge>
            <Badge variant="outline">{warningCount} dòng có cảnh báo</Badge>
            {unlinkedCount > 0 && (
              <Badge variant="outline" className="border-amber-400 text-amber-900">
                {unlinkedCount} hóa đơn chưa liên kết
              </Badge>
            )}
            <Badge className="bg-emerald-600 hover:bg-emerald-600">{readyCount} sẵn sàng</Badge>
          </div>
        )}
        {alreadyImportedCount > 0 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="text-xs"
            disabled={saving}
            onClick={() => setShowAlreadyImportedRows(value => !value)}
          >
            {showAlreadyImportedRows
              ? "Ẩn hóa đơn đã có"
              : `Hiện ${alreadyImportedCount} hóa đơn đã có`}
          </Button>
        )}
        {rows.length > 0 && (
          <Button onClick={handleImport} disabled={saving || readyCount === 0} className="ml-auto bg-purple-600 hover:bg-purple-700">
            {saving ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Đang nhập...</> : "Nhập các dòng hợp lệ"}
          </Button>
        )}
      </div>

      {rows.length > 0 ? (
        <>
          {missingReferenceSummary.length > 0 && (
            <section
              className="shrink-0 rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-amber-950"
              aria-labelledby="external-invoice-missing-references-title"
              data-testid="external-invoice-missing-references"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-700" />
                  <h3 id="external-invoice-missing-references-title" className="font-semibold">
                    Dữ liệu chưa đối chiếu được ({missingReferenceValueCount} giá trị)
                  </h3>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    className="h-7 bg-white px-2"
                    onClick={handleDownloadMissingReferences}
                    data-testid="download-external-invoice-missing-references"
                  >
                    <Download className="mr-1.5 h-3.5 w-3.5" />
                    Tải Excel
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 px-2"
                    aria-expanded={missingReferencesExpanded}
                    aria-controls="external-invoice-missing-reference-details"
                    onClick={() => setMissingReferencesExpanded(value => !value)}
                    data-testid="toggle-external-invoice-missing-references"
                  >
                    {missingReferencesExpanded
                      ? <><ChevronUp className="mr-1 h-4 w-4" />Thu gọn</>
                      : <><ChevronDown className="mr-1 h-4 w-4" />Xem danh sách</>}
                  </Button>
                </div>
              </div>
              {missingReferencesExpanded ? (
                <div id="external-invoice-missing-reference-details" className="mt-2">
                  <p className="text-xs text-amber-900">
                    Giá trị được giữ nguyên theo cách viết trong file. Lớp học là thông tin tùy chọn.
                  </p>
                  <div className="mt-2 max-h-36 overflow-auto rounded-md border border-amber-200 bg-white/70">
                    <table className="w-full min-w-[900px] table-fixed text-xs">
                      <thead className="sticky top-0 z-[1] bg-amber-100 text-left">
                        <tr>
                          {missingReferenceSummary.map(group => (
                            <th key={group.field} className="w-[220px] border-r border-amber-200 px-2 py-1.5 align-top last:border-r-0">
                              <div className="flex items-center justify-between gap-1">
                                <span>{group.field}{group.optional ? " (tùy chọn)" : ""}</span>
                                {(group.field === "Danh mục thu" || group.field === "Danh mục chi") && (
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    className="h-6 w-6 shrink-0 text-emerald-700 hover:bg-emerald-100 hover:text-emerald-800"
                                    aria-label={`Thêm nhanh ${group.field.toLowerCase()}`}
                                    title={`Thêm nhanh ${group.field.toLowerCase()}`}
                                    data-testid={`quick-add-${group.field === "Danh mục thu" ? "income" : "expense"}-categories`}
                                    onClick={() => openCategoryCreator(group.field, group.values)}
                                  >
                                    <Plus className="h-4 w-4" />
                                  </Button>
                                )}
                                {(group.field === "Giảm trừ / Khuyến mãi" || group.field === "Phụ thu") && (
                                  <Button
                                    type="button"
                                    size="icon"
                                    variant="ghost"
                                    className="h-6 w-6 shrink-0 text-emerald-700 hover:bg-emerald-100 hover:text-emerald-800"
                                    aria-label={`Thêm nhanh ${group.field.toLowerCase()}`}
                                    title={`Thêm nhanh ${group.field.toLowerCase()}`}
                                    data-testid={`quick-add-${group.field === "Phụ thu" ? "surcharge" : "promotion"}-items`}
                                    onClick={() => openAdjustmentCreator(group.field, group.values)}
                                  >
                                    <Plus className="h-4 w-4" />
                                  </Button>
                                )}
                              </div>
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        <tr>
                          {missingReferenceSummary.map(group => (
                            <td key={group.field} className="border-r border-amber-100 px-2 py-1.5 align-top last:border-r-0">
                              <ul className="max-h-24 space-y-0.5 overflow-auto">
                                {group.values.map((value, index) => (
                                  <li key={`${index}-${value}`} className="break-words">{value}</li>
                                ))}
                              </ul>
                            </td>
                          ))}
                        </tr>
                      </tbody>
                    </table>
                  </div>
                  <p className="mt-1 text-[11px] text-amber-900">
                    Mã người dùng được tìm trong phạm vi dữ liệu bạn có quyền truy cập. Các khoản phụ thu/khuyến mãi nhập trực tiếp bằng số tiền không được liệt kê như cấu hình còn thiếu.
                  </p>
                </div>
              ) : (
                <div className="mt-2 flex flex-wrap gap-1.5" data-testid="missing-reference-quick-actions">
                  {missingReferenceSummary
                    .filter(group => ["Danh mục thu", "Danh mục chi", "Giảm trừ / Khuyến mãi", "Phụ thu"].includes(group.field))
                    .map(group => (
                      <Button
                        key={group.field}
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-7 bg-white px-2 text-xs"
                        onClick={() => {
                          if (group.field === "Danh mục thu" || group.field === "Danh mục chi") {
                            openCategoryCreator(group.field, group.values);
                          } else {
                            openAdjustmentCreator(group.field, group.values);
                          }
                        }}
                      >
                        <Plus className="mr-1 h-3.5 w-3.5 text-emerald-700" />
                        {group.field === "Giảm trừ / Khuyến mãi"
                          ? "Khuyến mãi"
                          : group.field === "Phụ thu"
                            ? "Phụ thu"
                            : group.field}
                      </Button>
                    ))}
                </div>
              )}
            </section>
          )}
          {warningCount > 0 && (
            <p className="text-xs text-muted-foreground">
              Dòng có cảnh báo vẫn có thể nhập. Người dùng không khớp sẽ lưu dạng text; danh mục không khớp sẽ để trống. Mã người dùng khớp nhiều hồ sơ, cơ sở, loại phiếu hoặc số tiền không hợp lệ vẫn cần xử lý.
            </p>
          )}
          <p className="text-[11px] text-muted-foreground">
            Ô đỏ: lỗi cần xử lý; ô vàng: cảnh báo. Hóa đơn đã có được ẩn mặc định và không nhập lại. Mã/tên không khớp được lưu dạng text; danh mục không khớp để trống; lớp không khớp bỏ qua liên kết.
          </p>
          <div className="min-h-0 flex-1 overflow-auto rounded-md border">
            <table className="w-full min-w-[2200px] border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-muted">
                <tr>
                  <th className="p-2 text-left">Dòng</th>
                  <th className="p-2 text-left">Số hóa đơn</th>
                  <th className="p-2 text-left">Mã người dùng / Tên</th>
                  <th className="p-2 text-left">Loại</th>
                  <th className="p-2 text-left">Cơ sở</th>
                  <th className="p-2 text-left">Danh mục</th>
                  <th className="p-2 text-right">Số tiền file (đã điều chỉnh)</th>
                  <th className="p-2 text-right">Giảm trừ (file / tính được)</th>
                  <th className="p-2 text-right">Phụ thu (file / tính được)</th>
                  <th className="p-2 text-right">Tổng sẽ lưu</th>
                  <th className="p-2 text-left">Ngày hóa đơn</th>
                  <th className="p-2 text-left">Ngày thanh toán</th>
                  <th className="p-2 text-left">Hạn thanh toán</th>
                  <th className="p-2 text-left">Hình thức thanh toán</th>
                  <th className="p-2 text-left">Lớp học</th>
                  <th className="p-2 text-left">Mô tả / Ghi chú</th>
                  <th className="p-2 text-left">Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {displayRows.length === 0 ? (
                  <tr>
                    <td colSpan={17} className="p-6 text-center text-sm text-muted-foreground">
                      {alreadyImportedCount > 0
                        ? `Tất cả ${alreadyImportedCount} hóa đơn trong file đã có trên hệ thống; không có dòng mới để nhập.`
                        : "Không có dòng cần hiển thị."}
                    </td>
                  </tr>
                ) : displayRows.map(row => (
                  <tr
                    key={row.rowNumber}
                    className={`border-t align-top ${row.alreadyImported ? "bg-muted/40 text-muted-foreground" : ""}`}
                  >
                    <td className="whitespace-nowrap p-2">{row.rowNumber}</td>
                    <td className={`whitespace-nowrap p-2 ${cellTone(row, "sourceCode")}`} title={row.alreadyImported ? "Hóa đơn đã có trên hệ thống và sẽ được bỏ qua." : cellTitle(row, "sourceCode")}>{row.savedCode ?? (row.sourceCode || "Tự cấp mã")}{row.alreadyImported ? " · Đã có" : ""}</td>
                    <td className={`max-w-[220px] break-words p-2 ${cellTone(row, "person")}`} title={cellTitle(row, "person")}>{row.personCode ? `${row.personCode} · ` : ""}{row.label}</td>
                    <td className={`p-2 ${cellTone(row, "type")}`} title={cellTitle(row, "type")}>{row.typeLabel}</td>
                    <td className={`p-2 ${cellTone(row, "location")}`} title={cellTitle(row, "location")}>{row.locationLabel}</td>
                    <td className={`p-2 ${cellTone(row, "category")}`} title={cellTitle(row, "category")}>{row.categoryLabel}</td>
                    <td className={`whitespace-nowrap p-2 text-right ${cellTone(row, "amount")}`} title={cellTitle(row, "amount")}>{numberText(row.amount)}</td>
                    <td className={`min-w-[170px] p-2 text-right ${cellTone(row, "promotion")}`} title={cellTitle(row, "promotion")}>
                      <div className="break-words text-left">{row.promotionSourceLabel}</div>
                      <div className="mt-1 whitespace-nowrap text-muted-foreground">Nhận diện: {numberText(row.promotion)}</div>
                    </td>
                    <td className={`min-w-[170px] p-2 text-right ${cellTone(row, "surcharge")}`} title={cellTitle(row, "surcharge")}>
                      <div className="break-words text-left">{row.surchargeSourceLabel}</div>
                      <div className="mt-1 whitespace-nowrap text-muted-foreground">Nhận diện: {numberText(row.surcharge)}</div>
                    </td>
                    <td className="whitespace-nowrap p-2 text-right">{numberText(row.grandTotal)}</td>
                    <td className={`whitespace-nowrap p-2 ${cellTone(row, "invoiceDate")}`} title={cellTitle(row, "invoiceDate")}>{row.invoiceDate}</td>
                    <td className={`whitespace-nowrap p-2 ${cellTone(row, "paidAt")}`} title={cellTitle(row, "paidAt")}>{row.paidAtLabel}</td>
                    <td className={`whitespace-nowrap p-2 ${cellTone(row, "dueDate")}`} title={cellTitle(row, "dueDate")}>{row.dueDateLabel}</td>
                    <td className={`max-w-[180px] whitespace-normal break-words p-2 ${cellTone(row, "paymentMethod")}`} title={cellTitle(row, "paymentMethod")}>{row.paymentMethodLabel}</td>
                    <td className={`max-w-[180px] whitespace-normal break-words p-2 ${cellTone(row, "class")}`} title={cellTitle(row, "class")}>{row.classLabel}</td>
                    <td className={`max-w-[240px] whitespace-normal break-words p-2 ${cellTone(row, "description")}`} title={cellTitle(row, "description")}>{row.descriptionLabel}</td>
                    <td className={`p-2 ${cellTone(row, "status")}`} title={cellTitle(row, "status")}>{row.statusLabel}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : (
        <div className="flex min-h-[220px] flex-1 flex-col items-center justify-center gap-2 rounded-lg border border-dashed text-center text-sm text-muted-foreground">
          <FileSpreadsheet className="h-8 w-8 text-emerald-600" />
          <p>Chọn file Excel để xem trước các cột được đối chiếu.</p>
          <p className="text-xs">File .xls, .xlsx và .csv được hỗ trợ.</p>
        </div>
      )}
      <Dialog
        open={unlinkedImportConfirmationOpen}
        onOpenChange={open => {
          if (!saving) setUnlinkedImportConfirmationOpen(open);
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>Chọn hóa đơn cần nhập</DialogTitle>
            <DialogDescription>
              Chọn chỉ nhập hóa đơn đã liên kết hồ sơ học viên/nhân sự, hoặc nhập tất cả dòng hợp lệ.
              Dòng chưa liên kết sẽ lưu mã/tên dạng text hoặc để trống; hệ thống không tự tạo hồ sơ.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2 sm:grid-cols-2">
            <div className="rounded-md border bg-muted/30 p-3 text-sm">
              <div className="font-medium">Có liên kết người dùng</div>
              <div className="mt-1">{linkedReadyRows.length} hóa đơn · {numberText(linkedReadyTotal)}</div>
            </div>
            <div className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">
              <div className="font-medium">Chưa liên kết người dùng</div>
              <div className="mt-1">{unlinkedReadyRows.length} hóa đơn · {numberText(unlinkedReadyTotal)}</div>
            </div>
          </div>
          <p className="text-xs text-muted-foreground">
            {errorCount > 0
              ? `${errorCount} dòng còn lỗi và ${alreadyImportedCount} hóa đơn đã có sẽ không nằm trong hai lựa chọn này.`
              : `${alreadyImportedCount} hóa đơn đã có sẽ không nằm trong hai lựa chọn này.`}
          </p>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={saving}
              onClick={() => setUnlinkedImportConfirmationOpen(false)}
            >
              Quay lại
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={saving || linkedReadyRows.length === 0}
              onClick={confirmImportLinkedRows}
              data-testid="confirm-linked-invoice-import"
            >
              Chỉ nhập có liên kết ({linkedReadyRows.length})
            </Button>
            <Button
              type="button"
              disabled={saving || readyCount === 0}
              onClick={confirmImportAllRows}
              data-testid="confirm-all-invoice-import"
            >
              {saving
                ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Đang nhập...</>
                : `Nhập tất cả hợp lệ (${readyCount})`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={categoryTypeToCreate !== null}
        onOpenChange={open => {
          if (!open && !creatingCategories) {
            setCategoryTypeToCreate(null);
            setSelectedCategoryNames([]);
            setAvailableCategoryNames([]);
          }
        }}
      >
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>
              Thêm nhanh {categoryTypeToCreate === "income" ? "danh mục thu" : "danh mục chi"}
            </DialogTitle>
            <DialogDescription>
              Chọn các tên còn thiếu cần tạo. Các mục được tạo dùng chung một mức VAT.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">
                Danh sách ({selectedCategoryNames.length}/{availableCategoryNames.length} đã chọn)
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={creatingCategories || availableCategoryNames.length === 0}
                onClick={() => setSelectedCategoryNames(
                  selectedCategoryNames.length === availableCategoryNames.length
                    ? []
                    : [...availableCategoryNames],
                )}
              >
                {selectedCategoryNames.length === availableCategoryNames.length ? "Bỏ chọn tất cả" : "Chọn tất cả"}
              </Button>
            </div>
            <div className="max-h-56 space-y-1 overflow-y-auto rounded-md border p-2">
              {availableCategoryNames.map((name, index) => (
                <label key={`${index}-${name}`} className="flex cursor-pointer items-start gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted">
                  <input
                    type="checkbox"
                    className="mt-0.5"
                    checked={selectedCategoryNames.includes(name)}
                    disabled={creatingCategories}
                    onChange={() => setSelectedCategoryNames(current =>
                      current.includes(name) ? current.filter(item => item !== name) : [...current, name],
                    )}
                  />
                  <span className="break-words">{name}</span>
                </label>
              ))}
            </div>
            {uniqueSelectedCategoryCount < selectedCategoryNames.length && (
              <p className="text-xs text-muted-foreground">
                Các tên chỉ khác dấu hoặc chữ hoa/thường được hệ thống nhận diện tương đương và chỉ tạo một danh mục.
              </p>
            )}
            <div className="space-y-1.5">
              <label className="text-sm font-medium">Mức VAT áp dụng cho các danh mục đã chọn</label>
              <Select value={categoryVatRate} onValueChange={setCategoryVatRate} disabled={creatingCategories}>
                <SelectTrigger data-testid="quick-add-category-vat">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INVOICE_VAT_RATES.map(rate => (
                    <SelectItem key={rate} value={String(rate)}>{formatInvoiceVatRate(rate)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={creatingCategories}
              onClick={() => setCategoryTypeToCreate(null)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              disabled={creatingCategories || uniqueSelectedCategoryCount === 0}
              onClick={() => void handleCreateMissingCategories()}
              data-testid="quick-add-create-categories"
            >
              {creatingCategories
                ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Đang tạo...</>
                : `Tạo ${uniqueSelectedCategoryCount} danh mục`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <Dialog
        open={adjustmentTypeToCreate !== null}
        onOpenChange={open => {
          if (!open && !creatingAdjustments) {
            setAdjustmentTypeToCreate(null);
            setAdjustmentDrafts([]);
            setSelectedAdjustmentDraftIds([]);
          }
        }}
      >
        <DialogContent className="max-h-[90vh] max-w-5xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              Thêm nhanh {adjustmentTypeToCreate === "promotion" ? "khuyến mãi" : "phụ thu"}
            </DialogTitle>
            <DialogDescription>
              Mã được tự tạo; tên lấy từ file. Ví dụ, “KM 10% (100000)” lấy mức 10%, còn “Phụ thu B (200000)” lấy 200000 đ. Mục chưa rõ mức sẽ để trống để bạn chỉnh trước khi tạo.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">
                Danh sách ({selectedAdjustmentDraftIds.length}/{adjustmentDrafts.length} đã chọn)
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={creatingAdjustments || adjustmentDrafts.length === 0}
                onClick={() => setSelectedAdjustmentDraftIds(
                  selectedAdjustmentDraftIds.length === adjustmentDrafts.length
                    ? []
                    : adjustmentDrafts.map(draft => draft.id),
                )}
              >
                {selectedAdjustmentDraftIds.length === adjustmentDrafts.length ? "Bỏ chọn tất cả" : "Chọn tất cả"}
              </Button>
            </div>
            <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
              {adjustmentDrafts.map(draft => {
                const selected = selectedAdjustmentDraftIds.includes(draft.id);
                return (
                  <section key={draft.id} className="rounded-md border p-3">
                    <div className="mb-2 flex items-start gap-2">
                      <input
                        type="checkbox"
                        className="mt-1"
                        checked={selected}
                        disabled={creatingAdjustments}
                        aria-label={`Chọn ${draft.name}`}
                        onChange={() => setSelectedAdjustmentDraftIds(current =>
                          current.includes(draft.id)
                            ? current.filter(id => id !== draft.id)
                            : [...current, draft.id],
                        )}
                      />
                      <div className="min-w-0 flex-1">
                        <p className="text-xs text-muted-foreground">Trong file: {draft.sourceLabels.join(" · ")}</p>
                        <div className="mt-2 grid gap-2 md:grid-cols-2">
                          <label className="space-y-1 text-xs font-medium">
                            Mã
                            <input
                              className="h-9 w-full rounded-md border bg-background px-2 text-sm font-normal"
                              value={draft.code}
                              disabled={creatingAdjustments}
                              onChange={event => updateAdjustmentDraft(draft.id, { code: event.target.value })}
                              aria-label={`Mã ${draft.name}`}
                            />
                          </label>
                          <label className="space-y-1 text-xs font-medium">
                            Tên
                            <input
                              className="h-9 w-full rounded-md border bg-background px-2 text-sm font-normal"
                              value={draft.name}
                              disabled={creatingAdjustments}
                              onChange={event => updateAdjustmentDraft(draft.id, { name: event.target.value })}
                              aria-label={`Tên ${draft.name}`}
                            />
                          </label>
                        </div>
                        <div className="mt-2 grid gap-2 sm:grid-cols-[minmax(0,1fr)_150px]">
                          <label className="space-y-1 text-xs font-medium">
                            Mức áp dụng
                            <input
                              type="number"
                              min="0"
                              step="any"
                              className="h-9 w-full rounded-md border bg-background px-2 text-sm font-normal"
                              value={draft.valueAmount}
                              placeholder="Để trống nếu chưa rõ"
                              disabled={creatingAdjustments}
                              onChange={event => updateAdjustmentDraft(draft.id, { valueAmount: event.target.value })}
                              aria-label={`Mức áp dụng ${draft.name}`}
                            />
                          </label>
                          <label className="space-y-1 text-xs font-medium">
                            Kiểu mức
                            <select
                              className="h-9 w-full rounded-md border bg-background px-2 text-sm font-normal"
                              value={draft.valueType}
                              disabled={creatingAdjustments}
                              onChange={event => updateAdjustmentDraft(draft.id, {
                                valueType: event.target.value as QuickAdjustmentDraft["valueType"],
                              })}
                              aria-label={`Kiểu mức ${draft.name}`}
                            >
                              <option value="">Chưa xác định</option>
                              <option value="percent">Phần trăm (%)</option>
                              <option value="vnd">Số tiền (đ)</option>
                            </select>
                          </label>
                        </div>
                        {draft.needsReview && (
                          <p className="mt-2 text-xs text-amber-700">
                            File có nhiều mức khác nhau cho cùng tên; mức áp dụng đã để trống để bạn xác nhận.
                          </p>
                        )}
                        <details className="mt-2">
                          <summary className="cursor-pointer text-xs text-muted-foreground">Thông tin tùy chọn</summary>
                          <div className="mt-2 grid gap-2 sm:grid-cols-3">
                            <label className="space-y-1 text-xs font-medium">
                              Số lượng
                              <input
                                type="number"
                                min="0"
                                step="1"
                                className="h-9 w-full rounded-md border bg-background px-2 text-sm font-normal"
                                value={draft.quantity}
                                disabled={creatingAdjustments}
                                onChange={event => updateAdjustmentDraft(draft.id, { quantity: event.target.value })}
                              />
                            </label>
                            <label className="space-y-1 text-xs font-medium">
                              Từ ngày
                              <input
                                type="date"
                                className="h-9 w-full rounded-md border bg-background px-2 text-sm font-normal"
                                value={draft.fromDate}
                                disabled={creatingAdjustments}
                                onChange={event => updateAdjustmentDraft(draft.id, { fromDate: event.target.value })}
                              />
                            </label>
                            <label className="space-y-1 text-xs font-medium">
                              Đến ngày
                              <input
                                type="date"
                                className="h-9 w-full rounded-md border bg-background px-2 text-sm font-normal"
                                value={draft.toDate}
                                disabled={creatingAdjustments}
                                onChange={event => updateAdjustmentDraft(draft.id, { toDate: event.target.value })}
                              />
                            </label>
                          </div>
                        </details>
                      </div>
                    </div>
                  </section>
                );
              })}
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={creatingAdjustments}
              onClick={() => setAdjustmentTypeToCreate(null)}
            >
              Hủy
            </Button>
            <Button
              type="button"
              disabled={creatingAdjustments || selectedAdjustmentDrafts.length === 0}
              onClick={() => void handleCreateMissingAdjustments()}
              data-testid="quick-add-create-adjustments"
            >
              {creatingAdjustments
                ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Đang tạo...</>
                : `Tạo ${selectedAdjustmentDrafts.length} mục`}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
