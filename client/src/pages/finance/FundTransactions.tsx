import { useMemo, useState, type ReactNode } from "react";
import { DashboardLayout } from "@/components/layout/DashboardLayout";
import { useLanguage } from "@/hooks/use-language";
import {
  ArrowDownToLine,
  BadgeCheck,
  CalendarDays,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Eye,
  Filter,
  MoreHorizontal,
  Plus,
  Search,
  Settings2,
  X,
} from "lucide-react";

type FundStatus = "Đã xác nhận" | "Chờ xác nhận";
type FundKind = "Nhập quỹ" | "Xuất quỹ";

type Transaction = {
  id: number;
  fund: string;
  kind: FundKind;
  title: string;
  amount: number;
  status: FundStatus;
  description: string;
  date: string;
  creator: string;
  branch: string;
};

const transactions: Transaction[] = [
  { id: 26, fund: "Quỹ tiền mặt", kind: "Nhập quỹ", title: "Nhập quỹ từ hóa đơn số 236", amount: 11000000, status: "Đã xác nhận", description: "Nhập quỹ từ hóa đơn số 236", date: "20/04/2026", creator: "Nguyễn Đức Hùng", branch: "Cơ sở Cầu Giấy" },
  { id: 33, fund: "Vietcombank", kind: "Nhập quỹ", title: "Nhập quỹ từ hóa đơn số 483", amount: 700000, status: "Đã xác nhận", description: "Nhập quỹ từ hóa đơn số 483", date: "20/09/2026", creator: "CEO CENTER", branch: "Cơ sở Đống Đa" },
  { id: 29, fund: "Techcombank", kind: "Nhập quỹ", title: "Nhập quỹ từ hóa đơn số 310", amount: 4000000, status: "Chờ xác nhận", description: "Nhập quỹ từ hóa đơn số 310", date: "15/06/2026", creator: "Nguyễn Đức Hùng", branch: "Cơ sở Cầu Giấy" },
  { id: 31, fund: "Quỹ công đoàn", kind: "Nhập quỹ", title: "Nhập quỹ từ hóa đơn số 394", amount: 600000, status: "Chờ xác nhận", description: "Nhập quỹ từ hóa đơn số 394", date: "20/07/2026", creator: "Nguyễn Đức Hùng", branch: "Cơ sở Hai Bà Trưng" },
  { id: 27, fund: "Quỹ công đoàn", kind: "Nhập quỹ", title: "Nhập quỹ từ hóa đơn số 312", amount: 3000000, status: "Đã xác nhận", description: "Nhập quỹ từ hóa đơn số 312", date: "03/06/2026", creator: "Nguyễn Đức Hùng", branch: "Cơ sở Cầu Giấy" },
  { id: 6, fund: "Quỹ công đoàn", kind: "Xuất quỹ", title: "Xuất quỹ từ hóa đơn số 57", amount: 12500000, status: "Chờ xác nhận", description: "Xuất quỹ từ hóa đơn số 57", date: "30/03/2026", creator: "Nguyễn Đức Hùng", branch: "Cơ sở Đống Đa" },
  { id: 35, fund: "Quỹ khen thưởng", kind: "Nhập quỹ", title: "Bổ sung quỹ khen thưởng tháng 8", amount: 7000000, status: "Đã xác nhận", description: "Điều chuyển nội bộ", date: "18/08/2026", creator: "Lê Thu Hà", branch: "Cơ sở Cầu Giấy" },
  { id: 36, fund: "Quỹ khen thưởng", kind: "Xuất quỹ", title: "Chi khen thưởng giáo viên", amount: 500000, status: "Chờ xác nhận", description: "Chi thưởng cuối kỳ", date: "19/08/2026", creator: "Lê Thu Hà", branch: "Cơ sở Cầu Giấy" },
  { id: 18, fund: "Quỹ tiền mặt", kind: "Xuất quỹ", title: "Chi văn phòng phẩm", amount: 1350000, status: "Đã xác nhận", description: "Mua văn phòng phẩm tháng 4", date: "22/04/2026", creator: "Trần Minh Anh", branch: "Cơ sở Hai Bà Trưng" },
  { id: 21, fund: "Vietcombank", kind: "Nhập quỹ", title: "Nhập quỹ từ hóa đơn số 421", amount: 2400000, status: "Chờ xác nhận", description: "Nhập quỹ từ hóa đơn số 421", date: "08/07/2026", creator: "CEO CENTER", branch: "Cơ sở Đống Đa" },
  { id: 14, fund: "Techcombank", kind: "Xuất quỹ", title: "Thanh toán chi phí vận hành", amount: 1850000, status: "Đã xác nhận", description: "Chi phí vận hành tháng 5", date: "12/05/2026", creator: "Nguyễn Đức Hùng", branch: "Cơ sở Cầu Giấy" },
  { id: 11, fund: "Quỹ công đoàn", kind: "Nhập quỹ", title: "Đóng góp quỹ công đoàn", amount: 950000, status: "Đã xác nhận", description: "Khoản đóng góp tháng 3", date: "28/03/2026", creator: "Trần Minh Anh", branch: "Cơ sở Hai Bà Trưng" },
  { id: 9, fund: "Quỹ tiền mặt", kind: "Nhập quỹ", title: "Nhập quỹ từ hóa đơn số 183", amount: 3200000, status: "Chờ xác nhận", description: "Nhập quỹ từ hóa đơn số 183", date: "14/03/2026", creator: "Lê Thu Hà", branch: "Cơ sở Đống Đa" },
];

