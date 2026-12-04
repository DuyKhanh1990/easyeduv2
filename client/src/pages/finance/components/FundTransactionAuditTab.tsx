import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Eye, Search } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";

type AuditAction = "created" | "updated" | "deleted" | "status_changed";

type AuditEvent = {
  id: string;
  transactionId: string;
  voucherCode: string | null;
  action: AuditAction;
  userName: string | null;
  locationName: string | null;
  oldContent: Record<string, unknown> | null;
  newContent: Record<string, unknown> | null;
  createdAt: string;
};

type AuditResponse = {
  events: AuditEvent[];
  total: number;
  page: number;
  pageSize: number;
};

const FIELD_LABELS: Record<string, string> = {
  voucherCode: "Số phiếu",
  invoiceCode: "Mã hóa đơn",
  invoice: "Hóa đơn liên quan",
  location: "Cơ sở",
  fund: "Quỹ",
  destinationFund: "Quỹ nhận",
  kind: "Loại phiếu",
  title: "Tiêu đề",
  amount: "Số tiền",
  status: "Trạng thái",
  recipientName: "Tên người nhận nộp",
  description: "Mô tả",
  createdAt: "Ngày tạo",
};

const ACTION_LABELS: Record<AuditAction, string> = {
  created: "Thêm",
  updated: "Sửa",
  deleted: "Xóa",
  status_changed: "Chuyển trạng thái",
};

function formatAuditValue(key: string, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (key === "amount") {
    return `${new Intl.NumberFormat("vi-VN").format(Number(value) || 0)} đ`;
  }
  if (key === "createdAt") {
    const date = new Date(String(value));
    return Number.isNaN(date.getTime())
      ? String(value)
      : date.toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" });
  }
  if (typeof value === "object") return JSON.stringify(value);
  return String(value);
}

function changedFields(event: AuditEvent): string[] {
  const oldContent = event.oldContent ?? {};
  const newContent = event.newContent ?? {};
  const keys = [...new Set([...Object.keys(oldContent), ...Object.keys(newContent)])];
  if (event.action === "created") return keys.filter(key => newContent[key] !== null && newContent[key] !== undefined);
  if (event.action === "deleted") return keys.filter(key => oldContent[key] !== null && oldContent[key] !== undefined);
  return keys.filter(key => JSON.stringify(oldContent[key]) !== JSON.stringify(newContent[key]));
}

