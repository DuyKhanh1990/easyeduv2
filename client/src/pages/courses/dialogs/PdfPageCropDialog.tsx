import { useEffect, useRef, useState, type PointerEvent } from "react";
import { cropCanvasRegionToFile, renderPdfPageToCanvas, type NormalizedPdfCrop, type PdfJsImageApi } from "@/lib/pdf-image-extraction";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type PdfPageCropDialogProps = {
  open: boolean;
  file: File | null;
  pageNumber: number;
  pdfjs: PdfJsImageApi;
  onCancel: () => void;
  onConfirm: (image: File) => void;
};

type Point = { x: number; y: number };

function clamp(value: number) {
  return Math.max(0, Math.min(1, value));
}

function cropFromPoints(start: Point, end: Point): NormalizedPdfCrop {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

export function PdfPageCropDialog({
  open,
  file,
  pageNumber,
  pdfjs,
  onCancel,
  onConfirm,
}: PdfPageCropDialogProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const dragStartRef = useRef<Point | null>(null);
  const [selection, setSelection] = useState<NormalizedPdfCrop | null>(null);
  const [isRendering, setIsRendering] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !file || !canvasRef.current) return;
    let cancelled = false;
    setSelection(null);
    setError(null);
    setIsRendering(true);
    void renderPdfPageToCanvas(file, pageNumber, pdfjs, canvasRef.current, 2)
      .catch((renderError) => {
        if (!cancelled) {
          setError(renderError instanceof Error ? renderError.message : "Không thể hiển thị trang PDF.");
        }
      })
      .finally(() => {
        if (!cancelled) setIsRendering(false);
      });
    return () => {
      cancelled = true;
      dragStartRef.current = null;
    };
  }, [open, file, pageNumber, pdfjs]);

  function getPoint(event: PointerEvent<HTMLDivElement>): Point | null {
    const bounds = overlayRef.current?.getBoundingClientRect();
    if (!bounds || bounds.width === 0 || bounds.height === 0) return null;
    return {
      x: clamp((event.clientX - bounds.left) / bounds.width),
      y: clamp((event.clientY - bounds.top) / bounds.height),
    };
  }

  function startSelection(event: PointerEvent<HTMLDivElement>) {
    if (isRendering || isSaving || event.button !== 0) return;
    const point = getPoint(event);
    if (!point) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragStartRef.current = point;
    setSelection({ x: point.x, y: point.y, width: 0, height: 0 });
  }

  function moveSelection(event: PointerEvent<HTMLDivElement>) {
    if (!dragStartRef.current) return;
    const point = getPoint(event);
    if (point) setSelection(cropFromPoints(dragStartRef.current, point));
  }

  function finishSelection(event: PointerEvent<HTMLDivElement>) {
    if (!dragStartRef.current) return;
    const point = getPoint(event);
    if (point) setSelection(cropFromPoints(dragStartRef.current, point));
    dragStartRef.current = null;
  }

  async function saveSelection() {
    if (!selection || !canvasRef.current) return;
    setIsSaving(true);
    setError(null);
    try {
      const image = await cropCanvasRegionToFile(canvasRef.current, selection, pageNumber);
      onConfirm(image);
    } catch (cropError) {
      setError(cropError instanceof Error ? cropError.message : "Không thể lưu vùng hình đã chọn.");
    } finally {
      setIsSaving(false);
    }
  }

  const canSave = !!selection && selection.width >= 0.01 && selection.height >= 0.01;

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen && !isSaving) onCancel(); }}>
      <DialogContent className="flex max-h-[92dvh] w-[min(96vw,1100px)] max-w-none flex-col overflow-hidden">
        <DialogHeader>
          <DialogTitle>Chọn vùng hình ở trang {pageNumber}</DialogTitle>
          <DialogDescription>
            Kéo quanh hình cần lấy. Chỉ vùng đã chọn được lưu vào nhóm câu hỏi, không lưu cả trang PDF.
          </DialogDescription>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-auto rounded-md border bg-muted/20 p-2">
          {error && (
            <p className="mb-2 rounded border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
              {error}
            </p>
          )}
          {isRendering && (
            <p className="py-3 text-center text-sm text-muted-foreground">Đang tải trang PDF...</p>
          )}
          <div className="relative mx-auto w-fit max-w-full">
            <canvas ref={canvasRef} className="block h-auto max-w-full bg-white shadow-sm" />
            {!isRendering && !error && (
              <div
                ref={overlayRef}
                className="absolute inset-0 touch-none cursor-crosshair"
                onPointerDown={startSelection}
                onPointerMove={moveSelection}
                onPointerUp={finishSelection}
                onPointerCancel={finishSelection}
              >
                {selection && (
                  <div
                    className="pointer-events-none absolute border-2 border-blue-600 bg-blue-400/20"
                    style={{
                      left: `${selection.x * 100}%`,
                      top: `${selection.y * 100}%`,
                      width: `${selection.width * 100}%`,
                      height: `${selection.height * 100}%`,
                    }}
                  />
                )}
              </div>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onCancel} disabled={isSaving}>
            Hủy
          </Button>
          <Button type="button" onClick={() => void saveSelection()} disabled={!canSave || isRendering || isSaving}>
            {isSaving ? "Đang lấy vùng hình..." : "Dùng vùng đã chọn"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
