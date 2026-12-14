import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { getAuthHeaders } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import type { HomeworkAIResult } from "@shared/homework-ai-grading";

export interface HomeworkAIHeaderActionState {
  label: string;
  disabled: boolean;
  loading: boolean;
  message: string | null;
}

export interface HomeworkAIReviewRow {
  id: string;
  status: "queued" | "processing" | "completed" | "failed";
  decisionStatus: "draft" | "applied";
  sourceType: "text" | "video" | "combined";
  transcript?: string | null;
  speechAnalysis?: Record<string, any> | null;
  aiResult: HomeworkAIResult | null;
  errorMessage: string | null;
  isStale?: boolean;
}

interface Props {
  studentSessionContentId: string;
  permissionContext: "my-space" | "education";
  canModify: boolean;
  hasText: boolean;
  sourceType: "combined";
  videoUrls: string[];
  trigger: number;
  onActionStateChange: (state: HomeworkAIHeaderActionState) => void;
  onSuggestionReady: (review: HomeworkAIReviewRow, score: string, comment: string) => void;
  onReviewUpdate?: (review: HomeworkAIReviewRow | null) => void;
}

async function requestJson<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(path, {
    method,
    headers: { ...getAuthHeaders(), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.message || "Yêu cầu không thành công.");
  return data as T;
}

export function buildHomeworkAISuggestion(result: HomeworkAIResult): { score: string; comment: string } {
  if (result.sourceResults?.length) {
    const escapeHeading = (value: string) => value
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
    const sections = result.sourceResults.map((source) => {
      const sourceResult = source.aiResult as unknown as HomeworkAIResult;
      const sourceComment = buildHomeworkAISuggestion(sourceResult).comment;
      return [
        `<p style="color:#17365d"><strong>${escapeHeading(source.label)} — ${source.scoreOutOfTen.toFixed(1)} / 10</strong></p>`,
        sourceComment,
      ].join("");
    });
    return {
      score: `${Number(result.suggestedTotalScore.toFixed(2))} / ${Number(result.maxScore.toFixed(2))}`,
      comment: sections.join(""),
    };
  }

  const sections: Array<{ heading: string; items: string[] }> = [];
  const headingAliases = new Map([
    ["nhận xét chung", "Nhận xét chung"],
    ["điểm tốt", "Điểm tốt"],
    ["điểm mạnh", "Điểm tốt"],
    ["điểm cần cải thiện", "Điểm cần cải thiện"],
    ["điểm yếu", "Điểm cần cải thiện"],
    ["lỗi cụ thể", "Lỗi cụ thể và cách sửa"],
    ["lỗi cụ thể và cách sửa", "Lỗi cụ thể và cách sửa"],
    ["cách sửa", "Cách sửa"],
    ["gợi ý cải thiện", "Gợi ý cải thiện"],
  ]);
  const addSection = (heading: string, items: string[]) => {
    const cleanedItems = items.map((item) => item.trim()).filter(Boolean);
    if (!cleanedItems.length) return;
    const existing = sections.find((section) => section.heading === heading);
    if (existing) {
      for (const item of cleanedItems) {
        if (!existing.items.includes(item)) existing.items.push(item);
      }
      return;
    }
    sections.push({ heading, items: cleanedItems });
  };

  let currentSection: { heading: string; items: string[] } | null = null;
  for (const line of result.overallFeedback.split(/\r?\n/).map((item) => item.trim()).filter(Boolean)) {
    const match = line.match(/^(Nhận xét chung|Điểm tốt|Điểm mạnh|Điểm cần cải thiện|Điểm yếu|Lỗi cụ thể(?:\s+và cách sửa)?|Cách sửa|Gợi ý cải thiện)\s*[:：]\s*(.*)$/i);
    if (match) {
      if (currentSection) addSection(currentSection.heading, currentSection.items);
      const heading = headingAliases.get(match[1].toLocaleLowerCase("vi")) ?? "Nhận xét chung";
      currentSection = { heading, items: match[2] ? [match[2]] : [] };
      continue;
    }
    if (!currentSection) currentSection = { heading: "Nhận xét chung", items: [] };
    currentSection.items.push(line);
  }
  if (currentSection) addSection(currentSection.heading, currentSection.items);

  const criterionFeedback = result.criteria
    .map((criterion) => criterion.feedback.trim())
    .filter(Boolean);
  addSection("Chi tiết đánh giá", criterionFeedback);
  if (result.strengths.length) addSection("Điểm tốt", result.strengths);
  if (result.weaknesses.length) addSection("Điểm cần cải thiện", result.weaknesses);
  if (result.improvementSuggestions.length) addSection("Gợi ý cải thiện", result.improvementSuggestions);
  if (result.videoAnalysis) {
    addSection("Điểm thành phần bài nói (tham khảo /10)", result.videoAnalysis.dimensions.map((dimension) =>
      `${dimension.label}: ${dimension.score.toFixed(1)} / 10 — ${dimension.feedback}`
    ));
    const evidence = result.videoAnalysis.dimensions.flatMap((dimension) =>
      dimension.evidence
        .filter((item) => item.verified && item.quote)
        .map((item) => `Đoạn ${item.paragraphIndex ?? "?"}: “${item.quote}” — ${item.explanation}`)
    );
    addSection("Bằng chứng từ transcript", evidence);
    const issues = result.videoAnalysis.dimensions.flatMap((dimension) =>
      dimension.issues.map((item) =>
        `${item.verified && item.quote ? `Đoạn ${item.paragraphIndex}: “${item.quote}”. ` : ""}${item.issue}${item.deductionReason ? ` Lý do trừ điểm: ${item.deductionReason}.` : ""}${item.suggestedCorrection ? ` Cách sửa: ${item.suggestedCorrection}` : ""}`
      )
    );
    addSection("Lỗi cụ thể và cách sửa", issues);
  }

  const escapeHtml = (value: string) => value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
  const comment = sections.map(({ heading, items }) =>
    `<p><strong>${escapeHtml(heading)}</strong></p><ul>${items.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>`
  ).join("");

  return {
    score: `${Number(result.suggestedTotalScore.toFixed(2))} / ${Number(result.maxScore.toFixed(2))}`,
    comment,
  };
}

export function HomeworkAISuggestionButton({
  studentSessionContentId,
  permissionContext,
  canModify,
  hasText,
  sourceType,
  videoUrls,
  trigger,
  onActionStateChange,
  onSuggestionReady,
  onReviewUpdate,
}: Props) {
  const { toast } = useToast();
  const prefix = permissionContext === "my-space"
    ? "/api/my-space/homework-ai"
    : "/api/learning-overview/homework-ai";
  const [activeReviewId, setActiveReviewId] = useState<string | null>(null);
  const [status, setStatus] = useState<"idle" | "running" | "completed" | "failed">("idle");
  const [message, setMessage] = useState<string | null>(null);
  const hasPreviousAIReview = useRef(false);
  const handledTrigger = useRef(0);
  const handledReviewId = useRef<string | null>(null);

  const reviewQuery = useQuery({
    queryKey: [prefix, "ai-suggestion", studentSessionContentId, activeReviewId, sourceType, videoUrls],
    enabled: !!studentSessionContentId,
    queryFn: () => requestJson<HomeworkAIReviewRow | null>(
      "GET",
      `${prefix}/submissions/${studentSessionContentId}/reviews/latest`,
    ),
    refetchInterval: (query) => {
      const review = query.state.data as HomeworkAIReviewRow | null | undefined;
      return review?.status === "queued" || review?.status === "processing" ? 2000 : false;
    },
  });

  useEffect(() => {
    const review = reviewQuery.data;
    if (review && review.id === activeReviewId) onReviewUpdate?.(review);
  }, [activeReviewId, onReviewUpdate, reviewQuery.data]);

  useEffect(() => {
    setActiveReviewId(null);
    setStatus("idle");
    setMessage(null);
    hasPreviousAIReview.current = false;
    handledReviewId.current = null;
  }, [sourceType, videoUrls]);

  useEffect(() => {
    const review = reviewQuery.data;
    if (activeReviewId || !review) return;
    const sourceMatches = review.sourceType === sourceType;
    if (!sourceMatches || review.isStale || review.decisionStatus !== "draft") return;
    onReviewUpdate?.(review);
    if (review.status === "queued" || review.status === "processing") setStatus("running");
    if (review.status === "completed") setStatus("completed");
    if (review.status === "failed") {
      hasPreviousAIReview.current = false;
      setStatus("failed");
      setMessage(review.errorMessage);
    }
  }, [activeReviewId, onReviewUpdate, reviewQuery.data, sourceType]);

  const startMutation = useMutation({
    mutationFn: () => requestJson<{ id: string }>(
      "POST",
      `${prefix}/submissions/${studentSessionContentId}/reviews`,
      {
        regrade: hasPreviousAIReview.current,
        sourceType,
        videoUrls,
      },
    ),
    onSuccess: (review) => {
      handledReviewId.current = null;
      setMessage(null);
      setStatus("running");
      setActiveReviewId(review.id);
    },
    onError: (error: Error) => {
      setStatus("failed");
      setMessage(error.message);
      toast({ title: "Không thể tạo gợi ý AI", description: error.message, variant: "destructive" });
    },
  });

  const loading = status === "running" || startMutation.isPending;
  const cachedReviewMatches = !activeReviewId &&
    reviewQuery.data?.status === "completed" &&
    reviewQuery.data.decisionStatus === "draft" &&
    !reviewQuery.data.isStale &&
    reviewQuery.data.sourceType === sourceType;
  const actionState = useMemo<HomeworkAIHeaderActionState>(() => ({
    label: loading
      ? "Đang chấm toàn bộ bài..."
      : status === "failed"
        ? "Thử lại phần chưa chấm"
        : status === "completed"
          ? cachedReviewMatches && !hasPreviousAIReview.current ? "Xem gợi ý AI" : "Chấm lại toàn bộ bài"
          : "AI chấm toàn bộ bài",
    disabled: !canModify || (!hasText && videoUrls.length === 0) || loading,
    loading,
    message,
  }), [cachedReviewMatches, canModify, hasText, loading, message, sourceType, status, videoUrls]);

  useEffect(() => {
    onActionStateChange(actionState);
  }, [actionState, onActionStateChange]);

  useEffect(() => {
    if (!trigger || trigger === handledTrigger.current) return;
    handledTrigger.current = trigger;
    if (!canModify || (!hasText && videoUrls.length === 0) || loading) return;
    setMessage(null);
    setStatus("running");
    startMutation.mutate();
  }, [canModify, hasText, loading, sourceType, startMutation, trigger, videoUrls]);

  useEffect(() => {
    const review = reviewQuery.data;
    if (!review || review.id !== activeReviewId || handledReviewId.current === review.id) return;
    if (review.status === "failed" || review.isStale || (review.status === "completed" && !review.aiResult)) {
      handledReviewId.current = review.id;
      hasPreviousAIReview.current = false;
      setStatus("failed");
      const errorMessage = review.isStale
        ? "Bài nộp đã thay đổi sau lần AI chấm. Hãy chấm lại để lấy gợi ý mới."
        : review.errorMessage || "AI chưa thể tạo gợi ý. Hãy thử lại.";
      setMessage(errorMessage);
      toast({
        title: "AI chưa thể tạo gợi ý",
        description: errorMessage,
        variant: "destructive",
      });
      return;
    }
    if (review.status !== "completed" || !review.aiResult) return;

    handledReviewId.current = review.id;
    hasPreviousAIReview.current = true;
    setStatus("completed");
    const suggestion = buildHomeworkAISuggestion(review.aiResult);
    onSuggestionReady(review, suggestion.score, suggestion.comment);
    toast({
      title: "AI đã điền điểm và nhận xét gợi ý",
      description: "Rà soát hoặc chỉnh sửa hai ô rồi bấm “Chấm bài” để lưu chính thức.",
    });
  }, [activeReviewId, onSuggestionReady, reviewQuery.data, toast]);

  return null;
}
