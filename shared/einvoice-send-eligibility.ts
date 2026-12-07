export type EInvoiceSendBlockReason = "already_published";

export function getEInvoiceSendBlockReason(
  status: string | null | undefined,
  _isPublish: boolean,
): EInvoiceSendBlockReason | null {
  if (status === "published") return "already_published";
  return null;
}

export function canSendEInvoice(
  status: string | null | undefined,
  isPublish: boolean,
): boolean {
  return getEInvoiceSendBlockReason(status, isPublish) === null;
}
