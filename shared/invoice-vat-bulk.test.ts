import { describe, expect, it } from "vitest";
import {
  getInvoiceVatBulkSkipReason,
  invoiceItemMatchesVatBulkGroups,
  splitEmbeddedInvoiceSurcharge,
} from "./invoice-vat-bulk";

describe("getInvoiceVatBulkSkipReason", () => {
  it("allows only invoices whose own status is unpaid", () => {
    expect(getInvoiceVatBulkSkipReason("unpaid")).toBeNull();
    expect(getInvoiceVatBulkSkipReason("debt")).toBe("not_unpaid");
    expect(getInvoiceVatBulkSkipReason("partial")).toBe("not_unpaid");
  });

  it("skips paid, confirmed, cancelled, and all other statuses", () => {
    for (const status of ["paid", "confirmed"]) {
      expect(getInvoiceVatBulkSkipReason(status)).toBe("paid_or_confirmed");
    }
    expect(getInvoiceVatBulkSkipReason("cancelled")).toBe("cancelled");
    expect(getInvoiceVatBulkSkipReason("draft")).toBe("not_unpaid");
  });
});

describe("invoiceItemMatchesVatBulkGroups", () => {
  it("matches tuition rows and does not change other categories by default", () => {
    expect(invoiceItemMatchesVatBulkGroups({ category: "Học phí" }, ["tuition"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups({ category: "Sách" }, ["tuition"])).toBe(false);
    expect(invoiceItemMatchesVatBulkGroups(
      { category: null },
      ["tuition"],
      { fallbackCategory: "Học phí" },
    )).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups(
      { category: "Phụ thu" },
      ["tuition"],
      { fallbackCategory: "Học phí" },
    )).toBe(false);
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

describe("splitEmbeddedInvoiceSurcharge", () => {
  it("turns a legacy embedded surcharge into a separate row without changing subtotal or VAT", () => {
    const split = splitEmbeddedInvoiceSurcharge({
      id: "legacy-row",
      invoiceId: "invoice-1",
      category: null,
      packageId: "package-1",
      packageName: "Toán 3",
      packageType: "khoá",
      unitPrice: "100000",
      quantity: 4,
      promotionKeys: ["promo-1"],
      manualPromotionRows: [],
      surchargeKeys: ["surcharge-1"],
      promotionAmount: "80000",
      surchargeAmount: "50000",
      subtotal: "370000",
      vatRate: 10,
      vatAmount: "37000",
      sortOrder: 0,
    }, {
      fallbackCategory: "Học phí",
      surchargeName: "Giấy thi",
      surchargeSortOrder: 1,
    });

    expect(split).not.toBeNull();
    expect(split?.tuitionItem).toMatchObject({
      category: "Học phí",
      subtotal: "320000.00",
      surchargeAmount: "0",
      surchargeKeys: [],
      vatAmount: "32000.00",
    });
    expect(split?.surchargeItem).toMatchObject({
      category: "Phụ thu",
      packageName: "Giấy thi",
      unitPrice: "50000.00",
      subtotal: "50000.00",
      surchargeKeys: ["surcharge-1"],
      vatAmount: "5000.00",
      sortOrder: 1,
    });
    expect(invoiceItemMatchesVatBulkGroups(split!.tuitionItem, ["tuition"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups(split!.tuitionItem, ["promotion"])).toBe(true);
    expect(invoiceItemMatchesVatBulkGroups(split!.surchargeItem, ["surcharge"])).toBe(true);
    expect(32000 + 5000).toBe(37000);
    expect(320000 + 50000).toBe(370000);
  });

  it("leaves rows without an embedded surcharge unchanged", () => {
    expect(splitEmbeddedInvoiceSurcharge({
      id: "row",
      category: "Học phí",
      surchargeAmount: "0",
      subtotal: "100",
      vatRate: 10,
      vatAmount: "10",
    }, {
      fallbackCategory: "Học phí",
      surchargeName: "Phụ thu",
      surchargeSortOrder: 1,
    })).toBeNull();
  });
});
