import { describe, expect, it } from "vitest";
import { buildHomeworkAISuggestion } from "../client/src/components/my-space/assignments/HomeworkAISuggestionButton";
import type { HomeworkAIResult } from "../shared/homework-ai-grading";

describe("homework AI suggestion fields", () => {
  it("formats section titles in bold and feedback as safe bullet-list HTML", () => {
    const result: HomeworkAIResult = {
      suggestedTotalScore: 8.5,
      maxScore: 10,
      criteria: [{
        criterionId: "overall",
        criterionName: "Mức độ hoàn thành bài",
        score: 8.5,
        maxScore: 10,
        feedback: "Bài viết đáp ứng phần lớn yêu cầu.",
        evidence: [],
        issues: [],
      }],
      overallFeedback: "Nhận xét chung: Bài viết có lập luận rõ và bám sát đề.\n\nĐiểm tốt: Bố cục dễ theo dõi.\n\nĐiểm cần cải thiện: Một số ý chưa có ví dụ.\n\nGợi ý cải thiện: Bổ sung ví dụ cụ thể.",
      strengths: ["Bố cục dễ theo dõi."],
      weaknesses: ["Một số ý chưa có ví dụ."],
      improvementSuggestions: ["Bổ sung ví dụ cụ thể."],
    };

    expect(buildHomeworkAISuggestion(result)).toEqual({
      score: "8.5 / 10",
      comment: [
        "<p><strong>Nhận xét chung</strong></p><ul><li>Bài viết có lập luận rõ và bám sát đề.</li></ul>",
        "<p><strong>Điểm tốt</strong></p><ul><li>Bố cục dễ theo dõi.</li></ul>",
        "<p><strong>Điểm cần cải thiện</strong></p><ul><li>Một số ý chưa có ví dụ.</li></ul>",
        "<p><strong>Gợi ý cải thiện</strong></p><ul><li>Bổ sung ví dụ cụ thể.</li></ul>",
        "<p><strong>Chi tiết đánh giá</strong></p><ul><li>Bài viết đáp ứng phần lớn yêu cầu.</li></ul>",
      ].join(""),
    });
  });

  it("escapes AI-generated markup before placing it in the rich-text editor", () => {
    const result: HomeworkAIResult = {
      suggestedTotalScore: 6,
      maxScore: 10,
      criteria: [{
        criterionId: "overall",
        criterionName: "Overall",
        score: 6,
        maxScore: 10,
        feedback: "",
        evidence: [],
        issues: [],
      }],
      overallFeedback: "Nhận xét chung: <script>alert('x')</script>",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
    };

    expect(buildHomeworkAISuggestion(result).comment).toBe(
      "<p><strong>Nhận xét chung</strong></p><ul><li>&lt;script&gt;alert(&#39;x&#39;)&lt;/script&gt;</li></ul>",
    );
  });

  it("keeps video grading evidence in the comment but omits transcript operation warnings", () => {
    const result: HomeworkAIResult = {
      suggestedTotalScore: 3,
      maxScore: 10,
      criteria: [{
        criterionId: "overall",
        criterionName: "Đánh giá tổng thể",
        score: 3,
        maxScore: 10,
        feedback: "",
        evidence: [],
        issues: [],
      }],
      overallFeedback: "Nhận xét chung: Bài nói chưa trả lời đúng đề.",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
      videoAnalysis: {
        transcriptAdequate: true,
        adequacyReason: "",
        transcriptionConfidence: "unavailable",
        warnings: ["Dịch vụ Speech-to-Text không cung cấp điểm tin cậy."],
        dimensions: [
          {
            id: "content",
            label: "Nội dung bài nói",
            score: 1,
            maxScore: 10,
            feedback: "Nội dung lạc đề.",
            evidence: [{
              quote: "She has a kite.",
              paragraphIndex: 1,
              explanation: "Câu trả lời không theo yêu cầu.",
              verified: true,
            }],
            issues: [],
          },
          { id: "grammar", label: "Ngữ pháp", score: 6, maxScore: 10, feedback: "", evidence: [], issues: [] },
          { id: "vocabulary", label: "Từ vựng", score: 5, maxScore: 10, feedback: "", evidence: [], issues: [] },
          { id: "task_completion", label: "Hoàn thành yêu cầu", score: 0, maxScore: 10, feedback: "", evidence: [], issues: [] },
        ],
      },
    };

    const comment = buildHomeworkAISuggestion(result).comment;
    expect(comment).toContain("Nội dung bài nói: 1.0 / 10");
    expect(comment).toContain("She has a kite.");
    expect(comment).not.toContain("Lưu ý kiểm tra transcript");
    expect(comment).not.toContain("không cung cấp điểm tin cậy");
  });

  it("formats combined text and video comments under colored source headings", () => {
    const sourceResult: HomeworkAIResult = {
      suggestedTotalScore: 8,
      maxScore: 10,
      criteria: [{
        criterionId: "overall",
        criterionName: "Đánh giá tổng thể",
        score: 8,
        maxScore: 10,
        feedback: "Đáp ứng tốt.",
        evidence: [],
        issues: [],
      }],
      overallFeedback: "Nhận xét chung: Nội dung rõ ràng.",
      strengths: [],
      weaknesses: [],
      improvementSuggestions: [],
    };
    const combined: HomeworkAIResult = {
      ...sourceResult,
      suggestedTotalScore: 7,
      sourceResults: [
        {
          sourceKey: "text",
          sourceType: "text",
          label: "A — BÀI VIẾT",
          sourceFingerprint: "a".repeat(64),
          scoreOutOfTen: 8,
          aiResult: sourceResult as unknown as Record<string, unknown>,
        },
        {
          sourceKey: "video-1",
          sourceType: "video",
          label: "B — VIDEO 1",
          sourceFingerprint: "b".repeat(64),
          scoreOutOfTen: 6,
          aiResult: sourceResult as unknown as Record<string, unknown>,
        },
      ],
    };

    const suggestion = buildHomeworkAISuggestion(combined);
    expect(suggestion.score).toBe("7 / 10");
    expect(suggestion.comment).toContain("color:#17365d");
    expect(suggestion.comment).toContain("A — BÀI VIẾT — 8.0 / 10");
    expect(suggestion.comment).toContain("B — VIDEO 1 — 6.0 / 10");
    expect(suggestion.comment.match(/Nhận xét chung/g)).toHaveLength(2);
  });
});