const fundOrder = ["Quỹ tiền mặt", "Vietcombank", "Techcombank", "Quỹ công đoàn", "Quỹ khen thưởng"];
const money = (amount: number) => `${new Intl.NumberFormat("vi-VN").format(amount)} ₫`;

export default function FundTransactions() {
  const { t } = useLanguage();
  const [statusTab, setStatusTab] = useState<"Tất cả" | FundStatus>("Tất cả");
  const [search, setSearch] = useState("");
  const [branch, setBranch] = useState("Tất cả cơ sở");
  const [type, setType] = useState("Tất cả loại");
  const [showFilters, setShowFilters] = useState(false);
  const [selectedAction, setSelectedAction] = useState<number | null>(null);
  const [detail, setDetail] = useState<Transaction | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [page, setPage] = useState(1);

  const filtered = useMemo(() => transactions.filter((row) => {
    const needle = search.trim().toLocaleLowerCase("vi");
    const matchesText = !needle || [row.title, row.description, row.creator, String(row.id), row.fund]
      .some((value) => value.toLocaleLowerCase("vi").includes(needle));
    return matchesText
      && (statusTab === "Tất cả" || row.status === statusTab)
      && (branch === "Tất cả cơ sở" || row.branch === branch)
      && (type === "Tất cả loại" || row.kind === type);
  }), [search, statusTab, branch, type]);

  const groupedFunds = useMemo(() => fundOrder
    .map((name) => ({ name, rows: filtered.filter((row) => row.fund === name) }))
    .filter((group) => group.rows.length > 0), [filtered]);

  const clearFilters = () => {
    setSearch("");
    setBranch("Tất cả cơ sở");
    setType("Tất cả loại");
    setStatusTab("Tất cả");
  };

  return (
    <DashboardLayout fullscreen>
      <div className="flex h-full min-h-0 flex-col bg-[#f2f3f5] p-3 sm:p-5">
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
              <div className="flex items-center gap-2">
                <div className="hidden items-center gap-1.5 rounded border border-[#eedca7] bg-[#fff9e8] px-2.5 py-1.5 text-[11px] font-medium text-[#886b2c] sm:flex">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#d6a944]" />
                  Dữ liệu minh họa · Không phải giao dịch thực
                </div>
                <button
                  type="button"
                  onClick={() => setShowCreate(true)}
                  className="inline-flex h-8 items-center gap-1.5 rounded bg-[#3e54a0] px-3 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-[#304487] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7283c1]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Thêm mới
                  <ChevronDown className="h-3 w-3 opacity-80" />
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2">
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
                          {transactions.filter((row) => row.status === tab).length}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-2">
                <div className="hidden items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.04em] text-[#4c5870] sm:flex">
                  <CalendarDays className="h-3.5 w-3.5 text-[#7e8794]" />
                  1 tháng 1, 2026 – 31 tháng 12, 2026
                  <ChevronDown className="h-3 w-3 text-[#818894]" />
                </div>
                <button
                  type="button"
                  onClick={() => setShowFilters((open) => !open)}
                  aria-expanded={showFilters}
                  className={`inline-flex h-8 items-center gap-1.5 rounded border px-3 text-xs font-semibold transition-colors ${showFilters ? "border-[#8290bd] bg-[#f0f2fa] text-[#3e54a0]" : "border-[#d7d9dd] bg-[#f5f5f4] text-[#414958] hover:bg-[#ececeb]"}`}
                >
                  <Filter className="h-3.5 w-3.5" />
                  Bộ lọc
                  {(branch !== "Tất cả cơ sở" || type !== "Tất cả loại") && (
                    <span className="ml-0.5 h-1.5 w-1.5 rounded-full bg-[#bc514b]" />
                  )}
                </button>
              </div>
            </div>
            {showFilters && (
              <div className="flex flex-wrap items-end gap-2 rounded-md border border-[#e5e6e8] bg-[#f8f8f6] p-3">
                <label className="flex min-w-[170px] flex-1 flex-col gap-1 text-[10px] font-semibold uppercase tracking-wide text-[#777f8b]">
                  Cơ sở
                  <select value={branch} onChange={(event) => setBranch(event.target.value)} className="h-8 rounded border border-[#d9dce1] bg-white px-2 text-xs font-normal normal-case text-[#344052] outline-none focus:border-[#7c8bb8]">
                    <option>Tất cả cơ sở</option>
                    <option>Cơ sở Cầu Giấy</option>
                    <option>Cơ sở Đống Đa</option>
                    <option>Cơ sở Hai Bà Trưng</option>
                  </select>
                </label>
                <label className="flex min-w-[150px] flex-1 flex-col gap-1 text-[10px] font-semibold uppercase tracking-wide text-[#777f8b]">
                  Loại giao dịch
                  <select value={type} onChange={(event) => setType(event.target.value)} className="h-8 rounded border border-[#d9dce1] bg-white px-2 text-xs font-normal normal-case text-[#344052] outline-none focus:border-[#7c8bb8]">
                    <option>Tất cả loại</option>
                    <option>Nhập quỹ</option>
                    <option>Xuất quỹ</option>
                  </select>
                </label>
                <button type="button" onClick={clearFilters} className="h-8 rounded px-3 text-xs font-medium text-[#6b7481] hover:bg-[#eceef1]">
                  Xóa bộ lọc
                </button>
              </div>
            )}
          </header>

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
              <button type="button" onClick={() => window.alert("Bản minh họa tĩnh — dữ liệu chưa được kết nối để tải xuống.")} className="inline-flex h-8 items-center gap-1.5 rounded border border-[#d9dce1] bg-[#f5f5f4] px-3 text-xs font-semibold text-[#424a57] hover:bg-[#ececeb]">
                <ArrowDownToLine className="h-3.5 w-3.5" />
                Tải xuống
              </button>
              <button type="button" disabled className="inline-flex h-8 cursor-not-allowed items-center gap-1.5 rounded border border-[#e3e4e6] bg-[#f2f2f1] px-3 text-xs font-semibold text-[#a3a7ac]" title="Chưa có giao dịch thật để thao tác">
                <Settings2 className="h-3.5 w-3.5" />
                Hành động
              </button>
            </div>
          </div>

          <div className="min-h-0 flex-1 overflow-auto">
            <table className="w-full min-w-[1050px] border-separate border-spacing-0 text-left text-[11px] text-[#333b48]">
              <thead className="sticky top-0 z-20 bg-[#f6f6f4] text-[10px] font-bold uppercase tracking-[0.035em] text-[#596273] shadow-[0_1px_0_#dfe1e3]">
                <tr>
                  <th className="w-10 px-3 py-2.5"><input aria-label="Chọn tất cả giao dịch" type="checkbox" disabled className="h-3.5 w-3.5 accent-[#3e54a0]" /></th>
                  <th className="w-[82px] px-2 py-2.5">Số phiếu</th>
                  <th className="w-[96px] px-2 py-2.5">Loại</th>
                  <th className="w-[215px] px-2 py-2.5">Tiêu đề</th>
                  <th className="w-[130px] px-2 py-2.5">Số tiền</th>
                  <th className="w-[138px] px-2 py-2.5">Trạng thái</th>
                  <th className="min-w-[190px] px-2 py-2.5">Mô tả</th>
                  <th className="w-[122px] px-2 py-2.5">Ngày tạo</th>
                  <th className="w-[145px] px-2 py-2.5">Được tạo bởi</th>
                  <th className="sticky right-0 z-30 w-[74px] border-l border-[#dedfe2] bg-[#f6f6f4] px-2 py-2.5 text-center shadow-[-4px_0_8px_rgba(35,43,56,0.05)]">Quản lý</th>
                </tr>
              </thead>
              <tbody>
                {groupedFunds.map(({ name, rows }) => {
                  const income = rows.filter((row) => row.kind === "Nhập quỹ").reduce((sum, row) => sum + row.amount, 0);
                  const expense = rows.filter((row) => row.kind === "Xuất quỹ").reduce((sum, row) => sum + row.amount, 0);
                  return (
                    <FundGroup key={name} name={name} total={`${money(income)} / ${expense ? money(expense) : "0"}`}>
                      {rows.map((row) => (
                        <tr key={row.id} className="group/row bg-white hover:bg-[#f8f9fb]">
                          <td className="border-b border-[#e9eaec] px-3 py-2.5"><input aria-label={`Chọn phiếu ${row.id}`} type="checkbox" disabled className="h-3.5 w-3.5 accent-[#3e54a0]" /></td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 font-medium tabular-nums text-[#404956]">{row.id}</td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 text-[#596273]">{row.kind}</td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5">
                            <button type="button" onClick={() => setDetail(row)} className="text-left font-medium text-[#39769e] hover:text-[#245d82] hover:underline">
                              {row.title}
                            </button>
                          </td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 font-semibold tabular-nums text-[#394250]">{money(row.amount)}</td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5">
                            <span className={`inline-flex items-center gap-1 rounded px-2 py-1 text-[10px] font-semibold text-white ${row.status === "Đã xác nhận" ? "bg-[#4d61a5]" : "bg-[#d43b70]"}`}>
                              {row.status === "Đã xác nhận" ? <BadgeCheck className="h-3 w-3" /> : <Clock3 className="h-3 w-3" />}
                              {row.status}
                              <ChevronDown className="h-2.5 w-2.5 opacity-80" />
                            </span>
                          </td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 text-[#596273]">{row.description}</td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 tabular-nums text-[#596273]">{row.date}</td>
                          <td className="border-b border-[#e9eaec] px-2 py-2.5 text-[#596273]">{row.creator}</td>
                          <td className="sticky right-0 border-b border-l border-[#e9eaec] bg-white px-2 py-1.5 text-center shadow-[-4px_0_8px_rgba(35,43,56,0.035)] group-hover/row:bg-[#f8f9fb]">
                            <button type="button" aria-label={`Thao tác phiếu ${row.id}`} aria-expanded={selectedAction === row.id} onClick={() => setSelectedAction(selectedAction === row.id ? null : row.id)} className="inline-flex h-8 w-9 items-center justify-center rounded text-[#737b84] hover:bg-[#eceef2] hover:text-[#37445d]">
                              <MoreHorizontal className="h-4 w-4" />
                            </button>
                            {selectedAction === row.id && (
                              <div className="absolute right-14 z-30 mt-1 w-36 rounded-md border border-[#e0e2e5] bg-white p-1 text-left shadow-lg">
                                <button type="button" onClick={() => { setDetail(row); setSelectedAction(null); }} className="flex w-full items-center gap-2 rounded px-2 py-2 text-xs text-[#465064] hover:bg-[#f2f4f7]">
                                  <Eye className="h-3.5 w-3.5" /> Xem chi tiết
                                </button>
                                <p className="border-t border-[#eceef0] px-2 py-2 text-[10px] leading-4 text-[#9299a2]">Bản xem trước · Chưa có nghiệp vụ</p>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </FundGroup>
                  );
                })}
                {filtered.length === 0 && (
                  <tr>
                    <td colSpan={10} className="px-6 py-16 text-center">
                      <div className="mx-auto flex max-w-xs flex-col items-center">
                        <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-[#f0f1f3] text-[#8b929d]"><Search className="h-4 w-4" /></div>
                        <p className="text-sm font-semibold text-[#475164]">Không tìm thấy giao dịch phù hợp</p>
                        <p className="mt-1 text-xs text-[#818a98]">Thử đổi từ khóa hoặc xóa các bộ lọc đang chọn.</p>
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
              <span>Tổng cộng: <strong className="font-semibold text-[#424b59]">{filtered.length}</strong> giao dịch minh họa</span>
              {filtered.length > 0 && <span className="hidden text-[#a0a5ad] sm:inline">·</span>}
              {filtered.length > 0 && <span className="hidden sm:inline">Số liệu chỉ phục vụ minh họa giao diện</span>}
            </div>
            <div className="flex items-center gap-4">
              <label className="flex items-center gap-1.5">
                Chuyển đến trang:
                <select value={page} onChange={(event) => setPage(Number(event.target.value))} className="h-6 rounded border border-[#dcdee1] bg-white px-1.5 text-[11px] text-[#485161] outline-none">
                  <option value={1}>1</option>
                </select>
              </label>
              <label className="hidden items-center gap-1.5 sm:flex">
                Số hàng mỗi trang:
                <select className="h-6 rounded border border-[#dcdee1] bg-white px-1.5 text-[11px] text-[#485161] outline-none" defaultValue="20">
                  <option value="20">20</option>
                  <option value="50">50</option>
                </select>
              </label>
              <span>{filtered.length ? `1–${filtered.length} / ${filtered.length}` : "0 giao dịch"}</span>
              <div className="flex items-center gap-1">
                <button type="button" disabled aria-label="Trang trước" onClick={() => setPage(1)} className="rounded p-1 text-[#aeb3ba] disabled:cursor-not-allowed"><ChevronLeft className="h-3.5 w-3.5" /></button>
                <button type="button" disabled aria-label="Trang sau" onClick={() => setPage(1)} className="rounded p-1 text-[#aeb3ba] disabled:cursor-not-allowed"><ChevronRight className="h-3.5 w-3.5" /></button>
              </div>
            </div>
          </footer>
        </section>
      </div>

      {(detail || showCreate) && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-[#1e2838]/35 p-4 backdrop-blur-[2px]" onMouseDown={(event) => { if (event.target === event.currentTarget) { setDetail(null); setShowCreate(false); } }}>
          <section role="dialog" aria-modal="true" aria-label={detail ? "Chi tiết giao dịch" : "Thêm giao dịch"} className="w-full max-w-lg overflow-hidden rounded-xl border border-[#e0e3e6] bg-[#fffefa] shadow-[0_24px_80px_rgba(25,35,50,0.22)]">
            <div className="flex items-start justify-between border-b border-[#e7e8e9] px-5 py-4">
              <div>
                <h2 className="text-base font-bold text-[#2d394c]">{detail ? `Phiếu ${detail.id} · ${detail.kind}` : "Tạo phiếu thu / chi"}</h2>
                <p className="mt-1 text-xs text-[#78818d]">Bản minh họa giao diện, không ghi nhận dữ liệu.</p>
              </div>
              <button type="button" aria-label="Đóng" onClick={() => { setDetail(null); setShowCreate(false); }} className="rounded p-1.5 text-[#7d8590] hover:bg-[#f0f1f2]"><X className="h-4 w-4" /></button>
            </div>
            {detail ? (
              <div className="grid grid-cols-2 gap-x-5 gap-y-4 px-5 py-5">
                <DetailItem label="Quỹ" value={detail.fund} />
                <DetailItem label="Cơ sở" value={detail.branch} />
                <DetailItem label="Số tiền" value={money(detail.amount)} />
                <DetailItem label="Trạng thái" value={detail.status} />
                <DetailItem label="Ngày tạo" value={detail.date} />
                <DetailItem label="Người tạo" value={detail.creator} />
                <div className="col-span-2"><DetailItem label="Tiêu đề / mô tả" value={detail.title} /></div>
              </div>
            ) : (
              <div className="space-y-4 px-5 py-5">
                <div className="grid grid-cols-2 gap-3">
                  <label className="space-y-1.5 text-xs font-medium text-[#626c7a]">Loại phiếu<select disabled className="h-9 w-full rounded border border-[#dfe1e4] bg-[#f6f6f4] px-2.5 text-xs text-[#818894]"><option>Chọn loại phiếu</option></select></label>
                  <label className="space-y-1.5 text-xs font-medium text-[#626c7a]">Quỹ<select disabled className="h-9 w-full rounded border border-[#dfe1e4] bg-[#f6f6f4] px-2.5 text-xs text-[#818894]"><option>Chọn quỹ</option></select></label>
                  <label className="space-y-1.5 text-xs font-medium text-[#626c7a]">Số tiền<input disabled placeholder="Nhập số tiền" className="h-9 w-full rounded border border-[#dfe1e4] bg-[#f6f6f4] px-2.5 text-xs placeholder:text-[#a0a5ad]" /></label>
                  <label className="space-y-1.5 text-xs font-medium text-[#626c7a]">Cơ sở<select disabled className="h-9 w-full rounded border border-[#dfe1e4] bg-[#f6f6f4] px-2.5 text-xs text-[#818894]"><option>Chọn cơ sở</option></select></label>
                </div>
                <p className="rounded-md border border-[#eedca7] bg-[#fff9e8] px-3 py-2.5 text-xs leading-5 text-[#806a39]">Biểu mẫu đang ở chế độ xem trước. Chưa có API hoặc thao tác lưu giao dịch.</p>
              </div>
            )}
            <div className="flex justify-end gap-2 border-t border-[#e7e8e9] bg-[#fbfbf9] px-5 py-3">
              <button type="button" onClick={() => { setDetail(null); setShowCreate(false); }} className="h-8 rounded border border-[#d9dce1] bg-white px-3.5 text-xs font-semibold text-[#556071] hover:bg-[#f5f5f5]">Đóng</button>
              {!detail && <button type="button" disabled className="h-8 cursor-not-allowed rounded bg-[#aeb6d0] px-3.5 text-xs font-semibold text-white">Chưa khả dụng</button>}
            </div>
          </section>
        </div>
      )}
    </DashboardLayout>
  );
}

function FundGroup({ name, total, children }: { name: string; total: string; children: ReactNode }) {
  return (
    <>
      <tr className="bg-[#f5f5f2]">
        <td colSpan={4} className="border-b border-[#e2e3e3] px-3 py-2 text-[10px] font-bold uppercase tracking-[0.045em] text-[#444e5d]">{name}</td>
        <td className="border-b border-[#e2e3e3] px-2 py-2 text-[10px] font-bold tabular-nums text-[#374151]">{total}</td>
        <td colSpan={5} className="border-b border-[#e2e3e3] px-2 py-2" />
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
