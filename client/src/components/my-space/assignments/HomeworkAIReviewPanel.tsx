import React, { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, Check, ChevronDown, ChevronUp, Loader2, Plus, Sparkles, Save } from "lucide-react";
import type {
  HomeworkAIResult,
  HomeworkRubricInput,
  HomeworkTeacherRevision,
} from "@shared/homework-ai-grading";
import {
  homeworkRubricSchema,
  homeworkTeacherRevisionSchema,
} from "@shared/homework-ai-grading";
import { getAuthHeaders } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";

interface Props {
  studentSessionContentId: string;
  permissionContext: "my-space" | "education";
  canModify: boolean;
  hasText: boolean;
  hasOfficialGrade: boolean;
  headerActionTrigger: number;
  onHeaderActionStateChange: (state: HomeworkAIHeaderActionState) => void;
  onConfirmed: (score: string, comment: string) => void;
}

export interface HomeworkAIHeaderActionState {
  label: string;
  disabled: boolean;
  loading: boolean;
}

export function getHomeworkAIHeaderActionState(input: {
  isLoading: boolean;
  canModify: boolean;
  hasText: boolean;
  busy: boolean;
  reviewRunning: boolean;
  proposalRunning: boolean;
  hasRubric: boolean;
  proposalStatus?: ProposalRow["status"];
  reviewStatus?: ReviewRow["status"];
}): HomeworkAIHeaderActionState {
  const waitingForRubricApproval = !input.hasRubric && input.proposalStatus === "proposed";
  let label = "AI chấm bài";
  if (input.isLoading) label = "Đang tải AI...";
  else if (input.reviewRunning) label = "Đang chấm...";
  else if (input.proposalRunning) label = "Đang tạo rubric...";
  else if (waitingForRubricApproval) label = "Xem rubric";
  else if (!input.hasRubric && input.proposalStatus === "failed") label = "Thử lại AI";
  else if (input.hasRubric && input.reviewStatus === "completed") label = "Chấm lại AI";
  else if (input.hasRubric && input.reviewStatus === "failed") label = "Thử lại AI";
  else if (!input.hasRubric) label = "Đề xuất rubric";

  return {
    label,
    disabled: input.isLoading || !input.canModify || !input.hasText ||
      input.busy || input.reviewRunning || input.proposalRunning,
    loading: input.isLoading || input.reviewRunning || input.proposalRunning || input.busy,
  };
}

type TemplateRow = {
  id: string;
  title: string;
  description: string | null;
  criteria: HomeworkRubricInput["criteria"];
  maxScore: string | number;
  version: number;
};

type ProposalRow = {
  id: string;
  status: "generating" | "proposed" | "approved" | "failed" | "rejected";
  proposedRubric: HomeworkRubricInput;
  teacherRevision: HomeworkRubricInput | null;
  errorMessage: string | null;
};

type ReviewRow = {
  id: string;
  status: "queued" | "processing" | "completed" | "failed";
  decisionStatus: "draft" | "applied" | "rejected";
  aiResult: HomeworkAIResult | null;
  teacherRevision: HomeworkTeacherRevision | null;
  errorMessage: string | null;
  isStale?: boolean;
};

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

