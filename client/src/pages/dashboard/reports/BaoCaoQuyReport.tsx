import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { vi } from "date-fns/locale";
import { ArrowLeft, Download, Eye, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { downloadXlsx } from "@/lib/excel-utils";

type Props = { onBack: () => void; dateFrom: string; dateTo: string };

type FundReportRow = {
  fundId: string;
  fundName: string;
  fundCode: string;
  isActive: boolean;
  groupId: string | null;
  groupName: string | null;
  groupSortOrder: number | null;
  locationId: string;
  locationName: string;
  openingBalance: number;
  income: number;
  expense: number;
  closingBalance: number;
};

type FundReportDisplayRow =
  | {
      type: "group";
      key: string;
      number: string;
      name: string;
      openingBalance: number;
      income: number;
      expense: number;
      closingBalance: number;
    }
  | {
      type: "fund";
      key: string;
      number: string;
      fund: FundReportRow;
    };

type FundTransactionRow = {
  id: string;
  voucherCode: string;
  kind: string;
  title: string;
  amount: number;
  createdAt: string;
  locationName: string;
  fund: string;
  movement: string;
  relatedFund: string | null;
};

const money = (value: number) => (Number(value) || 0).toLocaleString("vi-VN");
const UNGROUPED_GROUP_ID = "__ungrouped__";
const formatDate = (value: string) => {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : format(date, "dd/MM/yyyy HH:mm", { locale: vi });
};

export function BaoCaoQuyReport({ onBack, dateFrom, dateTo }: Props) {
  const [title, setTitle] = useState("Báo cáo quỹ");
  const [locationId, setLocationId] = useState("all");
  const [appliedLocationId, setAppliedLocationId] = useState("all");
  const [transactionsOpen, setTransactionsOpen] = useState(false);

  const params = useMemo(() => {
    const query = new URLSearchParams({
      dateFrom,
      dateTo,
    });
    if (appliedLocationId !== "all") query.set("locationId", appliedLocationId);
    return query.toString();
  }, [dateFrom, dateTo, appliedLocationId]);

  const { data: locations = [] } = useQuery<{ id: string; name: string }[]>({
    queryKey: ["/api/locations"],
    queryFn: async () => {
      const response = await fetch("/api/locations", { credentials: "include" });
      if (!response.ok) throw new Error("Không thể tải danh sách cơ sở.");
      return response.json();
    },
    staleTime: 120_000,
  });

  const {
    data: reportData,
    isLoading,
    isFetching,
    isError,
    error,
    refetch,
  } = useQuery<{ items: FundReportRow[] }>({
    queryKey: ["/api/finance/reports/funds", params],
    queryFn: async () => {
      const response = await fetch(`/api/finance/reports/funds?${params}`, { credentials: "include" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.message || "Không thể tải Báo cáo quỹ.");
      return payload;
    },
    staleTime: 30_000,
  });

  const {
    data: transactionData,
    isLoading: transactionsLoading,
    isError: transactionsError,
  } = useQuery<{ items: FundTransactionRow[] }>({
    queryKey: ["/api/finance/reports/funds/transactions", params],
    queryFn: async () => {
      const response = await fetch(`/api/finance/reports/funds/transactions?${params}`, { credentials: "include" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(payload?.message || "Không thể tải danh sách phiếu.");
      return payload;
    },
    enabled: transactionsOpen,
    staleTime: 30_000,
  });

  const rows = reportData?.items ?? [];
  const displayRows = useMemo<FundReportDisplayRow[]>(() => {
    const groups = new Map<string, { name: string; sortOrder: number; funds: FundReportRow[] }>();
    for (const row of rows) {
      const key = row.groupId ?? UNGROUPED_GROUP_ID;
      const existing = groups.get(key);
      if (existing) {
        existing.funds.push(row);
      } else {
        groups.set(key, {
          name: row.groupName ?? "Chưa phân nhóm",
          sortOrder: row.groupSortOrder ?? Number.MAX_SAFE_INTEGER,
          funds: [row],
        });
      }
    }

    return [...groups.entries()]
      .sort(([leftId, left], [rightId, right]) =>
        left.sortOrder - right.sortOrder
        || (leftId === UNGROUPED_GROUP_ID ? 1 : rightId === UNGROUPED_GROUP_ID ? -1 : 0)
        || left.name.localeCompare(right.name, "vi"),
      )
      .flatMap(([groupId, group], groupIndex) => {
        const prefix = String(groupIndex + 1);
        const groupTotals = group.funds.reduce((total, fund) => ({
          openingBalance: total.openingBalance + fund.openingBalance,
          income: total.income + fund.income,
          expense: total.expense + fund.expense,
          closingBalance: total.closingBalance + fund.closingBalance,
        }), { openingBalance: 0, income: 0, expense: 0, closingBalance: 0 });
        return [
          {
            type: "group" as const,
            key: `group-${groupId}`,
            number: prefix,
            name: group.name,
            ...groupTotals,
          },
          ...group.funds.map((fund, fundIndex) => ({
            type: "fund" as const,
            key: fund.fundId,
            number: `${prefix}.${fundIndex + 1}`,
            fund,
          })),
        ];
      });
  }, [rows]);

  const totals = useMemo(() => rows.reduce((result, row) => ({
    openingBalance: result.openingBalance + row.openingBalance,
    income: result.income + row.income,
    expense: result.expense + row.expense,
    closingBalance: result.closingBalance + row.closingBalance,
  }), { openingBalance: 0, income: 0, expense: 0, closingBalance: 0 }), [rows]);
  const transactionTotals = useMemo(() => (transactionData?.items ?? []).reduce((result, row) => ({
    income: result.income + (row.movement === "Nhập" ? row.amount : 0),
    expense: result.expense + (row.movement === "Xuất" ? row.amount : 0),
  }), { income: 0, expense: 0 }), [transactionData?.items]);

  const dateLabel = `${format(new Date(`${dateFrom}T00:00:00`), "dd/MM/yyyy")} – ${format(new Date(`${dateTo}T00:00:00`), "dd/MM/yyyy")}`;

  const applyFilters = () => {
    if (locationId === appliedLocationId) void refetch();
    setAppliedLocationId(locationId);
  };

  const exportReport = () => {
    if (!rows.length) return;
    const selectedLocation = locations.find(location => location.id === appliedLocationId)?.name;
    downloadXlsx({
      filename: `bao-cao-quy-${dateFrom}-${dateTo}`,
      sheetName: "Báo cáo quỹ",
      title: title.trim() || "Báo cáo quỹ",
      subtitle: `${selectedLocation || "Tất cả cơ sở"} · ${dateLabel}`,
      columns: [
        { header: "STT", width: 10 },
        { header: "Tên quỹ", width: 32 },
        { header: "Cơ sở", width: 26 },
        { header: "Mã số", width: 16 },
        { header: "Trạng thái", width: 16 },
        { header: "Tồn đầu kỳ", width: 20 },
        { header: "Số tiền nhập", width: 20 },
        { header: "Số tiền xuất", width: 20 },
        { header: "Tồn cuối kỳ", width: 20 },
      ],
      rows: [
        ["", "Tồn đầu kỳ", "", "", "", totals.openingBalance, "", "", ""],
        ...displayRows.map(row => row.type === "group"
          ? [row.number, row.name, "", "", "", row.openingBalance, row.income, row.expense, row.closingBalance]
          : [
              row.number,
              row.fund.fundName,
              row.fund.locationName,
              row.fund.fundCode,
              row.fund.isActive ? "Hoạt động" : "Ngừng hoạt động",
              row.fund.openingBalance,
              row.fund.income,
              row.fund.expense,
              row.fund.closingBalance,
            ]),
      ],
      summaryRows: [
        ["", "Tổng cộng", "", "", "", totals.openingBalance, totals.income, totals.expense, totals.closingBalance],
        ["", "Tồn cuối kỳ", "", "", "", "", "", "", totals.closingBalance],
      ],
    });
  };

  return (
    <div className="mt-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Button variant="ghost" size="icon" onClick={onBack} aria-label="Quay lại danh sách báo cáo">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <h2 className="text-lg font-semibold">Báo cáo quỹ</h2>
            <p className="text-xs text-muted-foreground">Số dư được tính từ các phiếu đã xác nhận theo ngày tạo.</p>
          </div>
        </div>
        {isFetching && <span className="text-xs text-muted-foreground">Đang cập nhật báo cáo…</span>}
      </div>

      <div className="grid gap-3 rounded-lg border bg-card p-4 md:grid-cols-[minmax(180px,1fr)_minmax(220px,1fr)_auto] md:items-end">
        <div className="space-y-1.5">
          <label htmlFor="fund-report-title" className="text-xs font-medium">Tiêu đề</label>
          <Input
            id="fund-report-title"
            value={title}
            onChange={event => setTitle(event.target.value)}
            placeholder="Báo cáo quỹ"
            className="h-9"
          />
        </div>
        <div className="space-y-1.5">
          <label className="text-xs font-medium">Cơ sở</label>
          <Select value={locationId} onValueChange={setLocationId}>
            <SelectTrigger className="h-9"><SelectValue placeholder="Chọn cơ sở" /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">Tất cả cơ sở</SelectItem>
              {locations.map(location => <SelectItem key={location.id} value={location.id}>{location.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex gap-2">
          <Button onClick={applyFilters} disabled={isFetching} className="h-9">
            {isFetching ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            Xem báo cáo
          </Button>
          <Button variant="outline" onClick={exportReport} disabled={!rows.length || isLoading} className="h-9">
            <Download className="mr-2 h-4 w-4" /> Tải xuống
          </Button>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border bg-card">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
          <div>
            <h3 className="font-semibold">{title.trim() || "Báo cáo quỹ"}</h3>
            <p className="text-xs text-muted-foreground">
              {locations.find(location => location.id === appliedLocationId)?.name || "Tất cả cơ sở"} · {dateLabel}
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={() => setTransactionsOpen(true)}>
            <Eye className="mr-2 h-4 w-4" /> Xem phiếu trong kỳ
          </Button>
        </div>

        {isLoading ? (
          <div className="space-y-2 p-4">
            {Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="h-9 w-full" />)}
          </div>
        ) : isError ? (
          <div className="p-8 text-center text-sm text-destructive">
            {error instanceof Error ? error.message : "Không thể tải báo cáo."}
          </div>
        ) : (
          <div className="max-h-[65vh] overflow-auto">
            <table className="w-full min-w-[920px] border-collapse text-sm">
              <thead className="sticky top-0 z-10 bg-[#174b9b] text-white">
                <tr>
                  <th className="w-16 px-3 py-2.5 text-center font-semibold">STT</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Tên</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Cơ sở</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Mã số</th>
                  <th className="px-3 py-2.5 text-left font-semibold">Trạng thái</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Tồn đầu kỳ</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Số tiền nhập</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Số tiền xuất</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Tồn cuối kỳ</th>
                </tr>
              </thead>
              <tbody>
                {rows.length > 0 && (
                  <tr className="border-b bg-muted/20 font-semibold">
                    <td />
                    <td className="px-3 py-2.5">Tồn đầu kỳ</td>
                    <td colSpan={3} />
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(totals.openingBalance)}</td>
                    <td colSpan={3} />
                  </tr>
                )}
                {displayRows.map(row => row.type === "group" ? (
                  <tr key={row.key} className="border-b bg-slate-100 font-semibold text-slate-800">
                    <td className="px-3 py-2.5 text-center tabular-nums">{row.number}</td>
                    <td colSpan={4} className="px-3 py-2.5">{row.name}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(row.openingBalance)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(row.income)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(row.expense)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(row.closingBalance)}</td>
                  </tr>
                ) : (
                  <tr key={row.key} className="border-b last:border-b-0 hover:bg-muted/30">
                    <td className="px-3 py-2.5 text-center text-muted-foreground tabular-nums">{row.number}</td>
                    <td className="px-3 py-2.5 pl-6 font-medium">{row.fund.fundName}</td>
                    <td className="px-3 py-2.5">{row.fund.locationName}</td>
                    <td className="px-3 py-2.5">{row.fund.fundCode}</td>
                    <td className="px-3 py-2.5">
                      <span className={row.fund.isActive
                        ? "rounded-full bg-emerald-50 px-2 py-1 text-xs text-emerald-700"
                        : "rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground"}>
                        {row.fund.isActive ? "Hoạt động" : "Ngừng hoạt động"}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(row.fund.openingBalance)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(row.fund.income)}</td>
                    <td className="px-3 py-2.5 text-right tabular-nums">{money(row.fund.expense)}</td>
                    <td className="px-3 py-2.5 text-right font-medium tabular-nums">{money(row.fund.closingBalance)}</td>
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr><td colSpan={9} className="px-4 py-10 text-center text-sm text-muted-foreground">Không có quỹ trong phạm vi đã chọn.</td></tr>
                )}
                {rows.length > 0 && (
                  <>
                    <tr className="border-t-2 bg-muted/40 font-semibold">
                      <td colSpan={5} className="px-3 py-2.5">Tổng cộng</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{money(totals.openingBalance)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{money(totals.income)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{money(totals.expense)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{money(totals.closingBalance)}</td>
                    </tr>
                    <tr className="bg-muted/20 font-semibold">
                      <td colSpan={8} className="px-3 py-2.5">Tồn cuối kỳ</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{money(totals.closingBalance)}</td>
                    </tr>
                  </>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <Dialog open={transactionsOpen} onOpenChange={setTransactionsOpen}>
        <DialogContent className="flex max-h-[90vh] w-[95vw] max-w-[95vw] flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle>Phiếu quỹ đã xác nhận trong kỳ</DialogTitle>
            <p className="text-sm text-muted-foreground">
              {locations.find(location => location.id === appliedLocationId)?.name || "Tất cả cơ sở"} · {dateLabel}
            </p>
          </DialogHeader>
          {transactionsLoading ? (
            <div className="space-y-2 overflow-auto">{Array.from({ length: 6 }, (_, index) => <Skeleton key={index} className="h-9 w-full" />)}</div>
          ) : transactionsError ? (
            <p className="py-8 text-center text-sm text-destructive">Không thể tải danh sách phiếu.</p>
          ) : (
            <div className="min-h-0 overflow-auto rounded-md border">
              <table className="w-full min-w-[900px] border-collapse text-sm">
                <thead className="sticky top-0 bg-muted">
                  <tr>
                    <th className="border-r border-border/50 px-3 py-2 text-left">Ngày tạo</th>
                    <th className="border-r border-border/50 px-3 py-2 text-left">Số phiếu</th>
                    <th className="border-r border-border/50 px-3 py-2 text-left">Cơ sở</th>
                    <th className="border-r border-border/50 px-3 py-2 text-left">Quỹ</th>
                    <th className="border-r border-border/50 px-3 py-2 text-left">Loại</th>
                    <th className="border-r border-border/50 px-3 py-2 text-left">Tiêu đề</th>
                    <th className="border-r border-border/50 px-3 py-2 text-left">Quỹ liên quan</th>
                    <th className="border-r border-border/50 px-3 py-2 text-right">Nhập</th>
                    <th className="px-3 py-2 text-right">Xuất</th>
                  </tr>
                </thead>
                <tbody>
                  {(transactionData?.items ?? []).map(row => (
                    <tr key={row.id} className="border-t">
                      <td className="whitespace-nowrap border-r border-border/50 px-3 py-2">{formatDate(row.createdAt)}</td>
                      <td className="border-r border-border/50 px-3 py-2 font-medium">{row.voucherCode}</td>
                      <td className="border-r border-border/50 px-3 py-2">{row.locationName}</td>
                      <td className="border-r border-border/50 px-3 py-2">{row.fund}</td>
                      <td className="border-r border-border/50 px-3 py-2">{row.kind}</td>
                      <td className="max-w-[240px] truncate border-r border-border/50 px-3 py-2" title={row.title}>{row.title}</td>
                      <td className="border-r border-border/50 px-3 py-2">{row.relatedFund || "—"}</td>
                      <td className="border-r border-border/50 px-3 py-2 text-right tabular-nums">{row.movement === "Nhập" ? money(row.amount) : "—"}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{row.movement === "Xuất" ? money(row.amount) : "—"}</td>
                    </tr>
                  ))}
                  {!transactionData?.items.length && (
                    <tr><td colSpan={9} className="px-4 py-10 text-center text-muted-foreground">Không có phiếu đã xác nhận trong khoảng thời gian này.</td></tr>
                  )}
                </tbody>
                {!!transactionData?.items.length && (
                  <tfoot className="sticky bottom-0 bg-muted/90 font-semibold">
                    <tr className="border-t-2">
                      <td colSpan={7} className="border-r border-border/50 px-3 py-2.5">Tổng cộng</td>
                      <td className="border-r border-border/50 px-3 py-2.5 text-right tabular-nums">{money(transactionTotals.income)}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{money(transactionTotals.expense)}</td>
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          )}
          <div className="flex justify-end">
            <Button variant="outline" onClick={() => setTransactionsOpen(false)}>Đóng</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
