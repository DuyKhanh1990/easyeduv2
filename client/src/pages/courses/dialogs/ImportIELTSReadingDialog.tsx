import { useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import * as pdfjsLib from "pdfjs-dist";
import PdfWorker from "pdfjs-dist/build/pdf.worker.min.mjs?worker";
import { AlertCircle, BookOpen, Crop, Eye, FileText, ImagePlus, Loader2, Sparkles, Upload, X } from "lucide-react";
import { apiRequest, getAuthHeaders } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import {
  choosePdfImageForGroupOnSourcePage,
  choosePdfImageForGroup,
  extractPdfImagesFromPages,
  extractPdfPageImages,
} from "@/lib/pdf-image-extraction";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  getIELTSQuestionAnswerSlotCount,
  inferIELTSAnswerFormat,
  isIELTSMarkdownTable,
  IELTS_IMPORT_SKILLS,
  type IELTSAnswerFormat,
  type IELTSImportSkill,
} from "@shared/ielts-import";
import {
  AnswerKeyMultipleChoice,
  AnswerKeySelect,
  AnswerKeyTextInput,
  type IELTSAnswerChoice,
} from "./IELTSAnswerKeyControls";
import { IELTSListeningFullPreview } from "./IELTSListeningFullPreview";
import { IELTSReadingFullPreview } from "./IELTSReadingFullPreview";
import { IELTSWritingFullPreview } from "./IELTSWritingFullPreview";
import { PdfPageCropDialog } from "./PdfPageCropDialog";
import { IELTSQuestionContent, type IELTSContentMarker } from "@/pages/courses/IELTSQuestionContent";

if (typeof window !== "undefined" && !pdfjsLib.GlobalWorkerOptions.workerPort) {
  pdfjsLib.GlobalWorkerOptions.workerPort = new PdfWorker();
}

const MAX_FILE_SIZE = 15 * 1024 * 1024;
const MAX_AUDIO_FILE_SIZE = 100 * 1024 * 1024;
type IELTSSectionType = IELTSImportSkill;
type VisualSourceMode = "pdf_image" | "upload_image";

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
  questionNumbers?: number[];
  answerFormat?: IELTSAnswerFormat;
};

type IELTSQuestionGroup = {
  title: string;
  instructions: string | null;
  choiceBank?: { id: string; text: string }[];
  answerFormat?: IELTSAnswerFormat;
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

function getAnswerFormatLabel(format: IELTSAnswerFormat) {
  const responseLabel = ({
    single_select: "Chọn một đáp án",
    multi_select: "Chọn nhiều đáp án",
    text_entry: "Điền từ",
    matching: "Nối cặp",
    unknown: "Cần phân loại",
  } as const)[format.responseType];
  if (format.responseType === "single_select" && format.control === "dropdown") {
    return `${responseLabel} · Dropdown`;
  }
  if (format.responseType === "single_select" && format.control === "radio") {
    return `${responseLabel} · Nút chọn`;
  }
  if (format.responseType === "multi_select") return `${responseLabel} · Checkbox`;
  return responseLabel;
}

function getIELTSQuestionSlotCount(question: IELTSQuestion): number {
  return getIELTSQuestionAnswerSlotCount(question);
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
  const match = title.match(/questions?\s*(\d{1,3})(?:\s*[–—-]\s*(\d{1,3})|\s+and\s+(\d{1,3}))?/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2] ?? match[3] ?? match[1]);
  return start > 0 && end >= start ? { start, end } : null;
}

