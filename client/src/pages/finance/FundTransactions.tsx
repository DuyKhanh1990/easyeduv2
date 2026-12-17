import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { useLanguage } from "@/hooks/use-language";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { format } from "date-fns";
import type { DateRange } from "react-day-picker";
import {
  ArrowDownToLine,
  ArrowRightLeft,
  BadgeCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Eye,
  Filter,
  Pencil,
  Plus,
  Search,
  Settings2,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { useLocations } from "@/hooks/use-locations";
import { useAuth } from "@/hooks/use-auth";
import { FundTransactionDateRangePicker } from "@/components/finance/FundTransactionDateRangePicker";
import {
  FundTransactionFilterDrawer,
  type FundTransactionFilters,
} from "@/components/finance/FundTransactionFilterDrawer";
import { FundTransactionAuditTab } from "./components/FundTransactionAuditTab";
import { FundTransactionViewDialog } from "./components/FundTransactionViewDialog";
import { FundTransactionImportDialog } from "./components/FundTransactionImportDialog";
import { getInvoiceBusinessDateKey } from "@/types/invoice-types";

type FundStatus = "Đã xác nhận" | "Chờ xác nhận";
type FundKind = "Nhập quỹ" | "Xuất quỹ" | "Chuyển quỹ";
type FundEntryKind = Exclude<FundKind, "Chuyển quỹ">;
type BulkFundAction = "pending" | "confirmed" | "delete";

type BulkFundActionResult = {
  processedCount: number;
  skippedCount: number;
  skipped: Array<{ voucherCode: string; reason: string }>;
};

type Transaction = {
  id: string;
  invoiceId: string | null;
  invoiceScheduleId: string | null;
  voucherCode: string;
  invoiceCode: string;
  invoiceLabel: string | null;
  fundId: string;
  fund: string;
  fundCode: string;
  destinationFundId: string | null;
  destinationFund: string | null;
  entrySide: "source" | "destination" | null;
  entryFundId: string;
  entryFund: string;
  entryFundCode: string;
  kind: FundKind;
  title: string;
  amount: string | number;
  status: FundStatus;
  description: string;
  date: string;
  creator: string;
  branch: string;
  locationId: string;
  recipientName: string | null;
  canEdit: boolean;
  canDelete: boolean;
  canChangeStatus: boolean;
};

type FundTransactionFormData = {
  locationId: string;
  fundId: string;
  title: string;
  invoiceId: string;
  invoiceScheduleId: string | null;
  recipientName: string;
  description: string;
  createdAt: string;
  status: "pending" | "confirmed";
};

type FundTransferFormData = {
  locationId: string;
  fundId: string;
  destinationFundId: string;
  title: string;
  amount: string;
};

const money = (amount: number | string) => `${new Intl.NumberFormat("vi-VN").format(Number(amount) || 0)} đ`;
const formatTransactionDate = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleDateString("vi-VN");
};

