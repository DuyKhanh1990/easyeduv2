import { describe, expect, it } from "vitest";
import {
  createExternalInvoiceLookupBatches,
  mapInvoiceStatus,
  mapInvoiceType,
  normalizeImportText,
  calculateImportedInvoiceAllocation,
  parseImportDate,
  parseImportMoney,
  resolveImportedAdjustment,
  resolveImportedAdjustmentsForNetTotal,
} from "../client/src/pages/finance/components/externalInvoiceImportUtils";

describe("external invoice import mapping", () => {
  it("splits large lookup lists into batches without losing or reordering codes", () => {
    const people = Array.from({ length: 1_001 }, (_, index) => `P-${index}`);
    const invoices = Array.from({ length: 2_705 }, (_, index) => `I-${index}`);
    const batches = createExternalInvoiceLookupBatches(people, invoices);

    expect(batches.map(batch => [batch.personCodes.length, batch.invoiceCodes.length])).toEqual([
      [1_000, 1_000],
      [1, 1_000],
      [0, 705],
    ]);
    expect(batches.flatMap(batch => batch.personCodes)).toEqual(people);
    expect(batches.flatMap(batch => batch.invoiceCodes)).toEqual(invoices);
  });

  it("normalizes Vietnamese labels and maps receipt types/statuses", () => {
    expect(normalizeImportText("Phiếu chi")).toBe("phieuchi");
    expect(mapInvoiceType("Phiếu thu")).toBe("Thu");
    expect(mapInvoiceType("Phiếu chi")).toBe("Chi");
    expect(mapInvoiceStatus("Đã xác nhận")).toBe("confirmed");
  });

  it("parses VND amounts and Vietnamese local timestamps", () => {
    expect(parseImportMoney("3.000.000")).toBe(3_000_000);
    expect(parseImportDate("2026-12-08 16:00")).toBe("2026-12-08T16:00:00+07:00");
    expect(parseImportDate("08/12/2026")).toBe("2026-12-08T00:00:00+07:00");
  });

  it("matches configured adjustment names and keeps source amounts", () => {
    const result = resolveImportedAdjustment(
      "KM 10% (100000), 900001",
      [{ id: "promo-1", name: "KM 10%", valueType: "percent", valueAmount: "10" }],
      2_000_000,
    );

    expect(result.amount).toBe(1_000_001);
    expect(result.keys).toEqual([]);
    expect(result.manualRows).toEqual([{
      id: "manual-adjustment-1",
      name: "KM 10%",
      valueType: "amount",
      value: 100_000,
      manualType: "named",
    }, {
      id: "manual-adjustment-2",
      name: "Nhập tay",
      valueType: "amount",
      value: 900_001,
      manualType: "direct",
    }]);
    expect(result.warning).toContain("số tiền ghi trực tiếp");
  });

  it("sums multiple configured entries and separate manual amounts", () => {
    const result = resolveImportedAdjustment(
      "Phu thu B (200000), Phu thu A (100000); 900001",
      [
        { id: "surcharge-a", name: "Phu thu A", valueType: "vnd", valueAmount: "100000" },
        { id: "surcharge-b", name: "Phu thu B", valueType: "vnd", valueAmount: "200000" },
      ],
      1_000_000,
    );

    expect(result.amount).toBe(1_200_001);
    expect(result.keys).toEqual(["surcharge-b", "surcharge-a"]);
    expect(result.manualRows?.map(row => [row.name, row.value, row.manualType])).toEqual([["Nhập tay", 900_001, "direct"]]);
  });

  it("keeps quantity-style preset entries linked to their configured option", () => {
    const result = resolveImportedAdjustment(
      "Quà tặng 02 (1)",
      [{ id: "gift-2", name: "Quà tặng 02", valueType: "vnd", valueAmount: "25000" }],
      100_000,
    );

    expect(result.amount).toBe(25_000);
    expect(result.keys).toEqual(["gift-2"]);
    expect(result.manualRows).toEqual([]);
  });

  it("keeps explicit per-entry prices for repeated configured packages", () => {
    const result = resolveImportedAdjustment(
      "Phu thu B (200000), Phu thu B (150000)，Phu thu A (100000)",
      [
        { id: "surcharge-a", name: "Phu thu A", valueType: "vnd", valueAmount: "100000" },
        { id: "surcharge-b", name: "Phu thu B", valueType: "vnd", valueAmount: "200000" },
      ],
      1_000_000,
    );

    expect(result.amount).toBe(450_000);
    expect(result.keys).toEqual(["surcharge-b", "surcharge-a"]);
    expect(result.manualRows?.map(row => [row.name, row.value, row.manualType])).toEqual([["Phu thu B", 150_000, "named"]]);
  });

  it("uses configured surcharge value for quantity-style source cells", () => {
    const result = resolveImportedAdjustment(
      "Quà tặng 02 (1)",
      [{ id: "surcharge-1", name: "Quà tặng 02", valueType: "vnd", valueAmount: "25000" }],
      100_000,
    );

    expect(result.amount).toBe(25_000);
    expect(result.keys).toEqual(["surcharge-1"]);
  });

  it("does not silently accept a named adjustment without a configured match", () => {
    const result = resolveImportedAdjustment("Khuyến mại cũ (50000)", [], 100_000);
    expect(result.error).toContain("Không đối chiếu được cấu hình");
  });

  it("keeps the source amount as the final total after discount and surcharge", () => {
    const result = resolveImportedAdjustmentsForNetTotal(
      1_000_000,
      "Giảm 200000",
      [{ id: "promo-1", name: "Giảm", valueType: "vnd", valueAmount: "200000" }],
      "Phụ thu (100000)",
      [{ id: "surcharge-1", name: "Phụ thu", valueType: "vnd", valueAmount: "100000" }],
    );

    expect(result.baseAmount).toBe(1_100_000);
    expect(result.promotion.amount).toBe(200_000);
    expect(result.surcharge.amount).toBe(100_000);
    expect(result.baseAmount - result.promotion.amount + result.surcharge.amount).toBe(1_000_000);
  });

  it("resolves percentage adjustments against the pre-adjustment base", () => {
    const result = resolveImportedAdjustmentsForNetTotal(
      900,
      "Discount",
      [{ id: "promo-percent", name: "Discount", valueType: "percent", valueAmount: "10" }],
      "",
      [],
    );

    expect(result.baseAmount).toBe(1_000);
    expect(result.promotion.amount).toBe(100);
    expect(result.baseAmount - result.promotion.amount + result.surcharge.amount).toBe(900);
  });

  it("stores direct surcharge entries as unit-price lines without adding them twice", () => {
    const allocation = calculateImportedInvoiceAllocation(
      3_000_000,
      1_000_000,
      200_000,
      [900_001, 150_000],
    );

    expect(allocation.totalAmount).toBe(3_800_000);
    expect(allocation.mainItemAmount).toBe(2_749_999);
    expect(
      allocation.mainItemAmount - 1_000_000 + 200_000 + 900_001 + 150_000,
    ).toBe(3_000_000);
    expect(allocation.error).toBeUndefined();
  });
});
