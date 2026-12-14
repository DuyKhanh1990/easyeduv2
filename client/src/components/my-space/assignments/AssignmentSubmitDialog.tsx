import { useCallback, useEffect, useState, useRef } from "react";
import { FileViewer } from "@/components/ui/file-viewer";
import { FileAttachmentInput, type AttachedFile } from "@/components/ui/file-attachment-input";
import { useCanDownloadFiles } from "@/hooks/use-can-download-files";
import {
  X, Send, FileText, Eye, CheckCircle2, Loader2, AlertCircle,
  Image, FileSpreadsheet, FileVideo, FileAudio, FileType2, File, Star, Play,
  ImageIcon, Link as LinkIcon, Sparkles,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { AssignmentAttachment, AssignmentRow } from "@/types/my-assignments";
import { apiRequest, queryClient, getAuthHeaders } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { useMutation } from "@tanstack/react-query";
import { RichEditor } from "@/components/ui/rich-editor";
import { RichContentRenderer } from "@/components/ui/rich-content-renderer";
import { useLanguage } from "@/hooks/use-language";
import {
  HomeworkAISuggestionButton,
  type HomeworkAIHeaderActionState,
  type HomeworkAIReviewRow,
} from "./HomeworkAISuggestionButton";
import {
  ASSIGNMENT_UPLOAD_MAX_BATCH_BYTES,
  ASSIGNMENT_UPLOAD_MAX_FILE_BYTES,
} from "@shared/my-space-assignment-upload";

const WEEKDAY_LABELS: Record<number, string> = {
  0: "Chủ Nhật", 1: "Thứ Hai", 2: "Thứ Ba", 3: "Thứ Tư",
  4: "Thứ Năm", 5: "Thứ Sáu", 6: "Thứ Bảy",
};

function formatDate(dateStr: string) {
  const [y, m, d] = dateStr.split("-");
  return `${d}/${m}/${y}`;
}

function shortName(name: string, maxLen = 20) {
  if (name.length <= maxLen) return name;
  const ext = name.includes(".") ? name.substring(name.lastIndexOf(".")) : "";
  return name.substring(0, maxLen - ext.length - 1) + "…" + ext;
}

function getFileName(url: string) {
  return decodeURIComponent(url.split("/").pop() || url);
}

function getExt(name: string) {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.substring(dot + 1).toLowerCase();
}

type FileCategory = "image" | "pdf" | "word" | "excel" | "ppt" | "video" | "audio" | "other";

function getCategory(name: string): FileCategory {
  const ext = getExt(name);
  if (["jpg", "jpeg", "png", "gif", "webp", "svg", "bmp"].includes(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (["doc", "docx"].includes(ext)) return "word";
  if (["xls", "xlsx", "csv"].includes(ext)) return "excel";
  if (["ppt", "pptx"].includes(ext)) return "ppt";
  if (["mp4", "mov", "avi", "webm", "mkv"].includes(ext)) return "video";
  if (["mp3", "wav", "aac", "ogg", "flac"].includes(ext)) return "audio";
  return "other";
}

const CATEGORY_STYLE: Record<FileCategory, { bg: string; icon: React.ReactNode }> = {
  image:  { bg: "bg-purple-100 dark:bg-purple-900/30",  icon: <Image        className="w-5 h-5 text-purple-600 dark:text-purple-400" /> },
  pdf:    { bg: "bg-red-100 dark:bg-red-900/30",        icon: <FileText     className="w-5 h-5 text-red-600 dark:text-red-400" /> },
  word:   { bg: "bg-blue-100 dark:bg-blue-900/30",      icon: <FileType2    className="w-5 h-5 text-blue-600 dark:text-blue-400" /> },
  excel:  { bg: "bg-green-100 dark:bg-green-900/30",    icon: <FileSpreadsheet className="w-5 h-5 text-green-600 dark:text-green-400" /> },
  ppt:    { bg: "bg-orange-100 dark:bg-orange-900/30",  icon: <FileText     className="w-5 h-5 text-orange-600 dark:text-orange-400" /> },
  video:  { bg: "bg-pink-100 dark:bg-pink-900/30",      icon: <FileVideo    className="w-5 h-5 text-pink-600 dark:text-pink-400" /> },
  audio:  { bg: "bg-yellow-100 dark:bg-yellow-900/30",  icon: <FileAudio    className="w-5 h-5 text-yellow-600 dark:text-yellow-400" /> },
  other:  { bg: "bg-muted",                             icon: <File         className="w-5 h-5 text-muted-foreground" /> },
};

function isImageUrl(url: string) {
  return /\.(jpg|jpeg|png|gif|webp|svg|bmp)(\?.*)?$/i.test(url);
}

function autoResizeTextarea(el: HTMLTextAreaElement | null) {
  if (!el) return;
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight}px`;
}

interface Props {
  row: AssignmentRow;
  open: boolean;
  viewOnly?: boolean;
  isStaff?: boolean;
  permissionContext?: "my-space" | "education";
  canCreateGrade?: boolean;
  canEditGrade?: boolean;
  onClose: () => void;
  onGraded?: () => void;
}

export function AssignmentSubmitDialog({
  row,
  open,
  viewOnly = false,
  isStaff = false,
  permissionContext = "education",
  canCreateGrade = true,
  canEditGrade = true,
  onClose,
  onGraded,
}: Props) {
  const { toast } = useToast();
  const { t } = useLanguage();
  const [viewerFile, setViewerFile] = useState<AssignmentAttachment | null>(null);
  const canDownload = useCanDownloadFiles();
  const [submissionText, setSubmissionText] = useState(row.submissionContent ?? "");
  const [attachments, setAttachments] = useState<AttachedFile[]>(
    (row.submissionAttachments ?? []).map((item: any) => {
      if (typeof item === "string") {
        return { name: decodeURIComponent(item.split("/").pop() || item), url: item };
      }
      // handle legacy object format {name, url} stored in DB
      const url: string = item.url || item;
      const name: string = item.name && !item.name.startsWith("http")
        ? item.name
        : decodeURIComponent(url.split("/").pop() || url);
      return { ...item, name, url };
    })
  );
  const submissionVideoOptions = attachments
    .filter((attachment) => getCategory(attachment.name) === "video");
  const rowHasTextForAI = !!row.submissionContent?.replace(/<[^>]*>/g, " ").trim();
  const defaultHomeworkAISource = rowHasTextForAI
    ? "text"
    : submissionVideoOptions.length === 1
      ? `video:${submissionVideoOptions[0].url}`
      : "";
  const [selectedHomeworkAISource, setSelectedHomeworkAISource] = useState(defaultHomeworkAISource);
  const [homeworkAIReview, setHomeworkAIReview] = useState<HomeworkAIReviewRow | null>(null);
  const [pendingAIReviewId, setPendingAIReviewId] = useState<string | null>(null);
  const imgInputRef = useRef<HTMLInputElement>(null);
  const contentTextareaRef = useRef<HTMLTextAreaElement>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [linkInputVisible, setLinkInputVisible] = useState(false);
  const [linkValue, setLinkValue] = useState("");
  const [linkPreview, setLinkPreview] = useState<string | null>(null);


  const [gradeScore, setGradeScore] = useState(row.score ?? "");
  const [gradeComment, setGradeComment] = useState(row.comment ?? "");
  const [homeworkAIActionTrigger, setHomeworkAIActionTrigger] = useState(0);
  const [homeworkAIActionState, setHomeworkAIActionState] = useState<HomeworkAIHeaderActionState>({
    label: "Đang tải AI...",
    disabled: true,
    loading: true,
    message: null,
  });
  useEffect(() => {
    setSelectedHomeworkAISource(defaultHomeworkAISource);
    setHomeworkAIReview(null);
    setPendingAIReviewId(null);
  }, [defaultHomeworkAISource, row.studentSessionContentId]);
  const handleHomeworkAIActionStateChange = useCallback((next: HomeworkAIHeaderActionState) => {
    setHomeworkAIActionState((current) =>
      current.label === next.label &&
      current.disabled === next.disabled &&
      current.loading === next.loading &&
      current.message === next.message
        ? current
        : next,
    );
  }, []);
  const handleAISuggestionReady = useCallback((review: HomeworkAIReviewRow, score: string, comment: string) => {
    setHomeworkAIReview(review);
    setPendingAIReviewId(review.id);
    setGradeScore(score);
    setGradeComment(comment);
  }, []);
  const handleHomeworkAIReviewUpdate = useCallback((review: HomeworkAIReviewRow | null) => {
    if (review?.sourceType === "video" || review?.status === "failed") setHomeworkAIReview(review);
  }, []);
  const selectedHomeworkAIVideoUrl = selectedHomeworkAISource.startsWith("video:")
    ? selectedHomeworkAISource.slice("video:".length)
    : undefined;
  const selectedHomeworkAIVideo = submissionVideoOptions.find((video) => video.url === selectedHomeworkAIVideoUrl);
  const selectedHomeworkAISourceType = selectedHomeworkAISource === "text"
    ? "text"
    : selectedHomeworkAIVideoUrl
      ? "video"
      : null;

  const isAlreadySubmitted = row.submissionStatus === "submitted";
  const isPastDue = !!(row.dueDate && new Date() > new Date(row.dueDate) && row.itemType === "BTVN");
  const hasExistingGrade = row.score != null || Boolean(row.comment?.trim());
  const canModifyGrade = hasExistingGrade ? canEditGrade : canCreateGrade;

  const uploadFilesApi = async (files: File[]): Promise<AttachedFile[]> => {
    const batchTotalSize = files.reduce((sum, file) => sum + file.size, 0);
    if (
      files.some((file) => file.size > ASSIGNMENT_UPLOAD_MAX_FILE_BYTES) ||
      batchTotalSize > ASSIGNMENT_UPLOAD_MAX_BATCH_BYTES
    ) {
      throw new Error("Tối đa 200 MB mỗi file và 300 MB mỗi lượt tải");
    }

    const uploaded: AttachedFile[] = [];
    for (const file of files) {
      const res = await fetch("/api/my-space/assignments/student/upload", {
        method: "POST",
        body: file,
        headers: {
          ...getAuthHeaders(),
          "Content-Type": "application/octet-stream",
          "X-Upload-File-Size": String(file.size),
          "X-Upload-Batch-Total-Size": String(batchTotalSize),
          "X-Upload-File-Name": encodeURIComponent(file.name),
          "X-Upload-Content-Type": file.type || "application/octet-stream",
        },
        credentials: "include",
      });
      if (!res.ok) throw new Error(t("mySpace.assignments.uploadImageError"));
      uploaded.push(await res.json() as AttachedFile);
    }
    return uploaded;
  };

  const submitHomework = useMutation({
    mutationFn: async (payload: { homeworkId: string; submissionContent: string; submissionAttachments: string[] }) => {
      await apiRequest("POST", "/api/my-space/assignments/student/submit", payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/assignments/student"] });
      toast({ title: t("mySpace.assignments.submitSuccess"), description: t("mySpace.assignments.submitSuccessDescription") });
      onClose();
    },
    onError: (err: any) => {
      toast({ title: t("mySpace.assignments.error"), description: err.message || t("mySpace.assignments.submitError"), variant: "destructive" });
    },
  });

  const gradeHomework = useMutation({
    mutationFn: async (payload: {
      studentSessionContentId: string;
      score: string;
      gradingComment: string;
      homeworkAiReviewId?: string | null;
    }) => {
      if (payload.homeworkAiReviewId) {
        const prefix = permissionContext === "my-space"
          ? "/api/my-space/homework-ai"
          : "/api/learning-overview/homework-ai";
        await apiRequest("POST", `${prefix}/reviews/${payload.homeworkAiReviewId}/confirm`, {
          score: payload.score,
          gradingComment: payload.gradingComment,
        });
        return;
      }
      const endpoint = permissionContext === "my-space"
        ? "/api/my-space/assignments/staff/grade"
        : "/api/learning-overview/assignments/grade";
      await apiRequest("POST", endpoint, payload);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/assignments/staff"] });
      queryClient.invalidateQueries({ queryKey: ["/api/my-space/assignments/student"] });
      setPendingAIReviewId(null);
      setHomeworkAIReview(null);
      toast({ title: t("mySpace.assignments.gradeSuccess"), description: t("mySpace.assignments.gradeSuccessDescription") });
      onGraded?.();
      onClose();
    },
    onError: (err: any) => {
      toast({ title: t("mySpace.assignments.error"), description: err.message || t("mySpace.assignments.gradeError"), variant: "destructive" });
    },
  });

  const handleImagePaste = async (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData.items);
    const imageItem = items.find((item) => item.type.startsWith("image/"));
    if (!imageItem) return;
    e.preventDefault();
    const file = imageItem.getAsFile();
    if (!file) return;
    setIsUploading(true);
    try {
      const results = await uploadFilesApi([file]);
      const imgUrl = results[0].url;
      const current = submissionText;
      const newText = current + (current ? "\n" : "") + imgUrl;
      setSubmissionText(newText);
      setTimeout(() => autoResizeTextarea(contentTextareaRef.current), 0);
    } catch {
      toast({ title: t("mySpace.assignments.uploadImageError"), variant: "destructive" });
    } finally {
      setIsUploading(false);
    }
  };

  const handleImageAttach = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setIsUploading(true);
    try {
      const results = await uploadFilesApi(files);
      const urls = results.map((f) => f.url).join("\n");
      const current = submissionText;
      setSubmissionText(current + (current ? "\n" : "") + urls);
      setTimeout(() => autoResizeTextarea(contentTextareaRef.current), 0);
    } catch {
      toast({ title: t("mySpace.assignments.uploadImageError"), variant: "destructive" });
    } finally {
      setIsUploading(false);
      e.target.value = "";
    }
  };

  const handleInsertLink = () => {
    const url = linkValue.trim();
    if (!url) return;
    const current = submissionText;
    setSubmissionText(current + (current ? "\n" : "") + url);
    setLinkValue("");
    setLinkPreview(null);
    setLinkInputVisible(false);
    setTimeout(() => autoResizeTextarea(contentTextareaRef.current), 0);
  };

  const handleLinkChange = (val: string) => {
    setLinkValue(val);
    if (isImageUrl(val)) {
      setLinkPreview(`image:${val}`);
    } else if (val.startsWith("http")) {
      setLinkPreview(`link:${val}`);
    } else {
      setLinkPreview(null);
    }
  };

  const handleSubmit = async () => {
    submitHomework.mutate({
      homeworkId: row.homeworkId,
      submissionContent: submissionText,
      submissionAttachments: attachments.map((a) => a.url),
    });
  };


  const handleGrade = () => {
    if (!canModifyGrade) return;
    if (!row.studentSessionContentId) {
      toast({ title: t("mySpace.assignments.error"), description: t("mySpace.assignments.noSubmissionToGrade"), variant: "destructive" });
      return;
    }
    if (
      pendingAIReviewId &&
      hasExistingGrade &&
      !window.confirm("Xác nhận sẽ thay điểm và nhận xét chính thức hiện tại bằng nội dung bạn đã rà soát. Bạn có muốn tiếp tục?")
    ) return;
    gradeHomework.mutate({
      studentSessionContentId: row.studentSessionContentId,
      score: gradeScore,
      gradingComment: gradeComment,
      homeworkAiReviewId: pendingAIReviewId,
    });
  };

  const handleHomeworkAISourceChange = (nextSource: string) => {
    if (homeworkAIActionState.loading) return;
    if (pendingAIReviewId) {
      const shouldDiscard = window.confirm("Đổi nguồn sẽ bỏ gợi ý AI chưa xác nhận và khôi phục điểm, nhận xét chính thức hiện tại. Tiếp tục?");
      if (!shouldDiscard) return;
      setPendingAIReviewId(null);
      setGradeScore(row.score ?? "");
      setGradeComment(row.comment ?? "");
    }
    setHomeworkAIReview(null);
    setSelectedHomeworkAISource(nextSource);
  };

  const isPending = isUploading || submitHomework.isPending;
  const submissionHasContent = submissionText.replace(/<[^>]*>/g, "").trim().length > 0;
  const canSubmit = !isPending && (submissionHasContent || attachments.length > 0);
  const canGrade = canModifyGrade && !gradeHomework.isPending && (!!gradeScore.trim() || !!gradeComment);
  const videoReviewForSelected = selectedHomeworkAIVideoUrl &&
    homeworkAIReview?.sourceType === "video" &&
    homeworkAIReview.speechAnalysis?.sourceVideoUrl === selectedHomeworkAIVideoUrl
      ? homeworkAIReview
      : null;
  const videoTranscriptSegments = Array.isArray(videoReviewForSelected?.speechAnalysis?.transcription?.segments)
    ? videoReviewForSelected.speechAnalysis?.transcription?.segments as Array<{
      index: number;
      startSeconds: number;
      endSeconds: number;
      text: string;
    }>
    : [];
  const videoSTTProviders = Array.isArray(videoReviewForSelected?.speechAnalysis?.transcription?.providersUsed)
    ? videoReviewForSelected.speechAnalysis.transcription.providersUsed as string[]
    : [];
  const videoSTTFallbackUsed = videoReviewForSelected?.speechAnalysis?.transcription?.fallbackUsed === true;
  const videoAnalysis = videoReviewForSelected?.aiResult?.videoAnalysis;

  if (!open) return null;

  return (
    <>
    <div className="fixed inset-0 z-50 flex bg-background" data-testid="dialog-assignment-submit">

      {/* ── LEFT HALF — Assignment content ── */}
      <div className="w-1/2 flex flex-col border-r border-border overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-muted/30 shrink-0">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center">
              <FileText className="w-4 h-4 text-primary" />
            </div>
            <div>
              <h2 className="font-bold text-base text-foreground leading-tight">{row.homeworkTitle}</h2>
              <p className="text-xs text-muted-foreground mt-0.5">
                {row.className} &middot; {t(`mySpace.assignments.weekday.${["sun", "mon", "tue", "wed", "thu", "fri", "sat"][row.weekday]}`)}, {formatDate(row.sessionDate)}
                {row.sessionIndex != null && ` · ${t("mySpace.assignments.sessionLabel")} ${row.sessionIndex}`}
                {isStaff && row.studentName && ` · ${row.studentName}`}
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-secondary transition-colors text-muted-foreground"
            data-testid="button-close-assignment-dialog"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* Status badge */}
          <div>
            <span className={cn(
              "inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium",
              isAlreadySubmitted
                ? "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400"
                : "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400"
            )}>
              {isAlreadySubmitted && <CheckCircle2 className="w-3.5 h-3.5" />}
              {isAlreadySubmitted ? t("mySpace.assignments.submitted") : t("mySpace.assignments.notSubmitted")}
            </span>
          </div>

          {/* Description */}
          {row.homeworkDescription && (
            <div>
              <h3 className="text-sm font-semibold text-foreground mb-2">{t("mySpace.assignments.content")}</h3>
              <RichContentRenderer text={row.homeworkDescription} />
            </div>
          )}

          {/* Homework file attachments */}
          {row.homeworkAttachments && row.homeworkAttachments.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-foreground mb-3">{t("mySpace.assignments.attachments")}</h3>
              <div className="grid grid-cols-3 gap-3">
                {row.homeworkAttachments.map((att, i) => {
                  const cat = getCategory(att.name);
                  const style = CATEGORY_STYLE[cat];
                  return (
                    <button
                      key={i}
                      type="button"
                      onClick={() => setViewerFile(att)}
                      className="relative flex flex-col items-center gap-2 p-3 rounded-xl border border-border overflow-hidden transition-colors group text-center"
                      data-testid={`link-homework-attachment-${i}`}
                    >
                      <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-all duration-200 flex items-center justify-center rounded-xl">
                        <Eye className="w-6 h-6 text-white opacity-0 group-hover:opacity-100 transition-opacity duration-200" />
                      </div>
                      <div className={cn("w-10 h-10 rounded-lg flex items-center justify-center shrink-0", style.bg)}>
                        {style.icon}
                      </div>
                      <span className="text-xs text-foreground leading-tight break-all line-clamp-2">
                        {att.name}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {!row.homeworkDescription && (!row.homeworkAttachments || row.homeworkAttachments.length === 0) && (
            <div className="text-center py-12 text-muted-foreground text-sm">
              {t("mySpace.assignments.noDescription")}
            </div>
          )}
        </div>
      </div>

      {/* ── RIGHT HALF — Submission / Grading ── */}
      <div className="w-1/2 flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border bg-muted/30 shrink-0">
          <div>
            <h3 className="font-semibold text-base text-foreground">
              {isStaff || viewOnly || isAlreadySubmitted ? t("mySpace.assignments.submittedWorkTitle") : t("mySpace.assignments.submitTitle")}
            </h3>
            <p className="text-xs text-muted-foreground mt-0.5">
              {isStaff
                ? t("mySpace.assignments.viewAndGradeDescription")
                : viewOnly
                  ? t("mySpace.assignments.reviewSubmittedDescription")
                  : isAlreadySubmitted
                    ? t("mySpace.assignments.resubmitDescription")
                    : t("mySpace.assignments.enterWorkDescription")}
            </p>
          </div>

          {/* Staff actions */}
          {isStaff && row.studentSessionContentId && (
            <div className="flex shrink-0 items-center gap-2">
              {row.itemType === "BTVN" && isAlreadySubmitted && (
                <button
                  type="button"
                  onClick={() => setHomeworkAIActionTrigger((current) => current + 1)}
                  disabled={homeworkAIActionState.disabled || gradeHomework.isPending || !canModifyGrade}
                  title={selectedHomeworkAISourceType === "video"
                    ? "AI nhận diện nội dung lời nói từ video đã chọn."
                    : selectedHomeworkAISourceType === "text"
                      ? undefined
                      : "Chọn nội dung Text hoặc chọn một video cụ thể để chấm."}
                  className={cn(
                    "flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-semibold transition-all",
                    homeworkAIActionState.disabled || gradeHomework.isPending || !canModifyGrade
                      ? "cursor-not-allowed border-indigo-200 bg-indigo-50/60 text-indigo-400 dark:border-indigo-900 dark:bg-indigo-950/20"
                      : "border-indigo-300 bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/40 dark:text-indigo-300 dark:hover:bg-indigo-950/70",
                  )}
                  data-testid="button-homework-ai-grade"
                  aria-live="polite"
                >
                  {homeworkAIActionState.loading
                    ? <Loader2 className="h-4 w-4 animate-spin" />
                    : <Sparkles className="h-4 w-4" />}
                  {homeworkAIActionState.label}
                </button>
              )}
              <button
                onClick={handleGrade}
                disabled={!canGrade}
                className={cn(
                  "flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold transition-all",
                  canGrade
                    ? "bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm hover:shadow"
                    : "bg-muted text-muted-foreground cursor-not-allowed"
                )}
                data-testid="button-grade-homework"
              >
                {gradeHomework.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Star className="w-3.5 h-3.5" />}
                {gradeHomework.isPending ? t("mySpace.assignments.saving") : t("mySpace.assignments.grade")}
              </button>
            </div>
          )}

          {/* Submit button for students */}
          {!viewOnly && !isStaff && !isPastDue && (
            <button
              onClick={handleSubmit}
              disabled={!canSubmit}
              className={cn(
                "flex items-center gap-1.5 px-4 py-2 rounded-lg text-sm font-semibold transition-all",
                canSubmit
                  ? "bg-primary text-primary-foreground hover:bg-primary/90 shadow-sm hover:shadow"
                  : "bg-muted text-muted-foreground cursor-not-allowed"
              )}
              data-testid="button-submit-homework"
            >
              {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
              {isPending ? t("mySpace.assignments.submitting") : isAlreadySubmitted ? t("mySpace.assignments.resubmit") : t("mySpace.assignments.submit")}
            </button>
          )}
        </div>

        {/* Staff view: submission + grading form */}
        {isStaff ? (
          <div className="flex-1 overflow-y-auto p-6 space-y-6">
            {row.submissionContent && (
              <div>
                <h4 className="text-sm font-semibold text-foreground mb-2">{t("mySpace.assignments.workContent")}</h4>
                <SubmissionContentDisplay content={row.submissionContent} imageAlt={t("mySpace.assignments.workImageAlt")} />
              </div>
            )}

            {row.submissionAttachments && row.submissionAttachments.length > 0 && (
              <div>
                <h4 className="text-sm font-semibold text-foreground mb-3">{t("mySpace.assignments.studentAttachments")}</h4>
                <AttachmentGrid urls={row.submissionAttachments} testIdPrefix="staff" />
              </div>
            )}

            {!row.submissionContent && (!row.submissionAttachments || row.submissionAttachments.length === 0) && (
              <div className="text-center py-8 text-muted-foreground text-sm border border-dashed border-border rounded-xl">
                {t("mySpace.assignments.noSubmission")}
              </div>
            )}

            {/* Grading section */}
            <div className="border-t border-border pt-5 space-y-4">
              <h4 className="text-sm font-semibold text-foreground flex items-center gap-1.5">
                <Star className="w-4 h-4 text-amber-500" />
                {t("mySpace.assignments.grade")}
              </h4>

              {row.itemType === "BTVN" && isAlreadySubmitted &&
                (!!row.submissionContent?.trim() || submissionVideoOptions.length > 0) && (
                <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/30 p-3 dark:border-indigo-900 dark:bg-indigo-950/10">
                  {submissionVideoOptions.length > 0 && (
                    <div>
                      <label className="mb-1.5 block text-sm font-medium text-foreground">
                        Nguồn bài làm cho AI
                      </label>
                      <select
                        value={selectedHomeworkAISource}
                        onChange={(event) => handleHomeworkAISourceChange(event.target.value)}
                        disabled={homeworkAIActionState.loading}
                        className="w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground disabled:opacity-60"
                        data-testid="select-homework-ai-source"
                      >
                        {!rowHasTextForAI && submissionVideoOptions.length !== 1 && (
                          <option value="">Chọn video cần chấm</option>
                        )}
                        {rowHasTextForAI && <option value="text">Nội dung Text</option>}
                        {submissionVideoOptions.map((video) => (
                          <option key={video.url} value={`video:${video.url}`}>Video: {video.name}</option>
                        ))}
                      </select>
                    </div>
                  )}

                  {selectedHomeworkAIVideo && (
                    <div className="space-y-2">
                      <p className="text-xs font-medium text-foreground">Video gốc: {selectedHomeworkAIVideo.name}</p>
                      <video
                        controls
                        playsInline
                        preload="metadata"
                        src={selectedHomeworkAIVideo.playbackUrl || selectedHomeworkAIVideo.url}
                        poster={selectedHomeworkAIVideo.posterUrl || undefined}
                        className="max-h-72 w-full rounded-lg bg-black"
                        data-testid="video-homework-ai-source"
                      />
                      <a
                        href={selectedHomeworkAIVideo.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-primary underline underline-offset-2"
                      >
                        Mở file video gốc
                      </a>
                    </div>
                  )}

                  {selectedHomeworkAIVideo && (
                    <div className="space-y-3 border-t border-indigo-200 pt-3 dark:border-indigo-900">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-semibold text-foreground">Trạng thái xử lý video</p>
                        <span className={cn(
                          "rounded-full px-2.5 py-1 text-xs font-medium",
                          videoReviewForSelected?.status === "failed"
                            ? "bg-red-100 text-red-700"
                            : videoReviewForSelected?.status === "completed"
                              ? "bg-green-100 text-green-700"
                              : videoReviewForSelected?.status === "queued" || videoReviewForSelected?.status === "processing"
                                ? "bg-blue-100 text-blue-700"
                                : "bg-muted text-muted-foreground",
                        )}>
                          {videoReviewForSelected?.status === "failed"
                            ? "Lỗi"
                            : videoReviewForSelected?.status === "completed"
                              ? "Đã chấm AI — chờ giáo viên xác nhận"
                              : videoReviewForSelected?.status === "queued" || videoReviewForSelected?.status === "processing"
                                ? "Đang xử lý"
                                : "Chưa chấm AI"}
                        </span>
                      </div>

                      {videoReviewForSelected?.errorMessage && (
                        <div className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
                          {videoReviewForSelected.errorMessage}
                        </div>
                      )}

                      {videoReviewForSelected?.transcript && (
                        <div>
                          <p className="mb-1.5 text-sm font-semibold text-foreground">Transcript AI nhận diện</p>
                          {videoSTTProviders.length > 0 && (
                            <p className="mb-2 text-xs text-muted-foreground" data-testid="text-homework-video-stt-providers">
                              Nhận diện bằng: {videoSTTProviders.map((provider) => provider === "openai" ? "OpenAI" : provider === "gemini" ? "Gemini" : provider === "groq" ? "Groq" : provider).join(", ")}
                              {videoSTTFallbackUsed ? " (đã dùng nhà cung cấp dự phòng)" : ""}
                            </p>
                          )}
                          <div className="max-h-56 space-y-2 overflow-y-auto rounded-lg border border-border bg-background p-3 text-sm">
                            {videoTranscriptSegments.length > 0
                              ? videoTranscriptSegments.map((segment) => (
                                <div key={segment.index} className="border-b border-border/70 pb-2 last:border-0 last:pb-0">
                                  <p className="mb-1 text-xs font-medium text-muted-foreground">
                                    Đoạn {segment.index + 1} · {Math.floor(segment.startSeconds / 60)}:{String(Math.floor(segment.startSeconds % 60)).padStart(2, "0")}
                                  </p>
                                  <p className="whitespace-pre-wrap text-foreground">{segment.text || "(Không nhận diện được lời nói ở đoạn này)"}</p>
                                </div>
                              ))
                              : <p className="whitespace-pre-wrap text-foreground">{videoReviewForSelected.transcript}</p>}
                          </div>
                        </div>
                      )}

                      {videoAnalysis && (
                        <div className="space-y-2">
                          <div className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                            <p className="font-semibold">Đây chỉ là đề xuất của AI. Giáo viên cần kiểm tra transcript và video gốc trước khi xác nhận.</p>
                            <p className="mt-1">Điểm nội dung, ngữ pháp, từ vựng và hoàn thành yêu cầu là các điểm tham khảo riêng trên thang 10; tổng điểm vẫn theo rubric của bài. Không chấm phát âm, trọng âm hoặc ngữ điệu.</p>
                          </div>
                          <div className="grid gap-2 sm:grid-cols-2">
                            {videoAnalysis.dimensions.map((dimension) => (
                              <div key={dimension.id} className="rounded-lg border border-border bg-background p-2.5 text-sm">
                                <p className="font-semibold text-foreground">{dimension.label}: {dimension.score.toFixed(1)} / 10</p>
                                <p className="mt-1 text-muted-foreground">{dimension.feedback}</p>
                                {dimension.evidence.map((evidence, index) => (
                                  <p key={`evidence-${index}`} className="mt-2 text-xs text-foreground">
                                    {evidence.verified ? "Bằng chứng" : "Bằng chứng cần kiểm tra"} · đoạn {evidence.paragraphIndex ?? "?"}: “{evidence.quote}”
                                  </p>
                                ))}
                                {dimension.issues.map((issue, index) => (
                                  <div key={`issue-${index}`} className="mt-2 rounded bg-red-50 p-2 text-xs text-red-900">
                                    <p className="font-medium">{issue.issue}</p>
                                    {issue.quote && <p className="mt-1">“{issue.quote}” · đoạn {issue.paragraphIndex ?? "?"}</p>}
                                    {issue.deductionReason && <p className="mt-1">Lý do trừ điểm: {issue.deductionReason}</p>}
                                    {issue.suggestedCorrection && <p className="mt-1">Cách sửa: {issue.suggestedCorrection}</p>}
                                    {!issue.verified && <p className="mt-1 font-medium">Không xác minh được trích dẫn trong transcript.</p>}
                                  </div>
                                ))}
                              </div>
                            ))}
                          </div>
                          {videoAnalysis.warnings.length > 0 && (
                            <ul className="list-disc space-y-1 pl-5 text-xs text-amber-900">
                              {videoAnalysis.warnings.map((warning, index) => <li key={index}>{warning}</li>)}
                            </ul>
                          )}
                          {videoReviewForSelected?.aiResult && (
                            <p className="text-xs font-semibold text-foreground">
                              Điểm tổng AI đề xuất: {videoReviewForSelected.aiResult.suggestedTotalScore} / {videoReviewForSelected.aiResult.maxScore}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {homeworkAIActionState.message && (
                <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700" role="alert">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <span>{homeworkAIActionState.message}</span>
                </div>
              )}
              {pendingAIReviewId && (
                <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-medium">Đây chỉ là đề xuất của AI. Giáo viên cần rà soát và xác nhận trước khi dùng để chấm.</p>
                    <p className="mt-1 text-xs">AI chưa lưu điểm chính thức. Chỉnh sửa hai ô bên dưới nếu cần, rồi bấm “Chấm bài” để xác nhận.</p>
                  </div>
                </div>
              )}

              <div>
                <label className="text-sm font-medium text-foreground mb-1.5 block">Điểm</label>
                {canModifyGrade ? (
                  <input
                    type="text"
                    value={gradeScore}
                    onChange={(e) => setGradeScore(e.target.value)}
                    placeholder={t("mySpace.assignments.enterScore")}
                    className="w-full rounded-xl border border-border bg-background px-4 py-2.5 text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2 focus:ring-primary/30"
                    data-testid="input-grade-score"
                  />
                ) : (
                  <p className="rounded-xl border border-border bg-muted/30 px-4 py-2.5 text-sm text-foreground">
                    {gradeScore || "—"}
                  </p>
                )}
              </div>

              <div>
                <label className="text-sm font-medium text-foreground mb-1.5 block">{t("mySpace.assignments.gradeComment")}</label>
                {canModifyGrade ? (
                  <RichEditor
                    value={gradeComment}
                    onChange={setGradeComment}
                    placeholder={t("mySpace.assignments.enterComment")}
                    data-testid="textarea-grade-comment"
                  />
                ) : (
                  <p className="rounded-xl border border-border bg-muted/30 px-4 py-2.5 text-sm text-foreground whitespace-pre-wrap">
                    {gradeComment || "—"}
                  </p>
                )}
              </div>

              {row.itemType === "BTVN" && isAlreadySubmitted && row.studentSessionContentId && (
                <HomeworkAISuggestionButton
                  studentSessionContentId={row.studentSessionContentId}
                  permissionContext={permissionContext}
                  canModify={canModifyGrade}
                  hasText={rowHasTextForAI}
                  sourceType={selectedHomeworkAISourceType}
                  videoUrl={selectedHomeworkAIVideoUrl}
                  trigger={homeworkAIActionTrigger}
                  onActionStateChange={handleHomeworkAIActionStateChange}
                  onSuggestionReady={handleAISuggestionReady}
                  onReviewUpdate={handleHomeworkAIReviewUpdate}
                />
              )}
            </div>
          </div>
        ) : isPastDue ? (
          /* Past deadline — read-only view with notice */
          <div className="flex-1 overflow-y-auto p-6 space-y-6">
            <div className="flex items-start gap-3 px-4 py-3 rounded-xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800">
              <span className="text-red-500 dark:text-red-400 mt-0.5 text-base">⏰</span>
              <p className="text-sm text-red-700 dark:text-red-300 font-medium">
                {t("mySpace.assignments.pastDue")}
              </p>
            </div>
            {row.submissionContent && (
              <div>
                <h4 className="text-sm font-semibold text-foreground mb-2">{t("mySpace.assignments.workContent")}</h4>
                <SubmissionContentDisplay content={row.submissionContent} imageAlt={t("mySpace.assignments.workImageAlt")} />
              </div>
            )}
            {row.submissionAttachments && row.submissionAttachments.length > 0 && (
              <div>
                <h4 className="text-sm font-semibold text-foreground mb-3">{t("mySpace.assignments.fileAttachments")}</h4>
                <AttachmentGrid urls={row.submissionAttachments} testIdPrefix="student" />
              </div>
            )}
            {!row.submissionContent && (!row.submissionAttachments || row.submissionAttachments.length === 0) && (
              <div className="text-center py-8 text-muted-foreground text-sm">
                {t("mySpace.assignments.noSubmittedContent")}
              </div>
            )}
          </div>
        ) : viewOnly ? (
          /* Student view-only */
          <div className="flex-1 overflow-y-auto p-6 space-y-6">
            {row.submissionContent && (
              <div>
                <h4 className="text-sm font-semibold text-foreground mb-2">{t("mySpace.assignments.workContent")}</h4>
                <SubmissionContentDisplay content={row.submissionContent} imageAlt={t("mySpace.assignments.workImageAlt")} />
              </div>
            )}

            {row.submissionAttachments && row.submissionAttachments.length > 0 && (
              <div>
                <h4 className="text-sm font-semibold text-foreground mb-3">{t("mySpace.assignments.fileAttachments")}</h4>
                <AttachmentGrid urls={row.submissionAttachments} testIdPrefix="student" />
              </div>
            )}

            {!row.submissionContent && (!row.submissionAttachments || row.submissionAttachments.length === 0) && (
              <div className="text-center py-12 text-muted-foreground text-sm">
                {t("mySpace.assignments.noSubmittedContent")}
              </div>
            )}
          </div>
        ) : (
          /* Student editable form */
          <div className="flex-1 overflow-y-auto p-6 space-y-5">
            <div>
              <label className="text-sm font-medium text-foreground mb-1.5 block">{t("mySpace.assignments.workContent")}</label>

              <RichEditor
                value={submissionText}
                onChange={setSubmissionText}
                placeholder={t("mySpace.assignments.enterWork")}
                minHeight="220px"
              />
            </div>

            {/* File attachments */}
            <div>
              <label className="text-sm font-medium text-foreground mb-2 block">{t("mySpace.assignments.attachFile")}</label>
              <FileAttachmentInput
                value={attachments}
                onChange={setAttachments}
                disabled={isPending}
                maxSizeMb={ASSIGNMENT_UPLOAD_MAX_FILE_BYTES / (1024 * 1024)}
                maxTotalSizeMb={ASSIGNMENT_UPLOAD_MAX_BATCH_BYTES / (1024 * 1024)}
                uploadFiles={uploadFilesApi}
                onUploadingChange={setIsUploading}
              />
            </div>
          </div>
        )}
      </div>
    </div>
    <FileViewer
      open={!!viewerFile}
      onClose={() => setViewerFile(null)}
      url={viewerFile?.url ?? ""}
      name={viewerFile?.name ?? ""}
      playbackUrl={viewerFile?.playbackUrl}
      posterUrl={viewerFile?.posterUrl}
      canDownload={canDownload}
    />
    </>
  );
}

/* ── Helpers ── */
function SubmissionContentDisplay({ content, imageAlt }: { content: string; imageAlt: string }) {
  if (content.trimStart().startsWith("<")) {
    return (
      <div
        className="rounded-xl border border-border bg-muted/20 px-4 py-3 prose prose-sm max-w-none dark:prose-invert min-h-[80px]"
        dangerouslySetInnerHTML={{ __html: content }}
      />
    );
  }
  const lines = content.split("\n");
  return (
    <div className="rounded-xl border border-border bg-muted/20 px-4 py-3 text-sm text-foreground leading-relaxed space-y-2 min-h-[80px]">
      {lines.map((line, i) => {
        if (/^\/uploads\//.test(line.trim()) || /^https?:\/\//.test(line.trim())) {
          const url = line.trim();
          if (/\.(jpg|jpeg|png|gif|webp|svg|bmp)(\?.*)?$/i.test(url)) {
            return (
              <div key={i}>
                <img src={url} alt={imageAlt} className="max-h-60 rounded-lg object-contain border border-border" />
              </div>
            );
          }
          return (
            <div key={i}>
              <a href={url} target="_blank" rel="noopener noreferrer" className="text-blue-600 dark:text-blue-400 hover:underline break-all text-xs">
                {url}
              </a>
            </div>
          );
        }
        return line ? <p key={i}>{line}</p> : <br key={i} />;
      })}
    </div>
  );
}

function AttachmentGrid({ urls, testIdPrefix }: { urls: Array<string | AssignmentAttachment>; testIdPrefix: string }) {
  const [viewerFile, setViewerFile] = useState<AssignmentAttachment | null>(null);
  const canDownload = useCanDownloadFiles();
  return (
    <>
    <div className="grid grid-cols-3 gap-3">
      {urls.map((entry, i) => {
        const url: string = typeof entry === "string" ? entry : (entry.url ?? "");
        const name: string = typeof entry === "string" ? getFileName(entry) : (entry.name && !entry.name.startsWith("http") ? entry.name : getFileName(url));
        const attachment = typeof entry === "string" ? { name, url } : { ...entry, name, url };
        const cat = getCategory(name);
        const style = CATEGORY_STYLE[cat];
        const hasVideoPoster = cat === "video" && !!attachment.posterUrl;
        return (
          <button
            key={i}
            type="button"
            onClick={() => setViewerFile(attachment)}
            className="relative flex flex-col items-center gap-2 p-3 rounded-xl border border-border overflow-hidden transition-colors group text-center hover:bg-muted/40"
            data-testid={`link-submission-attachment-${testIdPrefix}-${i}`}
          >
            {!hasVideoPoster && (
              <div className="absolute inset-0 bg-black/0 group-hover:bg-black/30 transition-all duration-200 flex items-center justify-center rounded-xl">
                <Eye className="w-6 h-6 text-white opacity-0 group-hover:opacity-100 transition-opacity duration-200" />
              </div>
            )}
            {hasVideoPoster ? (
              <div className="relative w-full aspect-video rounded-lg overflow-hidden bg-muted shrink-0">
                <div className={cn("absolute inset-0 flex items-center justify-center", style.bg)}>
                  {style.icon}
                </div>
                <img
                  src={attachment.posterUrl!}
                  alt=""
                  loading="lazy"
                  decoding="async"
                  className="absolute inset-0 h-full w-full object-cover transition group-hover:brightness-75"
                  onError={(event) => event.currentTarget.remove()}
                />
                <span className="absolute inset-0 flex items-center justify-center">
                  <span className="flex h-10 w-10 items-center justify-center rounded-full bg-black/60 text-white shadow-sm">
                    <Play className="ml-0.5 h-5 w-5 fill-current" aria-hidden="true" />
                  </span>
                </span>
              </div>
            ) : (
              <div className={cn("w-10 h-10 rounded-lg flex items-center justify-center shrink-0", style.bg)}>
                {style.icon}
              </div>
            )}
            <span className="text-xs text-foreground leading-tight break-all line-clamp-2">{name}</span>
          </button>
        );
      })}
    </div>
    <FileViewer
      open={!!viewerFile}
      onClose={() => setViewerFile(null)}
      url={viewerFile?.url ?? ""}
      name={viewerFile?.name ?? ""}
      playbackUrl={viewerFile?.playbackUrl}
      posterUrl={viewerFile?.posterUrl}
      canDownload={canDownload}
    />
    </>
  );
}
