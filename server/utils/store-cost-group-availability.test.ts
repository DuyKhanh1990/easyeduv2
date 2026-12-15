import { describe, expect, it } from "vitest";
import { reconcileCostGroupAvailability } from "./store-cost-group-availability";

function group(
  costPrice: string | null,
  groupStock: number,
  availableStock: number,
  productId = "product-1",
) {
  return {
    id: productId,
    productId,
    code: "IELTSCAM12",
    cost_price: costPrice,
    groupStock,
    availableStock,
  };
}

describe("reconcileCostGroupAvailability", () => {
  it("hides cost groups when the stock ledger says nothing is available", () => {
    const result = reconcileCostGroupAvailability([
      group("21000", 7, 0),
    ]);

    expect(result).toEqual([]);
  });

  it("preserves price groups when their total matches canonical availability", () => {
    const result = reconcileCostGroupAvailability([
      group("21000", 3, 5),
      group("25000", 2, 5),
    ]);

    expect(result.map(({ cost_price, stock, isUnallocated }) => ({
      cost_price,
      stock,
      isUnallocated,
    }))).toEqual([
      { cost_price: "21000", stock: 3, isUnallocated: false },
      { cost_price: "25000", stock: 2, isUnallocated: false },
    ]);
  });

  it("shows only the canonical quantity as unallocated when cost groups overstate stock", () => {
    const result = reconcileCostGroupAvailability([
      group("21000", 7, 2),
      group("25000", 3, 2),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      cost_price: null,
      stock: 2,
      actualStock: 2,
      isUnallocated: true,
    });
  });

  it("keeps known groups and adds an unallocated row for unmatched stock", () => {
    const result = reconcileCostGroupAvailability([
      group("21000", 2, 5),
    ]);

    expect(result.map(({ cost_price, stock, isUnallocated }) => ({
      cost_price,
      stock,
      isUnallocated,
    }))).toEqual([
      { cost_price: "21000", stock: 2, isUnallocated: false },
      { cost_price: null, stock: 3, isUnallocated: true },
    ]);
  });

  it("returns available stock as unallocated when no priced group exists", () => {
    const result = reconcileCostGroupAvailability([
      group(null, 0, 4),
    ]);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      cost_price: null,
      stock: 4,
      isUnallocated: true,
    });
  });
});
