import { describe, expect, it } from "vitest";
import {
  countIELTSWritingPrompts,
  extractIELTSWritingSourceTasks,
  joinIELTSWritingPdfTextItems,
  normalizeIELTSWritingImport,
} from "../server/lib/ielts-writing-import";

const visibleWritingText = [
  "--- PAGE 1 ---",
  "Ngày 11.12 Task 1: The graph and chart below give information on the average daily maximum and minimum temperature in degrees Celsius and the average number of days with rainfall each month for two Australian cities.",
  "--- PAGE 2 ---",
  "Task 2: University education should be free for all students. To what extent do you agree or disagree?",
].join("\n");

describe("IELTS Writing import", () => {
  it("counts essay prompts without requiring numbered answer slots", () => {
    expect(countIELTSWritingPrompts([
      { type: "essay", questionNumbers: [] },
      { type: "essay", questionNumbers: [] },
      { type: "single_choice" },
    ])).toBe(2);
  });

  it("finds Task 1 and Task 2 across pages in the same dated set", () => {
    expect(extractIELTSWritingSourceTasks(visibleWritingText)).toEqual([
      {
        taskNumber: 1,
        dateLabel: "11.12",
        sourcePage: 1,
        prompt: "The graph and chart below give information on the average daily maximum and minimum temperature in degrees Celsius and the average number of days with rainfall each month for two Australian cities.",
      },
      {
        taskNumber: 2,
        dateLabel: "11.12",
        sourcePage: 2,
        prompt: "University education should be free for all students. To what extent do you agree or disagree?",
      },
    ]);
  });

  it("preserves line breaks and paragraph gaps from PDF text positions", () => {
    const text = joinIELTSWritingPdfTextItems([
      { str: "Ngày 02.01", transform: [1, 0, 0, 1, 100, 587.57], height: 14.05 },
      { str: "Task", transform: [1, 0, 0, 1, 100, 544.97], height: 14.05 },
      { str: "1:", transform: [1, 0, 0, 1, 125, 544.97], height: 14.05 },
      { str: "The maps below show the changes in a town", transform: [1, 0, 0, 1, 140, 544.97], height: 14.05 },
      { str: "after the construction of a hydroelectric power dam.", transform: [1, 0, 0, 1, 100, 527.81], height: 14.05 },
      { str: "Summarize the information by selecting and reporting the main features", transform: [1, 0, 0, 1, 100, 493.61], height: 14.05 },
      { str: "and make comparisons where relevant.", transform: [1, 0, 0, 1, 100, 476.57], height: 14.05 },
      { str: "You should write at least 150 words.", transform: [1, 0, 0, 1, 100, 442.37], height: 14.05 },
    ]);

    expect(text).toBe(
      "Ngày 02.01\n\n" +
      "Task 1: The maps below show the changes in a town\n" +
      "after the construction of a hydroelectric power dam.\n\n" +
      "Summarize the information by selecting and reporting the main features\n" +
      "and make comparisons where relevant.\n\n" +
      "You should write at least 150 words.",
    );
  });

  it("creates a separate part for each visible task and keeps the matching chart page", () => {
    const result = normalizeIELTSWritingImport({
      parts: [{
        partNumber: 1,
        passageTitle: "Ngày 10.12",
        groups: [
          {
            title: "Task 1",
            sourcePage: 1,
            requiresVisualSupport: true,
            questions: [{ type: "essay", content: "The diagram shows how tea leaves are processed into five tea types." }],
          },
          {
            title: "Task 2",
            questions: [{ type: "essay", content: "Family is a powerful influence on a child’s life." }],
          },
        ],
      }, {
        partNumber: 2,
        passageTitle: "Ngày 11.12",
        groups: [
          {
            title: "Task 1",
            sourcePage: 2,
            requiresVisualSupport: true,
            questions: [{ type: "essay", content: "The graph and chart below give information on the average daily maximum and minimum temperature in degrees Celsius and the average number of days with rainfall each month for two Australian cities." }],
          },
          {
            title: "Task 2",
            questions: [{ type: "essay", content: "University education should be free for all students. To what extent do you agree or disagree?" }],
          },
        ],
      }],
    }, visibleWritingText);

    expect(result.parts).toHaveLength(2);
    expect(result.parts[0]).toMatchObject({
      partNumber: 1,
      sectionType: "writing",
      passageTitle: "Ngày 11.12",
      passageText: "",
    });
    expect(result.parts[0].groups).toHaveLength(1);
    expect(result.parts[0].groups[0]).toMatchObject({
      title: "Task 1",
      sourcePage: 2,
      requiresVisualSupport: true,
      questions: [{
        type: "essay",
        content: "The graph and chart below give information on the average daily maximum and minimum temperature in degrees Celsius and the average number of days with rainfall each month for two Australian cities.",
        options: [],
        correctAnswer: null,
      }],
    });
    expect(result.parts[0].groups[0].questions[0]).not.toHaveProperty("answerFormat");
    expect(result.parts[1]).toMatchObject({
      partNumber: 2,
      sectionType: "writing",
      passageTitle: "Ngày 11.12",
      groups: [{
      title: "Task 2",
      requiresVisualSupport: false,
      questions: [{
        type: "essay",
        content: "University education should be free for all students. To what extent do you agree or disagree?",
      }],
      }],
    });
    expect(result.warnings).toContain(
      "Đã bỏ qua 2 nhóm AI không khớp các Task trong phần PDF đang hiển thị.",
    );
  });

  it("builds an essay from visible source text when AI grouping is missing or mismatched", () => {
    const result = normalizeIELTSWritingImport({
      parts: [{
        partNumber: 1,
        groups: [{
          title: "Task 1",
          questions: [{ type: "essay", content: "Average house prices from 1997 to 2014." }],
        }],
      }],
    }, visibleWritingText);

    expect(result.parts).toHaveLength(2);
    expect(result.parts[0].groups).toHaveLength(1);
    expect(result.parts[0].groups[0]).toMatchObject({
      title: "Task 1",
      sourcePage: null,
      requiresVisualSupport: true,
      questions: [{
        type: "essay",
        content: "The graph and chart below give information on the average daily maximum and minimum temperature in degrees Celsius and the average number of days with rainfall each month for two Australian cities.",
      }],
    });
    expect(result.parts[1].groups[0].questions[0]).toMatchObject({
      type: "essay",
      content: "University education should be free for all students. To what extent do you agree or disagree?",
    });
    expect(result.warnings.some((warning: string) => warning.includes("được dựng từ chữ trong PDF"))).toBe(true);
  });

  it("splits scan-based AI groups into separate Task parts", () => {
    const result = normalizeIELTSWritingImport({
      parts: [{
        partNumber: 1,
        passageTitle: "Ngày 02.01",
        groups: [
          {
            title: "Task 1",
            requiresVisualSupport: true,
            sourcePage: 1,
            questions: [{ type: "essay", content: "Describe the maps." }],
          },
          {
            title: "Task 2",
            questions: [{ type: "essay", content: "Discuss both views." }],
          },
        ],
      }],
    }, "");

    expect(result.parts).toHaveLength(2);
    expect(result.parts.map((part: any) => part.groups[0].title)).toEqual(["Task 1", "Task 2"]);
    expect(result.parts.map((part: any) => part.groups[0].questions[0].content)).toEqual([
      "Describe the maps.",
      "Discuss both views.",
    ]);
  });

  it("keeps scan-based Writing prompts as essays and detects visual references", () => {
    const result = normalizeIELTSWritingImport({
      parts: [{
        partNumber: 1,
        groups: [{
          title: "Task 1",
          questions: [{ type: "fill_blank", content: "The diagram below shows a process." }],
        }],
      }],
    }, "");

    expect(result.parts[0].groups[0]).toMatchObject({
      requiresVisualSupport: true,
      questions: [{ type: "essay", correctAnswer: null, options: [] }],
    });
  });

  it("rejects scan-based AI output with duplicate Writing tasks in one set", () => {
    expect(() => normalizeIELTSWritingImport({
      parts: [{
        partNumber: 1,
        passageTitle: "Ngày 02.01",
        groups: [
          { title: "Task 1", questions: [{ type: "essay", content: "Describe a chart." }] },
          { title: "Task 1", questions: [{ type: "essay", content: "A duplicate chart." }] },
          { title: "Task 2", questions: [{ type: "essay", content: "Discuss both views." }] },
        ],
      }],
    }, "")).toThrow(
      "Cấu trúc Writing có 1 nhóm AI trùng Task trong cùng bộ đề; không thể xác định Task nguồn một cách chắc chắn.",
    );
  });

  it("rejects AI-created Writing groups without a source Task label", () => {
    expect(() => normalizeIELTSWritingImport({
      parts: [{
        partNumber: 1,
        groups: [{
          title: "Extra prompt",
          questions: [{ type: "essay", content: "An AI-created task." }],
        }],
      }],
    }, "")).toThrow(
      "AI chưa xác định được nhãn Task 1/Task 2 từ PDF; không dùng nhóm AI tự tạo làm cấu trúc Writing.",
    );
  });
});
