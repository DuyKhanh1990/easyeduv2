import { describe, expect, it } from "vitest";
import {
  assignIELTSReadingQuestionNumbers,
  validateIELTSReadingQuestionInventory,
} from "../server/lib/ielts-reading-slot-integrity";

describe("IELTS Reading question number integrity", () => {
  it("assigns an exact printed range across separate and multi-slot questions", () => {
    const questions = [
      { slots: 1, questionNumbers: [99] },
      { slots: 2, questionNumbers: [4, 5] },
      { slots: 1 },
    ];
    const result = assignIELTSReadingQuestionNumbers(
      questions,
      { start: 6, end: 9 },
      (question) => question.slots,
    );

    expect(result.safe).toBe(true);
    expect(result.numbers).toEqual([6, 7, 8, 9]);
    expect(result.questions.map((question) => question.questionNumbers)).toEqual([
      [6], [7, 8], [9],
    ]);
  });

  it("does not assign numbers when the output cannot cover the whole range", () => {
    const questions = [{ slots: 1 }, { slots: 1 }];
    const result = assignIELTSReadingQuestionNumbers(
      questions,
      { start: 6, end: 9 },
      (question) => question.slots,
    );

    expect(result.safe).toBe(false);
    expect(result.questions).toBe(questions);
  });

  it("reports missing, duplicated, and out-of-range numbers", () => {
    expect(validateIELTSReadingQuestionInventory(
      [1, 2, 3],
      [1, 2, 2, 4],
    )).toEqual({
      valid: false,
      duplicated: [2],
      missing: [3],
      unexpected: [4],
    });
  });

  it("accepts a complete forty-question source inventory", () => {
    const numbers = Array.from({ length: 40 }, (_, index) => index + 1);
    expect(validateIELTSReadingQuestionInventory(numbers, numbers)).toEqual({
      valid: true,
      duplicated: [],
      missing: [],
      unexpected: [],
    });
  });
});
