import { describe, expect, it } from "vitest";
import {
  mapInvoiceStatus,
  mapInvoiceType,
  normalizeImportText,
  parseImportDate,
  parseImportMoney,
  resolveImportedAdjustment,
  resolveImportedAdjustmentsForNetTotal,
} from "../client/src/pages/finance/components/externalInvoiceImportUtils";

describe("external invoice import mapping", () => {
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
      1_000_000,
    );

    expect(result.amount).toBe(100_000);
    expect(result.keys).toEqual(["promo-1"]);
    expect(result.warning).toContain("900001");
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
});
