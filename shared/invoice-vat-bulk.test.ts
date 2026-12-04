import { describe, expect, it } from "vitest";
import { getInvoiceVatBulkSkipReason, invoiceItemMatchesVatBulkGroups } from "./invoice-vat-bulk";

describe("getInvoiceVatBulkSkipReason", () => {
  it("allows stale partial status only when nothing has actually been paid", () => {
    expect(getInvoiceVatBulkSkipReason({
      status: "partial",
      paidAmount: 0,
      scheduleStatuses: ["unpaid"],
    })).toBeNull();
  });

  it("skips invoices with a paid amount or paid installment", () => {
    expect(getInvoiceVatBulkSkipReason({
      status: "partial",
      paidAmount: 10,
      scheduleStatuses: ["unpaid"],
    })).toBe("partially_paid");
    expect(getInvoiceVatBulkSkipReason({
      status: "unpaid",
      paidAmount: 0,
      scheduleStatuses: ["confirmed"],
    })).toBe("paid_installment");
  });

  it("skips paid, confirmed, cancelled, and unsupported statuses", () => {
    for (const status of ["paid", "confirmed"]) {
      expect(getInvoiceVatBulkSkipReason({ status, paidAmount: 0, scheduleStatuses: [] }))
        .toBe("paid_or_confirmed");
    }
    expect(getInvoiceVatBulkSkipReason({
      status: "cancelled",
      paidAmount: 0,
      scheduleStatuses: [],
    })).toBe("cancelled");
    expect(getInvoiceVatBulkSkipReason({
      status: "draft",
      paidAmount: 0,
      scheduleStatuses: [],
    })).toBe("unsupported_status");
  });
});

describe("invoiceItemMatchesVatBulkGroups", () => {
  it("matches tuition rows and does not change other categories by default", () => {
    expect(invoiceItemMatchesVatBulkGroups({ category: "Học phí" }, ["tuition"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups({ category: "Sách" }, ["tuition"])).toBe(false);
  });

  it("matches promotion rows by saved amount, selected keys, or manual rows", () => {
    expect(invoiceItemMatchesVatBulkGroups({ promotionAmount: "100", category: "Học phí" }, ["promotion"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups({ promotionKeys: ["promo-1"] }, ["promotion"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups({ manualPromotionRows: [{ value: 5 }] }, ["promotion"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups({ category: "Học phí" }, ["promotion"])).toBe(false);
    expect(invoiceItemMatchesVatBulkGroups({ category: "Khuyến mãi" }, ["promotion"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups({ category: "Khuyến mãi" }, ["other"])).toBe(false);
    expect(invoiceItemMatchesVatBulkGroups(
      { category: "Học phí", subtotal: "100" },
      ["promotion"],
      { invoiceWidePromotionActive: true },
    )).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups(
      { category: "Phụ thu", subtotal: "100" },
      ["promotion"],
      { invoiceWidePromotionActive: true },
    )).toBe(false);
  });

  it("matches only standalone surcharge category rows", () => {
    expect(invoiceItemMatchesVatBulkGroups({ category: "Phụ thu" }, ["surcharge"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups({ category: "Học phí" }, ["surcharge"])).toBe(false);
  });

  it("matches warehouse and other categories without overlapping special categories", () => {
    expect(invoiceItemMatchesVatBulkGroups({ category: "Kho" }, ["warehouse"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups({ packageType: "Kho" }, ["warehouse"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups({ category: "Khóa học", storeProductId: "p1" }, ["warehouse"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups({ category: "Sách" }, ["other"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups({ category: "Kho" }, ["other"])).toBe(false);
    expect(invoiceItemMatchesVatBulkGroups({ category: "Học phí" }, ["other"])).toBe(false);
  });

  it("applies the union of selected groups once per row", () => {
    const row = { category: "Học phí", promotionAmount: "10" };
    expect(invoiceItemMatchesVatBulkGroups(row, ["tuition", "promotion"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups(row, [])).toBe(false);
  });
});
