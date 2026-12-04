import { Printer, X } from "lucide-react";
import type { ReactNode } from "react";
import { useLocations } from "@/hooks/use-locations";
import { useState } from "react";

export type FundTransactionViewData = {
  id: string;
  voucherCode: string;
  locationId: string;
  branch: string;
  kind: "Nhập quỹ" | "Xuất quỹ" | "Chuyển quỹ";
  entrySide: "source" | "destination" | null;
  fund: string;
  destinationFund: string | null;
  amount: string | number;
  status: "Đã xác nhận" | "Chờ xác nhận";
  date: string;
  creator: string;
  invoiceLabel: string | null;
  recipientName: string | null;
  title: string;
  description: string;
};

function readThreeDigits(value: number, full = false): string {
  const digits = ["không", "một", "hai", "ba", "bốn", "năm", "sáu", "bảy", "tám", "chín"];
  const hundred = Math.floor(value / 100);
  const ten = Math.floor((value % 100) / 10);
  const unit = value % 10;
  const words: string[] = [];
  if (hundred || full) words.push(`${digits[hundred]} trăm`);
  if (ten > 1) {
    words.push(`${digits[ten]} mươi`);
    if (unit === 1) words.push("mốt");
    else if (unit === 4) words.push("tư");
    else if (unit === 5) words.push("lăm");
    else if (unit) words.push(digits[unit]);
  } else if (ten === 1) {
    words.push("mười");
    if (unit === 5) words.push("lăm");
    else if (unit) words.push(digits[unit]);
  } else if (unit) {
    if (hundred || full) words.push("lẻ");
    words.push(digits[unit]);
  }
  return words.join(" ");
}

function amountInVietnameseWords(value: number): string {
  const roundedAmount = Math.round(Math.abs(value));
  if (!roundedAmount) return "Không đồng";
  const groups = [
    { value: Math.floor(roundedAmount / 1_000_000_000), suffix: "tỷ" },
    { value: Math.floor((roundedAmount % 1_000_000_000) / 1_000_000), suffix: "triệu" },
    { value: Math.floor((roundedAmount % 1_000_000) / 1_000), suffix: "nghìn" },
    { value: roundedAmount % 1_000, suffix: "" },
  ];
  const words: string[] = [];
  let hasPrevious = false;
  for (const group of groups) {
    if (!group.value) continue;
    words.push(readThreeDigits(group.value, hasPrevious && group.value < 100));
    if (group.suffix) words.push(group.suffix);
    hasPrevious = true;
  }
  return `${words.join(" ")} đồng`;
}

function formatVoucherDate(value: string | Date): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Bangkok",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const part = (type: string) => parts.find(item => item.type === type)?.value ?? "";
  return `Ngày ${part("day")} tháng ${part("month")} năm ${part("year")}`;
}

function VoucherField({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-4 py-1.5 sm:grid-cols-[150px_minmax(0,1fr)]">
      <span className="text-sm text-[#5c6470]">{label}</span>
      <span className="break-words text-sm font-semibold text-[#242a32]">{children || "—"}</span>
    </div>
  );
}

