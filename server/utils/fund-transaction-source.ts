export type FundInvoiceForAmount = {
  id: string;
  type: string;
  status: string;
  grandTotal: string | null;
  hasSchedules: boolean;
};

export type FundScheduleForAmount = {
  id: string;
  invoiceId: string;
  status: string;
  amount: string | null;
};

export function deriveFundTransactionAmount(input: {
  invoice: FundInvoiceForAmount;
  requestedInvoiceId: string;
  expectedInvoiceType: string;
  requestedScheduleId: string | null;
  schedule?: FundScheduleForAmount | null;
}): string {
  const { invoice, requestedInvoiceId, expectedInvoiceType, requestedScheduleId, schedule } = input;
  if (invoice.id !== requestedInvoiceId) {
    throw new Error("Hóa đơn liên quan không hợp lệ.");
  }
  if (invoice.type !== expectedInvoiceType) {
    throw new Error("Loại hóa đơn phải khớp với loại phiếu quỹ.");
  }

  let sourceAmount: string | null;
  if (requestedScheduleId) {
    if (!schedule || schedule.id !== requestedScheduleId || schedule.invoiceId !== invoice.id) {
      throw new Error("Đợt thanh toán không thuộc hóa đơn đã chọn.");
    }
    if (!isPaidStatus(schedule.status)) {
      throw new Error("Chỉ được chọn đợt đã thanh toán hoặc đã xác nhận.");
    }
    sourceAmount = schedule.amount;
  } else {
    if (!isPaidStatus(invoice.status)) {
      throw new Error("Chỉ được chọn hóa đơn đã thanh toán hoặc đã xác nhận.");
    }
    if (invoice.hasSchedules) {
      throw new Error("Hóa đơn có nhiều đợt; vui lòng chọn đúng đợt thanh toán.");
    }
    sourceAmount = invoice.grandTotal;
  }

  const amount = Number(sourceAmount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error("Số tiền từ hóa đơn liên quan không hợp lệ.");
  }
  return amount.toFixed(2);
}

export function buildFundTransactionCopy(
  kind: "Nhập quỹ" | "Xuất quỹ",
  invoiceType: "Thu" | "Chi",
  invoiceCode: string,
  scheduleLabel?: string | null,
): { title: string; description: string } {
  const invoiceCodeText = invoiceCode.trim() || "Hóa đơn";
  const kindLabel = invoiceType === "Thu" ? "thu" : "chi";
  const title = `${kind} từ hóa đơn phiếu ${kindLabel}: ${invoiceCodeText}${scheduleLabel ? ` - ${scheduleLabel}` : ""}`;
  return { title, description: title };
}

function isPaidStatus(status: string): boolean {
  return status === "paid" || status === "confirmed";
}
