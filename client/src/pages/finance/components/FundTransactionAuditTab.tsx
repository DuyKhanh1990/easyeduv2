import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Search } from "lucide-react";

type AuditAction = "created" | "updated" | "deleted";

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
  invoiceId: "Hóa đơn liên quan",
  invoiceScheduleId: "Đợt thanh toán",
  locationId: "Cơ sở",
  fundId: "Quỹ",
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
              <th className="min-w-[300px] px-3 py-2.5">Chi tiết thay đổi</th>
            </tr>
          </thead>
          <tbody>
            {data?.events.map(event => {
              const fields = changedFields(event);
              const tone = event.action === "created"
                ? "bg-emerald-50 text-emerald-700"
                : event.action === "deleted"
                  ? "bg-rose-50 text-rose-700"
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
                  <td className="border-b border-[#e9eaec] px-3 py-3">
                    <details>
                      <summary className="cursor-pointer font-medium text-[#435783] hover:underline">
                        {fields.length ? `Xem ${fields.length} trường` : "Không có thay đổi"}
                      </summary>
                      <div className="mt-2 overflow-hidden rounded border border-[#e3e5e8]">
                        {fields.map(key => {
                          const oldValue = event.oldContent?.[key];
                          const newValue = event.newContent?.[key];
                          return (
                            <div key={key} className="grid grid-cols-[120px_1fr_1fr] border-b border-[#eceef0] last:border-b-0">
                              <span className="bg-[#f7f8f9] px-2 py-1.5 font-medium text-[#657080]">
                                {FIELD_LABELS[key] ?? key}
                              </span>
                              <span className="break-all px-2 py-1.5 text-[#8b5155]">
                                {event.action === "created" ? "—" : formatAuditValue(key, oldValue)}
                              </span>
                              <span className="break-all px-2 py-1.5 text-[#436b4a]">
                                {event.action === "deleted" ? "—" : formatAuditValue(key, newValue)}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      <div className="mt-1 grid grid-cols-[120px_1fr_1fr] text-[10px] font-semibold text-[#7d8795]">
                        <span />
                        <span>{event.action === "created" ? "Trước" : "Giá trị cũ"}</span>
                        <span>{event.action === "deleted" ? "Sau" : "Giá trị mới"}</span>
                      </div>
                    </details>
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
    </div>
  );
}