export function FundTransactionAuditTab() {
  const [search, setSearch] = useState("");
  const [action, setAction] = useState<"all" | AuditAction>("all");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [selectedEvent, setSelectedEvent] = useState<AuditEvent | null>(null);

  useEffect(() => setPage(1), [search, action, pageSize]);

  const params = new URLSearchParams({
    page: String(page),
    pageSize: String(pageSize),
  });
  if (search.trim()) params.set("search", search.trim());
  if (action !== "all") params.set("action", action);
  const queryPath = `/api/finance/fund-transactions/audit-logs?${params.toString()}`;
  const { data, isLoading, isError } = useQuery<AuditResponse>({
    queryKey: [queryPath],
  });

  const total = data?.total ?? 0;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#e6e7e9] px-4 py-2.5 sm:px-5">
        <label className="flex h-8 w-full max-w-[320px] items-center gap-2 rounded-full border border-[#d9dce1] bg-white px-3 text-[#828b98] focus-within:border-[#8c9ac7]">
          <Search className="h-3.5 w-3.5 shrink-0" />
          <input
            value={search}
            onChange={event => setSearch(event.target.value)}
            placeholder="Tìm số phiếu, người thao tác hoặc nội dung"
            className="min-w-0 flex-1 bg-transparent text-xs text-[#354052] outline-none placeholder:text-[#9aa1ab]"
            aria-label="Tìm nhật ký giao dịch quỹ"
          />
        </label>
        <div className="flex items-center gap-2">
          <span className="text-xs text-[#727b89]">Thao tác</span>
          <select
            value={action}
            onChange={event => setAction(event.target.value as "all" | AuditAction)}
            className="h-8 rounded border border-[#d7d9dd] bg-white px-2 text-xs text-[#414958] outline-none"
            aria-label="Lọc thao tác nhật ký"
          >
            <option value="all">Tất cả</option>
            <option value="created">Thêm</option>
            <option value="updated">Sửa</option>
            <option value="deleted">Xóa</option>
            <option value="status_changed">Chuyển trạng thái</option>
          </select>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full min-w-[960px] border-separate border-spacing-0 text-left text-xs text-[#333b48]">
          <thead className="sticky top-0 z-10 bg-[#f6f6f4] text-[10px] font-bold uppercase tracking-[0.035em] text-[#596273] shadow-[0_1px_0_#dfe1e3]">
            <tr>
              <th className="px-3 py-2.5">Thời điểm</th>
              <th className="px-3 py-2.5">Thao tác</th>
              <th className="px-3 py-2.5">Số phiếu</th>
              <th className="px-3 py-2.5">Cơ sở</th>
              <th className="px-3 py-2.5">Người thực hiện</th>
              <th className="w-[110px] px-3 py-2.5 text-center">Chi tiết</th>
            </tr>
          </thead>
          <tbody>
            {data?.events.map(event => {
              const tone = event.action === "created"
                ? "bg-emerald-50 text-emerald-700"
                : event.action === "deleted"
                  ? "bg-rose-50 text-rose-700"
                  : event.action === "status_changed"
                    ? "bg-blue-50 text-blue-700"
                  : "bg-amber-50 text-amber-700";
              return (
                <tr key={event.id} className="align-top hover:bg-[#f8f9fb]">
                  <td className="whitespace-nowrap border-b border-[#e9eaec] px-3 py-3 text-[#596273]">
                    {new Date(event.createdAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}
                  </td>
                  <td className="border-b border-[#e9eaec] px-3 py-3">
                    <span className={`inline-flex rounded px-2 py-1 text-[10px] font-semibold ${tone}`}>
                      {ACTION_LABELS[event.action]}
                    </span>
                  </td>
                  <td className="border-b border-[#e9eaec] px-3 py-3 font-semibold text-[#3e54a0]">
                    {event.voucherCode || "—"}
                  </td>
                  <td className="border-b border-[#e9eaec] px-3 py-3">{event.locationName || "—"}</td>
                  <td className="border-b border-[#e9eaec] px-3 py-3">{event.userName || "—"}</td>
                  <td className="border-b border-[#e9eaec] px-3 py-2 text-center">
                    <button
                      type="button"
                      aria-label={`Xem nhật ký phiếu ${event.voucherCode || ""}`}
                      title="Xem chi tiết nhật ký"
                      onClick={() => setSelectedEvent(event)}
                      className="inline-flex h-8 items-center justify-center rounded-md px-2 text-[#52649c] hover:bg-[#edf0f8] hover:text-[#354a88]"
                    >
                      <Eye className="h-4 w-4" />
                    </button>
                  </td>
                </tr>
              );
            })}
            {!isLoading && (!data?.events.length || isError) && (
              <tr>
                <td colSpan={6} className="px-6 py-16 text-center text-sm text-[#7b8491]">
                  {isError ? "Không tải được nhật ký giao dịch quỹ." : "Chưa có nhật ký phù hợp."}
                </td>
              </tr>
            )}
            {isLoading && (
              <tr>
                <td colSpan={6} className="px-6 py-16 text-center text-sm text-[#7b8491]">Đang tải nhật ký...</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-[#e2e4e7] bg-[#fffefa] px-4 py-2.5 text-[11px] text-[#6e7682] sm:px-5">
        <span>Tổng cộng: <strong className="font-semibold text-[#424b59]">{total}</strong> nhật ký</span>
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-1.5">
            Số dòng:
            <select
              value={pageSize}
              onChange={event => setPageSize(Number(event.target.value))}
              className="h-7 rounded border border-[#dcdee1] bg-white px-1.5 text-[11px] text-[#485161]"
            >
              <option value={20}>20</option>
              <option value={50}>50</option>
              <option value={100}>100</option>
            </select>
          </label>
          <span>{total ? `${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)} / ${total}` : "0 nhật ký"}</span>
          <div className="flex items-center gap-1">
            <button type="button" disabled={page <= 1} onClick={() => setPage(value => Math.max(1, value - 1))} className="rounded border px-2 py-1 disabled:opacity-40">Trước</button>
            <button type="button" disabled={page >= pageCount} onClick={() => setPage(value => Math.min(pageCount, value + 1))} className="rounded border px-2 py-1 disabled:opacity-40">Sau</button>
          </div>
        </div>
      </footer>

      <Dialog open={Boolean(selectedEvent)} onOpenChange={open => { if (!open) setSelectedEvent(null); }}>
        <DialogContent className="max-h-[85vh] w-[min(96vw,900px)] max-w-none overflow-y-auto">
          {selectedEvent && (() => {
            const fields = changedFields(selectedEvent);
            return (
              <>
                <DialogHeader>
                  <DialogTitle>
                    Nhật ký {ACTION_LABELS[selectedEvent.action].toLocaleLowerCase("vi")} phiếu {selectedEvent.voucherCode || "—"}
                  </DialogTitle>
                </DialogHeader>
                <div className="grid grid-cols-1 gap-3 rounded-md bg-[#f7f8fa] p-3 text-sm sm:grid-cols-3">
                  <div><span className="text-[#7b8491]">Thời điểm:</span> <strong>{new Date(selectedEvent.createdAt).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" })}</strong></div>
                  <div><span className="text-[#7b8491]">Người thực hiện:</span> <strong>{selectedEvent.userName || "—"}</strong></div>
                  <div><span className="text-[#7b8491]">Cơ sở:</span> <strong>{selectedEvent.locationName || "—"}</strong></div>
                </div>
                {fields.length > 0 ? (
                  <div className="overflow-x-auto rounded-md border border-[#e3e5e8]">
                    <table className="w-full min-w-[620px] border-separate border-spacing-0 text-left text-sm">
                      <thead className="bg-[#f6f7f8] text-xs font-semibold text-[#657080]">
                        <tr>
                          <th className="w-[190px] px-3 py-2.5">Thông tin</th>
                          <th className="px-3 py-2.5">Trước thay đổi</th>
                          <th className="px-3 py-2.5">Sau thay đổi</th>
                        </tr>
                      </thead>
                      <tbody>
                        {fields.map(key => (
                          <tr key={key} className="align-top">
                            <td className="border-t border-[#eceef0] bg-[#fafafa] px-3 py-2.5 font-medium text-[#596273]">
                              {FIELD_LABELS[key] ?? key}
                            </td>
                            <td className="break-all border-t border-[#eceef0] px-3 py-2.5 text-[#8b5155]">
                              {selectedEvent.action === "created" ? "—" : formatAuditValue(key, selectedEvent.oldContent?.[key])}
                            </td>
                            <td className="break-all border-t border-[#eceef0] px-3 py-2.5 text-[#436b4a]">
                              {selectedEvent.action === "deleted" ? "—" : formatAuditValue(key, selectedEvent.newContent?.[key])}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="rounded-md border border-[#e3e5e8] px-3 py-8 text-center text-sm text-[#7b8491]">
                    Không có thông tin thay đổi.
                  </p>
                )}
              </>
            );
          })()}
        </DialogContent>
      </Dialog>
    </div>
  );
}
