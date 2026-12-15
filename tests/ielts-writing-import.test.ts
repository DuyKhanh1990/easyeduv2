import { describe, expect, it } from "vitest";
import {
  countIELTSWritingPrompts,
  extractIELTSWritingSourceTasks,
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

  it("keeps visible source prompts, joins tasks by date, and selects the matching chart page", () => {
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

    expect(result.parts).toHaveLength(1);
    expect(result.parts[0]).toMatchObject({
      partNumber: 1,
      sectionType: "writing",
      passageTitle: "Ngày 11.12",
      passageText: "",
    });
    expect(result.parts[0].groups).toHaveLength(2);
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
    expect(result.parts[0].groups[1]).toMatchObject({
      title: "Task 2",
      requiresVisualSupport: false,
      questions: [{
        type: "essay",
        content: "University education should be free for all students. To what extent do you agree or disagree?",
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

    expect(result.parts).toHaveLength(1);
    expect(result.parts[0].groups).toHaveLength(2);
    expect(result.parts[0].groups[0]).toMatchObject({
      title: "Task 1",
      sourcePage: null,
      requiresVisualSupport: true,
      questions: [{
        type: "essay",
        content: "The graph and chart below give information on the average daily maximum and minimum temperature in degrees Celsius and the average number of days with rainfall each month for two Australian cities.",
      }],
    });
    expect(result.parts[0].groups[1].questions[0].type).toBe("essay");
    expect(result.warnings.some((warning: string) => warning.includes("được dựng từ chữ trong PDF"))).toBe(true);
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
});
