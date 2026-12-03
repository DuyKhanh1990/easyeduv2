export function calculateMatBaoTaxAmount(amount: number, taxRate: number): number {
  return taxRate > 0 ? Math.round((amount * taxRate) / 100) : 0;
}

export function mapMatBaoVatFields(amount: number, taxRate: number) {
  return {
    TSuat: taxRate,
    TThue: calculateMatBaoTaxAmount(amount, taxRate),
  };
}

export function mapMatBaoBuyerFields(buyerName: string) {
  return {
    NMua_Ten: "",
    NMua_HVTNMHang: buyerName,
  };
}
