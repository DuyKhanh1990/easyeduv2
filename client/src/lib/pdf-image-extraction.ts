type PdfImageData = {
  width: number;
  height: number;
  data?: Uint8Array | Uint8ClampedArray;
};

type PdfJsImageApi = {
  getDocument: (options: { data: Uint8Array }) => { promise: Promise<any> };
  OPS: {
    paintImageXObject: number;
    paintInlineImageXObject: number;
  };
};

const MAX_IMAGE_PIXELS = 20_000_000;
const MAX_IMAGES_PER_PAGE = 12;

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

  throw new Error("Định dạng ảnh nhúng trong PDF chưa được hỗ trợ.");
}

async function imageObjectToFile(image: PdfImageData, pageNumber: number, index: number): Promise<File> {
  const pixels = pdfImageDataToRgba(image);
  const canvas = document.createElement("canvas");
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Không thể tạo ảnh từ dữ liệu PDF.");

  const imageData = context.createImageData(image.width, image.height);
  imageData.data.set(pixels);
  context.putImageData(imageData, 0, 0);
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

export async function extractPdfPageImages(
  file: File,
  pageNumber: number,
  pdfjs: PdfJsImageApi,
): Promise<File[]> {
  if (!Number.isInteger(pageNumber) || pageNumber < 1) {
    throw new Error("Số trang PDF không hợp lệ.");
  }

  const documentProxy = await pdfjs.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
  }).promise;

  try {
    if (pageNumber > documentProxy.numPages) {
      throw new Error(`PDF chỉ có ${documentProxy.numPages} trang.`);
    }

    const page = await documentProxy.getPage(pageNumber);
    const operators = await page.getOperatorList();
    const imageIds = new Set<string>();
    const inlineImages: PdfImageData[] = [];

    for (let index = 0; index < operators.fnArray.length; index += 1) {
      const operation = operators.fnArray[index];
      const args = operators.argsArray[index];
      if (operation === pdfjs.OPS.paintImageXObject && typeof args?.[0] === "string") {
        imageIds.add(args[0]);
      } else if (
        operation === pdfjs.OPS.paintInlineImageXObject &&
        args?.[0] &&
        typeof args[0] === "object" &&
        "data" in args[0]
      ) {
        inlineImages.push(args[0] as PdfImageData);
      }
    }

    if (imageIds.size === 0 && inlineImages.length === 0) return [];

    // PDF.js resolves embedded image objects while painting the page.
    const viewport = page.getViewport({ scale: 0.5 });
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
    for (const imageId of imageIds) {
      try {
        const image = page.objs.get(imageId) as PdfImageData | undefined;
        if (image) imageObjects.set(imageId, image);
      } catch {
        // Skip image objects PDF.js could not decode; other images may still be usable.
      }
    }

    const files: File[] = [];
    for (const image of imageObjects.values()) {
      if (files.length >= MAX_IMAGES_PER_PAGE) break;
      try {
        files.push(await imageObjectToFile(image, pageNumber, files.length));
      } catch {
        // Unsupported masks and oversized objects should not prevent other images from importing.
      }
    }
    return files;
  } finally {
    await documentProxy.destroy();
  }
}
