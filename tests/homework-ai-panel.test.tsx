import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { panelData, useQueryMock } = vi.hoisted(() => ({
  panelData: { latestReview: null as any },
  useQueryMock: vi.fn(),
}));

vi.mock("@tanstack/react-query", () => ({
  useQuery: useQueryMock,
  useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useQueryClient: () => ({ invalidateQueries: vi.fn() }),
}));
vi.mock("@/lib/queryClient", () => ({ getAuthHeaders: () => ({}) }));
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

import {
  getHomeworkAIHeaderActionState,
  HomeworkAIReviewPanel,
} from "../client/src/components/my-space/assignments/HomeworkAIReviewPanel";

const rubric = {
  title: "Writing",
  description: "",
  maxScore: 5,
  criteria: [{ id: "c1", name: "Clarity", description: "Clear ideas.", maxScore: 5 }],
};

const review = {
  id: "review-1",
  status: "completed",
  decisionStatus: "draft",
  aiResult: {
    suggestedTotalScore: 4,
    maxScore: 5,
    criteria: [{
      criterionId: "c1",
      criterionName: "Clarity",
      score: 4,
      maxScore: 5,
      feedback: "The main idea is clear.",
      evidence: [{
        quote: "I enjoyed the museum.",
        paragraphIndex: 1,
        explanation: "This answers the prompt.",
        verified: true,
      }],
      issues: [{
        quote: "",
        paragraphIndex: null,
        issue: "Add one supporting detail.",
        deductionReason: "The rubric requires a supporting example.",
        suggestedCorrection: "Add a specific example.",
        verified: false,
      }],
    }],
    overallFeedback: "A good start.",
    strengths: ["Clear main idea."],
    weaknesses: ["Too brief."],
    improvementSuggestions: ["Add a supporting example."],
  },
  teacherRevision: {
    totalScore: 4,
    maxScore: 5,
    criteria: [{
      criterionId: "c1",
      criterionName: "Clarity",
      score: 4,
      maxScore: 5,
      feedback: "The main idea is clear.",
      evidence: [],
      issues: [],
    }],
    overallFeedback: "A good start.",
    strengths: ["Clear main idea."],
    weaknesses: ["Too brief."],
    improvementSuggestions: ["Add a supporting example."],
  },
};

describe("homework AI review panel", () => {
  beforeEach(() => {
    useQueryMock.mockImplementation(({ queryKey }: any) => {
      if (queryKey[1] === "rubric") {
        return { data: { rubricId: "rubric-1", rubric, latestProposal: null }, isLoading: false };
      }
      if (queryKey[1] === "rubrics") return { data: [], isLoading: false };
      return { data: panelData.latestReview, isLoading: false };
    });
    panelData.latestReview = review;
  });

  it("renders the teacher draft, rubric points, verified evidence, and feedback groups", () => {
    const html = renderToStaticMarkup(createElement(HomeworkAIReviewPanel, {
      studentSessionContentId: "submission-1",
      permissionContext: "education",
      canModify: true,
      hasText: true,
      hasOfficialGrade: false,
      headerActionTrigger: 0,
      onHeaderActionStateChange: vi.fn(),
      onConfirmed: vi.fn(),
    }));

    expect(html).toContain("AI chấm bài Text");
    expect(html).toContain("Bản nháp — chưa ghi vào điểm chính thức.");
    expect(html).toContain("Đạt yêu cầu");
    expect(html).toContain("I enjoyed the museum.");
    expect(html).toContain("Lý do trừ điểm");
    expect(html).toContain("Điểm mạnh");
    expect(html).toContain("Điểm cần cải thiện");
    expect(html).not.toContain("button-homework-ai-grade");
  });

  it("disables text grading for an attachment-only submission", () => {
    panelData.latestReview = null;
    const html = renderToStaticMarkup(createElement(HomeworkAIReviewPanel, {
      studentSessionContentId: "submission-1",
      permissionContext: "my-space",
      canModify: true,
      hasText: false,
      hasOfficialGrade: false,
      headerActionTrigger: 0,
      onHeaderActionStateChange: vi.fn(),
      onConfirmed: vi.fn(),
    }));

    expect(html).toContain("AI chưa chấm file hoặc video.");
    expect(getHomeworkAIHeaderActionState({
      isLoading: false,
      canModify: true,
      hasText: false,
      busy: false,
      reviewRunning: false,
      proposalRunning: false,
      hasRubric: false,
    }).disabled).toBe(true);
  });

  it("uses the header action for rubric proposal, approval, grading, and regrading states", () => {
    const base = {
      isLoading: false,
      canModify: true,
      hasText: true,
      busy: false,
      reviewRunning: false,
      proposalRunning: false,
    };
    expect(getHomeworkAIHeaderActionState({ ...base, hasRubric: false }).label).toBe("Đề xuất rubric");
    expect(getHomeworkAIHeaderActionState({ ...base, hasRubric: false, proposalStatus: "proposed" }).label).toBe("Xem rubric");
    expect(getHomeworkAIHeaderActionState({ ...base, hasRubric: true }).label).toBe("AI chấm bài");
    expect(getHomeworkAIHeaderActionState({ ...base, hasRubric: true, reviewStatus: "completed" }).label).toBe("Chấm lại AI");
  });
});
