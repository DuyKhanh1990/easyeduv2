import { describe, expect, it } from "vitest";
import {
  aggregateMissingInvoiceReferences,
  buildQuickAdjustmentDrafts,
  parseQuickAdjustment,
  resolveExternalInvoiceCategory,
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

  it("maps the two legacy invoice categories to their default system categories", () => {
    const categories = [
      { name: "Đặt cọc", type: "income" },
      { name: "Chuyển lớp", type: "income" },
    ];
    expect(resolveExternalInvoiceCategory("Ví thành viên", "Thu", categories)).toMatchObject({
      lookupName: "Đặt cọc",
      category: categories[0],
      matchCount: 1,
    });
    expect(resolveExternalInvoiceCategory("Phí chuyển lớp", "Thu", categories)).toMatchObject({
      lookupName: "Chuyển lớp",
      category: categories[1],
      matchCount: 1,
    });
    expect(resolveExternalInvoiceCategory("Ví thành viên", "Chi", categories).matchCount).toBe(0);
    expect(resolveExternalInvoiceCategory("Danh mục riêng", "Thu", categories).lookupName).toBe("Danh mục riêng");
  });

  it("allows an empty category without matching or creating a missing reference", () => {
    expect(resolveExternalInvoiceCategory("", "Thu", [{ name: "Học phí", type: "income" }])).toEqual({
      lookupName: "",
      category: null,
      matchCount: 0,
    });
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

  it("extracts a percentage from the name and fixed amounts from parenthetical values", () => {
    expect(parseQuickAdjustment("KM 10% (100000)")).toEqual({
      name: "KM 10%",
      valueAmount: "10",
      valueType: "percent",
    });
    expect(parseQuickAdjustment("Phụ thu B (200.000)")).toEqual({
      name: "Phụ thu B",
      valueAmount: "200000",
      valueType: "vnd",
    });
    expect(parseQuickAdjustment("Phụ thu chưa rõ")).toEqual({
      name: "Phụ thu chưa rõ",
      valueAmount: "",
      valueType: "",
    });
  });

  it("generates unique codes and leaves conflicting fixed amounts for review", () => {
    const drafts = buildQuickAdjustmentDrafts(
      ["Phụ thu B (200000)", "Phụ thu B (150000)", "Phụ thu C (50000)"],
      "surcharge",
      ["IMP-PT-PHUTHUB"],
    );

    expect(drafts).toHaveLength(2);
    expect(drafts[0]).toMatchObject({
      name: "Phụ thu B",
      code: "IMP-PT-PHUTHUB-2",
      valueAmount: "",
      valueType: "",
      needsReview: true,
      sourceLabels: ["Phụ thu B (200000)", "Phụ thu B (150000)"],
    });
    expect(drafts[1]).toMatchObject({
      name: "Phụ thu C",
      code: "IMP-PT-PHUTHUC",
      valueAmount: "50000",
      valueType: "vnd",
      needsReview: false,
    });
  });
});
