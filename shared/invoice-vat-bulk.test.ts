import { describe, expect, it } from "vitest";
import { applyBulkInvoiceVatToAllItems, getInvoiceVatBulkSkipReason } from "./invoice-vat-bulk";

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

describe("applyBulkInvoiceVatToAllItems", () => {
  it("applies one VAT rate to all item categories in an invoice", () => {
    const updated = applyBulkInvoiceVatToAllItems([
      { category: "Học phí", subtotal: "100000" },
      { category: "Phụ thu", subtotal: "50000" },
      { category: "Kho", subtotal: "25000" },
    ], 5);

    expect(updated.map((item) => item.category)).toEqual(["Học phí", "Phụ thu", "Kho"]);
    expect(updated.map((item) => item.vatRate)).toEqual([5, 5, 5]);
    expect(updated.map((item) => item.vatAmount)).toEqual(["5000.00", "2500.00", "1250.00"]);
  });
});
