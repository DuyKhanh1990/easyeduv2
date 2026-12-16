type PdfImageData = {
  width: number;
  height: number;
  data?: Uint8Array | Uint8ClampedArray;
  kind?: number;
  bitmap?: CanvasImageSource;
};

export type PdfJsImageApi = {
  getDocument: (options: { data: Uint8Array }) => { promise: Promise<any> };
  OPS: {
    save: number;
    restore: number;
    transform: number;
    paintImageXObject: number;
    paintInlineImageXObject: number;
  };
};

const MAX_IMAGE_PIXELS = 20_000_000;
const MAX_IMAGES_PER_PAGE = 12;
type PdfTransform = [number, number, number, number, number, number];

function multiplyTransforms(left: PdfTransform, right: PdfTransform): PdfTransform {
  return [
    left[0] * right[0] + left[2] * right[1],
    left[1] * right[0] + left[3] * right[1],
    left[0] * right[2] + left[2] * right[3],
    left[1] * right[2] + left[3] * right[3],
    left[0] * right[4] + left[2] * right[5] + left[4],
    left[1] * right[4] + left[3] * right[5] + left[5],
  ];
}

export function isPdfImageVisibleInViewport(
  imageTransform: PdfTransform,
  viewport: { transform: number[]; width: number; height: number },
): boolean {
  if (viewport.transform.length < 6 || ![...imageTransform, ...viewport.transform].every(Number.isFinite)) {
    return true;
  }

  const viewportTransform = viewport.transform.slice(0, 6) as PdfTransform;
  const transform = multiplyTransforms(viewportTransform, imageTransform);
  const corners = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ].map(([x, y]) => [
    transform[0] * x + transform[2] * y + transform[4],
    transform[1] * x + transform[3] * y + transform[5],
  ]);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const overlapWidth = Math.min(Math.max(...xs), viewport.width) - Math.max(Math.min(...xs), 0);
  const overlapHeight = Math.min(Math.max(...ys), viewport.height) - Math.max(Math.min(...ys), 0);
  return overlapWidth > 0.5 && overlapHeight > 0.5;
}

export function isLikelyDecorativeHeaderImage(
  imageTransform: PdfTransform,
  viewport: { transform: number[]; width: number; height: number },
): boolean {
  if (viewport.transform.length < 6 || ![...imageTransform, ...viewport.transform].every(Number.isFinite)) {
    return false;
  }

  const transform = multiplyTransforms(
    viewport.transform.slice(0, 6) as PdfTransform,
    imageTransform,
  );
  const corners = [
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ].map(([x, y]) => [
    transform[0] * x + transform[2] * y + transform[4],
    transform[1] * x + transform[3] * y + transform[5],
  ]);
  const xs = corners.map(([x]) => x);
  const ys = corners.map(([, y]) => y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const width = Math.max(...xs) - left;
  const height = Math.max(...ys) - top;
  const topFraction = top / viewport.height;
  const widthFraction = width / viewport.width;
  const heightFraction = height / viewport.height;

  // Small images tucked into the page header are typically publisher logos,
  // not IELTS question material. Keep larger diagrams and body illustrations.
  return topFraction <= 0.16 &&
    widthFraction <= 0.45 &&
    heightFraction <= 0.16 &&
    widthFraction * heightFraction <= 0.045;
}

export function pdfImageDataToRgba(image: PdfImageData): Uint8ClampedArray {
  const { width, height, data } = image;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error("Kích thước ảnh trong PDF không hợp lệ.");
  }
  if (width * height > MAX_IMAGE_PIXELS || !data) {
    throw new Error("Ảnh trong PDF quá lớn hoặc không có dữ liệu điểm ảnh.");
  }

  const pixelCount = width * height;
  const rgba = new Uint8ClampedArray(pixelCount * 4);

  if (data.length === pixelCount * 4) {
    rgba.set(data);
    return rgba;
  }

  if (data.length === pixelCount * 3) {
    for (let source = 0, target = 0; source < data.length; source += 3, target += 4) {
      rgba[target] = data[source];
      rgba[target + 1] = data[source + 1];
      rgba[target + 2] = data[source + 2];
      rgba[target + 3] = 255;
    }
    return rgba;
  }

  if (data.length === pixelCount) {
    for (let source = 0, target = 0; source < data.length; source += 1, target += 4) {
      const gray = data[source];
      rgba[target] = gray;
      rgba[target + 1] = gray;
      rgba[target + 2] = gray;
      rgba[target + 3] = 255;
    }
    return rgba;
  }

  if (image.kind === 1 && data.length === Math.ceil(pixelCount / 8)) {
    for (let source = 0, target = 0; source < pixelCount; source += 1, target += 4) {
      const bit = (data[source >> 3] >> (7 - (source & 7))) & 1;
      const gray = bit ? 255 : 0;
      rgba[target] = gray;
      rgba[target + 1] = gray;
      rgba[target + 2] = gray;
      rgba[target + 3] = 255;
    }
    return rgba;
  }

  throw new Error("Định dạng ảnh nhúng trong PDF chưa được hỗ trợ.");
}