export default function FundTransactions() {
  const { t } = useLanguage();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data: transactions = [], isLoading, isError } = useQuery<Transaction[]>({
    queryKey: ["/api/finance/fund-transactions"],
  });
  const { data: fundRecords = [] } = useQuery<FundOption[]>({
    queryKey: ["/api/finance/funds"],
  });
  const [statusTab, setStatusTab] = useState<"Tất cả" | FundStatus>("Tất cả");
  const [pageTab, setPageTab] = useState<"transactions" | "audit">("transactions");
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState<FundTransactionFilters>({ locationId: "", kind: "", fundId: "" });
  const [draftFilters, setDraftFilters] = useState<FundTransactionFilters>({ locationId: "", kind: "", fundId: "" });
  const [dateRange, setDateRange] = useState<DateRange | undefined>();
  const [showFilters, setShowFilters] = useState(false);
  const [detail, setDetail] = useState<Transaction | null>(null);
  const [editTarget, setEditTarget] = useState<Transaction | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Transaction | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<Transaction | null>(null);
  const [bulkActionTarget, setBulkActionTarget] = useState<BulkFundAction | null>(null);
  const [selectedTransactionIds, setSelectedTransactionIds] = useState<string[]>([]);
  const [isBulkActionMenuOpen, setIsBulkActionMenuOpen] = useState(false);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const [createKind, setCreateKind] = useState<FundEntryKind | null>(null);
  const [createTransferOpen, setCreateTransferOpen] = useState(false);
  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [isExporting, setIsExporting] = useState(false);
  const confirmMutation = useMutation({
    mutationFn: ({ transactionId, status }: { transactionId: string; status: "pending" | "confirmed" }) =>
      apiRequest("PATCH", `/api/finance/fund-transactions/${transactionId}/status`, { status }),
    onSuccess: (_data, variables) => {
      setConfirmTarget(null);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/fund-transactions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/funds"] });
      queryClient.invalidateQueries({
        predicate: query => String(query.queryKey[0] ?? "").startsWith("/api/finance/fund-transactions/audit-logs"),
      });
      toast({ title: variables.status === "confirmed" ? "Đã xác nhận giao dịch quỹ" : "Đã chuyển về chờ xác nhận" });
    },
    onError: (error: Error) => toast({
      title: "Không thể chuyển trạng thái giao dịch quỹ",
      description: error.message,
      variant: "destructive",
    }),
  });
  const bulkActionMutation = useMutation({
    mutationFn: async ({ action, transactionIds }: { action: BulkFundAction; transactionIds: string[] }) => {
      const response = await apiRequest("POST", "/api/finance/fund-transactions/bulk-action", { action, transactionIds });
      return response.json() as Promise<BulkFundActionResult>;
    },
    onSuccess: (result, variables) => {
      setBulkActionTarget(null);
      setSelectedTransactionIds([]);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/fund-transactions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/funds"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
      queryClient.invalidateQueries({
        predicate: query => String(query.queryKey[0] ?? "").startsWith("/api/finance/fund-transactions/audit-logs"),
      });
      const operation = variables.action === "delete"
        ? "Xóa"
        : variables.action === "confirmed"
          ? "Xác nhận"
          : "Chuyển về chờ xác nhận";
      const skippedDetail = result.skipped.slice(0, 2)
        .map(row => `${row.voucherCode}: ${row.reason}`)
        .join(" · ");
      toast({
        title: result.processedCount > 0
          ? `${operation} ${result.processedCount} phiếu`
          : "Không có phiếu nào được xử lý",
        description: result.skippedCount > 0
          ? `Bỏ qua ${result.skippedCount} phiếu.${skippedDetail ? ` ${skippedDetail}` : ""}`
          : undefined,
      });
    },
    onError: (error: Error) => toast({
      title: "Không thể xử lý hàng loạt phiếu quỹ",
      description: error.message,
      variant: "destructive",
    }),
  });
  const updateMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: FundTransactionFormData }) =>
      apiRequest("PUT", `/api/finance/fund-transactions/${id}`, data),
    onSuccess: () => {
      setEditTarget(null);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/fund-transactions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/funds"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
      queryClient.invalidateQueries({
        predicate: query => String(query.queryKey[0] ?? "").startsWith("/api/finance/fund-transactions/audit-logs"),
      });
      toast({ title: "Đã cập nhật phiếu quỹ" });
    },
    onError: (error: Error) => toast({
      title: "Không thể cập nhật phiếu quỹ",
      description: error.message,
      variant: "destructive",
    }),
  });
  const createMutation = useMutation({
    mutationFn: (data: FundTransactionFormData & { kind: FundEntryKind }) =>
      apiRequest("POST", "/api/finance/fund-transactions", data),
    onSuccess: (_data, variables) => {
      setCreateKind(null);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/fund-transactions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/funds"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
      queryClient.invalidateQueries({
        predicate: query => String(query.queryKey[0] ?? "").startsWith("/api/finance/fund-transactions/audit-logs"),
      });
      toast({ title: variables.kind === "Nhập quỹ" ? "Đã tạo phiếu nhập quỹ" : "Đã tạo phiếu xuất quỹ" });
    },
    onError: (error: Error) => toast({
      title: "Không thể tạo phiếu quỹ",
      description: error.message,
      variant: "destructive",
    }),
  });
  const createTransferMutation = useMutation({
    mutationFn: (data: FundTransferFormData) =>
      apiRequest("POST", "/api/finance/fund-transactions/transfer", data),
    onSuccess: () => {
      setCreateTransferOpen(false);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/fund-transactions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/funds"] });
      queryClient.invalidateQueries({
        predicate: query => String(query.queryKey[0] ?? "").startsWith("/api/finance/fund-transactions/audit-logs"),
      });
      toast({ title: "Đã tạo phiếu chuyển quỹ", description: "Phiếu đang chờ xác nhận." });
    },
    onError: (error: Error) => toast({
      title: "Không thể tạo phiếu chuyển quỹ",
      description: error.message,
      variant: "destructive",
    }),
  });
  const updateTransferMutation = useMutation({
    mutationFn: ({ id, data }: { id: string; data: FundTransferFormData }) =>
      apiRequest("PUT", `/api/finance/fund-transactions/${id}/transfer`, data),
    onSuccess: () => {
      setEditTarget(null);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/fund-transactions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/funds"] });
      queryClient.invalidateQueries({
        predicate: query => String(query.queryKey[0] ?? "").startsWith("/api/finance/fund-transactions/audit-logs"),
      });
      toast({ title: "Đã cập nhật phiếu chuyển quỹ ở cả hai quỹ" });
    },
    onError: (error: Error) => toast({
      title: "Không thể cập nhật phiếu chuyển quỹ",
      description: error.message,
      variant: "destructive",
    }),
  });
  const deleteMutation = useMutation({
    mutationFn: (transactionId: string) =>
      apiRequest("DELETE", `/api/finance/fund-transactions/${transactionId}`),
    onSuccess: () => {
      setDeleteTarget(null);
      queryClient.invalidateQueries({ queryKey: ["/api/finance/fund-transactions"] });
      queryClient.invalidateQueries({ queryKey: ["/api/finance/invoices"] });
      toast({ title: "Đã xóa phiếu quỹ" });
    },
    onError: (error: Error) => toast({
      title: "Không thể xóa phiếu quỹ",
      description: error.message,
      variant: "destructive",
    }),
  });

  const locationOptions = useMemo(
    () => [...new Map(transactions.map(row => [row.locationId, { id: row.locationId, name: row.branch }])).values()]
      .sort((left, right) => left.name.localeCompare(right.name, "vi")),
    [transactions],
  );
  const fundOptions = useMemo(
    () => fundRecords.map(fund => ({ id: fund.id, name: fund.name, code: fund.code }))
      .sort((left, right) => left.code.localeCompare(right.code, "vi")),
    [fundRecords],
  );
  const filtered = useMemo(() => transactions.filter((row) => {
    const needle = search.trim().toLocaleLowerCase("vi");
    const matchesText = !needle || [row.title, row.description, row.creator, row.invoiceCode, row.voucherCode, row.branch, row.fund, row.fundCode, row.destinationFund ?? ""]
      .some((value) => value.toLocaleLowerCase("vi").includes(needle));
    const rowDate = getInvoiceBusinessDateKey(row.date);
    const fromDate = dateRange?.from ? format(dateRange.from, "yyyy-MM-dd") : "";
    const toDate = dateRange?.to ? format(dateRange.to, "yyyy-MM-dd") : "";
    const matchesDate = !fromDate
      || (toDate
        ? rowDate >= fromDate && rowDate <= toDate
        : rowDate === fromDate);
    return matchesText
      && (statusTab === "Tất cả" || row.status === statusTab)
      && (!filters.locationId || row.locationId === filters.locationId)
      && (!filters.kind || row.kind === filters.kind)
      && (!filters.fundId || row.entryFundId === filters.fundId)
      && matchesDate;
  }), [transactions, search, statusTab, filters, dateRange]);

  const filteredGroups = useMemo(() => {
    const groupsById = new Map<string, Transaction[]>();
    const orderedIds: string[] = [];
    for (const row of filtered) {
      if (!groupsById.has(row.id)) {
        groupsById.set(row.id, []);
        orderedIds.push(row.id);
      }
      groupsById.get(row.id)!.push(row);
    }
    return orderedIds.map(id => groupsById.get(id)!);
  }, [filtered]);
  const pageCount = Math.max(1, Math.ceil(filteredGroups.length / pageSize));
  const pageRows = useMemo(
    () => filteredGroups.slice((page - 1) * pageSize, page * pageSize).flat(),
    [filteredGroups, page, pageSize],
  );
  const selectedIdSet = useMemo(() => new Set(selectedTransactionIds), [selectedTransactionIds]);
  const selectedRows = useMemo(
    () => transactions.filter(row => selectedIdSet.has(row.id) && row.entrySide !== "destination"),
    [transactions, selectedIdSet],
  );
  const selectablePageRows = pageRows.filter(row => row.entrySide !== "destination" && (row.canChangeStatus || row.canDelete));
  const selectedPageCount = selectablePageRows.filter(row => selectedIdSet.has(row.id)).length;
  const allSelectablePageRowsSelected = selectablePageRows.length > 0 && selectedPageCount === selectablePageRows.length;
  const someSelectablePageRowsSelected = selectedPageCount > 0 && !allSelectablePageRowsSelected;
  const canRunBulkStatusAction = selectedRows.some(row => row.canChangeStatus);
  const canRunBulkDeleteAction = selectedRows.some(row => row.canDelete);
  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = someSelectablePageRowsSelected;
    }
  }, [someSelectablePageRowsSelected]);

  const toggleSelectedTransaction = (transactionId: string, checked: boolean) => {
    if (checked && !selectedIdSet.has(transactionId) && selectedTransactionIds.length >= 200) {
      toast({ title: "Chọn tối đa 200 phiếu cho mỗi lần thao tác.", variant: "destructive" });
      return;
    }
    setSelectedTransactionIds(current => checked
      ? current.includes(transactionId) ? current : [...current, transactionId]
      : current.filter(id => id !== transactionId));
  };

  const toggleCurrentPageSelection = (checked: boolean) => {
    const pageIds = new Set(selectablePageRows.map(row => row.id));
    if (checked) {
      const nextIds = new Set([...selectedTransactionIds, ...pageIds]);
      if (nextIds.size > 200) {
        toast({ title: "Chọn tối đa 200 phiếu cho mỗi lần thao tác.", variant: "destructive" });
        return;
      }
      setSelectedTransactionIds([...nextIds]);
      return;
    }
    setSelectedTransactionIds(current => current.filter(id => !pageIds.has(id)));
  };

  useEffect(() => {
    setIsBulkActionMenuOpen(selectedTransactionIds.length > 0);
  }, [selectedTransactionIds]);

  useEffect(() => setPage(1), [search, statusTab, filters, dateRange, pageSize]);

  const groupedFunds = useMemo(() => {
    const referencedFundIds = new Set(pageRows.map(row => row.entryFundId));
    const groups = new Map<string, { fundId: string; name: string; rows: Transaction[] }>();
    for (const fund of fundRecords) {
      if (!referencedFundIds.has(fund.id)) continue;
      groups.set(fund.id, {
        fundId: fund.id,
        name: `${fund.code} · ${fund.name}`,
        rows: [],
      });
    }
    for (const row of pageRows) {
      const group = groups.get(row.entryFundId) ?? { fundId: row.entryFundId, name: `${row.entryFundCode} · ${row.entryFund}`, rows: [] };
      group.rows.push(row);
      groups.set(row.entryFundId, group);
    }
    return [...groups.values()];
  }, [pageRows, fundRecords]);
  const confirmedTotalsByFund = useMemo(() => {
    const totals = new Map<string, { income: number; expense: number }>();
    for (const row of transactions) {
      if (row.status !== "Đã xác nhận") continue;
      const total = totals.get(row.entryFundId) ?? { income: 0, expense: 0 };
      if (row.kind === "Nhập quỹ" || (row.kind === "Chuyển quỹ" && row.entrySide === "destination")) {
        total.income += Number(row.amount) || 0;
      } else {
        total.expense += Number(row.amount) || 0;
      }
      totals.set(row.entryFundId, total);
    }
    return totals;
  }, [transactions]);

  const handleExport = async () => {
    if (!filtered.length || isExporting) return;
    setIsExporting(true);
    try {
      const ExcelJS = (await import("exceljs")).default;
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet("Giao dịch quỹ");
      const columns = [
        { header: "Quỹ", key: "fund", width: 30 },
        { header: "Số phiếu", key: "voucherCode", width: 16 },
        { header: "Cơ sở", key: "branch", width: 24 },
        { header: "Loại", key: "kind", width: 22 },
        { header: "Tiêu đề", key: "title", width: 42 },
        { header: "Số tiền", key: "amount", width: 18 },
        { header: "Trạng thái", key: "status", width: 20 },
        { header: "Mô tả", key: "description", width: 42 },
        { header: "Ngày tạo", key: "date", width: 16 },
        { header: "Được tạo bởi", key: "creator", width: 28 },
      ] as const;

      worksheet.mergeCells(1, 1, 1, columns.length);
      worksheet.getCell(1, 1).value = "DANH SÁCH GIAO DỊCH QUỸ";
      worksheet.getCell(1, 1).font = { bold: true, size: 14 };
      worksheet.getRow(1).height = 24;
      worksheet.mergeCells(2, 1, 2, columns.length);
      worksheet.getCell(2, 1).value = `Theo dữ liệu đang lọc · ${filtered.length} dòng`;
      worksheet.getCell(2, 1).font = { italic: true, color: { argb: "FF64748B" } };

      worksheet.columns = columns.map(({ key, width }) => ({ key, width }));
      const headerRow = worksheet.addRow(columns.map(column => column.header));
      headerRow.font = { bold: true, color: { argb: "FF1E293B" } };
      headerRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
      headerRow.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
      headerRow.height = 30;

      for (const row of filtered) {
        worksheet.addRow({
          fund: [row.entryFundCode, row.entryFund].filter(Boolean).join(" · "),
          voucherCode: row.voucherCode,
          branch: row.branch,
          kind: row.kind === "Chuyển quỹ"
            ? `Chuyển quỹ (${row.entrySide === "destination" ? "nhận" : "xuất"})`
            : row.kind,
          title: row.title,
          amount: Number(row.amount) || 0,
          status: row.status,
          description: row.description,
          date: formatTransactionDate(row.date),
          creator: row.creator,
        }).alignment = { vertical: "middle", wrapText: true };
      }
      worksheet.getColumn(6).numFmt = "#,##0.##";
      worksheet.getColumn(6).alignment = { horizontal: "right", vertical: "middle" };
      worksheet.views = [{ state: "frozen", ySplit: 3 }];
      worksheet.autoFilter = {
        from: { row: 3, column: 1 },
        to: { row: 3, column: columns.length },
      };

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `giao_dich_quy_${format(new Date(), "yyyyMMdd_HHmm")}.xlsx`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast({ title: `Đã tải ${filtered.length} dòng giao dịch quỹ` });
    } catch (error) {
      toast({
        title: "Không thể tải danh sách giao dịch quỹ",
        description: error instanceof Error ? error.message : "Vui lòng thử lại.",
        variant: "destructive",
      });
    } finally {
      setIsExporting(false);
    }
  };

  const clearFilters = () => {
    setSearch("");
    const emptyFilters = { locationId: "", kind: "", fundId: "" };
    setFilters(emptyFilters);
    setDraftFilters(emptyFilters);
    setDateRange(undefined);
    setStatusTab("Tất cả");
  };

  const nextFundStatus = confirmTarget?.status === "Đã xác nhận" ? "pending" : "confirmed";
  const nextFundStatusLabel = nextFundStatus === "confirmed" ? "Đã xác nhận" : "Chờ xác nhận";

  return (
    <DashboardLayout fullscreen>
      <div className="fund-transactions-page flex h-full min-h-0 flex-col bg-[#f2f3f5] p-3 sm:p-5">
        <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-[#d9dce1] bg-[#fffefa] shadow-[0_2px_8px_rgba(43,52,65,0.07)]">
          <header className="flex flex-col gap-3 border-b border-[#e6e7e9] px-4 py-3 sm:px-5">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="min-w-0">
                <h1 className="text-[18px] font-bold tracking-[-0.02em] text-[#253248]">
                  {t("finance.fundTransactions.title")}
                </h1>
                <p className="mt-1 text-xs text-[#727b89]">
                  Theo dõi phiếu thu, chi theo quỹ và cơ sở.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center rounded-md border border-[#d9dce1] bg-white p-0.5" role="tablist" aria-label="Giao dịch quỹ">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pageTab === "transactions"}
                    onClick={() => setPageTab("transactions")}
                    className={`h-7 rounded px-3 text-xs font-semibold ${pageTab === "transactions" ? "bg-[#3e54a0] text-white" : "text-[#5b6574] hover:bg-[#f1f2f4]"}`}
                  >
                    Giao dịch
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={pageTab === "audit"}
                    onClick={() => setPageTab("audit")}
                    className={`h-7 rounded px-3 text-xs font-semibold ${pageTab === "audit" ? "bg-[#3e54a0] text-white" : "text-[#5b6574] hover:bg-[#f1f2f4]"}`}
                  >
                    Nhật ký
                  </button>
                </div>
                {pageTab === "transactions" && (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        className="inline-flex h-8 items-center gap-1.5 rounded bg-[#3e54a0] px-3 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[#304487] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7283c1]"
                      >
                        <Plus className="h-3.5 w-3.5" />
                        Thêm mới
                        <ChevronDown className="h-3 w-3 opacity-80" />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      <DropdownMenuItem onSelect={() => setCreateKind("Nhập quỹ")} className="cursor-pointer text-xs">
                        Phiếu Nhập quỹ
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setCreateKind("Xuất quỹ")} className="cursor-pointer text-xs">
                        Phiếu Xuất quỹ
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setCreateTransferOpen(true)} className="cursor-pointer text-xs">
                        <ArrowRightLeft className="mr-2 h-3.5 w-3.5" />
                        Phiếu Chuyển quỹ
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}
                {pageTab === "transactions" && (
                  <button
                    type="button"
                    onClick={() => setImportDialogOpen(true)}
                    className="inline-flex h-8 items-center gap-1.5 rounded border border-[#d7d9dd] bg-white px-3 text-xs font-semibold text-[#414958] transition-colors hover:bg-[#f5f5f4]"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Import
                  </button>
                )}
              </div>
            </div>
            {pageTab === "transactions" && <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5" role="tablist" aria-label="Lọc theo trạng thái">
                {(["Tất cả", "Chờ xác nhận", "Đã xác nhận"] as const).map((tab) => {
                  const active = statusTab === tab;
                  const tone = tab === "Chờ xác nhận"
                    ? "border-[#efc982] text-[#ae7624]"
                    : tab === "Đã xác nhận"
                      ? "border-[#a9cdb1] text-[#4f8057]"
                      : "border-[#d9a4a1] text-[#a94842]";
                  return (
                    <button
                      key={tab}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => setStatusTab(tab)}
                      className={`h-7 rounded border px-3 text-[11px] font-semibold transition-colors ${active ? "bg-[#bc514b] text-white border-[#bc514b]" : `bg-white hover:bg-[#f7f7f7] ${tone}`}`}
                    >
                      {tab}
                      {tab !== "Tất cả" && (
                        <span className="ml-1.5 opacity-70">
                          {new Set(transactions.filter(row => row.status === tab).map(row => row.id)).size}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2">
                <FundTransactionDateRangePicker value={dateRange} onChange={setDateRange} />
                <button
                  type="button"
                  onClick={() => {
                    setDraftFilters(filters);
                    setShowFilters(true);
                  }}
                  aria-expanded={showFilters}
                  className={`inline-flex h-8 items-center gap-1.5 rounded border px-3 text-xs font-semibold transition-colors ${showFilters ? "border-[#8290bd] bg-[#f0f2fa] text-[#3e54a0]" : "border-[#d7d9dd] bg-[#f5f5f4] text-[#414958] hover:bg-[#ececeb]"}`}
                >
                  <Filter className="h-3.5 w-3.5" />
                  Bộ lọc
                  {(filters.locationId || filters.kind || filters.fundId) && (
                    <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-[#bc514b]" />
                  )}
                </button>
              </div>
            </div>}
          </header>

          {pageTab === "transactions" ? (
            <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e6e7e9] px-4 py-2.5 sm:px-5">
            <label className="flex h-8 w-full max-w-[280px] items-center gap-2 rounded-full border border-[#d9dce1] bg-white px-3 text-[#828b98] focus-within:border-[#8c9ac7]">
              <Search className="h-3.5 w-3.5 shrink-0" />
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Nhập để tìm kiếm"
                className="min-w-0 flex-1 bg-transparent text-xs text-[#354052] outline-none placeholder:text-[#9aa1ab]"
                aria-label="Tìm kiếm giao dịch"
              />
              {search && (
                <button type="button" aria-label="Xóa tìm kiếm" onClick={() => setSearch("")} className="text-[#9299a2] hover:text-[#3f4857]">
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={isExporting || filtered.length === 0}
                title={filtered.length === 0 ? "Không có giao dịch phù hợp để tải xuống" : undefined}
                className="inline-flex h-8 items-center gap-1.5 rounded border border-[#d7d9dd] bg-white px-3 text-xs font-semibold text-[#414958] transition-colors hover:bg-[#f5f5f4] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <ArrowDownToLine className="h-3.5 w-3.5" />
                {isExporting ? "Đang tạo file..." : "Tải xuống"}
              </button>
              {selectedTransactionIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedTransactionIds([])}
                  className="h-8 rounded border border-[#e3e4e6] bg-white px-2.5 text-xs font-medium text-[#687385] hover:bg-[#f7f7f7]"
                >
                  Bỏ chọn {selectedTransactionIds.length}
                </button>
              )}
              <DropdownMenu open={isBulkActionMenuOpen} onOpenChange={setIsBulkActionMenuOpen} modal={false}>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    disabled={selectedTransactionIds.length === 0}
                    className="inline-flex h-8 items-center gap-1.5 rounded border border-[#d7d9dd] bg-white px-3 text-xs font-semibold text-[#414958] hover:bg-[#f5f5f4] disabled:cursor-not-allowed disabled:opacity-50"
                    aria-label="Hành động hàng loạt trên phiếu đã chọn"
                  >
                    <Settings2 className="h-3.5 w-3.5" />
                    Hành động{selectedTransactionIds.length > 0 ? ` (${selectedTransactionIds.length})` : ""}
                    <ChevronDown className="h-3 w-3 opacity-70" />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="end"
                  className="w-52"
                  onPointerDownOutside={event => {
                    const target = event.target as HTMLElement;
                    if (target.closest('[role="checkbox"], input[type="checkbox"], [data-radix-collection-item]')) {
                      event.preventDefault();
                    }
                  }}
                  onInteractOutside={event => {
                    const target = event.target as HTMLElement;
                    if (target.closest('[role="checkbox"], input[type="checkbox"], [data-radix-collection-item]')) {
                      event.preventDefault();
                    }
                  }}
                >
                  <DropdownMenuItem
                    disabled={!canRunBulkStatusAction}
                    onSelect={() => setBulkActionTarget("pending")}
                    className="gap-2 text-xs"
                  >
                    <Clock3 className="h-3.5 w-3.5 text-[#ad7926]" />
                    Chờ xác nhận
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!canRunBulkStatusAction}
                    onSelect={() => setBulkActionTarget("confirmed")}
                    className="gap-2 text-xs"
                  >
                    <BadgeCheck className="h-3.5 w-3.5 text-[#4d61a5]" />
                    Đã xác nhận
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    disabled={!canRunBulkDeleteAction}
                    onSelect={() => setBulkActionTarget("delete")}
                    className="gap-2 text-xs text-rose-700 focus:text-rose-700"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Xóa
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full min-w-[1160px] border-separate border-spacing-0 text-left text-[11px] text-[#333b48]">
              <thead className="sticky top-0 z-20 bg-[#f6f6f4] text-[10px] font-bold uppercase tracking-[0.035em] text-[#596273] shadow-[0_1px_0_#dfe1e3]">
                <tr>
                  <th className="w-10 px-3 py-2.5">
                    <input
                      ref={selectAllRef}
                      aria-label="Chọn tất cả phiếu trên trang hiện tại"
                      aria-checked={someSelectablePageRowsSelected ? "mixed" : allSelectablePageRowsSelected}
                      type="checkbox"
                      checked={allSelectablePageRowsSelected}
                      disabled={selectablePageRows.length === 0}
                      onChange={event => toggleCurrentPageSelection(event.target.checked)}
                      className="h-3.5 w-3.5 accent-[#3e54a0]"
                    />
                  </th>
                  <th className="w-[82px] px-2 py-2.5">Số phiếu</th>
                  <th className="w-[130px] px-2 py-2.5">Cơ sở</th>
                  <th className="w-[96px] px-2 py-2.5">Loại</th>
                  <th className="w-[215px] px-2 py-2.5">Tiêu đề</th>
                  <th className="w-[130px] px-2 py-2.5">Số tiền</th>
                  <th className="w-[138px] px-2 py-2.5">Trạng thái</th>
                  <th className="min-w-[190px] px-2 py-2.5">Mô tả</th>
                  <th className="w-[122px] px-2 py-2.5">Ngày tạo</th>
                  <th className="w-[145px] px-2 py-2.5">Được tạo bởi</th>
                  <th className="sticky right-0 z-30 w-[112px] border-l border-[#dedfe2] bg-[#f6f6f4] px-2 py-2.5 text-center shadow-[-4px_0_8px_rgba(35,43,56,0.05)]">Quản lý</th>
                </tr>
              </thead>
              <tbody>
                {groupedFunds.map(({ fundId, name, rows }) => {
                  const totals = confirmedTotalsByFund.get(fundId) ?? { income: 0, expense: 0 };
                  const remaining = totals.income - totals.expense;
                  const summary = `Nhập: ${money(totals.income)} | Xuất: ${money(totals.expense)} | Còn: ${money(remaining)}`;
                  return (
                    <FundGroup key={fundId} name={name} summary={summary}>
                      {rows.map((row) => (
                        <tr key={`${row.id}:${row.entrySide ?? "regular"}`} className="group/row bg-white hover:bg-[#f8f9fb]">
                          <td className="border-b border-[#e9eaec] px-3 py-2.5">
                            <input
                              aria-label={`Chọn phiếu ${row.voucherCode}`}
                              type="checkbox"
                              checked={selectedIdSet.has(row.id)}
                              disabled={row.entrySide === "destination" || (!row.canChangeStatus && !row.canDelete) || (!selectedIdSet.has(row.id) && selectedTransactionIds.length >= 200)}
                              onChange={event => toggleSelectedTransaction(row.id, event.target.checked)}
                              className="h-3.5 w-3.5 accent-[#3e54a0]"
                            />
                          </td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 font-medium tabular-nums text-[#404956]">{row.voucherCode}</td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 text-[#596273]">{row.branch}</td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 text-[#596273]">
                            {row.kind === "Chuyển quỹ"
                              ? `Chuyển quỹ (${row.entrySide === "destination" ? "nhận" : "xuất"})`
                              : row.kind}
                          </td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5">
                            <button type="button" onClick={() => setDetail(row)} className="text-left font-medium text-[#39769e] hover:text-[#245d82] hover:underline">
                              {row.title}
                            </button>
                          </td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 font-semibold tabular-nums text-[#394250]">{money(row.amount)}</td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5">
                            {row.canChangeStatus ? (
                              <button
                                type="button"
                                onClick={() => setConfirmTarget(row)}
                                disabled={confirmMutation.isPending}
                                className={`inline-flex items-center gap-1 whitespace-nowrap rounded px-2 py-1 text-[10px] font-semibold text-white disabled:opacity-60 ${
                                  row.status === "Chờ xác nhận"
                                    ? "bg-[#d43b70] hover:bg-[#bd2d5f]"
                                    : "bg-[#4d61a5] hover:bg-[#3e518f]"
                                }`}
                              >
                                {row.status === "Chờ xác nhận"
                                  ? <Clock3 className="h-3 w-3" />
                                  : <BadgeCheck className="h-3 w-3" />}
                                {row.status}
                                <ChevronDown className="h-2.5 w-2.5 opacity-80" />
                              </button>
                            ) : (
                              <span className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] font-semibold text-white ${
                                row.status === "Chờ xác nhận" ? "bg-[#d43b70]" : "bg-[#4d61a5]"
                              }`}>
                                {row.status === "Chờ xác nhận"
                                  ? <Clock3 className="h-3 w-3" />
                                  : <BadgeCheck className="h-3 w-3" />}
                                {row.status}
                              </span>
                            )}
                          </td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 text-[#596273]">{row.description}</td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 tabular-nums text-[#596273]">{formatTransactionDate(row.date)}</td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 text-[#596273]">{row.creator}</td>
                          <td className="sticky right-0 border-b border-l border-[#e9eaec] bg-white px-2 py-1.5 text-center shadow-[-4px_0_8px_rgba(35,43,56,0.035)] group-hover/row:bg-[#f8f9fb]">
                            <div className="flex items-center justify-center gap-1">
                              <ActionIcon label={`Xem phiếu ${row.voucherCode}`} onClick={() => setDetail(row)}>
                                <Eye className="h-3.5 w-3.5" />
                              </ActionIcon>
                              {row.status === "Chờ xác nhận" && (
                                <ActionIcon
                                  label={row.canEdit ? `Sửa phiếu ${row.voucherCode}` : "Bạn không có quyền sửa phiếu này"}
                                  onClick={() => setEditTarget(row)}
                                  disabled={!row.canEdit}
                                >
                                  <Pencil className="h-3.5 w-3.5" />
                                </ActionIcon>
                              )}
                              {row.status === "Chờ xác nhận" && (
                                <ActionIcon
                                  label={row.canDelete ? `Xóa phiếu ${row.voucherCode}` : "Bạn không có quyền xóa phiếu này"}
                                  onClick={() => setDeleteTarget(row)}
                                  danger
                                  disabled={!row.canDelete}
                                >
                                  <Trash2 className="h-3.5 w-3.5" />
                                </ActionIcon>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </FundGroup>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={11} className="px-6 py-16 text-center">
                      <div className="mx-auto flex max-w-xs flex-col items-center">
                        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-[#f0f1f3] text-[#8b929d]"><Search className="h-4 w-4" /></div>
                        <p className="text-sm font-semibold text-[#475164]">
                         {isLoading ? "Đang tải giao dịch quỹ..." : isError ? "Không tải được giao dịch quỹ" : transactions.length ? "Không tìm thấy giao dịch phù hợp" : "Chưa có giao dịch quỹ"}
                        </p>
                        {!isLoading && !isError && <p className="mt-1 text-xs text-[#818a98]">{transactions.length ? "Thử đổi từ khóa hoặc xóa các bộ lọc đang chọn." : "Hóa đơn đã xác nhận và gắn quỹ sẽ hiển thị tại đây."}</p>}
                        <button type="button" onClick={clearFilters} className="mt-3 text-xs font-semibold text-[#3e54a0] hover:underline">Xóa bộ lọc</button>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[#e2e4e7] bg-[#fffefa] px-4 py-2.5 text-[11px] text-[#6e7682] sm:px-5">
            <div className="flex items-center gap-2">
              <span>Tổng cộng: <strong className="font-semibold text-[#424b59]">{filteredGroups.length}</strong> phiếu</span>
            </div>
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-1.5">
                Chuyển đến trang:
                <select value={page} onChange={(event) => setPage(Number(event.target.value))} className="h-6 rounded border border-[#dcdee1] bg-white px-1.5 text-[11px] text-[#485161] outline-none">
                  {Array.from({ length: pageCount }, (_, index) => index + 1).map(value => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <label className="hidden items-center gap-1.5 sm:flex">
                Số hàng mỗi trang:
                <select value={pageSize} onChange={(event) => setPageSize(Number(event.target.value))} className="h-6 rounded border border-[#dcdee1] bg-white px-1.5 text-[11px] text-[#485161] outline-none">
                  <option value="20">20</option>
                  <option value="50">50</option>
                </select>
              </label>
              <span>{filteredGroups.length ? `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, filteredGroups.length)} / ${filteredGroups.length}` : "0 phiếu"}</span>
              <div className="flex items-center gap-1">
                <button type="button" disabled={page <= 1} aria-label="Trang trước" onClick={() => setPage(value => Math.max(1, value - 1))} className="rounded p-1 text-[#aeb3ba] disabled:cursor-not-allowed"><ChevronLeft className="h-3.5 w-3.5" /></button>
                <button type="button" disabled={page >= pageCount} aria-label="Trang sau" onClick={() => setPage(value => Math.min(pageCount, value + 1))} className="rounded p-1 text-[#aeb3ba] disabled:cursor-not-allowed"><ChevronRight className="h-3.5 w-3.5" /></button>
              </div>
            </div>
          </footer>
            </>
          ) : (
            <FundTransactionAuditTab />
          )}
        </section>
      </div>

      <FundTransactionFilterDrawer
        open={showFilters}
        value={draftFilters}
        locations={locationOptions}
        funds={fundOptions}
        onChange={setDraftFilters}
        onReset={() => setDraftFilters({ locationId: "", kind: "", fundId: "" })}
        onApply={() => {
          setFilters(draftFilters);
          setShowFilters(false);
        }}
        onClose={() => setShowFilters(false)}
      />

      {detail && <FundTransactionViewDialog transaction={detail} onClose={() => setDetail(null)} />}
      {editTarget && (
        editTarget.kind === "Chuyển quỹ" ? (
          <FundTransferDialog
            transaction={editTarget}
            isPending={updateTransferMutation.isPending}
            onClose={() => setEditTarget(null)}
            onSave={data => updateTransferMutation.mutate({ id: editTarget.id, data })}
          />
        ) : (
          <FundTransactionDialog
            transaction={editTarget}
            kind={editTarget.kind === "Xuất quỹ" ? "Xuất quỹ" : "Nhập quỹ"}
            isPending={updateMutation.isPending}
            onClose={() => setEditTarget(null)}
            onSave={data => updateMutation.mutate({ id: editTarget.id, data })}
          />
        )
      )}
      {createKind && (
        <FundTransactionDialog
          transaction={null}
          kind={createKind}
          isPending={createMutation.isPending}
          onClose={() => setCreateKind(null)}
          onSave={data => createMutation.mutate({ ...data, kind: createKind })}
        />
      )}
      {createTransferOpen && (
        <FundTransferDialog
          transaction={null}
          isPending={createTransferMutation.isPending}
          onClose={() => setCreateTransferOpen(false)}
          onSave={data => createTransferMutation.mutate(data)}
        />
      )}
      {deleteTarget && (
        <div
          className="fund-transactions-page fixed inset-0 z-[110] flex items-center justify-center bg-[#1e2838]/40 p-4 backdrop-blur-[2px]"
          onMouseDown={event => {
            if (event.target === event.currentTarget && !deleteMutation.isPending) setDeleteTarget(null);
          }}
        >
          <section role="alertdialog" aria-modal="true" aria-labelledby="fund-delete-title" className="w-full max-w-md rounded-xl border border-[#e0e3e6] bg-[#fffefa] shadow-[0_24px_80px_rgba(25,35,50,0.22)]">
            <div className="px-5 py-5">
              <h2 id="fund-delete-title" className="text-base font-bold text-[#2d394c]">Xóa phiếu quỹ?</h2>
              <p className="mt-2 text-sm leading-5 text-[#667080]">
                {deleteTarget.kind === "Chuyển quỹ"
                  ? `Phiếu “${deleteTarget.title}” đang chờ xác nhận sẽ bị xóa ở cả quỹ xuất và quỹ nhận.`
                  : `Phiếu “${deleteTarget.title}” sẽ bị xóa khỏi danh sách.`}
              </p>
              <p className="mt-3 text-xs text-[#78818d]">{deleteTarget.entryFundCode} · {deleteTarget.entryFund} · {money(deleteTarget.amount)}</p>
            </div>
            <div className="flex justify-end gap-2 border-t border-[#e7e8e9] bg-[#fbfbf9] px-5 py-3">
              <button type="button" disabled={deleteMutation.isPending} onClick={() => setDeleteTarget(null)} className="h-8 rounded border border-[#d9dce1] bg-white px-3.5 text-xs font-semibold text-[#556071] hover:bg-[#f5f5f5] disabled:opacity-60">Hủy</button>
              <button type="button" disabled={deleteMutation.isPending} onClick={() => deleteMutation.mutate(deleteTarget.id)} className="h-8 rounded bg-[#c43b47] px-3.5 text-xs font-semibold text-white hover:bg-[#a9323c] disabled:opacity-60">
                {deleteMutation.isPending ? "Đang xóa..." : "Xóa phiếu"}
              </button>
            </div>
          </section>
        </div>
      )}
      {confirmTarget && (
        <div
          className="fund-transactions-page fixed inset-0 z-[110] flex items-center justify-center bg-[#1e2838]/40 p-4 backdrop-blur-[2px]"
          onMouseDown={event => {
            if (event.target === event.currentTarget && !confirmMutation.isPending) setConfirmTarget(null);
          }}
        >
          <section role="alertdialog" aria-modal="true" aria-labelledby="fund-confirm-title" className="w-full max-w-md rounded-xl border border-[#e0e3e6] bg-[#fffefa] shadow-[0_24px_80px_rgba(25,35,50,0.22)]">
            <div className="px-5 py-5">
              <h2 id="fund-confirm-title" className="text-base font-bold text-[#2d394c]">Chuyển trạng thái phiếu quỹ?</h2>
              <p className="mt-2 text-sm leading-5 text-[#667080]">
                Phiếu “{confirmTarget.title}” sẽ chuyển từ {confirmTarget.status} sang {nextFundStatusLabel}.
              </p>
              <p className="mt-2 text-xs leading-5 text-[#78818d]">
                Hệ thống kiểm tra số dư quỹ sau khi chuyển; nếu số dư âm, thao tác sẽ bị từ chối.
              </p>
              <p className="mt-3 text-xs text-[#78818d]">
                 {confirmTarget.entryFundCode} · {confirmTarget.entryFund} · {money(confirmTarget.amount)}
              </p>
            </div>
            <div className="flex justify-end gap-2 border-t border-[#e7e8e9] bg-[#fbfbf9] px-5 py-3">
              <button type="button" disabled={confirmMutation.isPending} onClick={() => setConfirmTarget(null)} className="h-8 rounded border border-[#d9dce1] bg-white px-3.5 text-xs font-semibold text-[#556071] hover:bg-[#f5f5f5] disabled:opacity-60">
                Hủy
              </button>
              <button type="button" disabled={confirmMutation.isPending} onClick={() => confirmMutation.mutate({ transactionId: confirmTarget.id, status: nextFundStatus })} className="h-8 rounded bg-[#3e54a0] px-3.5 text-xs font-semibold text-white hover:bg-[#304487] disabled:opacity-60">
                {confirmMutation.isPending ? "Đang xử lý..." : "Chuyển trạng thái"}
              </button>
            </div>
          </section>
        </div>
      )}
      {bulkActionTarget && (
        <div
          className="fund-transactions-page fixed inset-0 z-[120] flex items-center justify-center bg-[#1e2838]/45 p-4 backdrop-blur-[2px]"
          onMouseDown={event => {
            if (event.target === event.currentTarget && !bulkActionMutation.isPending) setBulkActionTarget(null);
          }}
        >
          <section role="alertdialog" aria-modal="true" aria-labelledby="bulk-fund-action-title" className="w-full max-w-md rounded-xl border border-[#e0e3e6] bg-[#fffefa] shadow-[0_24px_80px_rgba(25,35,50,0.22)]">
            <div className="px-5 py-5">
              <h2 id="bulk-fund-action-title" className="text-base font-bold text-[#2d394c]">
                {bulkActionTarget === "delete" ? "Xóa các phiếu đã chọn?" : "Chuyển trạng thái các phiếu đã chọn?"}
              </h2>
              <p className="mt-2 text-sm leading-5 text-[#667080]">
                Có {selectedTransactionIds.length} phiếu được chọn. {
                  bulkActionTarget === "delete"
                    ? "Chỉ phiếu Chờ xác nhận được xóa; phiếu Đã xác nhận sẽ được bỏ qua."
                    : bulkActionTarget === "confirmed"
                      ? "Chỉ phiếu Chờ xác nhận được chuyển sang Đã xác nhận; phiếu đã ở trạng thái này sẽ được bỏ qua."
                      : "Chỉ phiếu Đã xác nhận được chuyển về Chờ xác nhận; phiếu đã ở trạng thái này sẽ được bỏ qua."
                }
              </p>
              {bulkActionTarget !== "delete" && (
                <p className="mt-2 text-xs leading-5 text-[#78818d]">
                  Phiếu khiến số dư quỹ sau thao tác âm sẽ được bỏ qua; các phiếu hợp lệ khác vẫn xử lý.
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-[#e7e8e9] bg-[#fbfbf9] px-5 py-3">
              <button
                type="button"
                disabled={bulkActionMutation.isPending}
                onClick={() => setBulkActionTarget(null)}
                className="h-8 rounded border border-[#d9dce1] bg-white px-3.5 text-xs font-semibold text-[#556071] hover:bg-[#f5f5f5] disabled:opacity-60"
              >
                Hủy
              </button>
              <button
                type="button"
                disabled={bulkActionMutation.isPending}
                onClick={() => bulkActionMutation.mutate({
                  action: bulkActionTarget,
                  transactionIds: selectedTransactionIds,
                })}
                className={`h-8 rounded px-3.5 text-xs font-semibold text-white disabled:opacity-60 ${
                  bulkActionTarget === "delete" ? "bg-[#c43b47] hover:bg-[#a9323c]" : "bg-[#3e54a0] hover:bg-[#304487]"
                }`}
              >
                {bulkActionMutation.isPending
                  ? "Đang xử lý..."
                  : bulkActionTarget === "delete"
                    ? "Xóa phiếu"
                    : "Chuyển trạng thái"}
              </button>
            </div>
          </section>
        </div>
      )}
      <FundTransactionImportDialog
        open={importDialogOpen}
        onOpenChange={setImportDialogOpen}
      />
    </DashboardLayout>
  );
}

function FundGroup({ name, summary, children }: { name: string; summary: string; children: ReactNode }) {
  return (
    <>
      <tr className="bg-[#f5f5f2]">
        <td colSpan={4} className="border-b border-[#e2e3e3] px-3 py-2 text-[10px] font-bold uppercase tracking-[0.045em] text-[#444e5d]">{name}</td>
        <td colSpan={7} className="whitespace-nowrap border-b border-[#e2e3e3] px-2 py-2 text-[13px] font-semibold tabular-nums text-[#374151]">{summary}</td>
      </tr>
      {children}
    </>
  );
}

function DetailItem({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[10px] font-semibold uppercase tracking-[0.06em] text-[#8a919b]">{label}</p>
      <p className="mt-1 text-sm font-medium text-[#354052]">{value}</p>
    </div>
  );
}

function ActionIcon({
  label,
  onClick,
  danger = false,
  disabled = false,
  children,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex h-7 w-7 items-center justify-center rounded transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
        danger
          ? "text-[#a95159] hover:bg-[#fff0f0] hover:text-[#a92f3b]"
          : "text-[#697484] hover:bg-[#eceef2] hover:text-[#35445f]"
      }`}
    >
      {children}
    </button>
  );
}

type FundOption = {
  id: string;
  locationId: string;
  name: string;
  code: string;
  isActive: boolean;
  balance: string | number;
};

type StaffOption = {
  id: string;
  userId: string;
  code?: string | null;
  fullName?: string | null;
};

type FundInvoiceOption = {
  value: string;
  invoiceId: string;
  invoiceScheduleId: string | null;
  invoiceCode: string;
  invoiceLabel: string;
  amount: string | number;
  title: string;
  description: string;
  label: string;
};

function FundTransactionDialog({
  transaction,
  kind,
  isPending,
  onClose,
  onSave,
}: {
  transaction: Transaction | null;
  kind: FundEntryKind;
  isPending: boolean;
  onClose: () => void;
  onSave: (data: FundTransactionFormData) => void;
}) {
  const { data: locations = [] } = useLocations();
  const { data: currentUser } = useAuth();
  const [locationId, setLocationId] = useState(transaction?.locationId ?? "");
  const [fundId, setFundId] = useState(transaction?.fundId ?? "");
  const [title, setTitle] = useState(transaction?.title ?? "");
  const [invoiceRef, setInvoiceRef] = useState(
    getFundInvoiceRef(transaction?.invoiceId ?? null, transaction?.invoiceScheduleId ?? null),
  );
  const [invoiceSearch, setInvoiceSearch] = useState("");
  const [selectedInvoiceOption, setSelectedInvoiceOption] = useState<FundInvoiceOption | null>(null);
  const [recipientName, setRecipientName] = useState(transaction?.recipientName || transaction?.creator || "");
  const recipientManuallyEdited = useRef(Boolean(transaction));
  const [description, setDescription] = useState(transaction?.description ?? "");
  const [createdAt, setCreatedAt] = useState(
    transaction ? toBangkokDateInput(transaction.date) : toBangkokDateInput(new Date().toISOString()),
  );
  const [status, setStatus] = useState<"pending" | "confirmed">(
    transaction?.status === "Đã xác nhận" ? "confirmed" : "pending",
  );

  const { data: funds = [], isLoading: fundsLoading } = useQuery<FundOption[]>({
    queryKey: ["/api/finance/funds"],
  });
  const { data: staff = [] } = useQuery<StaffOption[]>({
    queryKey: [locationId
      ? `/api/staff?locationId=${locationId}&minimal=true&includeCurrentUser=true`
      : "/api/staff?minimal=true&includeCurrentUser=true"],
    enabled: Boolean(locationId),
  });
  const invoiceOptionsPath = locationId
    ? `/api/finance/fund-transactions/eligible-invoices?locationId=${encodeURIComponent(locationId)}&kind=${encodeURIComponent(kind)}${transaction ? `&transactionId=${encodeURIComponent(transaction.id)}` : ""}&search=${encodeURIComponent(invoiceSearch)}`
    : "/api/finance/fund-transactions/eligible-invoices";
  const { data: invoiceOptions = [], isLoading: invoicesLoading } = useQuery<FundInvoiceOption[]>({
    queryKey: [invoiceOptionsPath],
    enabled: Boolean(locationId),
  });

  const availableFunds = useMemo(
    () => funds.filter(fund => fund.locationId === locationId && (fund.isActive || fund.id === transaction?.fundId)),
    [funds, locationId, transaction?.fundId],
  );
  const selectedInvoice = invoiceOptions.find(option => option.value === invoiceRef) ?? selectedInvoiceOption;
  const visibleInvoiceOptions = selectedInvoice && !invoiceOptions.some(option => option.value === selectedInvoice.value)
    ? [selectedInvoice, ...invoiceOptions]
    : invoiceOptions;

  useEffect(() => {
    const match = invoiceOptions.find(option => option.value === invoiceRef);
    if (match) setSelectedInvoiceOption(match);
  }, [invoiceOptions, invoiceRef]);

  useEffect(() => {
    if (availableFunds.length && !availableFunds.some(fund => fund.id === fundId)) {
      setFundId(availableFunds[0].id);
    }
  }, [availableFunds, fundId]);

  useEffect(() => {
    if (!transaction && !recipientManuallyEdited.current) {
      const creatorStaff = staff.find(person => person.userId === currentUser?.id);
      setRecipientName(creatorStaff?.fullName || currentUser?.username || "");
    }
  }, [currentUser?.id, currentUser?.username, recipientManuallyEdited, staff, transaction]);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const selectedInvoice = invoiceOptions.find(option => option.value === invoiceRef) ?? selectedInvoiceOption;
    if (!selectedInvoice) return;
    onSave({
      locationId,
      fundId,
      title: title.trim(),
      invoiceId: selectedInvoice.invoiceId,
      invoiceScheduleId: selectedInvoice.invoiceScheduleId,
      recipientName: recipientName.trim(),
      description: description.trim(),
      createdAt: new Date(`${createdAt}T12:00:00+07:00`).toISOString(),
      status,
    });
  };

  const inputClass = "h-9 w-full rounded-md border border-[#d9dce1] bg-white px-3 text-sm text-[#354052] outline-none focus:border-[#7687b6] focus:ring-2 focus:ring-[#7687b6]/15";
  const labelClass = "mb-1.5 block text-xs font-medium text-[#626c7a]";

  return (
    <div
      className="fund-transactions-page fixed inset-0 z-[120] flex items-center justify-center bg-[#1e2838]/40 p-3 backdrop-blur-[2px] sm:p-5"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !isPending) onClose();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-label={transaction ? `Cập nhật phiếu ${transaction.voucherCode}` : `Tạo phiếu ${kind.toLocaleLowerCase("vi")}`}
        onSubmit={handleSubmit}
        className="flex max-h-[94vh] w-full max-w-[640px] flex-col overflow-hidden rounded-xl border border-[#e0e3e6] bg-[#fffefa] shadow-[0_24px_80px_rgba(25,35,50,0.22)]"
      >
        <div className="flex items-center justify-between border-b border-[#e7e8e9] px-5 py-4">
          <h2 className="text-base font-bold text-[#2d394c]">
            {transaction
              ? `Cập nhật phiếu ${kind === "Nhập quỹ" ? "nhập" : "xuất"} quỹ`
              : `Tạo phiếu ${kind === "Nhập quỹ" ? "nhập" : "xuất"} quỹ`}
          </h2>
          <button type="button" aria-label="Đóng" disabled={isPending} onClick={onClose} className="rounded p-1.5 text-[#7d8590] hover:bg-[#f0f1f2] disabled:opacity-60">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 py-4">
          <div>
            <label className={labelClass} htmlFor={`fund-entry-location-${transaction?.id ?? "new"}`}>Cơ sở *</label>
            <select
              id={`fund-entry-location-${transaction?.id ?? "new"}`}
              required
              value={locationId}
              onChange={event => {
                setLocationId(event.target.value);
                setFundId("");
                setInvoiceRef("");
                setInvoiceSearch("");
                setSelectedInvoiceOption(null);
              }}
              className={inputClass}
            >
              <option value="">Chọn cơ sở</option>
              {locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor={`fund-entry-title-${transaction?.id ?? "new"}`}>Tiêu đề *</label>
            <input id={`fund-entry-title-${transaction?.id ?? "new"}`} required maxLength={1000} value={title} onChange={event => setTitle(event.target.value)} className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor={`fund-entry-amount-${transaction?.id ?? "new"}`}>Số tiền</label>
            <input
              id={`fund-entry-amount-${transaction?.id ?? "new"}`}
              value={invoiceRef ? money(selectedInvoice?.amount ?? transaction?.amount ?? "") : ""}
              placeholder="Tự động lấy từ hóa đơn liên quan"
              readOnly
              aria-readonly="true"
              className={`${inputClass} cursor-not-allowed bg-[#f6f6f4]`}
            />
          </div>
          <div>
            <label className={labelClass} htmlFor={`fund-entry-fund-${transaction?.id ?? "new"}`}>Quỹ *</label>
            <select id={`fund-entry-fund-${transaction?.id ?? "new"}`} required value={fundId} onChange={event => setFundId(event.target.value)} className={inputClass} disabled={!locationId || fundsLoading}>
              <option value="">{fundsLoading ? "Đang tải quỹ..." : "Chọn quỹ"}</option>
              {availableFunds.map(fund => <option key={fund.id} value={fund.id}>{fund.code} - {fund.name}</option>)}
            </select>
          </div>
          <div>
            <label className={labelClass} htmlFor={`fund-entry-invoice-search-${transaction?.id ?? "new"}`}>Hóa đơn liên quan *</label>
            <input
              id={`fund-entry-invoice-search-${transaction?.id ?? "new"}`}
              value={invoiceSearch}
              onChange={event => setInvoiceSearch(event.target.value)}
              placeholder="Tìm mã hóa đơn, tên hoặc đợt"
              className={inputClass}
              disabled={!locationId}
            />
            <select
              required
              aria-label={`Chọn hóa đơn ${kind === "Nhập quỹ" ? "thu" : "chi"} hoặc đợt thanh toán`}
              value={invoiceRef}
              onChange={event => {
                const value = event.target.value;
                const selected = invoiceOptions.find(option => option.value === value) ?? null;
                setInvoiceRef(value);
                setSelectedInvoiceOption(selected);
                if (selected) {
                  setTitle(selected.title);
                  setDescription(selected.description);
                }
              }}
              className={`${inputClass} mt-1.5`}
              disabled={!locationId || invoicesLoading}
            >
              <option value="">{invoicesLoading ? "Đang tải hóa đơn..." : "Chọn hóa đơn hoặc đợt"}</option>
              {visibleInvoiceOptions.map(option => (
                <option key={option.value} value={option.value}>
                  {`${option.invoiceCode} · ${option.invoiceLabel} · ${money(option.amount)}`}
                </option>
              ))}
            </select>
            {!invoicesLoading && invoiceOptions.length === 0 && (
              <p className="mt-1 text-[11px] text-[#8a6570]">Không có hóa đơn/đợt phù hợp với tìm kiếm này.</p>
            )}
          </div>
          <div>
            <label className={labelClass} htmlFor={`fund-entry-recipient-${transaction?.id ?? "new"}`}>Tên người nhận nộp</label>
            <input
              id={`fund-entry-recipient-${transaction?.id ?? "new"}`}
              list={`fund-entry-staff-${transaction?.id ?? "new"}`}
              maxLength={255}
              value={recipientName}
              onChange={event => {
                recipientManuallyEdited.current = true;
                setRecipientName(event.target.value);
              }}
              placeholder="Chọn hoặc nhập tên"
              className={inputClass}
            />
            <datalist id={`fund-entry-staff-${transaction?.id ?? "new"}`}>
              {staff.map(person => {
                const optionLabel = [person.code, person.fullName].filter(Boolean).join(" - ");
                return optionLabel ? <option key={person.id} value={optionLabel} /> : null;
              })}
            </datalist>
          </div>
          <div>
            <label className={labelClass} htmlFor={`fund-entry-description-${transaction?.id ?? "new"}`}>Mô tả</label>
            <textarea id={`fund-entry-description-${transaction?.id ?? "new"}`} rows={3} maxLength={5000} value={description} onChange={event => setDescription(event.target.value)} className={`${inputClass} h-auto min-h-[76px] resize-y py-2`} />
          </div>
          <div>
            <label className={labelClass} htmlFor={`fund-entry-date-${transaction?.id ?? "new"}`}>Ngày tạo *</label>
            <input id={`fund-entry-date-${transaction?.id ?? "new"}`} required type="date" value={createdAt} onChange={event => setCreatedAt(event.target.value)} className={inputClass} />
          </div>
          <div>
            <label className={labelClass} htmlFor={`fund-entry-status-${transaction?.id ?? "new"}`}>Trạng thái</label>
            <select id={`fund-entry-status-${transaction?.id ?? "new"}`} value={status} onChange={event => setStatus(event.target.value as "pending" | "confirmed")} className={inputClass}>
              <option value="pending">Chờ xác nhận</option>
              <option value="confirmed">Đã xác nhận</option>
            </select>
          </div>
        </div>

        <div className="flex justify-end gap-2 border-t border-[#e7e8e9] bg-[#fbfbf9] px-5 py-3">
          <button type="button" disabled={isPending} onClick={onClose} className="h-9 rounded-md border border-[#d9dce1] bg-white px-4 text-sm font-semibold text-[#556071] hover:bg-[#f5f5f5] disabled:opacity-60">Hủy</button>
          <button type="submit" disabled={isPending || !fundId || !invoiceRef || !selectedInvoice} className="h-9 rounded-md bg-[#4055a2] px-4 text-sm font-semibold text-white hover:bg-[#304487] disabled:opacity-60">
            {isPending ? "Đang lưu..." : "Lưu"}
          </button>
        </div>
      </form>
    </div>
  );
}

function FundTransferDialog({
  transaction,
  isPending,
  onClose,
  onSave,
}: {
  transaction: Transaction | null;
  isPending: boolean;
  onClose: () => void;
  onSave: (data: FundTransferFormData) => void;
}) {
  const { data: locations = [] } = useLocations();
  const { data: funds = [], isLoading: fundsLoading } = useQuery<FundOption[]>({
    queryKey: ["/api/finance/funds"],
  });
  const [locationId, setLocationId] = useState(transaction?.locationId ?? "");
  const [title, setTitle] = useState(transaction?.title ?? "");
  const [fundId, setFundId] = useState(transaction?.fundId ?? "");
  const [destinationFundId, setDestinationFundId] = useState(transaction?.destinationFundId ?? "");
  const [amount, setAmount] = useState(String(transaction?.amount ?? ""));

  const availableFunds = funds.filter(fund => fund.locationId === locationId && fund.isActive);
  const sourceFund = availableFunds.find(fund => fund.id === fundId);
  const sourceBalance = Math.max(0, Number(sourceFund?.balance ?? 0));
  const amountNumber = Number(amount);
  const amountCents = Math.round(amountNumber * 100);
  const sourceBalanceCents = Math.round(sourceBalance * 100);
  const exceedsBalance = Boolean(amount) && amountCents > sourceBalanceCents;
  const validAmount = /^\d+(?:\.\d{1,2})?$/.test(amount.trim()) && Number.isFinite(amountNumber) && amountCents > 0;
  const canSave = Boolean(
    locationId &&
    title.trim() &&
    fundId &&
    destinationFundId &&
    fundId !== destinationFundId &&
    validAmount &&
    !exceedsBalance
  );
  const destinationOptions = availableFunds.filter(fund => fund.id !== fundId);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave) return;
    onSave({
      locationId,
      fundId,
      destinationFundId,
      title: title.trim(),
      amount: amount.trim(),
    });
  };

  const inputClass = "h-9 w-full rounded-md border border-[#d9dce1] bg-white px-3 text-sm text-[#354052] outline-none focus:border-[#7687b6] focus:ring-2 focus:ring-[#7687b6]/15";
  const labelClass = "mb-1.5 block text-xs font-medium text-[#626c7a]";

  return (
    <div
      className="fund-transactions-page fixed inset-0 z-[120] flex items-center justify-center bg-[#1e2838]/40 p-3 backdrop-blur-[2px] sm:p-5"
      onMouseDown={event => {
        if (event.target === event.currentTarget && !isPending) onClose();
      }}
    >
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby="fund-transfer-title"
        onSubmit={handleSubmit}
        className="flex max-h-[94vh] w-full max-w-[760px] flex-col overflow-hidden rounded-xl border border-[#e0e3e6] bg-[#fffefa] shadow-[0_24px_80px_rgba(25,35,50,0.22)]"
      >
        <div className="flex items-center justify-between border-b border-[#e7e8e9] px-5 py-4">
          <div>
            <h2 id="fund-transfer-title" className="text-base font-bold text-[#2d394c]">
              {transaction ? `Sửa phiếu chuyển quỹ ${transaction.voucherCode}` : "Tạo phiếu chuyển quỹ"}
            </h2>
            <p className="mt-1 text-xs text-[#78818d]">
              Tiền nhận luôn bằng tiền chuyển; hai quỹ cùng cập nhật từ một phiếu.
            </p>
          </div>
          <button type="button" aria-label="Đóng" disabled={isPending} onClick={onClose} className="rounded p-1.5 text-[#7d8590] hover:bg-[#f0f1f2] disabled:opacity-60">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className={labelClass} htmlFor="fund-transfer-location">Cơ sở *</label>
              <select
                id="fund-transfer-location"
                required
                value={locationId}
                onChange={event => {
                  setLocationId(event.target.value);
                  setFundId("");
                  setDestinationFundId("");
                  setAmount("");
                }}
                className={inputClass}
              >
                <option value="">Chọn cơ sở</option>
                {locations.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
              </select>
            </div>
            <div>
              <label className={labelClass} htmlFor="fund-transfer-title-input">Tên phiếu *</label>
              <input
                id="fund-transfer-title-input"
                required
                maxLength={1000}
                value={title}
                onChange={event => setTitle(event.target.value)}
                placeholder="Nhập tên phiếu chuyển"
                className={inputClass}
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <section className="space-y-3 rounded-lg border border-[#dfe2e7] bg-[#f8f9fb] p-4">
              <h3 className="flex items-center gap-2 text-sm font-bold text-[#354052]">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#fce9e9] text-[#bc514b]">
                  <ArrowDownToLine className="h-3.5 w-3.5" />
                </span>
                Quỹ gốc
              </h3>
              <div>
                <label className={labelClass} htmlFor="fund-transfer-source">Chọn quỹ *</label>
                <select
                  id="fund-transfer-source"
                  required
                  value={fundId}
                  disabled={!locationId || fundsLoading}
                  onChange={event => {
                    const nextFundId = event.target.value;
                    setFundId(nextFundId);
                    if (nextFundId === destinationFundId) setDestinationFundId("");
                  }}
                  className={inputClass}
                >
                  <option value="">{fundsLoading ? "Đang tải quỹ..." : "Chọn quỹ gốc"}</option>
                  {availableFunds.map(fund => <option key={fund.id} value={fund.id}>{fund.code} - {fund.name}</option>)}
                </select>
                <p className="mt-1.5 text-[11px] text-[#647084]">
                  Có thể chuyển tối đa: <strong className="tabular-nums text-[#3c4e8a]">{money(sourceFund?.balance ?? 0)}</strong>
                </p>
              </div>
              <div>
                <label className={labelClass} htmlFor="fund-transfer-amount">Số tiền chuyển *</label>
                <input
                  id="fund-transfer-amount"
                  required
                  type="number"
                  min="0.01"
                  max={sourceBalance}
                  step="0.01"
                  value={amount}
                  onChange={event => setAmount(event.target.value)}
                  placeholder="Nhập số tiền"
                  className={inputClass}
                />
                {exceedsBalance && (
                  <p className="mt-1 text-[11px] font-medium text-[#b7434b]">
                    Số tiền vượt quá số dư có thể chuyển.
                  </p>
                )}
              </div>
            </section>

            <section className="space-y-3 rounded-lg border border-[#dfe2e7] bg-[#f8f9fb] p-4">
              <h3 className="flex items-center gap-2 text-sm font-bold text-[#354052]">
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-[#e5f3e8] text-[#4b8056]">
                  <ArrowDownToLine className="h-3.5 w-3.5 rotate-180" />
                </span>
                Quỹ nhận
              </h3>
              <div>
                <label className={labelClass} htmlFor="fund-transfer-destination">Chọn quỹ *</label>
                <select
                  id="fund-transfer-destination"
                  required
                  value={destinationFundId}
                  disabled={!locationId || !fundId || fundsLoading}
                  onChange={event => setDestinationFundId(event.target.value)}
                  className={inputClass}
                >
                  <option value="">{fundsLoading ? "Đang tải quỹ..." : "Chọn quỹ nhận"}</option>
                  {destinationOptions.map(fund => <option key={fund.id} value={fund.id}>{fund.code} - {fund.name}</option>)}
                </select>
              </div>
              <div>
                <label className={labelClass} htmlFor="fund-transfer-received">Số tiền nhận</label>
                <input
                  id="fund-transfer-received"
                  readOnly
                  aria-readonly="true"
                  value={validAmount ? money(amount) : ""}
                  placeholder="Tự động bằng số tiền chuyển"
                  className={`${inputClass} cursor-not-allowed bg-[#f1f2f4]`}
                />
              </div>
            </section>
          </div>
          <p className="rounded-md bg-[#f1f3f8] px-3 py-2 text-[11px] leading-relaxed text-[#58657a]">
            Phiếu chỉ sửa được khi đang <strong>Chờ xác nhận</strong>. Số dư chỉ thay đổi khi xác nhận; hệ thống sẽ kiểm tra lại số dư quỹ gốc tại thời điểm đó.
          </p>
        </div>

        <div className="flex justify-end gap-2 border-t border-[#e7e8e9] bg-[#fbfbf9] px-5 py-3">
          <button type="button" disabled={isPending} onClick={onClose} className="h-9 rounded-md border border-[#d9dce1] bg-white px-4 text-sm font-semibold text-[#556071] hover:bg-[#f5f5f5] disabled:opacity-60">Hủy</button>
          <button type="submit" disabled={isPending || !canSave} className="h-9 rounded-md bg-[#4055a2] px-4 text-sm font-semibold text-white hover:bg-[#304487] disabled:opacity-60">
            {isPending ? "Đang lưu..." : transaction ? "Cập nhật" : "Lưu"}
          </button>
        </div>
      </form>
    </div>
  );
}

function getFundInvoiceRef(invoiceId: string | null, scheduleId: string | null): string {
  if (scheduleId) return `schedule:${scheduleId}`;
  return invoiceId ? `invoice:${invoiceId}` : "";
}

function toBangkokDateInput(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
