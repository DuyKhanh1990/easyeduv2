import { describe, expect, it } from "vitest";
import {
  assignIELTSListeningQuestionNumbers,
  reconcileIELTSListeningTextSlots,
} from "../server/lib/ielts-listening-slot-integrity";

describe("IELTS Listening slot integrity", () => {
  it("removes a clearly numbered trailing extra slot from a table group", () => {
    const result = reconcileIELTSListeningTextSlots([{
      type: "fill_blank",
      content: "A {1} B {2} C {3} D {4} E {5} Extra {6}",
      questionNumbers: [1, 2, 3, 4, 5, 6],
      options: [1, 2, 3, 4, 5, 6].map((id) => ({ id: String(id), answers: [] })),
    }], { start: 1, end: 5 });

    expect(result.safe).toBe(true);
    expect(result.repaired).toBe(true);
    expect(result.questions[0].questionNumbers).toEqual([1, 2, 3, 4, 5]);
    expect(result.questions[0].options).toHaveLength(5);
    expect(result.questions[0].content).not.toContain("{6}");
  });

  it("preserves the shared question number in the next group and removes its overrun", () => {
    const result = reconcileIELTSListeningTextSlots([{
      type: "fill_blank",
      content: "A {6} B {7} C {8} D {9} E {10} Extra {11}",
      questionNumbers: [6, 7, 8, 9, 10, 11],
      options: [6, 7, 8, 9, 10, 11].map((id) => ({ id: String(id), answers: [] })),
    }], { start: 6, end: 10 });

    expect(result.safe).toBe(true);
    expect(result.questions[0].questionNumbers).toEqual([6, 7, 8, 9, 10]);
    expect(result.questions[0].options?.map((option: any) => option.id)).toEqual(["6", "7", "8", "9", "10"]);
    expect(result.questions[0].content).toContain("{6}");
    expect(result.questions[0].content).not.toContain("{11}");
  });

  it("rejects duplicate or missing explicit slot numbers instead of guessing", () => {
    const duplicate = reconcileIELTSListeningTextSlots([{
      type: "fill_blank",
      content: "A {1} B {2} C {3} D {4} E {5} Extra {5}",
      questionNumbers: [1, 2, 3, 4, 5, 5],
      options: [1, 2, 3, 4, 5, 5].map((id) => ({ id: String(id), answers: [] })),
    }], { start: 1, end: 5 });

    const missing = reconcileIELTSListeningTextSlots([{
      type: "fill_blank",
      content: "A {1} B {2} D {4} E {5} Extra {6}",
      questionNumbers: [1, 2, 4, 5, 6],
      options: [1, 2, 4, 5, 6].map((id) => ({ id: String(id), answers: [] })),
    }], { start: 1, end: 5 });

    expect(duplicate.safe).toBe(false);
    expect(missing.safe).toBe(false);
  });

  it("drops only trailing individual questions numbered outside the printed range", () => {
    const questions = [1, 2, 3, 4, 5, 6].map((id) => ({
      type: "fill_blank",
      content: `Question ${id}. {${id}}`,
      questionNumbers: [id],
      options: [{ id: String(id), answers: [] }],
    }));
    const result = reconcileIELTSListeningTextSlots(questions, { start: 1, end: 5 });

    expect(result.safe).toBe(true);
    expect(result.repaired).toBe(true);
    expect(result.questions).toHaveLength(5);
    expect(result.questions.map((question) => question.questionNumbers)).toEqual([[1], [2], [3], [4], [5]]);
  });

  it("assigns each slot exactly once from the authoritative range", () => {
    const questions = [
      { type: "fill_blank", content: "{6} {7}", questionNumbers: [], options: [{ id: "6" }, { id: "7" }] },
      { type: "fill_blank", content: "{8} {9} {10}", questionNumbers: [], options: [{ id: "8" }, { id: "9" }, { id: "10" }] },
    ];
    const result = assignIELTSListeningQuestionNumbers(
      questions,
      { start: 6, end: 10 },
      (question) => question.options.length,
    );

    expect(result.safe).toBe(true);
    expect(result.numbers).toEqual([6, 7, 8, 9, 10]);
    expect(result.questions.map((question) => question.questionNumbers)).toEqual([[6, 7], [8, 9, 10]]);
  });
});
