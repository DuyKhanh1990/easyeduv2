import { describe, expect, it } from "vitest";
import {
  choosePdfImageForGroupOnSourcePage,
  choosePdfImageForGroup,
  getPdfCropPixelBounds,
  isLikelyDecorativeHeaderImage,
  isPdfImageVisibleInViewport,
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

  it("expands packed one-bit grayscale pixels", () => {
    expect(Array.from(pdfImageDataToRgba({
      width: 2,
      height: 1,
      kind: 1,
      data: new Uint8Array([0b10000000]),
    }))).toEqual([255, 255, 255, 255, 0, 0, 0, 255]);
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

  it("does not auto-select a Writing image from a different page", () => {
    const imageOnPageOne = { name: "task-1-map.png" } as File;
    expect(choosePdfImageForGroupOnSourcePage(2, { 1: [imageOnPageOne] })).toBeNull();
    expect(choosePdfImageForGroupOnSourcePage(null, { 1: [imageOnPageOne] })).toBeNull();
    expect(choosePdfImageForGroupOnSourcePage(1, { 1: [imageOnPageOne] })).toEqual({
      pageNumber: 1,
      image: imageOnPageOne,
    });
  });

  it("filters embedded images outside the visible PDF crop", () => {
    const pageOneViewport = {
      transform: [0.5, 0, 0, -0.5, 0, 300.358275],
      width: 297.65,
      height: 290.358275,
    };
    const pageTwoViewport = {
      transform: [0.5, 0, 0, -0.5, 0, 378.95],
      width: 297.65,
      height: 15.731225,
    };
    const hiddenLogo: [number, number, number, number, number, number] =
      [86.76, 0, 0, 34.08, 90, 770.86];
    const visibleTaskMap: [number, number, number, number, number, number] =
      [415.2, 0, 0, 259.56, 90, 161.98];
    const imageOutsidePageTwoCrop: [number, number, number, number, number, number] =
      [415.2, 0, 0, 276.72, 90, 353.98];

    expect(isPdfImageVisibleInViewport(hiddenLogo, pageOneViewport)).toBe(false);
    expect(isPdfImageVisibleInViewport(visibleTaskMap, pageOneViewport)).toBe(true);
    expect(isPdfImageVisibleInViewport(imageOutsidePageTwoCrop, pageTwoViewport)).toBe(false);
  });

  it("filters small publisher logos in the page header but keeps question diagrams", () => {
    const viewport = {
      transform: [0.5, 0, 0, -0.5, 0, 150],
      width: 300,
      height: 300,
    };
    const headerLogo: [number, number, number, number, number, number] =
      [120, 0, 0, 40, 40, 230];
    const questionDiagram: [number, number, number, number, number, number] =
      [150, 0, 0, 120, 70, 100];

    expect(isLikelyDecorativeHeaderImage(headerLogo, viewport)).toBe(true);
    expect(isLikelyDecorativeHeaderImage(questionDiagram, viewport)).toBe(false);
  });

  it("maps a normalized crop selection to bounded canvas pixels", () => {
    expect(getPdfCropPixelBounds(1000, 2000, {
      x: 0.1,
      y: 0.2,
      width: 0.3,
      height: 0.25,
    })).toEqual({ x: 100, y: 400, width: 300, height: 500 });
    expect(getPdfCropPixelBounds(1000, 2000, {
      x: 0.9,
      y: 0.9,
      width: 0.3,
      height: 0.3,
    })).toEqual({ x: 900, y: 1800, width: 100, height: 200 });
  });
});
