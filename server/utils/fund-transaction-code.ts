export function getFundTransactionPrefix(kind: string): "NQ" | "XQ" | "CQ" {
  if (kind === "Nhập quỹ") return "NQ";
  if (kind === "Xuất quỹ") return "XQ";
  if (kind === "Chuyển quỹ") return "CQ";
  throw new Error("Loại phiếu quỹ không hợp lệ.");
}
