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

interface ReviewRow {
  id: string;
  status: "queued" | "processing" | "completed" | "failed";
  aiResult: HomeworkAIResult | null;
  errorMessage: string | null;
  isStale?: boolean;
}

interface Props {
  studentSessionContentId: string;
  permissionContext: "my-space" | "education";
  canModify: boolean;
  hasText: boolean;
  trigger: number;
  onActionStateChange: (state: HomeworkAIHeaderActionState) => void;
  onSuggestionReady: (reviewId: string, score: string, comment: string) => void;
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
  const lines = [
    result.overallFeedback.trim(),
    result.criteria.map((criterion) => criterion.feedback.trim()).filter(Boolean).join("\n"),
    result.strengths.length ? `Điểm mạnh: ${result.strengths.join("; ")}` : "",
    result.weaknesses.length ? `Điểm cần cải thiện: ${result.weaknesses.join("; ")}` : "",
    result.improvementSuggestions.length ? `Gợi ý cải thiện: ${result.improvementSuggestions.join("; ")}` : "",
  ].filter(Boolean);
  return {
    score: `${Number(result.suggestedTotalScore.toFixed(2))} / ${Number(result.maxScore.toFixed(2))}`,
    comment: lines.join("\n\n"),
  };
}

export function HomeworkAISuggestionButton({
  studentSessionContentId,
  permissionContext,
  canModify,
  hasText,
  trigger,
  onActionStateChange,
  onSuggestionReady,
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
    queryKey: [prefix, "ai-suggestion", studentSessionContentId, activeReviewId],
    enabled: !!activeReviewId,
    queryFn: () => requestJson<ReviewRow | null>(
      "GET",
      `${prefix}/submissions/${studentSessionContentId}/reviews/latest`,
    ),
    refetchInterval: (query) => {
      const review = query.state.data as ReviewRow | null | undefined;
      return review?.status === "queued" || review?.status === "processing" ? 2000 : false;
    },
  });

  const startMutation = useMutation({
    mutationFn: () => requestJson<{ id: string }>(
      "POST",
      `${prefix}/submissions/${studentSessionContentId}/reviews`,
      { regrade: hasPreviousAIReview.current },
    ),
    onSuccess: (review) => {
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
  const actionState = useMemo<HomeworkAIHeaderActionState>(() => ({
    label: loading
      ? "Đang chấm AI..."
      : !hasText
        ? "Chỉ chấm Text"
        : status === "failed"
          ? "Thử lại AI"
          : status === "completed"
            ? "Chấm lại AI"
            : "AI gợi ý điểm",
    disabled: !canModify || !hasText || loading,
    loading,
    message,
  }), [canModify, hasText, loading, message, status]);

  useEffect(() => {
    onActionStateChange(actionState);
  }, [actionState, onActionStateChange]);

  useEffect(() => {
    if (!trigger || trigger === handledTrigger.current) return;
    handledTrigger.current = trigger;
    if (!canModify || !hasText || loading) return;
    setMessage(null);
    setStatus("running");
    startMutation.mutate();
  }, [canModify, hasText, loading, startMutation, trigger]);

  useEffect(() => {
    const review = reviewQuery.data;
    if (!review || review.id !== activeReviewId || handledReviewId.current === review.id) return;
    if (review.status === "failed" || review.isStale || (review.status === "completed" && !review.aiResult)) {
      handledReviewId.current = review.id;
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
    onSuggestionReady(review.id, suggestion.score, suggestion.comment);
    toast({
      title: "AI đã điền điểm và nhận xét gợi ý",
      description: "Rà soát hoặc chỉnh sửa hai ô rồi bấm “Chấm bài” để lưu chính thức.",
    });
  }, [activeReviewId, onSuggestionReady, reviewQuery.data, toast]);

  return null;
}
