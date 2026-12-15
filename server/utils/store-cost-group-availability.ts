export interface CostGroupAvailabilityInput {
  productId: string;
  cost_price: string | number | null;
  groupStock: string | number | null;
  availableStock: string | number | null;
  [key: string]: unknown;
}

export type CostGroupAvailabilityOutput<T extends CostGroupAvailabilityInput> =
  Omit<T, "groupStock" | "availableStock"> & {
    cost_price: string | number | null;
    stock: number;
    actualStock: number;
    isUnallocated: boolean;
  };

function toNonNegativeInteger(value: string | number | null): number {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? Math.max(0, Math.trunc(parsed)) : 0;
}

export function reconcileCostGroupAvailability<T extends CostGroupAvailabilityInput>(
  rows: T[],
): CostGroupAvailabilityOutput<T>[] {
  const byProduct = new Map<string, T[]>();
  for (const row of rows) {
    const productRows = byProduct.get(row.productId) ?? [];
    productRows.push(row);
    byProduct.set(row.productId, productRows);
  }

  const result: CostGroupAvailabilityOutput<T>[] = [];
  for (const [productId, productRows] of byProduct) {
    const availableStock = toNonNegativeInteger(productRows[0].availableStock);
    if (availableStock === 0) continue;

    const knownGroups = productRows.filter((row) =>
      row.cost_price !== null && toNonNegativeInteger(row.groupStock) > 0
    );
    const groupedStock = knownGroups.reduce(
      (sum, row) => sum + toNonNegativeInteger(row.groupStock),
      0,
    );

    if (groupedStock > availableStock) {
      result.push(makeUnallocatedRow(productRows[0], availableStock));
      continue;
    }

    for (const row of knownGroups) {
      result.push({
        ...withoutInternalFields(row),
        stock: toNonNegativeInteger(row.groupStock),
        actualStock: toNonNegativeInteger(row.groupStock),
        isUnallocated: false,
      } as CostGroupAvailabilityOutput<T>);
    }

    const unallocatedStock = availableStock - groupedStock;
    if (unallocatedStock > 0) {
      result.push(makeUnallocatedRow(productRows[0], unallocatedStock));
    }
  }

  return result;
}

function withoutInternalFields<T extends CostGroupAvailabilityInput>(
  row: T,
): Omit<T, "groupStock" | "availableStock"> {
  const { groupStock: _groupStock, availableStock: _availableStock, ...publicFields } = row;
  return publicFields;
}

function makeUnallocatedRow<T extends CostGroupAvailabilityInput>(
  row: T,
  stock: number,
): CostGroupAvailabilityOutput<T> {
  return {
    ...withoutInternalFields(row),
    cost_price: null,
    stock,
    actualStock: stock,
    isUnallocated: true,
  } as CostGroupAvailabilityOutput<T>;
}
