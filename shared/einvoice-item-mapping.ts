function normalizeTuitionCategory(category: unknown): string {
  return String(category ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[đĐ]/g, "d")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

const TUITION_INVOICE_ITEM_CATEGORIES = new Set([
  "Học phí",
  "Học phí theo đăng ký",
].map(normalizeTuitionCategory));

export function isTuitionInvoiceItemCategory(category: unknown): boolean {
  return TUITION_INVOICE_ITEM_CATEGORIES.has(normalizeTuitionCategory(category));
}

export function getMatBaoInvoiceItemName(
  category: string | null | undefined,
  originalName: string,
  note: string | null | undefined,
  useNoteForTuition: boolean,
): string {
  const noteText = String(note ?? "");
  return useNoteForTuition && isTuitionInvoiceItemCategory(category) && noteText.trim().length > 0
    ? noteText
    : originalName;
}

export function getMatBaoInvoiceNote(
  note: string | null | undefined,
  description: string | null | undefined,
): string | null | undefined {
  return note?.trim() ? note : description;
}

export function getMatBaoInvoiceSourceName(
  category: string | null | undefined,
  storedName: string,
  currentPackageName: string | null | undefined,
): string {
  return isTuitionInvoiceItemCategory(category) && String(currentPackageName ?? "").trim()
    ? String(currentPackageName)
    : storedName;
}

export function isCoursePackageType(packageType: string | null | undefined): boolean {
  const normalized = String(packageType ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();

  return normalized === "course" || normalized.includes("khoa");
}

export function getMatBaoInvoiceQuantity(
  packageType: string | null | undefined,
  quantity: number | null | undefined,
): number {
  return isCoursePackageType(packageType) ? 1 : quantity ?? 1;
}