export function FundTransactionViewDialog({
  transaction,
  onClose,
}: {
  transaction: FundTransactionViewData;
  onClose: () => void;
}) {
  const [orientation, setOrientation] = useState<"portrait" | "landscape">("portrait");
  const { data: locations = [] } = useLocations();
  const locationList = locations as Array<{
    id: string;
    name?: string | null;
    address?: string | null;
    phone?: string | null;
    logoUrl?: string | null;
    isMain?: boolean | null;
  }>;
  const voucherLocation = locationList.find(location => location.id === transaction.locationId)
    ?? locationList.find(location => location.isMain)
    ?? locationList[0];
  const amount = Number(transaction.amount) || 0;
  const isIncome = transaction.kind === "Nhập quỹ";
  const isTransfer = transaction.kind === "Chuyển quỹ";
  const title = transaction.kind === "Nhập quỹ"
    ? "PHIẾU NHẬP QUỸ"
    : transaction.kind === "Xuất quỹ"
      ? "PHIẾU XUẤT QUỸ"
      : "PHIẾU CHUYỂN QUỸ";
  const voucherFields = isTransfer
    ? [
        { label: "Từ quỹ", value: transaction.fund },
        { label: "Sang quỹ", value: transaction.destinationFund },
        { label: "Tên phiếu", value: transaction.title },
      ]
    : [
        { label: "Quỹ", value: transaction.fund },
        { label: "Tiêu đề", value: transaction.title },
        ...(transaction.invoiceLabel ? [{ label: "Hóa đơn liên quan", value: transaction.invoiceLabel }] : []),
        ...(transaction.recipientName
          ? [{ label: isIncome ? "Người nộp" : "Người nhận", value: transaction.recipientName }]
          : []),
        ...(transaction.description?.trim() && transaction.description.trim() !== transaction.title.trim()
          ? [{ label: "Mô tả", value: transaction.description.trim() }]
          : []),
      ];
  const signerTitles = isTransfer
    ? ["NGƯỜI LẬP PHIẾU", "THỦ QUỸ", "GIÁM ĐỐC"]
    : ["NGƯỜI LẬP PHIẾU", "THỦ QUỸ", "GIÁM ĐỐC", isIncome ? "NGƯỜI NỘP TIỀN" : "NGƯỜI NHẬN TIỀN"];

  return (
    <div
      className="fund-transactions-page fixed inset-0 z-[100] flex items-center justify-center bg-[#1e2838]/45 p-3 backdrop-blur-[2px] sm:p-5"
      onMouseDown={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-label={`Chi tiết ${title.toLocaleLowerCase("vi")}`}
        className="flex max-h-[94vh] w-full max-w-[920px] flex-col overflow-hidden rounded-xl border border-[#dfe2e6] bg-[#f3f4f5] shadow-[0_24px_80px_rgba(25,35,50,0.24)]"
      >
        <header className="fund-voucher-screen-only flex shrink-0 items-center justify-between border-b border-[#e1e3e6] bg-white px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[#f1f3f5] text-[#3e4652]">
              <Printer className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <h2 className="truncate text-sm font-bold text-[#252c36]">{title}</h2>
              <p className="mt-0.5 text-xs text-[#707987]">Số phiếu {transaction.voucherCode} · {transaction.status}</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Đóng"
            onClick={onClose}
            className="rounded-md p-2 text-[#7b8490] transition hover:bg-[#f1f2f4] hover:text-[#303846]"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-auto p-3 sm:p-6">
          <article
            id="fund-voucher-print-sheet"
            className="fund-voucher-paper mx-auto flex min-h-[680px] w-full max-w-[794px] flex-col bg-white px-6 py-7 text-[#17191d] shadow-[0_3px_16px_rgba(26,33,44,0.12)] sm:px-10 sm:py-9"
          >
            <div className="grid grid-cols-[82px_minmax(0,1fr)_110px] items-center gap-3 pb-3">
              <div className="flex h-[66px] w-[82px] items-center justify-center">
                {voucherLocation?.logoUrl ? (
                  <img
                    src={voucherLocation.logoUrl}
                    alt="Logo trung tâm"
                    className="max-h-[62px] max-w-[80px] object-contain grayscale"
                  />
                ) : null}
              </div>
              <div className="text-center">
                <p className="text-sm font-bold sm:text-base">{voucherLocation?.name || transaction.branch}</p>
                {voucherLocation?.address && <p className="mt-1 text-xs text-[#43464b]">{voucherLocation.address}</p>}
                {voucherLocation?.phone && <p className="mt-0.5 text-xs text-[#43464b]">Điện thoại: {voucherLocation.phone}</p>}
              </div>
              <div className="text-right text-[11px] text-[#454950]">
                <span className="block">Số phiếu:</span>
                <strong className="mt-1 block text-sm text-[#17191d]">{transaction.voucherCode}</strong>
              </div>
            </div>

            <div className="py-6 text-center">
              <h1 className="text-xl font-bold tracking-[0.04em] sm:text-2xl">{title}</h1>
              <p className="mt-2 text-sm text-[#42464d]">{formatVoucherDate(transaction.date)}</p>
            </div>

            <div className="flex-1 pt-5">
              <div className="space-y-2">
                {voucherFields.map(field => (
                  <VoucherField key={field.label} label={field.label}>{field.value}</VoucherField>
                ))}
              </div>
              <div className="mt-8 space-y-3">
                <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-4 sm:grid-cols-[150px_minmax(0,1fr)]">
                  <span className="text-sm text-[#5c6470]">Số tiền</span>
                  <span className="text-base font-bold tabular-nums text-[#17191d]">
                    {new Intl.NumberFormat("vi-VN").format(amount)} đồng
                  </span>
                </div>
                <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-4 sm:grid-cols-[150px_minmax(0,1fr)]">
                  <span className="text-sm text-[#5c6470]">Bằng chữ</span>
                  <span className="break-words text-sm font-medium italic text-[#242a32]">
                    {amountInVietnameseWords(amount)}
                  </span>
                </div>
              </div>
            </div>

            <p className="mt-8 text-right text-xs text-[#42464d]">
              {formatVoucherDate(new Date()).toLocaleLowerCase("vi")}
            </p>
            <div className={`fund-voucher-signatures mt-4 grid grid-cols-2 gap-5 text-center ${isTransfer ? "sm:grid-cols-3" : "sm:grid-cols-4"} sm:gap-3`}>
              {signerTitles.map(signerTitle => (
                <div key={signerTitle} className="min-h-[112px] text-[11px]">
                  <p className="font-bold">{signerTitle}</p>
                  <p className="mt-1 italic text-[#484b50]">(Ký và ghi rõ họ tên)</p>
                  <p className="mt-[58px] font-semibold">
                    {signerTitle === "NGƯỜI LẬP PHIẾU" ? transaction.creator :
                      signerTitle === "NGƯỜI NỘP TIỀN" || signerTitle === "NGƯỜI NHẬN TIỀN"
                        ? transaction.recipientName || "" : ""}
                  </p>
                </div>
              ))}
            </div>
          </article>
        </div>

        <footer className="fund-voucher-screen-only flex shrink-0 items-center justify-between gap-3 border-t border-[#e1e3e6] bg-white px-5 py-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <p className="text-xs text-[#737c88]">Bản in trắng đen · A4</p>
            <label className="flex items-center gap-2 text-xs font-medium text-[#4b5563]">
              Hướng in
              <select
                aria-label="Hướng in"
                value={orientation}
                onChange={event => setOrientation(event.target.value as "portrait" | "landscape")}
                className="h-9 rounded-md border border-[#d5d9de] bg-white px-2 text-sm text-[#354052] outline-none focus:border-[#7687b6]"
              >
                <option value="portrait">Dọc</option>
                <option value="landscape">Ngang</option>
              </select>
            </label>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button type="button" onClick={onClose} className="h-9 rounded-md border border-[#d5d9de] bg-white px-4 text-sm font-semibold text-[#4b5563] hover:bg-[#f5f6f7]">
              Đóng
            </button>
            <button type="button" onClick={() => window.print()} className="inline-flex h-9 items-center gap-2 rounded-md bg-[#27313f] px-4 text-sm font-semibold text-white hover:bg-[#151b24]">
              <Printer className="h-4 w-4" />
              In phiếu
            </button>
          </div>
        </footer>
      </section>

      <style>{`
        @page { size: A4 ${orientation}; margin: 10mm; }
        @media print {
          html, body { background: #fff !important; }
          body * { visibility: hidden !important; }
          #fund-voucher-print-sheet,
          #fund-voucher-print-sheet * { visibility: visible !important; }
          #fund-voucher-print-sheet {
            position: fixed !important;
            top: 0 !important;
            right: 0 !important;
            bottom: auto !important;
            left: 0 !important;
            width: auto !important;
            max-width: none !important;
            min-height: 0 !important;
            height: auto !important;
            display: block !important;
            margin: 0 !important;
            padding: 0 !important;
            overflow: visible !important;
            border: 0 !important;
            border-radius: 0 !important;
            box-shadow: none !important;
            background: #fff !important;
            color: #000 !important;
          }
          #fund-voucher-print-sheet * {
            color: #000 !important;
            border-color: transparent !important;
            box-shadow: none !important;
          }
          .fund-voucher-signatures { break-inside: avoid; }
          .fund-voucher-screen-only { display: none !important; }
        }
      `}</style>
    </div>
  );
}
