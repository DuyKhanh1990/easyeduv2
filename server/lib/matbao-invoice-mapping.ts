import { isTuitionInvoiceItemCategory } from "../utils/tuition-wallet";

export function isCoursePackageType(packageType: string | null | undefined): boolean {
  const normalized = String(packageType ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();

  return normalized === "course" || normalized.includes("khoa");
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

export function getMatBaoInvoiceQuantity(
  packageType: string | null | undefined,
  quantity: number | null | undefined,
): number {
  return isCoursePackageType(packageType) ? 1 : quantity ?? 1;
}
