export type EInvoiceSendBlockReason = "already_draft" | "already_published";

export function getEInvoiceSendBlockReason(
  status: string | null | undefined,
  isPublish: boolean,
): EInvoiceSendBlockReason | null {
  if (status === "published") return "already_published";
  if (!isPublish && status === "draft") return "already_draft";
  return null;
}

export function canSendEInvoice(
  status: string | null | undefined,
  isPublish: boolean,
): boolean {
  return getEInvoiceSendBlockReason(status, isPublish) === null;
}
