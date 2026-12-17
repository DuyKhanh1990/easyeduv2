import { describe, expect, it } from "vitest";
import {
  aggregateMissingInvoiceReferences,
  resolveImportedAdjustment,
} from "../client/src/pages/finance/components/externalInvoiceImportUtils";

describe("external invoice import reference summary", () => {
  it("groups the same missing reference across rows and keeps source row numbers", () => {
    const result = aggregateMissingInvoiceReferences([
      {
        rowNumber: 2,
        references: [
          { field: "Danh mục", value: "Học phí A" },
          { field: "Cơ sở", value: "Cơ sở mới" },
        ],
      },
      {
        rowNumber: 5,
        references: [{ field: "Danh mục", value: "  học phí a " }],
      },
      {
        rowNumber: 8,
        references: [{ field: "Lớp học", value: "Lớp mới" }],
      },
    ]);

    expect(result).toEqual([
      {
        field: "Cơ sở",
        value: "Cơ sở mới",
        count: 1,
        rows: [2],
        optional: false,
      },
      {
        field: "Danh mục",
        value: "Học phí A",
        count: 2,
        rows: [2, 5],
        optional: false,
      },
      {
        field: "Lớp học",
        value: "Lớp mới",
        count: 1,
        rows: [8],
        optional: true,
      },
    ]);
  });

  it("does not treat a direct numeric adjustment as a missing preset", () => {
    const result = resolveImportedAdjustment("900001", [], 1_000_000);

    expect(result.error).toBeUndefined();
    expect(result.unmatchedValues).toBeUndefined();
    expect(result.manualRows).toEqual([
      expect.objectContaining({ value: 900001, manualType: "direct" }),
    ]);
  });

  it("reports unmatched named adjustments without converting them into manual entries", () => {
    const result = resolveImportedAdjustment("Phụ thu lạ (200000)", [], 1_000_000);

    expect(result.unmatchedValues).toEqual(["Phụ thu lạ (200000)"]);
    expect(result.error).toContain("Phụ thu lạ (200000)");
    expect(result.manualRows).toBeUndefined();
  });
});
