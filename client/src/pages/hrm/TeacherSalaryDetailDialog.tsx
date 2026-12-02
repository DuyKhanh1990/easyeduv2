import { useState, useMemo, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { format, eachDayOfInterval, parseISO, isValid } from "date-fns";
import { X, DollarSign, RefreshCw, GraduationCap, CalendarDays, MapPin, Banknote, Users, CheckCircle2, Send, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";
import {
  useTeacherSalaryDetail,
  useTeacherSalaryRowPackages,
  useSaveTeacherSalaryRowPackages,
  useTeacherSalarySessionPackages,
  useSaveTeacherSalarySessionPackage,
  useDeleteTeacherSalarySessionPackage,
  calculateTotalSalary,
} from "@/hooks/use-teacher-salary";
import { useTeacherSalaryPackages } from "@/hooks/use-teacher-salary-packages";
import { useLocations } from "@/hooks/use-locations";
import { TeacherSalaryDetailFilters } from "./teacher-salary-detail/TeacherSalaryDetailFilters";
import { TeacherSalaryDetailTable } from "./teacher-salary-detail/TeacherSalaryDetailTable";
import { SalaryPaymentDialog, type SalaryPaymentInfo } from "./teacher-salary-detail/SalaryPaymentDialog";
import { BulkSalaryPaymentDialog } from "./teacher-salary-detail/BulkSalaryPaymentDialog";
import {
  getSelectedTeacherSalaryPayslipRows,
  printTeacherSalaryPayslip,
} from "./teacher-salary-detail/teacher-salary-payslip";

interface TeacherSalaryDetailDialogProps {
  open: boolean;
  onClose: () => void;
  salaryTableId?: string | null;
  salaryTableName?: string;
  startDate?: string;
  endDate?: string;
  locationId?: string;
  locationName?: string;
}

export function TeacherSalaryDetailDialog({
  open,
  onClose,
  salaryTableId,
  salaryTableName,
  startDate,
  endDate,
  locationId,
  locationName,
}: TeacherSalaryDetailDialogProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [selectedRows, setSelectedRows] = useState<string[]>([]);
  const [filterLocation, setFilterLocation] = useState<string[]>([]);
  const [filterTeacher, setFilterTeacher] = useState<string[]>([]);
  const [filterPackage, setFilterPackage] = useState<string[]>([]);
  const [rowPackages, setRowPackages] = useState<Record<string, string>>({});
  const [sessionPackages, setSessionPackages] = useState<Record<string, string>>({});
  const [paymentDialogOpen, setPaymentDialogOpen] = useState(false);
  const [paymentInfo, setPaymentInfo] = useState<SalaryPaymentInfo | null>(null);
  const [rowPaidAmounts, setRowPaidAmounts] = useState<Record<string, number>>({});
  const [rowInvoiceIds, setRowInvoiceIds] = useState<Record<string, string>>({});
  const [bulkDialogOpen, setBulkDialogOpen] = useState(false);
  const [bulkPayItems, setBulkPayItems] = useState<SalaryPaymentInfo[]>([]);

  const { data: detailRows = [], isLoading } = useTeacherSalaryDetail(
    open ? (salaryTableId ?? null) : null
  );

  const { data: savedPackages = [] } = useTeacherSalaryRowPackages(
    open ? (salaryTableId ?? null) : null
  );

  const { data: savedSessionPackages = [] } = useTeacherSalarySessionPackages(
    open ? (salaryTableId ?? null) : null
  );

  const saveSessionPackageMutation = useSaveTeacherSalarySessionPackage();
  const deleteSessionPackageMutation = useDeleteTeacherSalarySessionPackage();

  const { data: suggestedPackages = [] } = useQuery<{ teacherId: string; classId: string; packageId: string }[]>({
    queryKey: ["/api/teacher-salary-tables", salaryTableId, "suggested-packages"],
    queryFn: async () => {
      const res = await fetch(`/api/teacher-salary-tables/${salaryTableId}/suggested-packages`, { credentials: "include" });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
    enabled: open && !!salaryTableId,
  });

  const { data: allPackages = [] } = useTeacherSalaryPackages();
  const { data: locations = [] } = useLocations();

  const salaryInvoicesQueryKey = open && salaryTableId
    ? ["/api/finance/invoices", "Chi", salaryTableId]
    : null;

  const { data: salaryInvoices = [] } = useQuery<any[]>({
    queryKey: salaryInvoicesQueryKey ?? ["__disabled__"],
    queryFn: async () => {
      const res = await fetch(`/api/finance/invoices?type=Chi&salaryTableId=${salaryTableId}`, { credentials: "include" });
      if (!res.ok) throw new Error(await res.text());
      const json = await res.json();
      return Array.isArray(json) ? json : (json?.data ?? []);
    },
    enabled: open && !!salaryTableId,
  });

  const saveMutation = useSaveTeacherSalaryRowPackages();

  const { data: publishedRowsData = [] } = useQuery<{ teacherId: string; classId: string }[]>({
    queryKey: ["/api/teacher-salary-tables", salaryTableId, "published-rows"],
    queryFn: async () => {
      const res = await fetch(`/api/teacher-salary-tables/${salaryTableId}/published-rows`, { credentials: "include" });
      if (!res.ok) throw new Error(await res.text());
      return res.json();
    },
    enabled: open && !!salaryTableId,
  });

  const publishedRowsSet = useMemo(() => {
    const s = new Set<string>();
    for (const r of publishedRowsData) {
      s.add(`${r.teacherId}::${r.classId}`);
    }
    return s;
  }, [publishedRowsData]);

  const publishMutation = useMutation({
    mutationFn: async (rows: { teacherId: string; classId: string }[]) => {
      await apiRequest("POST", `/api/teacher-salary-tables/${salaryTableId}/publish`, { rows });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/teacher-salary-tables", salaryTableId, "published-rows"] });
      toast({ title: "Đã công bố", description: `${selectedRows.length} dòng đã được công bố cho giáo viên.` });
      setSelectedRows([]);
    },
    onError: (err: any) => {
      toast({ title: "Lỗi", description: err.message, variant: "destructive" });
    },
  });

  const handlePublish = () => {
    const rows = selectedRows.map((key) => {
      const [teacherId, classId] = key.split("::");
      return { teacherId, classId };
    });
    publishMutation.mutate(rows);
  };

  useEffect(() => {
    setSelectedRows([]);
    setFilterLocation([]);
    setFilterTeacher([]);
    setFilterPackage([]);
    setRowPaidAmounts({});
    setRowInvoiceIds({});
  }, [salaryTableId]);

  useEffect(() => {
    const map: Record<string, string> = {};
    for (const sp of suggestedPackages) {
      const key = `${sp.teacherId}::${sp.classId}`;
      map[key] = sp.packageId;
    }
    for (const sp of savedPackages) {
      const key = `${sp.teacherId}::${sp.classId}`;
      map[key] = sp.packageId;
    }
    if (Object.keys(map).length > 0) {
      setRowPackages(map);
    }
  }, [savedPackages, suggestedPackages]);

  useEffect(() => {
    const map: Record<string, string> = {};
    for (const sp of savedSessionPackages) {
      map[`${sp.teacherId}::${sp.sessionId}`] = sp.packageId;
    }
    setSessionPackages(map);
  }, [savedSessionPackages]);

  const tableRows = useMemo(() => {
    return detailRows.map((r) => ({
      ...r,
      rowKey: `${r.teacherId}::${r.classId}`,
    }));
  }, [detailRows]);

  useEffect(() => {
    if (!open || tableRows.length === 0) return;

    const chiLuongInvoices = salaryInvoices.filter(
      (inv: any) => inv.category === "Chi lương"
    );

    const paidMap: Record<string, number> = {};
    const invoiceIdMap: Record<string, string> = {};

    for (const inv of chiLuongInvoices) {
      const paidAmt = parseFloat(inv.paidAmount ?? "0");

      if (inv.classId) {
        const matchingRow = tableRows.find(
          (r) => r.classId === inv.classId && inv.subjectName?.includes(r.teacherCode)
        );
        if (!matchingRow) continue;
        paidMap[matchingRow.rowKey] = (paidMap[matchingRow.rowKey] ?? 0) + paidAmt;
        if (inv.status === "partial") {
          invoiceIdMap[matchingRow.rowKey] = inv.id;
        }
      } else {
        const descText = (inv.description ?? "") + " " + (inv.note ?? "");
        for (const row of tableRows) {
          if (!inv.subjectName?.includes(row.teacherCode)) continue;
          const escapedName = row.className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const regex = new RegExp(`${escapedName}:\\s*([\\d.]+)đ`);
          const match = descText.match(regex);
          if (match) {
            const rowAmount = parseInt(match[1].replace(/\./g, ""), 10);
            if (!isNaN(rowAmount) && rowAmount > 0) {
              paidMap[row.rowKey] = (paidMap[row.rowKey] ?? 0) + rowAmount;
            }
          }
        }
      }
    }

    setRowPaidAmounts(paidMap);
    setRowInvoiceIds(invoiceIdMap);
  }, [open, salaryInvoices, tableRows]);

  const dateRange = useMemo(() => {
    try {
      const start = startDate ? parseISO(startDate) : null;
      const end = endDate ? parseISO(endDate) : null;
      if (!start || !end || !isValid(start) || !isValid(end)) return [];
      return eachDayOfInterval({ start, end });
    } catch {
      return [];
    }
  }, [startDate, endDate]);

  const filteredRows = useMemo(() => {
    return tableRows.filter((row) => {
      if (filterLocation.length > 0 && !filterLocation.includes(row.locationId)) return false;
      if (filterTeacher.length > 0 && !filterTeacher.includes(row.teacherId)) return false;
      if (filterPackage.length > 0) {
        const pkg = rowPackages[row.rowKey] ?? "";
        if (!filterPackage.includes(pkg)) return false;
      }
      return true;
    });
  }, [tableRows, filterLocation, filterTeacher, filterPackage, rowPackages]);
  const selectedPayslipRows = useMemo(
    () => getSelectedTeacherSalaryPayslipRows(tableRows, selectedRows, filterTeacher),
    [tableRows, selectedRows, filterTeacher],
  );

  const toggleRow = (key: string) => {
    setSelectedRows((prev) =>
      prev.includes(key) ? prev.filter((r) => r !== key) : [...prev, key]
    );
  };

  const toggleAll = () => {
    if (selectedRows.length === filteredRows.length && filteredRows.length > 0) {
      setSelectedRows([]);
    } else {
      setSelectedRows(filteredRows.map((r) => r.rowKey));
    }
  };

  const setPackage = (key: string, value: string) => {
    setRowPackages((prev) => {
      if (!value || value === "none") {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      return { ...prev, [key]: value };
    });
  };

  const handleSetSessionPackage = async (
    teacherId: string,
    sessionId: string,
    packageId: string | null
  ) => {
    if (!salaryTableId) return;
    const key = `${teacherId}::${sessionId}`;
    if (!packageId || packageId === "none") {
      setSessionPackages((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
      try {
        await deleteSessionPackageMutation.mutateAsync({ salaryTableId, sessionId, teacherId });
      } catch {}
    } else {
      setSessionPackages((prev) => ({ ...prev, [key]: packageId }));
      try {
        await saveSessionPackageMutation.mutateAsync({ salaryTableId, sessionId, teacherId, packageId });
      } catch {}
    }
  };

  const handlePayRow = (row: any, totalSalary: number) => {
    setPaymentInfo({
      rowKey: row.rowKey,
      teacherCode: row.teacherCode,
      teacherName: row.teacherName,
      locationId: row.locationId,
      locationName: row.locationName,
      role: row.role,
      className: row.className,
      classId: row.classId,
      totalSalary,
      alreadyPaid: rowPaidAmounts[row.rowKey] ?? 0,
      existingInvoiceId: rowInvoiceIds[row.rowKey],
    });
    setPaymentDialogOpen(true);
  };

  const handleRowPaid = (rowKey: string, paidAmount: number, invoiceId: string) => {
    setRowPaidAmounts((prev) => ({
      ...prev,
      [rowKey]: (prev[rowKey] ?? 0) + paidAmount,
    }));
    if (invoiceId) {
      setRowInvoiceIds((prev) => ({ ...prev, [rowKey]: invoiceId }));
    }
  };

  const handleBulkPay = () => {
    const items: SalaryPaymentInfo[] = [];
    for (const key of selectedRows) {
      const row = tableRows.find((r) => r.rowKey === key);
      const pkgId = rowPackages[key];
      const pkg = pkgId ? packageMap.get(pkgId) : null;
      if (!row || !pkg) continue;
      const total = calculateTotalSalary(row, pkg as any);
      const alreadyPaid = rowPaidAmounts[key] ?? 0;
      if (total - alreadyPaid <= 0) continue;
      items.push({
        rowKey: key,
        teacherCode: row.teacherCode,
        teacherName: row.teacherName,
        locationId: row.locationId,
        locationName: row.locationName,
        role: row.role,
        className: row.className,
        classId: row.classId,
        totalSalary: total,
        alreadyPaid,
        existingInvoiceId: rowInvoiceIds[key],
      });
    }
    if (items.length === 0) {
      toast({
        title: "Không có lương để chi",
        description: "Các hàng đã chọn chưa gắn gói lương hoặc đã chi đầy đủ",
        variant: "destructive",
      });
      return;
    }
    setBulkPayItems(items);
    setBulkDialogOpen(true);
  };

  const handleAllPaid = (results: { rowKey: string; paidAmount: number; invoiceId: string }[]) => {
    for (const r of results) {
      handleRowPaid(r.rowKey, r.paidAmount, r.invoiceId);
    }
    setSelectedRows([]);
  };

  const handleSave = async () => {
    if (!salaryTableId) return;
    const assignments = Object.entries(rowPackages)
      .filter(([, pkgId]) => !!pkgId)
      .map(([key, pkgId]) => {
        const [teacherId, classId] = key.split("::");
        return { teacherId, classId, packageId: pkgId };
      });

    try {
      await saveMutation.mutateAsync({ id: salaryTableId, assignments });
      toast({ title: "Thành công", description: "Đã lưu bảng lương" });
    } catch (error: any) {
      toast({ title: "Lỗi", description: error.message, variant: "destructive" });
    }
  };

  const handleExportPayslip = () => {
    if (selectedPayslipRows.length === 0) return;
    const mainLocation = locations.find((item) => item.isMain);
    const opened = printTeacherSalaryPayslip({
      rows: selectedPayslipRows,
      rowPackages,
      sessionPackages,
      packageMap,
      salaryTableName,
      startDate,
      endDate,
      centerName: mainLocation?.name,
      logoUrl: mainLocation?.logoUrl,
    });
    if (!opened) {
      toast({
        title: "Không thể mở phiếu lương",
        description: "Trình duyệt đã chặn cửa sổ xuất phiếu. Hãy cho phép cửa sổ bật lên rồi thử lại.",
        variant: "destructive",
      });
    }
  };

  const [isRefreshing, setIsRefreshing] = useState(false);
  const handleRefresh = async () => {
    if (!salaryTableId || isRefreshing) return;
    setIsRefreshing(true);
    try {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["/api/teacher-salary-tables", salaryTableId, "detail"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/teacher-salary-tables", salaryTableId, "packages"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/teacher-salary-tables", salaryTableId, "session-packages"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/teacher-salary-tables", salaryTableId, "suggested-packages"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/teacher-salary-tables", salaryTableId, "published-rows"] }),
        queryClient.invalidateQueries({ queryKey: ["/api/teacher-salary-packages"] }),
        queryClient.invalidateQueries({ queryKey: salaryInvoicesQueryKey ?? ["__disabled__"] }),
      ]);
      toast({ title: "Đã cập nhật", description: "Dữ liệu bảng lương đã được làm mới" });
    } finally {
      setIsRefreshing(false);
    }
  };

  const packageMap = useMemo(() => {
    const map = new Map<string, typeof allPackages[0]>();
    for (const pkg of allPackages) {
      map.set(pkg.id, pkg);
    }
    return map;
  }, [allPackages]);

  const totalSalaryForSelected = useMemo(() => {
    return selectedRows.reduce((sum, key) => {
      const row = tableRows.find((r) => r.rowKey === key);
      const pkgId = rowPackages[key];
      const pkg = pkgId ? packageMap.get(pkgId) : null;
      if (!row || !pkg) return sum;
      return sum + calculateTotalSalary(row, pkg as any);
    }, 0);
  }, [selectedRows, tableRows, rowPackages, packageMap]);

  const totalSalaryAll = useMemo(() => {
    return tableRows.reduce((sum, row) => {
      const pkgId = rowPackages[row.rowKey];
      const pkg = pkgId ? packageMap.get(pkgId) : null;
      if (!pkg) return sum;
      return sum + calculateTotalSalary(row, pkg as any);
    }, 0);
  }, [tableRows, rowPackages, packageMap]);

  const totalPaidAll = useMemo(() => {
    return Object.values(rowPaidAmounts).reduce((s, v) => s + v, 0);
  }, [rowPaidAmounts]);

  const paidRowCount = useMemo(() => {
    return tableRows.filter((r) => {
      const pkgId = rowPackages[r.rowKey];
      const pkg = pkgId ? packageMap.get(pkgId) : null;
      if (!pkg) return false;
      const total = calculateTotalSalary(r, pkg as any);
      return total > 0 && (rowPaidAmounts[r.rowKey] ?? 0) >= total;
    }).length;
  }, [tableRows, rowPackages, packageMap, rowPaidAmounts]);

  if (!open) return null;

  const displayStart = startDate && isValid(parseISO(startDate))
    ? format(parseISO(startDate), "dd/MM/yyyy")
    : "";
  const displayEnd = endDate && isValid(parseISO(endDate))
    ? format(parseISO(endDate), "dd/MM/yyyy")
    : "";

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-slate-50 dark:bg-gray-950"
      data-testid="dialog-salary-detail"
    >
      {/* ── HEADER ── */}
      <div className="shrink-0 border-b border-slate-200 bg-slate-100 shadow-sm dark:border-gray-800 dark:bg-gray-900">
        {/* Top bar */}
        <div className="flex items-center justify-between px-6 pt-4 pb-3">
          <div className="flex items-center gap-3">
            <div className="flex items-center justify-center w-9 h-9 rounded-xl bg-white shadow-sm dark:bg-gray-800">
              <GraduationCap className="h-5 w-5 text-indigo-600 dark:text-indigo-300" />
            </div>
            <div>
              <h1 className="text-base font-bold text-slate-900 leading-tight tracking-wide dark:text-gray-100">
                {salaryTableName || "Bảng lương giáo viên"}
              </h1>
              <div className="flex items-center gap-3 mt-0.5">
                {locationName && (
                  <span
                    className="flex max-w-[360px] items-center gap-1 truncate text-xs text-slate-600 dark:text-gray-300"
                    title={locationName}
                  >
                    <MapPin className="h-3 w-3" />
                    {locationName}
                  </span>
                )}
                {displayStart && displayEnd && (
                  <span className="flex items-center gap-1 text-xs text-slate-600 dark:text-gray-300">
                    <CalendarDays className="h-3 w-3" />
                    {displayStart} – {displayEnd}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={handleRefresh}
              disabled={isRefreshing}
              data-testid="button-refresh-detail"
              className="h-8 gap-1.5 border-slate-300 bg-white text-xs text-slate-700 hover:bg-slate-50 dark:border-gray-700 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
              {isRefreshing ? "Đang cập nhật..." : "Cập nhật"}
            </Button>
            <Button
              size="sm"
              className="h-8 gap-1.5 bg-indigo-600 text-xs text-white shadow-sm hover:bg-indigo-700"
              disabled={selectedRows.length === 0 || publishMutation.isPending}
              onClick={handlePublish}
              data-testid="button-publish-rows"
            >
              <Send className="h-3.5 w-3.5" />
              Công bố{selectedRows.length > 0 ? ` (${selectedRows.length})` : ""}
            </Button>
            {selectedRows.length > 0 && (
              <Button
                size="sm"
                className="h-8 gap-1.5 text-xs bg-emerald-500 hover:bg-emerald-400 text-white border-0 shadow-md"
                data-testid="button-pay-selected"
                onClick={handleBulkPay}
              >
                <DollarSign className="h-3.5 w-3.5" />
                Chi lương ({selectedRows.length})
              </Button>
            )}
            <button
              onClick={onClose}
              data-testid="button-close-detail"
              className="h-8 w-8 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 flex items-center justify-center transition-colors dark:border-gray-700 dark:bg-gray-800 dark:hover:bg-gray-700"
            >
              <X className="h-4 w-4 text-slate-600 dark:text-gray-300" />
            </button>
          </div>
        </div>

        {/* Stats bar */}
        <div className="flex items-center gap-1 px-6 pb-3">
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 dark:border-gray-700 dark:bg-gray-800">
            <Users className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-300" />
            <span className="text-xs font-medium text-slate-700 dark:text-gray-200">{tableRows.length} giáo viên</span>
          </div>
          <div className="flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 dark:border-gray-700 dark:bg-gray-800">
            <Banknote className="h-3.5 w-3.5 text-indigo-500 dark:text-indigo-300" />
            <span className="text-xs font-medium text-slate-700 dark:text-gray-200">
              {totalSalaryAll > 0 ? totalSalaryAll.toLocaleString("vi-VN") + "đ" : "—"}
            </span>
            <span className="text-[10px] text-slate-500 dark:text-gray-400">tổng lương</span>
          </div>
          {totalPaidAll > 0 && (
            <div className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 dark:border-emerald-900 dark:bg-emerald-950/40">
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-300" />
              <span className="text-xs font-medium text-emerald-800 dark:text-emerald-200">
                {totalPaidAll.toLocaleString("vi-VN")}đ
              </span>
              <span className="text-[10px] text-emerald-700 dark:text-emerald-300">đã chi · {paidRowCount} dòng</span>
            </div>
          )}
          {filteredRows.length !== tableRows.length && (
            <div className="ml-auto flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 dark:border-gray-700 dark:bg-gray-800">
              <span className="text-xs text-slate-600 dark:text-gray-300">Đang lọc: {filteredRows.length}/{tableRows.length} dòng</span>
            </div>
          )}
        </div>
      </div>

      {/* ── FILTERS ── */}
      <TeacherSalaryDetailFilters
        rows={detailRows}
        filterLocation={filterLocation}
        setFilterLocation={setFilterLocation}
        filterTeacher={filterTeacher}
        setFilterTeacher={setFilterTeacher}
        filterPackage={filterPackage}
        setFilterPackage={setFilterPackage}
        packages={allPackages}
      />

      {/* ── TABLE ── */}
      <TeacherSalaryDetailTable
        rows={filteredRows}
        dateRange={dateRange}
        selectedRows={selectedRows}
        rowPackages={rowPackages}
        sessionPackages={sessionPackages}
        packageMap={packageMap}
        rowPaidAmounts={rowPaidAmounts}
        publishedRows={publishedRowsSet}
        isLoading={isLoading}
        onToggleRow={toggleRow}
        onToggleAll={toggleAll}
        onSetPackage={setPackage}
        onSetSessionPackage={handleSetSessionPackage}
        onPayRow={handlePayRow}
      />

      {/* ── Single-row Salary Payment Dialog ── */}
      <SalaryPaymentDialog
        open={paymentDialogOpen}
        onClose={() => setPaymentDialogOpen(false)}
        info={paymentInfo}
        locationId={paymentInfo?.locationId ?? locationId}
        salaryTableId={salaryTableId ?? undefined}
        salaryTableName={salaryTableName}
        onPaid={handleRowPaid}
      />

      {/* ── Bulk Salary Payment Dialog ── */}
      <BulkSalaryPaymentDialog
        open={bulkDialogOpen}
        onClose={() => setBulkDialogOpen(false)}
        items={bulkPayItems}
        locationId={locationId}
        locationName={locationName}
        salaryTableId={salaryTableId ?? undefined}
        salaryTableName={salaryTableName}
        startDate={startDate}
        endDate={endDate}
        onAllPaid={handleAllPaid}
      />

      {/* ── FOOTER ── */}
      <div className="border-t border-slate-200 dark:border-gray-800 px-6 py-3 bg-white dark:bg-gray-950 shrink-0 flex items-center justify-between shadow-[0_-1px_8px_rgba(0,0,0,0.06)]">
        <div className="flex items-center gap-3">
          <span className="text-sm text-muted-foreground">
            {isLoading ? "Đang tải..." : `${filteredRows.length} dòng`}
          </span>
          {selectedRows.length > 0 && (
            <span className="inline-flex items-center gap-1.5 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-xs font-medium px-2.5 py-1 rounded-full border border-indigo-200 dark:border-indigo-800">
              <CheckCircle2 className="h-3 w-3" />
              Đang chọn {selectedRows.length} dòng
              {totalSalaryForSelected > 0 && (
                <span className="font-bold ml-1">· {totalSalaryForSelected.toLocaleString("vi-VN")}đ</span>
              )}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          {selectedPayslipRows.length > 0 && (
            <Button
              variant="outline"
              size="sm"
              onClick={handleExportPayslip}
              data-testid="button-export-teacher-payslip"
              className="h-8 gap-1.5 text-xs"
            >
              <Printer className="h-3.5 w-3.5" />
              Xuất phiếu lương
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            onClick={onClose}
            data-testid="button-cancel-detail"
            className="h-8 text-xs"
          >
            Đóng
          </Button>
          <Button
            size="sm"
            className="h-8 gap-1.5 text-xs bg-indigo-600 hover:bg-indigo-700 text-white shadow-sm"
            onClick={handleSave}
            disabled={saveMutation.isPending}
            data-testid="button-save-salary-table"
          >
            {saveMutation.isPending ? "Đang lưu..." : "Lưu bảng lương"}
          </Button>
        </div>
      </div>
    </div>
  );
}
