export type FundTransactionStatus = "pending" | "confirmed";

export function getProjectedFundBalanceCents(
  balanceWithoutTransactionCents: number,
  kind: string,
  amountCents: number,
  targetStatus: FundTransactionStatus,
  position: "source" | "destination" = "source",
): number {
  if (targetStatus === "pending") return balanceWithoutTransactionCents;
  if (kind === "Chuyển quỹ" && position === "destination") {
    return balanceWithoutTransactionCents + amountCents;
  }
  const signedAmountCents = kind === "Nhập quỹ" ? amountCents : -amountCents;
  return balanceWithoutTransactionCents + signedAmountCents;
}
