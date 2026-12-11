import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import * as pdfjsLib from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import { AlertCircle, BookOpen, Eye, FileText, ImagePlus, Loader2, Sparkles, Upload, X } from "lucide-react";
import { apiRequest, getAuthHeaders } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { IELTS_IMPORT_SKILLS, type IELTSImportSkill } from "@shared/ielts-import";

if (typeof window !== "undefined" && !pdfjsLib.GlobalWorkerOptions.workerPort) {
  pdfjsLib.GlobalWorkerOptions.workerPort = new PdfWorker();
}

const MAX_FILE_SIZE = 15 * 1024 * 1024;
const MAX_AUDIO_FILE_SIZE = 100 * 1024 * 1024;
type IELTSSectionType = IELTSImportSkill;
type VisualSourceMode = "pdf_page" | "upload_image";
type RenderedPdfPage = { file: File; previewUrl: string };

type IELTSQuestion = {
  type: string;
  title: string | null;
  content: string;
  options: any;
  displayMode?: "radio" | "dropdown";
  dropdownLabelMode?: "id" | "full";
  exclusiveChoiceSetId?: string;
  correctAnswer: string | null;
  score: string;
  difficulty: string | null;
  explanation: string | null;
  reviewNotes: string[];
  mediaImageUrl?: string | null;
};

type IELTSQuestionGroup = {
  title: string;
  instructions: string | null;
  choiceBank?: { id: string; text: string }[];
  sourcePage: number | null;
  requiresVisualSupport: boolean;
  questions: IELTSQuestion[];
};

type IELTSPart = {
  partNumber: number;
  sectionType: IELTSSectionType;
  passageTitle: string | null;
  passageText: string;
  readingPassageUrl?: string | null;
  readingPassageName?: string | null;
  groups: IELTSQuestionGroup[];
};

type Props = {
  open: boolean;
  examId: string;
  examStatus: string;
  onClose: () => void;
  onImported: (sectionIds: string[]) => void;
};

function getErrorMessage(error: unknown, fallback: string) {
  const raw = error instanceof Error ? error.message : "";
  try {
    const body = JSON.parse(raw.replace(/^\d+:\s*/, ""));
    if (typeof body?.message === "string") return body.message;
  } catch {}
  return raw || fallback;
}

function getQuestionTypeLabel(type: string) {
  return ({
    single_choice: "Một đáp án",
    multiple_choice: "Nhiều đáp án",
    fill_blank: "Điền từ",
    dropdown: "Dropdown chọn đáp án",
    essay: "Tự luận",
    matching: "Nối",
  } as Record<string, string>)[type] ?? type;
}

function getIELTSQuestionSlotCount(question: IELTSQuestion): number {
  if (question.type === "fill_blank" || question.type === "dropdown" || question.type === "matching") {
    return Array.isArray(question.options) ? question.options.length : 0;
  }
  if (question.type === "multiple_choice" && Array.isArray(question.options)) {
    const slotNumbers = question.options.find((option: any) => Array.isArray(option?.answerSlotNumbers))?.answerSlotNumbers;
    if (Array.isArray(slotNumbers) && slotNumbers.length > 0) return slotNumbers.length;
  }
  return 1;
}

function normalizeDropdownMarkerContent(content: string): string {
  return content.replace(/\[\[\s*select(?:\s*:\s*\d+)?\s*\]\]/gi, "[[select]]");
}

function normalizeChoiceLabel(value: unknown): string {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase()
    .replace(/_/g, " ")
    .replace(/\s+/g, " ");
  return normalized === "NOT GIVE" ? "NOT GIVEN" : normalized;
}

function getQuestionRangeFromTitle(title: string): { start: number; end: number } | null {
  const match = title.match(/questions?\s*(\d{1,3})\s*[–—-]\s*(\d{1,3})/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  return start > 0 && end >= start ? { start, end } : null;
}

function SharedBankSummary({
  content,
  options,
  choiceBank,
  onSelect,
}: {
  content: string;
  options: any[];
  choiceBank: { id: string; text: string }[];
  onSelect: (blankId: string, answerId: string) => void;
}) {
  const chunks = content.split(/(\[\[\s*select\s*\]\])/gi);
  const renderedIds = new Set<string>();
  let nextSlotIndex = 0;
  const parts = chunks.map((chunk, index) => {
    if (!/^\[\[\s*select\s*\]\]$/i.test(chunk)) {
      return <span key={`text-${index}`}>{chunk}</span>;
    }
    const blank = options[nextSlotIndex++];
    if (!blank) return <span key={`missing-slot-${index}`}>{chunk}</span>;
    const blankId = String(blank.id);
    renderedIds.add(blankId);
    return (
      <select
        key={`slot-${blankId}-${index}`}
        value={(blank?.answers ?? [])[0] ?? ""}
        onChange={(event) => onSelect(blankId, event.target.value)}
        aria-label={`Đáp án đúng câu ${blankId}`}
        className="mx-1 inline-flex h-8 max-w-[min(18rem,42vw)] align-baseline rounded-md border border-blue-300 bg-white px-2 text-sm font-medium text-blue-800 shadow-sm"
      >
        <option value="">Câu {blankId} · chọn đáp án</option>
        {choiceBank.map((choice) => (
          <option key={choice.id} value={choice.id}>
            {choice.id} — {choice.text}
          </option>
        ))}
      </select>
    );
  });
  const missingOptions = options.filter((option) => !renderedIds.has(String(option?.id)));

  return (
    <div className="rounded-md border bg-background px-3 py-3 text-sm leading-8 text-foreground whitespace-pre-wrap">
      {parts}
      {missingOptions.length > 0 && (
        <span className="ml-2 inline-flex flex-wrap gap-2">
          {missingOptions.map((blank) => (
            <select
              key={`fallback-slot-${blank.id}`}
              value={(blank.answers ?? [])[0] ?? ""}
              onChange={(event) => onSelect(String(blank.id), event.target.value)}
              aria-label={`Đáp án đúng câu ${blank.id}`}
              className="h-8 max-w-[min(18rem,42vw)] rounded-md border border-blue-300 bg-white px-2 text-sm font-medium text-blue-800 shadow-sm"
            >
              <option value="">Câu {blank.id} · chọn đáp án</option>
              {choiceBank.map((choice) => (
                <option key={choice.id} value={choice.id}>
                  {choice.id} — {choice.text}
                </option>
              ))}
            </select>
          ))}
        </span>
      )}
    </div>
  );
}

function getGroupFirstQuestionNumber(part: IELTSPart, groupIndex: number): number {
  const currentRange = getQuestionRangeFromTitle(part.groups[groupIndex]?.title ?? "");
  if (currentRange) return currentRange.start;

  const readingStarts = [1, 14, 27];
  const listeningStarts = [1, 11, 21, 31];
  const partStartNumber = part.sectionType === "reading"
    ? readingStarts[part.partNumber - 1] ?? 1
    : part.sectionType === "listening"
      ? listeningStarts[part.partNumber - 1] ?? 1
      : 1;
  return part.groups.slice(0, groupIndex).reduce((nextNumber, group) => {
    const previousRange = getQuestionRangeFromTitle(group.title);
    return previousRange
      ? previousRange.end + 1
      : nextNumber + group.questions.reduce((count, question) => count + getIELTSQuestionSlotCount(question), 0);
  }, partStartNumber);
}

async function renderPdfPage(file: File, pageNumber: number): Promise<File> {
  const pdfDocument = await pdfjsLib.getDocument({
    data: new Uint8Array(await file.arrayBuffer()),
  }).promise;
  try {
    const page = await pdfDocument.getPage(pageNumber);
    const baseViewport = page.getViewport({ scale: 1 });
    const scale = Math.min(1.5, 1500 / baseViewport.width);
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Không thể dựng ảnh trang PDF.");
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    await page.render({ canvas, canvasContext: context, viewport }).promise;
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((result) => result ? resolve(result) : reject(new Error("Không thể tạo ảnh trang PDF.")), "image/jpeg", 0.86);
    });
    return new File([blob], `ielts-source-page-${pageNumber}.jpg`, { type: "image/jpeg" });
  } finally {
    await pdfDocument.destroy();
  }
}

