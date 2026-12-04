import { describe, expect, it } from "vitest";
import {
  getMatBaoInvoiceItemName,
  getMatBaoInvoiceNote,
  getMatBaoInvoiceQuantity,
  getMatBaoInvoiceSourceName,
  isCoursePackageType,
} from "./matbao-invoice-mapping";
import {
  calculateMatBaoTaxAmount,
  mapMatBaoBuyerFields,
  mapMatBaoVatFields,
  resolveMatBaoTaxAmount,
} from "./matbao-vat";

describe("Mắt Bão invoice quantity mapping", () => {
  it.each(["khoá", "khóa", "KHOA", "course", "theo khóa"])(
    "recognizes course package type %s",
    (packageType) => {
      expect(isCoursePackageType(packageType)).toBe(true);
      expect(getMatBaoInvoiceQuantity(packageType, 5)).toBe(1);
    },
  );

  it("keeps the actual quantity for per-session and non-course items", () => {
    expect(getMatBaoInvoiceQuantity("buổi", 5)).toBe(5);
    expect(getMatBaoInvoiceQuantity("Kho", 5)).toBe(5);
    expect(getMatBaoInvoiceQuantity(null, 5)).toBe(5);
  });
});

describe("Mắt Bão invoice item name mapping", () => {
  it("prefers note and falls back to description when note is empty", () => {
    const note = "Ghi chú hiện tại";
    const description = "Mô tả cũ";

    expect(getMatBaoInvoiceNote(note, description)).toBe(note);
    expect(getMatBaoInvoiceNote("   ", description)).toBe(description);
    expect(getMatBaoInvoiceNote(null, description)).toBe(description);
  });

  it("uses a legacy description as the tuition item name when selected", () => {
    const description = "Gói học phí theo ghi chú cũ";
    const resolvedNote = getMatBaoInvoiceNote("", description);

    expect(getMatBaoInvoiceItemName("Học phí", "Tên gói", resolvedNote, true))
      .toBe(description);
  });

  it("uses the current fee-package name for tuition and falls back to the saved name", () => {
    const currentName = "HỌC PHÍ PET 1 (TỪ 01/12/2026 ĐẾN 31/01/2027)";

    expect(getMatBaoInvoiceSourceName("Học phí", "PET 1", currentName)).toBe(currentName);
    expect(getMatBaoInvoiceSourceName("Học phí", "PET 1", null)).toBe("PET 1");
    expect(getMatBaoInvoiceSourceName("Phụ thu", "Phí tài liệu", currentName)).toBe("Phí tài liệu");
  });

  it("uses the note only for tuition items when explicitly selected", () => {
    const note = "Học phí từ ngày 02/12, Lớp PET 1.2, Gói học phí: PET 1";
    const sourceName = getMatBaoInvoiceSourceName("HỌC PHÍ", "PET 1", "Gói học hiện tại");
    expect(getMatBaoInvoiceItemName("HỌC PHÍ", sourceName, note, true))
      .toBe(note);
    expect(getMatBaoInvoiceItemName(" HOC PHI ", sourceName, ` ${note} `, true))
      .toBe(` ${note} `);
    expect(getMatBaoInvoiceItemName("HỌC PHÍ", sourceName, note, false))
      .toBe("Gói học hiện tại");
  });

  it("keeps the original name when unchecked, note is empty, or category is not tuition", () => {
    expect(getMatBaoInvoiceItemName("Học phí", "Gói học hiện tại", "Nội dung ghi chú", false))
      .toBe("Gói học hiện tại");
    expect(getMatBaoInvoiceItemName("Học phí", "Gói học hiện tại", "  ", true))
      .toBe("Gói học hiện tại");
    expect(getMatBaoInvoiceItemName("Phụ thu", "Phí tài liệu", "Nội dung ghi chú", true))
      .toBe("Phí tài liệu");
  });
});

describe("Mắt Bão tax and buyer mapping", () => {
  it("keeps No VAT as a distinct rate with zero tax", () => {
    expect(calculateMatBaoTaxAmount(5_000_000, -1)).toBe(0);
    expect(calculateMatBaoTaxAmount(5_000_000, 0)).toBe(0);
    expect(calculateMatBaoTaxAmount(5_000_000, 8)).toBe(400_000);
    expect(mapMatBaoVatFields(5_000_000, -1)).toEqual({ TSuat: -1, TThue: 0 });
  });

  it("allows VAT-inclusive installment totals to keep the exact tax and total", () => {
    const gross = 500_000;
    const rate = 10;
    const taxAmount = Math.round((gross * rate) / (100 + rate));
    const price = gross - taxAmount;

    expect(resolveMatBaoTaxAmount(price, rate, taxAmount)).toBe(45_455);
    expect(price + resolveMatBaoTaxAmount(price, rate, taxAmount)).toBe(gross);
  });

  it("sends the buyer name only in the buyer-name field", () => {
    expect(mapMatBaoBuyerFields("Nguyễn Văn A")).toEqual({
      NMua_Ten: "",
      NMua_HVTNMHang: "Nguyễn Văn A",
    });
  });
});
