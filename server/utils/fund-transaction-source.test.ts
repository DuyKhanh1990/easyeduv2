import { describe, expect, it } from "vitest";
import { buildFundTransactionCopy, deriveFundTransactionAmount } from "./fund-transaction-source";

describe("deriveFundTransactionAmount", () => {
  it("uses the full total for a paid standalone invoice", () => {
    expect(deriveFundTransactionAmount({
      invoice: {
        id: "invoice-1",
        type: "Thu",
        status: "paid",
        grandTotal: "4500000.00",
        hasSchedules: false,
      },
      requestedInvoiceId: "invoice-1",
      expectedInvoiceType: "Thu",
      requestedScheduleId: null,
    })).toBe("4500000.00");
  });

  it("uses only the selected paid installment, not the parent invoice total", () => {
    expect(deriveFundTransactionAmount({
      invoice: {
        id: "invoice-2",
        type: "Thu",
        status: "partial",
        grandTotal: "5000000.00",
        hasSchedules: true,
      },
      requestedInvoiceId: "invoice-2",
      expectedInvoiceType: "Thu",
      requestedScheduleId: "schedule-2",
      schedule: {
        id: "schedule-2",
        invoiceId: "invoice-2",
        status: "confirmed",
        amount: "800000.00",
      },
    })).toBe("800000.00");
  });

  it("rejects selecting a multi-installment parent as a standalone invoice", () => {
    expect(() => deriveFundTransactionAmount({
      invoice: {
        id: "invoice-2",
        type: "Thu",
        status: "paid",
        grandTotal: "5000000.00",
        hasSchedules: true,
      },
      requestedInvoiceId: "invoice-2",
      expectedInvoiceType: "Thu",
      requestedScheduleId: null,
    })).toThrow("Hóa đơn có nhiều đợt");
  });

  it("rejects unpaid installments and schedules from another invoice", () => {
    const invoice = {
      id: "invoice-2",
      type: "Thu",
      status: "partial",
      grandTotal: "5000000.00",
      hasSchedules: true,
    };

    expect(() => deriveFundTransactionAmount({
      invoice,
      requestedInvoiceId: "invoice-2",
      expectedInvoiceType: "Thu",
      requestedScheduleId: "schedule-2",
      schedule: {
        id: "schedule-2",
        invoiceId: "invoice-2",
        status: "unpaid",
        amount: "800000.00",
      },
    })).toThrow("đã thanh toán hoặc đã xác nhận");

    expect(() => deriveFundTransactionAmount({
      invoice,
      requestedInvoiceId: "invoice-2",
      expectedInvoiceType: "Thu",
      requestedScheduleId: "schedule-3",
      schedule: {
        id: "schedule-3",
        invoiceId: "invoice-other",
        status: "paid",
        amount: "800000.00",
      },
    })).toThrow("không thuộc hóa đơn");
  });

  it("rejects mismatched types and non-positive amounts", () => {
    expect(() => deriveFundTransactionAmount({
      invoice: {
        id: "invoice-3",
        type: "Chi",
        status: "paid",
        grandTotal: "250000.00",
        hasSchedules: false,
      },
      requestedInvoiceId: "invoice-3",
      expectedInvoiceType: "Thu",
      requestedScheduleId: null,
    })).toThrow("khớp với loại phiếu quỹ");

    expect(() => deriveFundTransactionAmount({
      invoice: {
        id: "invoice-4",
        type: "Thu",
        status: "confirmed",
        grandTotal: "0",
        hasSchedules: false,
      },
      requestedInvoiceId: "invoice-4",
      expectedInvoiceType: "Thu",
      requestedScheduleId: null,
    })).toThrow("Số tiền");
  });
});

describe("buildFundTransactionCopy", () => {
  it("includes the installment label and uses the same copy for title and description", () => {
    expect(buildFundTransactionCopy("Nhập quỹ", "Thu", "PT-132", "ĐỢT 2")).toEqual({
      title: "Nhập quỹ từ hóa đơn phiếu thu: PT-132 - ĐỢT 2",
      description: "Nhập quỹ từ hóa đơn phiếu thu: PT-132 - ĐỢT 2",
    });
  });
});