function SharedBankSummary({
  content,
  options,
  choiceBank,
  reusePolicy,
  onSelect,
}: {
  content: string;
  options: any[];
  choiceBank: { id: string; text: string }[];
  reusePolicy: IELTSAnswerFormat["reusePolicy"];
  onSelect: (blankId: string, answerId: string) => void;
}) {
  const renderedIds = new Set<string>();
  let nextSlotIndex = 0;
  const renderMarker = (marker: IELTSContentMarker) => {
    if (marker.kind !== "select") return <span>{marker.token}</span>;
    const blank = options[nextSlotIndex++];
    if (!blank) return <span>{marker.token}</span>;
    const blankId = String(blank.id);
    const usedBySiblingIds = reusePolicy === "unique"
      ? options
          .filter((option) => String(option?.id) !== blankId)
          .flatMap((option) => Array.isArray(option?.answers) ? option.answers.map(String) : [])
          .map((answer) => answer.toUpperCase())
      : [];
    renderedIds.add(blankId);
    return (
      <AnswerKeySelect
        label={`Đáp án đúng câu ${blankId}`}
        inline
        placeholder={`Câu ${blankId} · chọn đáp án`}
        value={(blank?.answers ?? [])[0] ?? ""}
        choices={choiceBank}
        disabledChoiceIds={usedBySiblingIds}
        onChange={(answerId) => onSelect(blankId, answerId)}
      />
    );
  };
  const missingOptions = options.filter((option) => !renderedIds.has(String(option?.id)));

  return (
    <div className="rounded-md border bg-background px-3 py-3 text-sm leading-8 text-foreground whitespace-pre-wrap">
      <IELTSQuestionContent content={content} renderMarker={renderMarker} />
      {missingOptions.length > 0 && (
        <span className="ml-2 inline-flex flex-wrap gap-2">
          {missingOptions.map((blank) => (
            <AnswerKeySelect
              key={`fallback-slot-${blank.id}`}
              label={`Đáp án đúng câu ${blank.id}`}
              placeholder={`Câu ${blank.id} · chọn đáp án`}
              inline
              value={(blank.answers ?? [])[0] ?? ""}
              choices={choiceBank}
              onChange={(answerId) => onSelect(String(blank.id), answerId)}
            />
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
  const [pdfImagesByPage, setPdfImagesByPage] = useState<Record<number, File[]>>({});
  const [pdfImagePreviewUrlsByPage, setPdfImagePreviewUrlsByPage] = useState<Record<number, string[]>>({});
  const [pdfImageExtractionErrors, setPdfImageExtractionErrors] = useState<Record<number, string>>({});
  const [extractingPdfPageNumber, setExtractingPdfPageNumber] = useState<number | null>(null);
  const [cropTarget, setCropTarget] = useState<{ partNumber: number; groupIndex: number; pageNumber: number } | null>(null);
  const [visualSourceModes, setVisualSourceModes] = useState<Record<string, VisualSourceMode>>({});
  const [partAudioFiles, setPartAudioFiles] = useState<Record<number, File>>({});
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
  const [warningConfirmationOpen, setWarningConfirmationOpen] = useState(false);
  const [showFullExamPreview, setShowFullExamPreview] = useState(false);
  const groupEditorRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const pendingPreviewEditTargetRef = useRef<{ partNumber: number; groupIndex: number } | null>(null);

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
          ? "pdf_image"
          : undefined)
    : undefined;
  const currentPartWritingSourcePage = currentPartWritingSourceMode === "pdf_image"
    ? currentPartWritingSourceGroup?.sourcePage ?? null
    : null;
  const currentPartWritingSourcePreviewUrl = (currentPartWritingSourceMode === "upload_image" ||
    currentPartWritingSourceMode === "pdf_image") && currentPartWritingSourceGroupKey
    ? groupImagePreviewUrls[currentPartWritingSourceGroupKey]
    : undefined;
  const currentPartWritingSourceError = currentPartWritingSourcePage
    ? pdfImageExtractionErrors[currentPartWritingSourcePage]
    : undefined;
  const currentPartWritingSourceImageName = (currentPartWritingSourceMode === "upload_image" ||
    currentPartWritingSourceMode === "pdf_image") && currentPartWritingSourceGroupKey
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
  const readingRecognitionSummary = useMemo(() => {
    if (selectedSkill !== "reading") return null;
    const counts: Record<IELTSAnswerFormat["responseType"], number> = {
      single_select: 0,
      multi_select: 0,
      text_entry: 0,
      matching: 0,
      unknown: 0,
    };
    for (const part of parts) {
      for (const group of part.groups) {
        const firstQuestion = group.questions[0];
        const answerFormat = group.answerFormat ??
          firstQuestion?.answerFormat ??
          (firstQuestion
            ? inferIELTSAnswerFormat(firstQuestion, (group.choiceBank?.length ?? 0) > 0)
            : null);
        if (!answerFormat) continue;
        const slotCount = group.questions.reduce(
          (count, question) => count + getIELTSQuestionSlotCount(question),
          0,
        );
        counts[answerFormat.responseType] += slotCount;
      }
    }
    return counts;
  }, [parts, selectedSkill]);
  const sourceQuestionWarnings = useMemo(() => {
    if ((selectedSkill !== "reading" && selectedSkill !== "listening") || !sourceQuestionNumbers?.length) return [];
    const assignedNumbers = parts.flatMap((part) => part.groups.flatMap((group) => {
      const range = getQuestionRangeFromTitle(group.title);
      return range
        ? Array.from({ length: range.end - range.start + 1 }, (_, index) => range.start + index)
        : [];
    }));
    const assignedSlotNumbers = parts.flatMap((part) => part.groups.flatMap((group) =>
      group.questions.flatMap((question) => {
        const options = Array.isArray(question.options) ? question.options as any[] : [];
        const answerSlotNumbers = options.find((option) =>
          Array.isArray(option?.answerSlotNumbers),
        )?.answerSlotNumbers;
        if (Array.isArray(answerSlotNumbers) && answerSlotNumbers.length) {
          return answerSlotNumbers.map(Number).filter(Number.isInteger);
        }
        if (question.type === "fill_blank" || question.type === "dropdown") {
          const optionIds = options.map((option) => Number(option?.id));
          if (optionIds.length && optionIds.every((number) => Number.isInteger(number) && number > 0)) {
            return optionIds;
          }
        }
        return Array.isArray(question.questionNumbers)
          ? question.questionNumbers.map(Number).filter(Number.isInteger)
          : [];
      }),
    ));
    const assignedCounts = new Map<number, number>();
    for (const number of assignedNumbers) {
      assignedCounts.set(number, (assignedCounts.get(number) ?? 0) + 1);
    }
    const assignedSlotCounts = new Map<number, number>();
    for (const number of assignedSlotNumbers) {
      assignedSlotCounts.set(number, (assignedSlotCounts.get(number) ?? 0) + 1);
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
    const missingSlots = sourceQuestionNumbers.filter((number) => !assignedSlotCounts.has(number));
    const duplicatedSlots = [...assignedSlotCounts.entries()]
      .filter(([number, count]) => expectedNumbers.has(number) && count > 1)
      .map(([number]) => number);
    const unexpectedSlots = [...assignedSlotCounts.keys()]
      .filter((number) => !expectedNumbers.has(number));
    if (missingSlots.length || duplicatedSlots.length || unexpectedSlots.length) {
      const details = [
        missingSlots.length ? `thiếu ${missingSlots.slice(0, 8).join(", ")}` : "",
        duplicatedSlots.length ? `trùng ${duplicatedSlots.slice(0, 8).join(", ")}` : "",
        unexpectedSlots.length ? `ngoài dải ${unexpectedSlots.slice(0, 8).join(", ")}` : "",
      ].filter(Boolean).join("; ");
      const skillLabel = selectedSkill === "reading" ? "Reading" : "Listening";
      warnings.push(`Các số gắn vào ô trả lời ${skillLabel} chưa khớp PDF${details ? ` (${details})` : ""}.`);
    }
    if (currentAnswerSlotCount !== sourceQuestionNumbers.length) {
      warnings.push(
        `PDF có ${sourceQuestionNumbers.length} số câu, nhưng hiện có ${currentAnswerSlotCount} ô trả lời.`,
      );
    }
    return warnings;
  }, [currentAnswerSlotCount, parts, selectedSkill, sourceQuestionNumbers]);
  const sourceInventoryWarning =
    (selectedSkill === "reading" || selectedSkill === "listening") &&
    !sourceQuestionNumbers?.length
      ? [`Không trích được danh sách số câu từ PDF; cần phân tích lại trước khi lưu ${selectedSkill === "reading" ? "Reading" : "Listening"}.`]
      : [];
  const blockingQuestionWarnings = [
    ...slotValidationWarnings,
    ...sourceQuestionWarnings,
    ...questionNumberingWarnings,
  ];
  const hasBlockingQuestionNumberError =
    (selectedSkill === "listening" &&
      (!sourceQuestionNumbers?.length || blockingQuestionWarnings.length > 0)) ||
    (selectedSkill === "reading" &&
      (!sourceQuestionNumbers?.length ||
        slotValidationWarnings.length > 0 ||
        sourceQuestionWarnings.length > 0));
  const audioAttachmentWarnings = parts
    .filter((part) => part.sectionType === "listening" && !partAudioFiles[part.partNumber])
    .map((part) => `Part ${part.partNumber} là Listening nhưng chưa có audio; bạn có thể đính kèm tại đây hoặc bổ sung sau trong phần chỉnh sửa Session.`);
  const displayWarnings = [...new Set([
    ...warnings,
    ...blockingQuestionWarnings,
    ...sourceInventoryWarning,
    ...audioAttachmentWarnings,
  ])];
  const isDraft = examStatus === "draft";
  const getGroupImageKey = (partNumber: number, groupIndex: number) => `${partNumber}-${groupIndex}`;
  function getGroupVisualSourceMode(partNumber: number, groupIndex: number, group: IELTSQuestionGroup): VisualSourceMode | null {
    const key = getGroupImageKey(partNumber, groupIndex);
    return visualSourceModes[key]
      ?? (groupImages[key] ? "upload_image" : group.sourcePage ? "pdf_image" : null);
  }

  function getFullPreviewGroupImages(): Record<string, string> {
    const images: Record<string, string> = {};
    parts.forEach((part) => part.groups.forEach((group, groupIndex) => {
      const key = getGroupImageKey(part.partNumber, groupIndex);
      const mode = getGroupVisualSourceMode(part.partNumber, groupIndex, group);
      const imageUrl = (mode === "upload_image" || mode === "pdf_image")
        ? groupImagePreviewUrls[key]
        : undefined;
      if (imageUrl) images[key] = imageUrl;
    }));
    return images;
  }

  function editPreviewGroup(partNumber: number, groupIndex: number) {
    pendingPreviewEditTargetRef.current = { partNumber, groupIndex };
    setActivePartNumber(partNumber);
    setShowFullExamPreview(false);
  }

  function chooseGroupVisualSource(partNumber: number, groupIndex: number, mode: VisualSourceMode) {
    const key = getGroupImageKey(partNumber, groupIndex);
    setVisualSourceModes((current) => ({ ...current, [key]: mode }));
    updateGroup(partNumber, groupIndex, { requiresVisualSupport: true });
    removeGroupImage(partNumber, groupIndex);
  }

  function selectExtractedPdfImage(
    partNumber: number,
    groupIndex: number,
    pageNumber: number,
    image: File,
  ) {
    const key = getGroupImageKey(partNumber, groupIndex);
    updateGroup(partNumber, groupIndex, {
      requiresVisualSupport: true,
      sourcePage: pageNumber,
    });
    setVisualSourceModes((current) => ({ ...current, [key]: "pdf_image" }));
    setGroupImages((current) => ({ ...current, [key]: image }));
  }

  async function extractImagesForGroup(partNumber: number, groupIndex: number, pageNumber: number) {
    if (!file || !Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > pageCount) return;
    setExtractingPdfPageNumber(pageNumber);
    setPdfImageExtractionErrors((current) => {
      const next = { ...current };
      delete next[pageNumber];
      return next;
    });
    try {
      const images = await extractPdfPageImages(file, pageNumber, pdfjsLib, selectedSkill === "reading");
      setPdfImagesByPage((current) => ({ ...current, [pageNumber]: images }));
      if (images.length === 0) {
        setPdfImageExtractionErrors((current) => ({
          ...current,
          [pageNumber]: "Không tách được ảnh nhúng từ trang này. Hãy dùng “Chọn vùng hình” để cắt riêng hình minh họa.",
        }));
        return;
      }
      if (images.length === 1) {
        selectExtractedPdfImage(partNumber, groupIndex, pageNumber, images[0]);
      }
      toast({
        title: images.length === 1
          ? "Đã tách ảnh khỏi trang PDF."
          : `Tìm thấy ${images.length} ảnh trong trang PDF.`,
        description: images.length === 1
          ? "Chỉ ảnh minh họa được đưa vào nhóm câu hỏi."
          : "Chọn đúng ảnh minh họa bên dưới; hệ thống không gắn cả trang.",
      });
    } catch (error) {
      const message = getErrorMessage(error, "Không thể tách ảnh từ trang PDF.");
      setPdfImageExtractionErrors((current) => ({ ...current, [pageNumber]: message }));
      toast({
        title: `Không thể tách ảnh ở trang ${pageNumber}.`,
        description: message,
        variant: "destructive",
      });
    } finally {
      setExtractingPdfPageNumber(null);
    }
  }

  function handleCroppedPdfImage(image: File) {
    if (!cropTarget) return;
    const { partNumber, groupIndex, pageNumber } = cropTarget;
    setPdfImagesByPage((current) => ({
      ...current,
      [pageNumber]: [...(current[pageNumber] ?? []).filter((existing) => existing.name !== image.name), image],
    }));
    selectExtractedPdfImage(partNumber, groupIndex, pageNumber, image);
    setCropTarget(null);
    toast({
      title: "Đã lấy vùng hình từ PDF.",
      description: "Chỉ phần bạn khoanh được đưa vào nhóm câu hỏi.",
    });
  }

  const sectionTypeLabel = (type: IELTSSectionType) => ({
    reading: "Reading",
    listening: "Listening",
    writing: "Writing",
    speaking: "Speaking",
  }[type]);

  useEffect(() => {
    if (!open) return;
    setActivePartNumber(1);
    setShowFullExamPreview(false);
    setSelectedSkill("");
    setFile(null);
    setGroupImages({});
    setPdfImagesByPage({});
    setPdfImageExtractionErrors({});
    setExtractingPdfPageNumber(null);
    setCropTarget(null);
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
    const target = pendingPreviewEditTargetRef.current;
    if (!target || showFullExamPreview || activePartNumber !== target.partNumber) return;

    const frameId = window.requestAnimationFrame(() => {
      groupEditorRefs.current[`${target.partNumber}-${target.groupIndex}`]
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
      pendingPreviewEditTargetRef.current = null;
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [activePartNumber, showFullExamPreview, parts]);

  useEffect(() => {
    const previews = Object.fromEntries(
      Object.entries(groupImages).map(([key, image]) => [key, URL.createObjectURL(image)]),
    );
    setGroupImagePreviewUrls(previews);
    return () => {
      Object.values(previews).forEach((previewUrl) => URL.revokeObjectURL(previewUrl));
    };
  }, [groupImages]);

  useEffect(() => {
    const previews = Object.fromEntries(
      Object.entries(pdfImagesByPage).map(([page, images]) => [
        page,
        images.map((image) => URL.createObjectURL(image)),
      ]),
    ) as Record<number, string[]>;
    setPdfImagePreviewUrlsByPage(previews);
    return () => {
      Object.values(previews).flat().forEach((previewUrl) => URL.revokeObjectURL(previewUrl));
    };
  }, [pdfImagesByPage]);

  function handleClose() {
    if (isBusy) return;
    setShowFullExamPreview(false);
    pendingPreviewEditTargetRef.current = null;
    setSelectedSkill("");
    setFile(null);
    setGroupImages({});
    setPdfImagesByPage({});
    setPdfImageExtractionErrors({});
    setExtractingPdfPageNumber(null);
    setCropTarget(null);
    setVisualSourceModes({});
    setPartAudioFiles({});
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

  function setSharedBankReusePolicy(
    partNumber: number,
    groupIndex: number,
    reusePolicy: IELTSAnswerFormat["reusePolicy"],
  ) {
    const group = parts.find((part) => part.partNumber === partNumber)?.groups[groupIndex];
    if (!group) return;
    const currentFormat = group.answerFormat ??
      group.questions[0]?.answerFormat ??
      inferIELTSAnswerFormat(group.questions[0] ?? { type: "single_choice", content: "", options: [] }, true);
    const answerFormat = { ...currentFormat, reusePolicy };
    const range = getQuestionRangeFromTitle(group.title);
    const choiceSetId = `ielts-${partNumber}-${range?.start ?? groupIndex}-${range?.end ?? groupIndex}`;
    const questions = group.questions.map((question) => {
      const questionFormat = { ...(question.answerFormat ?? currentFormat), reusePolicy };
      const { exclusiveChoiceSetId: _questionSetId, ...questionWithoutSet } = question;
      const options = Array.isArray(question.options)
        ? question.options.map((option: any) => {
            const { exclusiveChoiceSetId: _optionSetId, ...optionWithoutSet } = option;
            return {
              ...optionWithoutSet,
              ...(reusePolicy === "unique" ? { exclusiveChoiceSetId: choiceSetId } : {}),
            };
          })
        : question.options;
      return {
        ...questionWithoutSet,
        answerFormat: questionFormat,
        options,
        ...(reusePolicy === "unique" && question.type === "single_choice"
          ? { exclusiveChoiceSetId: choiceSetId }
          : {}),
      };
    });
    updateGroup(partNumber, groupIndex, { answerFormat, questions });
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
    setShowFullExamPreview(false);
    setParts([]);
    setGroupImages({});
    setPdfImagesByPage({});
    setPdfImageExtractionErrors({});
    setExtractingPdfPageNumber(null);
    setVisualSourceModes({});
    setPartAudioFiles({});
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
      const detectedPageCount = Number(data.pageCount) || 0;
      const sourcePages = [...new Set(detectedParts.flatMap((part) => part.groups
        .filter((group) => group.requiresVisualSupport)
        .map((group) => group.sourcePage)
        .filter((page): page is number => typeof page === "number" && Number.isInteger(page) && page > 0)))]
        .slice(0, 6);
      const initialExtractions = sourcePages.length
        ? await extractPdfImagesFromPages(nextFile, sourcePages, pdfjsLib, selectedSkill === "reading")
        : {};
      const hasVisualGroupWithoutImage = detectedParts.some((part) => part.groups.some((group) =>
        group.requiresVisualSupport &&
        (!group.sourcePage || !(initialExtractions[group.sourcePage]?.images.length)),
      ));
      const fallbackPages = hasVisualGroupWithoutImage && detectedPageCount > 0
        ? Array.from({ length: detectedPageCount }, (_, index) => index + 1)
          .filter((pageNumber) => !sourcePages.includes(pageNumber))
        : [];
      const fallbackExtractions = fallbackPages.length
        ? await extractPdfImagesFromPages(nextFile, fallbackPages, pdfjsLib, selectedSkill === "reading")
        : {};
      const pageExtractions = { ...initialExtractions, ...fallbackExtractions };
      const imagesByPage = Object.fromEntries(
        Object.entries(pageExtractions).map(([pageNumber, result]) => [Number(pageNumber), result.images]),
      ) as Record<number, File[]>;
      const extractionErrors = Object.fromEntries(
        Object.entries(pageExtractions)
          .filter(([, result]) => result.error)
          .map(([pageNumber, result]) => [Number(pageNumber), result.error as string]),
      ) as Record<number, string>;
      const allImageCandidates = Object.entries(imagesByPage).flatMap(([pageNumber, images]) =>
        images.map((image) => ({ pageNumber: Number(pageNumber), image })),
      );
      const autoSelectedImages: Record<string, File> = {};
      const autoSelectedModes: Record<string, VisualSourceMode> = {};
      const preparedParts = detectedParts.map((part) => ({
        ...part,
        groups: part.groups.map((group, groupIndex) => {
          if (!group.requiresVisualSupport) return group;
          const key = `${part.partNumber}-${groupIndex}`;
          autoSelectedModes[key] = "pdf_image";
          const selectedImage = part.sectionType === "writing"
            ? choosePdfImageForGroupOnSourcePage(group.sourcePage, imagesByPage)
            : choosePdfImageForGroup(group.sourcePage, imagesByPage);
          if (!selectedImage) return group;
          autoSelectedImages[key] = selectedImage.image;
          return { ...group, sourcePage: selectedImage.pageNumber };
        }),
      }));
      const unresolvedVisualGroups = preparedParts.some((part) => part.groups.some((group, groupIndex) =>
        group.requiresVisualSupport &&
        !autoSelectedImages[`${part.partNumber}-${groupIndex}`],
      ));
      setPdfImagesByPage(imagesByPage);
      setPdfImageExtractionErrors(extractionErrors);
      setGroupImages(autoSelectedImages);
      setVisualSourceModes(autoSelectedModes);
      setParts(preparedParts);
      const responseWarnings = Array.isArray(data.warnings) ? data.warnings : [];
      const resolvedMissingPageWarnings = allImageCandidates.length === 1
        ? responseWarnings.filter((warning: unknown) =>
          typeof warning !== "string" || !/cần hình minh họa nhưng chưa xác định được số trang/i.test(warning),
        )
        : responseWarnings;
      setWarnings([
        ...resolvedMissingPageWarnings,
        ...(unresolvedVisualGroups && allImageCandidates.length === 0
          ? ["Không tìm thấy ảnh nhúng phù hợp trong PDF. Hãy mở nhóm câu hỏi để chọn trang hoặc tải riêng hình."]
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
      setPageCount(detectedPageCount);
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
    setPdfImagesByPage({});
    setPdfImageExtractionErrors({});
    setExtractingPdfPageNumber(null);
    setVisualSourceModes({});
    setPartAudioFiles({});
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

  async function saveImport(confirmedWarnings = false) {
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
      return mode === "pdf_image"
        ? !group.sourcePage || !groupImages[key]
        : mode === "upload_image"
          ? !groupImages[key]
          : true;
    }));
    if (missingVisualSource) {
      toast({
        title: "Chọn nguồn hình cho nhóm câu hỏi.",
        description: "Với mỗi nhóm cần hình, hãy chọn ảnh nhúng trong PDF hoặc tải lên một hình riêng.",
        variant: "destructive",
      });
      return;
    }

    if (hasBlockingQuestionNumberError) {
      toast({
        title: `Không thể lưu vì số câu ${selectedSkill === "reading" ? "Reading" : "Listening"} chưa được xác minh khớp PDF.`,
        description: "Phân tích lại hoặc sửa các dải số để mỗi câu xuất hiện đúng một lần.",
        variant: "destructive",
      });
      return;
    }

    if (displayWarnings.length > 0 && !confirmedWarnings) {
      setWarningConfirmationOpen(true);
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
          sourcePage: sourceMode === "pdf_image" ? group.sourcePage : null,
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
                    } : {}),
                    ...((question.type === "single_choice" || question.type === "dropdown") &&
                      question.exclusiveChoiceSetId
                      ? { exclusiveChoiceSetId: question.exclusiveChoiceSetId }
                      : {}),
                  };
                })
              : question.options,
          })),
          };
        }),
      }));
      const writingSourceImageByPart = new Map<number, { url: string; name: string }>();
      for (const part of partsToSave) {
        for (let groupIndex = 0; groupIndex < part.groups.length; groupIndex += 1) {
          const group = part.groups[groupIndex];
          if (!group.requiresVisualSupport) continue;
          const mode = getGroupVisualSourceMode(part.partNumber, groupIndex, group);
          const selectedImage = groupImages[getGroupImageKey(part.partNumber, groupIndex)];
          const imageUrl = (mode === "upload_image" || mode === "pdf_image") && selectedImage
            ? await uploadAttachment(selectedImage)
            : undefined;
          if (imageUrl) {
            if (part.sectionType === "writing" && !writingSourceImageByPart.has(part.partNumber)) {
              writingSourceImageByPart.set(part.partNumber, {
                url: imageUrl,
                name: selectedImage?.name ?? "writing-source-image.png",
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

      const response = await apiRequest("POST", `/api/exams/${examId}/import-ielts-reading`, {
        selectedSkill,
        sourceQuestionNumbers,
        parts: partsWithAudio,
      });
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
    <>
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
            {showFullExamPreview
              ? "Bản xem trước hiển thị đề theo thứ tự người học sẽ đọc. Chọn Sửa nhóm để quay lại chỉnh nội dung."
              : "Chọn kỹ năng trước; AI sẽ phân tích file theo đúng kỹ năng đó. Hãy rà soát kết quả trước khi lưu."}
          </DialogDescription>

          {parts.length > 0 && (
            <div className="flex flex-col gap-2 pt-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <Badge variant="secondary" className="max-w-[min(44vw,520px)] truncate">{file?.name}</Badge>
                {selectedSkill && <Badge variant="outline">Kỹ năng: {sectionTypeLabel(selectedSkill)}</Badge>}
                <Badge variant="outline">{parts.length} phần</Badge>
                <Badge variant="outline">
                  {selectedSkill === "writing"
                    ? `${parts.reduce((total, part) => total + part.groups.reduce(
                        (partTotal, group) => partTotal + group.questions.filter((question) => question.type === "essay").length,
                        0,
                      ), 0)} Task`
                    : `${currentAnswerSlotCount}${sourceQuestionNumbers?.length
                      ? ` / ${sourceQuestionNumbers.length} ô theo PDF`
                      : " ô trả lời"}`}
                </Badge>
                {providerUsed && <Badge variant="outline">AI: {providerUsed === "openai" ? "OpenAI" : "Gemini"}</Badge>}
                <div className="ml-auto flex flex-wrap gap-1.5">
                  {showFullExamPreview ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="h-7 px-2"
                      onClick={() => setShowFullExamPreview(false)}
                    >
                      Quay lại chỉnh sửa
                    </Button>
                  ) : (
                    <>
                      {(selectedSkill === "reading" || selectedSkill === "listening" || selectedSkill === "writing") && (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          className="h-7 px-2"
                          onClick={() => setShowFullExamPreview(true)}
                          disabled={isBusy}
                        >
                          <Eye className="mr-1.5 h-3.5 w-3.5" />
                          Xem toàn đề
                        </Button>
                      )}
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
                    </>
                  )}
                </div>
              </div>
              {!showFullExamPreview && selectedSkill === "reading" && readingRecognitionSummary && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs" aria-label="Tổng hợp phân loại Reading">
                  <span className="font-medium text-muted-foreground">Nhận diện theo PDF:</span>
                  {([
                    ["single_select", "Chọn một"],
                    ["multi_select", "Chọn nhiều"],
                    ["text_entry", "Điền từ"],
                    ["unknown", "Cần rà soát"],
                  ] as const).map(([type, label]) => readingRecognitionSummary[type] > 0 && (
                    <Badge key={type} variant={type === "unknown" ? "destructive" : "outline"}>
                      {label}: {readingRecognitionSummary[type]} câu
                    </Badge>
                  ))}
                </div>
              )}
              {!showFullExamPreview && (
                <div className="flex flex-wrap gap-1.5">
                  {parts.map((part) => {
                    const count = part.sectionType === "writing"
                      ? part.groups.reduce(
                          (total, group) => total + group.questions.filter((question) => question.type === "essay").length,
                          0,
                        )
                      : part.groups.reduce(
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
                        Part {part.partNumber} · {sectionTypeLabel(part.sectionType)} · {count}{part.sectionType === "writing" ? " Task" : " câu"}
                      </Button>
                    );
                  })}
                </div>
              )}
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
              ) : showFullExamPreview && selectedSkill === "reading" ? (
                <IELTSReadingFullPreview
                  fileName={file?.name ?? "IELTS Reading"}
                  parts={parts}
                  groupPreviewImages={getFullPreviewGroupImages()}
                  onEditGroup={editPreviewGroup}
                />
              ) : showFullExamPreview && selectedSkill === "listening" ? (
                <IELTSListeningFullPreview
                  fileName={file?.name ?? "IELTS Listening"}
                  parts={parts}
                  partAudioFiles={partAudioFiles}
                  groupPreviewImages={getFullPreviewGroupImages()}
                  onEditGroup={editPreviewGroup}
                />
              ) : showFullExamPreview && selectedSkill === "writing" ? (
                <IELTSWritingFullPreview
                  fileName={file?.name ?? "IELTS Writing"}
                  parts={parts}
                  groupPreviewImages={getFullPreviewGroupImages()}
                  onEditGroup={editPreviewGroup}
                />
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
                                    {currentPartWritingSourceMode === "pdf_image" && currentPartWritingSourcePage
                                      ? ` · ảnh trích từ trang ${currentPartWritingSourcePage}`
                                      : currentPartWritingSourceMode === "upload_image"
                                        ? ` · ${currentPartWritingSourceImageName || "hình riêng"}`
                                        : ""}
                                  </p>
                                </div>
                                {currentPartWritingSourcePreviewUrl ? (
                                  <img
                                    src={currentPartWritingSourcePreviewUrl}
                                    alt={currentPartWritingSourceMode === "pdf_image"
                                      ? `Ảnh trích từ trang PDF ${currentPartWritingSourcePage}`
                                      : currentPartWritingSourceImageName || "Hình nguồn Writing"}
                                    className="max-h-72 w-full rounded border bg-white object-contain"
                                  />
                                ) : currentPartWritingSourceError ? (
                                  <p className="rounded border border-red-200 bg-red-50 p-2 text-xs text-red-700">
                                    Không tách được ảnh nhúng: {currentPartWritingSourceError}. Hãy tải riêng hình trong nhóm câu hỏi.
                                  </p>
                                ) : currentPartWritingSourceMode === "pdf_image" && currentPartWritingSourcePage ? (
                                  <p className="text-xs text-muted-foreground">Chọn ảnh đã tách trong nhóm câu hỏi để xem tư liệu.</p>
                                ) : currentPartWritingSourceMode === "upload_image" ? (
                                  <p className="text-xs text-muted-foreground">Chọn hình riêng ở nhóm câu hỏi để xem tư liệu.</p>
                                ) : (
                                  <p className="text-xs text-muted-foreground">Chọn ảnh trong PDF hoặc tải lên hình riêng ở nhóm câu hỏi để xem tư liệu.</p>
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
                            {currentPart.sectionType === "reading" && currentPart.passageText.trim() && (
                              <details className="rounded-md border bg-muted/10">
                                <summary className="cursor-pointer px-3 py-2 text-xs font-medium">
                                  Xem trước bố cục bài đọc và bảng
                                </summary>
                                <div
                                  className="max-h-[420px] overflow-auto border-t bg-background p-3 text-sm leading-7"
                                  data-testid="import-reading-passage-preview"
                                >
                                  <IELTSQuestionContent
                                    content={currentPart.passageText}
                                    renderMarker={({ token }) => token}
                                  />
                                </div>
                              </details>
                            )}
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
                          const pageImages = group.sourcePage ? pdfImagesByPage[group.sourcePage] ?? [] : [];
                          const pageImagePreviewUrls = group.sourcePage
                            ? pdfImagePreviewUrlsByPage[group.sourcePage] ?? []
                            : [];
                          const pageImageOptions = group.sourcePage && pageImages.length > 0
                            ? pageImages.map((image, imageIndex) => ({
                              image,
                              imageIndex,
                              pageNumber: group.sourcePage as number,
                              previewUrl: pageImagePreviewUrls[imageIndex],
                            }))
                            : currentPart.sectionType === "writing" && group.sourcePage
                              ? []
                            : Object.entries(pdfImagesByPage).flatMap(([pageNumber, images]) =>
                              images.map((image, imageIndex) => ({
                                image,
                                imageIndex,
                                pageNumber: Number(pageNumber),
                                previewUrl: pdfImagePreviewUrlsByPage[Number(pageNumber)]?.[imageIndex],
                              })),
                            );
                          return (
                          <div
                            key={groupIndex}
                            ref={(element) => {
                              groupEditorRefs.current[`${currentPart.partNumber}-${groupIndex}`] = element;
                            }}
                            className="space-y-3 rounded-lg border bg-background p-3"
                          >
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
                                        checked={visualSourceMode === "pdf_image"}
                                        onCheckedChange={(checked) => {
                                          if (checked === true) chooseGroupVisualSource(currentPart.partNumber, groupIndex, "pdf_image");
                                        }}
                                        disabled={isBusy}
                                      />
                                      Ảnh nhúng trong PDF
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
                                  {visualSourceMode === "pdf_image" && (
                                    <div className="space-y-3">
                                      <div className="flex flex-wrap items-center gap-2">
                                        <Label className="shrink-0 text-xs">Trang PDF</Label>
                                        <Input
                                          type="number"
                                          min={1}
                                          max={pageCount || undefined}
                                          value={group.sourcePage ?? ""}
                                          onChange={(event) => {
                                            const sourcePage = event.target.value
                                              ? Number.parseInt(event.target.value, 10)
                                              : null;
                                            updateGroup(currentPart.partNumber, groupIndex, { sourcePage });
                                            removeGroupImage(currentPart.partNumber, groupIndex);
                                          }}
                                          className="h-8 w-24"
                                          disabled={isBusy}
                                        />
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="sm"
                                          className="h-8"
                                          onClick={() => group.sourcePage && void extractImagesForGroup(
                                            currentPart.partNumber,
                                            groupIndex,
                                            group.sourcePage,
                                          )}
                                          disabled={!group.sourcePage || isBusy || extractingPdfPageNumber !== null}
                                        >
                                          {extractingPdfPageNumber === group.sourcePage
                                            ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                                            : <ImagePlus className="mr-1.5 h-3.5 w-3.5" />}
                                          Tách ảnh trên trang
                                        </Button>
                                        <Button
                                          type="button"
                                          variant="outline"
                                          size="sm"
                                          className="h-8"
                                          onClick={() => file && group.sourcePage && setCropTarget({
                                            partNumber: currentPart.partNumber,
                                            groupIndex,
                                            pageNumber: group.sourcePage,
                                          })}
                                          disabled={!file || !group.sourcePage || isBusy || extractingPdfPageNumber !== null}
                                        >
                                          <Crop className="mr-1.5 h-3.5 w-3.5" />
                                          Chọn vùng hình
                                        </Button>
                                        <span className="text-xs text-muted-foreground">
                                          Chỉ ảnh minh họa được lưu; nếu tách tự động không được, hãy khoanh vùng hình.
                                        </span>
                                      </div>
                                      {pdfImageExtractionErrors[group.sourcePage ?? -1] && (
                                        <p className="rounded border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">
                                          {pdfImageExtractionErrors[group.sourcePage ?? -1]}
                                        </p>
                                      )}
                                      {pageImageOptions.length > 0 ? (
                                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                          {pageImageOptions.map(({ image, imageIndex, pageNumber, previewUrl }) => {
                                            const isSelected = groupImage?.name === image.name;
                                            return (
                                              <button
                                                key={`${image.name}-${imageIndex}`}
                                                type="button"
                                                onClick={() => selectExtractedPdfImage(
                                                  currentPart.partNumber,
                                                  groupIndex,
                                                  pageNumber,
                                                  image,
                                                )}
                                                disabled={isBusy}
                                                className={`overflow-hidden rounded-md border text-left transition-colors ${
                                                  isSelected
                                                    ? "border-primary ring-2 ring-primary/20"
                                                    : "border-border hover:border-primary/50"
                                                }`}
                                              >
                                                <div className="flex h-32 items-center justify-center bg-white p-2">
                                                  {previewUrl ? (
                                                    <img
                                                      src={previewUrl}
                                                      alt={`Ảnh ${imageIndex + 1} trích từ trang ${pageNumber}`}
                                                      className="max-h-full max-w-full object-contain"
                                                    />
                                                  ) : (
                                                    <ImagePlus className="h-6 w-6 text-muted-foreground" />
                                                  )}
                                                </div>
                                                <div className="flex items-center justify-between gap-2 border-t px-2 py-1.5 text-xs">
                                                  <span className="truncate">Trang {pageNumber} · Ảnh {imageIndex + 1}</span>
                                                  <span className={isSelected ? "font-medium text-primary" : "text-muted-foreground"}>
                                                    {isSelected ? "Đã chọn" : "Chọn ảnh"}
                                                  </span>
                                                </div>
                                              </button>
                                            );
                                          })}
                                        </div>
                                      ) : (
                                        <p className="text-xs text-muted-foreground">
                                          Chọn trang rồi thử tách ảnh; nếu không được, nhấn “Chọn vùng hình” để khoanh riêng phần cần lấy.
                                        </p>
                                      )}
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
                                        <span className="text-xs text-muted-foreground">Tải lên hình riêng thay cho ảnh nhúng trong PDF.</span>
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
                                <div className="flex flex-wrap items-center gap-2 border-t border-violet-200 pt-2">
                                  <span className="text-xs font-medium">Có thể dùng lại cùng một đáp án?</span>
                                  {([
                                    ["unknown", "Theo đề / chưa rõ"],
                                    ["allow", "Được lặp"],
                                    ["unique", "Không lặp"],
                                  ] as const).map(([reusePolicy, label]) => (
                                    <Button
                                      key={reusePolicy}
                                      type="button"
                                      size="sm"
                                      variant={(group.answerFormat?.reusePolicy ??
                                        group.questions[0]?.answerFormat?.reusePolicy ??
                                        "unknown") === reusePolicy ? "default" : "outline"}
                                      onClick={() => setSharedBankReusePolicy(
                                        currentPart.partNumber,
                                        groupIndex,
                                        reusePolicy,
                                      )}
                                      disabled={isBusy}
                                    >
                                      {label}
                                    </Button>
                                  ))}
                                </div>
                              </div>
                            )}

                            {group.questions.map((question, questionIndex) => {
                              const questionStartNumber = firstQuestionNumber + group.questions
                                .slice(0, questionIndex)
                                .reduce((count, previous) => count + getIELTSQuestionSlotCount(previous), 0);
                              const questionSlotCount = getIELTSQuestionSlotCount(question);
                              const answerFormat = question.answerFormat ??
                                inferIELTSAnswerFormat(question, Boolean(group.choiceBank?.length));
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
                                answerFormat.responseType === "single_select" &&
                                answerFormat.choiceSource === "shared_bank" &&
                                answerFormat.control === "dropdown" &&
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
                              const isMultipleChoice = answerFormat.responseType === "multi_select" ||
                                question.type === "multiple_choice";
                              const hasTableContent = isIELTSMarkdownTable(question.content);
                              const answerChoices: IELTSAnswerChoice[] = group.choiceBank?.length
                                ? group.choiceBank
                                : (Array.isArray(question.options) ? question.options : [])
                                    .map((option: any) => ({
                                      id: String(option?.id ?? ""),
                                      text: String(option?.text ?? option?.id ?? ""),
                                    }))
                                    .filter((choice: IELTSAnswerChoice) => choice.id);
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
                                      {getAnswerFormatLabel(answerFormat)}
                                      {requiredSelectionCount > 1 ? ` · ${requiredSelectionCount} lựa chọn` : ""}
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

                                {question.type === "single_choice" && question.exclusiveChoiceSetId && (
                                  <p className="text-xs text-muted-foreground">
                                    Kiểu trả lời: Dropdown — hai ô trong cặp không được chọn trùng chữ cái.
                                  </p>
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
                                      reusePolicy={answerFormat.reusePolicy}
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
                                ) : hasTableContent ? (
                                  <div className="space-y-2">
                                    <div className="rounded-md border bg-background px-3 py-2">
                                      <IELTSQuestionContent
                                        content={question.content}
                                        renderMarker={({ questionNumber, token }) => (
                                          <span className="mx-1 inline-flex min-w-16 items-center justify-center rounded border border-dashed border-primary/50 bg-primary/5 px-2 py-0.5 text-xs text-primary">
                                            {questionNumber ? `Câu ${questionNumber}` : token}
                                          </span>
                                        )}
                                      />
                                    </div>
                                    <details className="text-xs text-muted-foreground">
                                      <summary className="cursor-pointer">Chỉnh sửa nội dung và cấu trúc bảng</summary>
                                      <Textarea
                                        value={question.content}
                                        onChange={(event) => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { content: event.target.value })}
                                        rows={8}
                                        className="mt-2 resize-y font-mono text-xs"
                                        aria-label="Chỉnh sửa nội dung bảng"
                                      />
                                      <p className="mt-1">
                                        Giữ hàng tiêu đề, dòng phân cách Markdown và marker {"{N}"} trong đúng ô.
                                      </p>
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
                                    {question.type === "dropdown" ? (
                                      <div className="min-w-0 flex-1">
                                        <AnswerKeySelect
                                          label={`Đáp án đúng câu ${blank.id}`}
                                          value={(blank.answers ?? [])[0] ?? ""}
                                          choices={
                                            Array.isArray(blank.choices)
                                              ? blank.choices
                                              : group.choiceBank ?? []
                                          }
                                          disabled={
                                            !Array.isArray(blank.choices) &&
                                            !(group.choiceBank?.length)
                                          }
                                          onChange={(answer) => {
                                            const options = [...question.options];
                                            options[blankIndex] = {
                                              ...blank,
                                              answers: answer ? [answer] : [],
                                            };
                                            updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { options });
                                          }}
                                        />
                                        {!Array.isArray(blank.choices) && !group.choiceBank?.length && (
                                          <p className="mt-1 text-xs text-amber-800">
                                            Thiếu danh sách lựa chọn cho dropdown này.
                                          </p>
                                        )}
                                      </div>
                                    ) : (
                                      <AnswerKeyTextInput
                                        label={`Đáp án đúng câu ${blank.id}`}
                                        value={(blank.answers ?? []).join(" | ")}
                                        onChange={(value) => {
                                          const options = [...question.options];
                                          options[blankIndex] = {
                                            ...blank,
                                            answers: value.split("|").map((answer: string) => answer.trim()).filter(Boolean),
                                          };
                                          updateQuestion(currentPart.partNumber, groupIndex, questionIndex, { options });
                                        }}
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
                                    <AnswerKeySelect
                                      label={`Đáp án đúng câu ${questionNumberLabel}`}
                                      value={question.correctAnswer ?? ""}
                                      choices={group.choiceBank ?? []}
                                      disabledChoiceIds={siblingSelectedAnswers}
                                      onChange={(answer) => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, {
                                        correctAnswer: answer || null,
                                      })}
                                    />
                                  </div>
                                ) : isMultipleChoice ? (
                                  <AnswerKeyMultipleChoice
                                    choices={answerChoices}
                                    selected={selectedCorrectAnswers}
                                    requiredCount={requiredSelectionCount}
                                    onChange={(next) => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, {
                                      correctAnswer: requiredSelectionCount === 0 || next.length === requiredSelectionCount
                                        ? next.join(",") || null
                                        : null,
                                      options: question.options.map((currentOption: any) => ({
                                        ...currentOption,
                                        answerKeySelected: next.includes(String(currentOption.id)),
                                      })),
                                    })}
                                  />
                                ) : question.type !== "essay" && question.type !== "fill_blank" && question.type !== "dropdown" && (
                                  <div className="space-y-1">
                                    {question.type === "single_choice" && answerChoices.length > 0 ? (
                                      <AnswerKeySelect
                                        label={`Đáp án đúng câu ${questionNumberLabel}`}
                                        value={question.correctAnswer ?? ""}
                                        choices={answerChoices}
                                        disabledChoiceIds={siblingSelectedAnswers}
                                        onChange={(answer) => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, {
                                          correctAnswer: answer || null,
                                        })}
                                      />
                                    ) : (
                                      <AnswerKeyTextInput
                                        label={`Đáp án đúng câu ${questionNumberLabel}`}
                                        value={question.correctAnswer ?? ""}
                                        onChange={(answer) => updateQuestion(currentPart.partNumber, groupIndex, questionIndex, {
                                          correctAnswer: answer || null,
                                        })}
                                        placeholder="Nhập đáp án đúng"
                                      />
                                    )}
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
              disabled={!isDraft || isBusy || hasBlockingQuestionNumberError}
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
    <AlertDialog open={warningConfirmationOpen} onOpenChange={setWarningConfirmationOpen}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {hasBlockingQuestionNumberError
              ? "Cần sửa số câu trước khi lưu"
              : "Vẫn lưu đề với cảnh báo này?"}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="max-h-56 space-y-2 overflow-y-auto text-left">
              <p>
                {hasBlockingQuestionNumberError
                  ? `Các lỗi số câu ${selectedSkill === "reading" ? "Reading" : "Listening"} bên dưới phải được sửa trước khi lưu.`
                  : "Hãy rà soát các vấn đề dưới đây. Bạn vẫn có thể lưu nếu đã kiểm tra và đồng ý tiếp tục:"}
              </p>
              <ul className="list-disc space-y-1 pl-5">
                {displayWarnings.map((warning, index) => (
                  <li key={`${index}-${warning}`}>{warning}</li>
                ))}
              </ul>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={isSaving}>Quay lại kiểm tra</AlertDialogCancel>
          <AlertDialogAction
            disabled={isSaving || hasBlockingQuestionNumberError}
            onClick={(event) => {
              event.preventDefault();
              setWarningConfirmationOpen(false);
              void saveImport(true);
            }}
          >
            {isSaving ? "Đang lưu..." : "Vẫn lưu"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    <PdfPageCropDialog
      open={!!cropTarget}
      file={file}
      pageNumber={cropTarget?.pageNumber ?? 1}
      pdfjs={pdfjsLib}
      onCancel={() => setCropTarget(null)}
      onConfirm={handleCroppedPdfImage}
    />
    </>
  );
}