function makeLocalCriterionId() {
  return `criterion-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function rubricTotal(rubric: HomeworkRubricInput): number {
  return Number(rubric.criteria.reduce((sum, criterion) => sum + criterion.maxScore, 0).toFixed(2));
}

function resultToRevision(result: HomeworkAIResult): HomeworkTeacherRevision {
  return homeworkTeacherRevisionSchema.parse({
    totalScore: result.suggestedTotalScore,
    maxScore: result.maxScore,
    criteria: result.criteria,
    overallFeedback: result.overallFeedback,
    strengths: result.strengths,
    weaknesses: result.weaknesses,
    improvementSuggestions: result.improvementSuggestions,
  });
}

function formatNumber(value: number): string {
  return Number(value.toFixed(2)).toString();
}

export function HomeworkAIReviewPanel({
  studentSessionContentId,
  permissionContext,
  canModify,
  hasText,
  hasOfficialGrade,
  headerActionTrigger,
  onHeaderActionStateChange,
  onConfirmed,
}: Props) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const prefix = permissionContext === "my-space"
    ? "/api/my-space/homework-ai"
    : "/api/learning-overview/homework-ai";
  const rubricQueryKey = [prefix, "rubric", studentSessionContentId];
  const reviewQueryKey = [prefix, "review", studentSessionContentId];
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [proposalDraft, setProposalDraft] = useState<HomeworkRubricInput | null>(null);
  const [saveAsTemplate, setSaveAsTemplate] = useState(false);
  const [revision, setRevision] = useState<HomeworkTeacherRevision | null>(null);
  const [showResultDetails, setShowResultDetails] = useState(true);
  const panelRef = useRef<HTMLElement>(null);
  const handledHeaderActionRef = useRef(0);

  const rubricQuery = useQuery({
    queryKey: rubricQueryKey,
    queryFn: () => requestJson<any>("GET", `${prefix}/submissions/${studentSessionContentId}/rubric`),
  });
  const templatesQuery = useQuery({
    queryKey: [prefix, "rubrics"],
    queryFn: () => requestJson<TemplateRow[]>("GET", `${prefix}/rubrics`),
  });
  const reviewQuery = useQuery({
    queryKey: reviewQueryKey,
    queryFn: () => requestJson<ReviewRow | null>("GET", `${prefix}/submissions/${studentSessionContentId}/reviews/latest`),
    refetchInterval: (query) => {
      const review = query.state.data as ReviewRow | null | undefined;
      return review?.status === "queued" || review?.status === "processing" ? 2000 : false;
    },
  });

  const currentRubric = useMemo(() => {
    const value = rubricQuery.data?.rubric;
    if (!value) return null;
    const parsed = homeworkRubricSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  }, [rubricQuery.data?.rubric]);
  const latestProposal = rubricQuery.data?.latestProposal as ProposalRow | null | undefined;
  const latestReview = reviewQuery.data ?? null;

  useEffect(() => {
    if (!latestProposal || latestProposal.status !== "proposed") {
      setProposalDraft(null);
      return;
    }
    const candidate = latestProposal.teacherRevision ?? latestProposal.proposedRubric;
    const parsed = homeworkRubricSchema.safeParse(candidate);
    setProposalDraft(parsed.success ? parsed.data : null);
  }, [latestProposal?.id, latestProposal?.status, latestProposal?.teacherRevision, latestProposal?.proposedRubric]);

  useEffect(() => {
    if (!latestReview?.id || latestReview.status !== "completed") {
      setRevision(null);
      return;
    }
    const candidate = latestReview.teacherRevision ?? (latestReview.aiResult ? resultToRevision(latestReview.aiResult) : null);
    const parsed = candidate ? homeworkTeacherRevisionSchema.safeParse(candidate) : null;
    setRevision(parsed?.success ? parsed.data : null);
  }, [latestReview?.id, latestReview?.status, latestReview?.teacherRevision, latestReview?.aiResult]);

  const proposalMutation = useMutation({
    mutationFn: () => requestJson<ProposalRow>(
      "POST",
      `${prefix}/submissions/${studentSessionContentId}/rubric-proposals`,
      {},
    ),
    onSuccess: async (proposal) => {
      await queryClient.invalidateQueries({ queryKey: rubricQueryKey });
      const candidate = proposal.teacherRevision ?? proposal.proposedRubric;
      const parsed = homeworkRubricSchema.safeParse(candidate);
      setProposalDraft(parsed.success ? parsed.data : null);
      if (proposal.status === "proposed") {
        toast({ title: "AI đã đề xuất rubric", description: "Hãy rà soát và xác nhận rubric trước khi chấm." });
      }
    },
    onError: async (error: Error) => {
      await queryClient.invalidateQueries({ queryKey: rubricQueryKey });
      toast({ title: "Không thể đề xuất rubric", description: error.message, variant: "destructive" });
    },
  });

  const saveProposalMutation = useMutation({
    mutationFn: async () => {
      if (!proposalDraft || !latestProposal?.id) throw new Error("Chưa có rubric đề xuất để lưu.");
      const rubric = homeworkRubricSchema.parse({ ...proposalDraft, maxScore: rubricTotal(proposalDraft) });
      return requestJson<ProposalRow>("PATCH", `${prefix}/rubric-proposals/${latestProposal.id}`, rubric);
    },
    onSuccess: (proposal) => {
      setProposalDraft(proposal.teacherRevision ?? proposal.proposedRubric);
      toast({ title: "Đã lưu chỉnh sửa rubric" });
    },
    onError: (error: Error) => toast({ title: "Không thể lưu rubric", description: error.message, variant: "destructive" }),
  });

  const approveProposalMutation = useMutation({
    mutationFn: async () => {
      if (!latestProposal?.id || !proposalDraft) throw new Error("Chưa có rubric để xác nhận.");
      const rubric = homeworkRubricSchema.parse({ ...proposalDraft, maxScore: rubricTotal(proposalDraft) });
      await requestJson("PATCH", `${prefix}/rubric-proposals/${latestProposal.id}`, rubric);
      return requestJson("POST", `${prefix}/rubric-proposals/${latestProposal.id}/approve`, { saveAsTemplate });
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: rubricQueryKey });
      await queryClient.invalidateQueries({ queryKey: [prefix, "rubrics"] });
      setProposalDraft(null);
      toast({ title: "Đã xác nhận rubric", description: "AI chỉ được chấm sau bước xác nhận này." });
    },
    onError: (error: Error) => toast({ title: "Không thể xác nhận rubric", description: error.message, variant: "destructive" }),
  });

  const applyTemplateMutation = useMutation({
    mutationFn: () => requestJson(
      "PUT",
      `${prefix}/submissions/${studentSessionContentId}/rubric`,
      { rubricId: selectedTemplateId },
    ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: rubricQueryKey });
      toast({ title: "Đã gắn rubric vào bài tập" });
    },
    onError: (error: Error) => toast({ title: "Không thể gắn rubric", description: error.message, variant: "destructive" }),
  });

  const saveCurrentRubricMutation = useMutation({
    mutationFn: async () => {
      if (!currentRubric) throw new Error("Không có rubric để lưu.");
      const saved = await requestJson<TemplateRow>("POST", `${prefix}/rubrics`, currentRubric);
      await requestJson(
        "PUT",
        `${prefix}/submissions/${studentSessionContentId}/rubric`,
        { rubricId: saved.id },
      );
      return saved;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: rubricQueryKey });
      await queryClient.invalidateQueries({ queryKey: [prefix, "rubrics"] });
      toast({ title: "Đã lưu rubric thành mẫu", description: "Rubric này có thể được chọn cho bài tập khác." });
    },
    onError: (error: Error) => toast({ title: "Không thể lưu rubric mẫu", description: error.message, variant: "destructive" }),
  });

  const startReviewMutation = useMutation({
    mutationFn: (regrade: boolean) => requestJson(
      "POST",
      `${prefix}/submissions/${studentSessionContentId}/reviews`,
      { regrade },
    ),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: reviewQueryKey });
      toast({ title: "Đã gửi yêu cầu chấm AI", description: "Kết quả sẽ xuất hiện khi xử lý xong." });
    },
    onError: (error: Error) => toast({ title: "Không thể chấm AI", description: error.message, variant: "destructive" }),
  });

  const saveRevisionMutation = useMutation({
    mutationFn: async () => {
      if (!latestReview?.id || !revision) throw new Error("Không có kết quả để lưu.");
      const rubric = currentRubric;
      if (!rubric) throw new Error("Không tìm thấy rubric đã xác nhận.");
      const normalized = homeworkTeacherRevisionSchema.parse({
        ...revision,
        maxScore: rubric.maxScore,
        totalScore: revision.criteria.reduce((sum, criterion) => sum + criterion.score, 0),
      });
      return requestJson<ReviewRow>("PATCH", `${prefix}/reviews/${latestReview.id}`, normalized);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: reviewQueryKey });
      toast({ title: "Đã lưu bản chỉnh sửa của giáo viên" });
    },
    onError: (error: Error) => toast({ title: "Không thể lưu chỉnh sửa", description: error.message, variant: "destructive" }),
  });

  const confirmMutation = useMutation({
    mutationFn: async () => {
      if (!latestReview?.id || !revision) throw new Error("Không có kết quả để xác nhận.");
      const rubric = currentRubric;
      if (!rubric) throw new Error("Không tìm thấy rubric đã xác nhận.");
      const normalized = homeworkTeacherRevisionSchema.parse({
        ...revision,
        maxScore: rubric.maxScore,
        totalScore: revision.criteria.reduce((sum, criterion) => sum + criterion.score, 0),
      });
      await requestJson("PATCH", `${prefix}/reviews/${latestReview.id}`, normalized);
      return requestJson<{ success: boolean; score: string; gradingComment: string }>(
        "POST",
        `${prefix}/reviews/${latestReview.id}/confirm`,
        {},
      );
    },
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: reviewQueryKey });
      await queryClient.invalidateQueries({ queryKey: ["/api/my-space/assignments"] });
      await queryClient.invalidateQueries({ queryKey: ["/api/learning-overview/assignments"] });
      onConfirmed(result.score, result.gradingComment);
      toast({ title: "Đã xác nhận điểm AI", description: "Điểm chính thức đã được cập nhật." });
    },
    onError: (error: Error) => toast({ title: "Không thể xác nhận điểm", description: error.message, variant: "destructive" }),
  });

  function updateCriterion(index: number, patch: Partial<HomeworkTeacherRevision["criteria"][number]>) {
    setRevision((current) => {
      if (!current) return current;
      const criteria = current.criteria.map((criterion, criterionIndex) =>
        criterionIndex === index ? { ...criterion, ...patch } : criterion,
      );
      return {
        ...current,
        criteria,
        totalScore: Number(criteria.reduce((sum, criterion) => sum + criterion.score, 0).toFixed(2)),
      };
    });
  }

  function updateRubricCriterion(index: number, patch: Partial<HomeworkRubricInput["criteria"][number]>) {
    setProposalDraft((current) => {
      if (!current) return current;
      return { ...current, criteria: current.criteria.map((criterion, i) => i === index ? { ...criterion, ...patch } : criterion) };
    });
  }

  function addRubricCriterion() {
    setProposalDraft((current) => current ? {
      ...current,
      criteria: [...current.criteria, { id: makeLocalCriterionId(), name: "", description: "", maxScore: 1 }],
      maxScore: rubricTotal(current) + 1,
    } : current);
  }

  function removeRubricCriterion(index: number) {
    setProposalDraft((current) => {
      if (!current || current.criteria.length <= 1) return current;
      const criteria = current.criteria.filter((_, i) => i !== index);
      return { ...current, criteria, maxScore: rubricTotal({ ...current, criteria }) };
    });
  }

  const busy = proposalMutation.isPending || saveProposalMutation.isPending ||
    approveProposalMutation.isPending || applyTemplateMutation.isPending ||
    saveCurrentRubricMutation.isPending ||
    startReviewMutation.isPending || saveRevisionMutation.isPending || confirmMutation.isPending;
  const reviewRunning = latestReview?.status === "queued" || latestReview?.status === "processing";
  const isLoading = rubricQuery.isLoading || templatesQuery.isLoading || reviewQuery.isLoading;
  const proposalRunning = proposalMutation.isPending || latestProposal?.status === "generating";
  const headerActionState = useMemo(() => getHomeworkAIHeaderActionState({
    isLoading,
    canModify,
    hasText,
    busy,
    reviewRunning: reviewRunning || startReviewMutation.isPending,
    proposalRunning,
    hasRubric: !!currentRubric,
    proposalStatus: latestProposal?.status,
    reviewStatus: latestReview?.status,
  }), [
    busy,
    canModify,
    currentRubric,
    hasText,
    isLoading,
    latestProposal?.status,
    latestReview?.status,
    proposalRunning,
    reviewRunning,
    startReviewMutation.isPending,
  ]);

  useEffect(() => {
    onHeaderActionStateChange(headerActionState);
  }, [headerActionState, onHeaderActionStateChange]);

  useEffect(() => {
    if (!headerActionTrigger || headerActionTrigger === handledHeaderActionRef.current) return;
    handledHeaderActionRef.current = headerActionTrigger;
    panelRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });

    if (!canModify || !hasText || headerActionState.disabled) return;
    if (currentRubric) {
      startReviewMutation.mutate(!!latestReview);
      return;
    }
    if (latestProposal?.status === "proposed") {
      toast({
        title: "Rubric đang chờ giáo viên duyệt",
        description: "Hãy rà soát và xác nhận rubric trước khi AI chấm bài.",
      });
      return;
    }
    if (latestProposal?.status !== "generating") proposalMutation.mutate();
  }, [
    canModify,
    currentRubric,
    headerActionState.disabled,
    headerActionTrigger,
    hasText,
    latestProposal?.status,
    latestReview,
    proposalMutation,
    startReviewMutation,
    toast,
  ]);

  return (
    <section ref={panelRef} className="rounded-xl border border-indigo-200 dark:border-indigo-900 bg-indigo-50/50 dark:bg-indigo-950/20 p-4 space-y-4" data-testid="homework-ai-review-panel">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="flex items-center gap-2 text-sm font-semibold text-foreground">
            <Sparkles className="h-4 w-4 text-indigo-600" />
            AI chấm bài Text
          </h4>
          <p className="mt-1 text-xs text-muted-foreground">
            Chỉ chấm nội dung Text. Video và Speech-to-Text chưa được xử lý.
          </p>
        </div>
      </div>

      {!canModify && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Tài khoản hiện không có quyền tạo hoặc chỉnh sửa kết quả chấm bài.
        </p>
      )}
      {!hasText && (
        <p className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          Bài nộp hiện không có nội dung Text. Có thể chuẩn bị rubric, nhưng AI chưa chấm file hoặc video.
        </p>
      )}

      {!currentRubric && (
        <div className="space-y-3 rounded-lg border border-border bg-background p-3">
          <div className="text-sm font-medium">Bài tập chưa có rubric đã xác nhận</div>
          {templatesQuery.data?.length ? (
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={selectedTemplateId}
                onChange={(event) => setSelectedTemplateId(event.target.value)}
                className="min-w-56 rounded-md border border-border bg-background px-3 py-2 text-sm"
                aria-label="Chọn rubric mẫu"
                data-testid="select-homework-rubric-template"
              >
                <option value="">Chọn rubric đã lưu</option>
                {templatesQuery.data.map((template) => (
                  <option key={template.id} value={template.id}>
                    {template.title} · {formatNumber(Number(template.maxScore))} điểm
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={!canModify || !selectedTemplateId || busy}
                onClick={() => applyTemplateMutation.mutate()}
                className="rounded-md border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
              >
                Dùng rubric này
              </button>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Chưa có mẫu rubric được lưu.</p>
          )}
          <button
            type="button"
            disabled={!canModify || busy}
            onClick={() => proposalMutation.mutate()}
            className="inline-flex items-center gap-2 rounded-md border border-indigo-300 px-3 py-2 text-sm text-indigo-700 hover:bg-indigo-50 disabled:opacity-50 dark:text-indigo-300"
            data-testid="button-propose-homework-rubric"
          >
            {proposalMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
            Đề xuất rubric bằng AI
          </button>
        </div>
      )}

      {latestProposal?.status === "generating" && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> AI đang tạo đề xuất rubric.
        </p>
      )}
      {latestProposal?.status === "failed" && (
        <p className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          {latestProposal.errorMessage || "Không thể tạo rubric. Hãy thử lại."}
        </p>
      )}

      {proposalDraft && latestProposal?.status === "proposed" && !currentRubric && (
        <div className="space-y-3 rounded-lg border border-amber-300 bg-background p-3">
          <div className="flex items-start gap-2 text-sm text-amber-800 dark:text-amber-300">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            Đây chỉ là đề xuất của AI. Giáo viên cần rà soát và xác nhận trước khi dùng để chấm.
          </div>
          <label className="block text-xs font-medium">Tên rubric</label>
          <input
            value={proposalDraft.title}
            onChange={(event) => setProposalDraft({ ...proposalDraft, title: event.target.value })}
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
          />
          <label className="block text-xs font-medium">Mô tả</label>
          <textarea
            value={proposalDraft.description}
            onChange={(event) => setProposalDraft({ ...proposalDraft, description: event.target.value })}
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
            rows={2}
          />
          <div className="space-y-3">
            {proposalDraft.criteria.map((criterion, index) => (
              <div key={criterion.id} className="rounded-md border border-border p-3 space-y-2">
                <div className="flex gap-2">
                  <input
                    value={criterion.name}
                    onChange={(event) => updateRubricCriterion(index, { name: event.target.value })}
                    placeholder={`Tiêu chí ${index + 1}`}
                    className="min-w-0 flex-1 rounded-md border border-border bg-background px-3 py-2 text-sm"
                  />
                  <input
                    type="number"
                    min="0.01"
                    step="0.5"
                    value={criterion.maxScore}
                    onChange={(event) => updateRubricCriterion(index, { maxScore: Number(event.target.value) || 0 })}
                    aria-label="Điểm tối đa tiêu chí"
                    className="w-24 rounded-md border border-border bg-background px-3 py-2 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => removeRubricCriterion(index)}
                    disabled={proposalDraft.criteria.length <= 1}
                    className="rounded-md px-2 text-muted-foreground hover:bg-muted disabled:opacity-30"
                    aria-label="Xóa tiêu chí"
                  >
                    ×
                  </button>
                </div>
                <textarea
                  value={criterion.description}
                  onChange={(event) => updateRubricCriterion(index, { description: event.target.value })}
                  placeholder="Mô tả tiêu chí"
                  className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                  rows={2}
                />
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span>Thang điểm: <strong>{formatNumber(rubricTotal(proposalDraft))}</strong></span>
            <button type="button" onClick={addRubricCriterion} className="inline-flex items-center gap-1 text-indigo-700 hover:underline dark:text-indigo-300">
              <Plus className="h-4 w-4" /> Thêm tiêu chí
            </button>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={saveAsTemplate} onChange={(event) => setSaveAsTemplate(event.target.checked)} />
            Lưu thành rubric mẫu để dùng cho bài tập khác
          </label>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={!canModify || busy}
              onClick={() => saveProposalMutation.mutate()}
              className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
            >
              <Save className="h-4 w-4" /> Lưu chỉnh sửa
            </button>
            <button
              type="button"
              disabled={!canModify || busy}
              onClick={() => approveProposalMutation.mutate()}
              className="inline-flex items-center gap-2 rounded-md bg-indigo-600 px-3 py-2 text-sm font-medium text-white hover:bg-indigo-700 disabled:opacity-50"
              data-testid="button-confirm-homework-rubric"
            >
              {approveProposalMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              Xác nhận rubric
            </button>
          </div>
        </div>
      )}

      {currentRubric && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border bg-background px-3 py-2 text-xs text-muted-foreground">
          <span>
            Rubric: <strong className="text-foreground">{currentRubric.title}</strong> · {currentRubric.criteria.length} tiêu chí · {formatNumber(currentRubric.maxScore)} điểm
          </span>
          {!rubricQuery.data?.rubricId && (
            <button
              type="button"
              disabled={!canModify || busy}
              onClick={() => saveCurrentRubricMutation.mutate()}
              className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1.5 text-xs hover:bg-muted disabled:opacity-50"
            >
              {saveCurrentRubricMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Save className="h-3.5 w-3.5" />}
              Lưu thành rubric mẫu
            </button>
          )}
        </div>
      )}

      {latestReview?.status === "failed" && (
        <p className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          {latestReview.errorMessage || "AI chấm bài thất bại. Giáo viên có thể thử lại."}
        </p>
      )}
      {reviewRunning && (
        <div className="flex items-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-3 py-3 text-sm text-blue-800">
          <Loader2 className="h-4 w-4 animate-spin" /> AI đang chấm. Điểm thủ công hiện tại chưa bị thay đổi.
        </div>
      )}

      {latestReview?.status === "completed" && latestReview.aiResult && (
        <div className="space-y-3 rounded-lg border border-border bg-background p-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold">
                Kết quả AI đề xuất: {formatNumber(latestReview.aiResult.suggestedTotalScore)} / {formatNumber(latestReview.aiResult.maxScore)}
              </div>
              <div className="text-xs text-muted-foreground">
                {latestReview.isStale
                  ? "Bài nộp hoặc rubric đã thay đổi; không thể xác nhận bản này. Hãy chấm lại."
                  : latestReview.decisionStatus === "applied"
                  ? "Đã xác nhận; bản AI ban đầu và bản giáo viên chỉnh sửa vẫn được lưu riêng."
                  : "Bản nháp — chưa ghi vào điểm chính thức."}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowResultDetails((value) => !value)}
              className="rounded-md p-2 text-muted-foreground hover:bg-muted"
              aria-label={showResultDetails ? "Thu gọn kết quả" : "Mở rộng kết quả"}
            >
              {showResultDetails ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
            </button>
          </div>
          {showResultDetails && (
            <div className="space-y-3">
              {latestReview.aiResult.criteria.map((criterion) => (
                <div key={criterion.criterionId} className="rounded-md border border-border p-3 space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <strong className="text-sm">{criterion.criterionName}</strong>
                    {revision && latestReview.decisionStatus !== "applied" && canModify ? (
                      <input
                        type="number"
                        min="0"
                        max={criterion.maxScore}
                        step="0.1"
                        value={revision.criteria.find((item) => item.criterionId === criterion.criterionId)?.score ?? criterion.score}
                        onChange={(event) => {
                          const currentIndex = revision.criteria.findIndex((item) => item.criterionId === criterion.criterionId);
                          if (currentIndex >= 0) updateCriterion(currentIndex, { score: Math.max(0, Math.min(criterion.maxScore, Number(event.target.value) || 0)) });
                        }}
                        aria-label={`Điểm ${criterion.criterionName}`}
                        className="w-24 rounded-md border border-border bg-background px-2 py-1 text-sm text-right"
                      />
                    ) : (
                      <span className="text-sm font-medium">{formatNumber(criterion.score)} / {formatNumber(criterion.maxScore)}</span>
                    )}
                  </div>
                  <p className="text-sm text-muted-foreground">{criterion.feedback}</p>
                  {criterion.evidence.map((item, index) => (
                    <div key={`evidence-${criterion.criterionId}-${index}`} className="border-l-2 border-emerald-400 pl-3 text-xs">
                      <p>{item.verified ? "Đạt yêu cầu" : "Dẫn chứng chưa xác thực"}</p>
                      {item.quote && <blockquote className="my-1 text-foreground">“{item.quote}”</blockquote>}
                      {item.paragraphIndex && <p>Đoạn {item.paragraphIndex}</p>}
                      {item.explanation && <p>{item.explanation}</p>}
                    </div>
                  ))}
                  {criterion.issues.map((issue, index) => (
                    <div key={`issue-${criterion.criterionId}-${index}`} className="border-l-2 border-rose-400 pl-3 text-xs">
                      <p className="font-medium">{issue.issue}</p>
                      {issue.quote && <blockquote className="my-1 text-foreground">“{issue.quote}” {issue.verified ? "(đã đối chiếu)" : "(chưa xác thực)"}</blockquote>}
                      {issue.paragraphIndex && <p>Vị trí: đoạn {issue.paragraphIndex}</p>}
                      {issue.deductionReason && <p>Lý do trừ điểm: {issue.deductionReason}</p>}
                      {issue.suggestedCorrection && <p>Cách sửa: {issue.suggestedCorrection}</p>}
                    </div>
                  ))}
                </div>
              ))}
              {latestReview.aiResult.overallFeedback && (
                <div className="rounded-md bg-muted/40 p-3">
                  <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Nhận xét tổng quan AI</div>
                  <p className="whitespace-pre-wrap text-sm">{latestReview.aiResult.overallFeedback}</p>
                </div>
              )}
              {[
                ["Điểm mạnh", latestReview.aiResult.strengths],
                ["Điểm cần cải thiện", latestReview.aiResult.weaknesses],
                ["Gợi ý cải thiện", latestReview.aiResult.improvementSuggestions],
              ].map(([title, values]) => (
                (values as string[]).length > 0 && (
                  <div key={title as string} className="rounded-md bg-muted/40 p-3">
                    <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title as string}</div>
                    <ul className="list-disc space-y-1 pl-5 text-sm">
                      {(values as string[]).map((value, index) => <li key={`${title}-${index}`}>{value}</li>)}
                    </ul>
                  </div>
                )
              ))}

              {revision && !latestReview.isStale && latestReview.decisionStatus !== "applied" && canModify && (
                <>
                  <div className="flex items-center justify-between rounded-md bg-muted/50 px-3 py-2 text-sm">
                    <span>Điểm giáo viên chỉnh sửa</span>
                    <strong>{formatNumber(revision.totalScore)} / {formatNumber(revision.maxScore)}</strong>
                  </div>
                  <label className="block text-xs font-medium">Nhận xét tổng quan của giáo viên</label>
                  <textarea
                    value={revision.overallFeedback}
                    onChange={(event) => setRevision({ ...revision, overallFeedback: event.target.value })}
                    className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                    rows={4}
                  />
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => saveRevisionMutation.mutate()}
                      className="inline-flex items-center gap-2 rounded-md border border-border px-3 py-2 text-sm hover:bg-muted disabled:opacity-50"
                    >
                      <Save className="h-4 w-4" /> Lưu chỉnh sửa
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (hasOfficialGrade && !window.confirm("Xác nhận sẽ thay thế điểm và nhận xét chính thức hiện tại. Kết quả chấm thủ công trước đó vẫn được giữ trong lịch sử AI. Tiếp tục?")) return;
                        confirmMutation.mutate();
                      }}
                      className="inline-flex items-center gap-2 rounded-md bg-emerald-600 px-3 py-2 text-sm font-medium text-white hover:bg-emerald-700 disabled:opacity-50"
                      data-testid="button-confirm-homework-ai-grade"
                    >
                      {confirmMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
                      Xác nhận điểm chính thức
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
