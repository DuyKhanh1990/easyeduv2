import { describe, expect, it } from "vitest";
import {
  isExclusiveChoiceSlotCorrect,
  scoreExclusiveChoiceSlots,
} from "../shared/exclusive-choice-scoring";

describe("isExclusiveChoiceSlotCorrect", () => {
  const accepted = ["B", "D"];

  it("accepts the two shared-bank answers in either order", () => {
    expect(isExclusiveChoiceSlotCorrect("D", accepted, [])).toBe(true);
    expect(isExclusiveChoiceSlotCorrect("B", accepted, ["D"])).toBe(true);
  });

  it("does not award the same correct choice twice", () => {
    expect(isExclusiveChoiceSlotCorrect("B", accepted, ["B"])).toBe(false);
  });

  it("rejects a choice outside the answer key", () => {
    expect(isExclusiveChoiceSlotCorrect("C", accepted, ["B"])).toBe(false);
  });

  it("scores two separate answer slots in either order", () => {
    const answerKey = [
      { selectedAnswer: "B", acceptedAnswers: ["B"] },
      { selectedAnswer: "D", acceptedAnswers: ["D"] },
    ];
    const reverseOrder = [
      { selectedAnswer: "D", acceptedAnswers: ["B"] },
      { selectedAnswer: "B", acceptedAnswers: ["D"] },
    ];
    expect(scoreExclusiveChoiceSlots(answerKey)).toEqual([true, true]);
    expect(scoreExclusiveChoiceSlots(reverseOrder)).toEqual([true, true]);
  });

  it("does not award the same letter twice across separate slots", () => {
    expect(scoreExclusiveChoiceSlots([
      { selectedAnswer: "B", acceptedAnswers: ["B"] },
      { selectedAnswer: "B", acceptedAnswers: ["D"] },
    ])).toEqual([true, false]);
  });
});
