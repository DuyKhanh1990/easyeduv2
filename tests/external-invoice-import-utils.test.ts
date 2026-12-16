import { describe, expect, it } from "vitest";
import {
  mapInvoiceStatus,
  mapInvoiceType,
  normalizeImportText,
  parseImportDate,
  parseImportMoney,
  resolveImportedAdjustment,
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
});
