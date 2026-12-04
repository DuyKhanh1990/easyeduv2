export type FundTransactionStatus = "pending" | "confirmed";

export function getProjectedFundBalanceCents(
  balanceWithoutTransactionCents: number,
  kind: string,
  amountCents: number,
  targetStatus: FundTransactionStatus,
): number {
  if (targetStatus === "pending") return balanceWithoutTransactionCents;
  const signedAmountCents = kind === "Nhập quỹ" ? amountCents : -amountCents;
  return balanceWithoutTransactionCents + signedAmountCents;
}