async function imageObjectToFile(rawImage: PdfImageData, pageNumber: number, index: number): Promise<File> {
  const source = rawImage.bitmap ?? rawImage;
  const width = rawImage.width || (source as { width?: number }).width || 0;
  const height = rawImage.height || (source as { height?: number }).height || 0;
  if (!width || !height || width * height > MAX_IMAGE_PIXELS) {
    throw new Error("Ảnh nhúng có kích thước không hợp lệ hoặc quá lớn.");
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Không thể tạo ảnh từ dữ liệu PDF.");

  if (rawImage.data) {
    const pixels = pdfImageDataToRgba(rawImage);
    const imageData = context.createImageData(width, height);
    imageData.data.set(pixels);
    context.putImageData(imageData, 0, 0);
  } else {
    context.drawImage(source as CanvasImageSource, 0, 0, width, height);
  }
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => result ? resolve(result) : reject(new Error("Không thể mã hóa ảnh từ PDF.")),
      "image/png",
    );
  });
  canvas.width = 0;
  canvas.height = 0;

  return new File([blob], `ielts-pdf-page-${pageNumber}-image-${index + 1}.png`, {
    type: "image/png",
  });
}

function getPdfObject(objects: any, objectId: string): Promise<PdfImageData | undefined> {
  try {
    return Promise.resolve(objects.get(objectId));
  } catch {
    return new Promise((resolve, reject) => {
      try {
        const immediate = objects.get(objectId, (resolved: PdfImageData) => resolve(resolved));
        if (immediate !== undefined) resolve(immediate);
      } catch (error) {
        reject(error);
      }
    });
  }
}

