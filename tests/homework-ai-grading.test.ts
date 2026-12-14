import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  homeworkHtmlToParagraphs,
  homeworkHtmlToPlainText,
  proposeHomeworkRubric,
  gradeHomeworkText,
  buildOfficialHomeworkComment,
  type HomeworkAssignmentContext,
} from "../server/services/homework-ai-grading.service";
import {
  homeworkRubricSchema,
  homeworkTeacherRevisionSchema,
} from "../shared/homework-ai-grading";

const { callAIWithRetryMock } = vi.hoisted(() => ({
  callAIWithRetryMock: vi.fn(),
}));

vi.mock("../server/routes/ai.routes", () => ({
  callAIWithRetry: callAIWithRetryMock,
}));

const assignment: HomeworkAssignmentContext = {
  sessionContentId: "assignment-1",
  title: "Write a short paragraph",
  description: "Describe a memorable day.",
  dueDate: null,
};

const rubric = {
  title: "Writing",
  description: "",
  maxScore: 5,
  criteria: [{
    id: "clarity",
    name: "Clarity",
    description: "Ideas are understandable.",
    maxScore: 5,
  }],
};

describe("homework AI grading helpers", () => {
  beforeEach(() => callAIWithRetryMock.mockReset());

  it("converts rich HTML into stable paragraph text", () => {
    expect(homeworkHtmlToParagraphs("<p>Hello&nbsp;there</p><p>Second &amp; final</p>"))
      .toEqual(["Hello there", "Second & final"]);
    expect(homeworkHtmlToPlainText("<p>One</p><script>ignored()</script><p>Two</p>"))
      .toBe("One\n\nTwo");
  });

  it("rejects rubric criteria whose scores do not add to the declared scale", () => {
    expect(() => homeworkRubricSchema.parse({
      ...rubric,
      maxScore: 10,
    })).toThrow();
  });

  it("proposes a rubric draft but does not mark it approved", async () => {
    callAIWithRetryMock.mockResolvedValue(JSON.stringify({
      title: "Short writing",
      description: "Evaluate the response.",
      maxScore: 10,
      criteria: [
        { name: "Task response", description: "Addresses the topic.", maxScore: 6 },
        { name: "Clarity", description: "Easy to understand.", maxScore: 4 },
      ],
    }));

    const result = await proposeHomeworkRubric("gemini", assignment);
    expect(result.maxScore).toBe(10);
    expect(result.criteria).toHaveLength(2);
    expect(result.criteria.map((item) => item.id)).toEqual(["criterion-1", "criterion-2"]);
    expect(callAIWithRetryMock).toHaveBeenCalledOnce();
  });

  it("normalizes the score total and verifies evidence against the actual text", async () => {
    callAIWithRetryMock.mockResolvedValue(JSON.stringify({
      suggestedTotalScore: 5,
      maxScore: 5,
      criteria: [{
        criterionId: "clarity",
        criterionName: "Clarity",
        score: 4,
        maxScore: 5,
        feedback: "The idea is mostly clear.",
        evidence: [{
          quote: "I visited the old museum.",
          paragraphIndex: 99,
          explanation: "This directly answers the prompt.",
        }],
        issues: [{
          quote: "A quote that is not in the answer.",
          paragraphIndex: 2,
          issue: "The detail is unsupported.",
          deductionReason: "The detail is not present in the response.",
          suggestedCorrection: "Remove or explain the detail.",
        }],
      }],
      overallFeedback: "A clear response.",
      strengths: ["Relevant detail."],
      weaknesses: ["One unsupported detail."],
      improvementSuggestions: ["Check each detail against the prompt."],
    }));

    const result = await gradeHomeworkText(
      "gemini",
      assignment,
      rubric,
      "<p>It was a sunny day.</p><p>I visited the old museum.</p>",
    );

    expect(result.suggestedTotalScore).toBe(4);
    expect(result.criteria[0].evidence[0]).toMatchObject({
      paragraphIndex: 2,
      verified: true,
    });
    expect(result.criteria[0].issues[0]).toMatchObject({
      paragraphIndex: null,
      verified: false,
    });
    expect(result.strengths).toEqual(["Relevant detail."]);
  });

  it("rejects results that add, omit, or rename rubric criteria", async () => {
    callAIWithRetryMock.mockResolvedValue(JSON.stringify({
      suggestedTotalScore: 5,
      maxScore: 5,
      criteria: [{
        criterionId: "new-criterion",
        criterionName: "New criterion",
        score: 5,
        maxScore: 5,
      }],
    }));

    await expect(gradeHomeworkText("openai", assignment, rubric, "An answer."))
      .rejects.toThrow(/không khớp rubric/i);
  });

  it("fails explicitly when the provider errors or the answer exceeds the limit", async () => {
    callAIWithRetryMock.mockRejectedValue(new Error("Provider unavailable"));
    await expect(gradeHomeworkText("openai", assignment, rubric, "Answer"))
      .rejects.toThrow("Provider unavailable");
    expect(callAIWithRetryMock).toHaveBeenCalledOnce();

    callAIWithRetryMock.mockReset();
    await expect(gradeHomeworkText("openai", assignment, rubric, "x".repeat(25_001)))
      .rejects.toThrow(/vượt giới hạn/);
    expect(callAIWithRetryMock).not.toHaveBeenCalled();
  });

  it("requires teacher revision totals to match the edited criteria", () => {
    const invalidRevision = {
      totalScore: 4,
      maxScore: 5,
      criteria: [{
        criterionId: "clarity",
        criterionName: "Clarity",
        score: 3,
        maxScore: 5,
        feedback: "",
        evidence: [],
        issues: [],
      }],
      overallFeedback: "Edited by teacher.",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
    };
    expect(() => homeworkTeacherRevisionSchema.parse(invalidRevision)).toThrow();
  });

  it("builds the official comment without presenting unverified quotes as facts", () => {
    const comment = buildOfficialHomeworkComment({
      suggestedTotalScore: 4,
      maxScore: 5,
      criteria: [{
        criterionId: "clarity",
        criterionName: "Clarity",
        score: 4,
        maxScore: 5,
        feedback: "Mostly clear.",
        evidence: [{
          quote: "Verified quote.",
          paragraphIndex: 1,
          explanation: "Answers the prompt.",
          verified: true,
        }],
        issues: [{
          quote: "Unverified quote.",
          paragraphIndex: null,
          issue: "A detail needs correction.",
          deductionReason: "It conflicts with the task.",
          suggestedCorrection: "Rewrite this detail.",
          verified: false,
        }],
      }],
      overallFeedback: "Good effort.",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
    });
    expect(comment).toContain("Verified quote.");
    expect(comment).toContain("Trích dẫn do AI đề xuất chưa xác thực được");
    expect(comment).not.toContain("Đoạn null");
  });
});
