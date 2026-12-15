import { describe, expect, it } from "vitest";
import {
  choosePdfImageForGroup,
  pdfImageDataToRgba,
} from "../client/src/lib/pdf-image-extraction";

describe("PDF embedded image pixel conversion", () => {
  it("converts RGB pixels to opaque RGBA", () => {
    expect(Array.from(pdfImageDataToRgba({
      width: 2,
      height: 1,
      data: new Uint8Array([10, 20, 30, 40, 50, 60]),
    }))).toEqual([10, 20, 30, 255, 40, 50, 60, 255]);
  });

  it("preserves existing RGBA pixels", () => {
    expect(Array.from(pdfImageDataToRgba({
      width: 1,
      height: 1,
      data: new Uint8Array([11, 22, 33, 44]),
    }))).toEqual([11, 22, 33, 44]);
  });

  it("expands grayscale pixels", () => {
    expect(Array.from(pdfImageDataToRgba({
      width: 1,
      height: 2,
      data: new Uint8Array([0, 128]),
    }))).toEqual([0, 0, 0, 255, 128, 128, 128, 255]);
  });

  it("rejects unsupported and oversized image data", () => {
    expect(() => pdfImageDataToRgba({
      width: 1,
      height: 1,
      data: new Uint8Array([1, 2]),
    })).toThrow("Định dạng ảnh nhúng trong PDF chưa được hỗ trợ.");
    expect(() => pdfImageDataToRgba({
      width: 5000,
      height: 5000,
      data: new Uint8Array(1),
    })).toThrow("Ảnh trong PDF quá lớn hoặc không có dữ liệu điểm ảnh.");
  });

  it("infers the page when one visual group and one embedded image lack a page number", () => {
    const mapImage = { name: "map.png" } as File;
    expect(choosePdfImageForGroup(null, { 3: [mapImage] })).toEqual({
      pageNumber: 3,
      image: mapImage,
    });
  });

  it("keeps ambiguous image choices for teacher review", () => {
    const firstImage = { name: "first.png" } as File;
    const secondImage = { name: "second.png" } as File;
    expect(choosePdfImageForGroup(null, { 3: [firstImage], 4: [secondImage] })).toBeNull();
    expect(choosePdfImageForGroup(3, { 3: [firstImage, secondImage] })).toBeNull();
  });
});