async function extractImagesFromPage(
  page: any,
  pageNumber: number,
  pdfjs: PdfJsImageApi,
  excludeDecorativeHeaderImages = false,
): Promise<File[]> {
  const operators = await page.getOperatorList();
  const viewport = page.getViewport({ scale: 0.5 });
  const imageIds = new Set<string>();
  const inlineImages: PdfImageData[] = [];
  const transformStack: PdfTransform[] = [];
  let currentTransform: PdfTransform = [1, 0, 0, 1, 0, 0];

  for (let index = 0; index < operators.fnArray.length; index += 1) {
    const operation = operators.fnArray[index];
    const args = operators.argsArray[index];
    if (operation === pdfjs.OPS.save) {
      transformStack.push(currentTransform);
    } else if (operation === pdfjs.OPS.restore) {
      currentTransform = transformStack.pop() ?? currentTransform;
    } else if (
      operation === pdfjs.OPS.transform &&
      Array.isArray(args) &&
      args.length >= 6 &&
      args.slice(0, 6).every((value) => Number.isFinite(Number(value)))
    ) {
      currentTransform = multiplyTransforms(
        currentTransform,
        args.slice(0, 6).map(Number) as PdfTransform,
      );
    } else if (
      operation === pdfjs.OPS.paintImageXObject &&
      typeof args?.[0] === "string" &&
      isPdfImageVisibleInViewport(currentTransform, viewport) &&
      (!excludeDecorativeHeaderImages || !isLikelyDecorativeHeaderImage(currentTransform, viewport))
    ) {
      imageIds.add(args[0]);
    } else if (
      operation === pdfjs.OPS.paintInlineImageXObject &&
      args?.[0] &&
      typeof args[0] === "object" &&
      "data" in args[0] &&
      isPdfImageVisibleInViewport(currentTransform, viewport) &&
      (!excludeDecorativeHeaderImages || !isLikelyDecorativeHeaderImage(currentTransform, viewport))
    ) {
      inlineImages.push(args[0] as PdfImageData);
    }
  }

  if (imageIds.size === 0 && inlineImages.length === 0) return [];

  // PDF.js resolves embedded image objects while painting the page.
  const renderCanvas = document.createElement("canvas");
  renderCanvas.width = Math.max(1, Math.ceil(viewport.width));
  renderCanvas.height = Math.max(1, Math.ceil(viewport.height));
  const renderContext = renderCanvas.getContext("2d");
  if (!renderContext) throw new Error("Không thể đọc ảnh nhúng trong PDF.");
  await page.render({ canvas: renderCanvas, canvasContext: renderContext, viewport }).promise;
  renderCanvas.width = 0;
  renderCanvas.height = 0;

  const imageObjects = new Map<string, PdfImageData>();
  inlineImages.forEach((image, index) => imageObjects.set(`inline-${index}`, image));
  let objectReadError: string | null = null;
  for (const imageId of imageIds) {
    try {
      const image = await getPdfObject(page.objs, imageId);
      if (image) imageObjects.set(imageId, image);
    } catch (error) {
      objectReadError ??= error instanceof Error ? error.message : "PDF.js không đọc được object ảnh.";
    }
  }

  if (imageIds.size > 0 && imageObjects.size === 0) {
    throw new Error(objectReadError || "PDF có ảnh nhúng nhưng trình đọc không giải mã được object ảnh.");
  }

  const files: File[] = [];
  const conversionErrors: string[] = [];
  for (const image of imageObjects.values()) {
    if (files.length >= MAX_IMAGES_PER_PAGE) break;
    try {
      files.push(await imageObjectToFile(image, pageNumber, files.length));
    } catch (error) {
      conversionErrors.push(error instanceof Error ? error.message : "Không thể chuyển ảnh nhúng.");
    }
  }
  if (imageObjects.size > 0 && files.length === 0) {
    throw new Error(conversionErrors[0] ?? "PDF.js không giải mã được ảnh nhúng trên trang này.");
  }
  return files;
}

export type NormalizedPdfCrop = { x: number; y: number; width: number; height: number };
export type PdfCropPixelBounds = { x: number; y: number; width: number; height: number };

export function getPdfCropPixelBounds(
  canvasWidth: number,
  canvasHeight: number,
  crop: NormalizedPdfCrop,
): PdfCropPixelBounds {
  const left = Math.max(0, Math.min(1, Math.min(crop.x, crop.x + crop.width)));
  const top = Math.max(0, Math.min(1, Math.min(crop.y, crop.y + crop.height)));
  const right = Math.max(0, Math.min(1, Math.max(crop.x, crop.x + crop.width)));
  const bottom = Math.max(0, Math.min(1, Math.max(crop.y, crop.y + crop.height)));
  const x = Math.round(left * canvasWidth);
  const y = Math.round(top * canvasHeight);
  const width = Math.round(right * canvasWidth) - x;
  const height = Math.round(bottom * canvasHeight) - y;
  if (width < 4 || height < 4) throw new Error("Kéo chọn vùng hình lớn hơn rồi thử lại.");
  return { x, y, width, height };
}

export async function renderPdfPageToCanvas(
  file: File,
  pageNumber: number,
  pdfjs: PdfJsImageApi,
  canvas: HTMLCanvasElement,
  scale = 2,
): Promise<void> {
  const documentProxy = await pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
  }).promise;
  try {
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > documentProxy.numPages) {
      throw new Error(`Số trang PDF không hợp lệ. Tài liệu có ${documentProxy.numPages} trang.`);
    }
    const page = await documentProxy.getPage(pageNumber);
    const viewport = page.getViewport({ scale });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Không thể hiển thị trang PDF để chọn vùng hình.");
    await page.render({ canvasContext: context, viewport }).promise;
  } finally {
    await documentProxy.destroy();
  }
}

