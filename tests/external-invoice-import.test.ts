import { describe, expect, it } from "vitest";
import {
  aggregateMissingInvoiceReferences,
  resolveImportedAdjustment,
} from "../client/src/pages/finance/components/externalInvoiceImportUtils";

describe("external invoice import reference summary", () => {
  it("groups missing values by column and preserves exact source spelling", () => {
    const result = aggregateMissingInvoiceReferences([
      {
        references: [
          { field: "Danh mục thu", value: "Học phí A" },
          { field: "Cơ sở", value: "Cơ sở mới" },
        ],
      },
      {
        references: [
          { field: "Danh mục thu", value: "Học phí A" },
          { field: "Danh mục chi", value: "Học phí A" },
          { field: "Danh mục thu", value: "học phí a" },
        ],
      },
      {
        references: [{ field: "Lớp học", value: "Lớp mới" }],
      },
    ]);

    expect(result).toEqual([
      {
        field: "Cơ sở",
        values: ["Cơ sở mới"],
        optional: false,
      },
      {
        field: "Danh mục thu",
        values: ["Học phí A", "học phí a"],
        optional: false,
      },
      {
        field: "Danh mục chi",
        values: ["Học phí A"],
        optional: false,
      },
      {
        field: "Lớp học",
        values: ["Lớp mới"],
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
