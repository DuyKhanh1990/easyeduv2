import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  homeworkHtmlToParagraphs,
  homeworkHtmlToPlainText,
  proposeHomeworkRubric,
  gradeHomeworkText,
  gradeHomeworkVideoTranscript,
  buildOfficialHomeworkComment,
  aggregateHomeworkAISources,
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

  it("averages source scores on ten and converts the mean to the rubric scale", () => {
    const aggregate = aggregateHomeworkAISources([
      {
        sourceKey: "text",
        sourceType: "text",
        label: "A — BÀI VIẾT",
        sourceFingerprint: "a".repeat(64),
        scoreOutOfTen: 8,
        aiResult: {} as Record<string, unknown>,
      },
      {
        sourceKey: "video-1",
        sourceType: "video",
        label: "B — VIDEO 1",
        sourceFingerprint: "b".repeat(64),
        scoreOutOfTen: 6,
        aiResult: {} as Record<string, unknown>,
      },
      {
        sourceKey: "video-2",
        sourceType: "video",
        label: "C — VIDEO 2",
        sourceFingerprint: "c".repeat(64),
        scoreOutOfTen: 9,
        aiResult: {} as Record<string, unknown>,
      },
    ], { ...rubric, maxScore: 10, criteria: [{ ...rubric.criteria[0], maxScore: 10 }] });

    expect(aggregate.suggestedTotalScore).toBe(7.67);
    expect(aggregate.maxScore).toBe(10);
    expect(aggregate.sourceResults?.map((source) => source.scoreOutOfTen)).toEqual([8, 6, 9]);

    const converted = aggregateHomeworkAISources([
      {
        sourceKey: "text",
        sourceType: "text",
        label: "A — BÀI VIẾT",
        sourceFingerprint: "a".repeat(64),
        scoreOutOfTen: 8,
        aiResult: {} as Record<string, unknown>,
      },
      {
        sourceKey: "video-1",
        sourceType: "video",
        label: "B — VIDEO 1",
        sourceFingerprint: "b".repeat(64),
        scoreOutOfTen: 6,
        aiResult: {} as Record<string, unknown>,
      },
    ], rubric);
    expect(converted.suggestedTotalScore).toBe(3.5);
    expect(converted.maxScore).toBe(5);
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

  it("normalizes a compact score and comment response", async () => {
    callAIWithRetryMock.mockResolvedValue(JSON.stringify({
      score: 4,
      comment: "Bài viết đáp ứng đề. Câu cuối chưa nêu rõ trải nghiệm; bổ sung một ví dụ cụ thể.",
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
    expect(result.maxScore).toBe(5);
    expect(result.overallFeedback).toContain("bổ sung một ví dụ");
    expect(result.criteria).toHaveLength(1);
    expect(result.criteria[0]).toMatchObject({
      criterionId: "overall",
      score: 4,
      maxScore: 5,
      evidence: [],
      issues: [],
    });
    expect(result.strengths).toEqual(["Relevant detail."]);
  });

  it("separates inline feedback headings and sends the assignment prompt to the grader", async () => {
    callAIWithRetryMock.mockResolvedValue(JSON.stringify({
      score: 4,
      comment: "Nhận xét chung: Bài phù hợp đề. Điểm tốt: Quan điểm rõ. Điểm cần cải thiện: Thiếu ví dụ. Lỗi cụ thể và cách sửa: Đoạn 2, thêm dẫn chứng. Gợi ý cải thiện: Rà soát đề.",
    }));

    const result = await gradeHomeworkText(
      "gemini",
      assignment,
      rubric,
      "<p>First paragraph.</p><p>Second paragraph.</p>",
    );

    expect(result.overallFeedback).toBe([
      "Nhận xét chung: Bài phù hợp đề.",
      "",
      "Điểm tốt: Quan điểm rõ.",
      "",
      "Điểm cần cải thiện: Thiếu ví dụ.",
      "",
      "Lỗi cụ thể và cách sửa: Đoạn 2, thêm dẫn chứng.",
      "",
      "Gợi ý cải thiện: Rà soát đề.",
    ].join("\n"));

    const [, , userMessage] = callAIWithRetryMock.mock.calls[0];
    const sentContext = JSON.parse(userMessage);
    expect(sentContext).toMatchObject({
      assignmentTitle: assignment.title,
      assignmentInstructions: assignment.description,
      scoringGuidance: [{ name: "Clarity", guidance: "Ideas are understandable." }],
      maxScore: 5,
      studentAnswerParagraphs: [
        { paragraphIndex: 1, text: "First paragraph." },
        { paragraphIndex: 2, text: "Second paragraph." },
      ],
    });
  });

  it("accepts a wrapped response with legacy field aliases and trailing commas", async () => {
    callAIWithRetryMock.mockResolvedValue(
      '```json\n{"result":{"suggestedScore":"4.5/5","feedback":"Clear answer."},}\n```',
    );

    const result = await gradeHomeworkText("openai", assignment, rubric, "An answer.");
    expect(result.suggestedTotalScore).toBe(4.5);
    expect(result.overallFeedback).toBe("Clear answer.");
  });

  it("normalizes an older multi-field response without requiring matching criterion IDs", async () => {
    callAIWithRetryMock.mockResolvedValue(JSON.stringify({
      criteria: [{
        criterionName: "Task response",
        score: 3.5,
        maxScore: 5,
        feedback: "The response addresses the topic but needs an example.",
      }],
      strengths: ["Clear position."],
    }));

    const result = await gradeHomeworkText("gemini", assignment, rubric, "An answer.");
    expect(result.suggestedTotalScore).toBe(3.5);
    expect(result.overallFeedback).toContain("Task response");
    expect(result.overallFeedback).toContain("needs an example");
    expect(result.strengths).toEqual(["Clear position."]);
  });

  it("rejects missing feedback and scores outside the configured scale", async () => {
    callAIWithRetryMock.mockResolvedValue(JSON.stringify({ score: 4 }));
    await expect(gradeHomeworkText("openai", assignment, rubric, "An answer."))
      .rejects.toMatchObject({ code: "AI_INVALID_RESULT" });

    callAIWithRetryMock.mockResolvedValue(JSON.stringify({ score: 6, comment: "Too high." }));
    await expect(gradeHomeworkText("openai", assignment, rubric, "An answer."))
      .rejects.toMatchObject({ code: "AI_INVALID_RESULT" });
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

  it("grades a video transcript with four separate scores and verifies quotes against the transcript", async () => {
    callAIWithRetryMock.mockResolvedValue(JSON.stringify({
      score: 4,
      comment: "Bài nói có ý chính nhưng còn thiếu một yêu cầu.",
      videoAnalysis: {
        transcriptAdequate: true,
        adequacyReason: "Transcript có đủ nội dung để đánh giá.",
        warnings: [],
        dimensions: [
          {
            id: "content",
            label: "Nội dung bài nói",
            score: 7,
            feedback: "Nêu được ý chính.",
            evidence: [{ quote: "I visited my grandmother.", paragraphIndex: 1, explanation: "Câu nêu sự kiện cụ thể." }],
            issues: [{ quote: "I visited my grandmother.", paragraphIndex: 1, issue: "Thiếu chi tiết", deductionReason: "Ý còn ngắn", suggestedCorrection: "Thêm một chi tiết", verified: false }],
          },
          { id: "grammar", label: "Ngữ pháp", score: 6, feedback: "Có một lỗi thì.", evidence: [], issues: [] },
          { id: "vocabulary", label: "Từ vựng", score: 7, feedback: "Từ vựng phù hợp.", evidence: [], issues: [] },
          { id: "task_completion", label: "Hoàn thành yêu cầu", score: 5, feedback: "Thiếu phần kết.", evidence: [], issues: [] },
        ],
      },
    }));

    const result = await gradeHomeworkVideoTranscript("gemini", assignment, rubric, [
      { paragraphIndex: 1, text: "I visited my grandmother." },
    ]);

    expect(result.suggestedTotalScore).toBe(4);
    expect(result.videoAnalysis?.dimensions.map((dimension) => dimension.id)).toEqual([
      "content", "grammar", "vocabulary", "task_completion",
    ]);
    expect(result.videoAnalysis?.dimensions[0].evidence[0]).toMatchObject({
      verified: true,
      paragraphIndex: 1,
    });
    expect(result.videoAnalysis?.dimensions[0].issues[0].verified).toBe(true);
    expect(result.videoAnalysis?.transcriptionConfidence).toBe("unavailable");
  });

  it("still scores a clear transcript that is unrelated to the assignment", async () => {
    callAIWithRetryMock.mockResolvedValue(JSON.stringify({
      score: 0,
      comment: "Bài nói nói về hình ảnh khác, không trả lời đề bài. Điểm hoàn thành yêu cầu: 0.",
      videoAnalysis: {
        transcriptAdequate: true,
        adequacyReason: "",
        warnings: ["Transcript rõ nhưng hoàn toàn lạc đề; không hoàn thành yêu cầu bài tập."],
        dimensions: [
          {
            id: "content",
            label: "Nội dung bài nói",
            score: 1,
            feedback: "Có nói thành câu nhưng nội dung không liên quan đến đề.",
            evidence: [{ quote: "She has a kite.", paragraphIndex: 1, explanation: "Câu này mô tả hình ảnh khác đề bài." }],
            issues: [],
          },
          { id: "grammar", label: "Ngữ pháp", score: 6, feedback: "Có câu đơn rõ nghĩa.", evidence: [], issues: [] },
          { id: "vocabulary", label: "Từ vựng", score: 5, feedback: "Từ vựng cơ bản.", evidence: [], issues: [] },
          {
            id: "task_completion",
            label: "Hoàn thành yêu cầu",
            score: 0,
            feedback: "Không trả lời nội dung được giao.",
            evidence: [],
            issues: [],
          },
        ],
      },
    }));

    const result = await gradeHomeworkVideoTranscript("gemini", assignment, rubric, [
      { paragraphIndex: 1, text: "She has a kite. He has a camera." },
    ]);

    expect(result.suggestedTotalScore).toBe(0);
    expect(result.overallFeedback).toContain("không trả lời đề bài");
    expect(result.videoAnalysis?.dimensions.find((dimension) => dimension.id === "task_completion")?.score).toBe(0);
    expect(result.videoAnalysis?.warnings[0]).toContain("lạc đề");
    expect(result.videoAnalysis?.dimensions[0].evidence[0]).toMatchObject({
      quote: "She has a kite.",
      verified: true,
    });
    const officialComment = buildOfficialHomeworkComment(result);
    expect(officialComment).toContain("Nội dung bài nói: 1/10");
    expect(officialComment).not.toContain("Lưu ý transcript");
    expect(officialComment).not.toContain("lạc đề; không hoàn thành yêu cầu bài tập");
  });

  it("refuses to score when the recognized words are unintelligible", async () => {
    callAIWithRetryMock.mockResolvedValue(JSON.stringify({
      comment: "Không thể đánh giá transcript.",
      videoAnalysis: {
        transcriptAdequate: false,
        adequacyReason: "Transcript bị lỗi nhận diện nghiêm trọng.",
        warnings: [],
        dimensions: [],
      },
    }));

    await expect(gradeHomeworkVideoTranscript("gemini", assignment, rubric, [
      { paragraphIndex: 1, text: "uh brll ... mmm" },
    ])).rejects.toMatchObject({ code: "AI_TRANSCRIPT_UNCLEAR" });
  });
});
