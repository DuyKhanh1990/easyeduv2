import { describe, expect, it } from "vitest";
import { getMatBaoInvoiceItemName, getMatBaoInvoiceQuantity, isCoursePackageType } from "./matbao-invoice-mapping";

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
  it("uses the note only for tuition items when explicitly selected", () => {
    const note = "Học phí từ ngày 02/12, Lớp PET 1.2, Gói học phí: PET 1";
    expect(getMatBaoInvoiceItemName("HỌC PHÍ", "Gói học hiện tại", note, true))
      .toBe(note);
    expect(getMatBaoInvoiceItemName(" HOC PHI ", "Gói học hiện tại", ` ${note} `, true))
      .toBe(` ${note} `);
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
