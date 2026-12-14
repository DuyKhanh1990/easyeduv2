import { describe, expect, it } from "vitest";
import { buildHomeworkAISuggestion } from "../client/src/components/my-space/assignments/HomeworkAISuggestionButton";
import type { HomeworkAIResult } from "@shared/homework-ai-grading";

describe("homework AI suggestion fields", () => {
  it("formats an AI score and writes its feedback into the existing grade fields", () => {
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
      overallFeedback: "Bài viết có lập luận rõ và bám sát đề.",
      strengths: ["Bố cục dễ theo dõi."],
      weaknesses: ["Một số ý chưa có ví dụ."],
      improvementSuggestions: ["Bổ sung ví dụ cụ thể."],
    };

    expect(buildHomeworkAISuggestion(result)).toEqual({
      score: "8.5 / 10",
      comment: [
        "Bài viết có lập luận rõ và bám sát đề.",
        "Bài viết đáp ứng phần lớn yêu cầu.",
        "Điểm mạnh: Bố cục dễ theo dõi.",
        "Điểm cần cải thiện: Một số ý chưa có ví dụ.",
        "Gợi ý cải thiện: Bổ sung ví dụ cụ thể.",
      ].join("\n\n"),
    });
  });
});