async function uploadAttachment(file: File): Promise<string> {
  const formData = new FormData();
  formData.append("files", file);
  const response = await fetch("/api/upload", {
    method: "POST",
    headers: getAuthHeaders(),
    body: formData,
    credentials: "include",
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.files?.[0]?.url) {
    throw new Error(data?.message || "Không thể lưu tệp đính kèm.");
  }
  return data.files[0].url as string;
}

export function ImportIELTSReadingDialog({ open, examId, examStatus, onClose, onImported }: Props) {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const groupImageInputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const partAudioInputRefs = useRef<Record<number, HTMLInputElement | null>>({});
  const [activePartNumber, setActivePartNumber] = useState(1);
  const [selectedSkill, setSelectedSkill] = useState<IELTSImportSkill | "">("");
  const [file, setFile] = useState<File | null>(null);
  const [groupImages, setGroupImages] = useState<Record<string, File>>({});
  const [groupImagePreviewUrls, setGroupImagePreviewUrls] = useState<Record<string, string>>({});
  const [visualSourceModes, setVisualSourceModes] = useState<Record<string, VisualSourceMode>>({});
  const [partAudioFiles, setPartAudioFiles] = useState<Record<number, File>>({});
  const [renderedPdfPages, setRenderedPdfPages] = useState<Record<number, RenderedPdfPage>>({});
  const [pagePreviewErrors, setPagePreviewErrors] = useState<Record<number, string>>({});
  const [previewingPageNumber, setPreviewingPageNumber] = useState<number | null>(null);
  const renderedPdfPagesRef = useRef(new Map<number, RenderedPdfPage>());
  const pendingPdfPageRendersRef = useRef(new Map<number, Promise<RenderedPdfPage>>());
  const pdfPreviewGenerationRef = useRef(0);
  const [parts, setParts] = useState<IELTSPart[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [pageCount, setPageCount] = useState(0);
  const [questionCount, setQuestionCount] = useState(0);
  const [sourceQuestionNumbers, setSourceQuestionNumbers] = useState<number[] | null>(null);
  const [questionNumberingWarnings, setQuestionNumberingWarnings] = useState<string[]>([]);
  const [providerUsed, setProviderUsed] = useState<"gemini" | "openai" | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [analysisError, setAnalysisError] = useState<{ stage?: string; code?: string; message: string } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const isBusy = isAnalyzing || isSaving;
  const currentPart = useMemo(
    () => parts.find((part) => part.partNumber === activePartNumber) ?? null,
    [parts, activePartNumber],
  );
  const currentPartWritingSourceGroup = currentPart?.sectionType === "writing"
    ? currentPart.groups.find((group) => group.requiresVisualSupport) ?? null
    : null;
  const currentPartWritingSourceGroupIndex = currentPartWritingSourceGroup && currentPart
    ? currentPart.groups.indexOf(currentPartWritingSourceGroup)
    : -1;
  const currentPartWritingSourceGroupKey = currentPart && currentPartWritingSourceGroupIndex >= 0
    ? `${currentPart.partNumber}-${currentPartWritingSourceGroupIndex}`
    : null;
  const currentPartWritingSourceMode = currentPart && currentPartWritingSourceGroup && currentPartWritingSourceGroupKey
    ? visualSourceModes[currentPartWritingSourceGroupKey]
      ?? (groupImages[currentPartWritingSourceGroupKey]
        ? "upload_image"
        : currentPartWritingSourceGroup.sourcePage
          ? "pdf_page"
          : undefined)
    : undefined;
  const currentPartWritingSourcePage = currentPartWritingSourceMode === "pdf_page"
    ? currentPartWritingSourceGroup?.sourcePage ?? null
    : null;
  const currentPartWritingSourcePreviewUrl = currentPartWritingSourceMode === "upload_image" && currentPartWritingSourceGroupKey
    ? groupImagePreviewUrls[currentPartWritingSourceGroupKey]
    : currentPartWritingSourcePage
      ? renderedPdfPages[currentPartWritingSourcePage]?.previewUrl
      : undefined;
  const currentPartWritingSourceError = currentPartWritingSourcePage
    ? pagePreviewErrors[currentPartWritingSourcePage]
    : undefined;
  const currentPartWritingSourceImageName = currentPartWritingSourceMode === "upload_image" && currentPartWritingSourceGroupKey
    ? groupImages[currentPartWritingSourceGroupKey]?.name
    : undefined;
  const slotValidationWarnings = useMemo(
    () => parts.flatMap((part) => part.groups.flatMap((group) => {
      const range = getQuestionRangeFromTitle(group.title);
      if (!range) return [];
      const expected = range.end - range.start + 1;
      const actual = group.questions.reduce(
        (count, question) => count + getIELTSQuestionSlotCount(question),
        0,
      );
      const countWarning = actual === expected
        ? []
        : [`Nhóm ${group.title} ở Part ${part.partNumber} có ${actual} ô trả lời, nhưng phạm vi yêu cầu ${expected}; cần kiểm tra trước khi lưu.`];
      const fillBlankQuestions = group.questions.filter((question) =>
        question.type === "fill_blank" || question.type === "dropdown",
      );
      const allQuestionsAreFillBlank = fillBlankQuestions.length > 0 &&
        fillBlankQuestions.length === group.questions.length;
      const numericSlotIds = allQuestionsAreFillBlank
        ? fillBlankQuestions.flatMap((question) =>
            Array.isArray(question.options)
              ? question.options.map((blank: any) => String(blank.id ?? "").trim())
              : [],
          )
        : [];
      const contentSlotIds = allQuestionsAreFillBlank
        ? fillBlankQuestions.flatMap((question) =>
            [...question.content.matchAll(/\{(\d+)\}/g)].map((match) => match[1]),
          )
        : [];
      const expectedSlotIds = Array.from({ length: expected }, (_, index) => String(range.start + index));
      const hasOnlyNumericSlotIds = numericSlotIds.length > 0 &&
        numericSlotIds.every((id) => /^\d+$/.test(id));
      const optionIdsMismatch = hasOnlyNumericSlotIds &&
        (numericSlotIds.length !== expectedSlotIds.length ||
          new Set(numericSlotIds).size !== expectedSlotIds.length ||
          expectedSlotIds.some((id) => !numericSlotIds.includes(id)));
      const contentIdsMismatch = contentSlotIds.length > 0 &&
        (contentSlotIds.length !== expectedSlotIds.length ||
          new Set(contentSlotIds).size !== expectedSlotIds.length ||
          expectedSlotIds.some((id) => !contentSlotIds.includes(id)));
      const idsMismatch = optionIdsMismatch || contentIdsMismatch;
      const idsWarning = idsMismatch
        ? [`Số ô trong ${group.title} ở Part ${part.partNumber} không khớp phạm vi ${range.start}–${range.end}; cần kiểm tra trước khi lưu.`]
        : [];
      return [...countWarning, ...idsWarning];
    })),
    [parts],
  );
  const currentAnswerSlotCount = useMemo(
    () => parts.reduce(
      (total, part) => total + part.groups.reduce(
        (partTotal, group) => partTotal + group.questions.reduce(
          (groupTotal, question) => groupTotal + getIELTSQuestionSlotCount(question),
          0,
        ),
        0,
      ),
      0,
    ),
    [parts],
  );
  const sourceQuestionWarnings = useMemo(() => {
    if (selectedSkill !== "reading" || !sourceQuestionNumbers?.length) return [];
    const assignedNumbers = parts.flatMap((part) => part.groups.flatMap((group) => {
      const range = getQuestionRangeFromTitle(group.title);
      return range
        ? Array.from({ length: range.end - range.start + 1 }, (_, index) => range.start + index)
        : [];
    }));
    const assignedCounts = new Map<number, number>();
    for (const number of assignedNumbers) {
      assignedCounts.set(number, (assignedCounts.get(number) ?? 0) + 1);
    }
    const expectedNumbers = new Set(sourceQuestionNumbers);
    const missing = sourceQuestionNumbers.filter((number) => !assignedCounts.has(number));
    const duplicated = [...assignedCounts.entries()]
      .filter(([number, count]) => expectedNumbers.has(number) && count > 1)
      .map(([number]) => number);
    const unexpected = [...assignedCounts.keys()].filter((number) => !expectedNumbers.has(number));
    const warnings: string[] = [];
    if (missing.length || duplicated.length || unexpected.length) {
      const details = [
        missing.length ? `thiếu ${missing.slice(0, 8).join(", ")}` : "",
        duplicated.length ? `trùng ${duplicated.slice(0, 8).join(", ")}` : "",
        unexpected.length ? `ngoài dải ${unexpected.slice(0, 8).join(", ")}` : "",
      ].filter(Boolean).join("; ");
      warnings.push(`Các nhóm câu AI tách chưa phủ đúng danh sách câu trong PDF${details ? ` (${details})` : ""}.`);
    }
    if (currentAnswerSlotCount !== sourceQuestionNumbers.length) {
      warnings.push(
        `PDF có ${sourceQuestionNumbers.length} số câu, nhưng hiện có ${currentAnswerSlotCount} ô trả lời.`,
      );
    }
    return warnings;
  }, [currentAnswerSlotCount, parts, selectedSkill, sourceQuestionNumbers]);
  const blockingQuestionWarnings = [
    ...slotValidationWarnings,
    ...sourceQuestionWarnings,
    ...questionNumberingWarnings,
  ];
  const audioAttachmentWarnings = parts
    .filter((part) => part.sectionType === "listening" && !partAudioFiles[part.partNumber])
    .map((part) => `Part ${part.partNumber} là Listening nhưng chưa có audio; bạn có thể đính kèm tại đây hoặc bổ sung sau trong phần chỉnh sửa Session.`);
  const displayWarnings = [...new Set([...warnings, ...blockingQuestionWarnings, ...audioAttachmentWarnings])];
  const isDraft = examStatus === "draft";
  const getGroupImageKey = (partNumber: number, groupIndex: number) => `${partNumber}-${groupIndex}`;
  function getGroupVisualSourceMode(partNumber: number, groupIndex: number, group: IELTSQuestionGroup): VisualSourceMode | null {
    const key = getGroupImageKey(partNumber, groupIndex);
    return visualSourceModes[key]
      ?? (groupImages[key] ? "upload_image" : group.sourcePage ? "pdf_page" : null);
  }

  function chooseGroupVisualSource(partNumber: number, groupIndex: number, mode: VisualSourceMode) {
    const key = getGroupImageKey(partNumber, groupIndex);
    setVisualSourceModes((current) => ({ ...current, [key]: mode }));
    updateGroup(partNumber, groupIndex, { requiresVisualSupport: true });
    if (mode === "pdf_page") removeGroupImage(partNumber, groupIndex);
  }

  const sectionTypeLabel = (type: IELTSSectionType) => ({
    reading: "Reading",
    listening: "Listening",
    writing: "Writing",
    speaking: "Speaking",
  }[type]);

  function clearPdfPagePreviews() {
    pdfPreviewGenerationRef.current += 1;
    renderedPdfPagesRef.current.forEach(({ previewUrl }) => URL.revokeObjectURL(previewUrl));
    renderedPdfPagesRef.current.clear();
    pendingPdfPageRendersRef.current.clear();
    setRenderedPdfPages({});
    setPagePreviewErrors({});
    setPreviewingPageNumber(null);
  }

  async function ensurePdfPagePreview(sourceFile: File, pageNumber: number): Promise<RenderedPdfPage> {
    const cached = renderedPdfPagesRef.current.get(pageNumber);
    if (cached) return cached;

    const pending = pendingPdfPageRendersRef.current.get(pageNumber);
    if (pending) return pending;

    const generation = pdfPreviewGenerationRef.current;
    const renderPromise = renderPdfPage(sourceFile, pageNumber)
      .then((pageFile) => {
        const previewUrl = URL.createObjectURL(pageFile);
        if (generation !== pdfPreviewGenerationRef.current) {
          URL.revokeObjectURL(previewUrl);
          throw new Error("File PDF đã thay đổi trong lúc tạo ảnh xem trước.");
        }
        const renderedPage = { file: pageFile, previewUrl };
        renderedPdfPagesRef.current.set(pageNumber, renderedPage);
        setRenderedPdfPages((current) => ({ ...current, [pageNumber]: renderedPage }));
        setPagePreviewErrors((current) => {
          const next = { ...current };
          delete next[pageNumber];
          return next;
        });
        return renderedPage;
      })
      .catch((error) => {
        if (generation === pdfPreviewGenerationRef.current) {
          setPagePreviewErrors((current) => ({
            ...current,
            [pageNumber]: getErrorMessage(error, "Không thể dựng ảnh trang PDF."),
          }));
        }
        throw error;
      })
      .finally(() => {
        if (pendingPdfPageRendersRef.current.get(pageNumber) === renderPromise) {
          pendingPdfPageRendersRef.current.delete(pageNumber);
        }
      });
    pendingPdfPageRendersRef.current.set(pageNumber, renderPromise);
    return renderPromise;
  }

  async function renderPagePreview(pageNumber: number) {
    if (!file || !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pageCount) return;
    setPreviewingPageNumber(pageNumber);
    try {
      await ensurePdfPagePreview(file, pageNumber);
    } catch (error) {
      toast({
        title: `Không thể dựng ảnh xem trước trang ${pageNumber}.`,
        description: getErrorMessage(error, "Hãy chọn hình riêng hoặc thử lại."),
        variant: "destructive",
      });
    } finally {
      setPreviewingPageNumber(null);
    }
  }

  useEffect(() => {
    if (!open) return;
    clearPdfPagePreviews();
    setActivePartNumber(1);
    setSelectedSkill("");
    setFile(null);
    setGroupImages({});
    setVisualSourceModes({});
    setPartAudioFiles({});
    setParts([]);
    setWarnings([]);
    setPageCount(0);
    setQuestionCount(0);
    setSourceQuestionNumbers(null);
    setQuestionNumberingWarnings([]);
    setProviderUsed(null);
  }, [open]);

  useEffect(() => {
    const previews = Object.fromEntries(
      Object.entries(groupImages).map(([key, image]) => [key, URL.createObjectURL(image)]),
    );
    setGroupImagePreviewUrls(previews);
    return () => {
      Object.values(previews).forEach((previewUrl) => URL.revokeObjectURL(previewUrl));
    };
  }, [groupImages]);

  useEffect(() => () => {
    pdfPreviewGenerationRef.current += 1;
    renderedPdfPagesRef.current.forEach(({ previewUrl }) => URL.revokeObjectURL(previewUrl));
    renderedPdfPagesRef.current.clear();
    pendingPdfPageRendersRef.current.clear();
  }, []);

  function handleClose() {
    if (isBusy) return;
    setSelectedSkill("");
    setFile(null);
    setGroupImages({});
    setVisualSourceModes({});
    setPartAudioFiles({});
    clearPdfPagePreviews();
    setParts([]);
    setWarnings([]);
    setPageCount(0);
    setQuestionCount(0);
    setProviderUsed(null);
    setAnalysisError(null);
    onClose();
  }

  function updatePart(partNumber: number, patch: Partial<IELTSPart>) {
    setParts((current) => current.map((part) => part.partNumber === partNumber ? { ...part, ...patch } : part));
  }

  function updateGroup(partNumber: number, groupIndex: number, patch: Partial<IELTSQuestionGroup>) {
    setParts((current) => current.map((part) => {
      if (part.partNumber !== partNumber) return part;
      return {
        ...part,
        groups: part.groups.map((group, index) => index === groupIndex ? { ...group, ...patch } : group),
      };
    }));
  }

  function updateQuestion(partNumber: number, groupIndex: number, questionIndex: number, patch: Partial<IELTSQuestion>) {
    setParts((current) => current.map((part) => {
      if (part.partNumber !== partNumber) return part;
      return {
        ...part,
        groups: part.groups.map((group, index) => index !== groupIndex ? group : {
          ...group,
          questions: group.questions.map((question, qIndex) => qIndex === questionIndex
            ? { ...question, ...patch }
            : question),
        }),
      };
    }));
  }

  async function analyzeFile(nextFile: File) {
    if (!selectedSkill) {
      toast({ title: "Hãy chọn kỹ năng IELTS trước khi tải file.", variant: "destructive" });
      return;
    }
    if (!/\.pdf$/i.test(nextFile.name)) {
      toast({ title: "Luồng nhập bài thi IELTS hiện chỉ nhận file PDF.", variant: "destructive" });
      return;
    }
    if (nextFile.size > MAX_FILE_SIZE) {
      toast({ title: "File vượt quá giới hạn 15 MB", variant: "destructive" });
      return;
    }
    setFile(nextFile);
    setParts([]);
    setGroupImages({});
    setVisualSourceModes({});
    setPartAudioFiles({});
    clearPdfPagePreviews();
    setWarnings([]);
    setQuestionCount(0);
    setSourceQuestionNumbers(null);
    setQuestionNumberingWarnings([]);
    setPageCount(0);
    setProviderUsed(null);
    setAnalysisError(null);
    setIsAnalyzing(true);
    try {
      const formData = new FormData();
      formData.append("file", nextFile);
      formData.append("skill", selectedSkill);
      const response = await fetch("/api/ai/import-ielts-reading", {
        method: "POST",
        headers: getAuthHeaders(),
        body: formData,
        credentials: "include",
      });
      const data = await response.json().catch(() => ({
        message: `Máy chủ trả lỗi HTTP ${response.status} nhưng không gửi được thông tin chẩn đoán.`,
      }));
      if (!response.ok) {
        const requestError = new Error(data?.message || "Không thể nhận diện đề IELTS.") as Error & {
          diagnostic?: { stage?: string; code?: string };
        };
        requestError.diagnostic = data?.diagnostic;
        throw requestError;
      }
      setAnalysisError(null);
      const detectedParts = Array.isArray(data.parts) ? data.parts as IELTSPart[] : [];
      setParts(detectedParts);
      const previewPages = [...new Set(detectedParts.flatMap((part) => part.groups
        .filter((group) => group.requiresVisualSupport)
        .map((group) => group.sourcePage)
        .filter((page): page is number => typeof page === "number" && Number.isInteger(page) && page > 0)))]
        .slice(0, 6);
      const failedPreviewPages: number[] = [];
      await Promise.all(previewPages.map(async (pageNumber) => {
        try {
          await ensurePdfPagePreview(nextFile, pageNumber);
        } catch {
          failedPreviewPages.push(pageNumber);
        }
      }));
      const responseWarnings = Array.isArray(data.warnings) ? data.warnings : [];
      setWarnings([
        ...responseWarnings,
        ...(failedPreviewPages.length
          ? [`Không tạo được ảnh xem trước trang ${failedPreviewPages.join(", ")}. Hãy chọn hình riêng hoặc thử dựng lại trang trước khi lưu.`]
          : []),
      ]);
      setQuestionCount(Number(data.questionCount) || 0);
      setSourceQuestionNumbers(
        Array.isArray(data.sourceQuestionNumbers) &&
          data.sourceQuestionNumbers.every((number: unknown) => Number.isInteger(number))
          ? data.sourceQuestionNumbers
          : null,
      );
      setQuestionNumberingWarnings(
        Array.isArray(data.questionNumberingWarnings)
          ? data.questionNumberingWarnings.filter((warning: unknown): warning is string => typeof warning === "string")
          : [],
      );
      setPageCount(Number(data.pageCount) || 0);
      setProviderUsed(data.provider === "openai" ? "openai" : data.provider === "gemini" ? "gemini" : null);
      setActivePartNumber(data.parts?.[0]?.partNumber ?? 1);
      toast({
        title: `Đã nhận diện ${data.parts?.length ?? 0} phần IELTS`,
        description: `${Number(data.questionCount) || 0} câu hỏi được tách bằng ${data.provider === "openai" ? "OpenAI" : "Gemini"} để bạn kiểm tra.`,
      });
    } catch (error) {
      const message = getErrorMessage(error, "Không thể nhận diện đề IELTS.");
      const diagnostic = (error as Error & {
        diagnostic?: { stage?: string; code?: string };
      })?.diagnostic;
      setAnalysisError({ message, stage: diagnostic?.stage, code: diagnostic?.code });
      toast({ title: "Không thể phân tích đề IELTS", description: message, variant: "destructive" });
    } finally {
      setIsAnalyzing(false);
    }
  }

  function handleFileInput(event: ChangeEvent<HTMLInputElement>) {
    const nextFile = event.target.files?.[0];
    event.target.value = "";
    if (nextFile) void analyzeFile(nextFile);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragOver(false);
    if (!selectedSkill) return;
    const nextFile = event.dataTransfer.files?.[0];
    if (nextFile) void analyzeFile(nextFile);
  }

  function removeFile() {
    if (isBusy) return;
    setFile(null);
    setGroupImages({});
    setVisualSourceModes({});
    setPartAudioFiles({});
    clearPdfPagePreviews();
    setParts([]);
    setWarnings([]);
    setQuestionCount(0);
    setSourceQuestionNumbers(null);
    setQuestionNumberingWarnings([]);
    setPageCount(0);
    setProviderUsed(null);
    setAnalysisError(null);
    if (fileInputRef.current) fileInputRef.current.value = "";
  }

  function handleGroupImageInput(partNumber: number, groupIndex: number, event: ChangeEvent<HTMLInputElement>) {
    const selectedImage = event.target.files?.[0];
    event.target.value = "";
    if (!selectedImage) return;
    if (!selectedImage.type.startsWith("image/")) {
      toast({ title: "Chỉ chấp nhận file hình ảnh.", variant: "destructive" });
      return;
    }
    if (selectedImage.size > MAX_FILE_SIZE) {
      toast({ title: "Hình ảnh vượt quá giới hạn 15 MB.", variant: "destructive" });
      return;
    }
    setGroupImages((current) => ({
      ...current,
      [getGroupImageKey(partNumber, groupIndex)]: selectedImage,
    }));
    setVisualSourceModes((current) => ({
      ...current,
      [getGroupImageKey(partNumber, groupIndex)]: "upload_image",
    }));
  }

  function handlePartAudioInput(partNumber: number, event: ChangeEvent<HTMLInputElement>) {
    const selectedAudio = event.target.files?.[0];
    event.target.value = "";
    if (!selectedAudio) return;
    const allowedExtension = /\.(mp3|wav|ogg|aac|m4a|flac|mp4|m4b)$/i.test(selectedAudio.name);
    if (!selectedAudio.type.startsWith("audio/") && !allowedExtension) {
      toast({ title: "Hãy chọn file âm thanh cho phần Listening.", variant: "destructive" });
      return;
    }
    if (selectedAudio.size > MAX_AUDIO_FILE_SIZE) {
      toast({ title: "File âm thanh vượt quá giới hạn 100 MB.", variant: "destructive" });
      return;
    }
    setPartAudioFiles((current) => ({ ...current, [partNumber]: selectedAudio }));
  }

  function removePartAudio(partNumber: number) {
    setPartAudioFiles((current) => {
      const next = { ...current };
      delete next[partNumber];
      return next;
    });
  }

  function removeGroupImage(partNumber: number, groupIndex: number) {
    const key = getGroupImageKey(partNumber, groupIndex);
    setGroupImages((current) => {
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  async function saveImport() {
    if (!file || !parts.length || !isDraft) return;
    const incomplete = parts.some((part) =>
      (part.sectionType === "reading" && !part.passageText.trim()) ||
      !part.groups.length ||
      part.groups.some((group) => !group.title.trim() || !group.questions.length),
    );
    if (incomplete) {
      toast({
        title: "Kiểm tra nội dung các phần IELTS.",
        description: "Reading cần bài đọc; mỗi phần cần ít nhất một nhóm câu hỏi.",
        variant: "destructive",
      });
      return;
    }
    if (blockingQuestionWarnings.length > 0) {
      toast({
        title: "Danh sách câu chưa khớp đề gốc",
        description: blockingQuestionWarnings[0],
        variant: "destructive",
      });
      return;
    }
    if (parts.some((part) => part.groups.some((group) =>
      group.questions.some((question) => !Number.isFinite(Number(question.score)) || Number(question.score) <= 0),
    ))) {
      toast({ title: "Điểm mỗi câu phải là số lớn hơn 0.", variant: "destructive" });
      return;
    }
    const missingVisualSource = parts.some((part) => part.groups.some((group, groupIndex) => {
      if (!group.requiresVisualSupport) return false;
      const key = getGroupImageKey(part.partNumber, groupIndex);
      const mode = getGroupVisualSourceMode(part.partNumber, groupIndex, group);
      return mode === "pdf_page"
        ? !group.sourcePage
        : mode === "upload_image"
          ? !groupImages[key]
          : true;
    }));
    if (missingVisualSource) {
      toast({
        title: "Chọn nguồn hình cho nhóm câu hỏi.",
        description: "Với mỗi nhóm cần hình, hãy chọn Trang PDF hoặc Upload hình riêng.",
        variant: "destructive",
      });
      return;
    }

    setIsSaving(true);
    try {
      const partsToSave = parts.map((part) => ({
        ...part,
        passageText: part.passageTitle &&
          !part.passageText.toLowerCase().startsWith(part.passageTitle.toLowerCase())
          ? `${part.passageTitle}${part.passageText ? `\n\n${part.passageText}` : ""}`
          : part.passageText,
        groups: part.groups.map((group, groupIndex) => {
          const sourceMode = getGroupVisualSourceMode(part.partNumber, groupIndex, group);
          const optionsAreStoredOnMultipleChoice = group.questions.some((question) =>
            question.type === "multiple_choice" &&
            Array.isArray(question.options) &&
            question.options.some((option: any) => Number(option?.requiredSelectionCount) > 1),
          );
          return {
          ...group,
          sourcePage: sourceMode === "pdf_page" ? group.sourcePage : null,
          instructions: [
            group.instructions?.trim(),
            group.choiceBank?.length && !optionsAreStoredOnMultipleChoice
              ? group.choiceBank.map((choice) => `${choice.id}. ${choice.text}`).join("\n")
              : "",
          ].filter(Boolean).join("\n\n") || null,
          questions: group.questions.map((question) => ({
            ...question,
            content: question.type === "single_choice"
              ? normalizeDropdownMarkerContent(question.content)
              : question.content,
            options: Array.isArray(question.options)
              ? question.options.map((rawOption: any) => {
                  const { answerKeySelected: _answerKeySelected, ...option } = rawOption;
                  return {
                    ...option,
                    ...((question.type === "fill_blank" || question.type === "dropdown") && group.choiceBank?.length
                      ? { answerMode: "shared_bank_dropdown", choices: group.choiceBank }
                      : {}),
                    ...(question.type === "single_choice" ? {
                      displayMode: question.displayMode ?? "radio",
                      dropdownLabelMode: question.dropdownLabelMode ?? "full",
                      ...(question.exclusiveChoiceSetId
                        ? { exclusiveChoiceSetId: question.exclusiveChoiceSetId }
                        : {}),
                    } : {}),
                  };
                })
              : question.options,
          })),
          };
        }),
      }));
      const visualGroups = partsToSave.flatMap((part) => part.groups
        .map((group, groupIndex) => ({ part, group, groupIndex }))
        .filter(({ group }) => group.requiresVisualSupport));
      const fallbackVisualGroups = visualGroups.filter(({ part, groupIndex }) =>
        getGroupVisualSourceMode(
          part.partNumber,
          groupIndex,
          part.groups[groupIndex],
        ) === "pdf_page",
      );
      const sourcePages = [...new Set(fallbackVisualGroups
        .map(({ group }) => group.sourcePage)
        .filter((page): page is number => typeof page === "number" && Number.isInteger(page) && page > 0))];
      if (sourcePages.length > 6) {
        throw new Error("Đề có quá nhiều trang hình cần gắn. Hãy chia nhỏ file hoặc bỏ chọn một số nhóm hình.");
      }
      if (fallbackVisualGroups.some(({ group }) => group.sourcePage && pageCount > 0 && group.sourcePage > pageCount)) {
        throw new Error("Có nhóm đang trỏ đến số trang không tồn tại. Hãy sửa lại số trang PDF hoặc bỏ chọn gắn hình.");
      }

      const imageByPage = new Map<number, string>();
      const writingSourceImageByPart = new Map<number, { url: string; name: string }>();
      for (const sourcePage of sourcePages) {
        if (pageCount > 0 && sourcePage > pageCount) continue;
        const renderedPage = renderedPdfPagesRef.current.get(sourcePage)?.file
          ?? (await ensurePdfPagePreview(file, sourcePage)).file;
        imageByPage.set(sourcePage, await uploadAttachment(renderedPage));
      }
      for (const part of partsToSave) {
        for (let groupIndex = 0; groupIndex < part.groups.length; groupIndex += 1) {
          const group = part.groups[groupIndex];
          if (!group.requiresVisualSupport) continue;
          const mode = getGroupVisualSourceMode(part.partNumber, groupIndex, group);
          const selectedImage = mode === "upload_image"
            ? groupImages[getGroupImageKey(part.partNumber, groupIndex)]
            : undefined;
          const imageUrl = mode === "upload_image" && selectedImage
            ? await uploadAttachment(selectedImage)
            : mode === "pdf_page" && group.sourcePage ? imageByPage.get(group.sourcePage) : undefined;
          if (imageUrl) {
            if (part.sectionType === "writing" && !writingSourceImageByPart.has(part.partNumber)) {
              writingSourceImageByPart.set(part.partNumber, {
                url: imageUrl,
                name: selectedImage?.name ?? `writing-source-page-${group.sourcePage ?? "image"}.jpg`,
              });
              continue;
            }
            group.questions = group.questions.map((question) => ({ ...question, mediaImageUrl: imageUrl }));
          }
        }
      }

      const partsWithAudio = await Promise.all(partsToSave.map(async (part) => {
        const audioFile = partAudioFiles[part.partNumber];
        const writingSourceImage = writingSourceImageByPart.get(part.partNumber);
        if (!audioFile && !writingSourceImage) return part;
        return {
          ...part,
          ...(audioFile ? {
            sessionAudioUrl: await uploadAttachment(audioFile),
            sessionAudioName: audioFile.name,
          } : {}),
          ...(writingSourceImage ? {
            readingPassageUrl: writingSourceImage.url,
            readingPassageName: writingSourceImage.name,
          } : {}),
        };
      }));

      const response = await apiRequest("POST", `/api/exams/${examId}/import-ielts-reading`, { parts: partsWithAudio });
      const result = await response.json();
      onImported(result.sectionIds ?? []);
      toast({ title: `Đã nhập ${parts.length} phần và ${result.questionCount ?? questionCount} câu hỏi vào bài thi.` });
      handleClose();
    } catch (error) {
      toast({ title: getErrorMessage(error, "Không thể lưu đề IELTS."), variant: "destructive" });
    } finally {
      setIsSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => { if (!nextOpen) handleClose(); }}>
      <DialogContent className="ielts-import-dialog !fixed !inset-0 !left-0 !top-0 !h-[100dvh] !w-screen !max-w-none !translate-x-0 !translate-y-0 flex flex-col overflow-hidden rounded-none p-0">
        <input
          ref={fileInputRef}
          type="file"
          accept=".pdf,application/pdf"
          className="hidden"
          onChange={handleFileInput}
          disabled={!isDraft || isBusy || !selectedSkill}
        />
        <style>{`
          @import url('https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;600;700&display=swap');
          .ielts-import-dialog, .ielts-import-dialog * {
            font-family: Roboto, sans-serif !important;
            font-size: 13px !important;
          }
        `}</style>
        <DialogHeader className="shrink-0 gap-1 border-b px-4 py-2.5 sm:px-6">
          <DialogTitle className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 shrink-0 text-violet-600" />
            Import bài thi IELTS hoàn chỉnh
          </DialogTitle>
          <DialogDescription>
            Chọn kỹ năng trước; AI sẽ phân tích file theo đúng kỹ năng đó. Hãy rà soát kết quả trước khi lưu.
          </DialogDescription>

          {parts.length > 0 && (
            <div className="flex flex-col gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary" className="max-w-[min(44vw,520px)] truncate">{file?.name}</Badge>
                {selectedSkill && <Badge variant="outline">Kỹ năng: {sectionTypeLabel(selectedSkill)}</Badge>}
                <Badge variant="outline">{parts.length} phần</Badge>
                <Badge variant="outline">
                  {currentAnswerSlotCount}
                  {sourceQuestionNumbers?.length ? ` / ${sourceQuestionNumbers.length} ô theo PDF` : " ô trả lời"}
                </Badge>
                {providerUsed && <Badge variant="outline">AI: {providerUsed === "openai" ? "OpenAI" : "Gemini"}</Badge>}
                <div className="ml-auto flex flex-wrap gap-1.5">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={!isDraft || isBusy}
                  >
                    Chọn file
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-7 px-2"
                    onClick={() => file && void analyzeFile(file)}
                    disabled={!file || isBusy}
                  >
                    Phân tích lại
                  </Button>
                </div>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {parts.map((part) => {
                  const count = part.groups.reduce(
                    (total, group) => total + group.questions.reduce(
                      (groupTotal, question) => groupTotal + getIELTSQuestionSlotCount(question),
                      0,
                    ),
                    0,
                  );
                  return (
                    <Button
                      key={part.partNumber}
                      type="button"
                      variant={activePartNumber === part.partNumber ? "default" : "outline"}
                      size="sm"
                      className="h-7 px-2.5"
                      onClick={() => setActivePartNumber(part.partNumber)}
                    >
                      Part {part.partNumber} · {sectionTypeLabel(part.sectionType)} · {count} câu
                    </Button>
                  );
                })}
              </div>
            </div>
          )}
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 sm:px-6">
          <div className="flex min-h-full flex-col gap-4">
              {!isDraft && (
                <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
                  Bài kiểm tra đang được công bố. Hãy chuyển về Nháp trước khi nhập để tránh thay đổi bài thi đang mở.
                </div>
              )}

              {displayWarnings.length > 0 && (
                <div className="space-y-1 rounded-md border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                  {displayWarnings.map((warning, index) => (
                    <p key={index} className="flex gap-2">
                      <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{warning}</span>
                    </p>
                  ))}
                </div>
              )}

              {parts.length === 0 ? (
                <div className="space-y-4">
                  <div className="rounded-lg border border-violet-200 bg-violet-50/70 p-4 text-sm dark:bg-violet-950/20">
                    <p className="font-semibold text-violet-900 dark:text-violet-200">Nhập file đề IELTS</p>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      Chọn Reading, Listening, Writing hoặc Speaking trước khi tải PDF. AI sẽ chỉ phân tích theo kỹ năng đã chọn; bạn vẫn cần rà soát nội dung và số câu trước khi lưu.
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Nội dung hiện có không bị xóa: nếu chỉ có một Session trống, phần đầu dùng lại Session đó; nếu không, các phần mới được thêm vào sau.
                    </p>
                    <p className="mt-2 text-xs text-muted-foreground">
                      Hệ thống ưu tiên Gemini; OpenAI đã cấu hình có thể xử lý phần văn bản trích xuất khi cần. File PDF gốc không được lưu; PDF scan không có lớp chữ cần Gemini.
                    </p>
                  </div>

                  <div className="max-w-sm space-y-1.5">
                    <Label htmlFor="ielts-import-skill" className="font-semibold">Kỹ năng</Label>
                    <select
                      id="ielts-import-skill"
                      value={selectedSkill}
                      onChange={(event) => setSelectedSkill(event.target.value as IELTSImportSkill | "")}
                      disabled={!isDraft || isBusy || Boolean(file)}
                      className="h-9 w-full rounded-md border bg-background px-3 text-sm"
                    >
                      <option value="">Chọn kỹ năng</option>
                      {IELTS_IMPORT_SKILLS.map((skill) => (
                        <option key={skill} value={skill}>
                          {sectionTypeLabel(skill)}
                        </option>
                      ))}
                    </select>
                  </div>

                  {!selectedSkill ? (
                    <div className="rounded-lg border border-dashed bg-muted/20 p-6 text-center text-sm text-muted-foreground">
                      Chọn kỹ năng IELTS để tiếp tục tải file.
                    </div>
                  ) : file ? (
                    <div className="flex items-center gap-3 rounded-md border bg-background p-3">
                      <FileText className="h-5 w-5 shrink-0 text-violet-600" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{file.name}</p>
                        <p className="text-xs text-muted-foreground">
                          {(file.size / 1024).toFixed(1)} KB {isAnalyzing ? "· Đang phân tích đề..." : ""}
                        </p>
                      </div>
                      {isAnalyzing ? (
                        <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
                      ) : (
                        <Button variant="ghost" size="icon" onClick={removeFile} disabled={isBusy} aria-label="Xóa file PDF">
                          <X className="h-4 w-4" />
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div
                      onDrop={handleDrop}
                      onDragOver={(event) => { event.preventDefault(); setIsDragOver(true); }}
                      onDragLeave={() => setIsDragOver(false)}
                      onClick={() => isDraft && fileInputRef.current?.click()}
                      className={`flex min-h-48 cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed p-6 text-center ${
                        isDragOver ? "border-violet-500 bg-violet-50" : "border-border hover:border-violet-400 hover:bg-muted/30"
                      } ${!isDraft ? "cursor-not-allowed opacity-50" : ""}`}
                    >
                      <Upload className="h-8 w-8 text-muted-foreground" />
                      <p className="text-sm font-medium">Kéo thả PDF đề {sectionTypeLabel(selectedSkill)} vào đây hoặc chọn file</p>
                      <p className="text-xs text-muted-foreground">PDF tối đa 15 MB · Cần cấu hình Gemini hoặc OpenAI (OpenAI cần PDF có lớp văn bản)</p>
                    </div>
                  )}

                  {analysisError && (
                    <div role="alert" className="flex gap-2 rounded-md border border-red-200 bg-red-50 p-3 text-red-900">
                      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                      <div className="min-w-0 space-y-1">
                        <p className="font-semibold">
                          Phân tích chưa hoàn tất{analysisError.stage ? ` · ${analysisError.stage}` : ""}
                        </p>
                        <p className="text-xs leading-relaxed">{analysisError.message}</p>
                        {analysisError.code && (
                          <p className="text-xs text-red-700">Mã chẩn đoán: {analysisError.code}</p>
                        )}
                      </div>
                    </div>
                  )}

                  {file && !parts.length && !isAnalyzing && (
                    <Button type="button" variant="outline" onClick={() => void analyzeFile(file)} disabled={!isDraft || isBusy}>
                      <Sparkles className="mr-2 h-4 w-4" />
                      Phân tích lại
                    </Button>
                  )}
                </div>
              ) : (
                <div className="flex min-h-0 flex-1 flex-col gap-4">
                  {currentPart && (
                    <div className="grid min-h-0 flex-1 gap-4 xl:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]">
                      <section className="flex min-h-0 flex-col gap-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <BookOpen className={`h-4 w-4 ${currentPart.sectionType === "writing" || currentPart.sectionType === "speaking" ? "text-purple-600" : "text-orange-600"}`} />
                            <Label
                              htmlFor={currentPart.sectionType === "listening" ? undefined : `passage-${currentPart.partNumber}`}
                              className="font-semibold"
                            >
                              {currentPart.sectionType === "reading"
                                ? `Bài đọc Part ${currentPart.partNumber}`
                                : currentPart.sectionType === "writing"
                                  ? `Đề bài / tư liệu Part ${currentPart.partNumber}`
                                  : currentPart.sectionType === "speaking"
                                    ? `Đề nói Part ${currentPart.partNumber}`
                                    : `File nghe Part ${currentPart.partNumber}`}
                            </Label>
                          </div>
                          <Badge variant="outline">{sectionTypeLabel(currentPart.sectionType)}</Badge>
                        </div>
                        {currentPart.sectionType === "listening" ? (
                          <div className="flex min-h-[320px] flex-1 flex-col gap-3 rounded-lg border border-dashed bg-muted/20 p-4">
                            <input
                              ref={(element) => { partAudioInputRefs.current[currentPart.partNumber] = element; }}
                              type="file"
                              accept="audio/*,.mp3,.wav,.ogg,.aac,.m4a,.flac,.mp4,.m4b"
                              className="hidden"
                              onChange={(event) => handlePartAudioInput(currentPart.partNumber, event)}
                              disabled={isBusy}
                            />
                            <p className="text-xs leading-relaxed text-muted-foreground">
                              PDF đề không nhất thiết có file nghe. Nếu có audio riêng cho phần này, bạn có thể đính kèm tại đây.
                            </p>
                            {partAudioFiles[currentPart.partNumber] ? (
                              <div className="flex flex-wrap items-center gap-2 rounded-md border bg-background p-3">
                                <FileText className="h-4 w-4 shrink-0 text-purple-600" />
                                <span className="min-w-0 flex-1 truncate text-xs font-medium" title={partAudioFiles[currentPart.partNumber].name}>
                                  {partAudioFiles[currentPart.partNumber].name}
                                </span>
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  onClick={() => partAudioInputRefs.current[currentPart.partNumber]?.click()}
                                  disabled={isBusy}
                                >
                                  Thay file
                                </Button>
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => removePartAudio(currentPart.partNumber)}
                                  disabled={isBusy}
                                >
                                  <X className="mr-1 h-3.5 w-3.5" />Bỏ file
                                </Button>
                              </div>
                            ) : (
                              <Button
                                type="button"
                                variant="outline"
                                className="w-fit"
                                onClick={() => partAudioInputRefs.current[currentPart.partNumber]?.click()}
                                disabled={isBusy}
                              >
                                <Upload className="mr-2 h-4 w-4" />Đính kèm audio
                              </Button>
                            )}
                            <p className="text-xs text-muted-foreground">MP3, WAV, OGG, M4A · tối đa 100 MB</p>
                          </div>
                        ) : (
                          <>
                            {currentPart.passageTitle && (
                              <Input
                                value={currentPart.passageTitle}
                                onChange={(event) => updatePart(currentPart.partNumber, { passageTitle: event.target.value })}
                              placeholder={currentPart.sectionType === "writing"
                                ? "Tiêu đề tư liệu"
                                : currentPart.sectionType === "speaking"
                                  ? "Tiêu đề phần nói"
                                  : "Tiêu đề bài đọc"}
                                aria-label={`Tiêu đề phần ${currentPart.partNumber}`}
                              />
                            )}
                            {currentPart.sectionType === "writing" && currentPartWritingSourceGroup && (
                              <div className="space-y-2 rounded-lg border bg-muted/20 p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <p className="text-xs font-medium">
                                    Ảnh nguồn Task {currentPartWritingSourceGroup.title.replace(/^Task\s*/i, "")}
                                    {currentPartWritingSourceMode === "pdf_page" && currentPartWritingSourcePage
                                      ? ` · trang ${currentPartWritingSourcePage}`
                                      : currentPartWritingSourceMode === "upload_image"
                                        ? ` · ${currentPartWritingSourceImageName || "hình riêng"}`
                                        : ""}
                                  </p>
                                  {currentPartWritingSourceMode === "pdf_page" && currentPartWritingSourcePage && (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="h-7"
                                      onClick={() => void renderPagePreview(currentPartWritingSourcePage)}
                                      disabled={isBusy || previewingPageNumber === currentPartWritingSourcePage}
                                    >
                                      {previewingPageNumber === currentPartWritingSourcePage
                                        ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                                        : <Eye className="mr-1.5 h-3.5 w-3.5" />}
                                      Tạo xem trước
                                    </Button>
                                  )}
                                </div>
                                {currentPartWritingSourcePreviewUrl ? (
                                  <img
                                    src={currentPartWritingSourcePreviewUrl}
                                    alt={currentPartWritingSourceMode === "pdf_page"
                                      ? `Trang PDF ${currentPartWritingSourcePage} có hình nguồn Writing`
                                      : currentPartWritingSourceImageName || "Hình nguồn Writing"}
                                    className="max-h-72 w-full rounded border bg-white object-contain"
                                  />
                                ) : currentPartWritingSourceError ? (
                                  <p className="rounded border border-red-200 bg-red-50 p-2 text-xs text-red-700">
                                    Không dựng được ảnh trang PDF: {currentPartWritingSourceError}. Hãy thử tạo lại hoặc chọn hình riêng ở nhóm câu hỏi.
                                  </p>
                                ) : currentPartWritingSourceMode === "pdf_page" && currentPartWritingSourcePage ? (
                                  <p className="text-xs text-muted-foreground">Đang tạo ảnh xem trước từ trang PDF...</p>
                                ) : currentPartWritingSourceMode === "upload_image" ? (
                                  <p className="text-xs text-muted-foreground">Chọn hình riêng ở nhóm câu hỏi để xem tư liệu.</p>
                                ) : (
                                  <p className="text-xs text-muted-foreground">Chọn Trang PDF hoặc Upload hình riêng ở nhóm câu hỏi để xem tư liệu.</p>
                                )}
                              </div>
                            )}
                            <Textarea
                              id={`passage-${currentPart.partNumber}`}
                              value={currentPart.passageText}
                              onChange={(event) => updatePart(currentPart.partNumber, { passageText: event.target.value })}
                              placeholder={currentPart.sectionType === "writing"
                                ? "Nội dung đề bài, biểu đồ hoặc tư liệu nguồn sẽ hiển thị ở bên trái..."
                                : currentPart.sectionType === "speaking"
                                  ? "Cue card hoặc tư liệu Speaking (nếu có)..."
                                  : "Nội dung bài đọc..."}
                              className="min-h-[320px] flex-1 resize-y whitespace-pre-wrap text-sm leading-6"
                            />
                          </>
                        )}
                      </section>

                      <section className="flex min-h-0 flex-col gap-3 overflow-y-auto pr-1">
                        <h3 className="text-sm font-semibold">Nhóm và câu hỏi</h3>
                        {currentPart.groups.map((group, groupIndex) => {
                          const firstQuestionNumber = getGroupFirstQuestionNumber(currentPart, groupIndex);
                          const groupImageKey = getGroupImageKey(currentPart.partNumber, groupIndex);
                          const groupImage = groupImages[groupImageKey];
                          const visualSourceMode = getGroupVisualSourceMode(currentPart.partNumber, groupIndex, group);
                          return (
                          <div key={groupIndex} className="space-y-3 rounded-lg border bg-background p-3">
                            <div className="grid gap-2 sm:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
                              <div className="space-y-1">
                                <Label className="text-xs">Tiêu đề nhóm</Label>
                                <Input
                                  value={group.title}
                                  onChange={(event) => updateGroup(currentPart.partNumber, groupIndex, { title: event.target.value })}
                                  maxLength={255}
                                />
                              </div>
                              <div className="space-y-1">
                                <Label className="text-xs">Hướng dẫn chung</Label>
                                <Textarea
                                  value={group.instructions ?? ""}
                                  onChange={(event) => updateGroup(currentPart.partNumber, groupIndex, { instructions: event.target.value })}
                                  rows={2}
                                  className="resize-y"
                                />
                              </div>
                            </div>

                            <div className={`space-y-2 rounded-md border p-3 ${
                              group.requiresVisualSupport ? "border-blue-200 bg-blue-50/60" : "bg-muted/10"
                            }`}>
                              <div className="flex items-center gap-2">
                                <Checkbox
                                  checked={group.requiresVisualSupport}
                                  onCheckedChange={(checked) => {
                                    const requiresVisualSupport = checked === true;
                                    updateGroup(currentPart.partNumber, groupIndex, { requiresVisualSupport });
                                    if (!requiresVisualSupport) {
                                      setVisualSourceModes((current) => {
                                        const next = { ...current };
                                        delete next[groupImageKey];
                                        return next;
                                      });
                                      removeGroupImage(currentPart.partNumber, groupIndex);
                                    }
                                  }}
                                />
                                <Label className="text-xs font-medium">Nhóm này cần hình hoặc sơ đồ</Label>
                              </div>
                              {group.requiresVisualSupport && (
                                <div className="flex flex-col gap-2">
                                  <div className="flex flex-wrap items-center gap-4">
                                    <label className="flex items-center gap-2 text-xs font-medium">
                                      <Checkbox
                                        checked={visualSourceMode === "pdf_page"}
                                        onCheckedChange={(checked) => {
                                          if (checked === true) chooseGroupVisualSource(currentPart.partNumber, groupIndex, "pdf_page");
                                        }}
                                        disabled={isBusy}
                                      />
                                      Trang PDF
                                    </label>
                                    <label className="flex items-center gap-2 text-xs font-medium">
                                      <Checkbox
                                        checked={visualSourceMode === "upload_image"}
                                        onCheckedChange={(checked) => {
                                          if (checked === true) chooseGroupVisualSource(currentPart.partNumber, groupIndex, "upload_image");
                                        }}
                                        disabled={isBusy}
                                      />
                                      Upload hình riêng
                                    </label>
                                  </div>
                                  {visualSourceMode === "pdf_page" && (
                                    <div className="flex flex-wrap items-center gap-2">
                                      <Label className="shrink-0 text-xs">Trang PDF</Label>
                                      <Input
                                        type="number"
                                        min={1}
                                        max={pageCount || undefined}
                                        value={group.sourcePage ?? ""}
                                        onChange={(event) => updateGroup(currentPart.partNumber, groupIndex, {
                                          sourcePage: event.target.value ? Number.parseInt(event.target.value, 10) : null,
                                        })}
                                        className="h-8 w-24"
                                      />
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-8"
                                        onClick={() => group.sourcePage && void renderPagePreview(group.sourcePage)}
                                        disabled={!group.sourcePage || isBusy || previewingPageNumber === group.sourcePage}
                                      >
                                        {previewingPageNumber === group.sourcePage
                                          ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                                          : <Eye className="mr-1.5 h-3.5 w-3.5" />}
                                        Xem trước
                                      </Button>
                                      <span className="text-xs text-muted-foreground">
                                        {currentPart.sectionType === "writing"
                                          ? "Hình nguồn của nhóm Writing đầu tiên sẽ hiển thị bên trái; hình ở nhóm sau gắn vào câu."
                                          : "Ảnh trang PDF được dùng làm hình của nhóm này."}
                                      </span>
                                    </div>
                                  )}
                                  {visualSourceMode === "upload_image" && (
                                    <div className="flex flex-wrap items-center gap-2">
                                      <input
                                        ref={(element) => { groupImageInputRefs.current[groupImageKey] = element; }}
                                        type="file"
                                        accept="image/*"
                                        className="hidden"
                                        onChange={(event) => handleGroupImageInput(currentPart.partNumber, groupIndex, event)}
                                        disabled={isBusy}
                                      />
                                      <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-8"
                                        onClick={() => groupImageInputRefs.current[groupImageKey]?.click()}
                                        disabled={isBusy}
                                      >
                                        <ImagePlus className="mr-1.5 h-3.5 w-3.5" />
                                        {groupImage ? "Thay hình riêng" : "Chọn hình"}
                                      </Button>
                                      {groupImage ? (
                                        <>
                                          <span className="max-w-full truncate text-xs text-muted-foreground sm:max-w-[240px]" title={groupImage.name}>
                                            {groupImage.name}
                                          </span>
                                          <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="h-8 px-2"
                                            onClick={() => removeGroupImage(currentPart.partNumber, groupIndex)}
                                            disabled={isBusy}
                                            aria-label="Bỏ hình riêng"
                                          >
                                            <X className="mr-1 h-3.5 w-3.5" />
                                            Bỏ hình
                                          </Button>
                                        </>
                                      ) : (
                                        <span className="text-xs text-muted-foreground">Tải lên hình sẽ thay cho nguồn Trang PDF.</span>
                                      )}
                                    </div>
                                  )}
                                  {!visualSourceMode && (
                                    <p className="text-xs text-muted-foreground">Chọn một nguồn hình cho nhóm này.</p>
                                  )}
                                </div>
                              )}
                            </div>

                            {group.choiceBank && group.choiceBank.length > 0 && (
                              <div className="space-y-2 rounded-md border border-violet-200 bg-violet-50/40 p-3">
                                <div>
                                  <Label className="text-xs font-medium">Đáp án dùng chung — sẽ hiển thị một lần</Label>
                                  <p className="text-xs text-muted-foreground">Các câu trong nhóm sẽ chọn mã A, B, C… từ danh sách này.</p>
                                </div>
                                <div className="grid gap-2 sm:grid-cols-2">
                                  {group.choiceBank.map((choice, choiceIndex) => (
                                    <div key={choiceIndex} className="flex items-center gap-2">
                                      <Badge variant="secondary" className="w-8 justify-center">{choice.id}</Badge>
                                      <Input
                                        value={choice.text}
                                        onChange={(event) => {
                                          const choiceBank = [...(group.choiceBank ?? [])];
                                          choiceBank[choiceIndex] = { ...choice, text: event.target.value };
                                          updateGroup(currentPart.partNumber, groupIndex, { choiceBank });
                                        }}
                                      />
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            {group.questions.map((question, questionIndex) => {
                              const questionStartNumber = firstQuestionNumber + group.questions
                                .slice(0, questionIndex)
                                .reduce((count, previous) => count + getIELTSQuestionSlotCount(previous), 0);
                              const questionSlotCount = getIELTSQuestionSlotCount(question);
                              const questionNumberLabel = questionSlotCount > 1
                                ? `${questionStartNumber}–${questionStartNumber + questionSlotCount - 1}`
                                : String(questionStartNumber);
                              const hasSharedBankBlanks = question.type === "dropdown" &&
                                Array.isArray(question.options) &&
                                question.options.some((blank: any) =>
                                  blank?.answerMode === "shared_bank_dropdown" ||
                                  (Array.isArray(blank?.choices) && blank.choices.length > 0),
                                );
                              const hasSharedBankSingleChoice = question.type === "single_choice" &&
                                question.displayMode === "dropdown" &&
                                Array.isArray(question.options) &&
                                Boolean(group.choiceBank?.length);
                              const siblingSelectedAnswers = question.exclusiveChoiceSetId
                                ? group.questions
                                    .filter((sibling, siblingIndex) =>
                                      siblingIndex !== questionIndex &&
                                      sibling.exclusiveChoiceSetId === question.exclusiveChoiceSetId,
                                    )
                                    .map((sibling) => sibling.correctAnswer?.trim().toUpperCase())
                                    .filter((answer): answer is string => Boolean(answer))
                                : [];
                              const requiredSelectionCount = question.type === "multiple_choice" &&
                                Array.isArray(question.options)
                                ? Number(question.options.find((option: any) => Number(option?.requiredSelectionCount) > 0)?.requiredSelectionCount ?? 0)
                                : 0;
                              const savedCorrectAnswers = (question.correctAnswer ?? "")
                                .split(",").map((answer) => answer.trim()).filter(Boolean);
                              const draftCorrectAnswers = Array.isArray(question.options)
                                ? question.options.filter((option: any) => option?.answerKeySelected).map((option: any) => String(option.id))
                                : [];
                              const selectedCorrectAnswers = savedCorrectAnswers.length >= requiredSelectionCount && requiredSelectionCount > 0
                                ? savedCorrectAnswers
                                : draftCorrectAnswers;
                              return (
                              <div key={questionIndex} className="space-y-2 rounded-md border bg-muted/30 p-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    <Badge className="h-7 min-w-7 justify-center rounded-full border-blue-200 bg-blue-100 px-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-100">
                                      {questionNumberLabel}
                                    </Badge>
                                    <Badge variant="outline">
                                      {hasSharedBankBlanks
                                        ? "Dropdown chọn đáp án"
                                        : hasSharedBankSingleChoice
                                          ? "Dropdown chọn đáp án"
                                        : requiredSelectionCount > 1
                                          ? `Nhiều lựa chọn · ${requiredSelectionCount}`
                                          : getQuestionTypeLabel(question.type)}
                                    </Badge>
                                  </div>
                                  <div className="flex items-center gap-2">
                                    <Label className="text-xs">Điểm</Label>
                                    <Input
                                      type="number"
                                      min="0.01"
                                      max="999.99"
                                      step="0.01"
                                      value={question.score}
                                      onChange={(event) => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { score: event.target.value })}
                                      className="h-8 w-20"
                                    />
                                  </div>
                                </div>

                                {question.type === "single_choice" && question.exclusiveChoiceSetId ? (
                                  <p className="text-xs text-muted-foreground">
                                    Kiểu trả lời: Dropdown — hai ô trong cặp không được chọn trùng chữ cái.
                                  </p>
                                ) : question.type === "single_choice" && (
                                  <div className="flex flex-wrap items-center gap-2">
                                    <Label className="text-xs">Hiển thị đáp án:</Label>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant={(question.displayMode ?? "radio") === "radio" ? "default" : "outline"}
                                      onClick={() => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, {
                                        displayMode: "radio",
                                      })}
                                    >
                                      Nút chọn
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant={question.displayMode === "dropdown" ? "default" : "outline"}
                                      onClick={() => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, {
                                        displayMode: "dropdown",
                                        dropdownLabelMode: group.choiceBank?.length ? "id" : "full",
                                      })}
                                    >
                                      Dropdown
                                    </Button>
                                  </div>
                                )}

                                {question.exclusiveChoiceSetId ? (
                                  <div className="rounded-md border bg-background px-3 py-2 text-sm leading-6">
                                    Ô trả lời câu {questionNumberLabel} — chọn một mã từ danh sách đáp án chung.
                                  </div>
                                ) : hasSharedBankBlanks && Array.isArray(question.options) ? (
                                  <div className="space-y-2">
                                    <SharedBankSummary
                                      content={question.content}
                                      options={question.options}
                                      choiceBank={
                                        group.choiceBank?.length
                                          ? group.choiceBank
                                          : question.options.find((blank: any) => Array.isArray(blank?.choices))?.choices ?? []
                                      }
                                      onSelect={(blankId, answerId) => {
                                        const options = question.options.map((blank: any) =>
                                          String(blank.id) === blankId
                                            ? { ...blank, answers: answerId ? [answerId] : [] }
                                            : blank,
                                        );
                                        updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { options });
                                      }}
                                    />
                                    <details className="text-xs text-muted-foreground">
                                      <summary className="cursor-pointer">Chỉnh sửa văn bản gốc</summary>
                                      <Textarea
                                        value={question.content}
                                        onChange={(event) => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { content: event.target.value })}
                                        rows={2}
                                        className="mt-2 resize-y"
                                        aria-label="Chỉnh sửa đoạn văn câu hỏi"
                                      />
                                    </details>
                                  </div>
                                ) : (
                                  <Textarea
                                    value={question.type === "single_choice"
                                      ? normalizeDropdownMarkerContent(question.content)
                                      : question.content}
                                    onChange={(event) => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { content: event.target.value })}
                                    rows={2}
                                    className="resize-y"
                                    aria-label="Nội dung câu hỏi"
                                  />
                                )}
                                {question.type === "single_choice" && question.displayMode === "dropdown" && !question.exclusiveChoiceSetId && (
                                  <p className="text-xs text-muted-foreground">
                                    Dùng dấu [[select]] trong câu để đặt ô dropdown đúng vị trí; nếu không có dấu, ô sẽ xuất hiện sau câu.
                                  </p>
                                )}
                                {hasSharedBankBlanks && (
                                  <p className="text-xs text-muted-foreground">
                                    Mỗi số trong đoạn văn có dropdown chọn đáp án riêng.
                                  </p>
                                )}

                                {(question.type === "single_choice" || question.type === "multiple_choice") &&
                                  !question.exclusiveChoiceSetId &&
                                  !(requiredSelectionCount > 1 && group.choiceBank?.length) &&
                                  Array.isArray(question.options) && (
                                  <div className="grid gap-2 sm:grid-cols-2">
                                    {question.options.map((option: any, optionIndex: number) => (
                                      <div key={optionIndex} className="flex items-center gap-2">
                                        {normalizeChoiceLabel(option.id) !== normalizeChoiceLabel(option.text) && (
                                          <Badge variant="secondary" className="w-8 justify-center">{option.id}</Badge>
                                        )}
                                        <Input
                                          value={option.text ?? ""}
                                          onChange={(event) => {
                                            const options = [...question.options];
                                            options[optionIndex] = { ...option, text: event.target.value };
                                            updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { options });
                                          }}
                                        />
                                      </div>
                                    ))}
                                  </div>
                                )}

                                {(question.type === "fill_blank" || question.type === "dropdown") &&
                                  !hasSharedBankBlanks &&
                                  Array.isArray(question.options) && question.options.map((blank: any, blankIndex: number) => (
                                  <div key={blankIndex} className="flex items-center gap-2">
                                    <Badge variant="secondary" className="w-8 justify-center">{blank.id}</Badge>
                                    {hasSharedBankBlanks ? (
                                      <select
                                        value={(blank.answers ?? [])[0] ?? ""}
                                        onChange={(event) => {
                                          const options = [...question.options];
                                          options[blankIndex] = {
                                            ...blank,
                                            answers: event.target.value ? [event.target.value] : [],
                                          };
                                          updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { options });
                                        }}
                                        className="h-10 min-w-0 flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm"
                                        aria-label={`Đáp án đúng câu ${blank.id}`}
                                      >
                                        <option value="">Chọn mã đáp án đúng</option>
                                        {(group.choiceBank ?? []).map((choice) => (
                                          <option key={choice.id} value={choice.id}>
                                            {choice.id} — {choice.text}
                                          </option>
                                        ))}
                                      </select>
                                    ) : (
                                      <Input
                                        value={(blank.answers ?? []).join(" | ")}
                                        onChange={(event) => {
                                          const options = [...question.options];
                                          options[blankIndex] = {
                                            ...blank,
                                            answers: event.target.value.split("|").map((answer: string) => answer.trim()).filter(Boolean),
                                          };
                                          updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { options });
                                        }}
                                        placeholder="Đáp án được chấp nhận, dùng | để phân cách"
                                      />
                                    )}
                                  </div>
                                ))}

                                {question.type === "matching" && Array.isArray(question.options) && question.options.map((pair: any, pairIndex: number) => (
                                  <div key={pairIndex} className="grid gap-2 sm:grid-cols-2">
                                    <Input
                                      value={pair.left?.text ?? ""}
                                      onChange={(event) => {
                                        const options = [...question.options];
                                        options[pairIndex] = { ...pair, left: { ...pair.left, text: event.target.value } };
                                        updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { options });
                                      }}
                                      placeholder="Vế trái"
                                    />
                                    <Input
                                      value={pair.right?.text ?? ""}
                                      onChange={(event) => {
                                        const options = [...question.options];
                                        options[pairIndex] = { ...pair, right: { ...pair.right, text: event.target.value } };
                                        updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { options });
                                      }}
                                      placeholder="Vế phải"
                                    />
                                  </div>
                                ))}

                                {hasSharedBankSingleChoice ? (
                                  <div className="space-y-1">
                                    <Label className="text-xs">Đáp án đúng câu {questionNumberLabel}</Label>
                                    <select
                                      value={question.correctAnswer ?? ""}
                                      onChange={(event) => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, {
                                        correctAnswer: event.target.value || null,
                                      })}
                                      aria-label={`Đáp án đúng câu ${questionNumberLabel}`}
                                      className="h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
                                    >
                                      <option value="">Chọn đáp án đúng</option>
                                      {(group.choiceBank ?? []).map((choice) => (
                                        <option
                                          key={choice.id}
                                          value={choice.id}
                                          disabled={siblingSelectedAnswers.includes(choice.id.toUpperCase())}
                                        >
                                          {choice.id} — {choice.text}
                                        </option>
                                      ))}
                                    </select>
                                  </div>
                                ) : requiredSelectionCount > 1 ? (
                                  <div className="space-y-2">
                                    <Label className="text-xs">Đáp án đúng — chọn đúng {requiredSelectionCount} lựa chọn</Label>
                                    {(question.options ?? []).map((option: any) => {
                                      const selected = selectedCorrectAnswers.includes(String(option.id));
                                      return (
                                        <label key={option.id} className="flex items-center gap-2 rounded border px-2 py-1.5 text-sm">
                                          <input
                                            type="checkbox"
                                            checked={selected}
                                            disabled={!selected && selectedCorrectAnswers.length >= requiredSelectionCount}
                                            onChange={() => {
                                              const next = selected
                                                ? selectedCorrectAnswers.filter((answer) => answer !== String(option.id))
                                                : [...selectedCorrectAnswers, String(option.id)];
                                              updateQuestion(currentPart.partNumber, groupIndex, questionIndex, {
                                                correctAnswer: next.length === requiredSelectionCount ? next.join(",") : null,
                                                options: question.options.map((currentOption: any) => ({
                                                  ...currentOption,
                                                  answerKeySelected: next.includes(String(currentOption.id)),
                                                })),
                                              });
                                            }}
                                          />
                                          <span className="font-medium">{option.id}.</span>
                                          <span>{option.text}</span>
                                        </label>
                                      );
                                    })}
                                  </div>
                                ) : question.type !== "essay" && question.type !== "fill_blank" && question.type !== "dropdown" && (
                                  <div className="space-y-1">
                                    <Label className="text-xs">Đáp án đúng (để trống nếu tài liệu không có)</Label>
                                    <Input
                                      value={question.correctAnswer ?? ""}
                                      onChange={(event) => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, {
                                        correctAnswer: event.target.value || null,
                                      })}
                                      placeholder="Rà soát hoặc nhập đáp án"
                                    />
                                  </div>
                                )}

                                {question.reviewNotes?.length > 0 && (
                                  <div className="space-y-1 text-xs text-amber-800">
                                    {question.reviewNotes.filter((note) => !(
                                      hasSharedBankBlanks &&
                                      Array.isArray(question.options) &&
                                      question.options.every((blank: any) => Array.isArray(blank.answers) && blank.answers.length > 0) &&
                                      note === "Kiểm tra vị trí chỗ trống và các đáp án được chấp nhận."
                                    ) && !(
                                      requiredSelectionCount > 1 &&
                                      selectedCorrectAnswers.length === requiredSelectionCount &&
                                      note === "PDF không có đáp án chính thức; nhập đáp án đúng trước khi công bố."
                                    )).map((note, noteIndex) => (
                                      <p key={noteIndex} className="flex gap-1.5">
                                        <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{note}
                                      </p>
                                    ))}
                                  </div>
                                )}
                              </div>
                              );
                            })}
                          </div>
                          );
                        })}
                      </section>
                    </div>
                  )}
                </div>
              )}
          </div>
        </div>

        <DialogFooter className="shrink-0 border-t px-6 py-4">
          <Button type="button" variant="outline" onClick={handleClose} disabled={isBusy}>
            Hủy
          </Button>
          {parts.length > 0 && (
            <Button
              type="button"
              onClick={() => void saveImport()}
              disabled={!isDraft || isBusy || blockingQuestionWarnings.length > 0}
            >
              {isSaving ? (
                <><Loader2 className="mr-2 h-4 w-4 animate-spin" />Đang lưu đề...</>
              ) : (
                <>Lưu {parts.length} phần vào bài kiểm tra</>
              )}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
