import { describe, expect, it } from "vitest";
import {
  assignIELTSListeningQuestionNumbers,
  reconcileIELTSListeningQuestionRange,
  reconcileIELTSListeningTextSlots,
  validateIELTSListeningQuestionInventory,
} from "../server/lib/ielts-listening-slot-integrity";

describe("IELTS Listening slot integrity", () => {
  it("uses the classified form range when the AI heading is short but all source slots are present", () => {
    expect(reconcileIELTSListeningQuestionRange(
      { start: 1, end: 2 },
      { start: 1, end: 10 },
      10,
    )).toEqual({
      range: { start: 1, end: 10 },
      corrected: true,
    });
    expect(reconcileIELTSListeningQuestionRange(
      { start: 1, end: 2 },
      { start: 1, end: 10 },
      2,
    )).toEqual({
      range: { start: 1, end: 2 },
      corrected: false,
    });
  });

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

  it("repairs adjacent 1–5 and 6–10 groups without duplicating question 6", () => {
    const makeGroup = (start: number, end: number) => reconcileIELTSListeningTextSlots([{
      type: "fill_blank",
      content: Array.from({ length: end - start + 2 }, (_, index) => `{${start + index}}`).join(" "),
      questionNumbers: Array.from({ length: end - start + 2 }, (_, index) => start + index),
      options: Array.from({ length: end - start + 2 }, (_, index) => ({
        id: String(start + index),
        answers: [],
      })),
    }], { start, end });

    const first = makeGroup(1, 5);
    const second = makeGroup(6, 10);
    expect(first.safe && second.safe).toBe(true);

    const firstAssigned = assignIELTSListeningQuestionNumbers(
      first.questions,
      { start: 1, end: 5 },
      (question) => Array.isArray(question.options) ? question.options.length : 0,
    );
    const secondAssigned = assignIELTSListeningQuestionNumbers(
      second.questions,
      { start: 6, end: 10 },
      (question) => Array.isArray(question.options) ? question.options.length : 0,
    );
    const inventory = validateIELTSListeningQuestionInventory(
      Array.from({ length: 40 }, (_, index) => index + 1),
      [
        ...firstAssigned.numbers,
        ...secondAssigned.numbers,
        ...Array.from({ length: 30 }, (_, index) => index + 11),
      ],
    );

    expect(firstAssigned.safe && secondAssigned.safe).toBe(true);
    expect(inventory.valid).toBe(true);
  });

  it("trims an overrun from ordered unnumbered blanks when option IDs prove the mapping", () => {
    const result = reconcileIELTSListeningTextSlots([{
      type: "fill_blank",
      content: "A ... B ... C ... D ... E ... Extra ...",
      questionNumbers: [1, 2, 3, 4, 5, 6],
      options: [1, 2, 3, 4, 5, 6].map((id) => ({ id: String(id), answers: [] })),
    }], { start: 1, end: 5 });

    expect(result.safe).toBe(true);
    expect(result.questions[0].options).toHaveLength(5);
    expect(result.questions[0].content.match(/\{\d+\}/g)).toEqual(["{1}", "{2}", "{3}", "{4}", "{5}"]);
  });

  it("rebuilds unreliable AI IDs from the printed range and slot order", () => {
    const result = reconcileIELTSListeningTextSlots([{
      type: "fill_blank",
      content: "A {91} B {91} C {3} D {4} E {5} Extra {6}",
      questionNumbers: [91, 91, 3, 4, 5, 6],
      options: ["slot-a", "slot-b", "slot-c", "slot-d", "slot-e", "slot-f"]
        .map((id) => ({ id, answers: [] })),
    }], { start: 1, end: 5 });

    expect(result.safe).toBe(true);
    expect(result.repaired).toBe(true);
    expect(result.questions[0].questionNumbers).toEqual([1, 2, 3, 4, 5]);
    expect(result.questions[0].options?.map((option: any) => option.id)).toEqual(["1", "2", "3", "4", "5"]);
    expect(result.questions[0].content.match(/\{\d+\}/g)).toEqual(["{1}", "{2}", "{3}", "{4}", "{5}"]);
  });

  it("renumbers a complete set by printed order when AI labels are duplicated or shifted", () => {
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

    expect(duplicate.safe).toBe(true);
    expect(duplicate.questions[0].questionNumbers).toEqual([1, 2, 3, 4, 5]);
    expect(duplicate.questions[0].options).toHaveLength(5);
    expect(duplicate.questions[0].content.match(/\{\d+\}/g)).toEqual(["{1}", "{2}", "{3}", "{4}", "{5}"]);
    expect(missing.safe).toBe(true);
    expect(missing.questions[0].options?.map((option: any) => option.id)).toEqual(["1", "2", "3", "4", "5"]);
    expect(missing.questions[0].content.match(/\{\d+\}/g)).toEqual(["{1}", "{2}", "{3}", "{4}", "{5}"]);
  });

  it("rejects a text-entry group with fewer source markers than its printed range", () => {
    const result = reconcileIELTSListeningTextSlots([{
      type: "fill_blank",
      content: "A {1} B {2} C {3} D {4}",
      options: [1, 2, 3, 4].map((id) => ({ id: String(id), answers: [] })),
    }], { start: 1, end: 5 });

    expect(result.safe).toBe(false);
  });

  it("rejects a multi-slot overrun instead of truncating substantial AI output", () => {
    const result = reconcileIELTSListeningTextSlots([{
      type: "fill_blank",
      content: " ".trim(),
      questionNumbers: [1, 2, 3, 4, 5, 6, 7],
      options: [1, 2, 3, 4, 5, 6, 7].map((id) => ({ id: String(id), answers: [] })),
    }], { start: 1, end: 5 });

    expect(result.safe).toBe(false);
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

  it("detects a question duplicated across groups and reports missing numbers", () => {
    const expected = [1, 2, 3, 4, 5, 6];
    const validation = validateIELTSListeningQuestionInventory(
      expected,
      [1, 2, 3, 4, 5, 6, 6],
    );

    expect(validation.valid).toBe(false);
    expect(validation.duplicated).toEqual([6]);
    expect(validation.missing).toEqual([]);
  });
});