export async function cropCanvasRegionToFile(
  sourceCanvas: HTMLCanvasElement,
  crop: NormalizedPdfCrop,
  pageNumber: number,
): Promise<File> {
  const bounds = getPdfCropPixelBounds(sourceCanvas.width, sourceCanvas.height, crop);
  const canvas = document.createElement("canvas");
  canvas.width = bounds.width;
  canvas.height = bounds.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Không thể tạo ảnh đã cắt.");
  context.drawImage(
    sourceCanvas,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
    0,
    0,
    bounds.width,
    bounds.height,
  );
  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (result) => result ? resolve(result) : reject(new Error("Không thể lưu vùng hình đã cắt.")),
      "image/png",
    );
  });
  canvas.width = 0;
  canvas.height = 0;
  return new File([blob], `ielts-pdf-page-${pageNumber}-crop.png`, { type: "image/png" });
}

export type PdfPageImageExtractionResult = {
  images: File[];
  error: string | null;
};

export function choosePdfImageForGroup(
  sourcePage: number | null,
  imagesByPage: Record<number, File[]>,
): { pageNumber: number; image: File } | null {
  const sourcePageImages = sourcePage ? imagesByPage[sourcePage] ?? [] : [];
  if (sourcePageImages.length === 1) {
    return { pageNumber: sourcePage as number, image: sourcePageImages[0] };
  }
  if (sourcePageImages.length > 1) return null;

  const allImages = Object.entries(imagesByPage).flatMap(([pageNumber, images]) =>
    images.map((image) => ({ pageNumber: Number(pageNumber), image })),
  );
  return allImages.length === 1 ? allImages[0] : null;
}

export function choosePdfImageForGroupOnSourcePage(
  sourcePage: number | null,
  imagesByPage: Record<number, File[]>,
): { pageNumber: number; image: File } | null {
  if (!sourcePage) return null;
  const images = imagesByPage[sourcePage] ?? [];
  return images.length === 1 ? { pageNumber: sourcePage, image: images[0] } : null;
}

export async function extractPdfImagesFromPages(
  file: File,
  pageNumbers: number[],
  pdfjs: PdfJsImageApi,
  excludeDecorativeHeaderImages = false,
): Promise<Record<number, PdfPageImageExtractionResult>> {
  const requestedPages = [...new Set(pageNumbers)].sort((a, b) => a - b);
  const documentProxy = await pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
  }).promise;

  try {
    const results: Record<number, PdfPageImageExtractionResult> = {};
    for (const pageNumber of requestedPages) {
      try {
        if (!Number.isInteger(pageNumber) || pageNumber < 1) {
          throw new Error("Số trang PDF không hợp lệ.");
        }
        if (pageNumber > documentProxy.numPages) {
          throw new Error(`PDF chỉ có ${documentProxy.numPages} trang.`);
        }
        const page = await documentProxy.getPage(pageNumber);
        results[pageNumber] = {
          images: await extractImagesFromPage(page, pageNumber, pdfjs, excludeDecorativeHeaderImages),
          error: null,
        };
      } catch (error) {
        results[pageNumber] = {
          images: [],
          error: error instanceof Error ? error.message : "Không thể tách ảnh nhúng trong PDF.",
        };
      }
    }
    return results;
  } finally {
    await documentProxy.destroy();
  }
}

export async function extractPdfPageImages(
  file: File,
  pageNumber: number,
  pdfjs: PdfJsImageApi,
  excludeDecorativeHeaderImages = false,
): Promise<File[]> {
  const results = await extractPdfImagesFromPages(file, [pageNumber], pdfjs, excludeDecorativeHeaderImages);
  const result = results[pageNumber];
  if (result?.error) throw new Error(result.error);
  return result?.images ?? [];
}
